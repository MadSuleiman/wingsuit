import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { startSkydive, showSkydive, controlSkydive } from '../lib/skydive.js'

function simulate(...states) {
  const calls = []
  return {
    calls,
    start(valid = () => true) {
      return startSkydive(valid, async () => calls.push('open'), async action => {
        calls.push(action)
        return states.shift() || 'running'
      }, async () => {})
    }
  }
}

test('cold start retries the background launcher without toggling Voice', async () => {
  const s = simulate('closed', 'background', 'running')
  assert.equal(await s.start(), 'running')
  assert.deepEqual(s.calls, ['status','open','status','open','status'])
})

test('a cancelled launch never issues an open or a retry after cancellation', async () => {
  const inactive = simulate('running')
  assert.equal(await inactive.start(() => false), 'cancelled')
  assert.deepEqual(inactive.calls, [])
  const interrupted = simulate('closed', 'background')
  assert.equal(await interrupted.start(() => interrupted.calls.length < 3), 'cancelled')
  assert.deepEqual(interrupted.calls, ['status', 'open', 'status'])
})

test('a running app and active BlackHole capture are distinct statuses', async () => {
  for (const state of ['running', 'input', 'blackhole', 'closed']) {
    const calls = []
    const result = await showSkydive({
      open: async () => calls.push('open'), pause: async () => {},
      control: async action => { calls.push(action); return state }
    })
    assert.equal(result, state)
    assert.deepEqual(calls, ['status', 'open', 'status'])
  }
})

test('the native interface only accepts status and normal quit', async () => {
  const calls = []
  const execute = async (helper, args) => {
    assert(helper.endsWith('/skydive-control'))
    calls.push(args)
    return { stdout: args[0] === 'status' ? 'running\n' : 'closed\n' }
  }
  for (const action of ['authorize', 'access', 'voice', 'listen', 'voice-off', 'open', 'unrecognized']) {
    await assert.rejects(controlSkydive(action, execute), /Invalid action/)
  }
  assert.equal(await controlSkydive('status', execute), 'running')
  assert.equal(await controlSkydive('close', execute), 'closed')
  assert.deepEqual(calls, [['status'], ['close']])
  await assert.rejects(controlSkydive('status', async () => ({ stdout: 'listening' })), /Unknown Skydive/)
})

test('Wingsuit contains no Accessibility permission prompt or synthetic input path', () => {
  for (const file of ['skydive.m', 'build.sh', 'cli.js', 'lib/skydive.js', 'web/app.js', 'web/index.html']) {
    const src = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /AXIsProcessTrusted|AXUIElement|AXTrustedCheck|CGEventPost|NSAccessibilityUsageDescription|wingsuit permissions|Wingsuit Controls\.app|osascript/)
  }
})
