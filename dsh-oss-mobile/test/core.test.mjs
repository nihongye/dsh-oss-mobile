process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'
import { encryptJson, decryptJson, encryptBinary, decryptBinary, randomBytes } from '../lib/crypto.js'
import {
  buildTimeline, subagentCatalogFromEvents, subagentIdentityFromEvents,
  summarizeEvents, tokenUsageFromEvents,
} from '../lib/timeline.js'
import { normalizePcName, parseCredentialFile, parseCredentialText, resolveSettings, roleSessionNameFor } from '../lib/credential.js'
import { Bridge } from '../lib/bridge.js'

test('AES-256-GCM JSON and binary envelopes round-trip and bind AAD', () => {
  const key = randomBytes(32)
  const env = encryptJson(key, 'index', { text: '你好', list: [1, 2, 3] })
  assert.deepEqual(decryptJson(key, 'index', env), { text: '你好', list: [1, 2, 3] })
  assert.throws(() => decryptJson(key, 'other', env), /AAD|decryption/)
  assert.throws(() => decryptJson(randomBytes(32), 'index', env), /decryption/)
  const packet = encryptBinary(key, 'artifact:x', Buffer.from('binary-bytes'))
  assert.equal(decryptBinary(key, 'artifact:x', packet).toString(), 'binary-bytes')
  assert.throws(() => decryptBinary(key, 'artifact:y', packet))
})

test('timeline is event-ordered and process cards aggregate without leaking raw reasoning or tool args', () => {
  const events = [
    { seq: 1, type: 'step/start', time: 100, data: { turn: 1, step: 1 } },
    { seq: 2, type: 'user/message', time: 110, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] } },
    { seq: 3, type: 'assistant/message', time: 120, data: { turn: 1, step: 1, message: { role: 'assistant', content: [
      { type: 'reasoning', text: 'secret chain of thought' },
      { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"secret-arg"}' },
    ] } } },
    { seq: 4, type: 'tool/call', time: 125, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"secret-arg"}' } },
    { seq: 5, type: 'tool/result', time: 130, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'secret-result' }] } } },
    { seq: 6, type: 'assistant/message', time: 140, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'intermediate narration' }] } } },
    { seq: 7, type: 'user/message', time: 150, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'second' }] } },
    { seq: 8, type: 'assistant/message', time: 160, data: { turn: 1, step: 2, message: { role: 'assistant', content: [
      { type: 'reasoning', text: 'more hidden reasoning' },
      { type: 'tool-call', id: 'c2', name: 'read', arguments: '{"path":"secret"}' },
    ] } } },
    { seq: 9, type: 'tool/call', time: 165, data: { turn: 1, step: 2, callId: 'c2', name: 'read', arguments: '{"path":"secret"}' } },
    { seq: 10, type: 'assistant/message', time: 180, data: { turn: 1, step: 3, message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] } } },
  ]
  const timeline = buildTimeline(events)
  assert.deepEqual(timeline.items.map(item => item.type), ['user', 'process', 'assistant', 'user', 'process', 'assistant'])
  assert.equal(timeline.items[0].text, 'first')
  assert.equal(timeline.items[1].steps, 1)
  assert.equal(timeline.items[1].toolCalls, 1)
  assert.deepEqual(timeline.items[1].toolCounts, { bash: 1 })
  assert.equal(timeline.items[1].thinkingSegments, 1)
  assert.equal(timeline.items[1].thinkingChars, 'secret chain of thought'.length)
  assert.equal(timeline.items[2].text, 'intermediate narration')
  assert.equal(timeline.items[3].text, 'second')
  assert.equal(timeline.items[4].steps, 1)
  assert.deepEqual(timeline.items[4].toolCounts, { read: 1 })
  assert.equal(timeline.items[5].text, 'final answer')
  const serialized = JSON.stringify(timeline)
  assert.equal(serialized.includes('secret chain of thought'), false)
  assert.equal(serialized.includes('secret-arg'), false)
  assert.equal(serialized.includes('secret-result'), false)
  assert.equal(serialized.includes('more hidden reasoning'), false)
})

