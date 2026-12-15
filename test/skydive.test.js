import test from 'node:test'
import assert from 'node:assert/strict'
import { startSkydive, showSkydive, controlSkydive } from '../lib/skydive.js'

function simulate(...states) {
  const calls = []
  return {
    calls,
    start(valid = () => true) {
      return startSkydive(valid, async () => calls.push('open'), async action => {
        calls.push(action)
        return states.shift() || 'unknown'
      }, async () => {})
    }
  }
}

test('a cold launch can require a second open before the mic button appears', async () => {
  const s = simulate('closed', 'background', 'idle', 'listening')
  assert.equal(await s.start(), 'listening')
  assert.deepEqual(s.calls, ['status','open','status','open','status','listen'])
})

test('open only retries a cold background launch without requesting voice', async () => {
  const actions = []
  const states = ['closed', 'background']
  const state = await showSkydive({
    openOnly: true, open: async () => actions.push('open'), pause: async () => {},
    control: async action => { actions.push(action); return states.shift() }
  })
  assert.equal(state, 'opened')
  assert.deepEqual(actions, ['status', 'open', 'status', 'open'])
})

test('a live voice session is left on and a stopped stream cannot enable voice', async () => {
  const s = simulate('listening')
  assert.equal(await s.start(), 'listening')
  assert.deepEqual(s.calls, ['status'])
  const inactive = simulate('idle')
  assert.equal(await inactive.start(() => false), 'cancelled')
  assert.deepEqual(inactive.calls, [])
  const interrupted = simulate('background', 'idle')
  assert.equal(await interrupted.start(() => interrupted.calls.length < 3), 'cancelled')
  assert(!interrupted.calls.includes('listen'))
})

test('unknown or untrusted voice state never causes a blind toggle', async () => {
  for (const state of ['unknown', 'permission', 'background']) {
    const s = simulate(state, state, state, state, state)
    assert.equal(await s.start(), state)
    assert(!s.calls.includes('listen'))
    assert(!s.calls.includes('voice'))
  }
  await assert.rejects(controlSkydive('unrecognized'))
})
