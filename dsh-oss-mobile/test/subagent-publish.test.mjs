process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Bridge } from '../lib/bridge.js'
import { decryptJson, randomBytes } from '../lib/crypto.js'

function makeRuntime(bridge, key) {
  const writes = []
  const runtime = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: {
      effective: {
        effectivePrefix: 'p/abcdef123456/', deviceId: 'abcdef123456', deviceName: 'host',
        maxArtifactBytes: 1024,
      },
    },
    oss: {
      async putObject(objectKey, body) {
        writes.push({ key: objectKey, body })
        return { etag: `etag-${writes.length}` }
      },
    },
    publishing: false,
    publishAgain: false,
    indexHash: null,
    indexEtag: null,
    lastIndexSessionCount: 0,
    lastIndexSubagentCount: 0,
    lastSyncAt: 0,
    lastError: null,
    running: true,
    sessionCache: new Map(),
    catalogsDirty: false,
    subagentIds: new Set(),
    subagentsLoaded: false,
    requestedSessions: new Set(),
  }
  bridge.current = runtime
  bridge.started = true
  return { runtime, writes }
}

test('publish exposes subagent catalogs, child payloads, external leaves, and child pending titles', async () => {
  const key = randomBytes(32).toString('base64url')
  const rootEvents = [
    { seq: 1, type: 'session/title', time: 800, data: { title: 'Root session' } },
    { seq: 2, type: 'subagent/catalog', time: 900, data: {
      version: 3, childId: 'child-1', childCreatedAt: 900, mode: 'continuable', label: 'Explore repo', name: 'agent-1',
    } },
    { seq: 3, type: 'subagent/catalog', time: 910, data: {
      version: 3, childId: 'ext-1', childCreatedAt: 910, mode: 'external', label: 'External work', name: 'ext',
    } },
    { seq: 4, type: 'user/message', time: 1000, data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: 'root question' }],
    } },
    { seq: 5, type: 'assistant/message', time: 1200, data: {
      message: { role: 'assistant', content: [{ type: 'text', text: 'root answer' }] },
    } },
  ]
  const childEvents = [
    { seq: 1, type: 'subagent/descriptor', time: 900, data: {
      version: 3, mode: 'continuable', provider: 'local', label: 'Explore repo',
    } },
    { seq: 2, type: 'user/message', time: 950, data: {
      source: { kind: 'user' }, content: [{ type: 'text', text: 'child task' }],
    } },
    { seq: 3, type: 'assistant/message', time: 1100, data: {
      message: { role: 'assistant', content: [{ type: 'text', text: 'child result' }] },
    } },
    { seq: 4, type: 'turn/end', time: 1110, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const summaries = [
    {
      sessionId: 'session-root', updatedAt: 1000, running: false, agentAvailable: false, blank: false,
      projections: {
        kind: 'sequenced', asOfSeq: 5,
        values: {
          title: 'Root session',
          subagentCatalog: [
            { id: 'child-1', createdAt: 900, mode: 'continuable', label: 'Explore repo', name: 'agent-1' },
            { id: 'ext-1', createdAt: 910, mode: 'external', label: 'External work', name: 'ext' },
          ],
        },
      },
    },
    {
      sessionId: 'child-1', origin: 'subagent', parentSessionId: 'session-root',
      updatedAt: 950, running: false, agentAvailable: false, blank: false,
      projections: {
        kind: 'cached', asOfSeq: 4,
        values: {
          title: 'Child title',
          subagent: { mode: 'continuable', label: 'Explore repo', seq: 1 },
          subagentTiming: { settledMs: 1234, lastTurnCompleted: true, lastTurnEndedAt: 1110 },
        },
      },
    },
  ]
  const snapshots = {
    'session-root': { session: { id: 'session-root' }, events: rootEvents },
    'child-1': { session: { id: 'child-1', origin: 'subagent', parentSession: 'session-root' }, events: childEvents },
  }
  const bridge = new Bridge({
    logger: { warn() {} },
    sessions: new Map(),
    sessionController: { async list() { return { items: summaries } } },
    sessionQuery: { async readSession(id) { return snapshots[id] } },
  }, {}, { pairingKey: key, deviceId: 'abcdef123456', deviceName: 'host', config: {} })
  const { runtime, writes } = makeRuntime(bridge, key)
  bridge.ensureSts = async () => {}
  bridge.syncCatalogs = async () => ({})
  bridge.readWorkspaceState = () => ({
    available: false, workspaces: [], archivedSessionIds: [], pinnedSessionIds: [],
  })
  bridge.pending.set('ap-child', {
    id: 'ap-child', kind: 'approval', sessionId: 'child-1', toolName: 'bash',
    reason: 'test', createdAt: Date.now(),
  })
  await bridge.publish(runtime)

  const indexWrite = writes.find(entry => entry.key.endsWith('index.json'))
  assert.ok(indexWrite)
  const published = decryptJson(key, 'index', indexWrite.body)
  assert.equal(published.sessions.length, 1)
  assert.equal(published.sessions[0].id, 'session-root')
  assert.equal(published.sessions[0].lastActivityAt, 1200)
  assert.equal(published.subagents.length, 2)
  const child = published.subagents.find(entry => entry.id === 'child-1')
  assert.ok(child)
  assert.equal(child.parentSessionId, 'session-root')
  assert.equal(child.rootSessionId, 'session-root')
  assert.equal(child.mode, 'continuable')
  assert.equal(child.label, 'Explore repo')
  assert.equal(child.name, 'agent-1')
  assert.equal(child.title, 'Child title')
  assert.equal(child.openable, true)
  assert.equal(child.promptable, true)
  assert.equal(child.external, false)
  assert.equal(child.running, false)
  assert.equal(child.timing.settledMs, 1234)
  assert.equal(child.timing.lastTurnCompleted, true)
  assert.equal(child.sessionEtag, undefined)
  const external = published.subagents.find(entry => entry.id === 'ext-1')
  assert.ok(external)
  assert.equal(external.mode, 'external')
  assert.equal(external.external, true)
  assert.equal(external.openable, false)
  assert.equal(external.promptable, false)
  assert.equal(published.pending.length, 1)
  assert.equal(published.pending[0].sessionTitle, 'Explore repo')

  assert.equal(writes.some(entry => entry.key.endsWith('sessions/child-1.json')), false)

  runtime.requestedSessions.add('child-1')
  await bridge.publish(runtime)
  const latestIndexWrite = [...writes].reverse().find(entry => entry.key.endsWith('index.json'))
  const refreshed = decryptJson(key, 'index', latestIndexWrite.body)
  const loadedChild = refreshed.subagents.find(entry => entry.id === 'child-1')
  assert.ok(loadedChild.sessionEtag)
  const childWrite = writes.find(entry => entry.key.endsWith('sessions/child-1.json'))
  assert.ok(childWrite)
  const childPayload = decryptJson(key, 'session:child-1', childWrite.body)
  assert.equal(childPayload.id, 'child-1')
  assert.deepEqual(childPayload.items.map(item => item.type), ['user', 'assistant'])
  assert.equal(childPayload.items[1].text, 'child result')
  assert.equal(runtime.lastIndexSessionCount, 1)
  assert.equal(runtime.lastIndexSubagentCount, 2)
})