test('assistant narration accompanying tool calls is preserved but tool args and reasoning are not', () => {
  const events = [
    { seq: 1, type: 'user/message', time: 100, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '进展如何' }] } },
    { seq: 2, type: 'assistant/message', time: 110, data: { turn: 1, step: 1, message: { role: 'assistant', content: [
      { type: 'reasoning', text: 'private reasoning' },
      { type: 'text', text: '核心玩法已完成，正在收尾联调。' },
      { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"secret"}' },
    ] } } },
    { seq: 3, type: 'tool/call', time: 111, data: { turn: 1, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"secret"}' } },
    { seq: 4, type: 'tool/result', time: 112, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'secret result' }] } } },
    { seq: 5, type: 'assistant/message', time: 120, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '最终完成。' }] } } },
  ]
  const timeline = buildTimeline(events)
  assert.deepEqual(timeline.items.map(item => item.type), ['user', 'assistant', 'process', 'assistant'])
  assert.equal(timeline.items[1].text, '核心玩法已完成，正在收尾联调。')
  assert.equal(timeline.items[3].text, '最终完成。')
  const serialized = JSON.stringify(timeline)
  assert.equal(serialized.includes('private reasoning'), false)
  assert.equal(serialized.includes('secret'), false)
})

test('timeline renders subagent settled and relay notices without losing attribution', () => {
  const timeline = buildTimeline([
    {
      seq: 1, type: 'user/message', time: 100, data: {
        source: {
          kind: 'subagent-settled', form: 'notice',
          summary: 'Background subagent agent-1 finished and will do no further work.',
          stopReason: 'completed', senderSessionId: 'child-1',
        },
        content: [
          { type: 'text', text: 'Background subagent agent-1 finished and will do no further work.' },
          { type: 'text', text: 'Its closing message:' },
          { type: 'text', text: 'final child output' },
        ],
      },
    },
    {
      seq: 2, type: 'user/message', time: 110, data: {
        source: { kind: 'agent-message', form: 'relay', senderSessionId: 'child-1' },
        content: [
          { type: 'text', text: 'Agent agent-1 sent a message: ' },
          { type: 'text', text: 'hello parent' },
        ],
      },
    },
    {
      seq: 3, type: 'user/message', time: 120, data: {
        source: { kind: 'subagent-settled', form: 'notice', stopReason: 'future-reason', senderSessionId: 'child-2' },
        content: [],
      },
    },
  ])
  assert.deepEqual(timeline.items.map(item => item.type), ['subagent', 'subagent', 'subagent'])
  const settled = timeline.items[0]
  assert.equal(settled.kind, 'settled')
  assert.equal(settled.stopReason, 'completed')
  assert.equal(settled.senderSessionId, 'child-1')
  assert.equal(settled.summary, 'Background subagent agent-1 finished and will do no further work.')
  assert.equal(settled.text, 'Its closing message:\nfinal child output')
  const relay = timeline.items[1]
  assert.equal(relay.kind, 'message')
  assert.equal(relay.senderSessionId, 'child-1')
  assert.match(relay.text, /hello parent/)
  assert.equal(timeline.items[2].stopReason, 'unknown')
})

test('subagent catalog and descriptor extraction keep only safe discovery fields', () => {
  const catalog = subagentCatalogFromEvents([
    { seq: 1, type: 'subagent/catalog', time: 1, data: {
      version: 3, childId: 'c1', childCreatedAt: 100, mode: 'continuable', label: 'Explore the repo', name: 'agent-1',
    } },
    { seq: 2, type: 'subagent/catalog', time: 2, data: {
      version: 3, childId: 'c2', childCreatedAt: 200, mode: 'external', label: 'External task', name: 'ext',
    } },
    { seq: 3, type: 'subagent/catalog', time: 3, data: {
      version: 3, childId: 'c1', childCreatedAt: 100, mode: 'continuable', label: 'Updated label', name: 'agent-1',
    } },
    { seq: 4, type: 'subagent/catalog', time: 4, data: {
      version: 1, childId: 'c3', childCreatedAt: 300, mode: 'weird',
    } },
  ])
  assert.deepEqual(catalog, [
    { id: 'c1', createdAt: 100, mode: 'continuable', label: 'Updated label', name: 'agent-1' },
    { id: 'c2', createdAt: 200, mode: 'external', label: 'External task', name: 'ext' },
    { id: 'c3', createdAt: 300, mode: 'unknown' },
  ])
  const identity = subagentIdentityFromEvents([
    { seq: 1, type: 'subagent/descriptor', time: 1, data: { version: 3, mode: 'one-shot', provider: 'p', label: 'old' } },
    { seq: 2, type: 'subagent/descriptor', time: 2, data: { version: 3, mode: 'continuable', provider: 'p', label: 'new' } },
  ])
  assert.deepEqual(identity, { mode: 'continuable', label: 'new' })
  const cleared = subagentIdentityFromEvents([
    { seq: 1, type: 'subagent/descriptor', time: 1, data: { version: 3, mode: 'continuable', provider: 'p', label: 'new' } },
    { seq: 2, type: 'subagent/descriptor', time: 2, data: { version: 3, mode: 'bad', provider: 'p' } },
  ])
  assert.equal(cleared, null)
})

