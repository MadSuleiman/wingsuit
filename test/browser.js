import { chromium, webkit } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { setTimeout as sleep } from 'node:timers/promises'
import { harness, peer } from './harness.js'

for (const engine of (process.env.WEBKIT_ONLY ? [webkit] : [chromium, webkit])) {
  const phone = engine === webkit
  const h = await harness()
  h.access.allow(peer)
  let browser, page
  const errors = []
  const name = engine.name()
  const shot = async state => {
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/' + name + '-' + state + '.png',
      fullPage: !state.endsWith('settings'), timeout: 20000 })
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
      const originalNow = Date.now.bind(Date)
      window.advance = 0
      Date.now = () => originalNow() + window.advance
      window.requests = 0
      window.stops = 0
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        getSupportedConstraints: () => ({ noiseSuppression: true, echoCancellation: true, autoGainControl: true }),
        enumerateDevices: async () => [{ label: 'USB microphone', kind: 'audioinput', deviceId: 'test-input' }],
        getUserMedia: async ({ audio }) => {
        window.constraints = audio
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
    await page.waitForSelector('#start:enabled')
    const ids = await page.locator('[id]').evaluateAll(nodes => nodes.map(n => n.id))
    assert.equal(new Set(ids).size, ids.length, 'all element IDs must be unique')
    await page.evaluate(() => localStorage.setItem('micrelay.session', 'legacy'))
    await page.reload()
    await page.waitForSelector('#start:enabled')
    assert.equal(await page.evaluate(() => localStorage.getItem('micrelay.session')), null)
    assert.equal(await page.evaluate(() => window.requests), 0)
    assert.equal(await page.locator('#code').count(), 0)
    assert(await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px Bricolage') }))
    await shot('idle')
    if (phone) {
      await press('#choose')
      await page.waitForSelector('#macs')
      await press('#applyMacs')
    }
    assert.equal(h.stats.launches, 0)
    await press('#skydive')
    await page.waitForFunction(() => document.querySelector('#launchNotice').textContent.includes('Skydive is running'))
    assert.equal(h.stats.launches, 1)
    assert.equal(await page.evaluate(() => window.requests), 0)
    assert.equal(h.stats.opened, 0)
    assert(await page.isDisabled('#skydive'))
    await page.waitForSelector('#skydive:enabled')
    await sleep(50)
    if (phone) {
      await page.setViewportSize({ width: 320, height: 568 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await shot('small')
      await page.setViewportSize({ width: 390, height: 844 })
    }
    await press('#settings')
    await page.waitForSelector('dialog[open]')
    assert(await page.isChecked('[name=profile][value=balanced]'))
    await shot('settings')
    await press('#profiles label:has(input[value=eco])')
    await press('.theme label:has(input[value=dark])')
    await page.waitForSelector('html[data-theme=dark]')
    await press('#noiseSuppression')
    await press('#startMuted')
    await page.selectOption('#limit', '5')
    await shot('dark-settings')
    await press('#done')
    await page.selectOption('#input', 'test-input')
    await page.evaluate(() => {
      const range = document.querySelector('#gain')
      range.value = '6'
      range.dispatchEvent(new Event('input'))
    })
    await page.reload()
    await page.waitForSelector('#start:enabled')
    await page.waitForFunction(() => document.querySelector('#input').value === 'test-input')
    assert.equal(await page.textContent('#gainValue'), '+6 dB')
    assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
    assert.equal(await page.isChecked('#noiseSuppression'), false)
    assert.equal(await page.isChecked('#startMuted'), true)
    assert(await page.isChecked('[name=profile][value=eco]'))
    assert.equal(await page.inputValue('#limit'), '5')
    await shot('dark')
    await press('#fly')
    await page.waitForSelector('[data-state=muted]')
    await page.waitForFunction(() => document.querySelector('#launchNotice').textContent.includes('Skydive is running'))
    assert.equal(h.stats.launches, 2)
    assert.equal(h.stats.firstLaunchPackets, undefined, 'muted start never asks Skydive to listen')
    assert.equal(await page.locator('#voiceOn, #voiceOff').count(), 0)
    assert.equal(h.stats.packets, 0)
    assert.equal(h.stats.frameMs, 20)
    await press('#settings')
    await press('#profiles label:has(input[value=low])')
    assert.match(await page.textContent('#profileNote'), /next start/)
    await press('#done')
    const constraints = await page.evaluate(() => window.constraints)
    assert.equal(constraints.noiseSuppression, false)
    assert.equal(constraints.deviceId.exact, 'test-input')
    await press('#mute')
    await page.waitForSelector('[data-state=live]')
    await sleep(650)
    assert(h.stats.nonzero > 5)
    assert.equal(h.stats.frameMs, 20)
    assert(h.stats.maxSample > 15000 && h.stats.maxSample < 17000, 'applied +6 dB gain')
    await page.waitForSelector('#skyStatus:enabled')
    const checks = h.stats.status
    await press('#skyStatus')
    await page.waitForFunction(() => document.querySelector('#launchNotice').textContent.includes('⌘D'))
    assert(h.stats.status > checks)
    assert.equal(h.stats.launches, 2, 'a status check cannot open Skydive')
    await page.waitForSelector('#skyStatus:enabled')
    await shot('dark-live')
    if (!phone) {
      for (const width of [320, 376, 390, 779, 780, 820, 900, 1024, 1140]) {
        await page.setViewportSize({ width, height: 840 })
        await page.waitForFunction(() => (document.querySelector('#choose').offsetWidth > 0) === (innerWidth < 780))
        const fits = await page.evaluate(() => {
          const bar = document.querySelector('.skybuttons')
          return document.documentElement.scrollWidth <= innerWidth && bar.scrollWidth <= bar.clientWidth + 1
        })
        assert(fits, 'Skydive controls must fit at ' + width + 'px')
      }
    }
    await page.evaluate(() => {
      const range = document.querySelector('#gain')
      range.value = '-6'
      range.dispatchEvent(new Event('input'))
    })
    await sleep(160)
    assert(h.stats.lastSample > 3800 && h.stats.lastSample < 4500, 'adjusted live input gain')

    await page.evaluate(() => { window.advance += 301000 })
    await page.waitForSelector('[data-state=idle]')
    assert.match(await page.textContent('#notice'), /auto-stop/)
    await press('#settings')
    await press('#defaults')
    await press('#done')
    assert.equal(await page.textContent('#gainValue'), '0 dB')
    assert.equal(await page.isChecked('#startMuted'), false)
    await page.reload()
    await page.waitForSelector('#start:enabled')
    await page.evaluate(() => { window.deny = true })
    await press('#fly')
    await page.waitForSelector('#notice')
    assert.match(await page.textContent('#notice'), /Allow microphone/)
    assert.equal(h.stats.launches, 2, 'permission denial must not start Skydive')
    await page.evaluate(() => { window.deny = false })
    await sleep(400)
    await press('#start')
    await page.waitForSelector('[data-state=live]')
    await sleep(1100)
    assert(h.stats.nonzero >= 10, 'expected PCM from the browser')
    await shot('live')
    await press('#performance summary')
    await page.waitForFunction(() => document.querySelector('#latency').textContent.includes('RTT'))
    assert.match(await page.textContent('#metrics'), /18 \/ 30 ms/)
    assert.match(await page.textContent('#metrics'), /10 ms frames/)
    await shot('diagnostics')
    await press('#performance summary')
    const prior = h.stats.packets
    await press('#skydive')
    await page.waitForFunction(() => document.querySelector('#launchNotice').textContent.includes('Skydive is running'))
    await sleep(180)
    assert.equal(h.stats.launches, 3)
    assert(h.stats.packets > prior)
    await page.waitForSelector('#skydive:enabled')
    await sleep(50)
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
    assert.equal(h.stats.closed, 2)
    assert.equal(await page.evaluate(() => window.stops), 1)
    await press('#start')
    await page.waitForSelector('[data-state=live]')
    await press('#stop')
    await sleep(400)
    h.options.controls = true
    h.options.panel = 'weekly-86'
    await page.reload()
    await page.waitForFunction(() => document.querySelector('#fly').textContent.includes('Voice'))
    await press('#fly')
    const resume = 'button[data-action=resume]'
    await page.waitForSelector(resume + ':enabled')
    assert.match(await page.textContent('#voicePanels'), /86% weekly usage/)
    assert.equal(h.stats['control-voice'], undefined, 'never automatically dismiss a pause')
    assert.equal(h.stats['control-resume'], undefined)
    await shot('paused')
    await press('#mute')
    assert(await page.isDisabled(resume))
    await press('#mute')
    await page.waitForSelector(resume + ':enabled')
    await press(resume)
    await page.waitForSelector('button[data-action=mute-voice]:enabled')
    assert.equal(h.stats['control-resume'], 1)
    await press('[data-action=mute-voice]')
    await page.waitForSelector('[data-action=enable-voice]:enabled')
    assert.equal(h.stats['control-mute'], 1)
    for (const [panel, label] of [
      ['weekly-left-50', '50% of weekly limit left'],
      ['hourly-left-12', '12% of 5-hour limit left'],
      ['usage-pause', 'Skydive paused']
    ]) {
      h.options.panel = panel
      await page.waitForSelector('#skyStatus:enabled')
      await press('#skyStatus')
      await page.waitForSelector('[data-action=continue]:enabled')
      assert((await page.textContent('#voicePanels')).includes(label))
      if (panel === 'usage-pause') assert.doesNotMatch(await page.textContent('#voicePanels'), /%/)
      assert(await page.isEnabled(resume))
      assert.equal(h.stats['control-continue'], undefined)
    }
    h.options.panel = 'hourly-59'
    await press('#skyStatus')
    await page.waitForSelector('[data-action=continue]:enabled')
    assert.match(await page.textContent('#voicePanels'), /59% 5-hour/)
    await press('[data-action=continue]')
    await page.waitForSelector('[data-action=enable-voice]:enabled')
    assert.equal(h.stats['control-continue'], 1)
    h.access.revoke(peer)
    await page.waitForSelector('#retry')
    assert.equal(await page.evaluate(() => window.stops), 1)
    await page.waitForSelector('#connection:not(.online)')
    assert.equal(await page.isVisible('#start'), false)
    assert.deepEqual(errors, [])
    console.log(name, 'device access, settings, timers, permission denial, live stream, mute, stop and revoke passed.', h.stats)
  } catch (err) {
    if (page) console.error(await page.evaluate(() => [window.requests,window.stops,window.deny]),errors, await page.locator('body').innerText().catch(() => ''))
    throw err
  } finally {
    await browser?.close()
    h.close()
  }
}
