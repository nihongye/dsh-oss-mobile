/**
 * Host runtime for the OSS phone bridge.
 *
 * The Host owns the only long-lived writer of index/session objects and the
 * only reader of encrypted commands. The phone gets short-lived STS
 * credentials through the encrypted public-read bootstrap object.
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import {
  base64url, decryptBinary, decryptJson, encryptBinary, encryptJson, randomId, sha256Hex,
} from './crypto.js'
import { assumeRole, OssClient } from './oss.js'
import {
  buildTimeline, fallbackTitle, normalizeTokenUsage, subagentCatalogFromEvents,
  subagentIdentityFromEvents, summarizeEvents,
} from './timeline.js'
import {
  normalizePcName, parseCredentialText, resolveSettings, roleSessionNameFor, saveConfigPatch, rotatePairingKey, updateDeviceName, dataDir,
} from './credential.js'
import { baseName, defaultPwaUrl, guessMime, lanAddresses } from './util.js'
import { makeQrSvg } from './qr.js'

const STS_REFRESH_BEFORE_MS = 15 * 60 * 1000
const MAX_SESSIONS = 40
const MAX_SUBAGENTS = 200
const MAX_SUBAGENTS_PER_ROOT = 60
const MAX_COMMAND_RESULTS = 30
export const MAX_ARTIFACTS_PER_SESSION = 1000
export const ARTIFACT_CHUNK_SIZE = 4 * 1024 * 1024
export const ARTIFACT_CHUNK_THRESHOLD = 8 * 1024 * 1024

function safeString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function encodeKey(key) {
  return String(key).split('/').map(segment => encodeURIComponent(segment)).join('/')
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function limitedText(value, max) {
  if (typeof value !== 'string' || value === '') return ''
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function normalizeSubagentMode(value) {
  return value === 'one-shot' || value === 'continuable' || value === 'external' ? value : 'unknown'
}

function normalizeSubagentIdentity(value) {
  if (!value || typeof value !== 'object') return null
  if (value.mode !== 'one-shot' && value.mode !== 'continuable') return null
  return {
    mode: value.mode,
    ...(typeof value.label === 'string' && value.label ? { label: limitedText(value.label, 500) } : {}),
  }
}

function subagentTimingView(value) {
  if (!value || typeof value !== 'object') return null
  const timing = { settledMs: Math.max(0, Number(value.settledMs) || 0) }
  if (value.active && typeof value.active === 'object'
    && Number.isFinite(value.active.since) && Number.isFinite(value.active.through)) {
    timing.active = { since: value.active.since, through: value.active.through }
  }
  if (typeof value.lastTurnCompleted === 'boolean') timing.lastTurnCompleted = value.lastTurnCompleted
  if (typeof value.lastTurnEndedAt === 'number' && Number.isFinite(value.lastTurnEndedAt)) {
    timing.lastTurnEndedAt = value.lastTurnEndedAt
  }
  return timing
}

function subagentErrorText(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'subagent/not-resumable') return '该子智能体为一次性任务，不能继续发送消息'
  if (code === 'subagent/delivery-unavailable') return '子智能体暂时无法接收后续消息（可能需要恢复父会话或已达到并发上限）'
  if (code === 'subagent/unauthorized') return '无法验证子智能体会话归属，父会话可能已不在运行'
  if (code === 'subagent/attachment-invalid') return '子智能体不支持该附件或当前模型不支持图片'
  if (code === 'gateway/cancelled') return '发送已取消'
  return errorMessage(error)
}

function artifactId(sessionId, processPath, contentHash) {
  return sha256Hex(`${sessionId}\0${processPath}\0${contentHash}`).slice(0, 24)
}

function artifactChunkKey(prefix, id, index) {
  return `${prefix}artifacts/${id}/chunk-${String(index).padStart(6, '0')}`
}

function artifactChunkAad(id, index) {
  return `artifact:${id}:${index}`
}

function safeQuestion(question) {
  if (!question || typeof question !== 'object') return null
  const result = {
    id: safeString(question.id),
    question: safeString(question.question),
  }
  if (typeof question.detail === 'string') result.detail = question.detail
  if (typeof question.header === 'string') result.header = question.header
  if (Array.isArray(question.options)) {
    result.options = question.options
      .filter(option => option && typeof option === 'object')
      .map(option => ({
        label: safeString(option.label),
        ...(typeof option.description === 'string' ? { description: option.description } : {}),
      }))
  }
  if (question.multiSelect === true) result.multiSelect = true
  if (question.intent && typeof question.intent === 'object') {
    result.intent = JSON.parse(JSON.stringify(question.intent))
  }
  return result
}

function queueTextFromContent(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
    .trim()
}

function queueFilesFromContent(content) {
  if (!Array.isArray(content)) return []
  const files = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'file' || block.type === 'image') {
      files.push({
        type: block.type,
        name: block.attachment?.name || block.name || (block.type === 'image' ? '图片' : '文件'),
        bytes: block.attachment?.bytes ?? block.bytes,
      })
    }
  }
  return files
}

function activeToolCallsFromEvents(events) {
  const active = new Map()
  const callIdBySeq = new Map()
  for (const event of Array.isArray(events) ? events : []) {
    const data = event?.data && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'tool/call') {
      const callId = typeof data.callId === 'string' ? data.callId : ''
      if (!callId) continue
      const entry = { callId, name: typeof data.name === 'string' && data.name ? data.name : 'tool', startedAt: event.time }
      active.set(callId, entry)
      callIdBySeq.set(event.seq, callId)
    } else if (event.type === 'tool/result') {
      let callId = data.message && typeof data.message === 'object' ? data.message.toolCallId : undefined
      if (typeof callId !== 'string' || !callId) callId = typeof data.callId === 'string' ? data.callId : undefined
      if ((!callId || !active.has(callId)) && Array.isArray(event.sourceEventSeqs)) {
        for (const seq of event.sourceEventSeqs) {
          const mapped = callIdBySeq.get(seq)
          if (mapped) { callId = mapped; break }
        }
      }
      if (callId) active.delete(callId)
    } else if (event.type === 'turn/end') {
      active.clear()
    }
  }
  return [...active.values()].map(item => ({ name: item.name, startedAt: item.startedAt }))
}

export class Bridge {
  constructor(ctx, defaults, state) {
    this.ctx = ctx
    this.defaults = defaults || {}
    this.state = state
    this.current = null
    this.started = false
    this.pending = new Map()
    this.resolutions = []
    this.resolutionSeq = 0
    this.commandResults = []
    this.lastTest = null
    this.generation = 0
    this.liveStreams = new Map()
  }

  logWarn(...args) {
    const line = `${new Date().toISOString()} ${args.map(item => (item instanceof Error ? (item.stack || item.message) : typeof item === 'string' ? item : JSON.stringify(item))).join(' ')}\n`
    try {
      this.ctx.logger?.warn?.(...args)
    } catch { /* ignore */ }
    try {
      fs.appendFileSync(path.join(dataDir(), 'bridge.log'), line, { mode: 0o600 })
    } catch { /* ignore */ }
  }

  writeStatusFile() {
    const runtime = this.current
    try {
      const payload = {
        at: Date.now(),
        running: Boolean(runtime?.running),
        configured: Boolean(runtime?.configured),
        lastSyncAt: runtime?.lastSyncAt || null,
        lastError: runtime?.lastError || null,
        sessionCount: runtime?.lastIndexSessionCount || 0,
        subagentCount: runtime?.lastIndexSubagentCount || 0,
        pending: this.pending.size,
      }
      fs.writeFileSync(path.join(dataDir(), 'status.json'), JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
    } catch { /* ignore */ }
  }

  settings() {
    return resolveSettings(this.defaults, this.state)
  }

  configured() {
    return this.settings().effective.configured
  }

  isReady() {
    const runtime = this.current
    return Boolean(this.started && runtime && runtime.configured && !runtime.abort.signal.aborted)
  }

  /* ------------------------------------------------------------------ */
  /* lifecycle                                                          */
  /* ------------------------------------------------------------------ */

  async start() {
    if (this.started) return
    this.started = true
    await this.startRuntime()
  }

  async stop() {
    this.started = false
    this.liveStreams.clear()
    this.stopRuntime()
  }

  stopRuntime() {
    const runtime = this.current
    this.current = null
    if (!runtime) return
    runtime.abort.abort()
    for (const timer of runtime.timers) clearTimeout(timer)
    runtime.timers.clear()
    if (runtime.publishTimer) clearTimeout(runtime.publishTimer)
    if (runtime.commandTimer) clearInterval(runtime.commandTimer)
    if (runtime.housekeepingTimer) clearInterval(runtime.housekeepingTimer)
    if (runtime.retryTimer) clearTimeout(runtime.retryTimer)
    for (const entry of [...this.pending.values()]) {
      try { entry.stop?.() } catch { /* ignore */ }
    }
  }

  async restartRuntime() {
    this.stopRuntime()
    if (!this.started) return
    await this.startRuntime()
  }

  async startRuntime() {
    const generation = ++this.generation
    const settings = this.settings()
    const runtime = {
      generation,
      abort: new AbortController(),
      settings,
      configured: settings.effective.configured,
      running: false,
      timers: new Set(),
      publishTimer: null,
      commandTimer: null,
      retryTimer: null,
      housekeepingTimer: null,
      sts: null,
      oss: null,
      lastSyncAt: 0,
      lastError: settings.credentialError || (!settings.effective.configured ? '配置不完整' : null),
      catalogs: null,
      catalogsDirty: true,
      sessionCache: new Map(),
      artifacts: new Map(),
      indexHash: null,
      indexEtag: null,
      lastIndexSessionCount: 0,
      lastIndexSubagentCount: 0,
      publishing: false,
      publishAgain: false,
      polling: false,
      bootstrapAt: 0,
      lastBootstrapEtag: null,
      subagentIds: new Set(),
      subagentsLoaded: false,
      requestedSessions: new Set(),
    }
    this.current = runtime
    if (!runtime.configured) {
      this.logWarn('[dsh-oss-mobile] bridge not configured:', runtime.lastError)
      this.writeStatusFile()
      return
    }
    try {
      // ensureSts refreshes STS and rewrites the public bootstrap object.
      await this.ensureSts(runtime, true)
      runtime.running = true
      runtime.lastError = null
    } catch (error) {
      runtime.lastError = errorMessage(error)
      runtime.running = false
      this.logWarn('[dsh-oss-mobile] initial OSS connection failed:', runtime.lastError)
    }
    this.writeStatusFile()
    if (!runtime.abort.signal.aborted) this.startTimers(runtime)
  }

  startTimers(runtime) {
    const schedule = (fn, delay) => {
      const timer = setTimeout(() => {
        runtime.timers.delete(timer)
        if (runtime.abort.signal.aborted || this.current !== runtime) return
        void fn()
      }, delay)
      runtime.timers.add(timer)
    }
    schedule(() => this.publish(runtime), 50)
    schedule(() => this.pollCommands(runtime), 600)
    runtime.commandTimer = setInterval(() => {
      if (runtime.abort.signal.aborted || this.current !== runtime) return
      void this.pollCommands(runtime)
    }, 1200)
    runtime.housekeepingTimer = setInterval(() => this.housekeeping(runtime), 30000)
    runtime.retryTimer = setInterval(() => {
      if (runtime.abort.signal.aborted || this.current !== runtime) return
      void this.tick(runtime)
    }, 20000)
    if (runtime.commandTimer.unref) runtime.commandTimer.unref()
    if (runtime.housekeepingTimer.unref) runtime.housekeepingTimer.unref()
    if (runtime.retryTimer.unref) runtime.retryTimer.unref()
  }

  housekeeping(runtime) {
    if (runtime.abort.signal.aborted || this.current !== runtime) return
    const cutoff = Date.now() - 10 * 60 * 1000
    if (this.resolutions.length > 0) {
      this.resolutions = this.resolutions.filter(item => item.at >= cutoff).slice(-200)
    }
  }

  async tick(runtime) {
    if (runtime.abort.signal.aborted || this.current !== runtime) return
    if (!runtime.configured) return
    try {
      // ensureSts refreshes STS before expiry and rewrites the bootstrap object
      // in the same step, so the phone can always fetch valid credentials.
      await this.ensureSts(runtime, false)
      runtime.running = true
      if (Date.now() - runtime.lastSyncAt > 12000) this.schedulePublish(runtime, 0)
    } catch (error) {
      runtime.running = false
      runtime.lastError = errorMessage(error)
      this.writeStatusFile()
    }
  }

  async ensureSts(runtime, force) {
    const now = Date.now()
    const cachedValid = runtime.sts && runtime.sts.expiresAtMs - now > STS_REFRESH_BEFORE_MS
    if (!force && cachedValid) {
      // The in-memory STS is still fresh; make sure a previous bootstrap write
      // did not fail, otherwise retry it before reporting success.
      if (!runtime.bootstrapAt) {
        try {
          await this.writeBootstrap(runtime)
        } catch (error) {
          runtime.bootstrapAt = 0
          throw error
        }
      }
      return runtime.sts
    }
    const e = runtime.settings.effective
    if (!e.accessKeyId || !e.accessKeySecret || !e.roleArn || !e.bucket || !e.endpoint) {
      throw new Error('OSS 配置不完整：需要凭据文件、RoleArn、Bucket 与 Endpoint')
    }
    const creds = await assumeRole({
      accessKeyId: e.accessKeyId,
      accessKeySecret: e.accessKeySecret,
      roleArn: e.roleArn,
      roleSessionName: roleSessionNameFor(e, 'dshoss'),
      durationSeconds: runtime.settings.effective.stsDurationSeconds || 3600,
      signal: runtime.abort.signal,
    })
    runtime.sts = { ...creds, expiresAtMs: Date.parse(creds.expiration) }
    runtime.oss = new OssClient({
      accessKeyId: creds.accessKeyId,
      accessKeySecret: creds.accessKeySecret,
      securityToken: creds.securityToken,
      bucket: e.bucket,
      endpoint: e.endpoint,
    })
    // Every refreshed STS credential must be published to the public bootstrap
    // object; otherwise the phone keeps receiving stale credentials.
    try {
      await this.writeBootstrap(runtime)
    } catch (error) {
      runtime.bootstrapAt = 0
      throw error
    }
    return runtime.sts
  }

  async writeBootstrap(runtime) {
    const e = runtime.settings.effective
    const key = `${e.effectivePrefix}bootstrap.json`
    const payload = {
      v: 1,
      deviceId: e.deviceId,
      deviceName: e.deviceName,
      bucket: e.bucket,
      region: e.region,
      endpoint: e.endpoint,
      prefix: e.effectivePrefix,
      sts: {
        accessKeyId: runtime.sts.accessKeyId,
        accessKeySecret: runtime.sts.accessKeySecret,
        securityToken: runtime.sts.securityToken,
        expiration: runtime.sts.expiration,
      },
      updatedAt: Date.now(),
    }
    const body = encryptJson(this.state.pairingKey, 'bootstrap', payload)
    const result = await runtime.oss.putObject(key, body, {
      // application/octet-stream keeps OSS from applying on-the-fly gzip,
      // which would omit the ETag header needed for conditional sync.
      contentType: 'application/octet-stream',
      acl: 'public-read',
      signal: runtime.abort.signal,
    })
    runtime.bootstrapAt = Date.now()
    runtime.lastBootstrapEtag = result.etag || null
    runtime.running = true
  }

  /* ------------------------------------------------------------------ */
  /* pairing / status / config                                           */
  /* ------------------------------------------------------------------ */

  pwaUrl(settings) {
    return settings.effective.pwaUrl || defaultPwaUrl(settings.effective.pwaPort)
  }

  bootstrapUrl(settings) {
    const e = settings.effective
    if (!e.bucket || !e.endpoint) return null
    return `https://${e.bucket}.${e.endpoint}/${encodeKey(`${e.effectivePrefix}bootstrap.json`)}`
  }

  pairPayload(settings) {
    const e = settings.effective
    const url = this.bootstrapUrl(settings)
    if (!url) return null
    // Pairing is consumed by the Android app, whose bundled UI runs at this
    // virtual HTTPS origin. The legacy PWA URL is no longer part of the QR.
    const appOrigin = 'https://appassets.local'
    const payload = {
      v: 1,
      type: 'dsh-oss-mobile',
      url,
      key: this.state.pairingKey,
      deviceId: e.deviceId,
      name: e.deviceName,
      pwa: appOrigin,
    }
    const token = base64url(JSON.stringify(payload))
    return { payload, token, pairUrl: `${appOrigin}/#pair=${token}` }
  }

  status() {
    const settings = this.settings()
    const e = settings.effective
    const runtime = this.current
    const pwa = this.pwaUrl(settings)
    const pair = this.pairPayload(settings)
    let qrSvg = null
    if (pair) {
      try { qrSvg = makeQrSvg(pair.pairUrl) } catch { qrSvg = null }
    }
    return {
      ok: true,
      running: Boolean(runtime?.running && runtime.configured),
      configured: e.configured,
      device: { id: e.deviceId, name: e.deviceName },
      form: {
        credentialFile: e.credentialFile,
        roleArn: e.roleArn,
        bucket: e.bucket,
        region: e.region,
        endpoint: e.endpoint,
        prefix: e.prefix,
        pwaPort: e.pwaPort,
        pwaUrl: e.pwaUrl,
        stsDurationHours: e.stsDurationHours,
      },
      effective: {
        deviceId: e.deviceId,
        deviceName: e.deviceName,
        pcName: e.pcName,
        roleArn: e.roleArn,
        bucket: e.bucket,
        region: e.region,
        endpoint: e.endpoint,
        prefix: e.prefix,
        effectivePrefix: e.effectivePrefix,
        pwaPort: e.pwaPort,
        pwaUrl: e.pwaUrl,
        stsDurationHours: e.stsDurationHours,
        stsDurationSeconds: e.stsDurationSeconds,
        accessKeyIdPrefix: e.accessKeyId ? `${e.accessKeyId.slice(0, 6)}…` : '',
      },
      lanIps: lanAddresses(),
      pwaUrl: pwa,
      bootstrapUrl: this.bootstrapUrl(settings),
      qrSvg,
      pairUrl: pair?.pairUrl || null,
      pairToken: pair?.token || null,
      pwaCommand: `npx dsh-oss-mobile --port ${e.pwaPort}`,
      dataDir: dataDir(),
      stsExpiresAt: runtime?.sts?.expiration || null,
      lastSyncAt: runtime?.lastSyncAt || null,
      lastError: runtime?.lastError || settings.credentialError || null,
      sessionCount: runtime?.lastIndexSessionCount || 0,
      pending: this.pendingView(),
      commandResults: this.commandResults.slice(-MAX_COMMAND_RESULTS),
      lastTest: this.lastTest,
    }
  }

  async updateConfig(patch) {
    if (!patch || typeof patch !== 'object') throw new Error('无效配置')
    let nextState = this.state
    const configPatch = {}
    for (const key of ['credentialFile', 'roleArn', 'bucket', 'region', 'endpoint', 'prefix', 'pwaUrl']) {
      if (key in patch) configPatch[key] = typeof patch[key] === 'string' ? patch[key].trim() : ''
    }
    if (typeof patch.credentialJson === 'string' && patch.credentialJson.trim() !== '') {
      // One-click Cloud Shell setup: store the pasted JSON in a private file
      // and backfill the wizard fields from it.
      const parsed = parseCredentialText(patch.credentialJson)
      const rawPcName = parsed.pcName
      const pcName = normalizePcName(rawPcName)
      if (rawPcName !== undefined && String(rawPcName).trim() !== '' && !pcName) {
        throw new Error('PC 名称格式无效（仅支持 1–24 位字母、数字、. _ -，且不能包含 ..）')
      }
      const dir = dataDir()
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const file = path.join(dir, 'credential.json')
      const stored = {
        accessKeyId: parsed.accessKeyId,
        accessKeySecret: parsed.accessKeySecret,
        ...(parsed.roleArn ? { roleArn: parsed.roleArn } : {}),
        ...(parsed.bucket ? { bucket: parsed.bucket } : {}),
        ...(parsed.endpoint ? { endpoint: parsed.endpoint } : {}),
        ...(parsed.region ? { region: parsed.region } : {}),
        ...(parsed.prefix ? { prefix: parsed.prefix } : {}),
        ...(pcName ? { pcName } : {}),
      }
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, file)
      try { fs.chmodSync(file, 0o600) } catch { /* best effort */ }
      configPatch.credentialFile = file
      if (parsed.roleArn) configPatch.roleArn = parsed.roleArn
      if (parsed.bucket) configPatch.bucket = parsed.bucket
      if (parsed.endpoint) configPatch.endpoint = parsed.endpoint
      if (parsed.region) configPatch.region = parsed.region
      if (parsed.prefix) configPatch.prefix = parsed.prefix
      // Clear the previous profile name when importing a legacy credential JSON.
      configPatch.pcName = pcName
    }
    if ('pwaPort' in patch) {
      const port = Number(patch.pwaPort)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PWA 端口必须是 1024–65535 的整数')
      configPatch.pwaPort = port
    }
    if ('stsDurationHours' in patch) {
      const hours = Number(patch.stsDurationHours)
      if (!Number.isFinite(hours) || hours < 0.25 || hours > 12) {
        throw new Error('STS 有效期必须是 0.25–12 小时（15 分钟–12 小时）')
      }
      configPatch.stsDurationHours = Math.round(hours * 100) / 100
    }
    if ('prefix' in configPatch) {
      const prefix = configPatch.prefix.replace(/^\/+|\/+$/g, '')
      if (!/^[A-Za-z0-9._/-]+$/.test(prefix)) throw new Error('Prefix 只能包含字母、数字、- _ . /')
      configPatch.prefix = prefix || 'dsh-oss-mobile'
    }
    if ('region' in configPatch && configPatch.region && !/^[a-z0-9-]+$/i.test(configPatch.region)) {
      throw new Error('Region 格式无效')
    }
    if ('endpoint' in configPatch && configPatch.endpoint) {
      configPatch.endpoint = configPatch.endpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '')
    }
    nextState = saveConfigPatch(nextState, configPatch)
    if (typeof patch.deviceName === 'string') {
      try { nextState = updateDeviceName(nextState, patch.deviceName) } catch { /* ignore empty name */ }
    }
    this.state = nextState
    await this.restartRuntime()
    return this.status()
  }

  async rotateKey() {
    this.state = rotatePairingKey(this.state)
    await this.restartRuntime()
    return this.status()
  }

  /* ------------------------------------------------------------------ */
  /* connection test                                                     */
  /* ------------------------------------------------------------------ */

  async testConnection() {
    const settings = this.settings()
    const e = settings.effective
    const steps = []
    let creds = null
    let client = null
    const run = async (id, label, fn) => {
      const started = Date.now()
      try {
        const detail = await fn()
        steps.push({ id, label, ok: true, detail: detail || '', ms: Date.now() - started })
        return true
      } catch (error) {
        steps.push({ id, label, ok: false, detail: errorMessage(error), ms: Date.now() - started })
        return false
      }
    }

    const credsOk = await run('credentials', '存储凭据', async () => {
      if (!e.credentialFile) throw new Error('未配置凭据文件路径')
      // Re-parse to make sure the wizard result is current.
      const current = this.settings().effective
      if (!current.accessKeyId || !current.accessKeySecret) throw new Error(current.credentialError || '未解析到 RAM AK/SK')
      if (!current.roleArn) throw new Error('未配置 RoleArn')
      if (!current.bucket) throw new Error('未配置 Bucket')
      if (!current.endpoint) throw new Error('未配置 Endpoint/Region')
      return `已读取凭据文件：AccessKeyId ${current.accessKeyId.slice(0, 6)}…，RoleArn ${current.roleArn}`
    })
    if (!credsOk) {
      this.lastTest = { ok: false, steps, testedAt: Date.now() }
      return this.lastTest
    }
    const stsOk = await run('sts', 'STS AssumeRole', async () => {
      creds = await assumeRole({
        accessKeyId: e.accessKeyId,
        accessKeySecret: e.accessKeySecret,
        roleArn: e.roleArn,
        roleSessionName: roleSessionNameFor(e, 'dshoss-test'),
        durationSeconds: e.stsDurationSeconds || 3600,
      })
      client = new OssClient({
        accessKeyId: creds.accessKeyId,
        accessKeySecret: creds.accessKeySecret,
        securityToken: creds.securityToken,
        bucket: e.bucket,
        endpoint: e.endpoint,
      })
      return `AssumeRole 成功，凭证有效期至 ${creds.expiration}${creds.assumedRoleArn ? `，角色 ${creds.assumedRoleArn}` : ''}`
    })
    const listOk = stsOk && await run('list', 'List（前缀列举）', async () => {
      const objects = await client.listObjects(e.effectivePrefix, { maxKeys: 1 })
      return `ListObjects 成功，前缀 ${e.effectivePrefix} 下可列举（本页 ${objects.length} 个对象）`
    })
    if (listOk) {
      await run('rw', '读写删（Put/Get/Delete）', async () => {
        const probeKey = `${e.effectivePrefix}.probe-${Date.now()}-${randomId(4)}`
        const marker = `dsh-oss-mobile-probe:${Date.now()}`
        try {
          const put = await client.putObject(probeKey, marker, { contentType: 'text/plain' })
          const got = await client.getObject(probeKey)
          if (got.status !== 200) throw new Error(`读取探针对象失败 (${got.status})`)
          if (got.text !== marker) throw new Error('读取探针对象内容不一致')
          const del = await client.deleteObject(probeKey)
          if (del.status !== 204 && del.status !== 200) throw new Error(`删除探针对象失败 (${del.status})`)
          return `PUT/GET/DELETE 成功${put.etag ? `，ETag ${put.etag.slice(0, 12)}…` : ''}`
        } catch (error) {
          try { await client.deleteObject(probeKey) } catch { /* best effort */ }
          throw error
        }
      })
    }
    await run('cors', 'CORS 规则', async () => {
      if (!client) throw new Error('STS 未成功，无法检查 CORS')
      const cors = await client.getBucketCors()
      if (!cors.exists || cors.rules.length === 0) throw new Error('Bucket 未配置 CORS 规则，手机 PWA 无法跨域访问 OSS')
      const pwaOrigin = new URL(this.pwaUrl(settings)).origin
      const appOrigin = 'https://appassets.local'
      const requiredMethods = ['GET', 'PUT', 'DELETE']
      const requiredHeaders = ['x-oss-date', 'x-oss-security-token', 'authorization', 'content-type']
      const problems = []
      for (const rule of cors.rules) {
        const originOk = rule.allowedOrigins.some(origin => origin === '*' || origin === 'http://*' || origin === appOrigin || origin === pwaOrigin)
        const methodsOk = requiredMethods.every(method => rule.allowedMethods.includes(method))
        const headersOk = rule.allowedHeaders.includes('*')
          || requiredHeaders.every(header => rule.allowedHeaders.map(item => item.toLowerCase()).includes(header))
        const exposeOk = rule.exposeHeaders.map(item => item.toLowerCase()).includes('etag')
        if (originOk && methodsOk && headersOk && exposeOk) {
          return `CORS 规则满足要求（Origin ${rule.allowedOrigins.join(', ')}；Methods ${rule.allowedMethods.join(', ')}；Expose ETag）`
        }
        if (!originOk) problems.push(`不允许来源 ${appOrigin}（或 ${pwaOrigin}）`)
        if (!methodsOk) problems.push(`缺少方法 ${requiredMethods.filter(m => !rule.allowedMethods.includes(m)).join('/')}`)
        if (!headersOk) problems.push('未允许所需请求头')
        if (!exposeOk) problems.push('未暴露 ETag')
      }
      throw new Error(`没有可用的 CORS 规则（${[...new Set(problems)].join('；')}）`)
    })
    const ok = steps.every(step => step.ok)
    this.lastTest = { ok, steps, testedAt: Date.now() }
    return this.lastTest
  }

  /* ------------------------------------------------------------------ */
  /* pending approvals/questions                                         */
  /* ------------------------------------------------------------------ */

  pendingView(sessionId) {
    const list = []
    for (const entry of this.pending.values()) {
      if (sessionId !== undefined && entry.sessionId !== sessionId) continue
      const base = {
        id: entry.id,
        kind: entry.kind,
        sessionId: entry.sessionId,
        createdAt: entry.createdAt,
      }
      if (entry.kind === 'approval') {
        list.push({
          ...base,
          toolName: entry.toolName,
          ...(entry.callId !== undefined ? { callId: entry.callId } : {}),
          ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
          ...(entry.displayReason !== undefined ? { displayReason: entry.displayReason } : {}),
        })
      } else {
        list.push({
          ...base,
          ...(entry.callId !== undefined ? { callId: entry.callId } : {}),
          questions: entry.questions,
        })
      }
    }
    return list
  }

  pushResolution(resolution) {
    this.resolutionSeq += 1
    this.resolutions.push({ seq: this.resolutionSeq, at: Date.now(), ...resolution })
    if (this.resolutions.length > 200) this.resolutions = this.resolutions.slice(-200)
  }

  getResolutions(since) {
    const cursor = Number.isFinite(Number(since)) ? Number(since) : 0
    const cutoff = Date.now() - 10 * 60 * 1000
    const items = this.resolutions.filter(item => item.seq > cursor && item.at >= cutoff)
    return { items, nextSeq: this.resolutionSeq, now: Date.now() }
  }

  /** Race one scoped waterfall request against the phone's answer. */
  async raceWithPhone(entry, next, { abortResult }) {
    const runtime = this.current
    const phone = new Promise(resolve => { entry.resolvePhone = resolve })
    entry.running = true
    this.pending.set(entry.id, entry)
    this.schedulePublish(runtime, 0)
    const local = Promise.resolve().then(() => next())
    local.catch(() => {})
    const stop = new Promise(resolve => {
      entry.stop = () => resolve({ kind: 'stop' })
    })
    let onAbort
    const aborted = entry.signal === undefined ? null : new Promise(resolve => {
      onAbort = () => resolve({ kind: 'abort' })
      entry.signal.addEventListener('abort', onAbort, { once: true })
      if (entry.signal.aborted) onAbort()
    })
    const localOutcome = local.then(
      value => ({ kind: 'local', value }),
      error => ({ kind: 'local-error', error }),
    )
    // A local DSH chain without an answerer resolves immediately with
    // "unavailable" (approvals) or rejects with NO_PROVIDER (questions).
    // Those are not user decisions: keep the request pending so the phone can
    // still answer when no desktop Client is connected.
    const localCandidate = localOutcome.then(result => {
      if (result.kind === 'local-error') {
        if (entry.kind === 'question' && result.error?.code === 'NO_PROVIDER') return new Promise(() => {})
        return result
      }
      if (entry.kind === 'approval' && result.value === 'unavailable') return new Promise(() => {})
      return result
    })
    try {
      const candidates = [
        phone.then(value => ({ kind: 'phone', value })),
        localCandidate,
        stop,
      ]
      if (aborted) candidates.push(aborted)
      const winner = await Promise.race(candidates)
      if (winner.kind === 'phone') {
        entry.settled = true
        return { source: 'phone', value: winner.value }
      }
      if (winner.kind === 'local') {
        entry.settled = true
        return { source: 'local', value: winner.value }
      }
      if (winner.kind === 'local-error') {
        entry.settled = true
        throw winner.error
      }
      if (winner.kind === 'abort') {
        entry.settled = true
        return { source: 'abort', value: abortResult }
      }
      // Plugin unloaded or reconfigured: leave the decision to the local chain.
      entry.settled = true
      return { source: 'local', value: await local }
    } finally {
      entry.stop = undefined
      if (onAbort && entry.signal) entry.signal.removeEventListener('abort', onAbort)
      this.pending.delete(entry.id)
      this.schedulePublish(this.current, 0)
    }
  }

  async handleApproval(req, next) {
    if (!this.isReady() || !req || !req.agent?.session?.id) return next()
    const entry = {
      id: `ap-${randomId(9)}`,
      kind: 'approval',
      sessionId: req.agent.session.id,
      ...(req.callId !== undefined ? { callId: req.callId } : {}),
      toolName: safeString(req.toolName, 'tool'),
      ...(typeof req.reason === 'string' ? { reason: req.reason } : {}),
      ...(req.displayReason && typeof req.displayReason === 'object' ? { displayReason: req.displayReason } : {}),
      signal: req.signal,
      createdAt: Date.now(),
      claimed: false,
      settled: false,
    }
    try {
      const winner = await this.raceWithPhone(entry, next, { abortResult: 'cancelled' })
      if (winner.source === 'phone') {
        const outcome = winner.value === 'allowed-once' || winner.value === 'rejected' ? winner.value : 'rejected'
        this.pushResolution({
          sessionId: entry.sessionId,
          kind: 'approval',
          ...(entry.callId !== undefined ? { callId: entry.callId } : {}),
          toolName: entry.toolName,
          outcome,
        })
        return outcome
      }
      if (winner.source === 'abort') return 'cancelled'
      return winner.value
    } catch (error) {
      // A failed local chain fails closed like the approval service itself.
      return 'unavailable'
    }
  }

  async handleQuestion(req, next) {
    if (!this.isReady() || !req || !req.agent?.session?.id) return next()
    const questions = Array.isArray(req.questions) ? req.questions.map(safeQuestion).filter(Boolean) : []
    if (questions.length === 0) return next()
    const entry = {
      id: `qu-${randomId(9)}`,
      kind: 'question',
      sessionId: req.agent.session.id,
      ...(req.wait?.callId !== undefined ? { callId: req.wait.callId } : {}),
      questions,
      signal: req.signal,
      createdAt: Date.now(),
      claimed: false,
      settled: false,
    }
    try {
      const winner = await this.raceWithPhone(entry, next, { abortResult: null })
      if (winner.source === 'phone') {
        const answer = winner.value && typeof winner.value === 'object' ? winner.value : { answers: [] }
        this.pushResolution({
          sessionId: entry.sessionId,
          kind: 'question',
          ...(entry.callId !== undefined ? { callId: entry.callId } : {}),
          pendingId: entry.id,
          questionIds: entry.questions.map(question => question.id),
          answer,
        })
        return answer
      }
      if (winner.source === 'abort') {
        throw entry.signal?.reason ?? new Error('question was aborted')
      }
      return winner.value
    } catch (error) {
      throw error
    }
  }

  /* ------------------------------------------------------------------ */
  /* publishing state                                                    */
  /* ------------------------------------------------------------------ */

  handleAssistantStream(payload) {
    const agent = payload?.agent
    const frame = payload?.frame
    const sessionId = agent?.session?.id || agent?.id
    if (!sessionId || !frame) return
    const previous = this.liveStreams.get(sessionId)
    if (frame.type === 'start') {
      this.liveStreams.set(sessionId, { phase: 'thinking', startedAt: Date.now() })
      this.markLiveDirty()
      return
    }
    if (frame.type === 'end') {
      if (this.liveStreams.delete(sessionId)) this.markLiveDirty()
      return
    }
    if (frame.type !== 'chunk') return
    const chunk = frame.chunk && typeof frame.chunk === 'object' ? frame.chunk : {}
    let phase = previous?.phase || 'thinking'
    let toolName = previous?.toolName
    if (chunk.type === 'block-start') {
      phase = chunk.blockType === 'reasoning' ? 'thinking'
        : chunk.blockType === 'text' ? 'writing'
          : chunk.blockType === 'tool-call' ? 'preparing-tool'
            : 'processing'
    } else if (chunk.type === 'reasoning-delta') {
      phase = 'thinking'
    } else if (chunk.type === 'text-delta') {
      phase = 'writing'
    } else if (chunk.type === 'tool-call-delta') {
      phase = 'preparing-tool'
      if (typeof chunk.name === 'string' && chunk.name) toolName = chunk.name
    } else {
      return
    }
    if (previous?.phase === phase && previous?.toolName === toolName) return
    this.liveStreams.set(sessionId, {
      phase,
      ...(toolName ? { toolName } : {}),
      startedAt: previous?.startedAt ?? Date.now(),
    })
    this.markLiveDirty()
  }

  handleSessionEvent(session, event) {
    const sessionId = session?.id
    if (sessionId && (event?.type === 'turn/end' || event?.type === 'turn/start')) {
      this.liveStreams.delete(sessionId)
    }
    this.markDirty()
  }

  markLiveDirty() {
    const runtime = this.current
    if (!runtime || runtime.abort.signal.aborted) return
    // During token streaming, do not defer an already scheduled publish; it
    // captures the latest phase and avoids one OSS write per token chunk.
    if (runtime.publishTimer) return
    this.schedulePublish(runtime, 800)
  }

  markDirty() {
    const runtime = this.current
    if (!runtime || runtime.abort.signal.aborted) return
    this.schedulePublish(runtime, 450)
  }

  schedulePublish(runtime, delay = 450) {
    if (!runtime || runtime !== this.current || runtime.abort.signal.aborted) return
    if (runtime.publishTimer) clearTimeout(runtime.publishTimer)
    runtime.publishTimer = setTimeout(() => {
      runtime.publishTimer = null
      void this.publish(runtime)
    }, delay)
    if (runtime.publishTimer.unref) runtime.publishTimer.unref()
  }

  readWorkspaceState() {
    const registry = this.ctx.workspaceRegistry
    if (!registry) return { available: false, workspaces: [], archivedSessionIds: [], pinnedSessionIds: [] }
    try {
      return {
        available: true,
        workspaces: registry.list().map(workspace => ({
          id: String(workspace.id),
          title: workspace.title || '',
          path: workspace.path || '',
          sessionIds: Array.from(workspace.sessionIds || [], id => String(id)),
        })),
        archivedSessionIds: Array.from(registry.archivedSessionIds || [], id => String(id)),
        pinnedSessionIds: Array.from(registry.pinnedSessionIds || [], id => String(id)),
      }
    } catch (error) {
      this.logWarn('[dsh-oss-mobile] workspace registry read failed:', errorMessage(error))
      return { available: false, workspaces: [], archivedSessionIds: [], pinnedSessionIds: [] }
    }
  }

  async syncCatalogs(runtime) {
    if (!runtime.catalogsDirty && runtime.catalogs) return runtime.catalogs
    const ctx = this.ctx
    let models = { default: null, groups: [] }
    try {
      const catalog = await ctx.modelController.catalog()
      if (catalog) {
        models = {
          default: catalog.default ? {
            provider: catalog.default.provider,
            model: catalog.default.model,
            ...(catalog.default.reasoningEffort !== undefined ? { reasoningEffort: catalog.default.reasoningEffort } : {}),
          } : null,
          groups: (catalog.groups || []).map(group => ({
            id: group.id,
            name: group.name,
            models: (group.models || []).map(model => ({
              id: model.id,
              name: model.name,
              ...(model.reasoning ? {
                reasoning: {
                  defaultEffort: model.reasoning.defaultEffort,
                  efforts: (model.reasoning.efforts || []).map(effort => ({ id: effort.id, name: effort.name })),
                },
              } : {}),
            })),
          })),
        }
      }
    } catch (error) {
      this.logWarn('[dsh-oss-mobile] model catalog failed:', errorMessage(error))
    }
    let permissions = { options: [], defaultPreset: null }
    try {
      const catalog = ctx.permissionPresets?.catalog?.()
      if (catalog) {
        permissions = {
          defaultPreset: catalog.defaultPreset,
          options: (catalog.options || []).map(option => ({
            value: option.value,
            name: option.name,
            ...(option.description ? { description: option.description } : {}),
          })),
        }
      }
    } catch (error) {
      this.logWarn('[dsh-oss-mobile] permission catalog failed:', errorMessage(error))
    }
    let commands = []
    try {
      const agents = ctx.agents.list()
      const agent = agents.find(item => item?.session?.id) || agents[0]
      if (agent) {
        const listed = await Promise.resolve(ctx.commands.list(agent))
        commands = (listed || []).map(command => ({
          name: command.name,
          description: command.description,
          ...(command.input?.hint ? { hint: command.input.hint, attachments: command.input.attachments === true } : {}),
        }))
      }
    } catch (error) {
      this.logWarn('[dsh-oss-mobile] command catalog failed:', errorMessage(error))
    }
    runtime.catalogs = { models, permissions, commands }
    runtime.catalogsDirty = false
    return runtime.catalogs
  }

  async readEvents(runtime, sessionId) {
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    return Array.isArray(snapshot?.events) ? snapshot.events : []
  }

  queueFromInbox(inbox) {
    const result = []
    const collect = (target, placement, steerable) => {
      const list = Array.isArray(inbox?.[target]) ? inbox[target] : []
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue
        const source = raw.source && typeof raw.source === 'object' ? raw.source : {}
        if (source.kind !== 'user' && source.kind !== 'retry') continue
        if (typeof raw.id !== 'string' || raw.id === '') continue
        const text = queueTextFromContent(raw.content)
        const files = queueFilesFromContent(raw.content)
        if (text === '' && files.length === 0) continue
        result.push({
          id: raw.id,
          text,
          ...(files.length > 0 ? { files } : {}),
          placement,
          steerable,
        })
      }
    }
    collect('next-step', 'steer', false)
    collect('next-turn', 'queued', true)
    return result
  }

  liveProjectionValues(session) {
    const keys = ['title', 'goal', 'permissions', 'modelSelection', 'contextPressure', 'tokenUsage', 'inbox']
    try {
      const snapshot = this.ctx.sessionProjections.getProjections(session, keys)
      return snapshot.values || {}
    } catch (error) {
      this.logWarn('[dsh-oss-mobile] projections failed:', errorMessage(error))
      return {}
    }
  }

  async uploadArtifacts(runtime, sessionId, events, summary) {
    const timeline = buildTimeline(events)
    const cwd = summary.cwd
      || this.ctx.sessions.get(sessionId)?.header?.cwd
      || this.ctx.workingDirectory?.defaultDirectory
      || process.cwd()
    const results = []
    const seen = new Set()
    let count = 0
    for (const artifact of timeline.artifacts) {
      if (count >= MAX_ARTIFACTS_PER_SESSION) break
      try {
        const target = await this.ctx.fs.resolve(artifact.path, { cwd, signal: runtime.abort.signal })
        const hostPath = this.ctx.fs.processPath(target)
        const info = await this.ctx.fs.stat(target, runtime.abort.signal)
        if (!info || info.type !== 'file') continue
        const maxBytes = runtime.settings.effective.maxArtifactBytes
        const name = baseName(hostPath)
        const mime = guessMime(name)
        let updatedAt
        try {
          const local = fs.statSync(hostPath)
          if (Number.isFinite(local.mtimeMs)) updatedAt = local.mtimeMs
        } catch { /* remote/virtual paths fall back to no timestamp */ }
        const size = Number.isFinite(info.size) && info.size >= 0 ? info.size : null
        const chunked = size !== null && size > ARTIFACT_CHUNK_THRESHOLD
        let entry
        if (chunked) {
          if (size > maxBytes) throw new Error(`文件大小 ${size} 超过产物上限 ${maxBytes}`)
          const chunkCount = Math.max(1, Math.ceil(size / ARTIFACT_CHUNK_SIZE))
          const digest = crypto.createHash('sha256')
          let hashedBytes = 0
          for (let offset = 0; offset < size; offset += ARTIFACT_CHUNK_SIZE) {
            const length = Math.min(ARTIFACT_CHUNK_SIZE, size - offset)
            const chunk = await this.ctx.fs.readByteRange(target, { offset, length }, runtime.abort.signal)
            if (!chunk || chunk.length === 0) break
            digest.update(chunk)
            hashedBytes += chunk.length
            if (chunk.length < length) break
          }
          if (hashedBytes !== size) throw new Error('文件大小在读取过程中发生变化')
          const contentHash = digest.digest('hex').slice(0, 16)
          const id = artifactId(sessionId, hostPath, contentHash)
          if (seen.has(id)) continue
          seen.add(id)
          const chunkedCacheKey = `${id}:chunked`
          const legacyKey = `${runtime.settings.effective.effectivePrefix}artifacts/${id}`
          let legacyExists = runtime.artifacts.has(id)
          let chunkedExists = !legacyExists && runtime.artifacts.has(chunkedCacheKey)
          if (!legacyExists && !chunkedExists) {
            // First and last chunks prove a complete sequential upload.
            try {
              const first = await runtime.oss.headObject(
                artifactChunkKey(runtime.settings.effective.effectivePrefix, id, 0),
                { signal: runtime.abort.signal },
              )
              const last = chunkCount === 1
                ? first
                : await runtime.oss.headObject(
                  artifactChunkKey(runtime.settings.effective.effectivePrefix, id, chunkCount - 1),
                  { signal: runtime.abort.signal },
                )
              chunkedExists = first.status === 200 && last.status === 200
            } catch {
              chunkedExists = false
            }
            // Existing artifacts uploaded by an older Host remain valid single
            // objects. The phone decrypts them and streams the result to Android
            // in small bridge chunks, so they do not need an expensive re-upload.
            if (!chunkedExists) {
              try {
                const head = await runtime.oss.headObject(legacyKey, { signal: runtime.abort.signal })
                legacyExists = head.status === 200
              } catch {
                legacyExists = false
              }
            }
          }
          if (chunkedExists || !legacyExists) {
            if (!chunkedExists) {
              for (let index = 0; index < chunkCount; index += 1) {
                const offset = index * ARTIFACT_CHUNK_SIZE
                const length = Math.min(ARTIFACT_CHUNK_SIZE, size - offset)
                const chunk = await this.ctx.fs.readByteRange(target, { offset, length }, runtime.abort.signal)
                if (!chunk || chunk.length !== length) throw new Error('读取产物分块失败')
                await runtime.oss.putObject(
                  artifactChunkKey(runtime.settings.effective.effectivePrefix, id, index),
                  encryptBinary(this.state.pairingKey, artifactChunkAad(id, index), chunk),
                  { contentType: 'application/octet-stream', signal: runtime.abort.signal },
                )
              }
            }
            entry = {
              id,
              name,
              size,
              mime,
              ...(updatedAt ? { updatedAt } : {}),
              chunked: true,
              chunkSize: ARTIFACT_CHUNK_SIZE,
              chunks: chunkCount,
            }
            runtime.artifacts.set(chunkedCacheKey, {
              ...entry,
              key: `${runtime.settings.effective.effectivePrefix}artifacts/${id}/`,
              uploadedAt: Date.now(),
            })
          } else {
            entry = { id, name, size, mime, ...(updatedAt ? { updatedAt } : {}) }
            runtime.artifacts.set(id, { ...entry, key: legacyKey, uploadedAt: Date.now() })
          }
        } else {
          const bytes = await this.ctx.fs.readBytes(target, runtime.abort.signal, maxBytes)
          const contentHash = sha256Hex(bytes).slice(0, 16)
          const id = artifactId(sessionId, hostPath, contentHash)
          if (seen.has(id)) continue
          seen.add(id)
          entry = { id, name, size: bytes.length, mime, ...(updatedAt ? { updatedAt } : {}) }
          const key = `${runtime.settings.effective.effectivePrefix}artifacts/${id}`
          let exists = runtime.artifacts.has(id)
          if (!exists) {
            // Content-addressed ids let a restarted Host skip re-uploading objects
            // that already exist in OSS (the file bytes changed => a new id).
            try {
              const head = await runtime.oss.headObject(key, { signal: runtime.abort.signal })
              exists = head.status === 200
            } catch {
              exists = false
            }
          }
          if (!exists) {
            await runtime.oss.putObject(key, encryptBinary(this.state.pairingKey, `artifact:${id}`, bytes), {
              contentType: 'application/octet-stream',
              signal: runtime.abort.signal,
            })
          }
          runtime.artifacts.set(id, { ...entry, key, uploadedAt: Date.now() })
        }
        results.push(entry)
        count += 1
      } catch (error) {
        this.logWarn('[dsh-oss-mobile] artifact upload skipped:', errorMessage(error))
      }
    }
    return results
  }

  async sessionPayload(runtime, summary) {
    const sessionId = summary.sessionId
    const live = this.ctx.sessions.get(sessionId)
    const summaryValues = summary.projections?.values && typeof summary.projections.values === 'object'
      ? summary.projections.values
      : {}
    let projectionValues = { ...summaryValues }
    if (live) {
      try { projectionValues = { ...projectionValues, ...this.liveProjectionValues(live) } } catch { /* keep summary hints */ }
    }
    const queue = this.queueFromInbox(projectionValues.inbox)
    const projectedTokenUsage = normalizeTokenUsage(projectionValues.tokenUsage)
    const cacheKey = [
      summary.projections?.kind || 'none',
      summary.projections?.asOfSeq ?? -1,
      summary.updatedAt ?? 0,
      summary.running ? '1' : '0',
      summary.title ?? '',
      JSON.stringify(queue),
      JSON.stringify(projectedTokenUsage),
    ].join(':')
    const cached = runtime.sessionCache.get(sessionId)
    if (cached && cached.cacheKey === cacheKey) return cached

    const events = await this.readEvents(runtime, sessionId)
    const timeline = buildTimeline(events)
    const meta = summarizeEvents(events)
    const subagentCatalog = subagentCatalogFromEvents(events)
    const subagentIdentity = subagentIdentityFromEvents(events)
    const tokenUsage = projectedTokenUsage || meta.tokenUsage || null
    const activeTools = activeToolCallsFromEvents(events)
    const title = (typeof projectionValues.title === 'string' && projectionValues.title)
      || meta.title
      || fallbackTitle(events)
    let model = meta.model
    if (projectionValues.modelSelection) {
      const selection = projectionValues.modelSelection.next || projectionValues.modelSelection.lastUsed
      if (selection && selection.provider && selection.model) model = selection
    }
    let permission = meta.permission
    if (projectionValues.permissions && typeof projectionValues.permissions.currentValue === 'string') {
      permission = { currentValue: projectionValues.permissions.currentValue }
    }
    let goal = meta.goal
    if (Object.prototype.hasOwnProperty.call(projectionValues, 'goal')) {
      const projection = projectionValues.goal
      if (projection && projection.goal) {
        goal = {
          id: projection.goal.id,
          objective: projection.goal.objective,
          phase: projection.goal.phase,
          revision: projection.goal.revision,
          roundsStarted: projection.roundsStarted,
          maxGoalRounds: projection.goal.maxGoalRounds,
          updatedAt: projection.updatedAt || projection.goal.updatedAt,
        }
      } else if (projection === null) {
        goal = null
      }
    }
    let context = meta.context
    if (projectionValues.contextPressure && typeof projectionValues.contextPressure === 'object') {
      const pressure = projectionValues.contextPressure
      const next = {}
      if (typeof pressure.pressureTokens === 'number') next.pressureTokens = pressure.pressureTokens
      if (typeof pressure.projectedTokens === 'number') next.projectedTokens = pressure.projectedTokens
      if (typeof pressure.contextWindow === 'number') next.contextWindow = pressure.contextWindow
      if (Object.keys(next).length > 0) context = next
    }

    const artifacts = await this.uploadArtifacts(runtime, sessionId, events, summary)
    const payload = {
      v: 1,
      id: sessionId,
      title,
      updatedAt: summary.updatedAt,
      items: timeline.items,
      artifacts,
    }
    const serialized = JSON.stringify(payload)
    const hash = sha256Hex(serialized)
    let sessionEtag = cached?.sessionEtag ?? null
    if (cached?.payloadHash !== hash || !sessionEtag) {
      const key = `${runtime.settings.effective.effectivePrefix}sessions/${encodeKey(sessionId)}.json`
      const result = await runtime.oss.putObject(
        key,
        encryptJson(this.state.pairingKey, `session:${sessionId}`, payload),
        { contentType: 'application/octet-stream', signal: runtime.abort.signal },
      )
      sessionEtag = result.etag || sha256Hex(serialized).slice(0, 16)
    }
    const entry = {
      cacheKey,
      title,
      updatedAt: summary.updatedAt,
      items: timeline.items,
      artifacts,
      sessionEtag,
      payloadHash: hash,
      model,
      permission,
      goal,
      context,
      tokenUsage,
      queue,
      activeTools,
      lastSeq: timeline.lastSeq,
      lastActivityAt: Math.max(meta.lastActivityAt || 0, summary.updatedAt || 0),
      subagentCatalog,
      subagentIdentity,
    }
    runtime.sessionCache.set(sessionId, entry)
    return entry
  }

  liveStateFor(runtime, summary, entry) {
    if (!summary?.running) return null
    const activeTools = entry?.activeTools || []
    const stream = this.liveStreams.get(summary.sessionId)
    if (activeTools.length > 0) return { phase: 'tool', tools: activeTools.map(tool => ({ name: tool.name })) }
    if (stream && stream.phase) return { phase: stream.phase, ...(stream.toolName ? { toolName: stream.toolName } : {}) }
    return { phase: 'processing' }
  }

  async publish(runtime) {
    if (!runtime || runtime !== this.current || runtime.abort.signal.aborted || !runtime.configured) return
    if (runtime.publishing) {
      runtime.publishAgain = true
      return
    }
    runtime.publishing = true
    try {
      await this.ensureSts(runtime, false)
      const catalogs = await this.syncCatalogs(runtime)
      const workspaceState = this.readWorkspaceState()
      const archivedSessionIds = new Set(workspaceState.archivedSessionIds)
      const listed = await this.ctx.sessionController.list({}, runtime.abort.signal)
      const allSummaries = Array.isArray(listed?.items) ? listed.items : []
      const summaries = allSummaries
        .filter(summary => summary.origin !== 'subagent')
        .filter(summary => !summary.blank || summary.running)
        .filter(summary => !archivedSessionIds.has(String(summary.sessionId)))
        .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
        .slice(0, MAX_SESSIONS)
      runtime.subagentIds = new Set(
        allSummaries
          .filter(summary => summary.origin === 'subagent')
          .map(summary => String(summary.sessionId)),
      )
      runtime.subagentsLoaded = true

      // Parent catalogs are durable facts in the parent log; projections are
      // available for both live and cold Sessions, and the event log fills any
      // missing historical cache entries once the parent payload is read.
      const catalogByParent = new Map()
      const addCatalogEntries = (parentId, entries) => {
        if (!parentId || !Array.isArray(entries) || entries.length === 0) return false
        const current = catalogByParent.get(parentId) || []
        const byId = new Map(current.map(entry => [entry.id, entry]))
        let changed = false
        for (const raw of entries) {
          if (!raw || typeof raw !== 'object') continue
          const id = limitedText(
            typeof raw.id === 'string' ? raw.id : (typeof raw.childId === 'string' ? raw.childId : ''),
            200,
          )
          if (!id) continue
          const mode = normalizeSubagentMode(raw.mode)
          const createdAt = Number.isFinite(raw.createdAt)
            ? raw.createdAt
            : (Number.isFinite(raw.childCreatedAt) ? raw.childCreatedAt : 0)
          const label = limitedText(raw.label, 500)
          const name = limitedText(raw.name, 120)
          byId.set(id, {
            ...(byId.get(id) || {}),
            id,
            createdAt,
            mode,
            ...(label ? { label } : {}),
            ...(name ? { name } : {}),
          })
          changed = true
        }
        if (changed) catalogByParent.set(parentId, [...byId.values()])
        return changed
      }
      for (const summary of allSummaries) {
        addCatalogEntries(String(summary.sessionId), summary.projections?.values?.subagentCatalog)
      }

      const indexSessions = []
      let sessionFailure = null
      for (const summary of summaries) {
        if (runtime.abort.signal.aborted) return
        let entry
        try {
          entry = await this.sessionPayload(runtime, summary)
        } catch (error) {
          this.logWarn(`[dsh-oss-mobile] session ${summary.sessionId} sync failed:`, errorMessage(error))
          sessionFailure = `会话 ${summary.sessionId} 同步失败：${errorMessage(error)}`
          const cached = runtime.sessionCache.get(summary.sessionId)
          if (!cached) continue
          entry = cached
        }
        addCatalogEntries(String(summary.sessionId), entry.subagentCatalog)
        const pending = this.pendingView(summary.sessionId)
        const live = this.liveStateFor(runtime, summary, entry)
        indexSessions.push({
          id: summary.sessionId,
          title: entry.title,
          updatedAt: summary.updatedAt,
          lastActivityAt: Math.max(summary.updatedAt || 0, entry.lastActivityAt || 0),
          running: summary.running === true,
          agentAvailable: summary.agentAvailable === true,
          blank: summary.blank === true,
          model: entry.model || null,
          permission: entry.permission || null,
          goal: entry.goal || null,
          context: entry.context || null,
          tokenUsage: entry.tokenUsage || null,
          pending,
          live,
          queue: entry.queue || [],
          artifacts: entry.artifacts || [],
          sessionEtag: entry.sessionEtag || null,
          lastSeq: entry.lastSeq,
          itemCount: entry.items?.length ?? 0,
        })
      }
      // Phone default ordering is newest conversation activity first, not only
      // the latest human prompt time carried by summary.updatedAt.
      indexSessions.sort((left, right) => (right.lastActivityAt || 0) - (left.lastActivityAt || 0))

      const summaryById = new Map(allSummaries.map(summary => [String(summary.sessionId), summary]))
      const childrenByParent = new Map()
      for (const summary of allSummaries) {
        if (summary.origin !== 'subagent') continue
        const parentId = typeof summary.parentSessionId === 'string' ? summary.parentSessionId : ''
        if (!parentId) continue
        const children = childrenByParent.get(parentId) || []
        children.push(summary)
        childrenByParent.set(parentId, children)
      }
      const directDescriptors = (parentId) => {
        const byId = new Map()
        for (const raw of catalogByParent.get(parentId) || []) {
          byId.set(raw.id, { ...raw, summary: summaryById.get(raw.id) })
        }
        for (const summary of childrenByParent.get(parentId) || []) {
          const id = String(summary.sessionId)
          const existing = byId.get(id) || { id, createdAt: 0, mode: 'unknown' }
          const identity = normalizeSubagentIdentity(summary.projections?.values?.subagent)
          const mode = existing.mode !== 'unknown' ? existing.mode : (identity?.mode || 'unknown')
          const label = existing.label || identity?.label
          byId.set(id, {
            ...existing,
            id,
            mode,
            ...(label ? { label } : {}),
            summary,
          })
        }
        return [...byId.values()]
      }
      const childSort = (left, right) => {
        const leftRunning = left.summary?.running === true ? 1 : 0
        const rightRunning = right.summary?.running === true ? 1 : 0
        if (leftRunning !== rightRunning) return rightRunning - leftRunning
        const leftUpdated = left.summary?.updatedAt || left.createdAt || 0
        const rightUpdated = right.summary?.updatedAt || right.createdAt || 0
        if (leftUpdated !== rightUpdated) return rightUpdated - leftUpdated
        return (right.createdAt || 0) - (left.createdAt || 0)
      }

      const selectedSubagents = []
      const selectedIds = new Set()
      const perRootCounts = new Map()
      const pendingParents = summaries.map(summary => ({
        parentId: String(summary.sessionId),
        rootId: String(summary.sessionId),
      }))
      let subagentTotal = 0
      let changed = true
      while (changed && subagentTotal < MAX_SUBAGENTS) {
        changed = false
        for (let index = 0; index < pendingParents.length && subagentTotal < MAX_SUBAGENTS; index += 1) {
          const { parentId, rootId } = pendingParents[index]
          if ((perRootCounts.get(rootId) || 0) >= MAX_SUBAGENTS_PER_ROOT) continue
          for (const descriptor of directDescriptors(parentId).sort(childSort)) {
            if (subagentTotal >= MAX_SUBAGENTS) break
            if ((perRootCounts.get(rootId) || 0) >= MAX_SUBAGENTS_PER_ROOT) break
            if (selectedIds.has(descriptor.id)) continue
            selectedIds.add(descriptor.id)
            selectedSubagents.push({
              ...descriptor,
              parentSessionId: parentId,
              rootSessionId: rootId,
              loaded: false,
              payloadEntry: null,
            })
            perRootCounts.set(rootId, (perRootCounts.get(rootId) || 0) + 1)
            subagentTotal += 1
            changed = true
            if (descriptor.summary) pendingParents.push({ parentId: descriptor.id, rootId })
          }
        }
        if (!changed) break
        for (const item of selectedSubagents) {
          if (item.loaded) continue
          item.loaded = true
          if (!item.summary) continue
          // Child conversation bodies are requested lazily when the phone
          // opens a child; the index carries only bounded metadata until then.
          if (!(runtime.requestedSessions?.has?.(item.id) || runtime.sessionCache.has(item.id))) continue
          try {
            item.payloadEntry = await this.sessionPayload(runtime, item.summary)
            if (item.payloadEntry?.subagentCatalog) {
              if (addCatalogEntries(item.id, item.payloadEntry.subagentCatalog)) changed = true
            }
          } catch (error) {
            this.logWarn(`[dsh-oss-mobile] subagent ${item.id} sync failed:`, errorMessage(error))
            const cached = runtime.sessionCache.get(item.id)
            if (cached) item.payloadEntry = cached
          }
        }
      }

      const subagents = selectedSubagents.map(item => {
        const summary = item.summary
        const payloadEntry = item.payloadEntry || null
        const childValues = summary?.projections?.values || {}
        const identity = normalizeSubagentIdentity(payloadEntry?.subagentIdentity)
          || normalizeSubagentIdentity(childValues.subagent)
        const mode = normalizeSubagentMode(item.mode !== 'unknown' ? item.mode : identity?.mode)
        const label = limitedText(item.label || identity?.label || '', 500)
        const name = limitedText(item.name || '', 120)
        const external = mode === 'external'
        const timing = subagentTimingView(childValues.subagentTiming)
        const live = summary ? this.liveStateFor(runtime, summary, payloadEntry) : null
        const summaryTitle = typeof childValues.title === 'string' && childValues.title ? childValues.title : ''
        const title = payloadEntry?.title || summaryTitle || label || name || '子智能体'
        const tokenUsage = payloadEntry?.tokenUsage || normalizeTokenUsage(childValues.tokenUsage) || null
        const queue = payloadEntry?.queue || this.queueFromInbox(childValues.inbox)
        return {
          id: item.id,
          origin: 'subagent',
          parentSessionId: item.parentSessionId,
          rootSessionId: item.rootSessionId,
          mode,
          ...(label ? { label } : {}),
          ...(name ? { name } : {}),
          createdAt: item.createdAt || summary?.updatedAt || 0,
          updatedAt: summary?.updatedAt || item.createdAt || 0,
          lastActivityAt: Math.max(summary?.updatedAt || 0, payloadEntry?.lastActivityAt || 0, item.createdAt || 0),
          running: summary?.running === true,
          agentAvailable: summary?.agentAvailable === true,
          external,
          openable: !external && Boolean(summary),
          promptable: !external && Boolean(summary) && mode === 'continuable',
          title,
          ...(timing ? { timing } : {}),
          ...(live ? { live } : {}),
          ...(tokenUsage ? { tokenUsage } : {}),
          ...(queue.length > 0 ? { queue } : {}),
          ...(payloadEntry ? {
            ...(payloadEntry.model ? { model: payloadEntry.model } : {}),
            ...(payloadEntry.permission ? { permission: payloadEntry.permission } : {}),
            ...(payloadEntry.goal ? { goal: payloadEntry.goal } : {}),
            ...(payloadEntry.context ? { context: payloadEntry.context } : {}),
            ...(payloadEntry.artifacts ? { artifacts: payloadEntry.artifacts } : {}),
            ...(payloadEntry.sessionEtag ? { sessionEtag: payloadEntry.sessionEtag } : {}),
            lastSeq: payloadEntry.lastSeq,
            itemCount: payloadEntry.items?.length ?? 0,
          } : { itemCount: 0 }),
        }
      })

      const titleById = new Map()
      for (const session of indexSessions) {
        if (session.title) titleById.set(session.id, session.title)
      }
      for (const child of subagents) {
        const title = child.label || child.name || child.title
        if (title) titleById.set(child.id, title)
      }
      const pendingAll = this.pendingView().map(entry => {
        const title = titleById.get(entry.sessionId)
        return title ? { ...entry, sessionTitle: title } : entry
      })

      const content = {
        v: 1,
        device: {
          id: runtime.settings.effective.deviceId,
          name: runtime.settings.effective.deviceName,
        },
        catalogs,
        sessions: indexSessions,
        subagents,
        pending: pendingAll,
        ...(workspaceState.available ? {
          workspaces: workspaceState.workspaces,
          archivedSessionIds: workspaceState.archivedSessionIds,
          pinnedSessionIds: workspaceState.pinnedSessionIds,
        } : {}),
        commandResults: this.commandResults.slice(-MAX_COMMAND_RESULTS),
      }
      const contentHash = sha256Hex(JSON.stringify(content))
      if (runtime.indexHash !== contentHash) {
        const indexPayload = { ...content, generatedAt: Date.now() }
        const key = `${runtime.settings.effective.effectivePrefix}index.json`
        const result = await runtime.oss.putObject(
          key,
          encryptJson(this.state.pairingKey, 'index', indexPayload),
          { contentType: 'application/octet-stream', signal: runtime.abort.signal },
        )
        runtime.indexHash = contentHash
        runtime.indexEtag = result.etag || null
        runtime.lastIndexSessionCount = indexSessions.length
        runtime.lastIndexSubagentCount = subagents.length
      }
      runtime.lastSyncAt = Date.now()
      runtime.lastError = sessionFailure
      runtime.running = true
    } catch (error) {
      runtime.lastError = errorMessage(error)
      if (error?.name === 'AbortError') return
      this.logWarn('[dsh-oss-mobile] publish failed:', runtime.lastError)
      this.writeStatusFile()
    } finally {
      if (runtime === this.current) this.writeStatusFile()
      runtime.publishing = false
      if (runtime.publishAgain && runtime === this.current && !runtime.abort.signal.aborted) {
        runtime.publishAgain = false
        this.schedulePublish(runtime, 100)
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* commands                                                            */
  /* ------------------------------------------------------------------ */

  recordCommandResult(command, result) {
    const item = {
      id: command.id || randomId(8),
      type: command.type || 'unknown',
      sessionId: result.sessionId ?? command.sessionId ?? null,
      ok: result.ok === true,
      ...(result.text ? { text: result.text } : {}),
      ...(result.error ? { error: result.error } : {}),
      at: Date.now(),
    }
    this.commandResults.push(item)
    if (this.commandResults.length > MAX_COMMAND_RESULTS) {
      this.commandResults = this.commandResults.slice(-MAX_COMMAND_RESULTS)
    }
    return item
  }

  async pollCommands(runtime) {
    if (!runtime || runtime !== this.current || runtime.abort.signal.aborted || !runtime.configured) return
    if (runtime.polling) return
    runtime.polling = true
    try {
      await this.ensureSts(runtime, false)
      const prefix = `${runtime.settings.effective.effectivePrefix}commands/`
      const objects = await runtime.oss.listObjects(prefix, { maxKeys: 50, signal: runtime.abort.signal })
      const keys = objects.map(item => item.key).filter(key => key.endsWith('.json')).sort()
      for (const key of keys) {
        if (runtime.abort.signal.aborted || this.current !== runtime) return
        const id = key.slice(prefix.length, -'.json'.length)
        let command
        try {
          const response = await runtime.oss.getObject(key, { signal: runtime.abort.signal })
          if (response.status === 404) continue
          command = decryptJson(this.state.pairingKey, `command:${id}`, response.text)
        } catch (error) {
          // A command from an old pairing key can never be read again. Drop it.
          const item = this.recordCommandResult({ id, type: 'unknown' }, {
            ok: false,
            error: `无法解密命令（配对密钥可能已更换）：${errorMessage(error)}`,
          })
          this.logWarn('[dsh-oss-mobile] dropped unreadable command:', item.id)
          try { await runtime.oss.deleteObject(key, { signal: runtime.abort.signal }) } catch { /* retry next poll */ }
          this.schedulePublish(runtime, 0)
          continue
        }
        const commandId = typeof command.id === 'string' ? command.id : id
        const result = await this.executeCommand(runtime, { ...command, id: commandId })
        this.recordCommandResult({ ...command, id: commandId }, result)
        try {
          await runtime.oss.deleteObject(key, { signal: runtime.abort.signal })
        } catch (error) {
          this.logWarn('[dsh-oss-mobile] command delete failed:', errorMessage(error))
        }
        this.schedulePublish(runtime, 50)
      }
    } catch (error) {
      if (!runtime.abort.signal.aborted) {
        runtime.lastError = errorMessage(error)
        runtime.running = false
        this.logWarn('[dsh-oss-mobile] command poll failed:', runtime.lastError)
        this.writeStatusFile()
      }
    } finally {
      runtime.polling = false
    }
  }

  async resolveAgent(sessionId) {
    if (!sessionId) throw new Error('缺少 sessionId')
    const result = await this.ctx.sessionController.resolveAgent(sessionId)
    if (result?.error) throw new Error(result.error.message || '会话不存在或无法恢复')
    if (!result?.agent) throw new Error('会话不存在或无法恢复')
    return result.agent
  }

  sessionHeader(sessionId) {
    const live = this.ctx.sessions?.get?.(sessionId)
    return live?.header && typeof live.header === 'object' ? live.header : null
  }

  async readSessionHeader(sessionId) {
    const live = this.sessionHeader(sessionId)
    if (live) return live
    try {
      const snapshot = await this.ctx.sessionQuery?.readSession?.(sessionId)
      if (snapshot?.session && typeof snapshot.session === 'object') return snapshot.session
    } catch { /* caller decides whether the missing header matters */ }
    return null
  }

  async isSubagentSession(sessionId) {
    const id = String(sessionId)
    const runtime = this.current
    if (runtime?.subagentIds?.has?.(id)) return true
    const live = this.sessionHeader(sessionId)
    if (live) return live.origin === 'subagent'
    // Once a list has been published, every addressable child from that list
    // is in subagentIds; avoiding a full cold log read for ordinary sessions.
    if (runtime?.subagentsLoaded) return false
    const header = await this.readSessionHeader(sessionId)
    return header?.origin === 'subagent'
  }

  subagentsService() {
    if (typeof this.ctx.get === 'function') {
      const service = this.ctx.get('subagents')
      if (service) return service
    }
    return this.ctx.subagents
  }

  async resolveSubagentRoot(sessionId) {
    let current = sessionId
    const seen = new Set()
    while (current && !seen.has(current)) {
      seen.add(current)
      const header = await this.readSessionHeader(current)
      if (!header) throw new Error('无法读取子智能体会话信息')
      if (header.origin !== 'subagent') return current
      if (typeof header.parentSession !== 'string' || !header.parentSession) return current
      current = header.parentSession
    }
    throw new Error('子智能体会话归属无效')
  }

  async sendSubagentPrompt(runtime, sessionId, text, command) {
    const subagents = this.subagentsService()
    if (!subagents || typeof subagents.prompt !== 'function') {
      throw new Error('当前 DSH 未启用子智能体服务')
    }
    // Continuable children retain a durable root owner; the live root is the
    // agent through which the child is resumed and woken.
    const rootId = await this.resolveSubagentRoot(sessionId)
    if (rootId) await this.resolveAgent(rootId)
    const requestId = typeof command.requestId === 'string' && command.requestId.length > 0
      ? command.requestId
      : randomId(12)
    try {
      await subagents.prompt({
        requestId,
        childSessionId: sessionId,
        delivery: command.mode === 'steer' ? 'steer' : 'queue',
        content: [{ type: 'text', text }],
        ...(typeof command.timeZone === 'string' && command.timeZone ? { clientTimeZone: command.timeZone } : {}),
      }, runtime.abort.signal)
    } catch (error) {
      throw new Error(subagentErrorText(error))
    }
    this.schedulePublish(runtime, 50)
    return { ok: true, sessionId, text: '已发送', requestId }
  }

  async executeCommand(runtime, command) {
    let sessionId = typeof command.sessionId === 'string' ? command.sessionId : undefined
    try {
      switch (command.type) {
        case 'send': {
          if (!sessionId) {
            // A message without a Session starts a new conversation in the
            // selected workspace (or the default working directory); the
            // result carries the new id.
            const workspaceId = typeof command.workspaceId === 'string' && command.workspaceId
              ? command.workspaceId
              : ''
            const cwd = this.ctx.workingDirectory?.defaultDirectory
            const created = await this.ctx.sessionController.create(
              workspaceId ? { workspaceId } : (cwd ? { cwd } : {}),
            )
            if (!created?.sessionId) throw new Error('无法创建新会话')
            sessionId = created.sessionId
            const hasModel = command.modelProvider !== undefined || command.modelId !== undefined
            if (hasModel) {
              if (typeof command.modelProvider !== 'string' || !command.modelProvider
                || typeof command.modelId !== 'string' || !command.modelId) {
                throw new Error('新会话模型参数无效')
              }
              try {
                await this.ctx.sessionController.selectModel({
                  sessionId,
                  provider: command.modelProvider,
                  model: command.modelId,
                  ...(typeof command.reasoningEffort === 'string' && command.reasoningEffort
                    ? { reasoningEffort: command.reasoningEffort }
                    : {}),
                })
              } catch (error) {
                throw new Error(`设置新会话模型失败：${errorMessage(error)}`)
              }
            }
          }
          if (await this.isSubagentSession(sessionId)) {
            if (Array.isArray(command.uploads) && command.uploads.length > 0) {
              throw new Error('子智能体仅支持文本消息')
            }
            const text = typeof command.text === 'string' ? command.text : ''
            if (!text.trim()) throw new Error('消息不能为空')
            return await this.sendSubagentPrompt(runtime, sessionId, text, command)
          }
          const agent = await this.resolveAgent(sessionId)
          const text = typeof command.text === 'string' ? command.text : ''
          const uploads = Array.isArray(command.uploads) ? command.uploads : []
          if (!text.trim() && uploads.length === 0) throw new Error('消息不能为空')
          const receiptIds = []
          for (const upload of uploads) {
            const uploadId = typeof upload?.id === 'string' ? upload.id : ''
            if (!/^[A-Za-z0-9_-]{6,80}$/.test(uploadId)) throw new Error('上传文件标识无效')
            const key = `${runtime.settings.effective.effectivePrefix}uploads/${uploadId}`
            const response = await runtime.oss.getObject(key, { signal: runtime.abort.signal })
            if (response.status !== 200) throw new Error(`上传文件尚未就绪：${upload?.name || uploadId}`)
            const bytes = decryptBinary(this.state.pairingKey, `upload:${uploadId}`, response.body)
            const staged = await this.ctx.fileUploads.uploadStream({
              sessionId,
              data: (async function* () { yield bytes })(),
              name: typeof upload.name === 'string' && upload.name ? upload.name : `upload-${uploadId}`,
            })
            receiptIds.push(staged.receiptId)
            try { await runtime.oss.deleteObject(key, { signal: runtime.abort.signal }) } catch { /* best effort */ }
          }
          const trimmed = text.trim()
          const slash = /^\/([a-z][a-z0-9_-]*)(?:\s|$)/.exec(trimmed)
          if (slash && this.ctx.commands.find(agent, slash[1])) {
            const attachments = receiptIds.map(receiptId => ({ type: 'file', receiptId }))
            const execution = await this.ctx.commands.execute(agent, trimmed, attachments, runtime.abort.signal)
            if (execution) {
              const ok = execution.result.kind === 'success'
              return {
                ok,
                sessionId,
                text: execution.result.text || (ok ? '命令已执行' : '命令执行失败'),
                ...(execution.result.kind === 'error' && !execution.result.text ? { error: '命令执行失败' } : {}),
              }
            }
          }
          const content = []
          if (trimmed) content.push({ type: 'text', text })
          for (const receiptId of receiptIds) content.push({ type: 'file', receiptId })
          const requestId = typeof command.requestId === 'string' && command.requestId.length > 0
            ? command.requestId
            : randomId(12)
          await this.ctx.sessionController.prompt({
            requestId,
            sessionId,
            mode: command.mode === 'steer' ? 'steer' : 'queue',
            content,
            ...(typeof command.timeZone === 'string' && command.timeZone ? { clientTimeZone: command.timeZone } : {}),
          }, runtime.abort.signal)
          // Make the new inbox/queue entry visible to phones as soon as the
          // prompt was accepted instead of waiting for the generic debounce.
          this.schedulePublish(runtime, 50)
          return { ok: true, sessionId, text: trimmed ? '已发送' : '已发送文件', requestId }
        }
        case 'answer': {
          const entry = this.pending.get(command.pendingId)
          if (!entry) throw new Error('该请求已处理或已失效')
          if (sessionId && entry.sessionId !== sessionId) throw new Error('请求与会话不匹配')
          if (entry.claimed || entry.settled) throw new Error('该请求已由其他端处理')
          if (entry.kind === 'approval') {
            const outcome = command.outcome === 'allowed-once' || command.outcome === 'rejected' ? command.outcome : undefined
            if (!outcome) throw new Error('审批结果无效')
            entry.claimed = true
            entry.resolvePhone(outcome)
            return { ok: true, sessionId: entry.sessionId, text: outcome === 'allowed-once' ? '已批准' : '已拒绝' }
          }
          if (entry.kind === 'question') {
            const answer = command.answer
            if (!answer || typeof answer !== 'object' || !Array.isArray(answer.answers)) throw new Error('回答格式无效')
            entry.claimed = true
            entry.resolvePhone(answer)
            return { ok: true, sessionId: entry.sessionId, text: '已回答' }
          }
          throw new Error('未知的待处理请求类型')
        }
        case 'steerQueued': {
          if (!sessionId) throw new Error('缺少 sessionId')
          if (typeof command.itemId !== 'string' || !command.itemId) throw new Error('缺少排队消息 ID')
          if (await this.isSubagentSession(sessionId)) {
            throw new Error('子智能体不支持将已排队消息立即插入当前回合')
          }
          await this.resolveAgent(sessionId)
          await this.ctx.sessionController.updateQueue({
            sessionId,
            itemId: command.itemId,
            action: { kind: 'steer' },
          })
          this.schedulePublish(runtime, 50)
          return { ok: true, sessionId, text: '已立即发送' }
        }
        case 'selectModel': {
          if (!sessionId) throw new Error('缺少 sessionId')
          if (await this.isSubagentSession(sessionId)) {
            throw new Error('子智能体会话暂不支持在此切换模型')
          }
          if (typeof command.provider !== 'string' || typeof command.model !== 'string' || !command.provider || !command.model) {
            throw new Error('模型参数无效')
          }
          const result = await this.ctx.sessionController.selectModel({
            sessionId,
            provider: command.provider,
            model: command.model,
            ...(typeof command.reasoningEffort === 'string' && command.reasoningEffort
              ? { reasoningEffort: command.reasoningEffort }
              : {}),
          })
          return {
            ok: true,
            sessionId,
            text: `已切换模型：${result.selected?.provider || command.provider}/${result.selected?.model || command.model}`,
          }
        }
        case 'setPermission': {
          if (!sessionId) throw new Error('缺少 sessionId')
          if (await this.isSubagentSession(sessionId)) {
            throw new Error('子智能体继承父会话权限，不能单独切换权限模式')
          }
          if (typeof command.preset !== 'string' || !command.preset) throw new Error('权限模式参数无效')
          await this.resolveAgent(sessionId)
          const result = this.ctx.permissionPresets.setPreset({ sessionId, preset: command.preset })
          return { ok: true, sessionId, text: `已切换权限模式：${result?.currentValue || command.preset}` }
        }
        case 'cancel': {
          if (!sessionId) throw new Error('缺少 sessionId')
          if (await this.isSubagentSession(sessionId)) {
            const subagents = this.subagentsService()
            if (!subagents || typeof subagents.interruptByUser !== 'function') {
              throw new Error('当前 DSH 未启用子智能体服务')
            }
            try {
              await subagents.interruptByUser(sessionId)
            } catch (error) {
              throw new Error(`停止子智能体失败：${errorMessage(error)}`)
            }
            return { ok: true, sessionId, text: '已请求停止子智能体' }
          }
          this.ctx.sessionController.cancel({ sessionId })
          return { ok: true, sessionId, text: '已请求停止当前回合' }
        }
        case 'requestSession': {
          if (!sessionId) throw new Error('缺少 sessionId')
          if (!(await this.isSubagentSession(sessionId))) {
            throw new Error('只能按需请求子智能体会话')
          }
          if (!(runtime.requestedSessions instanceof Set)) runtime.requestedSessions = new Set()
          if (!runtime.requestedSessions.has(sessionId) && runtime.requestedSessions.size >= MAX_SUBAGENTS) {
            const oldest = runtime.requestedSessions.values().next().value
            if (oldest !== undefined) runtime.requestedSessions.delete(oldest)
          }
          runtime.requestedSessions.add(sessionId)
          this.schedulePublish(runtime, 0)
          return { ok: true, sessionId, text: '已请求加载子会话' }
        }
        case 'refresh': {
          this.schedulePublish(runtime, 0)
          return { ok: true, sessionId, text: '已请求刷新' }
        }
        default:
          throw new Error(`未知命令类型：${String(command.type)}`)
      }
    } catch (error) {
      return {
        ok: false,
        sessionId,
        error: errorMessage(error),
      }
    }
  }
}