test('summarizeEvents reports the latest event activity time', () => {
  const summary = summarizeEvents([
    { seq: 1, type: 'user/message', time: 100, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } },
    { seq: 2, type: 'assistant/message', time: 250, data: { message: { content: [{ type: 'text', text: 'done' }] } } },
    { seq: 3, type: 'turn/end', time: 200, data: { reason: { kind: 'completed' } } },
  ])
  assert.equal(summary.lastActivityAt, 250)
})

test('credential file parser reads the text deployment format', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-oss-cred-'))
  try {
    const file = path.join(dir, 'aliyun')
    await fs.promises.writeFile(file, [
      'LTAIEXAMPLE1234567890',
      'example-secret-value-1234567890',
      'acs:ram::1234567890123456:role/example-role',
      'oss-example-bucket',
      'oss-cn-shanghai.aliyuncs.com',
    ].join('\n'))
    const parsed = parseCredentialFile(file)
    assert.equal(parsed.accessKeyId, 'LTAIEXAMPLE1234567890')
    assert.equal(parsed.accessKeySecret, 'example-secret-value-1234567890')
    assert.equal(parsed.roleArn, 'acs:ram::1234567890123456:role/example-role')
    assert.equal(parsed.bucket, 'oss-example-bucket')
    assert.equal(parsed.endpoint, 'oss-cn-shanghai.aliyuncs.com')
    const settings = resolveSettings({ credentialFile: file }, {
      deviceId: 'abcdef123456', deviceName: 'host', pairingKey: randomBytes(32).toString('base64url'),
    })
    assert.equal(settings.effective.configured, true)
    assert.equal(settings.effective.effectivePrefix, 'dsh-oss-mobile/abcdef123456/')
    assert.equal(settings.effective.region, 'cn-shanghai')
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
})

test('cumulative token usage matches DSH Web buckets and cache-hit math', () => {
  const events = [
    { seq: 1, type: 'assistant/message', time: 10, data: { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900 } } },
    { seq: 2, type: 'assistant/message', time: 20, data: { turn: 1, step: 2, usage: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 1800, cacheWriteTokens: 100 } } },
    { seq: 3, type: 'assistant/attempt', time: 30, data: { turn: 1, step: 3, stream: [
      { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 50, outputTokens: 25, cacheReadTokens: 450 } } },
    ] } },
  ]
  const usage = tokenUsageFromEvents(events)
  assert.deepEqual(usage, {
    uncachedInputTokens: 350,
    outputTokens: 175,
    cacheReadTokens: 3150,
    cacheWriteTokens: 100,
    totalTokens: 3775,
    cacheHitPercent: 88,
  })
  assert.deepEqual(summarizeEvents(events).tokenUsage, usage)
})

