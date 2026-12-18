// Run from repository root. Same machine for synthetic capture and render clocks.
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { harness, peer } from './harness.js'
import { Fleet } from '../web/fleet.js'

const temp = mkdtempSync(join(tmpdir(), 'wingsuit-latency-'))
process.env.WINGSUIT_TEST_RENDERER = join(temp, 'render')
execFileSync('clang', ['-O2', 'test/render.c', '-framework', 'AudioToolbox', '-framework', 'CoreAudio',
  '-framework', 'CoreFoundation', '-o', process.env.WINGSUIT_TEST_RENDERER])
const worklet = readFileSync('web/worklet.js', 'utf8')
const duration = 10000
const frameMs = Number(process.argv[3] || 10)
if (![5,10,20].includes(frameMs)) throw Error('Frame size must be 5, 10 or 20 ms')
async function trial(profile) {
  const h = await harness()
  h.access.allow(peer)
  let ready, failed, capture, samples = 0, last = 0, packets = 0
  const connected = new Promise(resolve => { ready = resolve })
  const fleet = new Fleet({ frameMs, socket: url => new WebSocket(url, {origin: h.origin, rejectUnauthorized:false}),
    onChange() {}, onReady:ready, onAudio() {}, onEmpty:reason => { failed = reason } })
  try {
    fleet.route(new Set([h.host]), false)
    await connected
    // Exclude launching the separate test process from steady-state measurements.
    await sleep(250)
    const queue = []
    const clock = () => performance.timeOrigin + performance.now()
    const start = clock()
    // Apply simulated network delay *after* the sender's congestion checks.
    const ws = fleet.routes.get(h.host).ws
    const transmit = ws.send.bind(ws)
    ws.send = data => {
      if (typeof data === 'string') return transmit(data)
      const t = samples / 48
      let delay = profile === 'local' ? 0 : 17.5 + 3 * Math.sin(t / 41)
      if (profile === 'stalls' && t % 2500 < 70 && t > 100) delay += 70 - t % 2500
      last = Math.max(last, start + t + delay)
      queue.push([last, data])
      packets++
    }
    const sandbox = { sampleRate:48000, currentTime:0,
      AudioWorkletProcessor: class { port = { postMessage: m => fleet.write(m.pcm) } },
      registerProcessor(name, C) { capture = new C({processorOptions:{frameMs}}) } }
    runInNewContext(worklet, sandbox)
    const block = new Float32Array(128)
    while (clock() - start < duration + 350) {
      const now = clock()
      while ((samples+128)/48 <= Math.min(now-start, duration+300)) {
        for (let j=0;j<128;j++) block[j] = (1+Math.floor((samples+j)/480))/32768
        sandbox.currentTime = samples/48000
        samples+=128
        capture.process([[block]])
      }
      while (queue.length && queue[0][0]<=now) transmit(queue.shift()[1])
      if (failed) throw Error(failed)
      await sleep(1)
    }
    fleet.stop()
    await sleep(150)
    const markers = new Map()
    for (const row of readFileSync(join(h.dir,'rendered'),'utf8').trim().split('\n')) {
      const [n, time] = row.split(' ').map(Number)
      if (n>0 && n<=duration/10) markers.set(n, time-start-(n-1)*10)
    }
    let gaps = 0, silence = 0
    for (const [id, delay] of markers) {
      const jump = delay - markers.get(id-1)
      if (jump > 1) { gaps++; silence += jump }
    }
    const lat = [...markers.values()].sort((a,b)=>a-b)
    if (lat.length < 1) throw Error('Too few rendered markers')
    const p = f => +lat[Math.ceil(lat.length*f)-1].toFixed(1)
    console.log(JSON.stringify({profile,frameMs,packets,median:p(.5),p95:p(.95),max:p(1),missing:1000-lat.length,gaps,silenceMs:Math.round(silence)}))
  } finally { fleet.stop(); h.close() }
}
try {
  for (let i=0;i<Number(process.argv[2] || 1);i++) {
    for (const profile of ['local','wifi','stalls']) await trial(profile)
  }
} finally { rmSync(temp,{recursive:true,force:true}) }
