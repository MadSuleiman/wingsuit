// Three independent TLS listeners, each with its own server, access file and
// fake native sink. Chromium resolves the reserved .localhost names to loopback.
import { chromium, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { harness, peer } from './harness.js'

for (const engine of (process.env.WEBKIT_ONLY ? [webkit] : [chromium, webkit])) {
  await checkDashboard(engine)
}

async function checkDashboard(engine) {
  const phone = engine === webkit
  // WebKit uses three different loopback ports for the same cross-origin tests.
  const macs = await Promise.all(['studio-mini', 'macbook-air', 'office-mac'].map(n =>
    harness(phone ? '127.0.0.1' : n + '.localhost')))
  const [a, b, c] = macs
  const stats = () => macs.map(m => m.stats.packets)
  const waitUntil = async (check, label) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return
      await sleep(50)
    }
    throw Error(label)
  }
  let browser, page
  try {
    for (const mac of macs) {
      mac.access.allow(peer)
      mac.options.linked = mac === a ? [b.host, c.host] : [a.host]
    }
    browser = await engine.launch({ headless: true, ...(!phone && process.env.USE_CHROME && { channel: 'chrome' }) })
    page = await browser.newPage({ ignoreHTTPSErrors: true,
      ...(phone ? { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } }
        : { viewport: { width: 1120, height: 810 } }) })
    const press = selector => phone ? page.tap(selector) : page.click(selector)
    const showMacs = async () => { if (phone) await press('#choose') }
    const hideMacs = async () => { if (phone) await press('#applyMacs') }
    const all = async () => {
      await showMacs()
      await press('#all')
      await hideMacs()
    }
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', m => { if (m.type() === 'error') console.error(m.text()) })
    page.setDefaultTimeout(6500)
    const shot = async state => {
      if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + (phone ? '/mobile-fleet-' : '/fleet-') + state + '.png' })
    }
    await page.addInitScript(() => {
      window.captures = 0
      window.releases = 0
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        enumerateDevices: async () => [{ label: 'Desk microphone', kind: 'audioinput', deviceId: 'desk' }],
        getUserMedia: async () => {
          window.captures++
          const track = { enabled: true, stop() { window.releases++ } }
          return { getAudioTracks: () => [track], getTracks: () => [track] }
        }
      } })
      AudioContext.prototype.createMediaStreamSource = function () {
        const signal = this.createConstantSource()
        signal.offset.value = .1
        signal.start()
        return signal
      }
    })
    await page.goto(a.origin)
    await page.waitForFunction(() => document.querySelectorAll('[data-route=idle]').length === 3)
    await all()
    await shot('ready')
    await press('#fly')
    await waitUntil(() => macs.every(m => m.stats.launches === 1 && m.stats.nonzero > 35), 'combined launch and three simultaneous streams')
    for (const mac of macs) assert(mac.stats.firstLaunchPackets >= 1)
    assert.equal(await page.evaluate(() => window.captures), 1)
    await page.waitForFunction(() => document.querySelector('#launchNotice').textContent.split('Skydive is running.').length === 4)
    assert.equal((await page.textContent('#launchNotice')).split('⌘D').length, 2, 'one manual Voice hint across Macs')
    await shot('three')
    await page.selectOption('#input', 'desk')
    await page.waitForFunction(() => window.captures === 2 && window.releases === 1)
    assert(macs.every(m => m.stats.opened === 1))
    await press('#mute')
    await waitUntil(() => macs.every(m => m.stats.flushed === 1), 'global mute')
    const counts = stats()
    await sleep(240)
    assert.deepEqual(stats(), counts)
    await press('#mute')
    await waitUntil(() => stats().every((n,i) => n > counts[i]), 'resume all')
    await showMacs()
    if (phone) await press('.receiver:nth-child(2) button')
    else await page.getByRole('button', { name: 'Only macbook-air' }).click()
    await waitUntil(() => !a.server.active && b.server.active && !c.server.active, 'route to laptop only')
    const one = stats()
    await sleep(300)
    assert.equal(a.stats.packets, one[0])
    assert.equal(c.stats.packets, one[2])
    assert(b.stats.packets > one[1])
    await all()
    await waitUntil(() => macs.every(m => m.server.active), 'return to all')
    await page.waitForSelector('#skyStatus:enabled')
    const checks = macs.map(m => m.stats.status)
    await press('#skyStatus')
    await waitUntil(() => macs.every((m, i) => m.stats.status > checks[i]), 'check status on all')
    assert(macs.every(m => m.stats.launches === 1), 'checking status never relaunches Skydive')
    await page.waitForSelector('#quit:enabled')
    await press('#quit')
    const deciding = stats()
    await waitUntil(() => stats().every((n,i) => n > deciding[i] + 3), 'audio continues during quit confirmation')
    await press('#cancelQuit')
    assert(macs.every(m => !m.stats.close))
    await press('#quit')
    await press('#confirmQuit')
    await waitUntil(() => macs.every(m => m.stats.close === 1), 'close all')
    assert(macs.every(m => m.server.active))
    c.access.revoke(peer)
    await waitUntil(() => !c.server.active, 'revoked Mac released')
    await page.waitForSelector('[data-route=failed]', { state: 'attached' })
    const partial = stats()
    await waitUntil(() => a.stats.packets > partial[0] + 10 && b.stats.packets > partial[1] + 10, 'other Macs keep receiving audio')
    assert.equal(c.stats.packets, partial[2])
    assert.equal(await page.textContent('#host'), '2 Macs')
    assert.equal(await page.isChecked('.receiver:nth-child(3) input'), false)
    c.access.allow(peer)
    await showMacs()
    await press('#refresh')
    await page.waitForSelector('.receiver:nth-child(3)[data-route=idle]')
    await sleep(300)
    assert.equal(c.stats.packets, partial[2], 'refresh must not restore a dropped stream')
    await press('.receiver:nth-child(3) input')
    await hideMacs()
    await waitUntil(() => c.stats.packets > partial[2], 'explicit rejoin')
    assert.equal(c.stats.launches, 1, 'rejoining never reopens Skydive')
    await press('#stop')
    await waitUntil(() => macs.every(m => !m.server.active), 'all sockets released')
    assert.equal(await page.evaluate(() => window.releases), 2)
    assert.deepEqual(errors, [])
    console.log(engine.name(), 'Three HTTPS receivers verified: one capture, parallel delivery, input swap, mute, solo, Skydive controls, revocation isolation, explicit rejoin and stop.')
  } catch (err) {
    if (page) console.log(await page.locator('body').innerText().catch(() => ''), stats())
    throw err
  } finally {
    await browser?.close()
    for (const mac of macs) mac.close()
  }
}
