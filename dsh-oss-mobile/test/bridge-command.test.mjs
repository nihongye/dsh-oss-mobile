process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Bridge } from '../lib/bridge.js'
import { encryptBinary, randomBytes } from '../lib/crypto.js'

function makeBridge(overrides = {}) {
  const cryptoKey = randomBytes(32).toString('base64url')
  const prompted = []
  const uploaded = []
  const executed = []
  const queuedActions = []
  const created = []
  const selectedModels = []
  const resolvedAgents = []
  const ctx = {
    logger: { warn() {} },
    sessionQuery: overrides.sessionQuery,
    get(name) { return overrides.services?.[name] },
    sessionController: {
      async resolveAgent(id) { resolvedAgents.push(id); return { agent: { id, session: { id } } } },
      async create(request) { created.push(request); return { sessionId: 's-new' } },
      async prompt(request) { prompted.push(request); return { accepted: true } },
      async selectModel(request) {
        selectedModels.push(request)
        return { selected: { provider: request.provider, model: request.model } }
      },
      async updateQueue(request) { queuedActions.push(request); return { accepted: true } },
      cancel() { return { accepted: true } },
    },
    fileUploads: {
      async uploadStream(request) {
        const chunks = []
        for await (const chunk of request.data) chunks.push(Buffer.from(chunk))
        uploaded.push({ name: request.name, bytes: Buffer.concat(chunks) })
        return { receiptId: 'r1', file: { attachmentId: 'a1', name: request.name, bytes: 1 } }
      },
    },
    commands: {
      find() { return overrides.commandDefinition ?? undefined },
      async execute(agent, line, attachments) {
        executed.push({ line, attachments })
        return overrides.commandExecution ?? { commandId: 'cmd1', result: { kind: 'success', text: 'command ok' } }
      },
    },
    permissionPresets: {
      setPreset(request) { return { currentValue: request.preset } },
    },
    sessionProjections: { getProjections() { return { values: {} } } },
    sessions: new Map(),
    fs: {},
    workingDirectory: { defaultDirectory: '/tmp' },
  }
  const bridge = new Bridge(ctx, {}, { pairingKey: cryptoKey, deviceId: 'abcdef123456' })
  const env = { effective: { effectivePrefix: 'p/abcdef123456/', deviceId: 'abcdef123456', maxArtifactBytes: 1024 } }
  const ossCalls = []
  const runtime = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: env,
    oss: {
      async getObject(objectKey) {
        ossCalls.push({ method: 'GET', key: objectKey })
        if (objectKey.endsWith('uploads/upl12345')) {
          return { status: 200, body: encryptBinary(cryptoKey, 'upload:upl12345', Buffer.from('file-body')) }
        }
        return { status: 404, body: Buffer.alloc(0) }
      },
      async deleteObject(key) { ossCalls.push({ method: 'DELETE', key }); return { status: 204 } },
      async putObject() { return { status: 200, etag: 'e' } },
      async listObjects() { return [] },
    },
  }
  bridge.current = runtime
  bridge.started = true
  return {
    bridge, runtime, prompted, uploaded, executed, queuedActions, created, selectedModels,
    resolvedAgents, key: cryptoKey, ossCalls,
  }
}

test('send command decrypts an uploaded file and prompts with text plus file receipt', async () => {
  const { bridge, runtime, prompted, uploaded, ossCalls } = makeBridge()
  const result = await bridge.executeCommand(runtime, {
    type: 'send', sessionId: 's1', text: 'hello', uploads: [{ id: 'upl12345', name: 'note.txt', size: 9, mime: 'text/plain' }],
    requestId: 'req-1', timeZone: 'Asia/Shanghai', mode: 'queue',
  })
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's1')
  assert.equal(uploaded.length, 1)
  assert.equal(uploaded[0].name, 'note.txt')
  assert.equal(uploaded[0].bytes.toString(), 'file-body')
  assert.equal(prompted.length, 1)
  assert.equal(prompted[0].sessionId, 's1')
  assert.equal(prompted[0].requestId, 'req-1')
  assert.equal(prompted[0].clientTimeZone, 'Asia/Shanghai')
  assert.deepEqual(prompted[0].content, [{ type: 'text', text: 'hello' }, { type: 'file', receiptId: 'r1' }])
  assert.ok(ossCalls.some(call => call.method === 'DELETE' && call.key.endsWith('uploads/upl12345')))
})

