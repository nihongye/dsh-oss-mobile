#!/usr/bin/env node
/**
 * `dsh-oss-mobile` launcher: serves the mobile PWA over the LAN.
 * Usage: npx dsh-oss-mobile --port 4173 [--host 0.0.0.0] [--tls-cert file --tls-key file]
 */
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(HERE, 'public')
const VERSION = '0.1.0'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
}

function usage() {
  console.log(`dsh-oss-mobile ${VERSION} — serve the phone PWA on your LAN

Usage: npx dsh-oss-mobile [options]

Options:
  --port <n>        TCP port to listen on (default: 4173, or PWA_PORT)
  --host <addr>     Address to bind (default: 0.0.0.0, or PWA_HOST)
  --tls-cert <file> PEM certificate (with --tls-key) for an HTTPS PWA
  --tls-key <file>  PEM private key
  --help            Show this help
  --version         Show the version

Open the printed LAN URL on the phone, or scan the pairing QR code shown in
DSH Settings → OSS 手机桥.`)
}

function parseArgs(argv) {
  const options = {
    port: Number(process.env.PWA_PORT || 4173),
    host: process.env.PWA_HOST || '0.0.0.0',
    tlsCert: process.env.PWA_TLS_CERT || '',
    tlsKey: process.env.PWA_TLS_KEY || '',
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => {
      index += 1
      if (index >= argv.length) throw new Error(`missing value for ${arg}`)
      return argv[index]
    }
    if (arg === '--help' || arg === '-h') { usage(); process.exit(0) }
    else if (arg === '--version' || arg === '-v') { console.log(VERSION); process.exit(0) }
    else if (arg === '--port' || arg === '-p') options.port = Number(next())
    else if (arg === '--host') options.host = next()
    else if (arg === '--tls-cert') options.tlsCert = next()
    else if (arg === '--tls-key') options.tlsKey = next()
    else if (/^\d+$/.test(arg)) options.port = Number(arg)
    else throw new Error(`unknown option: ${arg}`)
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('port must be 1-65535')
  if (Boolean(options.tlsCert) !== Boolean(options.tlsKey)) throw new Error('--tls-cert and --tls-key must be given together')
  return options
}

function lanAddresses() {
  const result = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      const family = typeof entry.family === 'string' ? entry.family : (entry.family === 4 ? 'IPv4' : 'IPv6')
      if (family === 'IPv4' && !entry.internal && entry.address) result.push(entry.address)
    }
  }
  const score = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3)
  return [...new Set(result)].sort((left, right) => score(left) - score(right) || left.localeCompare(right))
}

function resolveFile(urlPath) {
  let decoded
  try { decoded = decodeURIComponent(urlPath) } catch { return null }
  if (decoded.includes('\0')) return null
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const target = path.resolve(PUBLIC, relative)
  if (target !== PUBLIC && !target.startsWith(PUBLIC + path.sep)) return null
  return target
}

function sendFile(req, res, target) {
  fs.stat(target, (statError, info) => {
    if (statError || !info.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('Not found')
      return
    }
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream'
    const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`
    const headers = {
      'content-type': type,
      'content-length': info.size,
      'cache-control': 'no-cache',
      etag,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    }
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers)
      res.end()
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, headers)
      res.end()
      return
    }
    res.writeHead(200, headers)
    fs.createReadStream(target).pipe(res)
  })
}

let options
try {
  options = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  usage()
  process.exit(1)
}

const handler = (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' })
      res.end('Method not allowed')
      return
    }
    const url = new URL(req.url || '/', 'http://localhost')
    let target = resolveFile(url.pathname)
    if (!target) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Bad request')
      return
    }
    if (!fs.existsSync(target) && !path.extname(url.pathname)) {
      // Single-page app: unknown extension-less routes render the shell.
      target = path.join(PUBLIC, 'index.html')
    }
    sendFile(req, res, target)
  } catch (error) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Internal error')
  }
}

let server
try {
  if (options.tlsCert) {
    server = https.createServer({
      cert: fs.readFileSync(options.tlsCert),
      key: fs.readFileSync(options.tlsKey),
    }, handler)
  } else {
    server = http.createServer(handler)
  }
} catch (error) {
  console.error(`Failed to prepare server: ${error.message}`)
  process.exit(1)
}

server.on('error', (error) => {
  console.error(`Server error: ${error.message}`)
  process.exit(1)
})

server.listen(options.port, options.host, () => {
  const protocol = options.tlsCert ? 'https' : 'http'
  const addresses = lanAddresses()
  console.log(`\nDSH OSS Mobile PWA ${VERSION} is serving ${PUBLIC}`)
  console.log(`Local:   ${protocol}://127.0.0.1:${options.port}/`)
  for (const address of addresses) console.log(`Phone:   ${protocol}://${address}:${options.port}/`)
  if (options.host === '127.0.0.1' || options.host === '::1' || options.host === 'localhost') {
    console.log('Note: bound to loopback only; phones on the LAN cannot reach this server.')
  }
  if (!options.tlsCert) {
    console.log('Pair in DSH Settings → OSS 手机桥: open the phone URL above, then scan the pairing QR code.')
    console.log('Camera QR scanning and PWA installation need HTTPS (pass --tls-cert/--tls-key) or localhost;')
    console.log('on plain LAN HTTP use “扫码/选择二维码图片” (photo upload) and “Add to Home screen”.')
  }
})

const shutdown = () => {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
