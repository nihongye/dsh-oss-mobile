/* DSH Mobile Android app UI — encrypted Aliyun OSS bridge client. */
import { gcm } from './vendor/noble/ciphers/aes.js'
import { hmac as nobleHmac } from './vendor/noble/hashes/hmac.js'
import { sha1 as nobleSha1 } from './vendor/noble/hashes/legacy.js'
const API_STORAGE_PAIRINGS = 'dshoss.pairings.v1'
const API_STORAGE_ACTIVE = 'dshoss.active.v1'
const API_STORAGE_SORT_MODE = 'dshoss.sortmode.v1'
const SUBRESOURCES = new Set([
  'acl', 'cors', 'policy', 'uploads', 'location', 'versioning', 'lifecycle', 'website',
  'referer', 'logging', 'tagging', 'encryption', 'requestPayment', 'symlink', 'restore',
  'append', 'position', 'callback', 'callback-var', 'objectMeta', 'sequential', 'live', 'comp',
  'response-content-type', 'response-content-language', 'response-expires', 'response-cache-control',
  'response-content-disposition', 'response-content-encoding', 'delete',
])

const enc = new TextEncoder()
const dec = new TextDecoder()

const state = {
  pairings: [],
  activeId: null,
  meta: null,
  creds: null,
  credsExpiresAt: 0,
  aesKey: null,
  index: null,
  indexEtag: null,
  sessions: new Map(),
  view: 'list',
  activeSessionId: null,
  composerText: '',
  composerFiles: [],
  expanded: new Set(),
  questionDrafts: new Map(),
  answerBusy: new Set(),
  showDeviceSheet: false,
  showRoundsSheet: false,
  pairInput: '',
  error: null,
  connected: null,
  initializing: true,
  sending: false,
  pendingCommands: new Map(),
  seenResults: new Set(),
  forceScrollBottom: false,
  forceScrollToPending: false,
  lastPendingKey: '',
  pendingNewSessionId: null,
  forceFocusComposer: false,
  queueBusy: new Set(),
  renderDeferred: false,
  contentKey: null,
  collapsedGroups: new Set(),
  collapsedSubagents: new Set(),
  artifactsExpanded: false,
  listScrollY: 0,
  listReturnSessionId: null,
  artifactPreviewReturnScrollY: null,
  artifactsDownloading: new Set(),
  sortMode: 'recent',
  newSessionWorkspaceId: null,
  newSessionModel: null,
  sessionStack: [],
  requestedSessions: new Set(),
  artifactPreview: null,
  sheetKey: null,
  composerPicker: null,
}

function loadSortMode() {
  try {
    const value = localStorage.getItem(API_STORAGE_SORT_MODE)
    return value === 'grouped' ? 'grouped' : 'recent'
  } catch { return 'recent' }
}

function saveSortMode() {
  try { localStorage.setItem(API_STORAGE_SORT_MODE, state.sortMode) } catch { /* ignore quota */ }
}

/* ------------------------------------------------------------------ */
/* DOM helpers                                                         */
/* ------------------------------------------------------------------ */

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    if (Array.isArray(child)) { appendChildren(node, child); continue }
    if (child instanceof Node) { node.appendChild(child); continue }
    node.appendChild(document.createTextNode(String(child)))
  }
}

function h(tag, props, ...children) {
  const node = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value)
      else if (key === 'dataset' && typeof value === 'object') Object.assign(node.dataset, value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
      else if (key === 'value' || key === 'checked' || key === 'selected') continue
      else if (value === true) node.setAttribute(key, '')
      else node.setAttribute(key, String(value))
    }
  }
  appendChildren(node, children)
  if (props) {
    if (Object.prototype.hasOwnProperty.call(props, 'value') && props.value !== undefined) {
      node.value = props.value === null ? '' : String(props.value)
    }
    if (Object.prototype.hasOwnProperty.call(props, 'checked') && props.checked !== undefined) {
      node.checked = Boolean(props.checked)
    }
    if (Object.prototype.hasOwnProperty.call(props, 'selected') && props.selected !== undefined) {
      node.selected = Boolean(props.selected)
    }
  }
  return node
}

const COMPOSER_ICONS = {
  model: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z"/></svg>',
  permission: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 2.8v5.7c0 4.4-2.9 8-7 9.5-4.1-1.5-7-5.1-7-9.5V5.8z"/><path d="M9 12l2 2 4-4"/></svg>',
  attach: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.7 8.7a5 5 0 0 1-7.1-7.1l9-9a3.2 3.2 0 0 1 4.6 4.6l-9 9a1.5 1.5 0 0 1-2.1-2.1l8.2-8.2"/></svg>',
}

function composerIcon(name) {
  const span = document.createElement('span')
  span.className = 'composer-icon-glyph'
  span.setAttribute('aria-hidden', 'true')
  span.innerHTML = COMPOSER_ICONS[name] || ''
  return span
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

function fmtBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MiB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

function fmtTokens(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return ''
  if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`
  if (number >= 1000) return `${(number / 1000).toFixed(1)}k`
  return String(Math.round(number))
}

function fmtTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString()
}

function relTime(value) {
  if (!value) return ''
  const diff = Date.now() - Number(value)
  if (diff < 0) return fmtTime(value)
  if (diff < 60 * 1000) return '刚刚'
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`
  return new Date(Number(value)).toLocaleDateString()
}

function fmtDuration(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 1000) return `${Math.round(value)} ms`
  if (value < 60000) return `${(value / 1000).toFixed(1)} s`
  if (value < 3600000) return `${Math.floor(value / 60000)} 分 ${Math.round((value % 60000) / 1000)} 秒`
  return `${Math.floor(value / 3600000)} 小时 ${Math.round((value % 3600000) / 60000)} 分`
}

function goalPhaseLabel(phase) {
  const map = {
    active: '进行中', blocked: '受阻', paused: '已暂停', completed: '已完成', complete: '已完成',
    cleared: '已清除', archived: '已归档',
  }
  return map[String(phase || '')] || String(phase || '进行中')
}

function liveLabel(live) {
  if (!live || typeof live !== 'object') return '运行中'
  if (live.phase === 'thinking') return '思考中…'
  if (live.phase === 'writing') return '生成回复中…'
  if (live.phase === 'preparing-tool') return live.toolName ? `准备调用工具：${live.toolName}` : '准备调用工具…'
  if (live.phase === 'tool') {
    const names = Array.isArray(live.tools) ? live.tools.map(tool => (typeof tool === 'string' ? tool : tool?.name)).filter(Boolean) : []
    return names.length > 0 ? `正在执行工具：${names.join('、')}` : '正在执行工具…'
  }
  return '处理中…'
}

function runningLabel(session) {
  return session?.live ? liveLabel(session.live) : '运行中'
}

function allSessionMetas(index = state.index) {
  const roots = Array.isArray(index?.sessions) ? index.sessions : []
  const children = Array.isArray(index?.subagents) ? index.subagents : []
  return [...roots, ...children]
}

function findSessionMeta(id, index = state.index) {
  if (!id || !index) return null
  return (index.sessions || []).find(session => session.id === id)
    || (index.subagents || []).find(session => session.id === id)
    || null
}

function directSubagents(index, parentId) {
  return (index?.subagents || []).filter(session => session.parentSessionId === parentId)
}

function subagentShortId(id) {
  return String(id || '').replace(/^session-/, '').slice(0, 8)
}

function subagentDisplayName(subagent) {
  if (!subagent) return '子智能体'
  return subagent.label || subagent.name || subagent.title || subagentShortId(subagent.id) || '子智能体'
}

function subagentModeLabel(mode) {
  if (mode === 'continuable') return '可继续'
  if (mode === 'one-shot') return '一次性'
  if (mode === 'external') return '外部任务'
  return '未知类型'
}

function subagentDurationMs(subagent) {
  const timing = subagent?.timing
  if (!timing || typeof timing !== 'object') return 0
  let total = Number(timing.settledMs) || 0
  if (timing.active && Number.isFinite(timing.active.since)) {
    const through = Number.isFinite(timing.active.through) ? timing.active.through : timing.active.since
    const end = subagent.running ? Math.max(Date.now(), through) : through
    total += Math.max(0, end - timing.active.since)
  }
  return total
}

function subagentStatusLabel(subagent) {
  if (!subagent) return ''
  if (subagent.external) return '外部任务'
  if (subagent.running) return runningLabel(subagent)
  if (subagent.timing?.lastTurnCompleted === true) return '已完成'
  if (subagent.timing?.lastTurnCompleted === false) return '已停止'
  return '空闲'
}

function sortSessionsRecent(index, sessions) {
  const pinnedOrder = new Map((index?.pinnedSessionIds || []).map((id, position) => [String(id), position]))
  return [...sessions].sort((left, right) => {
    const leftPinned = pinnedOrder.has(left.id)
    const rightPinned = pinnedOrder.has(right.id)
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
    if (leftPinned && rightPinned) return (pinnedOrder.get(left.id) ?? 0) - (pinnedOrder.get(right.id) ?? 0)
    const leftActivity = left.lastActivityAt || left.updatedAt || 0
    const rightActivity = right.lastActivityAt || right.updatedAt || 0
    if (leftActivity !== rightActivity) return rightActivity - leftActivity
    return left.id < right.id ? -1 : 1
  })
}

function buildWorkspaceLabels(index) {
  const labels = new Map()
  for (const workspace of index?.workspaces || []) {
    const title = workspace.title || workspace.path || '工作区'
    for (const id of workspace.sessionIds || []) labels.set(String(id), { title, path: workspace.path || '' })
  }
  return labels
}

function contextText(context) {
  if (!context || typeof context !== 'object') return ''
  const pressure = context.pressureTokens ?? context.projectedTokens
  if (pressure === undefined) return ''
  if (context.contextWindow) {
    const pct = Math.round((pressure / context.contextWindow) * 100)
    return `上下文 ${pct}% · ${fmtTokens(pressure)} / ${fmtTokens(context.contextWindow)}`
  }
  return `上下文 ${fmtTokens(pressure)} tokens`
}

/** Compact token count matching DSH Web's formatTokens (517 / 12.2K / 1.2M). */
function fmtUsageTokens(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) return ''
  const scaled = (candidate) => candidate >= 100
    ? String(Math.round(candidate))
    : String(Math.round(candidate * 10) / 10)
  if (number < 1000) return String(Math.round(number))
  if (number < 1000000) return `${scaled(number / 1000)}K`
  return `${scaled(number / 1000000)}M`
}

function cacheHitText(usage) {
  const cacheRead = Number(usage.cacheReadTokens) || 0
  const cacheWrite = Number(usage.cacheWriteTokens) || 0
  const uncached = Number(usage.uncachedInputTokens) || 0
  const billed = cacheRead + cacheWrite + uncached
  if (!(billed > 0)) return null
  if (cacheRead >= billed) return '100'
  const ratio = cacheRead / billed
  const rounded = Math.round(ratio * 100)
  if (rounded < 100) return String(rounded)
  // Match DSH Web's honesty rule: a partial cache miss must not display 100%.
  for (let places = 1; places <= 6; places += 1) {
    const factor = 10 ** places
    const floored = Math.floor(ratio * 100 * factor) / factor
    const text = floored.toFixed(places).replace(/0+$/, '').replace(/\.$/, '')
    if (Number(text) < 100) return text
  }
  return '99.999999'
}

function tokenUsageInfo(usage) {
  if (!usage || typeof usage !== 'object') return null
  const uncachedInputTokens = Number(usage.uncachedInputTokens) || 0
  const outputTokens = Number(usage.outputTokens) || 0
  const cacheReadTokens = Number(usage.cacheReadTokens) || 0
  const cacheWriteTokens = Number(usage.cacheWriteTokens) || 0
  const total = Number.isFinite(usage.totalTokens)
    ? usage.totalTokens
    : uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  if (!(total > 0)) return null
  const computedHit = cacheHitText(usage)
  const hit = computedHit !== null
    ? computedHit
    : Number.isFinite(usage.cacheHitPercent) ? String(usage.cacheHitPercent) : null
  return { total, hit }
}

function tokenUsageText(usage) {
  const info = tokenUsageInfo(usage)
  if (!info) return ''
  return info.hit === null
    ? `累计 ${fmtUsageTokens(info.total)} tok`
    : `累计 ${fmtUsageTokens(info.total)} tok · 缓存命中 ${info.hit}%`
}

function tokenUsageShortText(usage) {
  const info = tokenUsageInfo(usage)
  return info ? `累计 ${fmtUsageTokens(info.total)} tok` : ''
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

function toast(message, kind) {
  const container = document.getElementById('toasts')
  if (!container) return
  const node = h('div', { class: `toast ${kind || ''}` }, String(message))
  container.appendChild(node)
  setTimeout(() => { node.remove() }, 3600)
}

function showProgressToast(message) {
  const container = document.getElementById('toasts')
  if (!container) return { update() {}, close() {} }
  const node = h('div', { class: 'toast' }, String(message))
  container.appendChild(node)
  return {
    update(text) { if (node.isConnected) node.textContent = String(text) },
    close() { node.remove() },
  }
}

async function copyTextToClipboard(text) {
  const value = String(text ?? '')
  if (!value) throw new Error('没有可复制的内容')
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(value)
      return
    } catch { /* fall through to the legacy path */ }
  }
  const area = document.createElement('textarea')
  area.value = value
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.left = '-9999px'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.focus()
  area.select()
  try { area.setSelectionRange(0, area.value.length) } catch { /* ignore */ }
  let copied = false
  try { copied = document.execCommand('copy') } catch { copied = false }
  area.remove()
  if (!copied) throw new Error('系统剪贴板不可用')
}

async function copyMessageText(text) {
  try {
    await copyTextToClipboard(text)
    toast('已复制消息内容', 'ok')
  } catch (error) {
    toast(`复制失败：${error.message || error}`, 'bad')
  }
}

/* ------------------------------------------------------------------ */
/* Crypto (WebCrypto, interoperable with the Node Host envelopes)      */
/* ------------------------------------------------------------------ */

function b64encode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < view.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

function b64decode(text) {
  const binary = atob(String(text))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

function b64urlEncode(bytes) {
  return b64encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function b64urlDecode(text) {
  let normalized = String(text).replace(/-/g, '+').replace(/_/g, '/')
  while (normalized.length % 4 !== 0) normalized += '='
  return b64decode(normalized)
}

function randomId(bytes = 12) {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return b64urlEncode(buffer)
}

async function importAesKey(keyBase64url) {
  const raw = b64urlDecode(keyBase64url)
  if (raw.length !== 32) throw new Error('配对密钥长度无效')
  if (globalThis.crypto && crypto.subtle) {
    try {
      const web = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
      return { raw, web }
    } catch { /* fall back to the pure-JS implementation */ }
  }
  // Plain LAN HTTP is not a secure context, so crypto.subtle is absent there.
  // The packaged pure-JS AES-GCM/HMAC-SHA1 implementation keeps the channel working.
  return { raw, web: null }
}

async function encryptJson(key, aad, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = enc.encode(JSON.stringify(value))
  let cipher
  if (key.web) {
    cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      key.web,
      plain,
    ))
  } else {
    cipher = gcm(key.raw, iv, enc.encode(aad)).encrypt(plain)
  }
  return JSON.stringify({ v: 1, alg: 'AES-256-GCM', aad, iv: b64encode(iv), data: b64encode(cipher) })
}

async function decryptJson(key, aad, text) {
  let envelope
  try { envelope = JSON.parse(typeof text === 'string' ? text : dec.decode(text)) } catch { throw new Error('加密数据格式无效') }
  if (!envelope || envelope.v !== 1 || envelope.alg !== 'AES-256-GCM') throw new Error('不支持的加密格式')
  if (envelope.aad !== undefined && envelope.aad !== aad) throw new Error('加密数据用途不匹配')
  const iv = b64decode(envelope.iv)
  const data = b64decode(envelope.data)
  try {
    let plain
    if (key.web) {
      plain = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
        key.web,
        data,
      ))
    } else {
      plain = gcm(key.raw, iv, enc.encode(aad)).decrypt(data)
    }
    return JSON.parse(dec.decode(plain))
  } catch {
    throw new Error('解密失败：配对密钥不匹配或数据已损坏')
  }
}

async function encryptBinary(key, aad, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  let cipher
  if (key.web) {
    cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
      key.web,
      bytes,
    ))
  } else {
    cipher = gcm(key.raw, iv, enc.encode(aad)).encrypt(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
  }
  const out = new Uint8Array(12 + cipher.byteLength)
  out.set(iv, 0)
  out.set(new Uint8Array(cipher), 12)
  return out
}

async function decryptBinary(key, aad, packet) {
  const bytes = packet instanceof Uint8Array ? packet : new Uint8Array(packet)
  if (bytes.length < 28) throw new Error('加密文件格式无效')
  const iv = bytes.subarray(0, 12)
  const data = bytes.subarray(12)
  try {
    if (key.web) {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(aad) },
        key.web,
        data,
      )
      return new Uint8Array(plain)
    }
    return gcm(key.raw, iv, enc.encode(aad)).decrypt(data)
  } catch {
    throw new Error('文件解密失败：配对密钥不匹配或数据已损坏')
  }
}

async function hmacSha1Base64(secret, text) {
  if (globalThis.crypto && crypto.subtle) {
    try {
      const key = await crypto.subtle.importKey(
        'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'],
      )
      const signature = await crypto.subtle.sign('HMAC', key, enc.encode(text))
      return b64encode(signature)
    } catch { /* fall through */ }
  }
  return b64encode(nobleHmac(nobleSha1, enc.encode(secret), enc.encode(text)))
}

/* ------------------------------------------------------------------ */
/* Browser OSS client                                                  */
/* ------------------------------------------------------------------ */

function encodeKey(key) {
  return String(key).split('/').map(segment => encodeURIComponent(segment)).join('/')
}

function percentEncode(value) {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%7E/g, '~')
}

function cleanEtag(value) {
  if (!value) return null
  return String(value).trim().replace(/^W\//, '').replace(/^"|"$/g, '')
}

async function ossRequest(method, key, options = {}) {
  const { query = [], headers = {}, body, ifNoneMatch, ifMatch } = options
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const pairing = currentPairing()
    if (!pairing) throw new Error('尚未配对设备')
    if (!state.creds || (state.credsExpiresAt && state.credsExpiresAt - Date.now() < 120000)) {
      await refreshBootstrap(false)
    }
    if (!state.meta || !state.creds) throw new Error('尚未获取 OSS 访问凭证')
    const meta = state.meta
    const date = new Date().toUTCString()
    const requestHeaders = {
      ...headers,
      'x-oss-date': date,
      'x-oss-security-token': state.creds.securityToken,
    }
    if (ifNoneMatch) requestHeaders['If-None-Match'] = `"${cleanEtag(ifNoneMatch)}"`
    if (ifMatch) requestHeaders['If-Match'] = `"${cleanEtag(ifMatch)}"`
    const ossHeaders = Object.keys(requestHeaders)
      .filter(name => name.toLowerCase().startsWith('x-oss-'))
      .sort()
      .map(name => `${name.toLowerCase()}:${String(requestHeaders[name]).trim()}\n`)
      .join('')
    const sub = query
      .filter(([name]) => SUBRESOURCES.has(name))
      .map(([name, value]) => (value === null || value === undefined ? name : `${name}=${value}`))
      .sort()
      .join('&')
    const resource = `/${meta.bucket}/${key}${sub ? `?${sub}` : ''}`
    const contentMd5 = requestHeaders['Content-MD5'] || ''
    const contentType = requestHeaders['Content-Type'] || ''
    const stringToSign = [method.toUpperCase(), contentMd5, contentType, date, ossHeaders + resource].join('\n')
    const signature = await hmacSha1Base64(state.creds.accessKeySecret, stringToSign)
    requestHeaders.Authorization = `OSS ${state.creds.accessKeyId}:${signature}`
    const qs = query
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => (value === null ? percentEncode(name) : `${percentEncode(name)}=${percentEncode(String(value))}`))
      .join('&')
    const url = `https://${meta.bucket}.${meta.endpoint}/${encodeKey(key)}${qs ? `?${qs}` : ''}`
    let response
    try {
      response = await fetch(url, { method, headers: requestHeaders, body, cache: 'no-store' })
    } catch (error) {
      throw new Error(`OSS 请求失败：${error.message}`)
    }
    if (response.status === 403 && attempt === 0) {
      // STS may have rotated or expired between polls; reload the bootstrap object once.
      await refreshBootstrap(true)
      continue
    }
    return response
  }
  throw new Error('OSS 请求失败')
}

async function ossErrorText(response) {
  try {
    const text = await response.text()
    return text.replace(/\s+/g, ' ').slice(0, 240)
  } catch {
    return `HTTP ${response.status}`
  }
}

/* ------------------------------------------------------------------ */
/* Pairing storage                                                     */
/* ------------------------------------------------------------------ */

function loadPairings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(API_STORAGE_PAIRINGS) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(item => item && typeof item === 'object'
      && typeof item.id === 'string' && typeof item.url === 'string' && typeof item.key === 'string')
  } catch { return [] }
}