test('send command routes a known slash command to commands.execute with staged attachments', async () => {
  const { bridge, runtime, prompted, executed } = makeBridge({
    commandDefinition: { name: 'goal' },
    commandExecution: { commandId: 'cmd1', result: { kind: 'error', text: 'Attachments cannot accompany' } },
  })
  const result = await bridge.executeCommand(runtime, {
    type: 'send', sessionId: 's1', text: '/goal', uploads: [{ id: 'upl12345', name: 'note.txt', size: 9, mime: 'text/plain' }],
  })
  assert.equal(result.ok, false)
  assert.equal(result.text, 'Attachments cannot accompany')
  assert.equal(prompted.length, 0)
  assert.equal(executed.length, 1)
  assert.equal(executed[0].line, '/goal')
  assert.deepEqual(executed[0].attachments, [{ type: 'file', receiptId: 'r1' }])
})

test('answer command resolves a pending question once and rejects a duplicate', async () => {
  const { bridge, runtime } = makeBridge()
  let resolved = null
  bridge.pending.set('qu-1', {
    id: 'qu-1', kind: 'question', sessionId: 's1', callId: 'c1', claimed: false, settled: false,
    resolvePhone(value) { resolved = value },
  })
  const answer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
  const first = await bridge.executeCommand(runtime, { type: 'answer', sessionId: 's1', pendingId: 'qu-1', kind: 'question', answer })
  assert.equal(first.ok, true)
  assert.deepEqual(resolved, answer)
  const second = await bridge.executeCommand(runtime, { type: 'answer', sessionId: 's1', pendingId: 'qu-1', kind: 'question', answer })
  assert.equal(second.ok, false)
  assert.match(second.error, /已.*处理/)
})

test('selectModel and setPermission delegate to host services', async () => {
  const { bridge, runtime } = makeBridge()
  const model = await bridge.executeCommand(runtime, { type: 'selectModel', sessionId: 's1', provider: 'bailian', model: 'm1', reasoningEffort: 'high' })
  assert.equal(model.ok, true)
  const permission = await bridge.executeCommand(runtime, { type: 'setPermission', sessionId: 's1', preset: 'workspace-write' })
  assert.equal(permission.ok, true)
  assert.match(permission.text, /workspace-write/)
})

test('send command without sessionId creates a session and prompts it', async () => {
  const { bridge, runtime, prompted } = makeBridge()
  const result = await bridge.executeCommand(runtime, { type: 'send', text: 'hello new session' })
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's-new')
  assert.equal(prompted.length, 1)
  assert.equal(prompted[0].sessionId, 's-new')
  assert.deepEqual(prompted[0].content, [{ type: 'text', text: 'hello new session' }])
})

