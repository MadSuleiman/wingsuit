import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { normalizePrefs, defaults, elapsed, gainFactor, autoStopAt } from '../web/preferences.js'

for (const ms of [5, 10, 20]) for (const sampleRate of [44100, 48000, 96000]) {
  test('worklet converts ' + sampleRate + ' Hz to ' + ms + ' ms bounded PCM and respects mute', () => {
    const packets = []
    let capture
    runInNewContext(readFileSync(new URL('../web/worklet.js', import.meta.url), 'utf8'), {
      sampleRate, currentTime: 0,
      AudioWorkletProcessor: class { port = { postMessage: m => packets.push(new Int16Array(m.pcm)) } },
      registerProcessor(name, Class) { capture = new Class({ processorOptions: { frameMs: ms } }) }
    })
    const chunk = new Float32Array(128).fill(0.5)
    for (let i = 0; i < sampleRate; i += 128) capture.process([[chunk]])
    assert.equal(packets.length, 1000 / ms)
    assert(packets.every(p => p.length === 48 * ms && p[220] === 16384))
    capture.port.onmessage({ data: true })
    for (let i = 0; i < 50; i++) capture.process([[chunk]])
    assert.equal(packets.length, 1000 / ms)
  })
}

test('only valid browser settings are restored, gain is bounded and timers are optional', () => {
  assert.equal(defaults.profile, 'balanced')
  assert.equal(normalizePrefs({ profile: '__proto__' }).profile, 'balanced')
  assert.equal(normalizePrefs({ profile: 'low' }).profile, 'low')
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
  const fleet = new Fleet({ capabilities: h => h === 'new' ? { frameMs: 10 } : {}, onChange(){}, onReady(){},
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

test('low latency groups frames independently for two generations of older receivers', async () => {
  const { Fleet } = await import('../web/fleet.js')
  const fleet = new Fleet({ frameMs: 5, capabilities: h => ({
    current: { frameSizes: [5,10,20] }, previous: { frameMs: 10 }, legacy: {}
  })[h], onChange(){}, onReady(){}, onAudio(){},
  socket: () => ({ readyState: 1, bufferedAmount: 0, sent: [], send(b) { this.sent.push(b) }, close(){} }) })
  fleet.route(new Set(['current', 'previous', 'legacy']), false)
  const links = [...fleet.routes.values()]
  for (const link of links) { link.ws.onopen(); link.ws.onmessage({data:'ready'}) }
  assert.deepEqual(links.map(l => l.ws.sent[0]), ['start-5','start-10','start'])
  fleet.write(new Uint8Array(480).fill(99).buffer)
  fleet.mute(true)
  fleet.mute(false)
  for (let i = 1; i <= 4; i++) fleet.write(new Uint8Array(480).fill(i).buffer)
  assert.deepEqual(links.map(l => l.ws.sent.filter(b => b.byteLength).length), [5,2,1])
  assert.deepEqual(links.map(l => l.ws.sent.at(-1).byteLength), [480,960,1920])
  assert.equal(links[2].ws.sent.at(-1)[0], 1)
  assert.equal(links[2].ws.sent.at(-1)[1440], 4)
  fleet.stop()
})