function savePairings() {
  try { localStorage.setItem(API_STORAGE_PAIRINGS, JSON.stringify(state.pairings)) } catch { /* ignore quota */ }
}

function saveActive() {
  try {
    if (state.activeId) localStorage.setItem(API_STORAGE_ACTIVE, state.activeId)
    else localStorage.removeItem(API_STORAGE_ACTIVE)
  } catch { /* ignore */ }
}

function currentPairing() {
  return state.pairings.find(item => item.id === state.activeId) || null
}

function parsePairingText(text) {
  let value = String(text || '').trim()
  if (!value) throw new Error('配对内容为空')
  if (/^https?:\/\//i.test(value)) {
    let url
    try { url = new URL(value) } catch { throw new Error('配对链接无效') }
    const hash = url.hash || ''
    const search = url.search || ''
    const match = /[#&?]pair=([^&]+)/.exec(hash) || /[#&?]pair=([^&]+)/.exec(search)
    if (match) value = decodeURIComponent(match[1])
    else if (hash.length > 1) value = decodeURIComponent(hash.slice(1))
  }
  if (value.startsWith('dshoss1:')) value = value.slice(8)
  value = value.trim()
  let payload
  if (value.startsWith('{')) {
    try { payload = JSON.parse(value) } catch { throw new Error('配对信息 JSON 无效') }
  } else {
    let bytes
    try { bytes = b64urlDecode(value) } catch { throw new Error('配对信息无法解码') }
    try { payload = JSON.parse(dec.decode(bytes)) } catch { throw new Error('配对信息格式无效') }
  }
  if (!payload || typeof payload !== 'object') throw new Error('配对信息格式无效')
  if (payload.type && payload.type !== 'dsh-oss-mobile') throw new Error('不是 DSH OSS Mobile 配对信息')
  const bootstrapUrl = payload.url
  if (typeof bootstrapUrl !== 'string' || !/^https:\/\//i.test(bootstrapUrl)) throw new Error('配对信息缺少 bootstrap 地址')
  if (typeof payload.key !== 'string' || b64urlDecode(payload.key).length !== 32) throw new Error('配对密钥无效')
  const deviceId = typeof payload.deviceId === 'string' && payload.deviceId ? payload.deviceId : ''
  if (!deviceId) throw new Error('配对信息缺少设备 ID')
  return {
    id: deviceId,
    name: typeof payload.name === 'string' && payload.name ? payload.name : deviceId,
    url: bootstrapUrl,
    key: payload.key,
    pwa: typeof payload.pwa === 'string' ? payload.pwa : '',
    bucket: typeof payload.bucket === 'string' ? payload.bucket : '',
    endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : '',
    prefix: typeof payload.prefix === 'string' ? payload.prefix : '',
    addedAt: Date.now(),
  }
}

async function readBootstrap(pairing) {
  const response = await fetch(pairing.url, { cache: 'no-store' })
  if (!response.ok) throw new Error(`读取配对引导对象失败：HTTP ${response.status}`)
  const text = await response.text()
  const key = await importAesKey(pairing.key)
  const boot = await decryptJson(key, 'bootstrap', text)
  if (!boot || boot.v !== 1 || !boot.sts || typeof boot.sts !== 'object') throw new Error('配对引导对象格式不支持')
  if (boot.deviceId && boot.deviceId !== pairing.id) throw new Error('配对信息与引导对象设备不匹配')
  const expiration = Date.parse(boot.sts.expiration)
  if (!boot.sts.accessKeyId || !boot.sts.accessKeySecret || !boot.sts.securityToken) {
    throw new Error('配对引导对象缺少 STS 凭证')
  }
  return {
    boot,
    creds: {
      accessKeyId: boot.sts.accessKeyId,
      accessKeySecret: boot.sts.accessKeySecret,
      securityToken: boot.sts.securityToken,
      expiration: boot.sts.expiration,
    },
    expiresAt: Number.isFinite(expiration) ? expiration : 0,
    meta: {
      bucket: boot.bucket,
      endpoint: boot.endpoint,
      prefix: boot.prefix,
      region: boot.region,
      deviceId: boot.deviceId || pairing.id,
      deviceName: boot.deviceName || pairing.name,
    },
  }
}

let bootstrapInFlight = null

async function refreshBootstrap(force) {
  const pairing = currentPairing()
  if (!pairing) throw new Error('尚未配对设备')
  if (!force && state.creds && state.credsExpiresAt - Date.now() > 120000) return
  if (bootstrapInFlight) return bootstrapInFlight
  bootstrapInFlight = (async () => {
    const result = await readBootstrap(pairing)
    if (state.activeId !== pairing.id) return
    state.creds = result.creds
    state.credsExpiresAt = result.expiresAt
    state.meta = result.meta
    // Keep display metadata in sync with the Host's bootstrap object.
    const updated = {
      ...pairing,
      name: result.meta.deviceName || pairing.name,
      bucket: result.meta.bucket,
      endpoint: result.meta.endpoint,
      prefix: result.meta.prefix,
    }
    const index = state.pairings.findIndex(item => item.id === pairing.id)
    if (index >= 0) {
      state.pairings[index] = updated
      savePairings()
    }
  })().finally(() => { bootstrapInFlight = null })
  return bootstrapInFlight
}

async function getAesKey() {
  const pairing = currentPairing()
  if (!pairing) throw new Error('尚未配对设备')
  if (!state.aesKey) state.aesKey = await importAesKey(pairing.key)
  return state.aesKey
}

function resetRuntime() {
  state.creds = null
  state.credsExpiresAt = 0
  state.aesKey = null
  state.meta = null
  state.index = null
  state.indexEtag = null
  state.sessions = new Map()
  state.view = 'list'
  state.activeSessionId = null
  state.composerText = ''
  state.composerFiles = []
  state.expanded = new Set()
  state.collapsedSubagents = new Set()
  state.artifactsExpanded = false
  state.listScrollY = 0
  state.listReturnSessionId = null
  state.artifactPreviewReturnScrollY = null
  state.artifactsDownloading = new Set()
  state.sessionStack = []
  state.requestedSessions = new Set()
  state.newSessionWorkspaceId = null
  state.newSessionModel = null
  state.questionDrafts = new Map()
  state.answerBusy = new Set()
  state.error = null
  state.connected = null
  state.pendingCommands = new Map()
  state.seenResults = new Set()
  state.lastPendingKey = ''
  state.forceScrollToPending = false
  state.pendingNewSessionId = null
  state.forceFocusComposer = false
  state.queueBusy = new Set()
  state.renderDeferred = false
  state.contentKey = null
  state.collapsedGroups = new Set()
  state.artifactPreview = null
  state.sheetKey = null
  state.composerPicker = null
  state.initializing = true
}

async function adoptPairing(pairing) {
  const result = await readBootstrap(pairing)
  const merged = {
    ...pairing,
    name: result.meta.deviceName || pairing.name,
    bucket: result.meta.bucket,
    endpoint: result.meta.endpoint,
    prefix: result.meta.prefix,
  }
  const others = state.pairings.filter(item => item.id !== merged.id)
  state.pairings = [...others, merged]
  state.activeId = merged.id
  savePairings()
  saveActive()
  resetRuntime()
  state.creds = result.creds
  state.credsExpiresAt = result.expiresAt
  state.meta = result.meta
  state.showDeviceSheet = false
  state.showRoundsSheet = false
  state.pairInput = ''
  try { history.replaceState(null, '', location.pathname + location.search) } catch { /* ignore */ }
  render()
  await poll()
}

async function switchPairing(id) {
  if (id === state.activeId) return
  state.activeId = id
  saveActive()
  resetRuntime()
  state.showDeviceSheet = false
  render()
  await poll()
}

async function removePairing(id) {
  const pairing = state.pairings.find(item => item.id === id)
  if (!pairing) return
  if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(`移除设备「${pairing.name}」？`)) return
  state.pairings = state.pairings.filter(item => item.id !== id)
  if (state.activeId === id) {
    state.activeId = state.pairings[0]?.id || null
    saveActive()
    resetRuntime()
  }
  savePairings()
  render()
  if (state.activeId) await poll()
}

async function adoptFromLocationHash() {
  if (!location.hash || !location.hash.startsWith('#pair=')) return false
  try {
    const token = decodeURIComponent(location.hash.slice('#pair='.length))
    const pairing = parsePairingText(token)
    await adoptPairing(pairing)
    toast('配对成功', 'ok')
    return true
  } catch (error) {
    toast(error.message || String(error), 'bad')
    return false
  }
}

async function pairFromInput() {
  try {
    const pairing = parsePairingText(state.pairInput)
    await adoptPairing(pairing)
    toast('配对成功', 'ok')
  } catch (error) {
    toast(error.message || String(error), 'bad')
  }
}

async function decodeQrFile(file) {
  if (!file) throw new Error('未选择图片')
  const url = URL.createObjectURL(file)
  let source = null
  try {
    if (typeof createImageBitmap === 'function') {
      try { source = await createImageBitmap(file) } catch { source = null }
    }
    if (!source) {
      source = await new Promise((resolve, reject) => {
        const image = new Image()
        image.onload = () => resolve(image)
        image.onerror = () => reject(new Error('无法读取二维码图片'))
        image.src = url
      })
    }
    const maxSide = 1400
    const scale = Math.min(1, maxSide / Math.max(source.width, source.height))
    const width = Math.max(1, Math.round(source.width * scale))
    const height = Math.max(1, Math.round(source.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(source, 0, 0, width, height)
    const pixels = context.getImageData(0, 0, width, height)
    if (typeof window.jsQR !== 'function') throw new Error('二维码解码组件未加载')
    const code = window.jsQR(pixels.data, width, height, { inversionAttempts: 'attemptBoth' })
    if (!code || !code.data) throw new Error('未识别到二维码，请靠近并保持清晰')
    return code.data
  } finally {
    URL.revokeObjectURL(url)
    if (source && typeof source.close === 'function') { try { source.close() } catch { /* ignore */ } }
  }
}

async function pairFromQrFile(file) {
  try {
    const text = await decodeQrFile(file)
    const pairing = parsePairingText(text)
    await adoptPairing(pairing)
    toast('扫码配对成功', 'ok')
  } catch (error) {
    toast(error.message || String(error), 'bad')
  }
}

/* ------------------------------------------------------------------ */
/* State sync                                                          */
/* ------------------------------------------------------------------ */

let polling = false

async function fetchIndex() {
  const meta = state.meta
  const pairing = currentPairing()
  if (!meta || !pairing) return false
  const key = await getAesKey()
  const response = await ossRequest('GET', `${meta.prefix}index.json`, {
    headers: { accept: 'application/json' },
    ...(state.indexEtag ? { ifNoneMatch: state.indexEtag } : {}),
  })
  if (response.status === 304) return false
  if (response.status === 404) throw new Error('电脑端尚未发布状态，请在 DSH 设置中完成 OSS 手机桥配置并保存')
  if (!response.ok) throw new Error(`读取状态失败：HTTP ${response.status} ${await ossErrorText(response)}`)
  const text = await response.text()
  const data = await decryptJson(key, 'index', text)
  if (!data || data.v !== 1 || !Array.isArray(data.sessions)) throw new Error('状态数据格式不支持')
  state.index = data
  const etag = cleanEtag(response.headers.get('etag'))
  if (etag) state.indexEtag = etag
  return true
}

async function fetchSessionFile(sessionId, expectedEtag) {
  const meta = state.meta
  if (!meta) return false
  if (!expectedEtag) return false
  const cached = state.sessions.get(sessionId)
  if (cached && cached.etag === expectedEtag) return false
  const key = await getAesKey()
  const response = await ossRequest('GET', `${meta.prefix}sessions/${encodeURIComponent(sessionId)}.json`, {
    headers: { accept: 'application/json' },
    ...(cached?.etag ? { ifNoneMatch: cached.etag } : {}),
  })
  if (response.status === 304) {
    state.sessions.set(sessionId, { ...(cached || {}), etag: expectedEtag })
    return false
  }
  if (!response.ok) throw new Error(`读取会话失败：HTTP ${response.status} ${await ossErrorText(response)}`)
  const text = await response.text()
  const data = await decryptJson(key, `session:${sessionId}`, text)
  if (!data || data.v !== 1 || !Array.isArray(data.items)) throw new Error('会话数据格式不支持')
  const etag = cleanEtag(response.headers.get('etag')) || expectedEtag
  state.sessions.set(sessionId, { etag, data })
  return true
}

function handleCommandResults() {
  const results = state.index?.commandResults || []
  for (const result of results) {
    if (!result || typeof result.id !== 'string') continue
    if (state.seenResults.has(result.id)) continue
    if (state.pendingCommands.has(result.id)) {
      const pendingInfo = state.pendingCommands.get(result.id)
      state.seenResults.add(result.id)
      state.pendingCommands.delete(result.id)
      if (pendingInfo?.type === 'steerQueued' && pendingInfo.itemId) {
        state.queueBusy.delete(pendingInfo.itemId)
      }
      if (result.ok && pendingInfo?.type === 'send' && !pendingInfo.sessionId && result.sessionId) {
        state.pendingNewSessionId = result.sessionId
        schedulePoll(150)
      }
      if (!(pendingInfo?.type === 'requestSession' && result.ok)) {
        toast(result.ok ? (result.text || '已完成') : `失败：${result.text || result.error || '未知错误'}`, result.ok ? 'ok' : 'bad')
      }
    } else {
      // Results from another phone or from before this page load; remember them so they never toast later.
      state.seenResults.add(result.id)
    }
  }
  for (const [id, pending] of state.pendingCommands) {
    if (Date.now() - pending.at > 5 * 60 * 1000) state.pendingCommands.delete(id)
  }
  if (state.seenResults.size > 300) {
    state.seenResults = new Set([...state.seenResults].slice(-150))
  }
}

function reconcileState() {
  if (!state.index) return
  const sessions = state.index.sessions
  const allSessions = allSessionMetas(state.index)
  const pendingIds = new Set()
  for (const pending of collectPending(state.index)) pendingIds.add(pending.id)
  for (const id of [...state.answerBusy]) {
    if (!pendingIds.has(id)) state.answerBusy.delete(id)
  }
  const queueIds = new Set()
  for (const session of allSessions) {
    for (const item of session.queue || []) queueIds.add(item.id)
  }
  for (const id of [...state.queueBusy]) {
    if (!queueIds.has(id)) state.queueBusy.delete(id)
  }
  const keepPrefixes = [...pendingIds].map(id => `${id}:`)
  for (const key of [...state.questionDrafts.keys()]) {
    if (!keepPrefixes.some(prefix => key.startsWith(prefix))) state.questionDrafts.delete(key)
  }
  if (state.activeSessionId && !allSessions.some(session => session.id === state.activeSessionId)) {
    state.activeSessionId = null
    state.view = 'list'
    state.sessionStack = []
  }
  for (const id of [...state.sessions.keys()]) {
    if (!allSessions.some(session => session.id === id)) state.sessions.delete(id)
  }
  for (const id of [...state.requestedSessions]) {
    const meta = findSessionMeta(id)
    if (!meta || meta.sessionEtag) state.requestedSessions.delete(id)
  }
  if (state.newSessionWorkspaceId && !(state.index.workspaces || []).some(
    workspace => String(workspace.id) === String(state.newSessionWorkspaceId),
  )) {
    state.newSessionWorkspaceId = null
  }
}

async function poll() {
  if (polling) return
  const pairing = currentPairing()
  if (!pairing) return
  polling = true
  let changed = false
  let sessionChanged = false
  try {
    await refreshBootstrap(false)
    if (await fetchIndex()) changed = true
    reconcileState()
    if (changed) handleCommandResults()
    if (state.pendingNewSessionId && state.index.sessions.some(session => session.id === state.pendingNewSessionId)) {
      state.activeSessionId = state.pendingNewSessionId
      state.pendingNewSessionId = null
      state.view = 'session'
      state.sessionStack = []
      state.forceScrollBottom = true
      state.composerText = ''
      state.composerFiles = []
      changed = true
    }
    if (state.view === 'session' && state.activeSessionId && state.index) {
      const meta = findSessionMeta(state.activeSessionId)
      if (meta?.sessionEtag) {
        sessionChanged = await fetchSessionFile(state.activeSessionId, meta.sessionEtag)
      } else if (meta?.origin === 'subagent' && meta.openable) {
        void requestSubagentSession(meta.id)
      }
    }
    if (state.connected !== true) { state.connected = true; changed = true }
    if (state.error !== null) { state.error = null; changed = true }
    if (state.initializing) { state.initializing = false; changed = true }
    if (changed || sessionChanged) render(false)
  } catch (error) {
    state.connected = false
    const message = error?.message || String(error)
    if (state.error !== message) {
      state.error = message
      changed = true
    }
    if (state.initializing) { state.initializing = false; changed = true }
    if (changed) render(false)
  } finally {
    polling = false
  }
}

async function refreshNow() {
  state.error = null
  render()
  await poll()
}

let pollTimer = null
function schedulePoll(delay = 300) {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = setTimeout(() => { pollTimer = null; void poll() }, delay)
}

/* ------------------------------------------------------------------ */
/* Commands and uploads                                                */
/* ------------------------------------------------------------------ */

function newCommandId() {
  return `${Date.now().toString(36).padStart(9, '0')}-${randomId(6)}`
}

async function sendCommand(type, payload) {
  const pairing = currentPairing()
  if (!pairing || !state.meta) throw new Error('尚未连接设备')
  const id = newCommandId()
  const command = { v: 1, id, type, ...payload, createdAt: Date.now() }
  const key = await getAesKey()
  const text = await encryptJson(key, `command:${id}`, command)
  const response = await ossRequest('PUT', `${state.meta.prefix}commands/${id}.json`, {
    headers: { 'Content-Type': 'application/octet-stream' },
    body: text,
  })
  if (!response.ok) throw new Error(`命令发送失败：HTTP ${response.status} ${await ossErrorText(response)}`)
  state.pendingCommands.set(id, {
    type, sessionId: payload.sessionId, itemId: payload.itemId, at: Date.now(),
  })
  schedulePoll(350)
  // Follow up once after the Host's command poll interval so queue/result
  // changes become visible promptly without waiting for the next 2s tick.
  setTimeout(() => { void poll() }, 1200)
  return id
}

async function uploadPendingFiles() {
  const meta = state.meta
  const key = await getAesKey()
  const uploads = []
  for (const file of state.composerFiles) {
    const uploadId = randomId(12)
    const bytes = new Uint8Array(await file.arrayBuffer())
    const payload = await encryptBinary(key, `upload:${uploadId}`, bytes)
    const response = await ossRequest('PUT', `${meta.prefix}uploads/${uploadId}`, {
      headers: { 'Content-Type': 'application/octet-stream' },
      body: payload,
    })
    if (!response.ok) throw new Error(`上传 ${file.name || '文件'} 失败：HTTP ${response.status} ${await ossErrorText(response)}`)
    uploads.push({
      id: uploadId,
      name: file.name || 'file',
      size: file.size,
      mime: file.type || 'application/octet-stream',
    })
  }
  return uploads
}

async function sendMessage() {
  if (state.sending) return
  const pairing = currentPairing()
  if (!pairing || !state.meta) return
  const creating = state.view === 'new' || !state.activeSessionId
  if (!creating && !state.activeSessionId) return
  const text = state.composerText
  const files = [...state.composerFiles]
  if (!text.trim() && files.length === 0) return
  const currentMeta = creating ? null : findSessionMeta(state.activeSessionId)
  const isSubagent = currentMeta?.origin === 'subagent'
  if (isSubagent && files.length > 0) {
    toast('子智能体仅支持文本消息，请先移除附件', 'bad')
    return
  }
  const willQueue = !creating && currentMeta?.running === true
  state.sending = true
  render()
  try {
    const uploads = await uploadPendingFiles()
    const requestId = randomId(12)
    let timeZone = ''
    try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { /* ignore */ }
    await sendCommand('send', {
      ...(creating
        ? {
            ...(state.newSessionWorkspaceId ? { workspaceId: state.newSessionWorkspaceId } : {}),
            ...(state.newSessionModel ? {
              modelProvider: state.newSessionModel.provider,
              modelId: state.newSessionModel.model,
              ...(state.newSessionModel.reasoningEffort
                ? { reasoningEffort: state.newSessionModel.reasoningEffort }
                : {}),
            } : {}),
          }
        : { sessionId: state.activeSessionId }),
      text,
      uploads,
      requestId,
      mode: 'queue',
      ...(timeZone ? { timeZone } : {}),
    })
    state.composerText = ''
    state.composerFiles = []
    if (creating) {
      state.newSessionWorkspaceId = null
      state.newSessionModel = null
    }
    state.forceScrollBottom = true
    toast(isSubagent ? '已发送给子智能体' : (willQueue ? '已发送，已加入排队' : '已发送'), 'ok')
  } catch (error) {
    toast(`发送失败：${error.message || error}`, 'bad')
  } finally {
    state.sending = false
    render()
  }
}

async function steerQueued(sessionId, itemId) {
  if (state.queueBusy.has(itemId)) return
  state.queueBusy.add(itemId)
  render()
  try {
    await sendCommand('steerQueued', { sessionId, itemId })
  } catch (error) {
    state.queueBusy.delete(itemId)
    toast(`立即发送失败：${error.message || error}`, 'bad')
    render()
  }
}

async function stopSession(sessionId) {
  try {
    await sendCommand('cancel', { sessionId })
    const meta = findSessionMeta(sessionId)
    toast(meta?.origin === 'subagent' ? '已请求停止子智能体' : '已请求停止当前回合', 'ok')
  } catch (error) {
    toast(`停止失败：${error.message || error}`, 'bad')
  }
}

async function chooseModel(provider, model, reasoningEffort) {
  if (!state.activeSessionId) return
  try {
    const payload = { sessionId: state.activeSessionId, provider, model }
    if (reasoningEffort) payload.reasoningEffort = reasoningEffort
    await sendCommand('selectModel', payload)
  } catch (error) {
    toast(`切换模型失败：${error.message || error}`, 'bad')
  }
}

async function choosePermission(preset) {
  if (!state.activeSessionId) return
  try {
    await sendCommand('setPermission', { sessionId: state.activeSessionId, preset })
  } catch (error) {
    toast(`切换权限模式失败：${error.message || error}`, 'bad')
  }
}

async function answerApproval(pending, outcome) {
  if (state.answerBusy.has(pending.id)) return
  state.answerBusy.add(pending.id)
  render()
  try {
    await sendCommand('answer', {
      sessionId: pending.sessionId,
      pendingId: pending.id,
      kind: 'approval',
      outcome,
    })
  } catch (error) {
    state.answerBusy.delete(pending.id)
    toast(`回答失败：${error.message || error}`, 'bad')
    render()
  }
}

async function answerQuestion(pending) {
  if (state.answerBusy.has(pending.id)) return
  const answers = (pending.questions || []).map(question => {
    const draft = state.questionDrafts.get(`${pending.id}:${question.id}`) || { selected: [], custom: '' }
    const item = { id: question.id, selected: [...draft.selected] }
    const custom = (draft.custom || '').trim()
    if (custom) item.custom = custom
    return item
  })
  state.answerBusy.add(pending.id)
  render()
  try {
    await sendCommand('answer', {
      sessionId: pending.sessionId,
      pendingId: pending.id,
      kind: 'question',
      answer: { answers },
    })
  } catch (error) {
    state.answerBusy.delete(pending.id)
    toast(`回答失败：${error.message || error}`, 'bad')
    render()
  }
}

function artifactMime(artifact) {
  const explicit = String(artifact?.mime || '').split(';')[0].trim().toLowerCase()
  if (explicit && explicit !== 'application/octet-stream') return explicit
  const name = String(artifact?.name || '').toLowerCase()
  if (name.endsWith('.svg')) return 'image/svg+xml'
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.gif')) return 'image/gif'
  if (name.endsWith('.webp')) return 'image/webp'
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'text/html'
  if (name.endsWith('.md') || name.endsWith('.markdown')) return 'text/markdown'
  if (name.endsWith('.json')) return 'application/json'
  if (name.endsWith('.csv')) return 'text/csv'
  if (name.endsWith('.txt') || name.endsWith('.log')) return 'text/plain'
  if (name.endsWith('.js') || name.endsWith('.mjs')) return 'text/javascript'
  if (name.endsWith('.ts')) return 'text/typescript'
  if (name.endsWith('.css')) return 'text/css'
  if (name.endsWith('.xml')) return 'application/xml'
  if (name.endsWith('.yml') || name.endsWith('.yaml')) return 'text/yaml'
  return explicit || 'application/octet-stream'
}

function artifactKind(artifact) {
  const mime = artifactMime(artifact)
  const name = String(artifact?.name || '').toLowerCase()
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/.test(name)) return 'image'
  if (mime === 'text/html' || /\.html?$/.test(name)) return 'html'
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml') || mime === 'application/xml'
    || /\.(txt|md|markdown|json|csv|tsv|log|js|mjs|ts|css|xml|ya?ml|ini|conf|sh|py)$/.test(name)) return 'text'
  return null
}

function artifactChunkCount(artifact) {
  const count = Number(artifact?.chunks)
  return Number.isInteger(count) && count > 0 ? count : 1
}

async function fetchArtifactChunk(artifact, index) {
  if (!state.meta) throw new Error('尚未连接设备')
  const key = await getAesKey()
  const path = `artifacts/${artifact.id}/chunk-${String(index).padStart(6, '0')}`
  const response = await ossRequest('GET', `${state.meta.prefix}${path}`, {})
  if (!response.ok) {
    throw new Error(`分块 ${index + 1}/${artifactChunkCount(artifact)} 读取失败：HTTP ${response.status} ${await ossErrorText(response)}`)
  }
  const packet = new Uint8Array(await response.arrayBuffer())
  return decryptBinary(key, `artifact:${artifact.id}:${index}`, packet)
}

function concatChunks(chunks) {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

async function fetchArtifactBytes(artifact) {
  if (!artifact.chunked) {
    if (!state.meta) throw new Error('尚未连接设备')
    const response = await ossRequest('GET', `${state.meta.prefix}artifacts/${artifact.id}`, {})
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await ossErrorText(response)}`)
    const packet = new Uint8Array(await response.arrayBuffer())
    const key = await getAesKey()
    return decryptBinary(key, `artifact:${artifact.id}`, packet)
  }
  const parts = []
  const total = artifactChunkCount(artifact)
  for (let index = 0; index < total; index += 1) {
    parts.push(await fetchArtifactChunk(artifact, index))
  }
  return concatChunks(parts)
}

async function fetchArtifactBytesLimited(artifact, limit) {
  if (!artifact.chunked) {
    const plain = await fetchArtifactBytes(artifact)
    if (plain.length > limit) return { bytes: plain.subarray(0, limit), truncated: true }
    return { bytes: plain, truncated: false }
  }
  const parts = []
  let total = 0
  let truncated = false
  const count = artifactChunkCount(artifact)
  for (let index = 0; index < count && total < limit; index += 1) {
    const part = await fetchArtifactChunk(artifact, index)
    const remaining = limit - total
    if (part.length > remaining) {
      parts.push(part.subarray(0, remaining))
      total = limit
      truncated = true
      break
    }
    parts.push(part)
    total += part.length
    if (total >= limit && index < count - 1) truncated = true
  }
  if (Number.isFinite(artifact.size) && artifact.size > limit) truncated = true
  return { bytes: concatChunks(parts), truncated }
}

function downloadBlobInBrowser(blob, name) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

const ANDROID_DOWNLOAD_CHUNK_BYTES = 1024 * 1024

function writeAndroidChunks(android, handle, bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  for (let offset = 0; offset < view.length; offset += ANDROID_DOWNLOAD_CHUNK_BYTES) {
    const part = view.subarray(offset, offset + ANDROID_DOWNLOAD_CHUNK_BYTES)
    if (part.length === 0) continue
    if (!android.writeDownloadChunk(handle, b64encode(part))) {
      throw new Error('写入下载文件失败（存储空间不足或权限受限）')
    }
  }
}

async function downloadArtifact(artifact) {
  if (state.artifactsDownloading.has(artifact.id)) {
    toast('该产物正在下载中', 'bad')
    return
  }
  state.artifactsDownloading.add(artifact.id)
  const name = artifact.name || 'artifact'
  const mime = artifactMime(artifact)
  const android = window.DshAndroid
  const canStreamAndroid = Boolean(android
    && typeof android.beginDownload === 'function'
    && typeof android.writeDownloadChunk === 'function'
    && typeof android.finishDownload === 'function')
  let progress = null
  let handle = null
  try {
    if (artifact.chunked) {
      const count = artifactChunkCount(artifact)
      const totalSize = Number(artifact.size) || 0
      let received = 0
      const updateProgress = () => {
        if (!progress) return
        progress.update(totalSize > 0
          ? `正在下载 ${name}… ${Math.min(100, Math.round((received / totalSize) * 100))}%`
          : `正在下载 ${name}… ${fmtBytes(received)}`)
      }
      if (canStreamAndroid) {
        handle = android.beginDownload(name, mime)
        if (!handle) throw new Error('无法创建下载文件')
        progress = showProgressToast(`正在下载 ${name}… 0%`)
        for (let index = 0; index < count; index += 1) {
          const chunk = await fetchArtifactChunk(artifact, index)
          writeAndroidChunks(android, handle, chunk)
          received += chunk.length
          updateProgress()
        }
        const saved = android.finishDownload(handle)
        handle = null
        if (!saved) throw new Error('保存到手机下载目录失败')
        progress.close()
        progress = null
        toast(`已保存：${saved}`, 'ok')
        return
      }
      progress = showProgressToast(`正在下载 ${name}… 0%`)
      const parts = []
      for (let index = 0; index < count; index += 1) {
        const chunk = await fetchArtifactChunk(artifact, index)
        parts.push(chunk)
        received += chunk.length
        updateProgress()
      }
      downloadBlobInBrowser(new Blob(parts, { type: mime }), name)
      progress.close()
      progress = null
      toast(`已下载 ${name}`, 'ok')
      return
    }
    const showNonChunkedProgress = canStreamAndroid
      && (!Number.isFinite(artifact.size) || artifact.size > ANDROID_DOWNLOAD_CHUNK_BYTES)
    if (showNonChunkedProgress) progress = showProgressToast(`正在下载 ${name}…`)
    const plain = await fetchArtifactBytes(artifact)
    if (canStreamAndroid) {
      // Legacy single-object artifacts (and any artifact on an older Host) are
      // decrypted once, then written to Java in small bridge chunks. The whole
      // file never becomes one Base64 string, avoiding the WebView OOM/Java
      // exception that previously broke large downloads.
      handle = android.beginDownload(name, mime)
      if (!handle) throw new Error('无法创建下载文件')
      writeAndroidChunks(android, handle, plain)
      const saved = android.finishDownload(handle)
      handle = null
      if (!saved) throw new Error('保存到手机下载目录失败')
      if (progress) {
        progress.close()
        progress = null
      }
      toast(`已保存：${saved}`, 'ok')
      return
    }
    if (android && typeof android.saveDownload === 'function') {
      const saved = android.saveDownload(name, mime, b64encode(plain))
      if (!saved) throw new Error('保存到手机下载目录失败')
      toast(`已保存：${saved}`, 'ok')
      return
    }
    downloadBlobInBrowser(new Blob([plain], { type: mime }), name)
    toast(`已下载 ${name}`, 'ok')
  } catch (error) {
    if (handle && android && typeof android.abortDownload === 'function') {
      try { android.abortDownload(handle) } catch { /* ignore */ }
    }
    if (progress) progress.close()
    toast(`下载失败：${error.message || error}`, 'bad')
  } finally {
    state.artifactsDownloading.delete(artifact.id)
  }
}

function closeArtifactPreview() {
  const returnScrollY = state.artifactPreviewReturnScrollY
  if (state.artifactPreview?.url) {
    try { URL.revokeObjectURL(state.artifactPreview.url) } catch { /* ignore */ }
  }
  state.artifactPreview = null
  state.artifactPreviewReturnScrollY = null
  render()
  if (Number.isFinite(returnScrollY)) {
    requestAnimationFrame(() => window.scrollTo(0, Math.max(0, returnScrollY)))
  }
}

async function openArtifactPreview(artifact) {
  const kind = artifactKind(artifact)
  if (!kind) return
  if (state.artifactPreview?.url) {
    try { URL.revokeObjectURL(state.artifactPreview.url) } catch { /* ignore */ }
  }
  if (!state.artifactPreview) state.artifactPreviewReturnScrollY = window.scrollY
  const returnScrollY = state.artifactPreviewReturnScrollY
  const preview = { artifact, kind, status: 'loading', url: null, text: '', truncated: false, unsupported: false, error: '', zoom: 1 }
  state.artifactPreview = preview
  render()
  if (Number.isFinite(returnScrollY)) {
    requestAnimationFrame(() => {
      if (state.artifactPreview === preview) window.scrollTo(0, Math.max(0, returnScrollY))
    })
  }
  try {
    if (kind === 'image') {
      const plain = await fetchArtifactBytes(artifact)
      if (state.artifactPreview !== preview) return
      preview.url = URL.createObjectURL(new Blob([plain], { type: artifactMime(artifact) }))
      preview.status = 'ready'
    } else if (kind === 'html') {
      const declaredSize = Number(artifact.size)
      if (Number.isFinite(declaredSize) && declaredSize > 3 * 1024 * 1024) {
        // HTML previews are all-or-nothing: do not truncate markup and render
        // a half-broken page. Show an explicit unsupported notice instead.
        if (state.artifactPreview !== preview) return
        preview.unsupported = true
        preview.status = 'ready'
      } else {
        const plain = await fetchArtifactBytes(artifact)
        if (state.artifactPreview !== preview) return
        if (plain.length > 3 * 1024 * 1024) {
          preview.unsupported = true
          preview.status = 'ready'
        } else {
          preview.text = new TextDecoder('utf-8').decode(plain)
          preview.url = URL.createObjectURL(new Blob([preview.text], { type: 'text/html; charset=utf-8' }))
          preview.status = 'ready'
        }
      }
    } else {
      const limit = 512 * 1024
      const { bytes, truncated } = await fetchArtifactBytesLimited(artifact, limit)
      if (state.artifactPreview !== preview) return
      let text = new TextDecoder('utf-8').decode(bytes)
      if (artifactMime(artifact).includes('json')) {
        try { text = JSON.stringify(JSON.parse(text), null, 2) } catch { /* keep raw text */ }
      }
      preview.truncated = truncated || (Number.isFinite(artifact.size) && artifact.size > limit)
      preview.text = text
      preview.status = 'ready'
    }
    render()
  } catch (error) {
    if (state.artifactPreview !== preview) return
    preview.status = 'error'
    preview.error = error?.message || String(error)
    render()
  }
}

let artifactPinch = null

function artifactImageStyle(zoom) {
  if (!(zoom > 1)) return { maxWidth: '100%', width: 'auto', margin: '0 auto' }
  return { maxWidth: 'none', width: `${zoom * 100}%`, margin: '0' }
}

function applyArtifactZoom() {
  const preview = state.artifactPreview
  if (!preview) return
  const zoom = Math.max(1, Math.min(4, Number(preview.zoom) || 1))
  preview.zoom = zoom
  const image = document.getElementById('artifact-preview-image')
  if (image) Object.assign(image.style, artifactImageStyle(zoom))
  const zoomable = document.querySelector('[data-preview-zoomable]')
  if (zoomable) zoomable.style.zoom = String(zoom)
  const label = document.getElementById('artifact-preview-zoom-label')
  if (label) label.textContent = `${Math.round(zoom * 100)}%`
  const out = document.getElementById('artifact-preview-zoom-out')
  if (out) out.disabled = zoom <= 1
  const reset = document.getElementById('artifact-preview-zoom-reset')
  if (reset) reset.disabled = zoom <= 1
}

function setArtifactPreviewZoom(value) {
  if (!state.artifactPreview) return
  const next = Math.max(1, Math.min(4, Math.round(Number(value) * 100) / 100))
  if (!Number.isFinite(next) || next === state.artifactPreview.zoom) return
  state.artifactPreview.zoom = next
  applyArtifactZoom()
}

function touchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX
  const dy = touches[0].clientY - touches[1].clientY
  return Math.hypot(dx, dy)
}

function handlePreviewTouchStart(event) {
  if (!state.artifactPreview || event.touches.length !== 2) return
  artifactPinch = { distance: Math.max(1, touchDistance(event.touches)), zoom: state.artifactPreview.zoom || 1 }
}

function handlePreviewTouchMove(event) {
  if (!artifactPinch || event.touches.length !== 2) return
  const distance = Math.max(1, touchDistance(event.touches))
  event.preventDefault()
  setArtifactPreviewZoom(artifactPinch.zoom * (distance / artifactPinch.distance))
}

function handlePreviewTouchEnd(event) {
  if (event.touches.length < 2) artifactPinch = null
}

function canZoomPreview(preview) {
  return preview.status === 'ready' && !preview.unsupported
}

function renderArtifactPreview() {

  const preview = state.artifactPreview
  if (!preview) return null
  const artifact = preview.artifact
  const mime = artifactMime(artifact)
  let body = null
  if (preview.status === 'loading') {
    body = h('div', { class: 'artifact-preview-state' }, '正在读取产物…')
  } else if (preview.status === 'error') {
    body = h('div', { class: 'artifact-preview-state' },
      h('div', { class: 'artifact-preview-error' }, `无法预览：${preview.error || '未知错误'}`),
      h('button', { type: 'button', class: 'chip-btn', onClick: () => { void openArtifactPreview(artifact) } }, '重试'),
    )
  } else if (preview.kind === 'image' && preview.url) {
    body = h('div', { class: 'artifact-preview-image-wrap' },
      h('img', {
        id: 'artifact-preview-image', src: preview.url, alt: artifact.name || '图片产物',
        class: 'artifact-preview-image', style: artifactImageStyle(preview.zoom || 1),
      }),
    )
  } else if (preview.unsupported) {
    body = h('div', { class: 'artifact-preview-state' },
      h('div', null, 'HTML 文件超过 3 MB，不支持直接预览，请下载查看。'),
    )
  } else if (preview.kind === 'html' && preview.url) {
    body = h('div', {
      class: 'artifact-preview-html-wrap', 'data-preview-zoomable': 'true',
      style: { zoom: String(preview.zoom || 1) },
    },
      h('iframe', {
        class: 'artifact-preview-frame',
        src: preview.url,
        title: `HTML 预览：${artifact.name || '产物'}`,
        sandbox: 'allow-scripts allow-forms allow-modals allow-popups',
        referrerpolicy: 'no-referrer',
        loading: 'eager',
      }),
    )
  } else {
    const markdown = preview.kind === 'text' && (mime === 'text/markdown' || /\.md$/i.test(artifact.name || '') || /\.markdown$/i.test(artifact.name || ''))
    body = h('div', {
      class: 'artifact-preview-text-wrap', 'data-preview-zoomable': 'true',
      style: { zoom: String(preview.zoom || 1) },
    },
      preview.truncated
        ? h('div', { class: 'artifact-preview-note' }, '文件较大，仅预览前 512 KiB。下载可查看完整内容。')
        : null,
      markdown
        ? h('div', { class: 'artifact-preview-markdown' }, renderMarkdown(preview.text))
        : h('pre', { class: 'artifact-preview-text' }, preview.text),
    )
  }
  return h('div', {
    class: 'artifact-preview-backdrop',
    onClick: (event) => { if (event.target === event.currentTarget) closeArtifactPreview() },
  },
    h('div', {
      class: 'artifact-preview', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'artifact-preview-title',
    },
      h('div', { class: 'artifact-preview-head' },
        h('div', { class: 'artifact-preview-heading' },
          h('div', { class: 'artifact-preview-title', id: 'artifact-preview-title' }, artifact.name || artifact.id || '产物'),
          h('div', { class: 'artifact-preview-meta' }, `${mime} · ${fmtBytes(artifact.size)}`),
        ),
        h('button', { type: 'button', class: 'chip-btn', onClick: () => { void downloadArtifact(artifact) } }, '下载'),
        h('button', { type: 'button', class: 'chip-btn', 'aria-label': '关闭预览', onClick: closeArtifactPreview }, '关闭'),
      ),
      h('div', {
        class: `artifact-preview-body artifact-preview-body-${preview.kind}`,
        onTouchstart: handlePreviewTouchStart,
        onTouchmove: handlePreviewTouchMove,
        onTouchend: handlePreviewTouchEnd,
        onTouchcancel: handlePreviewTouchEnd,
      }, body),
      canZoomPreview(preview)
        ? h('div', { class: 'artifact-preview-zoom-bar' },
            h('button', {
              id: 'artifact-preview-zoom-out', type: 'button', class: 'zoom-btn', 'aria-label': '缩小预览',
              disabled: (preview.zoom || 1) <= 1,
              onClick: () => { setArtifactPreviewZoom((state.artifactPreview?.zoom || 1) - 0.25) },
            }, '−'),
            h('span', { id: 'artifact-preview-zoom-label', class: 'zoom-label' }, `${Math.round((preview.zoom || 1) * 100)}%`),
            h('button', {
              id: 'artifact-preview-zoom-in', type: 'button', class: 'zoom-btn', 'aria-label': '放大预览',
              onClick: () => { setArtifactPreviewZoom((state.artifactPreview?.zoom || 1) + 0.25) },
            }, '＋'),
            h('button', {
              id: 'artifact-preview-zoom-reset', type: 'button', class: 'zoom-btn',
              disabled: (preview.zoom || 1) <= 1,
              onClick: () => { setArtifactPreviewZoom(1) },
            }, '重置'),
          )
        : null,
    ),
  )
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

function rememberListPosition(sessionId = null) {
  if (state.view !== 'list') return
  state.listScrollY = window.scrollY
  state.listReturnSessionId = sessionId
}

function restoreListPosition() {
  const sessionId = state.listReturnSessionId
  const savedScrollY = state.listScrollY
  requestAnimationFrame(() => {
    if (sessionId) {
      const card = [...document.querySelectorAll('.session-card')]
        .find(element => element.dataset.sessionId === sessionId)
      if (card) {
        const topbar = document.querySelector('.topbar')
        const offset = topbar ? topbar.getBoundingClientRect().height : 0
        const top = card.getBoundingClientRect().top + window.scrollY - offset - 12
        window.scrollTo(0, Math.max(0, top))
        card.classList.add('jump-highlight')
        setTimeout(() => card.classList.remove('jump-highlight'), 1800)
        return
      }
    }
    window.scrollTo(0, Math.max(0, Number(savedScrollY) || 0))
  })
}

function openNewSession() {
  rememberListPosition(null)
  state.composerPicker = null
  state.showRoundsSheet = false
  state.artifactsExpanded = false
  state.view = 'new'
  state.activeSessionId = null
  state.pendingNewSessionId = null
  state.newSessionWorkspaceId = null
  state.newSessionModel = null
  state.sessionStack = []
  state.composerText = ''
  state.composerFiles = []
  state.forceFocusComposer = true
  render()
}

async function requestSubagentSession(sessionId) {
  if (!sessionId || state.requestedSessions.has(sessionId)) return
  const meta = findSessionMeta(sessionId)
  if (!meta || meta.origin !== 'subagent' || !meta.openable || meta.sessionEtag) return
  state.requestedSessions.add(sessionId)
  try {
    await sendCommand('requestSession', { sessionId })
  } catch (error) {
    state.requestedSessions.delete(sessionId)
    toast(`请求子会话失败：${error.message || error}`, 'bad')
  }
}

function showSession(id) {
  state.composerPicker = null
  state.showRoundsSheet = false
  state.artifactsExpanded = false
  state.activeSessionId = id
  state.view = 'session'
  state.forceScrollBottom = true
  render()
  schedulePoll(60)
  const meta = findSessionMeta(id)
  if (meta?.origin === 'subagent' && meta.openable && !meta.sessionEtag) {
    void requestSubagentSession(id)
  }
}

function openSession(id) {
  const target = findSessionMeta(id)
  if (!target) return
  if (state.view === 'list') {
    rememberListPosition(target.origin === 'subagent'
      ? (target.rootSessionId || target.parentSessionId || null)
      : id)
  }
  const currentId = state.activeSessionId
  if (currentId && currentId !== id) {
    const currentMeta = findSessionMeta(currentId)
    if (currentMeta && target.origin === 'subagent') {
      state.sessionStack = [...state.sessionStack, currentId]
    } else if (target.origin !== 'subagent') {
      state.sessionStack = []
    }
  } else if (target.origin !== 'subagent') {
    state.sessionStack = []
  }
  if (target.origin === 'subagent' && state.composerFiles.length > 0) {
    state.composerFiles = []
    toast('子智能体仅支持文本消息，已清空附件', 'bad')
  }
  showSession(id)
}

function backFromSession() {
  const current = findSessionMeta(state.activeSessionId)
  if (current?.origin !== 'subagent') {
    backToList()
    return
  }
  const previous = state.sessionStack.pop()
  if (previous && findSessionMeta(previous)) {
    showSession(previous)
    return
  }
  if (current.parentSessionId && findSessionMeta(current.parentSessionId)) {
    state.sessionStack = []
    showSession(current.parentSessionId)
    return
  }
  backToList()
}

function backToList() {
  state.composerPicker = null
  state.showRoundsSheet = false
  state.artifactsExpanded = false
  state.view = 'list'
  state.activeSessionId = null
  state.pendingNewSessionId = null
  state.sessionStack = []
  render()
  restoreListPosition()
}

function handleAndroidBack() {
  if (state.artifactPreview) {
    closeArtifactPreview()
    return true
  }
  if (state.showRoundsSheet) {
    closeRoundsSheet()
    return true
  }
  if (state.showDeviceSheet) {
    state.showDeviceSheet = false
    render()
    return true
  }
  if (state.composerPicker) {
    closeComposerPicker()
    return true
  }
  if (state.view === 'session') {
    backFromSession()
    return true
  }
  if (state.view === 'new') {
    backToList()
    return true
  }
  return false
}

window.__dshHandleBack = handleAndroidBack

function toggleProcess(id) {
  if (state.expanded.has(id)) state.expanded.delete(id)
  else state.expanded.add(id)
  render()
}

function findModel(index, provider, model) {
  for (const group of index?.catalogs?.models?.groups || []) {
    if (group.id !== provider) continue
    for (const item of group.models || []) {
      if (item.id === model) return item
    }
  }
  return null
}

function permissionLabel(index, value) {
  if (!value) return '权限模式'
  const option = (index?.catalogs?.permissions?.options || []).find(item => item.value === value)
  return option?.name || value
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function connectionClass() {
  if (state.connected === true) return 'ok'
  if (state.connected === false) return 'bad'
  return ''
}

function connectionLabel() {
  return state.connected === true ? '在线' : state.connected === false ? '离线' : '连接中'
}

function sessionOnlineNode() {
  const label = connectionLabel()
  return h('span', { class: 'session-online', title: label, 'aria-label': label },
    h('span', { class: `conn-dot ${connectionClass()}`, 'aria-hidden': 'true' }),
    h('span', null, label),
  )
}

function renderTopbar() {
  const pairing = currentPairing()
  const connLabel = connectionLabel()
  return h('header', { class: 'topbar' },
    h('span', { class: `conn-dot ${connectionClass()}`, role: 'img', 'aria-label': connLabel }),
    h('span', { class: 'conn-text' }, connLabel),
    h('span', { class: 'title' }, 'DSH Mobile'),
    h('span', { class: 'spacer' }),
    pairing
      ? [
          h('button', {
            id: 'device-btn', type: 'button', class: 'device-btn', title: '设备与配对', 'aria-label': '切换设备与配对',
            onClick: () => { state.showDeviceSheet = true; render() },
          }, `${pairing.name || pairLabel(pairing)} ▾`),
          h('button', {
            id: 'refresh-btn', type: 'button', class: 'icon-btn', title: '刷新', 'aria-label': '刷新',
            onClick: () => { void refreshNow() },
          }, '↻'),
        ]
      : null,
  )
}

function pairLabel(pairing) {
  return pairing.id.slice(0, 8)
}

function renderPairItem(pairing, active) {
  return h('div', { class: `pair-item${active ? ' active' : ''}` },
    h('div', { class: 'grow' },
      h('div', { class: 'name' }, pairing.name || pairLabel(pairing)),
      h('div', { class: 'id' }, pairing.id),
    ),
    active
      ? h('span', { class: 'badge brand' }, '当前')
      : h('button', { type: 'button', class: 'chip-btn', onClick: () => { void switchPairing(pairing.id) } }, '切换'),
    h('button', {
      type: 'button', class: 'chip-btn', style: { color: 'var(--bad)' },
      onClick: () => { void removePairing(pairing.id) },
    }, '移除'),
  )
}

function pairForm() {
  return h('div', { class: 'pair-add' },
    h('div', { class: 'row', style: { marginBottom: '8px' } },
      h('strong', { style: { fontSize: '14px' } }, '添加配对'),
      h('span', { class: 'small' }, '粘贴配对链接，或选择二维码图片'),
    ),
    h('textarea', {
      id: 'pair-input', 'aria-label': '配对链接或配对码',
      placeholder: '粘贴配对链接 / 配对码，或点击下方按钮选择二维码图片',
      value: state.pairInput,
      onInput: (event) => { state.pairInput = event.target.value },
    }),
    h('div', { class: 'pair-row', style: { marginTop: '8px' } },
      h('button', { type: 'button', class: 'primary-btn', onClick: () => { void pairFromInput() } }, '配对'),
      h('label', { class: 'chip-btn file-label' },
        '选择二维码图片',
        h('input', {
          type: 'file', accept: 'image/*', 'aria-label': '选择配对二维码图片',
          onChange: (event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void pairFromQrFile(file)
          },
        }),
      ),
    ),
  )
}

function renderPairScreen() {
  return h('div', { class: 'pair-screen' },
    h('h1', { class: 'hero' }, '连接你的 DSH 电脑'),
    h('p', { class: 'hero-sub' }, '在电脑上的 DSH「设置 → OSS 手机桥」中保存配置并生成配对链接或二维码；在下方粘贴配对链接或选择二维码图片即可配对。状态与消息都经 AES-256-GCM 加密后通过阿里云 OSS 传输。'),
    h('div', { class: 'card' },
      h('h2', { class: 'section-title' }, '配对现有电脑'),
      h('ol', { class: 'steps' },
        h('li', null, '在电脑上打开 DSH 的「设置 → OSS 手机桥」，导入 Cloud Shell 凭据并执行连接测试。'),
        h('li', null, '在配对区域复制配对链接，或保存/展示二维码图片。'),
        h('li', null, '在下方粘贴配对链接，或点击「选择二维码图片」；手机无需与电脑处于同一局域网。'),
      ),
      pairForm(),
      state.pairings.length > 0
        ? h('div', { style: { marginTop: '14px' } },
            h('div', { class: 'small', style: { marginBottom: '8px' } }, '已保存的设备'),
            h('div', { class: 'pair-list' }, state.pairings.map(pairing => renderPairItem(pairing, false))),
          )
        : null,
    ),
    h('p', { class: 'small', style: { padding: '0 4px' } }, '提示：二维码通过系统文件选择器读取，不需要摄像头权限；也可以直接粘贴配对链接。'),
  )
}

function renderDeviceSheet() {
  const pairing = currentPairing()
  return h('div', {
    class: 'sheet-backdrop',
    onClick: (event) => { if (event.target === event.currentTarget) { state.showDeviceSheet = false; render() } },
  },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'device-sheet-title' },
      h('div', { class: 'sheet-head' },
        h('h2', { id: 'device-sheet-title' }, '设备与配对'),
        h('button', { type: 'button', class: 'chip-btn', onClick: () => { state.showDeviceSheet = false; render() } }, '关闭'),
      ),
      h('div', { class: 'pair-list' }, state.pairings.map(item => renderPairItem(item, item.id === state.activeId))),
      pairing ? null : h('div', { class: 'small', style: { marginBottom: '10px' } }, '当前没有已激活的设备。'),
      pairForm(),
    ),
  )
}

function buildSessionGroups(index) {
  if (!index || !Array.isArray(index.workspaces)) return null
  const sessions = Array.isArray(index.sessions) ? index.sessions : []
  const byId = new Map(sessions.map(session => [session.id, session]))
  const pinnedOrder = new Map((index.pinnedSessionIds || []).map((id, position) => [String(id), position]))
  const sortSessionIds = (ids) => {
    const seen = new Set()
    const members = []
    const originalOrder = new Map()
    for (const raw of ids || []) {
      const id = String(raw)
      if (seen.has(id)) continue
      seen.add(id)
      originalOrder.set(id, members.length)
      const session = byId.get(id)
      if (session) members.push(session)
    }
    return members.sort((left, right) => {
      const leftPinned = pinnedOrder.has(left.id)
      const rightPinned = pinnedOrder.has(right.id)
      if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
      if (leftPinned && rightPinned) return (pinnedOrder.get(left.id) ?? 0) - (pinnedOrder.get(right.id) ?? 0)
      return (originalOrder.get(left.id) ?? 0) - (originalOrder.get(right.id) ?? 0)
    })
  }
  const accounted = new Set()
  const groups = []
  for (const workspace of index.workspaces) {
    const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
    for (const id of ids) accounted.add(String(id))
    groups.push({
      id: `workspace:${workspace.id}`,
      title: workspace.title || workspace.path || '工作区',
      path: workspace.path || '',
      sessions: sortSessionIds(ids),
    })
  }
  const ungrouped = sessions.filter(session => !accounted.has(session.id))
  if (ungrouped.length > 0) {
    groups.push({
      id: 'ungrouped',
      title: '未分组',
      path: '',
      sessions: sortSessionIds(ungrouped.map(session => session.id)),
    })
  }
  return groups
}

function toggleSessionGroup(groupId) {
  if (state.collapsedGroups.has(groupId)) state.collapsedGroups.delete(groupId)
  else state.collapsedGroups.add(groupId)
  render()
}

function setSortMode(mode) {
  state.sortMode = mode === 'grouped' ? 'grouped' : 'recent'
  saveSortMode()
  render()
}

function renderSessionCard(index, session, options = {}) {
  const meta = []
  if (options.workspaceLabel) {
    meta.push(h('span', {
      class: 'badge workspace', title: options.workspacePath || options.workspaceLabel,
    }, options.workspaceLabel))
  }
  if (session.running) meta.push(h('span', { class: 'badge running' }, '● ' + runningLabel(session)))
  if ((session.queue || []).length > 0) meta.push(h('span', { class: 'badge queue' }, `排队 ${session.queue.length}`))
  const pendingCount = pendingForSession(session.id).length
  if (pendingCount > 0) meta.push(h('span', { class: 'badge pending' }, `待处理 ${pendingCount}`))
  const childSubagents = directSubagents(index, session.id)
  if (childSubagents.length > 0) {
    const childRunning = childSubagents.filter(child => child.running).length
    meta.push(h('span', {
      class: 'badge subagents',
    }, `子智能体 ${childSubagents.length}${childRunning > 0 ? ` · 运行 ${childRunning}` : ''}`))
  }
  if (session.model) meta.push(h('span', { class: 'badge' }, `${session.model.provider}/${session.model.model}`))
  if (session.permission?.currentValue) meta.push(h('span', { class: 'badge' }, permissionLabel(index, session.permission.currentValue)))
  const context = contextText(session.context)
  if (context) meta.push(h('span', { class: 'badge' }, context))
  const usage = tokenUsageText(session.tokenUsage)
  if (usage) meta.push(h('span', { class: 'badge' }, usage))
  meta.push(h('span', null, relTime(session.updatedAt)))
  return h('button', {
    type: 'button', class: 'session-card', key: session.id,
    dataset: { sessionId: session.id },
    onClick: () => openSession(session.id),
  },
    h('div', { class: 's-title' }, session.title || '新会话'),
    h('div', { class: 's-meta' }, meta),
    session.goal?.objective
      ? h('div', { class: 's-goal' }, `目标 · ${goalPhaseLabel(session.goal.phase)} · ${session.goal.objective}`)
      : null,
  )
}

function renderSessionList(index) {
  const sessions = index.sessions || []
  const pending = collectPending(index)
  const pendingOverview = pending.length > 0
    ? h('div', { class: 'card pending-overview', key: 'pending-overview' },
        h('div', { class: 'section-title', style: { marginTop: '0' } }, `等待处理 · ${pending.length}`),
        h('div', { class: 'pending-list' }, pending.map(item => renderPendingCard(item, { showSession: true }))),
      )
    : null
  const head = h('div', { class: 'list-head' },
    h('h2', null, '会话'),
    h('div', { class: 'row' },
      h('span', { class: 'small' }, `${sessions.length} 个会话`),
      h('button', { id: 'new-session-btn', type: 'button', class: 'chip-btn', onClick: openNewSession }, '＋ 新会话'),
    ),
  )
  const toolbar = h('div', { class: 'list-toolbar' },
    h('span', { class: 'small' }, '排序'),
    h('div', { class: 'sort-toggle', role: 'group', 'aria-label': '会话排序' },
      h('button', {
        type: 'button', class: `sort-btn${state.sortMode === 'recent' ? ' active' : ''}`,
        'aria-pressed': state.sortMode === 'recent' ? 'true' : 'false',
        onClick: () => setSortMode('recent'),
      }, '最近更新'),
      h('button', {
        type: 'button', class: `sort-btn${state.sortMode === 'grouped' ? ' active' : ''}`,
        'aria-pressed': state.sortMode === 'grouped' ? 'true' : 'false',
        onClick: () => setSortMode('grouped'),
      }, '按分组'),
    ),
    h('span', { class: 'small toolbar-hint' }, state.sortMode === 'recent' ? '按最新消息活动' : '按工作区分组'),
  )
  if (sessions.length === 0) {
    return h('div', null,
      head,
      toolbar,
      pendingOverview,
      h('div', { class: 'empty' }, '电脑端还没有可展示的会话。在 DSH 中新建会话并发送一条消息后，这里会自动出现。'),
    )
  }
  if (state.sortMode === 'recent') {
    const workspaceLabels = buildWorkspaceLabels(index)
    const recent = sortSessionsRecent(index, sessions)
    return h('div', null,
      head,
      toolbar,
      pendingOverview,
      h('div', { class: 'session-list' }, recent.map(session => {
        const workspace = workspaceLabels.get(session.id)
        return renderSessionCard(index, session, {
          workspaceLabel: workspace?.title,
          workspacePath: workspace?.path,
        })
      })),
    )
  }
  const groups = buildSessionGroups(index)
  if (!groups) {
    return h('div', null,
      head,
      toolbar,
      pendingOverview,
      h('div', { class: 'session-list' }, sessions.map(session => renderSessionCard(index, session))),
    )
  }
  return h('div', null,
    head,
    toolbar,
    pendingOverview,
    h('div', { class: 'session-groups' }, groups.map(group => {
      const collapsed = state.collapsedGroups.has(group.id)
      return h('section', { class: 'session-group', key: group.id },
        h('button', {
          type: 'button', class: 'group-head', 'aria-expanded': collapsed ? 'false' : 'true',
          onClick: () => toggleSessionGroup(group.id),
        },
          h('span', { class: 'group-chevron', 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
          h('span', { class: 'group-title' }, group.title),
          h('span', { class: 'group-count' }, String(group.sessions.length)),
        ),
        collapsed
          ? null
          : group.sessions.length > 0
            ? h('div', { class: 'session-list' }, group.sessions.map(session => renderSessionCard(index, session)))
            : h('div', { class: 'empty group-empty' }, '暂无会话'),
      )
    })),
  )
}

function pendingReason(pending) {
  if (pending.displayReason && typeof pending.displayReason === 'object') {
    const lang = typeof navigator !== 'undefined' ? (navigator.language || '') : ''
    if (lang.startsWith('zh')) return pending.displayReason.zh || pending.displayReason.en || pending.reason || ''
    return pending.displayReason.en || pending.displayReason.zh || pending.reason || ''
  }
  return pending.reason || ''
}

function collectPending(index = state.index) {
  const items = []
  const seen = new Set()
  const push = (pending) => {
    if (!pending || typeof pending !== 'object' || typeof pending.id !== 'string' || seen.has(pending.id)) return
    seen.add(pending.id)
    items.push(pending)
  }
  for (const session of allSessionMetas(index)) {
    for (const pending of session.pending || []) push(pending)
  }
  for (const pending of index?.pending || []) push(pending)
  return items
}

function pendingForSession(sessionId) {
  return collectPending().filter(pending => pending.sessionId === sessionId)
}

function pendingSessionLabel(pending) {
  if (pending.sessionTitle) return pending.sessionTitle
  const session = findSessionMeta(pending.sessionId)
  if (session?.title) return session.title
  if (session?.origin === 'subagent') return subagentDisplayName(session)
  return pending.sessionId ? String(pending.sessionId).replace(/^session-/, '').slice(0, 8) : ''
}

function pendingSessionNode(pending, showSession) {
  if (!showSession) return null
  const label = pendingSessionLabel(pending) || '未知会话'
  const session = findSessionMeta(pending.sessionId)
  if (session) {
    return h('button', {
      type: 'button', class: 'p-session small p-session-link',
      onClick: () => openSession(session.id),
    }, `会话：${label}`)
  }
  return h('div', { class: 'p-session small' }, `会话：${label}`)
}

function renderPendingCard(pending, options = {}) {
  if (pending.kind === 'approval') {
    const busy = state.answerBusy.has(pending.id)
    const reason = pendingReason(pending)
    return h('div', { class: 'pending-card', key: pending.id },
      h('div', { class: 'p-title' }, `需要审批 · ${pending.toolName || '工具'}`),
      pendingSessionNode(pending, options.showSession),
      reason ? h('div', { class: 'p-reason' }, reason) : null,
      h('div', { class: 'p-actions' },
        h('button', { type: 'button', class: 'primary-btn', disabled: busy, onClick: () => { void answerApproval(pending, 'allowed-once') } }, busy ? '处理中…' : '批准'),
        h('button', { type: 'button', class: 'danger-btn', disabled: busy, onClick: () => { void answerApproval(pending, 'rejected') } }, '拒绝'),
      ),
    )
  }
  const busy = state.answerBusy.has(pending.id)
  const items = (pending.questions || []).map(question => {
    const key = `${pending.id}:${question.id}`
    let draft = state.questionDrafts.get(key)
    if (!draft) {
      draft = { selected: [], custom: '' }
      state.questionDrafts.set(key, draft)
    }
    const options = Array.isArray(question.options) ? question.options : []
    const inputType = question.multiSelect ? 'checkbox' : 'radio'
    return h('div', { class: 'question-item', key },
      question.header ? h('div', { class: 'small' }, question.header) : null,
      h('div', { class: 'q-text' }, question.question || question.id),
      question.detail ? h('div', { class: 'q-detail' }, question.detail) : null,
      ...options.map((option, optionIndex) => {
        const checked = draft.selected.includes(option.label)
        const inputId = `q-${pending.id}-${question.id}-${optionIndex}`.replace(/[^A-Za-z0-9_-]/g, '_')
        return h('label', { class: `option-row${checked ? ' selected' : ''}`, for: inputId },
          h('input', {
            id: inputId, type: inputType, name: `${pending.id}-${question.id}`,
            checked,
            onChange: () => {
              if (question.multiSelect) {
                if (draft.selected.includes(option.label)) {
                  draft.selected = draft.selected.filter(label => label !== option.label)
                } else {
                  draft.selected = [...draft.selected, option.label]
                }
              } else {
                draft.selected = [option.label]
              }
              state.questionDrafts.set(key, draft)
              render()
            },
          }),
          h('div', { class: 'grow' },
            h('div', null, option.label),
            option.description ? h('div', { class: 'option-desc' }, option.description) : null,
          ),
        )
      }),
      h('textarea', {
        id: 'q-custom-' + key.replace(/[^A-Za-z0-9_-]/g, '_'),
        'aria-label': '回答',
        placeholder: options.length > 0 ? '其他回答（可选）' : '输入回答',
        value: draft.custom,
        onInput: (event) => { draft.custom = event.target.value; state.questionDrafts.set(key, draft) },
      }),
    )
  })
  return h('div', { class: 'pending-card', key: pending.id },
    h('div', { class: 'p-title' }, '需要回答'),
    pendingSessionNode(pending, options.showSession),
    ...items,
    h('div', { class: 'p-actions' },
      h('button', { type: 'button', class: 'primary-btn', disabled: busy, onClick: () => { void answerQuestion(pending) } }, busy ? '处理中…' : '提交回答'),
    ),
  )
}

function renderProcessCard(item) {
  const open = state.expanded.has(item.id)
  const summary = []
  summary.push(`${item.steps || 0} 步`)
  summary.push(`${item.toolCalls || 0} 次工具调用`)
  if (item.toolErrorCount) summary.push(`工具失败 ${item.toolErrorCount}`)
  if (item.thinkingSegments) summary.push(`思考 ${item.thinkingSegments} 段/${item.thinkingChars || 0} 字`)
  summary.push(`耗时 ${fmtDuration(item.durationMs)}`)
  const toolEntries = Object.entries(item.toolCounts || {})
  const toolErrors = Array.isArray(item.toolErrors) ? item.toolErrors : []
  return h('div', { class: `process-card${open ? ' open' : ''}`, key: item.id },
    h('button', { type: 'button', id: 'process-head-' + String(item.id).replace(/[^A-Za-z0-9_-]/g, '_'), class: 'process-head', onClick: () => toggleProcess(item.id), 'aria-expanded': open ? 'true' : 'false' },
      h('span', { class: 'caret' }, '▶'),
      h('span', { class: 'process-summary' }, summary.join(' · ')),
      h('span', { class: 'small' }, open ? '收起' : '展开'),
    ),
    h('div', { class: 'process-body' },
      h('div', { class: 'metric-grid' },
        h('div', { class: 'metric' }, h('div', { class: 'm-k' }, '步数'), h('div', { class: 'm-v' }, String(item.steps || 0))),
        h('div', { class: 'metric' }, h('div', { class: 'm-k' }, '工具调用数'), h('div', { class: 'm-v' }, String(item.toolCalls || 0))),
        h('div', { class: 'metric' }, h('div', { class: 'm-k' }, '思考段数/字数'), h('div', { class: 'm-v' }, `${item.thinkingSegments || 0} 段 / ${item.thinkingChars || 0} 字`)),
        h('div', { class: 'metric' }, h('div', { class: 'm-k' }, '耗时'), h('div', { class: 'm-v' }, fmtDuration(item.durationMs))),
      ),
      h('div', { class: 'tool-counts' },
        toolEntries.length > 0
          ? toolEntries.map(([name, count]) => h('span', { class: 'tool-tag', key: name }, `${name} × ${count}`))
          : h('span', { class: 'small' }, '无工具调用'),
      ),
      item.toolErrorCount > 0 ? h('div', { class: 'process-errors' },
        ...toolErrors.map((failure, index) => h('div', { class: 'process-error-row', key: index },
          `工具失败 · ${failure.name || '工具'}${failure.code ? ` · ${failure.code}` : ''}${failure.reason ? `：${failure.reason}` : ''}`,
        )),
        item.toolErrorCount > toolErrors.length
          ? h('div', { class: 'small' }, `另有 ${item.toolErrorCount - toolErrors.length} 个工具失败未列出`)
          : null,
      ) : null,
    ),
  )
}

function splitTableRow(line) {
  let value = line.trim()
  if (value.startsWith('|')) value = value.slice(1)
  if (value.endsWith('|')) value = value.slice(0, -1)
  return value.split('|').map(cell => cell.trim())
}

const MATH_MACROS = Object.freeze({
  '\\Sha': '\\text{Ш}',
  '\\Br': '\\operatorname{Br}',
})
const MATH_HTML_CACHE = new Map()
const MATH_CACHE_LIMIT = 3000
const INLINE_LINK_PATTERN = /^\[([^\]]+)\]\(([^)\n]+)\)/
const MARKDOWN_ESCAPABLE = new Set('\\`*_{}[]()#+-.!|$')
const mathObserver = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        renderMathElement(entry.target)
        mathObserver.unobserve(entry.target)
      }
    }, { root: null, rootMargin: '800px 0px', threshold: 0 })
  : null