test('send command creates a new session in the selected workspace with the selected model', async () => {
  const { bridge, runtime, prompted, created, selectedModels } = makeBridge()
  const result = await bridge.executeCommand(runtime, {
    type: 'send',
    text: 'start here',
    workspaceId: 'workspace-1',
    modelProvider: 'bailian',
    modelId: 'm1',
    reasoningEffort: 'high',
    requestId: 'req-new',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(created, [{ workspaceId: 'workspace-1' }])
  assert.deepEqual(selectedModels, [{
    sessionId: 's-new', provider: 'bailian', model: 'm1', reasoningEffort: 'high',
  }])
  assert.equal(prompted.length, 1)
  assert.equal(prompted[0].sessionId, 's-new')
  assert.deepEqual(prompted[0].content, [{ type: 'text', text: 'start here' }])
})

test('subagent send routes through the subagent service after restoring its root', async () => {
  const calls = { prompt: [], interrupts: [], resolved: [] }
  const subagents = {
    async prompt(request) { calls.prompt.push(request); return { messageId: 'child-msg-1' } },
    interruptByUser(childId) { calls.interrupts.push(childId); return { accepted: true } },
  }
  const headers = {
    'child-1': { id: 'child-1', origin: 'subagent', parentSession: 'session-root' },
    'session-root': { id: 'session-root' },
  }
  const { bridge, runtime, prompted, resolvedAgents } = makeBridge({
    services: { subagents },
    sessionQuery: { async readSession(id) { return { session: headers[id], events: [] } } },
  })
  const result = await bridge.executeCommand(runtime, {
    type: 'send', sessionId: 'child-1', text: 'continue work',
    requestId: 'req-child', mode: 'queue', timeZone: 'Asia/Shanghai',
  })
  assert.equal(result.ok, true)
  assert.equal(prompted.length, 0)
  assert.deepEqual(resolvedAgents, ['session-root'])
  assert.deepEqual(calls.prompt, [{
    requestId: 'req-child',
    childSessionId: 'child-1',
    delivery: 'queue',
    content: [{ type: 'text', text: 'continue work' }],
    clientTimeZone: 'Asia/Shanghai',
  }])

  const cancelled = await bridge.executeCommand(runtime, { type: 'cancel', sessionId: 'child-1' })
  assert.equal(cancelled.ok, true)
  assert.deepEqual(calls.interrupts, ['child-1'])
})

test('subagent send rejects files and maps non-resumable errors', async () => {
  const subagents = {
    async prompt() {
      const error = new Error('subagent cannot be resumed')
      error.code = 'subagent/not-resumable'
      throw error
    },
  }
  const headers = {
    'child-1': { id: 'child-1', origin: 'subagent', parentSession: 'session-root' },
    'session-root': { id: 'session-root' },
  }
  const { bridge, runtime } = makeBridge({
    services: { subagents },
    sessionQuery: { async readSession(id) { return { session: headers[id], events: [] } } },
  })
  const withFile = await bridge.executeCommand(runtime, {
    type: 'send', sessionId: 'child-1', text: 'see file', uploads: [{ id: 'upl12345' }],
  })
  assert.equal(withFile.ok, false)
  assert.match(withFile.error, /仅支持文本/)

  const oneShot = await bridge.executeCommand(runtime, {
    type: 'send', sessionId: 'child-1', text: 'again',
  })
  assert.equal(oneShot.ok, false)
  assert.match(oneShot.error, /一次性任务/)
})

test('requestSession marks a known subagent child for on-demand payload sync', async () => {
  const { bridge, runtime } = makeBridge()
  runtime.subagentsLoaded = true
  runtime.subagentIds = new Set(['child-1'])
  const result = await bridge.executeCommand(runtime, { type: 'requestSession', sessionId: 'child-1' })
  assert.equal(result.ok, true)
  assert.ok(runtime.requestedSessions.has('child-1'))
  if (runtime.publishTimer) {
    clearTimeout(runtime.publishTimer)
    runtime.publishTimer = null
  }
})

test('steerQueued command delegates a queue steer action to sessionController.updateQueue', async () => {
  const { bridge, runtime, queuedActions } = makeBridge()
  const result = await bridge.executeCommand(runtime, { type: 'steerQueued', sessionId: 's1', itemId: 'msg-1' })
  assert.equal(result.ok, true)
  assert.match(result.text, /立即发送/)
  assert.deepEqual(queuedActions, [{ sessionId: 's1', itemId: 'msg-1', action: { kind: 'steer' } }])
})

test('queueFromInbox publishes human queued messages with safe metadata only', () => {
  const { bridge } = makeBridge()
  const queue = bridge.queueFromInbox({
    'next-step': [{ id: 'm-steer', source: { kind: 'user' }, content: [{ type: 'text', text: 'steer me' }] }],
    'next-turn': [
      { id: 'm-1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [
        { type: 'text', text: 'queued text' },
        { type: 'file', attachment: { name: 'note.txt', bytes: 9, data: 'SECRET' } },
      ] },
      { id: 'm-context', source: { kind: 'agent/inject' }, content: [{ type: 'text', text: 'hidden context' }] },
    ],
  })
  assert.deepEqual(queue, [
    { id: 'm-steer', text: 'steer me', placement: 'steer', steerable: false },
    { id: 'm-1', text: 'queued text', files: [{ type: 'file', name: 'note.txt', bytes: 9 }], placement: 'queued', steerable: true },
  ])
  assert.equal(JSON.stringify(queue).includes('SECRET'), false)
})

test('assistant stream phases track thinking, writing, and preparing a tool call without raw text', () => {
  const { bridge } = makeBridge()
  bridge.current = null
  const payload = (frame) => ({ agent: { session: { id: 's1' } }, frame })
  bridge.handleAssistantStream(payload({ type: 'start' }))
  assert.equal(bridge.liveStreams.get('s1').phase, 'thinking')
  bridge.handleAssistantStream(payload({ type: 'chunk', chunk: { type: 'reasoning-delta', text: 'secret reasoning' } }))
  assert.equal(bridge.liveStreams.get('s1').phase, 'thinking')
  bridge.handleAssistantStream(payload({ type: 'chunk', chunk: { type: 'text-delta', text: 'partial answer text' } }))
  assert.equal(bridge.liveStreams.get('s1').phase, 'writing')
  bridge.handleAssistantStream(payload({ type: 'chunk', chunk: { type: 'tool-call-delta', name: 'bash', argumentsDelta: '{"command":"secret"}' } }))
  assert.deepEqual(bridge.liveStreams.get('s1'), { phase: 'preparing-tool', toolName: 'bash', startedAt: bridge.liveStreams.get('s1').startedAt })
  assert.equal(JSON.stringify([...bridge.liveStreams.values()]).includes('secret'), false)
  bridge.handleAssistantStream(payload({ type: 'end' }))
  assert.equal(bridge.liveStreams.has('s1'), false)
})
