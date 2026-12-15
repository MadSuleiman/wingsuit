import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { normalizePrefs, defaults, elapsed, gainFactor, autoStopAt } from '../web/preferences.js'

for (const sampleRate of [44100, 48000, 96000]) {
  test('worklet converts ' + sampleRate + ' Hz to 20 ms bounded PCM and respects mute', () => {
    const packets = []
    let capture
    runInNewContext(readFileSync(new URL('../web/worklet.js', import.meta.url), 'utf8'), {
      sampleRate, currentTime: 0,
      AudioWorkletProcessor: class { port = { postMessage: m => packets.push(new Int16Array(m.pcm)) } },
      registerProcessor(name, Class) { capture = new Class() }
    })
    const chunk = new Float32Array(128).fill(0.5)
    for (let i = 0; i < sampleRate; i += 128) capture.process([[chunk]])
    assert.equal(packets.length, 50)
    assert(packets.every(p => p.length === 960 && p[900] === 16384))
    capture.port.onmessage({ data: true })
    for (let i = 0; i < 50; i++) capture.process([[chunk]])
    assert.equal(packets.length, 50)
  })
}

test('only valid browser settings are restored, gain is bounded and timers are optional', () => {
  assert.deepEqual(normalizePrefs(null), defaults)
  const restored = normalizePrefs({ theme: 'forest', gain: 35, startMuted: true,
    limit: -1, wake: 'false', noiseSuppression: false, session: 'old' })
  assert.deepEqual(restored, { ...defaults, gain: 12, startMuted: true, noiseSuppression: false })
  assert.equal(normalizePrefs({ gain: -500 }).gain, -12)
  assert.equal(gainFactor(0), 1)
  assert(Math.abs(gainFactor(6) - 2) < .01)
  assert.equal(autoStopAt(6000, 0), Infinity)
  assert.equal(autoStopAt(6000, 5), 306000)
  assert.equal(elapsed(60123), '01:00')
})