test('workspace grouping exposes registry order, membership, archived and pinned ids', () => {
  const registry = {
    list: () => [
      { id: 'w2', title: 'Second', path: '/b', sessionIds: ['s2'] },
      { id: 'w1', title: 'First', path: '/a', sessionIds: ['s1', 'sX'] },
    ],
    archivedSessionIds: ['s9'],
    pinnedSessionIds: ['s2'],
  }
  const bridge = new Bridge({ workspaceRegistry: registry }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  const state = bridge.readWorkspaceState()
  assert.equal(state.available, true)
  assert.deepEqual(state.workspaces.map(workspace => workspace.id), ['w2', 'w1'])
  assert.deepEqual(state.workspaces[1].sessionIds, ['s1', 'sX'])
  assert.deepEqual(state.archivedSessionIds, ['s9'])
  assert.deepEqual(state.pinnedSessionIds, ['s2'])
})

test('credential JSON paste accepts one-click script output and prefix', () => {
  const parsed = parseCredentialText([
    'created dshossrole',
    '===== DSH OSS MOBILE CREDENTIAL JSON =====',
    JSON.stringify({
      accessKeyId: 'LTAIEXAMPLE1234567890',
      accessKeySecret: 'example-secret-value-1234567890',
      roleArn: 'acs:ram::1234567890123456:role/dshossrole',
      bucket: 'oss-example-bucket',
      endpoint: 'oss-cn-shanghai.aliyuncs.com',
      region: 'cn-shanghai',
      prefix: 'custom-prefix/pc1',
      pcName: 'pc1',
    }),
    '===== END =====',
  ].join('\n'))
  assert.equal(parsed.accessKeyId, 'LTAIEXAMPLE1234567890')
  assert.equal(parsed.roleArn, 'acs:ram::1234567890123456:role/dshossrole')
  assert.equal(parsed.bucket, 'oss-example-bucket')
  assert.equal(parsed.region, 'cn-shanghai')
  assert.equal(parsed.prefix, 'custom-prefix/pc1')
  assert.equal(parsed.pcName, 'pc1')
})

test('pasted one-click JSON becomes a private credential file and backfills config', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const previousHome = process.env.DSH_HOME
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-oss-import-'))
  process.env.DSH_HOME = home
  try {
    const state = {
      deviceId: 'abcdef123456', deviceName: 'host',
      pairingKey: randomBytes(32).toString('base64url'), config: {},
    }
    const bridge = new Bridge({ logger: { warn() {} } }, {}, state)
    bridge.restartRuntime = async () => {}
    bridge.status = () => ({ ok: true })
    await bridge.updateConfig({
      credentialJson: JSON.stringify({
        accessKeyId: 'LTAIEXAMPLE1234567890',
        accessKeySecret: 'example-secret-value-1234567890',
        roleArn: 'acs:ram::1234567890123456:role/dshossrole',
        bucket: 'oss-example-bucket',
        endpoint: 'oss-cn-shanghai.aliyuncs.com',
        region: 'cn-shanghai',
        prefix: 'custom-prefix/pc1',
        pcName: 'pc1',
      }),
    })
    const file = path.join(home, 'dsh-oss-mobile', 'credential.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(stored.accessKeyId, 'LTAIEXAMPLE1234567890')
    assert.equal(stored.roleArn, 'acs:ram::1234567890123456:role/dshossrole')
    assert.equal(stored.prefix, 'custom-prefix/pc1')
    assert.equal(stored.pcName, 'pc1')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.equal(bridge.state.config.credentialFile, file)
    assert.equal(bridge.state.config.roleArn, 'acs:ram::1234567890123456:role/dshossrole')
    assert.equal(bridge.state.config.bucket, 'oss-example-bucket')
    assert.equal(bridge.state.config.prefix, 'custom-prefix/pc1')
    assert.equal(bridge.state.config.pcName, 'pc1')
    await assert.rejects(
      () => bridge.updateConfig({
        credentialJson: JSON.stringify({
          accessKeyId: 'LTAIEXAMPLE1234567890',
          accessKeySecret: 'example-secret-value-1234567890',
          roleArn: 'acs:ram::1234567890123456:role/dshossrole',
          bucket: 'oss-example-bucket',
          endpoint: 'oss-cn-shanghai.aliyuncs.com',
          region: 'cn-shanghai',
          prefix: 'custom-prefix/pc1',
          pcName: '../bad',
        }),
      }),
      /PC 名称格式无效/,
    )
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await fs.promises.rm(home, { recursive: true, force: true })
  }
})

test('STS duration defaults to 12h and clamps to the Aliyun 12h maximum', () => {
  const base = { deviceId: 'abcdef123456', pairingKey: randomBytes(32).toString('base64url'), config: {} }
  assert.equal(resolveSettings({}, base).effective.stsDurationHours, 12)
  assert.equal(resolveSettings({}, base).effective.stsDurationSeconds, 43200)
  const twelveHours = { ...base, config: { stsDurationHours: 12 } }
  assert.equal(resolveSettings({}, twelveHours).effective.stsDurationHours, 12)
  assert.equal(resolveSettings({}, twelveHours).effective.stsDurationSeconds, 43200)
  const tooLong = { ...base, config: { stsDurationHours: 999 } }
  assert.equal(resolveSettings({}, tooLong).effective.stsDurationHours, 12)
  const tooShort = { ...base, config: { stsDurationHours: 0.01 } }
  assert.equal(resolveSettings({}, tooShort).effective.stsDurationHours, 0.25)
  const withPc = { ...base, config: { pcName: 'work-laptop' } }
  const effective = resolveSettings({}, withPc).effective
  assert.equal(effective.pcName, 'work-laptop')
  assert.equal(roleSessionNameFor(effective, 'dshoss'), 'dshoss-work-laptop-abcdef123456')
  assert.equal(roleSessionNameFor(resolveSettings({}, base).effective, 'dshoss'), 'dshoss-abcdef123456')
  assert.equal(normalizePcName('../bad'), '')
})

test('pairing link targets the Android app origin and carries the bootstrap payload', () => {
  const state = {
    deviceId: 'abcdef123456',
    deviceName: 'host',
    pairingKey: randomBytes(32).toString('base64url'),
    config: {
      bucket: 'oss-example-bucket',
      endpoint: 'oss-cn-shanghai.aliyuncs.com',
      prefix: 'p',
    },
  }
  const bridge = new Bridge({ logger: { warn() {} } }, {}, state)
  const pair = bridge.pairPayload(bridge.settings())
  assert.ok(pair)
  assert.match(pair.pairUrl, /^https:\/\/appassets\.local\/#pair=/)
  assert.equal(pair.payload.pwa, 'https://appassets.local')
  assert.equal(pair.payload.type, 'dsh-oss-mobile')
  assert.equal(pair.payload.url, 'https://oss-example-bucket.oss-cn-shanghai.aliyuncs.com/p/abcdef123456/bootstrap.json')
  assert.deepEqual(JSON.parse(Buffer.from(pair.token, 'base64url').toString('utf8')), pair.payload)
})

test('approval race: phone answer wins, pushes one resolution, and deletes pending state', async () => {
  const bridge = new Bridge({ logger: { warn() {} } }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  bridge.started = true
  bridge.current = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: { effective: { deviceId: 'abcdef123456', effectivePrefix: 'p/abcdef123456/' } },
  }
  const local = new Promise(() => {}) // local UI never answers
  const pending = bridge.handleApproval({ agent: { session: { id: 's1' } }, toolName: 'bash', callId: 'c1', reason: 'why' }, () => local)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(bridge.pending.size, 1)
  const entry = [...bridge.pending.values()][0]
  entry.resolvePhone('allowed-once')
  assert.equal(await pending, 'allowed-once')
  assert.equal(bridge.pending.size, 0)
  const resolutions = bridge.getResolutions(0)
  assert.equal(resolutions.items.length, 1)
  assert.equal(resolutions.items[0].outcome, 'allowed-once')
  assert.equal(resolutions.items[0].sessionId, 's1')
})

test('question race: phone answer wins and returns the structured batch', async () => {
  const bridge = new Bridge({ logger: { warn() {} } }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  bridge.started = true
  bridge.current = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: { effective: { deviceId: 'abcdef123456', effectivePrefix: 'p/abcdef123456/' } },
  }
  const request = {
    agent: { session: { id: 's2' } },
    questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    wait: { callId: 'call-9' },
  }
  const local = new Promise(() => {})
  const result = bridge.handleQuestion(request, () => local)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(bridge.pending.size, 1)
  const entry = [...bridge.pending.values()][0]
  entry.resolvePhone({ answers: [{ id: 'q1', selected: ['Yes'] }] })
  assert.deepEqual(await result, { answers: [{ id: 'q1', selected: ['Yes'] }] })
  const resolutions = bridge.getResolutions(0)
  assert.equal(resolutions.items[0].kind, 'question')
  assert.deepEqual(resolutions.items[0].answer, { answers: [{ id: 'q1', selected: ['Yes'] }] })
})

test('approval race keeps waiting when the local chain has no answerer', async () => {
  const bridge = new Bridge({ logger: { warn() {} } }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  bridge.started = true
  bridge.current = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: { effective: { deviceId: 'abcdef123456', effectivePrefix: 'p/abcdef123456/' } },
  }
  const pending = bridge.handleApproval(
    { agent: { session: { id: 's1' } }, toolName: 'bash', callId: 'c1', reason: 'why' },
    () => Promise.resolve('unavailable'),
  )
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(bridge.pending.size, 1)
  const entry = [...bridge.pending.values()][0]
  entry.resolvePhone('allowed-once')
  assert.equal(await pending, 'allowed-once')
  assert.equal(bridge.pending.size, 0)
})

test('question race keeps waiting when the local chain has no provider', async () => {
  const bridge = new Bridge({ logger: { warn() {} } }, {}, { pairingKey: randomBytes(32).toString('base64url') })
  bridge.started = true
  bridge.current = {
    configured: true,
    abort: new AbortController(),
    timers: new Set(),
    settings: { effective: { deviceId: 'abcdef123456', effectivePrefix: 'p/abcdef123456/' } },
  }
  const noProvider = Object.assign(new Error('no user-questions answerer accepted the request'), { code: 'NO_PROVIDER' })
  const request = {
    agent: { session: { id: 's2' } },
    questions: [{ id: 'q1', question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }],
  }
  const result = bridge.handleQuestion(request, () => Promise.reject(noProvider))
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(bridge.pending.size, 1)
  const entry = [...bridge.pending.values()][0]
  entry.resolvePhone({ answers: [{ id: 'q1', selected: ['Yes'] }] })
  assert.deepEqual(await result, { answers: [{ id: 'q1', selected: ['Yes'] }] })
  assert.equal(bridge.pending.size, 0)
})

test('timeline shows resolved approvals and tool failures without tool payloads', () => {
  const timeline = buildTimeline([
    { seq: 1, type: 'approval/asked', time: 1, data: { id: 'a1', toolName: 'bash', callId: 'c-approval', reason: 'escalate sandbox' } },
    { seq: 2, type: 'approval/decided', time: 2, data: { id: 'a1', outcome: 'allowed-once' } },
    { seq: 3, type: 'tool/call', time: 3, data: { turn: 1, step: 1, callId: 'c1', name: 'web_fetch', arguments: '{"secret":"SECRET_ARGS"}' } },
    { seq: 4, type: 'tool/result', time: 4, data: {
      turn: 1, step: 1,
      message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'SECRET_TOOL_RESULT' }] },
      error: { name: 'WebError', code: 'WEB_PROVIDER_ERROR', reason: 'upstream failed' },
    } },
  ])
  const approval = timeline.items.find(item => item.type === 'approval')
  assert.deepEqual(approval, {
    type: 'approval', id: 'a1', seq: 2, time: 2, toolName: 'bash', outcome: 'allowed-once', reason: 'escalate sandbox',
  })
  const process = timeline.items.find(item => item.type === 'process')
  assert.equal(process.toolCalls, 1)
  assert.equal(process.toolErrorCount, 1)
  assert.deepEqual(process.toolErrors, [{ name: 'web_fetch', code: 'WEB_PROVIDER_ERROR', reason: 'upstream failed' }])
  const serialized = JSON.stringify(timeline)
  assert.equal(serialized.includes('SECRET_ARGS'), false)
  assert.equal(serialized.includes('SECRET_TOOL_RESULT'), false)
})