function normalizeMathTex(tex) {
  // Bare '#' is a Markdown/LaTeX-prose slip rather than a macro argument; KaTeX
  // rejects it, so render it as the literal # symbol.
  return String(tex || '').replace(/(^|[^\\])#/g, '$1\\#')
}

function renderKatexHtml(tex, displayMode) {
  const cacheKey = `${displayMode ? 'D' : 'I'}:${tex}`
  if (MATH_HTML_CACHE.has(cacheKey)) return MATH_HTML_CACHE.get(cacheKey)
  let html = null
  const katex = globalThis.katex
  if (katex && typeof katex.renderToString === 'function') {
    try {
      html = katex.renderToString(normalizeMathTex(tex), {
        displayMode,
        throwOnError: true,
        strict: 'ignore',
        trust: false,
        output: 'html',
        macros: { ...MATH_MACROS },
      })
    } catch {
      html = null
    }
  }
  if (MATH_HTML_CACHE.size >= MATH_CACHE_LIMIT) MATH_HTML_CACHE.clear()
  MATH_HTML_CACHE.set(cacheKey, html)
  return html
}

function renderMathElement(element) {
  const data = element?.__math
  if (!data || data.rendered) return false
  data.rendered = true
  element.classList.remove('math-pending')
  const html = renderKatexHtml(data.tex, data.displayMode)
  if (html !== null) {
    element.innerHTML = html
    return true
  }
  element.classList.add('math-fallback')
  element.textContent = data.fallbackText
  return true
}

function observePendingMath() {
  if (!mathObserver) return
  for (const element of document.querySelectorAll('.math-pending')) mathObserver.observe(element)
}

function appendMath(parent, tex, displayMode, fallbackText) {
  const wrapper = document.createElement('span')
  wrapper.className = `${displayMode ? 'math-display' : 'math-inline'} math-pending`
  const fallback = fallbackText || (displayMode ? `\\[${tex}\\]` : `\\(${tex}\\)`)
  wrapper.textContent = fallback
  wrapper.__math = { tex, displayMode, fallbackText: fallback, rendered: false }
  parent.appendChild(wrapper)
  if (mathObserver) mathObserver.observe(wrapper)
  else renderMathElement(wrapper)
}

function findBackslashMathClose(source, start, closeChar) {
  let index = start
  while (index < source.length) {
    if (source[index] !== '\\') {
      index += 1
      continue
    }
    let end = index
    while (end < source.length && source[end] === '\\') end += 1
    const count = end - index
    if (count % 2 === 1 && source[end] === closeChar) {
      return { closeStart: end - 1, end: end + 1 }
    }
    index = end
  }
  return null
}

function dollarEscaped(source, index) {
  let backslashes = 0
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) backslashes += 1
  return backslashes % 2 === 1
}

