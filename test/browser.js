import { chromium, webkit } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { setTimeout as sleep } from 'node:timers/promises'
import { harness, peer } from './harness.js'

for (const engine of (process.env.WEBKIT_ONLY ? [webkit] : [chromium, webkit])) {
  const phone = engine === webkit
  const h = await harness()
  h.access.allow(peer)
  const code = h.access.issue(peer)
  let browser, page
  const errors = []
  const name = engine.name()
  const shot = async state => {
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + name + '-' + state + '.png', fullPage: true, timeout: 20000 })
  }
  try {
    browser = await engine.launch({ headless: true, ...(!phone && process.env.USE_CHROME ? { channel: 'chrome' } : {}) })
    page = await browser.newPage({
      ignoreHTTPSErrors: true,
      viewport: phone ? { width: 390, height: 844 } : { width: 1140, height: 840 },
      ...(phone ? { isMobile: true, hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' } : {})
    })
    page.setDefaultTimeout(8000)
    const press = selector => phone ? page.tap(selector) : page.click(selector)
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' || process.env.DEBUG_BROWSER) console.log(m.text()) })
    // No real microphone permission. Use a constant test signal, leaving
    // the page's actual AudioWorklet, framing, TLS and WebSocket in place.
    await page.addInitScript(() => {
      window.requests = 0
      window.stops = 0
      Object.defineProperty(navigator, 'mediaDevices', { value: { enumerateDevices: async () => [], getUserMedia: async () => {
        window.requests++
        if (window.deny) throw new DOMException('Not allowed', 'NotAllowedError')
        const track = { enabled: true, stop() { window.stops++ } }
        return { getAudioTracks: () => [track], getTracks: () => [track] }
      } } })
      AudioContext.prototype.createMediaStreamSource = function () {
        const source = this.createConstantSource()
        source.offset.value = 0.25
        source.start()
        return source
      }
    })
    await page.goto(h.origin)
    await page.locator('#code').waitFor()
    await shot('pair')
    await page.fill('#code', code)
    await press('[type=submit]')
    await page.waitForSelector('#start')
    await page.reload()
    await page.waitForSelector('#start')
    assert.equal(await page.evaluate(() => window.requests), 0)
    await shot('idle')
    await page.evaluate(() => { window.deny = true })
    await press('#start')
    await page.waitForSelector('#notice')
    assert.match(await page.textContent('#notice'), /Allow microphone/)
    await page.evaluate(() => { window.deny = false })
    await sleep(400)
    await press('#start')
    await page.waitForSelector('[data-state=live]')
    await sleep(1100)
    assert(h.stats.nonzero >= 10, 'expected PCM from the browser')
    await shot('live')
    await press('#mute')
    await page.waitForSelector('[data-state=muted]')
    await sleep(180)
    const count = h.stats.packets
    await sleep(300)
    assert.equal(h.stats.packets, count)
    assert.equal(h.stats.flushed, 1)
    await shot('muted')
    await press('#mute')
    await sleep(400)
    assert(h.stats.packets > count)
    await press('#stop')
    await sleep(500)
    assert.equal(h.stats.closed, 1)
    assert.equal(await page.evaluate(() => window.stops), 1)
    await press('#start')
    await page.waitForSelector('[data-state=live]')
    h.access.revoke(peer)
    await page.waitForSelector('#code')
    assert.equal(await page.evaluate(() => window.stops), 2)
    assert.deepEqual(errors, [])
    console.log(name, 'pair, reload, permission denial, streaming, mute, stop and revoke passed.', h.stats)
  } catch (err) {
    if (page) console.error(await page.evaluate(() => [window.requests,window.stops,window.deny]),errors, await page.locator('body').innerText().catch(() => ''))
    throw err
  } finally {
    await browser?.close()
    h.close()
  }
}
