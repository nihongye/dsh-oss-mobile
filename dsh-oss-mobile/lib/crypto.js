/** AES-256-GCM envelopes shared by the Host bridge and the mobile PWA. */
import crypto from 'node:crypto'

export const IV_BYTES = 12
export const TAG_BYTES = 16

export function randomBytes(length) {
  return crypto.randomBytes(length)
}

export function randomId(bytes = 12) {
  return crypto.randomBytes(bytes).toString('base64url')
}

export function base64url(input) {
  return Buffer.from(input).toString('base64url')
}

export function fromBase64url(text) {
  return Buffer.from(String(text), 'base64url')
}

export function base64(input) {
  return Buffer.from(input).toString('base64')
}

export function fromBase64(text) {
  return Buffer.from(String(text), 'base64')
}

/** Coerce a pairing key, base64url text, or Buffer into a 32-byte AES key. */
export function toKey(key) {
  if (Buffer.isBuffer(key)) {
    if (key.length !== 32) throw new Error('AES-256-GCM key must be 32 bytes')
    return key
  }
  if (key instanceof Uint8Array) {
    if (key.length !== 32) throw new Error('AES-256-GCM key must be 32 bytes')
    return Buffer.from(key)
  }
  const raw = Buffer.from(String(key), 'base64url')
  if (raw.length !== 32) throw new Error('AES-256-GCM key must be 32 bytes')
  return raw
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

export function sha256Base64(value) {
  return crypto.createHash('sha256').update(value).digest('base64')
}

/** Encrypt a JSON value into a UTF-8 JSON envelope string. */
export function encryptJson(key, aad, value) {
  const keyBuf = toKey(key)
  const iv = randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv)
  cipher.setAAD(Buffer.from(String(aad), 'utf8'))
  const plain = Buffer.from(JSON.stringify(value), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  return JSON.stringify({
    v: 1,
    alg: 'AES-256-GCM',
    aad: String(aad),
    iv: base64(iv),
    data: base64(ciphertext),
  })
}

/** Decrypt a JSON envelope produced by encryptJson. */
export function decryptJson(key, aad, text) {
  let envelope
  try {
    envelope = JSON.parse(typeof text === 'string' ? text : Buffer.from(text).toString('utf8'))
  } catch {
    throw new Error('encrypted envelope is not valid JSON')
  }
  if (envelope === null || typeof envelope !== 'object' || envelope.v !== 1 || envelope.alg !== 'AES-256-GCM') {
    throw new Error('unsupported encryption envelope')
  }
  if (envelope.aad !== undefined && envelope.aad !== String(aad)) {
    throw new Error('encryption envelope AAD mismatch')
  }
  const iv = fromBase64(envelope.iv)
  const data = fromBase64(envelope.data)
  if (iv.length !== IV_BYTES || data.length < TAG_BYTES) throw new Error('malformed encrypted envelope')
  const ciphertext = data.subarray(0, data.length - TAG_BYTES)
  const tag = data.subarray(data.length - TAG_BYTES)
  const decipher = crypto.createDecipheriv('aes-256-gcm', toKey(key), iv)
  decipher.setAAD(Buffer.from(String(aad), 'utf8'))
  decipher.setAuthTag(tag)
  try {
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(plain.toString('utf8'))
  } catch {
    throw new Error('decryption failed: wrong pairing key or corrupted object')
  }
}

/** Encrypt raw bytes into iv || ciphertext || tag. */
export function encryptBinary(key, aad, bytes) {
  const keyBuf = toKey(key)
  const iv = randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv)
  cipher.setAAD(Buffer.from(String(aad), 'utf8'))
  return Buffer.concat([iv, cipher.update(Buffer.from(bytes)), cipher.final(), cipher.getAuthTag()])
}

/** Decrypt raw bytes produced by encryptBinary. */
export function decryptBinary(key, aad, packet) {
  const buf = Buffer.from(packet)
  if (buf.length < IV_BYTES + TAG_BYTES) throw new Error('malformed binary envelope')
  const iv = buf.subarray(0, IV_BYTES)
  const ciphertext = buf.subarray(IV_BYTES, buf.length - TAG_BYTES)
  const tag = buf.subarray(buf.length - TAG_BYTES)
  const decipher = crypto.createDecipheriv('aes-256-gcm', toKey(key), iv)
  decipher.setAAD(Buffer.from(String(aad), 'utf8'))
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new Error('decryption failed: wrong pairing key or corrupted binary object')
  }
}
