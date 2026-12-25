/** Minimal Aliyun STS + OSS REST client (no external dependencies). */
import crypto from 'node:crypto'

const SUBRESOURCES = new Set([
  'acl', 'cors', 'policy', 'uploads', 'location', 'versioning', 'lifecycle', 'website',
  'referer', 'logging', 'tagging', 'encryption', 'requestPayment', 'symlink', 'restore',
  'append', 'position', 'callback', 'callback-var', 'objectMeta', 'sequential', 'live', 'comp',
  'response-content-type', 'response-content-language', 'response-expires', 'response-cache-control',
  'response-content-disposition', 'response-content-encoding', 'delete',
])

export class OssError extends Error {
  constructor(message, { status, code, requestId } = {}) {
    super(message)
    this.name = 'OssError'
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

function percentEncode(value) {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%7E/g, '~')
}

/** Aliyun RPC-style STS AssumeRole signature. */
export async function assumeRole({ accessKeyId, accessKeySecret, roleArn, roleSessionName, durationSeconds = 3600, signal }) {
  if (!accessKeyId || !accessKeySecret) throw new Error('缺少 RAM AccessKeyId/AccessKeySecret')
  if (!roleArn) throw new Error('缺少 RoleArn')
  const params = {
    Action: 'AssumeRole',
    RoleArn: roleArn,
    RoleSessionName: roleSessionName || `dsh-oss-mobile-${Date.now()}`,
    DurationSeconds: String(Math.max(900, Math.min(3600, durationSeconds))),
    Version: '2015-04-01',
    Format: 'JSON',
    AccessKeyId: accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: crypto.randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  }
  const canonical = Object.keys(params).sort().map(key => `${percentEncode(key)}=${percentEncode(params[key])}`).join('&')
  const stringToSign = `GET&${percentEncode('/')}&${percentEncode(canonical)}`
  const signature = crypto.createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64')
  const url = `https://sts.aliyuncs.com/?${canonical}&Signature=${percentEncode(signature)}`
  const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(15000) })
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch { throw new Error(`STS 响应不是 JSON (${response.status})`) }
  if (!response.ok || !json.Credentials) {
    throw new Error(`STS AssumeRole 失败: ${json.Code || response.status} ${json.Message || ''}`.trim())
  }
  return {
    accessKeyId: json.Credentials.AccessKeyId,
    accessKeySecret: json.Credentials.AccessKeySecret,
    securityToken: json.Credentials.SecurityToken,
    expiration: json.Credentials.Expiration,
    assumedRoleArn: json.AssumedRoleUser?.Arn,
  }
}

