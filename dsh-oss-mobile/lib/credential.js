/** Credential-file parsing and durable bridge settings under the DSH home. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from './crypto.js'

export const DEFAULT_CONFIG = {
  credentialFile: '',
  roleArn: '',
  bucket: '',
  region: '',
  endpoint: '',
  prefix: 'dsh-oss-mobile',
  pcName: '',
  pwaPort: 4173,
  pwaUrl: '',
  maxArtifactBytes: 1024 * 1024 * 1024,
  stsDurationHours: 12,
}

export function dshHome() {
  const fromEnv = process.env.DSH_HOME?.trim()
  return fromEnv || path.join(os.homedir(), '.dsh')
}

export function dataDir() {
  return path.join(dshHome(), 'dsh-oss-mobile')
}

export function stateFile() {
  return path.join(dataDir(), 'state.json')
}

function writeFileAtomic(file, text, mode = 0o600) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, text, { mode })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, mode) } catch { /* best effort */ }
}

export function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'))
    if (raw && typeof raw === 'object') return raw
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      // Keep a damaged state aside instead of silently losing the pairing key.
      try { fs.renameSync(stateFile(), `${stateFile()}.corrupt-${Date.now()}`) } catch { /* ignore */ }
    }
  }
  return {}
}

export function ensureState(defaultDeviceName = os.hostname()) {
  const state = loadState()
  let changed = false
  if (typeof state.deviceId !== 'string' || !/^[a-z0-9]{6,32}$/.test(state.deviceId)) {
    state.deviceId = randomBytes(6).toString('hex')
    changed = true
  }
  if (!state.pairingKey || Buffer.from(state.pairingKey, 'base64url').length !== 32) {
    state.pairingKey = randomBytes(32).toString('base64url')
    changed = true
  }
  if (typeof state.deviceName !== 'string' || state.deviceName.trim() === '') {
    state.deviceName = defaultDeviceName || 'DSH Host'
    changed = true
  }
  if (!state.config || typeof state.config !== 'object') {
    state.config = {}
    changed = true
  }
  if (typeof state.deviceId !== 'string') throw new Error('device id unavailable')
  if (changed) saveState(state)
  return state
}

export function saveState(state) {
  const next = { ...state, updatedAt: Date.now() }
  writeFileAtomic(stateFile(), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

function looksLikeAccessKey(text) {
  return /^(LTAI|STS\.)?[A-Za-z0-9]{12,}$/.test(text)
}

/**
 * Parse the textual credential file used in this deployment:
 * RAM AccessKeyId, AccessKeySecret, RoleArn, bucket, endpoint (one per line),
 * or a JSON object with the same fields.
 */
export function parseCredentialText(text) {
  const result = {}
  const trimmed = String(text || '').trim()
  let json = null
  if (trimmed.startsWith('{')) {
    try { json = JSON.parse(trimmed) } catch (error) { throw new Error(`凭据文件 JSON 解析失败: ${error.message}`) }
  } else if (trimmed.includes('{') && trimmed.includes('}')) {
    // One-click script output may include status lines around the final JSON.
    try { json = JSON.parse(trimmed.slice(trimmed.indexOf('{'), trimmed.lastIndexOf('}') + 1)) } catch { json = null }
  }
  if (json && typeof json === 'object' && !Array.isArray(json)) {
    result.accessKeyId = json.accessKeyId || json.AccessKeyId || json.ak
    result.accessKeySecret = json.accessKeySecret || json.AccessKeySecret || json.sk
    result.roleArn = json.roleArn || json.RoleArn || json.role
    result.bucket = json.bucket || json.Bucket
    result.endpoint = json.endpoint || json.Endpoint
    result.region = json.region || json.Region
    result.prefix = json.prefix || json.Prefix
    result.pcName = json.pcName || json.PCName
  } else {
    const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
    const ak = lines.find(line => /^LTAI[A-Za-z0-9]+$/.test(line)) || (lines[0] && looksLikeAccessKey(lines[0]) ? lines[0] : undefined)
    const sk = lines.find(line => line !== ak && !line.startsWith('acs:') && !line.includes('.aliyuncs.com') && !line.startsWith('oss-') && line.length >= 16)
    result.accessKeyId = ak
    result.accessKeySecret = sk
    result.roleArn = lines.find(line => line.startsWith('acs:ram::') && line.includes(':role/'))
    const endpoints = lines
      .filter(line => line.includes('.aliyuncs.com'))
      .map(line => /(oss-[a-z0-9-]+\.aliyuncs\.com)/i.exec(line)?.[1])
      .filter(Boolean)
    result.endpoint = endpoints[0]
    const bucketLine = lines.find(line => line.startsWith('oss-') && !line.includes('.') && !line.includes(':'))
    result.bucket = bucketLine || lines
      .map(line => /^([a-z0-9-]+)\.oss-[a-z0-9-]+\.aliyuncs\.com$/i.exec(line)?.[1])
      .find(Boolean)
  }
  if (!result.accessKeyId) throw new Error('凭据文件中未找到 AccessKeyId')
  if (!result.accessKeySecret) throw new Error('凭据文件中未找到 AccessKeySecret')
  return result
}

/** Normalize the optional per-computer profile name emitted by the provisioner. */
export function normalizePcName(value) {
  if (value === undefined || value === null) return ''
  const text = String(value).trim().toLowerCase()
  if (!text) return ''
  if (!/^[a-z0-9][a-z0-9._-]{0,23}$/.test(text) || text.includes('..')) return ''
  return text
}

/**
 * Parse the textual credential file used in this deployment:
 * RAM AccessKeyId, AccessKeySecret, RoleArn, bucket, endpoint (one per line),
 * or a JSON object with the same fields (including prefix for one-click output).
 */
export function parseCredentialFile(file) {
  if (!file) throw new Error('尚未配置凭据文件路径')
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`无法读取凭据文件 ${file}: ${error.message}`)
  }
  return parseCredentialText(text)
}