function findDoubleDollarClose(source, start) {
  let index = start
  while (index < source.length - 1) {
    if (source[index] !== '$') {
      index += 1
      continue
    }
    if (dollarEscaped(source, index)) {
      index += 1
      continue
    }
    if (source[index + 1] === '$') {
      if (source[index + 2] === '$') {
        index += 3
        continue
      }
      return { closeStart: index, end: index + 2 }
    }
    index += 1
  }
  return null
}

function findSingleDollarClose(source, start) {
  let index = start
  while (index < source.length) {
    if (source[index] === '\n' || source[index] === '\r') return null
    if (source[index] !== '$') {
      index += 1
      continue
    }
    if (dollarEscaped(source, index)) {
      index += 1
      continue
    }
    const previous = source[index - 1] || ''
    const next = source[index + 1] || ''
    if (index > start && !/\s/.test(previous) && next !== '$' && !/[A-Za-z0-9\\`]/.test(next)) {
      return { closeStart: index, end: index + 1 }
    }
    index += 1
  }
  return null
}

function tryParseInlineMath(source, index) {
  if (source[index] === '\\') {
    const opener = source[index + 1]
    if (opener !== '(' && opener !== '[') return null
    if (index > 0 && source[index - 1] === '\\') return null
    const close = findBackslashMathClose(source, index + 2, opener === '(' ? ')' : ']')
    if (!close) return null
    const tex = source.slice(index + 2, close.closeStart)
    if (!tex.trim()) return null
    return {
      tex,
      displayMode: opener === '[',
      end: close.end,
      raw: source.slice(index, close.end),
    }
  }
  return null
}

function looksLikeDisplayMathStart(line) {
  const trimmed = String(line || '').replace(/^\s+/, '')
  return trimmed.startsWith('\\[')
    || (trimmed.startsWith('$$') && !trimmed.startsWith('$$$'))
    || /^\\begin\{(equation\*?|align\*?|gather\*?)\}/.test(trimmed)
}

function tryParseDisplayMath(lines, startIndex) {
  const first = lines[startIndex]
  if (typeof first !== 'string') return null
  const leading = first.match(/^\s*/)[0]
  const trimmed = first.slice(leading.length)
  const envMatch = /^\\begin\{(equation\*?|align\*?|gather\*?)\}/.exec(trimmed)
  const doubleDollar = trimmed.startsWith('$$') && !trimmed.startsWith('$$$')
  const bracket = trimmed.startsWith('\\[')
  if (!envMatch && !doubleDollar && !bracket) return null
  // A display formula may contain line breaks, but not a blank line; stop at
  // one so an unmatched opener cannot swallow the rest of the message.
  let endLine = startIndex + 1
  while (endLine < lines.length && !/^\s*$/.test(lines[endLine])) endLine += 1
  const source = [trimmed, ...lines.slice(startIndex + 1, endLine)].join('\n')
  const lineCount = (value) => value.split('\n').length
  const restAfter = (end) => {
    const lineEnd = source.indexOf('\n', end)
    return source.slice(end, lineEnd === -1 ? source.length : lineEnd)
  }
  if (doubleDollar) {
    const close = findDoubleDollarClose(source, 2)
    if (!close || restAfter(close.end).trim() !== '') return null
    const tex = source.slice(2, close.closeStart)
    if (!tex.trim()) return null
    return {
      tex,
      raw: source.slice(0, close.end),
      endIndex: startIndex + lineCount(source.slice(0, close.end)),
    }
  }
  if (bracket) {
    const close = findBackslashMathClose(source, 2, ']')
    if (!close || restAfter(close.end).trim() !== '') return null
    const tex = source.slice(2, close.closeStart)
    if (!tex.trim()) return null
    return {
      tex,
      raw: source.slice(0, close.end),
      endIndex: startIndex + lineCount(source.slice(0, close.end)),
    }
  }
  const env = envMatch[1]
  const openToken = `\\begin{${env}}`
  const closeToken = `\\end{${env}}`
  const closeAt = source.indexOf(closeToken, openToken.length)
  if (closeAt === -1) return null
  const end = closeAt + closeToken.length
  if (restAfter(end).trim() !== '') return null
  return {
    tex: source.slice(0, end),
    raw: source.slice(0, end),
    endIndex: startIndex + lineCount(source.slice(0, end)),
  }
}

function appendInlineMarkdown(parent, text) {
  const source = String(text || '')
  let index = 0
  let buffer = ''
  const flush = () => {
    if (buffer) {
      parent.appendChild(document.createTextNode(buffer))
      buffer = ''
    }
  }
  while (index < source.length) {
    const char = source[index]
    if (char === '`') {
      const end = source.indexOf('`', index + 1)
      const newline = source.indexOf('\n', index + 1)
      if (end > index + 1 && (newline === -1 || end < newline)) {
        flush()
        parent.appendChild(h('code', { class: 'md-inline' }, source.slice(index + 1, end)))
        index = end + 1
        continue
      }
    }
    if (char === '*' && source[index + 1] === '*') {
      const end = source.indexOf('**', index + 2)
      if (end > index + 2) {
        flush()
        const strong = document.createElement('strong')
        appendInlineMarkdown(strong, source.slice(index + 2, end))
        parent.appendChild(strong)
        index = end + 2
        continue
      }
    }
    if (char === '*') {
      const newline = source.indexOf('\n', index + 1)
      const end = source.indexOf('*', index + 1)
      if (end > index + 1 && (newline === -1 || end < newline)) {
        flush()
        const em = document.createElement('em')
        appendInlineMarkdown(em, source.slice(index + 1, end))
        parent.appendChild(em)
        index = end + 1
        continue
      }
    }
    if (char === '[') {
      const linkMatch = INLINE_LINK_PATTERN.exec(source.slice(index))
      if (linkMatch) {
        flush()
        const label = linkMatch[1]
        const url = linkMatch[2].trim().replace(/^<|>$/g, '')
        if (/^https?:\/\//i.test(url)) {
          parent.appendChild(h('a', { class: 'md-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, label))
        } else {
          parent.appendChild(document.createTextNode(label))
          parent.appendChild(h('span', { class: 'md-link-raw' }, ` (${url})`))
        }
        index += linkMatch[0].length
        continue
      }
    }
    if (char === '\\') {
      const math = tryParseInlineMath(source, index)
      if (math) {
        flush()
        appendMath(parent, math.tex, math.displayMode, math.raw)
        index = math.end
        continue
      }
      const next = source[index + 1]
      const runEnd = (() => {
        let cursor = index
        while (source[cursor] === '\\') cursor += 1
        return cursor
      })()
      if (runEnd - index === 1 && next && MARKDOWN_ESCAPABLE.has(next)) {
        buffer += next
        index += 2
        continue
      }
      buffer += source.slice(index, runEnd)
      index = runEnd
      continue
    }
    if (char === '$') {
      if (source[index + 1] === '$') {
        if (source[index + 2] === '$') {
          buffer += '$'
          index += 1
          continue
        }
        const close = findDoubleDollarClose(source, index + 2)
        if (close) {
          const tex = source.slice(index + 2, close.closeStart)
          if (tex.trim()) {
            flush()
            appendMath(parent, tex, true, source.slice(index, close.end))
            index = close.end
            continue
          }
        }
        buffer += '$$'
        index += 2
        continue
      }
      const previous = index > 0 ? source[index - 1] : ''
      const next = source[index + 1] || ''
      if (next && !/\s/.test(next) && !/[A-Za-z0-9\\`]/.test(previous)) {
        const close = findSingleDollarClose(source, index + 1)
        if (close) {
          const tex = source.slice(index + 1, close.closeStart)
          if (tex.trim()) {
            flush()
            appendMath(parent, tex, false, source.slice(index, close.end))
            index = close.end
            continue
          }
        }
      }
      buffer += '$'
      index += 1
      continue
    }
    buffer += char
    index += 1
  }
  flush()
}

function renderMarkdown(text) {
  const fragment = document.createDocumentFragment()
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
  let index = 0
  const isBlockStart = (line) => /^```/.test(line) || /^#{1,6}\s+/.test(line)
    || /^\s*[-*+]\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)
    || /^\s*\|/.test(line) || /^\s*>\s?/.test(line)
  while (index < lines.length) {
    const line = lines[index]
    if (/^\s*$/.test(line)) { index += 1; continue }
    if (/^```/.test(line)) {
      const fenceInfo = /^```(.*)$/.exec(line)
      const fenceLang = fenceInfo ? fenceInfo[1].trim().toLowerCase() : ''
      const codeLines = []
      index += 1
      while (index < lines.length && !/^```/.test(lines[index])) {
        codeLines.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      const code = codeLines.join('\n')
      if (fenceLang === 'math' || fenceLang === 'latex' || fenceLang === 'tex') {
        appendMath(fragment, code, true, code)
      } else {
        const pre = document.createElement('pre')
        pre.className = 'md-code'
        pre.appendChild(document.createElement('code')).textContent = code
        fragment.appendChild(pre)
      }
      continue
    }
    if (looksLikeDisplayMathStart(line)) {
      const displayMath = tryParseDisplayMath(lines, index)
      if (displayMath) {
        appendMath(fragment, displayMath.tex, true, displayMath.raw)
        index = displayMath.endIndex
        continue
      }
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = Math.min(6, heading[1].length)
      const node = document.createElement('div')
      node.className = `md-h md-h${level}`
      appendInlineMarkdown(node, heading[2])
      fragment.appendChild(node)
      index += 1
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const list = document.createElement('ul')
      list.className = 'md-list'
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        const item = document.createElement('li')
        appendInlineMarkdown(item, lines[index].replace(/^\s*[-*+]\s+/, ''))
        list.appendChild(item)
        index += 1
      }
      fragment.appendChild(list)
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const list = document.createElement('ol')
      list.className = 'md-list'
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        const item = document.createElement('li')
        appendInlineMarkdown(item, lines[index].replace(/^\s*\d+[.)]\s+/, ''))
        list.appendChild(item)
        index += 1
      }
      fragment.appendChild(list)
      continue
    }
    if (/^\s*\|/.test(line) && index + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1])) {
      const header = splitTableRow(line)
      index += 2
      const rows = []
      while (index < lines.length && /^\s*\|/.test(lines[index])) {
        rows.push(splitTableRow(lines[index]))
        index += 1
      }
      const wrap = document.createElement('div')
      wrap.className = 'md-table-wrap'
      const table = document.createElement('table')
      table.className = 'md-table'
      const thead = document.createElement('thead')
      const headRow = document.createElement('tr')
      for (const cell of header) {
        const th = document.createElement('th')
        appendInlineMarkdown(th, cell)
        headRow.appendChild(th)
      }
      thead.appendChild(headRow)
      table.appendChild(thead)
      const tbody = document.createElement('tbody')
      for (const row of rows) {
        const tr = document.createElement('tr')
        for (let column = 0; column < header.length; column += 1) {
          const td = document.createElement('td')
          appendInlineMarkdown(td, row[column] || '')
          tr.appendChild(td)
        }
        tbody.appendChild(tr)
      }
      table.appendChild(tbody)
      wrap.appendChild(table)
      fragment.appendChild(wrap)
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quote = document.createElement('blockquote')
      quote.className = 'md-quote'
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        const paragraph = document.createElement('div')
        appendInlineMarkdown(paragraph, lines[index].replace(/^\s*>\s?/, ''))
        quote.appendChild(paragraph)
        index += 1
      }
      fragment.appendChild(quote)
      continue
    }
    const paragraph = document.createElement('div')
    paragraph.className = 'md-p'
    const paragraphLines = []
    while (index < lines.length && !/^\s*$/.test(lines[index])) {
      if (looksLikeDisplayMathStart(lines[index]) && tryParseDisplayMath(lines, index)) break
      if (isBlockStart(lines[index])) break
      paragraphLines.push(lines[index])
      index += 1
    }
    if (paragraphLines.length === 0) {
      // A line that looked like a block opener but was not consumed above
      // (for example a lone '|' line without a table separator) still belongs
      // to a paragraph; consume it so rendering always makes progress.
      paragraphLines.push(lines[index])
      index += 1
    }
    appendInlineMarkdown(paragraph, paragraphLines.join('\n'))
    fragment.appendChild(paragraph)
  }
  return fragment
}

const FAILURE_MESSAGES = {
  AUTH: 'API 密钥无效',
  ACCOUNT_SIGNED_OUT: '任务已因退出 DeepSeek 登录而停止。',
  ACCOUNT_SIGN_IN_REQUIRED: '请先登录 DeepSeek，并确认请求地址支持账号认证。',
  QUOTA: '当前请求的额度已用尽',
  ACCOUNT_QUOTA: '当前请求的额度已用尽',
  INTERRUPTED: 'DSH 进程在本轮完成前退出（例如被强制结束、崩溃或关闭超时），重新启动后本轮已中止。未完成的工具调用结果未知。',
}

function localizedFailure(code, message) {
  if (code && FAILURE_MESSAGES[code]) return FAILURE_MESSAGES[code]
  return message || code || '未知错误'
}

function approvalOutcomeLabel(outcome) {
  if (outcome === 'allowed-once') return '已批准'
  if (outcome === 'rejected') return '已拒绝'
  if (outcome === 'cancelled') return '已取消'
  return '未处理'
}

function renderErrorCard(item) {
  const message = localizedFailure(item.code, item.message)
  const title = item.code === 'ACCOUNT_SIGNED_OUT' || item.code === 'INTERRUPTED' ? '任务已停止' : '本轮运行失败'
  return h('div', { class: 'error-card', role: 'status', key: `e-${item.seq}` },
    h('div', { class: 'e-title' },
      h('span', null, `● ${title}`),
      item.code && item.code !== 'INTERRUPTED' ? h('code', { class: 'e-code' }, item.code) : null,
    ),
    message ? h('div', { class: 'e-message' }, message) : null,
  )
}

function renderRetryCard(item) {
  const failure = item.failure && typeof item.failure === 'object' ? item.failure : null
  const label = item.failed
    ? '模型请求重试失败'
    : item.state === 'scheduled'
      ? '等待重试模型请求'
      : item.state === 'cancelled'
        ? '模型请求重试已取消'
        : '已重试模型请求'
  const max = item.maxRetries === null || item.maxRetries === undefined ? '∞' : item.maxRetries
  const retry = item.retry === undefined ? '?' : item.retry
  const reason = failure ? localizedFailure(failure.code, failure.message) : ''
  return h('div', { class: `retry-card${item.failed ? ' failed' : ''}`, key: `r-${item.id}` },
    h('div', { class: 'r-title' }, `${label}（${retry}/${max}）`),
    reason ? h('div', { class: 'r-detail' }, `失败原因：${reason}`) : null,
  )
}

function renderApprovalRecord(item) {
  const outcome = item.outcome || 'unavailable'
  const className = outcome === 'allowed-once'
    ? 'approval-card approved'
    : outcome === 'rejected'
      ? 'approval-card rejected'
      : 'approval-card cancelled'
  return h('div', { class: className, key: `ap-${item.id || item.seq}` },
    h('div', { class: 'a-title' }, `审批 · ${item.toolName || '工具'} · ${approvalOutcomeLabel(outcome)}`),
    item.reason ? h('div', { class: 'a-reason' }, item.reason) : null,
  )
}

const SUBAGENT_NOTICE_TITLES = {
  completed: '子智能体已完成任务',
  aborted: '子智能体任务已停止',
  error: '子智能体执行失败',
  'max-tokens': '子智能体已达 token 上限',
  refusal: '子智能体拒绝执行',
  unknown: '子智能体异常结束',
}

function subagentNoticeTitle(item) {
  if (item.kind === 'message') return '子智能体消息'
  return SUBAGENT_NOTICE_TITLES[item.stopReason] || '子任务状态更新'
}

function renderSubagentNotice(item) {
  const open = state.expanded.has(item.id)
  const sender = item.senderSessionId ? findSessionMeta(item.senderSessionId) : null
  const senderLabel = sender?.origin === 'subagent'
    ? subagentDisplayName(sender)
    : (item.senderSessionId ? subagentShortId(item.senderSessionId) : '')
  const children = []
  if (item.summary) children.push(h('div', { class: 'subagent-notice-summary' }, item.summary))
  if (open) {
    const body = []
    if (item.text) {
      const markdown = h('div', { class: 'msg-body' })
      markdown.appendChild(renderMarkdown(item.text))
      body.push(markdown)
    }
    if (sender?.origin === 'subagent' && sender.openable) {
      body.push(h('div', { class: 'subagent-notice-actions' },
        h('button', {
          type: 'button', class: 'chip-btn',
          onClick: () => openSession(sender.id),
        }, '打开子会话'),
      ))
    }
    if (body.length > 0) children.push(h('div', { class: 'subagent-notice-body' }, ...body))
  }
  return h('div', { class: `subagent-notice${open ? ' open' : ''}`, key: item.id },
    h('button', {
      type: 'button', class: 'subagent-notice-head', 'aria-expanded': open ? 'true' : 'false',
      onClick: () => toggleProcess(item.id),
    },
      h('span', { class: 'caret' }, '▶'),
      h('span', { class: 'subagent-notice-title' }, subagentNoticeTitle(item)),
      senderLabel ? h('span', { class: 'subagent-notice-sender' }, `来自 ${senderLabel}`) : null,
      h('span', { class: 'small subagent-notice-time' }, fmtTime(item.time)),
    ),
    ...children,
  )
}

function renderTimelineItem(item) {
  if (item.type === 'error') return renderErrorCard(item)
  if (item.type === 'retry') return renderRetryCard(item)
  if (item.type === 'approval') return renderApprovalRecord(item)
  if (item.type === 'process') return renderProcessCard(item)
  if (item.type === 'subagent') return renderSubagentNotice(item)
  if (item.type === 'user') {
    const files = Array.isArray(item.files) ? item.files : []
    const copyPayload = item.text || files.map(file => file.name || '未命名').join('\n')
    return h('div', { class: 'msg user', key: `u-${item.seq}` },
      h('div', { class: 'msg-head' },
        h('div', { class: 'msg-label' }, `你 · ${fmtTime(item.time)}`),
        copyPayload
          ? h('button', {
              type: 'button', class: 'msg-copy', 'aria-label': '复制消息内容', title: '复制消息内容',
              onClick: () => { void copyMessageText(copyPayload) },
            }, '复制')
          : null,
      ),
      item.text ? h('div', null, item.text) : null,
      files.length > 0 ? h('div', { class: 'files' }, files.map((file, index) => h('span', { class: 'file-chip', key: index }, `${file.type === 'image' ? '图片' : '文件'}：${file.name || '未命名'}${file.bytes !== undefined ? ` · ${fmtBytes(file.bytes)}` : ''}`))) : null,
    )
  }
  if (item.type === 'assistant') {
    const body = h('div', { class: 'msg-body' })
    body.appendChild(renderMarkdown(item.text || ''))
    const copyPayload = item.text || ''
    return h('div', { class: 'msg assistant', key: `a-${item.seq}` },
      h('div', { class: 'msg-head' },
        h('div', { class: 'msg-label' }, `Assistant · ${fmtTime(item.time)}${item.interrupted ? ' · 已中断' : ''}`),
        copyPayload
          ? h('button', {
              type: 'button', class: 'msg-copy', 'aria-label': '复制消息内容', title: '复制消息内容',
              onClick: () => { void copyMessageText(copyPayload) },
            }, '复制')
          : null,
      ),
      body,
    )
  }
  return null
}

function renderArtifacts(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) return null
  const seen = new Set()
  const unique = artifacts.filter(artifact => {
    if (!artifact || !artifact.id || seen.has(artifact.id)) return false
    seen.add(artifact.id)
    return true
  })
  if (unique.length === 0) return null
  const ordered = unique
    .map((artifact, index) => ({ artifact, index }))
    .sort((left, right) => {
      const leftTime = Number.isFinite(left.artifact.updatedAt) ? left.artifact.updatedAt : 0
      const rightTime = Number.isFinite(right.artifact.updatedAt) ? right.artifact.updatedAt : 0
      if (leftTime !== rightTime) return rightTime - leftTime
      return left.index - right.index
    })
    .map(item => item.artifact)
  const latestLimit = 3
  const visible = state.artifactsExpanded ? ordered : ordered.slice(0, latestLimit)
  return h('div', { class: 'artifacts', id: 'artifacts-section' },
    h('div', { class: 'artifacts-head' },
      h('div', { class: 'small', style: { fontWeight: 600 } }, `产物 · ${ordered.length}`),
      ordered.length > latestLimit
        ? h('button', {
            type: 'button', id: 'artifacts-toggle', class: 'artifacts-toggle',
            'aria-expanded': state.artifactsExpanded ? 'true' : 'false',
            onClick: () => { state.artifactsExpanded = !state.artifactsExpanded; render() },
          }, state.artifactsExpanded ? '收起' : `展开全部（${ordered.length}）`)
        : null,
    ),
    ...visible.map(artifact => {
      const kind = artifactKind(artifact)
      const label = artifact.name || artifact.id
      const updated = Number.isFinite(artifact.updatedAt) ? artifact.updatedAt : 0
      const updatedText = updated ? fmtArtifactTime(updated) : ''
      const metaText = [fmtBytes(artifact.size), updatedText ? `更新 ${updatedText}` : ''].filter(Boolean).join(' · ')
      const nameNode = kind
        ? h('button', {
            type: 'button', class: 'a-name a-name-button',
            onClick: () => { void openArtifactPreview(artifact) },
          }, label)
        : h('div', { class: 'a-name' }, label)
      return h('div', { class: 'artifact-row', key: artifact.id },
        nameNode,
        h('div', {
          class: 'a-size',
          ...(updated ? { title: `更新时间：${fmtTime(updated)}` } : {}),
        }, metaText),
        kind ? h('button', { type: 'button', class: 'chip-btn', onClick: () => { void openArtifactPreview(artifact) } }, '预览') : null,
        h('button', { type: 'button', class: 'chip-btn', onClick: () => { void downloadArtifact(artifact) } }, '下载'),
      )
    }),
  )
}

function composerMeta() {
  if (!state.activeSessionId || !state.index) return null
  return findSessionMeta(state.activeSessionId)
}

function openComposerPicker(kind) {
  if (!state.activeSessionId) return
  state.composerPicker = kind
  render()
}

function closeComposerPicker() {
  if (state.composerPicker === null) return
  state.composerPicker = null
  render()
}

function renderComposerPicker() {
  const kind = state.composerPicker
  if (!kind) return null
  const isNewWorkspace = kind === 'new-workspace'
  const isNewModel = kind === 'new-model'
  const meta = isNewWorkspace || isNewModel ? null : composerMeta()
  if (!isNewWorkspace && !isNewModel && !meta) return null
  const index = state.index
  let title = ''
  const body = []
  if (isNewWorkspace) {
    title = '选择工作区'
    const workspaces = index?.workspaces || []
    const currentId = state.newSessionWorkspaceId ? String(state.newSessionWorkspaceId) : ''
    body.push(h('div', { class: 'picker-current' }, `当前：${newSessionWorkspaceLabel(index)}`))
    const list = h('div', { class: 'picker-list' })
    const defaultSelected = currentId === ''
    list.appendChild(h('button', {
      type: 'button', class: `picker-option${defaultSelected ? ' selected' : ''}`,
      'aria-pressed': defaultSelected ? 'true' : 'false',
      onClick: () => {
        state.newSessionWorkspaceId = null
        state.composerPicker = null
        render()
      },
    },
      h('span', { class: 'picker-check', 'aria-hidden': 'true' }, defaultSelected ? '✓' : ''),
      h('span', { class: 'picker-text' },
        h('span', { class: 'picker-name' }, '默认工作区'),
        h('span', { class: 'picker-desc' }, '使用电脑默认工作目录'),
      ),
    ))
    for (const workspace of workspaces) {
      const id = String(workspace.id)
      const selected = currentId === id
      const titleText = workspace.title || workspace.path || '工作区'
      const description = workspace.title && workspace.path && workspace.path !== workspace.title
        ? workspace.path
        : ''
      list.appendChild(h('button', {
        type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
        'aria-pressed': selected ? 'true' : 'false',
        onClick: () => {
          state.newSessionWorkspaceId = id
          state.composerPicker = null
          render()
        },
      },
        h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
        h('span', { class: 'picker-text' },
          h('span', { class: 'picker-name' }, titleText),
          description ? h('span', { class: 'picker-desc' }, description) : null,
        ),
      ))
    }
    body.push(list)
    if (workspaces.length === 0) {
      body.push(h('div', { class: 'picker-empty' }, '电脑端没有提供已有工作区列表。'))
    }
  } else if (isNewModel) {
    title = '模型与思考强度'
    const groups = index?.catalogs?.models?.groups || []
    const defaultModel = index?.catalogs?.models?.default || null
    const explicit = state.newSessionModel
    const current = explicit || defaultModel || {}
    const currentKey = current.provider && current.model ? `${current.provider}::${current.model}` : ''
    const currentInfo = current.provider && current.model ? findModel(index, current.provider, current.model) : null
    const currentName = currentInfo?.name || current.model || '电脑默认模型'
    const currentEffortName = current.reasoningEffort
      ? ((currentInfo?.reasoning?.efforts || []).find(effort => effort.id === current.reasoningEffort)?.name || current.reasoningEffort)
      : ''
    const defaultSelected = explicit === null || explicit === undefined
    body.push(h('div', { class: 'picker-current' },
      `当前：${defaultSelected ? `电脑默认${defaultModel ? ` · ${currentName}` : ''}` : currentName}${currentEffortName ? ` · ${currentEffortName}` : ''}`))
    const defaultList = h('div', { class: 'picker-list' })
    defaultList.appendChild(h('button', {
      type: 'button', class: `picker-option${defaultSelected ? ' selected' : ''}`,
      'aria-pressed': defaultSelected ? 'true' : 'false',
      onClick: () => {
        state.newSessionModel = null
        state.composerPicker = null
        render()
      },
    },
      h('span', { class: 'picker-check', 'aria-hidden': 'true' }, defaultSelected ? '✓' : ''),
      h('span', { class: 'picker-text' },
        h('span', { class: 'picker-name' }, '使用电脑默认模型'),
        defaultModel?.provider && defaultModel?.model
          ? h('span', { class: 'picker-desc' }, formatModelChoice(index, defaultModel))
          : null,
      ),
    ))
    body.push(defaultList)
    if (groups.length === 0) {
      body.push(h('div', { class: 'picker-empty' }, '电脑端没有提供模型列表。'))
    } else {
      for (const group of groups) {
        body.push(h('div', { class: 'picker-group-title', key: `g-${group.id}` }, group.name || group.id))
        const list = h('div', { class: 'picker-list' })
        for (const model of group.models || []) {
          const key = `${group.id}::${model.id}`
          const selected = key === currentKey && !defaultSelected
          list.appendChild(h('button', {
            type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
            'aria-pressed': selected ? 'true' : 'false',
            onClick: () => {
              state.newSessionModel = {
                provider: group.id,
                model: model.id,
                ...(model.reasoning?.defaultEffort
                  ? { reasoningEffort: model.reasoning.defaultEffort }
                  : {}),
              }
              state.composerPicker = null
              render()
            },
          },
            h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
            h('span', { class: 'picker-text' },
              h('span', { class: 'picker-name' }, model.name || model.id),
              model.id !== (model.name || model.id)
                ? h('span', { class: 'picker-desc' }, model.id)
                : null,
            ),
          ))
        }
        body.push(list)
      }
      const efforts = currentInfo?.reasoning?.efforts || []
      if (efforts.length > 0 && current.provider && current.model) {
        body.push(h('div', { class: 'picker-section-title' }, '思考强度'))
        const list = h('div', { class: 'picker-list' })
        const currentEffort = current.reasoningEffort || ''
        const choices = [{ id: '', name: '默认思考强度' }, ...efforts.map(effort => ({ id: effort.id, name: effort.name || effort.id }))]
        if (currentEffort && !efforts.some(effort => effort.id === currentEffort)) {
          choices.push({ id: currentEffort, name: currentEffort })
        }
        for (const effort of choices) {
          const selected = effort.id === currentEffort
          list.appendChild(h('button', {
            type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
            'aria-pressed': selected ? 'true' : 'false',
            onClick: () => {
              state.newSessionModel = {
                provider: current.provider,
                model: current.model,
                ...(effort.id ? { reasoningEffort: effort.id } : {}),
              }
              state.composerPicker = null
              render()
            },
          },
            h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
            h('span', { class: 'picker-text' }, h('span', { class: 'picker-name' }, effort.name)),
          ))
        }
        body.push(list)
      }
    }
  } else if (kind === 'model') {
    title = '模型与思考强度'
    const groups = index?.catalogs?.models?.groups || []
    const current = meta.model || {}
    const currentKey = current.provider && current.model ? `${current.provider}::${current.model}` : ''
    const currentInfo = current.provider && current.model ? findModel(index, current.provider, current.model) : null
    const currentName = currentInfo?.name || current.model || '未选择'
    const currentEffortName = current.reasoningEffort
      ? ((currentInfo?.reasoning?.efforts || []).find(effort => effort.id === current.reasoningEffort)?.name || current.reasoningEffort)
      : ''
    body.push(h('div', { class: 'picker-current' }, `当前：${currentName}${currentEffortName ? ` · ${currentEffortName}` : ''}`))
    if (groups.length === 0) {
      body.push(h('div', { class: 'picker-empty' }, '电脑端没有提供模型列表。'))
    } else {
      for (const group of groups) {
        body.push(h('div', { class: 'picker-group-title', key: `g-${group.id}` }, group.name || group.id))
        const list = h('div', { class: 'picker-list' })
        for (const model of group.models || []) {
          const key = `${group.id}::${model.id}`
          const selected = key === currentKey
          list.appendChild(h('button', {
            type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
            'aria-pressed': selected ? 'true' : 'false',
            onClick: () => {
              state.composerPicker = null
              render()
              void chooseModel(group.id, model.id, model.reasoning?.defaultEffort || undefined)
            },
          },
            h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
            h('span', { class: 'picker-text' },
              h('span', { class: 'picker-name' }, model.name || model.id),
              model.id !== (model.name || model.id)
                ? h('span', { class: 'picker-desc' }, model.id)
                : null,
            ),
          ))
        }
        body.push(list)
      }
      const info = currentInfo
      const efforts = info?.reasoning?.efforts || []
      if (efforts.length > 0) {
        body.push(h('div', { class: 'picker-section-title' }, '思考强度'))
        const list = h('div', { class: 'picker-list' })
        const currentEffort = current.reasoningEffort || ''
        const choices = [{ id: '', name: '默认思考强度' }, ...efforts.map(effort => ({ id: effort.id, name: effort.name || effort.id }))]
        if (currentEffort && !efforts.some(effort => effort.id === currentEffort)) {
          choices.push({ id: currentEffort, name: currentEffort })
        }
        for (const effort of choices) {
          const selected = effort.id === currentEffort
          list.appendChild(h('button', {
            type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
            'aria-pressed': selected ? 'true' : 'false',
            onClick: () => {
              state.composerPicker = null
              render()
              void chooseModel(current.provider, current.model, effort.id || undefined)
            },
          },
            h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
            h('span', { class: 'picker-text' }, h('span', { class: 'picker-name' }, effort.name)),
          ))
        }
        body.push(list)
      }
    }
  } else {
    title = '权限模式'
    const options = index?.catalogs?.permissions?.options || []
    const currentValue = meta.permission?.currentValue || ''
    body.push(h('div', { class: 'picker-current' }, `当前：${permissionLabel(index, currentValue)}`))
    if (options.length === 0) {
      body.push(h('div', { class: 'picker-empty' }, '电脑端没有提供权限模式列表。'))
    } else {
      const list = h('div', { class: 'picker-list' })
      for (const option of options) {
        const selected = option.value === currentValue
        list.appendChild(h('button', {
          type: 'button', class: `picker-option${selected ? ' selected' : ''}`,
          'aria-pressed': selected ? 'true' : 'false',
          onClick: () => {
            state.composerPicker = null
            render()
            void choosePermission(option.value)
          },
        },
          h('span', { class: 'picker-check', 'aria-hidden': 'true' }, selected ? '✓' : ''),
          h('span', { class: 'picker-text' },
            h('span', { class: 'picker-name' }, option.name || option.value),
            option.description ? h('span', { class: 'picker-desc' }, option.description) : null,
          ),
        ))
      }
      body.push(list)
    }
  }
  return h('div', {
    class: 'sheet-backdrop picker-backdrop',
    onClick: (event) => { if (event.target === event.currentTarget) closeComposerPicker() },
  },
    h('div', { class: 'sheet picker-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'composer-picker-title' },
      h('div', { class: 'sheet-head' },
        h('h2', { id: 'composer-picker-title' }, title),
        h('button', { type: 'button', class: 'chip-btn', onClick: closeComposerPicker }, '关闭'),
      ),
      h('div', { class: 'picker-body' }, body),
    ),
  )
}

const composer = {
  rootEl: null,
  slashMenu: null,
  pendingJump: null,
  attach: null,
  textarea: null,
  fileInput: null,
  fileLabel: null,
  modelButton: null,
  permissionButton: null,
  stopButton: null,
  sendButton: null,
  hint: null,
  meta: null,
  attachSignature: null,
}

function resizeComposerTextarea(textarea) {
  if (!textarea) return
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(160, Math.max(44, textarea.scrollHeight))}px`
}

function updateComposerAttachments() {
  if (!composer.attach) return
  const files = state.composerFiles
  const signature = files.map((file, index) => `${index}:${file.name || ''}:${file.size || 0}:${file.type || ''}`).join('|')
  if (signature === composer.attachSignature) return
  composer.attachSignature = signature
  composer.attach.replaceChildren()
  if (files.length === 0) {
    composer.attach.hidden = true
    return
  }
  composer.attach.hidden = false
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    const chip = document.createElement('span')
    chip.className = 'file-chip'
    chip.textContent = `${file.name || '文件'} · ${fmtBytes(file.size)}`
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.setAttribute('aria-label', '移除附件')
    remove.textContent = '×'
    remove.addEventListener('click', () => {
      state.composerFiles.splice(index, 1)
      updateComposerAttachments()
      updateSendButton()
      syncBottomLayout()
    })
    chip.appendChild(remove)
    composer.attach.appendChild(chip)
  }
}

function ensureComposer() {
  if (composer.rootEl) return composer
  const root = document.getElementById('composer-root')
  if (!root) return null
  const slashMenu = h('div', { class: 'slash-menu', id: 'slash-menu', hidden: true })
  const pendingJump = h('button', {
    id: 'pending-jump', type: 'button', class: 'pending-jump', hidden: true,
    onClick: () => { document.getElementById('pending-list')?.scrollIntoView({ block: 'center' }) },
  }, '')
  const attach = h('div', { class: 'composer-attach', hidden: true })
  const textarea = h('textarea', {
    id: 'composer-text', rows: 1, placeholder: '输入消息，/ 调用命令', 'aria-label': '消息内容',
  })
  textarea.addEventListener('input', (event) => {
    state.composerText = event.target.value
    resizeComposerTextarea(event.target)
    updateSlashMenu()
    updateSendButton()
    syncBottomLayout()
  })
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && window.matchMedia?.('(min-width: 700px)').matches) {
      event.preventDefault()
      void sendMessage()
    }
  })
  const fileInput = h('input', {
    type: 'file', multiple: true, 'aria-label': '添加文件',
    onChange: (event) => {
      const picked = Array.from(event.target.files || [])
      event.target.value = ''
      if (picked.length > 0) {
        state.composerFiles = [...state.composerFiles, ...picked]
        updateComposerAttachments()
        updateSendButton()
        syncBottomLayout()
      }
    },
  })
  const fileLabel = h('label', {
    class: 'chip-btn file-label composer-icon',
    title: '添加文件', 'aria-label': '添加文件',
  }, composerIcon('attach'), fileInput)
  const modelButton = h('button', {
    type: 'button', id: 'composer-model-btn', class: 'composer-icon', hidden: true,
    onClick: () => { openComposerPicker('model') },
  }, composerIcon('model'))
  const permissionButton = h('button', {
    type: 'button', id: 'composer-permission-btn', class: 'composer-icon', hidden: true,
    onClick: () => { openComposerPicker('permission') },
  }, composerIcon('permission'))
  const stopButton = h('button', {
    type: 'button', class: 'danger-btn',
    onClick: () => { if (composer.meta && composer.meta.id) void stopSession(composer.meta.id) },
  }, '停止')
  stopButton.hidden = true
  const sendButton = h('button', {
    id: 'send-btn', type: 'button', class: 'send-btn', disabled: true,
    onClick: () => { void sendMessage() },
  }, '发送')
  const hint = h('div', { class: 'hint-line' }, '内容端到端加密，仅经 OSS 传输')
  const box = h('div', { class: 'composer-box' },
    attach,
    textarea,
    h('div', { class: 'composer-row' },
      modelButton,
      permissionButton,
      fileLabel,
      h('div', { class: 'spacer' }),
      stopButton,
      sendButton,
    ),
  )
  const inner = h('div', { class: 'composer-inner' }, slashMenu, pendingJump, box, hint)
  const rootEl = h('div', { class: 'composer', id: 'composer-el' }, inner)
  root.replaceChildren(rootEl)
  Object.assign(composer, {
    rootEl, slashMenu, pendingJump, attach, textarea, fileInput, fileLabel, modelButton, permissionButton,
    stopButton, sendButton, hint, meta: null, attachSignature: null,
  })
  return composer
}

function updateComposer(meta) {
  const current = ensureComposer()
  if (!current) return
  current.meta = meta || null
  if (!meta) {
    current.rootEl.style.display = 'none'
    current.slashMenu.hidden = true
    syncBottomLayout()
    return
  }
  current.rootEl.style.display = ''
  if (current.textarea.value !== state.composerText) {
    current.textarea.value = state.composerText
    resizeComposerTextarea(current.textarea)
  }
  const pendingCount = Array.isArray(meta.pending) ? meta.pending.length : 0
  if (pendingCount > 0) {
    current.pendingJump.hidden = false
    current.pendingJump.textContent = `待处理 ${pendingCount} 项 · 点击查看`
  } else {
    current.pendingJump.hidden = true
  }
  current.stopButton.hidden = meta.running !== true
  const isSession = Boolean(meta.id)
  const isSubagent = meta.origin === 'subagent'
  const permissionOptions = state.index?.catalogs?.permissions?.options || []
  current.modelButton.hidden = !isSession || isSubagent
  current.permissionButton.hidden = !isSession || isSubagent || permissionOptions.length === 0
  current.fileLabel.hidden = isSubagent
  current.textarea.placeholder = isSubagent ? '给子智能体发送后续消息' : '输入消息，/ 调用命令'
  if (isSession) {
    const model = meta.model || {}
    const modelInfo = model.provider && model.model ? findModel(state.index, model.provider, model.model) : null
    const modelName = modelInfo?.name || model.model || '未选择'
    const effortName = (modelInfo?.reasoning?.efforts || []).find(effort => effort.id === model.reasoningEffort)?.name || model.reasoningEffort || ''
    const modelLabel = `模型：${modelName}${effortName ? ` · ${effortName}` : ''}（点击切换）`
    if (current.modelButton.getAttribute('aria-label') !== modelLabel) {
      current.modelButton.setAttribute('aria-label', modelLabel)
      current.modelButton.title = modelLabel
    }
    const permissionText = `权限模式：${permissionLabel(state.index, meta.permission?.currentValue)}（点击切换）`
    if (current.permissionButton.getAttribute('aria-label') !== permissionText) {
      current.permissionButton.setAttribute('aria-label', permissionText)
      current.permissionButton.title = permissionText
    }
  }
  const slashCount = (state.index?.catalogs?.commands || []).length
  current.hint.textContent = isSubagent
    ? '子智能体续接消息 · 端到端加密 · 仅支持文本'
    : (slashCount > 0 ? '输入 / 查看 Slash 命令 · 内容端到端加密' : '内容端到端加密，仅经 OSS 传输')
  updateComposerAttachments()
  updateSendButton()
  updateSlashMenu()
  syncBottomLayout()
}


function updateSendButton() {
  const button = document.querySelector('.send-btn')
  if (!button) return
  button.disabled = state.sending || (!state.composerText.trim() && state.composerFiles.length === 0)
  button.textContent = state.sending ? '发送中…' : '发送'
}

function updateSlashMenu() {
  const menu = document.getElementById('slash-menu')
  if (!menu) return
  const activeMeta = findSessionMeta(state.activeSessionId)
  if (activeMeta?.origin === 'subagent') {
    menu.hidden = true
    menu.replaceChildren()
    return
  }
  const raw = state.composerText
  const value = raw.trimStart()
  if (!value.startsWith('/') || /\s/.test(value.slice(1))) {
    menu.hidden = true
    menu.replaceChildren()
    return
  }
  const prefix = value.slice(1).toLowerCase()
  const commands = (state.index?.catalogs?.commands || [])
    .filter(command => command.name.toLowerCase().startsWith(prefix))
    .slice(0, 8)
  if (commands.length === 0) {
    menu.hidden = true
    menu.replaceChildren()
    return
  }
  menu.hidden = false
  menu.replaceChildren(...commands.map(command => h('button', {
    type: 'button', class: 'slash-item',
    onClick: () => {
      state.composerText = `/${command.name}${command.hint ? ' ' : ''}`
      const textarea = document.getElementById('composer-text')
      if (textarea) {
        textarea.value = state.composerText
        textarea.focus()
        const length = state.composerText.length
        try { textarea.setSelectionRange(length, length) } catch { /* ignore */ }
      }
      updateSlashMenu()
      updateSendButton()
    },
  },
    h('span', { class: 'cmd' }, `/${command.name}`),
    h('span', { class: 'desc' }, `${command.description || ''}${command.hint ? ` · ${command.hint}` : ''}`),
  )))
}

function splitQueue(meta) {
  const queued = []
  const pendingSteer = []
  const queue = Array.isArray(meta?.queue) ? meta.queue : []
  for (const item of queue) {
    if (!item) continue
    if (item.placement === 'steer' || item.steerable === false) pendingSteer.push(item)
    else queued.push(item)
  }
  return { queued, pendingSteer }
}

function renderQueueRow(meta, item, canSteer) {
  const busy = state.queueBusy.has(item.id)
  const files = Array.isArray(item.files) ? item.files : []
  return h('div', { class: 'queue-row', key: item.id },
    h('div', { class: 'grow' },
      h('div', { class: 'queue-text' }, item.text || '（附件）'),
      files.length > 0
        ? h('div', { class: 'files', style: { marginTop: '4px', display: 'flex', flexWrap: 'wrap', gap: '5px' } },
            files.map((file, index) => h('span', { class: 'file-chip', key: index }, `${file.type === 'image' ? '图片' : '文件'}：${file.name || '未命名'}`)))
        : null,
      h('div', { class: 'small' }, item.placement === 'steer' ? '下一步将插入当前轮，无需再次操作' : '等待当前回合结束'),
    ),
    canSteer
      ? h('button', {
          type: 'button', class: 'chip-btn primary', disabled: busy,
          onClick: () => { void steerQueued(meta.id, item.id) },
        }, busy ? '发送中…' : '立即发送')
      : h('span', { class: 'badge brand' }, meta.origin === 'subagent' ? '等待执行' : '待下一步'),
  )
}

function renderQueue(meta) {
  const { queued, pendingSteer } = splitQueue(meta)
  if (queued.length === 0 && pendingSteer.length === 0) return null
  const children = []
  if (queued.length > 0) {
    children.push(h('div', { class: 'queue-title' }, `排队中 · ${queued.length}`))
    for (const item of queued) {
      children.push(renderQueueRow(meta, item, meta.origin !== 'subagent' && item.steerable !== false))
    }
  }
  if (pendingSteer.length > 0) {
    children.push(h('div', { class: 'queue-title' }, `已加入当前轮 · ${pendingSteer.length}`))
    for (const item of pendingSteer) children.push(renderQueueRow(meta, item, false))
  }
  return h('div', { class: 'queue-box', id: 'queue-list' }, ...children)
}

function toggleSubagents(parentId) {
  if (state.collapsedSubagents.has(parentId)) state.collapsedSubagents.delete(parentId)
  else state.collapsedSubagents.add(parentId)
  render()
}

function renderSubagentRow(index, subagent) {
  const primary = subagentDisplayName(subagent)
  const secondary = subagent.label && subagent.name && subagent.label !== subagent.name
    ? subagent.name
    : ''
  const meta = []
  if (subagent.external) {
    meta.push(h('span', { class: 'badge' }, '外部任务'))
  } else if (subagent.running) {
    meta.push(h('span', { class: 'badge running' }, '● ' + subagentStatusLabel(subagent)))
  } else if (subagentStatusLabel(subagent)) {
    meta.push(h('span', { class: 'badge' }, subagentStatusLabel(subagent)))
  }
  if (!subagent.external) {
    meta.push(h('span', { class: 'badge brand' }, subagentModeLabel(subagent.mode)))
  }
  const duration = subagentDurationMs(subagent)
  if (duration > 0) meta.push(h('span', { class: 'badge' }, `耗时 ${fmtDuration(duration)}`))
  const usage = tokenUsageShortText(subagent.tokenUsage)
  if (usage) meta.push(h('span', { class: 'badge' }, usage))
  const children = directSubagents(index, subagent.id)
  if (children.length > 0) meta.push(h('span', { class: 'badge' }, `下级 ${children.length}`))
  const content = [
    h('span', { class: 'subagent-row-dot', 'aria-hidden': 'true' }, subagent.running ? '●' : '○'),
    h('span', { class: 'subagent-row-main' },
      h('span', { class: 'subagent-row-name' }, primary),
      secondary ? h('span', { class: 'subagent-row-sub' }, secondary) : null,
      meta.length > 0 ? h('span', { class: 'subagent-row-meta' }, meta) : null,
    ),
  ]
  if (subagent.openable) {
    content.push(h('span', { class: 'subagent-row-arrow', 'aria-hidden': 'true' }, '›'))
    return h('button', {
      type: 'button', class: 'subagent-row openable', key: subagent.id,
      title: primary, onClick: () => openSession(subagent.id),
    }, ...content)
  }
  content.push(h('span', { class: 'subagent-row-unavailable small' }, subagent.external ? '仅记录' : '不可打开'))
  return h('div', { class: 'subagent-row', key: subagent.id, title: primary }, ...content)
}

function renderSubagentsSection(index, parentId, children) {
  if (!children || children.length === 0) return null
  const collapsed = state.collapsedSubagents.has(parentId)
  const running = children.filter(child => child.running).length
  return h('section', { class: 'subagents-section', id: 'subagents-section' },
    h('button', {
      type: 'button', class: 'subagents-head', 'aria-expanded': collapsed ? 'false' : 'true',
      onClick: () => toggleSubagents(parentId),
    },
      h('span', { class: 'group-chevron', 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
      h('span', { class: 'subagents-title' }, '子智能体'),
      h('span', { class: 'group-count' }, `${children.length}${running > 0 ? ` · 运行 ${running}` : ''}`),
      h('span', { class: 'small subagents-toggle' }, collapsed ? '展开' : '收起'),
    ),
    collapsed
      ? null
      : h('div', { class: 'subagents-list' },
          ...children.map(child => renderSubagentRow(index, child)),
        ),
  )
}

function timelineAnchorSeq(item) {
  if (Number.isFinite(item?.seq)) return item.seq
  if (Number.isFinite(item?.startSeq)) return item.startSeq
  if (Number.isFinite(item?.endSeq)) return item.endSeq
  return null
}

function buildTimelineRounds(items) {
  const rounds = []
  let current = null
  let roundNumber = 0
  for (const item of items || []) {
    if (!item) continue
    const anchorSeq = timelineAnchorSeq(item)
    if (item.type === 'user') {
      roundNumber += 1
      current = {
        id: `round-${item.seq ?? rounds.length}`,
        anchorSeq,
        number: roundNumber,
        leading: false,
        time: item.time,
        text: typeof item.text === 'string' ? item.text : '',
        files: Array.isArray(item.files) ? item.files : [],
        assistantCount: 0,
        processCount: 0,
        itemCount: 1,
      }
      rounds.push(current)
      continue
    }
    if (!current) {
      current = {
        id: `round-start-${anchorSeq ?? rounds.length}`,
        anchorSeq,
        number: null,
        leading: true,
        time: item.time,
        text: '',
        files: [],
        assistantCount: 0,
        processCount: 0,
        itemCount: 0,
      }
      rounds.push(current)
    } else if (current.anchorSeq === null && anchorSeq !== null) {
      current.anchorSeq = anchorSeq
    }
    current.itemCount += 1
    if (item.type === 'assistant') current.assistantCount += 1
    if (item.type === 'process') current.processCount += 1
  }
  return rounds
}

function compactLine(text, max = 100) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim()
  if (!compact) return ''
  const chars = [...compact]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : compact
}

function roundSnippet(round) {
  if (round.text) return compactLine(round.text, 100)
  if (round.files.length > 0) {
    const names = round.files
      .map(file => file?.name || (file?.type === 'image' ? '图片' : '文件'))
      .join('、')
    return compactLine(`附件：${names}`, 100)
  }
  return round.leading ? '会话开始' : '（无文本消息）'
}

function fmtArtifactTime(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return ''
  const date = new Date(number)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part) => String(part).padStart(2, '0')
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const now = new Date()
  if (date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()) return hm
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function stickyHeaderOffset() {
  const sticky = document.querySelector('.session-head-sticky')
  return sticky ? sticky.getBoundingClientRect().height : 0
}

function scrollToSessionNode(node) {
  if (!node) return
  const top = node.getBoundingClientRect().top + window.scrollY - stickyHeaderOffset() - 10
  window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  node.classList.add('jump-highlight')
  setTimeout(() => node.classList.remove('jump-highlight'), 1800)
}

function jumpToTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function jumpToArtifacts() {
  const target = document.getElementById('artifacts-section')
  if (target) scrollToSessionNode(target)
  else window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })
}

function openRoundsSheet() {
  state.showRoundsSheet = true
  render()
}

function closeRoundsSheet() {
  if (!state.showRoundsSheet) return
  state.showRoundsSheet = false
  render()
}

function closeRoundsSheetWith(action) {
  state.showRoundsSheet = false
  render()
  if (action) requestAnimationFrame(action)
}

function jumpToRound(round) {
  closeRoundsSheetWith(() => {
    const target = Number.isFinite(round?.anchorSeq)
      ? document.getElementById(`timeline-seq-${round.anchorSeq}`)
      : null
    if (target) scrollToSessionNode(target)
    else jumpToTop()
  })
}

function renderRoundsSheet() {
  const meta = state.activeSessionId ? findSessionMeta(state.activeSessionId) : null
  const data = meta ? state.sessions.get(meta.id)?.data : null
  const rounds = buildTimelineRounds(Array.isArray(data?.items) ? data.items : [])
  const artifactList = meta?.artifacts || data?.artifacts || []
  const hasArtifacts = Array.isArray(artifactList) && artifactList.length > 0
  const body = []
  body.push(h('div', { class: 'nav-actions' },
    h('button', {
      type: 'button', class: 'nav-action-btn',
      onClick: () => closeRoundsSheetWith(jumpToTop),
    }, '↑ 顶部'),
    h('button', {
      type: 'button', class: 'nav-action-btn',
      onClick: () => closeRoundsSheetWith(jumpToArtifacts),
    }, hasArtifacts ? '↓ 产物' : '↓ 底部'),
  ))
  body.push(h('div', { class: 'nav-section-title' }, `轮次 / 用户消息${rounds.length > 0 ? ` · ${rounds.length}` : ''}`))
  if (rounds.length === 0) {
    body.push(h('div', { class: 'picker-empty' }, '当前会话还没有可跳转的用户消息。'))
  } else {
    body.push(h('div', { class: 'rounds-hint small' }, '点击任意一轮跳转到该用户消息，查看后面的 Agent 回复。'))
    body.push(h('div', { class: 'rounds-list' }, ...rounds.map(round => {
      const metaParts = [fmtTime(round.time)]
      if (round.assistantCount > 0) metaParts.push(`助手 ${round.assistantCount} 条`)
      if (round.processCount > 0) metaParts.push(`过程 ${round.processCount}`)
      return h('button', {
        type: 'button', class: `round-row${round.leading ? ' leading' : ''}`, key: round.id,
        title: roundSnippet(round), onClick: () => jumpToRound(round),
      },
        h('span', { class: 'round-index' }, round.leading ? '开始' : `第 ${round.number} 轮`),
        h('span', { class: 'round-main' },
          h('span', { class: 'round-text' }, roundSnippet(round)),
          h('span', { class: 'round-meta small' }, metaParts.join(' · ')),
        ),
      )
    })))
  }
  return h('div', {
    class: 'sheet-backdrop rounds-backdrop',
    onClick: (event) => { if (event.target === event.currentTarget) closeRoundsSheet() },
  },
    h('div', { class: 'sheet rounds-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rounds-sheet-title' },
      h('div', { class: 'sheet-head' },
        h('h2', { id: 'rounds-sheet-title' }, '会话导航'),
        h('button', { type: 'button', class: 'chip-btn', onClick: closeRoundsSheet }, '关闭'),
      ),
      h('div', { class: 'picker-body rounds-body' }, ...body),
    ),
  )
}

function renderSessionNav(meta, data, hasArtifacts) {
  if (!data) return null
  const rounds = buildTimelineRounds(Array.isArray(data.items) ? data.items : [])
  if (rounds.length === 0 && !hasArtifacts) return null
  return h('button', {
    type: 'button', id: 'session-nav-btn', class: 'session-nav',
    'aria-label': '会话导航：顶部、轮次、产物',
    title: '会话导航：顶部 / 轮次 / 产物',
    onClick: openRoundsSheet,
  }, '↕ 导航')
}

function renderSessionView(index, meta, data) {
  const allPending = collectPending(index)
  const pending = [
    ...allPending.filter(item => item.sessionId === meta.id),
    ...allPending.filter(item => item.sessionId !== meta.id),
  ]
  const isSubagent = meta.origin === 'subagent'
  const parentMeta = isSubagent && meta.parentSessionId ? findSessionMeta(meta.parentSessionId) : null
  const children = directSubagents(index, meta.id)
  const goal = meta.goal
  const { queued, pendingSteer } = splitQueue(meta)
  const childDuration = isSubagent ? subagentDurationMs(meta) : 0
  const displayName = isSubagent ? subagentDisplayName(meta) : (meta.title || data?.title || '会话')
  const backTitle = isSubagent ? '返回父会话' : '返回会话列表'
  const sticky = h('div', { class: 'session-head-sticky' },
    h('div', { class: 's-head-row' },
      h('button', {
        id: 'back-to-list', type: 'button', class: 'back', onClick: backFromSession,
        'aria-label': backTitle, title: backTitle,
      }, '‹'),
      h('div', { class: 's-name', title: displayName }, displayName),
      sessionOnlineNode(),
      h('span', { id: 'session-time', class: 'small s-time' }, relTime(meta.updatedAt)),
    ),
    h('div', { class: 'row session-meta-row' },
      h('span', {
        id: 'session-live-badge',
        class: meta.running ? 'badge running' : 'badge',
      }, isSubagent
        ? (meta.running ? '● ' + runningLabel(meta) : subagentStatusLabel(meta))
        : (meta.running ? '● ' + runningLabel(meta) : '空闲')),
      isSubagent ? h('span', { class: 'badge brand' }, `子智能体 · ${subagentModeLabel(meta.mode)}`) : null,
      childDuration > 0 ? h('span', { class: 'badge' }, `耗时 ${fmtDuration(childDuration)}`) : null,
      queued.length > 0 ? h('span', { class: 'badge queue' }, `排队 ${queued.length}`) : null,
      pendingSteer.length > 0 ? h('span', { class: 'badge' }, `待下一步 ${pendingSteer.length}`) : null,
      pending.length > 0 ? h('span', { class: 'badge pending' }, `待处理 ${pending.length}`) : null,
      contextText(meta.context) ? h('span', { class: 'badge' }, contextText(meta.context)) : null,
      tokenUsageShortText(meta.tokenUsage)
        ? h('span', { class: 'badge', title: tokenUsageText(meta.tokenUsage) }, tokenUsageShortText(meta.tokenUsage))
        : null,
      isSubagent && meta.running
        ? h('button', {
            type: 'button', class: 'chip-btn danger-chip',
            onClick: () => { void stopSession(meta.id) },
          }, '停止')
        : null,
    ),
    parentMeta
      ? h('div', { class: 'subagent-parent-line small' },
          `父会话：${parentMeta.title || (parentMeta.origin === 'subagent' ? subagentDisplayName(parentMeta) : subagentShortId(parentMeta.id))}`)
      : null,
  )
  const panel = goal?.objective
    ? h('div', { class: 'session-panel' },
        h('div', { class: 'goal-box' },
          h('div', { class: 'g-label' }, `目标 · ${goalPhaseLabel(goal.phase)}${goal.maxGoalRounds ? ` · 第 ${goal.roundsStarted || 0}/${goal.maxGoalRounds} 轮` : ''}`),
          h('div', null, goal.objective),
        ),
      )
    : null

  const timelineItems = data && Array.isArray(data.items) ? data.items : []
  const timeline = h('div', { class: 'timeline' })
  if (!data) {
    const waitingText = meta.sessionEtag
      ? '正在读取会话…'
      : (isSubagent && meta.openable ? '正在请求电脑端同步子会话…' : '电脑端尚未同步这个会话的内容。')
    timeline.appendChild(h('div', { class: 'empty' }, waitingText))
  } else {
    if (timelineItems.length === 0) timeline.appendChild(h('div', { class: 'empty' }, '暂无消息'))
    for (const item of timelineItems) {
      const node = renderTimelineItem(item)
      if (node) {
        const anchor = timelineAnchorSeq(item)
        if (anchor !== null) node.id = `timeline-seq-${anchor}`
        timeline.appendChild(node)
      }
    }
  }
  const artifactList = meta.artifacts || data?.artifacts || []
  const artifacts = renderArtifacts(artifactList)
  const nav = renderSessionNav(meta, data, Array.isArray(artifactList) && artifactList.length > 0)
  const readonlyNote = isSubagent && !meta.promptable
    ? h('div', { class: 'subagent-readonly-note' },
        meta.external
          ? '外部任务没有本地子会话记录，仅展示目录信息。'
          : meta.mode === 'one-shot'
            ? '一次性子智能体会话为只读记录，不能继续发送消息。'
            : '该子智能体会话暂不可继续发送消息，仅可查看。')
    : null
  return h('div', null,
    sticky,
    panel,
    renderSubagentsSection(index, meta.id, children),
    pending.length > 0
      ? h('div', { class: 'pending-list', id: 'pending-list' }, pending.map(item => renderPendingCard(item, { showSession: item.sessionId !== meta.id })))
      : null,
    timeline,
    artifacts,
    nav,
    readonlyNote,
    renderQueue(meta),
    data ? null : h('div', { class: 'small', style: { padding: '0 2px 10px' } },
      meta.sessionEtag ? '正在加载…' : (isSubagent && meta.openable ? '正在同步子会话…' : '等待电脑端同步…')),
  )
}

function newSessionWorkspaceLabel(index) {
  if (!state.newSessionWorkspaceId) return '默认工作区'
  const workspace = (index?.workspaces || []).find(item => String(item.id) === String(state.newSessionWorkspaceId))
  if (!workspace) return '默认工作区'
  return workspace.title || workspace.path || '工作区'
}

function formatModelChoice(index, choice) {
  if (!choice?.provider || !choice?.model) return '电脑默认模型'
  const info = findModel(index, choice.provider, choice.model)
  const effort = choice.reasoningEffort
    ? ((info?.reasoning?.efforts || []).find(item => item.id === choice.reasoningEffort)?.name || choice.reasoningEffort)
    : ''
  return `${info?.name || choice.model}${effort ? ` · ${effort}` : ''}`
}

function newSessionModelLabel(index) {
  if (!state.newSessionModel) {
    const fallback = index?.catalogs?.models?.default
    return fallback?.provider && fallback?.model
      ? `电脑默认：${formatModelChoice(index, fallback)}`
      : '电脑默认模型'
  }
  return formatModelChoice(index, state.newSessionModel)
}

function renderNewSessionView() {
  const pending = collectPending()
  const index = state.index
  const sticky = h('div', { class: 'session-head-sticky' },
    h('div', { class: 's-head-row' },
      h('button', {
        id: 'back-to-list', type: 'button', class: 'back', onClick: backToList,
        'aria-label': '返回会话列表', title: '返回会话列表',
      }, '‹'),
      h('div', { class: 's-name' }, '新会话'),
      sessionOnlineNode(),
    ),
    h('div', { class: 'row session-meta-row' },
      h('span', { class: 'badge' }, '发送第一条消息后创建'),
    ),
  )
  const workspace = state.newSessionWorkspaceId
    ? (index?.workspaces || []).find(item => String(item.id) === String(state.newSessionWorkspaceId))
    : null
  const options = h('div', { class: 'new-session-options' },
    h('button', {
      type: 'button', class: 'option-button', id: 'new-workspace-btn',
      title: workspace?.path || '使用电脑默认工作目录',
      onClick: () => { state.composerPicker = 'new-workspace'; render() },
    },
      h('span', { class: 'option-label' }, '工作区'),
      h('span', { class: 'option-value' }, newSessionWorkspaceLabel(index)),
      h('span', { class: 'option-arrow', 'aria-hidden': 'true' }, '›'),
    ),
    h('button', {
      type: 'button', class: 'option-button', id: 'new-model-btn',
      onClick: () => { state.composerPicker = 'new-model'; render() },
    },
      h('span', { class: 'option-label' }, '模型'),
      h('span', { class: 'option-value' }, newSessionModelLabel(index)),
      h('span', { class: 'option-arrow', 'aria-hidden': 'true' }, '›'),
    ),
  )
  return h('div', null,
    sticky,
    options,
    pending.length > 0
      ? h('div', { class: 'pending-list', id: 'pending-list' }, pending.map(item => renderPendingCard(item, { showSession: true })))
      : null,
    h('div', { class: 'empty', style: { padding: '18px 12px' } }, '选择工作区和模型后，在下方输入消息或添加附件，发送后将在这台电脑上新建一个会话。'),
  )
}

function renderContent() {
  if (!currentPairing()) return renderPairScreen()
  if (!state.index) {
    if (state.error) {
      return h('div', { class: 'card', style: { marginTop: '16px' } },
        h('h2', { class: 'section-title' }, '尚未连接'),
        h('div', { class: 'muted', style: { wordBreak: 'break-word' } }, state.error),
        h('div', { class: 'row', style: { marginTop: '12px' } },
          h('button', { type: 'button', class: 'primary-btn', onClick: () => { void refreshNow() } }, '重试'),
        ),
      )
    }
    return h('div', { class: 'loading' }, state.initializing ? '正在连接电脑端…' : '等待电脑端发布状态…')
  }
  if (state.view === 'new') return renderNewSessionView()
  if (state.view === 'session' && state.activeSessionId) {
    const meta = findSessionMeta(state.activeSessionId)
    if (meta) {
      const data = state.sessions.get(meta.id)?.data || null
      return renderSessionView(state.index, meta, data)
    }
    state.view = 'list'
    state.activeSessionId = null
    state.sessionStack = []
  }
  return renderSessionList(state.index)
}

function isEditableElement(element) {
  if (!element) return false
  const tag = element.tagName
  if (tag === 'TEXTAREA') return !element.disabled && !element.readOnly
  if (tag === 'INPUT') {
    const type = String(element.getAttribute('type') || 'text').toLowerCase()
    const nonText = ['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden', 'image']
    return !nonText.includes(type) && !element.disabled && !element.readOnly
  }
  return element.isContentEditable === true
}

function catalogKey() {
  const catalogs = state.index?.catalogs
  if (!catalogs) return ''
  const models = (catalogs.models?.groups || []).map(group => `${group.id}:${(group.models || []).length}`).join(',')
  const permissions = (catalogs.permissions?.options || []).map(option => option.value).join(',')
  const commands = (catalogs.commands || []).map(command => command.name).join(',')
  return `${models}|${permissions}|${commands}`
}

/**
 * Signature of the non-dynamic parts of the current view. Background polling
 * uses it to avoid replacing a long timeline when only live status or the
 * relative timestamp changed. Returns null for views that are cheap to
 * rebuild each time (session list).
 */
function backgroundContentKey() {
  if (!currentPairing()) return 'pair'
  if (!state.index) return `noindex:${state.initializing ? 1 : 0}:${state.error || ''}`
  if (state.view === 'new') {
    return JSON.stringify({
      view: 'new', pending: collectPending(), catalogs: catalogKey(),
      workspaces: state.index.workspaces || [],
      workspaceId: state.newSessionWorkspaceId,
      model: state.newSessionModel,
    })
  }
  if (state.view === 'session' && state.activeSessionId) {
    const meta = findSessionMeta(state.activeSessionId)
    if (!meta) return null
    const data = state.sessions.get(meta.id)
    const children = directSubagents(state.index, meta.id).map(child => ({
      id: child.id,
      mode: child.mode,
      label: child.label || null,
      name: child.name || null,
      title: child.title || null,
      running: child.running === true,
      live: child.live || null,
      timing: child.timing || null,
      tokenUsage: child.tokenUsage || null,
      updatedAt: child.updatedAt || 0,
      lastActivityAt: child.lastActivityAt || 0,
      sessionEtag: child.sessionEtag || null,
      openable: child.openable === true,
      external: child.external === true,
    }))
    return JSON.stringify({
      id: meta.id,
      origin: meta.origin || null,
      mode: meta.mode || null,
      label: meta.label || null,
      name: meta.name || null,
      promptable: meta.promptable === true,
      external: meta.external === true,
      timing: meta.timing || null,
      live: meta.live || null,
      title: meta.title || null,
      running: meta.running === true,
      model: meta.model || null,
      permission: meta.permission || null,
      goal: meta.goal || null,
      context: meta.context || null,
      tokenUsage: meta.tokenUsage || null,
      connected: state.connected === true ? '1' : state.connected === false ? '0' : '',
      queue: meta.queue || [],
      pending: collectPending(),
      artifacts: meta.artifacts || [],
      sessionEtag: meta.sessionEtag || null,
      dataEtag: data?.etag || null,
      dataTitle: data?.data?.title || null,
      itemCount: data?.data?.items?.length || 0,
      catalogs: catalogKey(),
      children,
    })
  }
  return null
}

function updateSessionDynamic(meta) {
  if (!meta) return
  const badge = document.getElementById('session-live-badge')
  if (badge) {
    badge.textContent = meta.origin === 'subagent'
      ? (meta.running ? '● ' + runningLabel(meta) : subagentStatusLabel(meta))
      : (meta.running ? '● ' + runningLabel(meta) : '空闲')
    badge.className = meta.running ? 'badge running' : 'badge'
  }
  const time = document.getElementById('session-time')
  if (time) time.textContent = relTime(meta.updatedAt)
}

function syncBottomLayout() {
  const composerEl = document.getElementById('composer-el')
  const composerHeight = composerEl && composerEl.style.display !== 'none'
    ? composerEl.getBoundingClientRect().height
    : 0
  const composerValue = `${Math.round(composerHeight)}px`
  if (document.documentElement.style.getPropertyValue('--composer-height') !== composerValue) {
    document.documentElement.style.setProperty('--composer-height', composerValue)
  }
  const navEl = document.querySelector('.session-nav')
  const navHeight = navEl ? navEl.getBoundingClientRect().height + 8 : 0
  const reserve = Math.round(Math.max(20, composerHeight + navHeight + 16))
  const reserveValue = `${reserve}px`
  if (document.documentElement.style.getPropertyValue('--content-bottom-padding') !== reserveValue) {
    document.documentElement.style.setProperty('--content-bottom-padding', reserveValue)
  }
}

function ensureAppRegions(root) {
  let topbar = document.getElementById('topbar-root')
  let banner = document.getElementById('banner-root')
  let content = document.getElementById('content-root')
  let sheet = document.getElementById('sheet-root')
  if (!topbar || !banner || !content || !sheet) {
    root.replaceChildren()
    const make = (id) => { const node = document.createElement('div'); node.id = id; root.appendChild(node); return node }
    topbar = make('topbar-root')
    banner = make('banner-root')
    content = make('content-root')
    sheet = make('sheet-root')
  }
  return { topbar, banner, content, sheet }
}

function render(force = true) {
  const root = document.getElementById('app')
  if (!root) return
  // Background polling must not replace the DOM while the user is typing in
  // a text field/textarea inside the content area: replacing the focused node
  // would blur it and break Android WebView's IME composition. The composer
  // lives outside this root, so typing there never blocks content updates.
  if (!force && isEditableElement(document.activeElement) && root.contains(document.activeElement)) {
    state.renderDeferred = true
    return
  }
  state.renderDeferred = false
  const regions = ensureAppRegions(root)
  const activeElement = document.activeElement
  const activeInsideRoot = Boolean(activeElement && root.contains(activeElement))
  const activeId = activeInsideRoot && activeElement.id ? activeElement.id : null
  let selectionStart = null
  let selectionEnd = null
  if (activeElement && (activeElement.tagName === 'TEXTAREA' || activeElement.tagName === 'INPUT')) {
    try { selectionStart = activeElement.selectionStart; selectionEnd = activeElement.selectionEnd } catch { /* ignore */ }
  }
  const nearBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 140
  const scrollY = window.scrollY
  const activePending = state.view === 'session' || state.view === 'new' ? collectPending() : []
  const activePendingKey = activePending.map(item => item.id).join(',')
  if (activePendingKey && activePendingKey !== state.lastPendingKey) state.forceScrollToPending = true
  state.lastPendingKey = activePendingKey
  const hideTopbar = state.view === 'session' || state.view === 'new'
  regions.topbar.hidden = hideTopbar
  if (hideTopbar) regions.topbar.replaceChildren()
  else regions.topbar.replaceChildren(renderTopbar())
  const topbarHeight = hideTopbar ? 0 : regions.topbar.getBoundingClientRect().height
  const topbarValue = `${Math.round(topbarHeight)}px`
  if (document.documentElement.style.getPropertyValue('--topbar-height') !== topbarValue) {
    document.documentElement.style.setProperty('--topbar-height', topbarValue)
  }
  if (state.error && currentPairing()) {
    regions.banner.replaceChildren(h('div', { class: 'banner' },
      `${state.error} `,
      h('button', { type: 'button', class: 'chip-btn', style: { marginLeft: '6px' }, onClick: () => { void refreshNow() } }, '重试'),
    ))
  } else {
    regions.banner.replaceChildren()
  }
  const backgroundKey = backgroundContentKey()
  const rebuildContent = force || backgroundKey === null || backgroundKey !== state.contentKey
  if (rebuildContent) {
    if (mathObserver) mathObserver.disconnect()
    regions.content.replaceChildren()
    appendChildren(regions.content, [renderContent()])
    state.contentKey = backgroundContentKey()
  }
  const sheetKey = JSON.stringify({
    device: state.showDeviceSheet === true,
    rounds: state.showRoundsSheet
      ? `${state.sessions.get(state.activeSessionId)?.etag || ''}:${state.sessions.get(state.activeSessionId)?.data?.items?.length || 0}:${(findSessionMeta(state.activeSessionId)?.artifacts || state.sessions.get(state.activeSessionId)?.data?.artifacts || []).length}`
      : false,
    picker: state.composerPicker || null,
    preview: state.artifactPreview ? {
      id: state.artifactPreview.artifact.id,
      status: state.artifactPreview.status,
      error: state.artifactPreview.error || '',
      truncated: state.artifactPreview.truncated === true,
      unsupported: state.artifactPreview.unsupported === true,
    } : null,
  })
  const sheetChanged = force || sheetKey !== state.sheetKey
  if (sheetChanged) {
    if (mathObserver) mathObserver.disconnect()
    regions.sheet.replaceChildren()
    const sheets = []
    if (state.showDeviceSheet) sheets.push(renderDeviceSheet())
    if (state.showRoundsSheet) sheets.push(renderRoundsSheet())
    if (state.artifactPreview) sheets.push(renderArtifactPreview())
    if (state.composerPicker) {
      const picker = renderComposerPicker()
      if (picker) sheets.push(picker)
    }
    appendChildren(regions.sheet, sheets)
    state.sheetKey = sheetKey
  }
  if (mathObserver && (rebuildContent || sheetChanged)) observePendingMath()
  let composerMeta = null
  if (currentPairing() && state.index) {
    if (state.view === 'new') {
      composerMeta = { id: null, running: false, pending: collectPending() }
    } else if (state.view === 'session' && state.activeSessionId) {
      const active = findSessionMeta(state.activeSessionId)
      if (active && (active.origin !== 'subagent' || active.promptable === true)) {
        composerMeta = { ...active, pending: collectPending() }
      }
    }
  }
  updateComposer(composerMeta)
  updateSessionDynamic(composerMeta)
  syncBottomLayout()
  if (rebuildContent) {
    if (state.forceScrollToPending) {
      state.forceScrollToPending = false
      state.forceScrollBottom = false
      const target = document.getElementById('pending-list')
      if (target) target.scrollIntoView({ block: 'center' })
    } else if (state.forceScrollBottom) {
      state.forceScrollBottom = false
      window.scrollTo(0, document.documentElement.scrollHeight)
    } else if (state.view === 'session' && nearBottom) {
      window.scrollTo(0, document.documentElement.scrollHeight)
    } else {
      window.scrollTo(0, scrollY)
    }
  }
  if (activeId && rebuildContent) {
    const element = document.getElementById(activeId)
    if (element && typeof element.focus === 'function') {
      try {
        element.focus({ preventScroll: true })
        if (selectionStart !== null && typeof element.setSelectionRange === 'function') {
          element.setSelectionRange(selectionStart, selectionEnd ?? selectionStart)
        }
      } catch { /* ignore */ }
    }
  }
  if (state.forceFocusComposer) {
    state.forceFocusComposer = false
    const textarea = document.getElementById('composer-text')
    if (textarea) textarea.focus()
  }
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  state.pairings = loadPairings()
  state.sortMode = loadSortMode()
  const savedActive = localStorage.getItem(API_STORAGE_ACTIVE)
  if (savedActive && state.pairings.some(item => item.id === savedActive)) state.activeId = savedActive
  else if (state.pairings.length > 0) state.activeId = state.pairings[0].id
  else state.activeId = null

  await adoptFromLocationHash()
  render()
  if (currentPairing()) void poll()
  if (pollTimer) clearTimeout(pollTimer)
  setInterval(() => {
    if (document.visibilityState === 'hidden') return
    if (currentPairing()) void poll()
  }, 2000)
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (state.renderDeferred && !isEditableElement(document.activeElement)) render()
    }, 60)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentPairing()) void poll()
  })
  window.addEventListener('online', () => { if (currentPairing()) void poll() })
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#pair=')) void adoptFromLocationHash()
  })
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.composerPicker) {
      closeComposerPicker()
      return
    }
    if (event.key === 'Escape' && state.artifactPreview) {
      closeArtifactPreview()
      return
    }
    if (event.key === 'Escape' && state.showRoundsSheet) {
      closeRoundsSheet()
      return
    }
    if (event.key === 'Escape' && state.showDeviceSheet) {
      state.showDeviceSheet = false
      render()
    }
  })
  if (location.hostname !== 'appassets.local' && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    try { void navigator.serviceWorker.register('./sw.js') } catch { /* optional */ }
  }
}

boot().catch((error) => {
  const root = document.getElementById('app')
  if (root) root.replaceChildren(h('div', { class: 'banner' }, `启动失败：${error.message || error}`))
})