function xmlUnescape(text) {
  return String(text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

function xmlValue(xml, tag) {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? xmlUnescape(match[1]) : undefined
}

function parseErrorXml(text) {
  const code = xmlValue(text, 'Code')
  const message = xmlValue(text, 'Message')
  const requestId = xmlValue(text, 'RequestId')
  if (!code && !message) return undefined
  return { code, message, requestId }
}

function encodeKey(key) {
  return String(key).split('/').map(segment => encodeURIComponent(segment)).join('/')
}

export class OssClient {
  constructor({ accessKeyId, accessKeySecret, securityToken, bucket, endpoint }) {
    if (!bucket) throw new Error('缺少 OSS bucket')
    if (!endpoint) throw new Error('缺少 OSS endpoint')
    this.accessKeyId = accessKeyId
    this.accessKeySecret = accessKeySecret
    this.securityToken = securityToken
    this.bucket = bucket
    this.endpoint = String(endpoint).replace(/^https?:\/\//, '').replace(/\/+$/, '')
  }

  get host() {
    return `${this.bucket}.${this.endpoint}`
  }

  sign(method, key, headers, query) {
    const date = headers['x-oss-date'] || new Date().toUTCString()
    const ossHeaders = Object.keys(headers)
      .filter(name => name.toLowerCase().startsWith('x-oss-'))
      .sort()
      .map(name => `${name.toLowerCase()}:${String(headers[name]).trim()}\n`)
      .join('')
    const sub = (query || [])
      .filter(([name]) => SUBRESOURCES.has(name))
      .map(([name, value]) => (value === null || value === undefined ? name : `${name}=${value}`))
      .sort()
      .join('&')
    const resource = `/${this.bucket}/${key}${sub ? `?${sub}` : ''}`
    const stringToSign = [
      method.toUpperCase(),
      headers['Content-MD5'] || '',
      headers['Content-Type'] || '',
      date,
      ossHeaders + resource,
    ].join('\n')
    const signature = crypto.createHmac('sha1', this.accessKeySecret).update(stringToSign).digest('base64')
    return `OSS ${this.accessKeyId}:${signature}`
  }

  async request(method, key, { query = [], headers = {}, body, auth = true, signal, timeoutMs = 20000 } = {}) {
    const qs = query
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => (value === null ? percentEncode(name) : `${percentEncode(name)}=${percentEncode(String(value))}`))
      .join('&')
    const url = `https://${this.host}/${encodeKey(key)}${qs ? `?${qs}` : ''}`
    const finalHeaders = { ...headers }
    if (auth) {
      finalHeaders['x-oss-date'] = new Date().toUTCString()
      finalHeaders['x-oss-security-token'] = this.securityToken
      finalHeaders.Authorization = this.sign(method, key, finalHeaders, query)
    }
    let response
    try {
      response = await fetch(url, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : body,
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new OssError(`OSS ${method} ${key} 网络失败: ${error.message}`, {})
    }
    const buffer = method === 'HEAD' ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer())
    if (!response.ok && response.status !== 304 && response.status !== 404) {
      const parsed = parseErrorXml(buffer.toString('utf8'))
      throw new OssError(
        `OSS ${method} ${key} 失败: ${parsed?.code || response.status} ${parsed?.message || ''}`.trim(),
        { status: response.status, code: parsed?.code, requestId: parsed?.requestId },
      )
    }
    const etag = response.headers.get('etag')?.replace(/^"|"$/g, '') || undefined
    return { status: response.status, ok: response.ok, body: buffer, text: buffer.toString('utf8'), etag }
  }

  async getObject(key, options = {}) {
    const headers = {}
    if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch
    if (options.ifMatch) headers['If-Match'] = options.ifMatch
    return this.request('GET', key, { ...options, headers: { ...headers, ...(options.headers || {}) } })
  }

  async headObject(key, options = {}) {
    const headers = {}
    if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch
    return this.request('HEAD', key, { ...options, headers })
  }

  async putObject(key, body, options = {}) {
    const headers = {
      'Content-Type': options.contentType || 'application/octet-stream',
      ...(options.headers || {}),
    }
    if (options.acl) headers['x-oss-object-acl'] = options.acl
    if (options.ifMatch) headers['If-Match'] = options.ifMatch
    if (options.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch
    return this.request('PUT', key, { ...options, headers, body })
  }

  async deleteObject(key, options = {}) {
    return this.request('DELETE', key, options)
  }

  async listObjects(prefix, options = {}) {
    const results = []
    let marker
    for (let page = 0; page < 20; page += 1) {
      const query = [['prefix', prefix], ['max-keys', String(options.maxKeys || 1000)]]
      if (marker) query.push(['marker', marker])
      const { status, text } = await this.request('GET', '', { ...options, query })
      if (status !== 200) throw new OssError(`ListObjects 失败 (${status})`, { status })
      const keys = [...text.matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(match => xmlUnescape(match[1]))
      const etags = [...text.matchAll(/<ETag>([\s\S]*?)<\/ETag>/g)].map(match => xmlUnescape(match[1]).replace(/^"|"$/g, ''))
      keys.forEach((key, index) => results.push({ key, etag: etags[index] }))
      const truncated = xmlValue(text, 'IsTruncated') === 'true'
      if (!truncated || keys.length === 0) break
      marker = xmlValue(text, 'NextMarker') || keys[keys.length - 1]
    }
    return results
  }

  async getBucketCors(options = {}) {
    const { status, text } = await this.request('GET', '', { ...options, query: [['cors', null]] })
    if (status !== 200) return { rules: [], exists: false }
    const rules = []
    for (const match of text.matchAll(/<CORSRule>([\s\S]*?)<\/CORSRule>/g)) {
      const block = match[1]
      rules.push({
        allowedOrigins: [...block.matchAll(/<AllowedOrigin>([\s\S]*?)<\/AllowedOrigin>/g)].map(item => xmlUnescape(item[1])),
        allowedMethods: [...block.matchAll(/<AllowedMethod>([\s\S]*?)<\/AllowedMethod>/g)].map(item => xmlUnescape(item[1])),
        allowedHeaders: [...block.matchAll(/<AllowedHeader>([\s\S]*?)<\/AllowedHeader>/g)].map(item => xmlUnescape(item[1])),
        exposeHeaders: [...block.matchAll(/<ExposeHeader>([\s\S]*?)<\/ExposeHeader>/g)].map(item => xmlUnescape(item[1])),
      })
    }
    return { rules, exists: true, raw: text }
  }
}

/** Anonymous GET of the public-read bootstrap object. */
export async function publicGetObject({ bucket, endpoint, key, signal, timeoutMs = 20000 }) {
  const url = `https://${bucket}.${String(endpoint).replace(/^https?:\/\//, '').replace(/\/+$/, '')}/${encodeKey(key)}`
  const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(timeoutMs), cache: 'no-store' })
  const buffer = Buffer.from(await response.arrayBuffer())
  if (!response.ok) {
    const parsed = parseErrorXml(buffer.toString('utf8'))
    throw new OssError(`匿名读取失败: ${parsed?.code || response.status} ${parsed?.message || ''}`.trim(), { status: response.status, code: parsed?.code })
  }
  return { status: response.status, body: buffer, text: buffer.toString('utf8'), etag: response.headers.get('etag')?.replace(/^"|"$/g, '') || undefined }
}