export function regionFromEndpoint(endpoint) {
  const match = /^oss-([a-z0-9-]+?)(?:-internal)?\.aliyuncs\.com$/i.exec(endpoint || '')
  return match ? match[1] : undefined
}

export function mergeConfig(defaults, state) {
  const base = { ...DEFAULT_CONFIG }
  for (const [key, value] of Object.entries(defaults || {})) {
    if (value !== undefined && value !== null && value !== '') base[key] = value
  }
  for (const [key, value] of Object.entries(state?.config || {})) {
    if (value !== undefined && value !== null && value !== '') base[key] = value
  }
  return base
}

/** Resolve wizard fields together with values the credential file supplies. */
export function resolveSettings(defaults, state) {
  const config = mergeConfig(defaults, state)
  let parsed = {}
  let credentialError = null
  if (config.credentialFile) {
    try { parsed = parseCredentialFile(config.credentialFile) } catch (error) { credentialError = error.message }
  } else {
    credentialError = '尚未配置凭据文件路径'
  }
  const endpoint = config.endpoint || parsed.endpoint || (config.region ? `oss-${config.region}.aliyuncs.com` : '')
  const derivedRegion = config.region || parsed.region || regionFromEndpoint(endpoint) || 'cn-shanghai'
  const roleArn = config.roleArn || parsed.roleArn || ''
  const bucket = config.bucket || parsed.bucket || ''
  const prefix = String(config.prefix || 'dsh-oss-mobile').replace(/^\/+|\/+$/g, '') || 'dsh-oss-mobile'
  const pcName = normalizePcName(config.pcName) || normalizePcName(parsed.pcName)
  const rawStsHours = Number(config.stsDurationHours)
  const stsDurationHours = Number.isFinite(rawStsHours)
    ? Math.min(12, Math.max(0.25, rawStsHours))
    : 12
  const deviceId = state?.deviceId || ''
  const effectivePrefix = deviceId ? `${prefix}/${deviceId}/` : `${prefix}/`
  return {
    config,
    parsed,
    credentialError,
    effective: {
      credentialFile: config.credentialFile,
      accessKeyId: parsed.accessKeyId || '',
      accessKeySecret: parsed.accessKeySecret || '',
      roleArn,
      bucket,
      region: derivedRegion,
      endpoint,
      endpointUrl: endpoint,
      prefix,
      pcName,
      effectivePrefix,
      deviceId,
      deviceName: state?.deviceName || os.hostname(),
      pwaPort: Number(config.pwaPort) || 4173,
      pwaUrl: config.pwaUrl || '',
      maxArtifactBytes: Number(config.maxArtifactBytes) || DEFAULT_CONFIG.maxArtifactBytes,
      stsDurationHours,
      stsDurationSeconds: Math.round(stsDurationHours * 3600),
      configured: Boolean(parsed.accessKeyId && parsed.accessKeySecret && roleArn && bucket && endpoint),
    },
  }
}

/** Build an audit-friendly AssumeRole session name (max 64 chars). */
export function roleSessionNameFor(effective, prefix = 'dshoss') {
  const pcName = String(effective?.pcName || '').replace(/[^A-Za-z0-9._@-]/g, '-').slice(0, 24)
  return `${prefix}-${pcName ? `${pcName}-` : ''}${String(effective?.deviceId || '')}`.slice(0, 64)
}

/** Persist only the wizard fields that differ from defaults. */
export function saveConfigPatch(state, patch) {
  const next = { ...state, config: { ...(state.config || {}) } }
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === '' || value === undefined || value === null) delete next.config[key]
    else next.config[key] = key === 'pwaPort' || key === 'maxArtifactBytes' || key === 'stsDurationHours' ? Number(value) : value
  }
  return saveState(next)
}

export function rotatePairingKey(state) {
  const next = { ...state, pairingKey: randomBytes(32).toString('base64url') }
  return saveState(next)
}

export function updateDeviceName(state, name) {
  const text = String(name || '').trim()
  if (!text) throw new Error('设备名称不能为空')
  return saveState({ ...state, deviceName: text.slice(0, 80) })
}
