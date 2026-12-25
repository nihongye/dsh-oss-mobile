process.env.DSH_HOME = '/tmp/dsh-oss-mobile-test-home'
import test from 'node:test'
import assert from 'node:assert/strict'

let definition = null
globalThis.window = {
  __ModuleLoader__: {
    load(value) { definition = value },
  },
}
await import('../client.js')
assert.equal(definition.id, 'dsh-oss-mobile')
const loadModule = () => definition.factory((name) => {
  assert.equal(name, 'react')
  return {
    createElement() { return {} },
    useState() { return [null, () => {}] },
    useEffect() {},
    useRef() { return { current: null } },
    useCallback(fn) { return fn },
  }
})

async function runResolutionTest(interaction, resolution) {
  const pending = new Map([[interaction.sessionId, interaction]])
  const observable = {
    getSnapshot: () => pending,
    subscribe: () => () => {},
  }
  const cleanups = []
  const services = {
    slots: { inject() { return () => {} }, register() { return () => {} } },
    locale: { register() { return () => {} }, bind() { return (key) => key } },
    uiSession: { pendingInteractions: observable },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => { cleanup?.() }
    },
    on() { return () => {} },
  }
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/dsh-oss-mobile\/api\/resolutions\?since=/)
    return {
      ok: true,
      json: async () => ({ items: [resolution], nextSeq: resolution.seq }),
    }
  }
  loadModule().apply(services)
  await new Promise(resolve => setTimeout(resolve, 40))
  for (const cleanup of cleanups) cleanup()
}

test('client plugin settles a pending question when a phone resolution arrives', async () => {
  const answer = { answers: [{ id: 'q1', selected: ['选项甲'] }] }
  const interaction = {
    kind: 'question', sessionId: 's1', callId: 'call-1', questions: [{ id: 'q1' }],
    answer: async (value) => { interaction.answered = value },
  }
  await runResolutionTest(interaction, {
    seq: 1, kind: 'question', sessionId: 's1', callId: 'call-1', questionIds: ['q1'], answer,
  })
  assert.deepEqual(interaction.answered, answer)
})

test('client plugin settles a pending approval when a phone approval arrives', async () => {
  const interaction = {
    kind: 'approval', sessionId: 's1', callId: 'call-2', toolName: 'bash',
    answer: async (value) => { interaction.answered = value },
  }
  await runResolutionTest(interaction, {
    seq: 2, kind: 'approval', sessionId: 's1', callId: 'call-2', toolName: 'bash', outcome: 'allowed-once',
  })
  assert.equal(interaction.answered, 'allowed-once')
})

test('client plugin ignores a resolution for a different call id', async () => {
  const interaction = {
    kind: 'approval', sessionId: 's1', callId: 'call-3', toolName: 'bash',
    answer: async (value) => { interaction.answered = value },
  }
  await runResolutionTest(interaction, {
    seq: 3, kind: 'approval', sessionId: 's1', callId: 'other-call', toolName: 'bash', outcome: 'rejected',
  })
  assert.equal(interaction.answered, undefined)
})
