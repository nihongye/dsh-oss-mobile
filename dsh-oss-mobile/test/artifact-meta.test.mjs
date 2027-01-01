process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Bridge } from '../lib/bridge.js'
import { randomBytes } from '../lib/crypto.js'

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