test('timeline shows model retries and terminal errors, redacting AUTH diagnostics', () => {
  const timeline = buildTimeline([
    { seq: 1, type: 'assistant/attempt', time: 1, data: { turn: 1, step: 1, stream: [] } },
    { seq: 2, type: 'llm/retry', time: 2, data: {
      retryId: 'r1', turn: 1, step: 1, provider: 'p', mode: 'normal', policyKey: 'k',
      retry: 1, maxRetries: 3, delayMs: 50,
      failure: { code: 'INVALID_REQUEST', message: 'bad characters in message' },
    } },
    { seq: 3, type: 'llm/retry-started', time: 3, data: { retryId: 'r1', turn: 1, step: 1, retry: 1 } },
    { seq: 4, type: 'assistant/attempt', time: 4, data: { turn: 1, step: 1, stream: [] } },
    { seq: 5, type: 'turn/end', time: 5, data: { turn: 1, reason: { kind: 'error', error: { code: 'INVALID_REQUEST', message: 'bad characters in message' } } } },
  ])
  const retry = timeline.items.find(item => item.type === 'retry')
  assert.equal(retry.state, 'started')
  assert.equal(retry.failed, true)
  assert.equal(retry.retry, 1)
  assert.equal(retry.maxRetries, 3)
  assert.equal(retry.failure.message, 'bad characters in message')
  const error = timeline.items.find(item => item.type === 'error')
  assert.equal(error.code, 'INVALID_REQUEST')
  assert.equal(error.message, 'bad characters in message')

  const auth = buildTimeline([
    { seq: 1, type: 'turn/end', time: 1, data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', message: 'Bearer SECRET_AUTH_DIAGNOSTIC' } } } },
  ])
  const authError = auth.items.find(item => item.type === 'error')
  assert.equal(authError.code, 'AUTH')
  assert.equal(authError.message, '')
  assert.equal(JSON.stringify(auth).includes('SECRET_AUTH_DIAGNOSTIC'), false)
})

test('published index includes pending requests from sessions hidden from the phone', async () => {
  const key = randomBytes(32).toString('base64url')
  const bridge = new Bridge({
    logger: { warn() {} },
    sessionController: { async list() { return { items: [] } } },
  }, {}, { pairingKey: key, deviceId: 'abcdef123456', deviceName: 'host', config: {} })
  bridge.started = true
  const writes = []
  const runtime = {
    configured: true,
    abort: new AbortController(),
    settings: { effective: { deviceId: 'abcdef123456', deviceName: 'host', effectivePrefix: 'p/abcdef123456/' } },
    oss: {
      async putObject(objectKey, body) {
        writes.push({ key: objectKey, body })
        return { etag: 'index-etag' }
      },
    },
    publishing: false,
    publishAgain: false,
    indexHash: null,
    indexEtag: null,
    lastIndexSessionCount: 0,
    lastSyncAt: 0,
    lastError: null,
    running: true,
    sessionCache: new Map(),
    catalogsDirty: false,
  }
  bridge.current = runtime
  bridge.ensureSts = async () => {}
  bridge.syncCatalogs = async () => ({})
  bridge.pending.set('ap-hidden', {
    id: 'ap-hidden', kind: 'approval', sessionId: 'session-hidden',
    toolName: 'bash', reason: 'escalate sandbox', createdAt: Date.now(),
  })
  await bridge.publish(runtime)
  const indexWrite = writes.find(entry => entry.key.endsWith('index.json'))
  assert.ok(indexWrite)
  const published = decryptJson(key, 'index', indexWrite.body)
  assert.equal(published.sessions.length, 0)
  assert.equal(published.pending.length, 1)
  assert.equal(published.pending[0].id, 'ap-hidden')
  assert.equal(published.pending[0].sessionId, 'session-hidden')
  assert.equal(published.pending[0].toolName, 'bash')
})

test('timeline attaches files metadata without embedding file bytes', () => {
  const timeline = buildTimeline([
    { seq: 1, type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [
      { type: 'text', text: 'see file' },
      { type: 'file', attachment: { attachmentId: 'a1', name: 'report.pdf', bytes: 42, data: 'SECRET_BYTES' } },
    ] } },
  ])
  assert.deepEqual(timeline.items[0].files, [{ type: 'file', name: 'report.pdf', bytes: 42 }])
  assert.equal(JSON.stringify(timeline).includes('SECRET_BYTES'), false)
})
