process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ARTIFACT_CHUNK_SIZE, ARTIFACT_CHUNK_THRESHOLD, Bridge, MAX_ARTIFACTS_PER_SESSION,
} from '../lib/bridge.js'
import { DEFAULT_CONFIG } from '../lib/credential.js'
import { decryptBinary, randomBytes } from '../lib/crypto.js'

test('default artifact limits allow 1000 files up to 1024 MiB each', () => {
  assert.equal(MAX_ARTIFACTS_PER_SESSION, 1000)
  assert.equal(DEFAULT_CONFIG.maxArtifactBytes, 1024 * 1024 * 1024)
})

test('artifact sync includes the file update time without adding payload fields', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-oss-artifact-'))
  try {
    const file = path.join(dir, 'sample.txt')
    await fs.promises.writeFile(file, 'artifact body')
    const mtime = new Date('2024-05-06T07:08:09.000Z')
    await fs.promises.utimes(file, mtime, mtime)
    const bridge = new Bridge({
      logger: { warn() {} },
      fs: {
        async resolve(target) { return { key: target } },
        processPath(target) { return target.key },
        async stat() { return { type: 'file', size: 13 } },
        async readBytes() { return fs.promises.readFile(file) },
      },
    }, {}, { pairingKey: randomBytes(32).toString('base64url') })
    const runtime = {
      settings: { effective: { effectivePrefix: 'p/abcdef123456/', maxArtifactBytes: 1024 } },
      oss: {
        async headObject() { return { status: 404 } },
        async putObject() { return { status: 200 } },
      },
      artifacts: new Map(),
      abort: new AbortController(),
    }
    const events = [{ seq: 1, type: 'deliverables/presented', time: 1, data: { files: [{ path: file, description: 'sample' }] } }]
    const artifacts = await bridge.uploadArtifacts(runtime, 's1', events, { cwd: dir })
    assert.equal(artifacts.length, 1)
    assert.equal(artifacts[0].name, 'sample.txt')
    assert.equal(artifacts[0].size, 13)
    assert.equal(artifacts[0].description, undefined)
    assert.equal(Math.round(artifacts[0].updatedAt), Math.round(mtime.getTime()))
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
})

test('large artifacts upload as authenticated encrypted chunks and are reused from cache', async () => {
  const key = randomBytes(32).toString('base64url')
  const size = ARTIFACT_CHUNK_THRESHOLD + ARTIFACT_CHUNK_SIZE
  const content = Buffer.alloc(size)
  for (let index = 0; index < size; index += 1) content[index] = index % 251
  const uploads = []
  const bridge = new Bridge({
    logger: { warn() {} },
    fs: {
      async resolve(target) { return { key: target } },
      processPath(target) { return target.key },
      async stat() { return { type: 'file', size } },
      async readBytes() { throw new Error('large files must not use whole-file reads') },
      async readByteRange(target, range) {
        return new Uint8Array(content.subarray(range.offset, range.offset + range.length))
      },
    },
  }, {}, { pairingKey: key })
  const runtime = {
    settings: { effective: { effectivePrefix: 'p/abcdef123456/', maxArtifactBytes: 1024 * 1024 * 1024 } },
    oss: {
      async headObject() { return { status: 404 } },
      async putObject(objectKey, body) {
        uploads.push({ objectKey, body })
        return { status: 200 }
      },
    },
    artifacts: new Map(),
    abort: new AbortController(),
  }
  const events = [{ seq: 1, type: 'deliverables/presented', time: 1, data: { files: [{ path: '/tmp/large.bin' }] } }]
  const artifacts = await bridge.uploadArtifacts(runtime, 's1', events, { cwd: '/tmp' })
  assert.equal(artifacts.length, 1)
  const artifact = artifacts[0]
  assert.equal(artifact.name, 'large.bin')
  assert.equal(artifact.size, size)
  assert.equal(artifact.chunked, true)
  assert.equal(artifact.chunkSize, ARTIFACT_CHUNK_SIZE)
  assert.equal(artifact.chunks, 3)
  assert.equal(uploads.length, 3)
  for (let index = 0; index < 3; index += 1) {
    const upload = uploads[index]
    assert.match(upload.objectKey, new RegExp(`/artifacts/${artifact.id}/chunk-${String(index).padStart(6, '0')}$`))
    const plain = decryptBinary(key, `artifact:${artifact.id}:${index}`, upload.body)
    const expected = content.subarray(index * ARTIFACT_CHUNK_SIZE, (index + 1) * ARTIFACT_CHUNK_SIZE)
    assert.deepEqual(Buffer.from(plain), expected)
  }
  assert.ok(runtime.artifacts.has(`${artifact.id}:chunked`))

  const again = await bridge.uploadArtifacts(runtime, 's1', events, { cwd: '/tmp' })
  assert.equal(again.length, 1)
  assert.equal(uploads.length, 3)
})

test('legacy single-object large artifacts are reused without chunk re-upload', async () => {
  const size = ARTIFACT_CHUNK_THRESHOLD + 1
  const content = Buffer.alloc(size, 7)
  const uploads = []
  const heads = []
  const bridge = new Bridge({
    logger: { warn() {} },
    fs: {
      async resolve(target) { return { key: target } },
      processPath(target) { return target.key },
      async stat() { return { type: 'file', size } },
      async readBytes() { throw new Error('large files must not use whole-file reads') },
      async readByteRange(target, range) {
        return new Uint8Array(content.subarray(range.offset, range.offset + range.length))
      },
    },
  }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  const runtime = {
    settings: { effective: { effectivePrefix: 'p/abcdef123456/', maxArtifactBytes: 1024 * 1024 * 1024 } },
    oss: {
      async headObject(objectKey) {
        heads.push(objectKey)
        return { status: objectKey.includes('/chunk-') ? 404 : 200 }
      },
      async putObject(objectKey) {
        uploads.push(objectKey)
        return { status: 200 }
      },
    },
    artifacts: new Map(),
    abort: new AbortController(),
  }
  const events = [{ seq: 1, type: 'deliverables/presented', time: 1, data: { files: [{ path: '/tmp/legacy.bin' }] } }]
  const artifacts = await bridge.uploadArtifacts(runtime, 's1', events, { cwd: '/tmp' })
  assert.equal(artifacts.length, 1)
  const artifact = artifacts[0]
  assert.equal(artifact.name, 'legacy.bin')
  assert.equal(artifact.size, size)
  assert.equal(artifact.chunked, undefined)
  assert.equal(artifact.chunks, undefined)
  assert.equal(uploads.length, 0)
  assert.ok(heads.some(key => key.endsWith(`/artifacts/${artifact.id}`)))
  assert.ok(heads.some(key => key.includes('/chunk-000000')))
  assert.ok(runtime.artifacts.has(artifact.id))
  const headCount = heads.length
  const again = await bridge.uploadArtifacts(runtime, 's1', events, { cwd: '/tmp' })
  assert.equal(again.length, 1)
  assert.equal(heads.length, headCount)
  assert.equal(uploads.length, 0)
})
