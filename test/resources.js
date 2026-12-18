// Run with an idle BlackHole 2ch device. Only synthetic silence may reach it.
import { harness, peer } from './harness.js'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

if (!process.argv.includes('--silence')) throw Error('Pass --silence to open BlackHole for testing')

function sample(roots) {
  const table = execFileSync('/bin/ps', ['-axo','pid=,ppid=,time=,rss='], { encoding: 'utf8' })
    .trim().split('\n').map(line => line.trim().split(/\s+/))
  return roots.map(pid => {
    const ids = new Set([String(pid)])
    let count
    do {
      count = ids.size
      for (const [id, parent] of table) if (ids.has(parent)) ids.add(id)
    } while (ids.size !== count)
    const rows = table.filter(([id]) => ids.has(id))
    return { ids: rows.map(row => row[0]).sort(),
      time: rows.reduce((a,r) => a + r[2].split(':').reduce((x,y) => x*60 + Number(y),0),0),
      rss: rows.reduce((a,r) => a + Number(r[3]),0)/1024 }
  })
}

const rates = { eco: 50, balanced: 100, low: 200 }
const order = Object.keys(rates)
for (let round = 0; round < 3; round++) {
  for (const profile of order) {
    const h = await harness('127.0.0.1', true)
    h.access.allow(peer)
    let server, browser
    try {
      server = await chromium.launchServer({ channel: 'chrome', headless: true })
      browser = await chromium.connect(server.wsEndpoint())
      const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: {width:390,height:844}, isMobile:true, hasTouch:true })
      page.setDefaultTimeout(8000)
      await page.addInitScript(() => {
        Object.defineProperty(navigator,'mediaDevices',{value:{
          enumerateDevices:async()=>[], getSupportedConstraints:()=>({}),
          getUserMedia:async()=>{const track={stop(){}};return {getTracks:()=>[track],getAudioTracks:()=>[track]}}
        }})
        AudioContext.prototype.createMediaStreamSource = function() {
          const src = this.createConstantSource()
          src.offset.value = 0
          src.start()
          return src
        }
        window.framesSent = 0
        const send = WebSocket.prototype.send
        WebSocket.prototype.send = function(d) {
          if (d instanceof ArrayBuffer) window.framesSent++
          return send.call(this,d)
        }
      })
      await page.goto(h.origin)
      await page.tap('#settings')
      await page.tap('#profiles label:has(input[value=' + profile + '])')
      await page.tap('#done')
      await page.tap('#start:enabled')
      await page.waitForSelector('[data-state=live]')
      await sleep(2500)
      const ids = [server.process().pid,h.pid]
      const start = performance.now(), a = sample(ids)
      const n0 = await page.evaluate(()=>window.framesSent), b0 = h.traffic()
      await sleep(8000)
      const b = sample(ids), elapsed = (performance.now()-start)/1000
      const fps = ((await page.evaluate(()=>window.framesSent))-n0)/elapsed
      const kbps = (h.traffic()-b0)*8/elapsed/1000
      assert(Math.abs(fps-rates[profile]) < 4, 'Unexpected frame rate ' + fps)
      assert(b[1].ids.length >= 2 && kbps > 740)
      const usage = b.map((row,i) => {
        assert.deepEqual(row.ids,a[i].ids)
        return {cpu:+((row.time-a[i].time)*100/elapsed).toFixed(2),rss:+row.rss.toFixed(1)}
      })
      const session = await page.context().newCDPSession(page)
      await session.send('HeapProfiler.collectGarbage')
      const heap = await session.send('Runtime.getHeapUsage')
      console.log(JSON.stringify({profile,round:round+1,heap:heap.usedSize,kbps:+kbps.toFixed(1),fps:+fps.toFixed(1),
        sender:usage[0], receiver:usage[1],metrics:await page.textContent('#metrics')}))
      await page.tap('#stop')
      await sleep(300)
    } finally {
      await browser?.close()
      await server?.close()
      h.close()
    }
  }
  order.push(order.shift())
}
