import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { normalizePrefs, defaults, elapsed, gainFactor, autoStopAt } from '../web/preferences.js'

for (const sampleRate of [44100, 48000, 96000]) {
  test('worklet converts ' + sampleRate + ' Hz to 10 ms bounded PCM and respects mute', () => {
    const packets = []
    let capture
    runInNewContext(readFileSync(new URL('../web/worklet.js', import.meta.url), 'utf8'), {
      sampleRate, currentTime: 0,
      AudioWorkletProcessor: class { port = { postMessage: m => packets.push(new Int16Array(m.pcm)) } },
      registerProcessor(name, Class) { capture = new Class() }
    })
    const chunk = new Float32Array(128).fill(0.5)
    for (let i = 0; i < sampleRate; i += 128) capture.process([[chunk]])
    assert.equal(packets.length, 100)
    assert(packets.every(p => p.length === 480 && p[450] === 16384))
    capture.port.onmessage({ data: true })
    for (let i = 0; i < 50; i++) capture.process([[chunk]])
    assert.equal(packets.length, 100)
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

test('mixed receiver sizes isolate congestion and clear partial frames on mute', async () => {
  const { Fleet } = await import('../web/fleet.js')
  const fleet = new Fleet({ fast: h => h === 'new', onChange(){}, onReady(){},
    socket: () => ({ readyState: 1, bufferedAmount: 0, sent: [], send(b) { this.sent.push(b) }, close(){} }) })
  fleet.route(new Set(['old', 'new']),false)
  const [old, current] = [...fleet.routes.values()]
  for (const link of [old,current]) { link.ws.onopen(); link.ws.onmessage({data:'ready'}) }
  assert.equal(old.ws.sent[0],'start')
  assert.equal(current.ws.sent[0],'start-10')
  fleet.write(new Uint8Array(960).fill(1).buffer)
  fleet.mute(true)
  fleet.mute(false)
  old.ws.bufferedAmount = 3840
  fleet.write(new ArrayBuffer(960))
  old.ws.bufferedAmount = 0
  for (const n of [2,3]) fleet.write(new Uint8Array(960).fill(n).buffer)
  assert.equal(old.skipped, 10)
  assert.equal(current.skipped, 0)
  assert.equal(current.ws.sent.filter(x => x.byteLength === 960).length,4)
  const combined = old.ws.sent.at(-1)
  assert.equal(combined.length,1920)
  assert.equal(combined[0],2)
  assert.equal(combined[960],3)
  fleet.stop()
})
