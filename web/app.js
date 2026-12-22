import { Fleet, request } from './fleet.js'
import { profiles, defaults, filters, loadPrefs, savePrefs, gainFactor, autoStopAt, elapsed } from './preferences.js'

const el = id => document.getElementById(id)
const device = location.hostname === '127.0.0.1' ? 'Local Mac' : location.hostname.split('.')[0]
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const prefs = loadPrefs()
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)')
const supported = navigator.mediaDevices?.getSupportedConstraints?.()
const canvas = document.querySelector('canvas')
const context = canvas.getContext('2d')
const levels = Array(30).fill(0)
let session = null, online = false, palette
const home = location.host
const macName = host => host === home ? device : host.split('.')[0]
const compact = matchMedia('(max-width: 779px)')
const rows = new Map()
const selected = new Set([home])
const tasks = new Map()
const skyResults = new Map()
const panels = new Map()
const enhanced = new Set()
const receivers = new Map()
const watching = new Map()
let checking = false
const channels = document.querySelector('.channels')
const macPanel = el('macs')
function layout() {
  if (el('picker').open) el('picker').close()
  el(compact.matches ? 'mobileInput' : 'inputSlot').append(channels)
  el(compact.matches ? 'mobileMacs' : 'macSlot').append(macPanel)
}
layout()
compact.addEventListener('change', layout)
el('choose').onclick = () => el('picker').showModal()
el('applyMacs').onclick = () => el('picker').close()
el('setup').onclick = () => el('instructions').showModal()
el('closeHelp').onclick = () => el('instructions').close()
el('homeName').textContent = device
el('otherCommands').textContent = 'wingsuit allow SENDER\nwingsuit link ' + device + '\nwingsuit start'

function setStatus(host, state, reason) {
  const row = rows.get(host)
  if (!row) return
  row.item.dataset.route = state
  row.state.textContent = reason || ({
    connecting: 'Connecting…', connected: 'Waiting for audio', live: 'Receiving audio',
    muted: 'Muted', idle: 'Ready', busy: 'Busy', failed: 'Unavailable', checking: 'Checking…'
  })[state]
  if (state === 'failed') message(macName(host) + ' · ' + row.state.textContent)
}

function targetLabel(hosts) {
  if (hosts.size === 1) return macName([...hosts][0])
  return hosts.size + ' Macs'
}

function diagnostics() {
  const links = [...(session?.fleet?.routes.values() || [])].filter(l => l.ready)
  el('performance').hidden = !links.length
  el('metrics').replaceChildren()
  const rtts = links.filter(l => l.report).map(l => l.report.rtt)
  el('latency').textContent = rtts.length ? Math.max(...rtts) + ' ms ' +
    (links.length > 1 ? 'max RTT' : 'RTT') : 'Measuring…'
  for (const {host,report,diagnostic,ms} of links) {
    const row = document.createElement('section')
    const name = document.createElement('strong')
    name.textContent = macName(host) + ' · ' + session.profile.name + ' · ' + ms + ' ms' + (ms !== session.profile.ms ? ' fallback' : ' frames')
    row.append(name)
    if (report) {
      const dl = document.createElement('dl')
      const fields = [['Round trip', report.rtt + ' ms']]
      if (diagnostic) fields.push(['Jitter', report.jitter + ' ms'],
        ['Buffer', report.queued + ' / ' + report.target + ' ms'],
        ['Gaps', report.underruns])
      fields.push([diagnostic ? 'Skipped' : 'Sender skipped', (report.senderSkipped + (report.skipped || 0)) + ' ms'])
      for (const [label,value] of fields) {
        const dt = document.createElement('dt'), dd = document.createElement('dd')
        dt.textContent = label
        dd.textContent = value
        dl.append(dt, dd)
      }
      row.append(dl)
    }
    el('metrics').append(row)
  }
}

function syncSelection() {
  diagnostics()
  el('host').textContent = targetLabel(selected)
  el('all').hidden = rows.size < 2
  el('all').disabled = rows.size === selected.size
  for (const [host, row] of rows) {
    row.check.checked = selected.has(host)
    row.check.disabled = selected.size === 1 && selected.has(host)
    row.only.hidden = rows.size < 2
    row.only.disabled = row.check.disabled
  }
  if (session?.state === 'live') {
    const live = new Set([...session.fleet.routes].filter(([, link]) => link.receiving).map(([h]) => h))
    el('caption').textContent = live.size ? 'Streaming to ' + targetLabel(live) : 'Waiting for a Mac…'
  }
  updateHint()
  showResults()
  actions()
}

function choose(hosts) {
  if (!hosts.length) return
  message()
  selected.clear()
  for (const h of hosts) selected.add(h)
  if (session?.fleet) {
    session.pendingStart.clear()
    session.fleet.route(selected, session.state === 'muted' || (session.state === 'starting' && session.startMuted))
  }
  syncSelection()
}

function addMac(host) {
  if (rows.has(host)) return
  const item = document.createElement('div')
  item.className = 'receiver'
  const label = document.createElement('label')
  const check = document.createElement('input')
  check.type = 'checkbox'
  check.setAttribute('aria-label', 'Send to ' + macName(host))
  check.onchange = () => choose(check.checked ? [...selected, host] : [...selected].filter(h => h !== host))
  const text = document.createElement('span')
  const name = document.createElement('strong')
  name.textContent = macName(host)
  const state = document.createElement('small')
  text.append(name, state)
  label.append(check, text)
  const only = document.createElement('button')
  only.textContent = 'Only'
  only.className = 'ghost'
  only.setAttribute('aria-label', 'Only ' + macName(host))
  only.onclick = () => { choose([host]); if (el('picker').open) el('picker').close() }
  item.append(label, only)
  rows.set(host, { item, check, only, state })
  el('destinations').append(item)
  setStatus(host, 'checking')
}
el('all').onclick = () => choose([...rows.keys()])

function connection(connected) {
  online = connected
  el('connection').textContent = connected ? 'Online' : 'Offline'
  el('connection').classList.toggle('online', connected)
  el('retry').hidden = connected
  el('start').disabled = !connected
  if (!session) display('idle')
  actions()
}
function message(text = '') {
  el('notice').textContent = text
  el('notice').hidden = !text
}

async function initialize() {
  if (checking) return
  checking = true
  message()
  el('retry').disabled = el('refresh').disabled = true
  try {
    const result = await request(home)
    const hosts = new Set([home, ...result.receivers])
    if (rows.size && [...hosts].some(host => !rows.has(host))) {
      if (!session) return location.reload()
      message('Reload after stopping the microphone to include newly linked Macs.')
    }
    for (const host of rows.keys()) {
      if (hosts.has(host)) continue
      rows.get(host).item.remove()
      rows.delete(host)
      selected.delete(host)
      skyResults.delete(host)
      enhanced.delete(host)
      receivers.delete(host)
      panels.delete(host)
      watching.delete(host)
    }
    if (!selected.size) {
      if (session) stop('The selected Mac was unlinked.')
      selected.add(home)
    } else if (session?.fleet) session.fleet.route(selected, session.fleet.muted)
    for (const host of hosts) addMac(host)
    connection(true)
    syncSelection()
    listInputs()
    await Promise.all([...hosts].map(async host => {
      if (session?.fleet?.routes.has(host)) return
      setStatus(host, 'checking')
      try {
        const status = host === home ? result : await request(host)
        receivers.set(host, status)
        if (status.controls) enhanced.add(host)
        else enhanced.delete(host)
        updateHint()
        if (!session?.fleet?.routes.has(host)) setStatus(host, status.busy ? 'busy' : 'idle')
      } catch {
        enhanced.delete(host)
        updateHint()
        if (!session?.fleet?.routes.has(host)) setStatus(host, 'failed', 'Check link or network')
      }
    }))
  } catch {
    if (!session) connection(false)
    message('Cannot reach this Mac. Check Tailscale and device approval, then reconnect.')
  } finally {
    checking = false
    el('retry').disabled = el('refresh').disabled = false
  }
}
el('retry').onclick = el('refresh').onclick = initialize

const skyStates = {
  closed: 'Skydive is closed.', closing: 'Quit requested. Check the Mac for prompts.',
  blackhole: 'Skydive is using BlackHole 2ch.',
  input: 'Skydive has an active input. Check that BlackHole 2ch is selected.',
  running: 'Skydive is running.',
  background: 'Skydive is in the background.',
  cancelled: 'Launch interrupted. Check Skydive on the Mac.'
}
const voiceStates = {
  listening: 'Skydive is listening', idle: 'Skydive mic is off',
  connecting: 'Connecting to Voice…', permission: 'Allow Wingsuit Controls to control Skydive on this Mac.',
  broad: 'Choose only Skydive in Wingsuit Controls permissions.',
  unknown: 'Skydive controls unavailable. Open Skydive and check status.',
  unverified: 'Skydive identity could not be verified.'
}

function pauseTitle(state) {
  if (state === 'usage-pause') return 'Skydive paused'
  const match = /^(weekly|hourly)(-left)?-(100|[0-9]{1,2})$/.exec(state)
  if (!match) return ''
  const [, period, left, percent] = match
  const windowName = period === 'weekly' ? 'weekly' : '5-hour'
  return left ? `Paused · ${percent}% of ${windowName} limit left` : `Paused at ${percent}% ${windowName} usage`
}

// Each confirmation belongs to a single receiver, even during parallel capture.
function voicePanel(host, state) {
  const pause = pauseTitle(state)
  if (!pause && !voiceStates[state]) return
  const card = document.createElement('section')
  card.className = pause ? 'voicePanel paused' : 'voicePanel'
  const title = document.createElement('strong')
  const name = selected.size > 1 ? macName(host) + ' · ' : ''
  title.textContent = name + (pause || voiceStates[state])
  card.append(title)
  const live = session?.state === 'live' && session.fleet?.routes.get(host)?.receiving
  const buttons = document.createElement('div')
  function button(action, label) {
    const b = document.createElement('button')
    b.textContent = label
    b.dataset.action = action
    b.disabled = !online || tasks.has(host) || (!live && action !== 'mute-voice')
    b.onclick = () => {
      if (selected.has(host) && online && panels.get(host) === state) skydive(host, action)
    }
    buttons.append(b)
  }
  if (pause) {
    const detail = document.createElement('p')
    detail.textContent = live ? 'Continuing may restart listening and use credits.' : 'Start or unmute your mic to continue.'
    card.append(detail)
    button('continue', 'Continue')
    button('resume', 'Resume with mic')
  } else if (state === 'listening') button('mute-voice', 'Mute Skydive')
  else if (state === 'idle' && live) button('enable-voice', 'Enable Voice')
  if (buttons.childElementCount) card.append(buttons)
  el('voicePanels').append(card)
}

function showResults() {
  el('voicePanels').replaceChildren()
  for (const h of selected) if (panels.has(h)) voicePanel(h, panels.get(h))
  const notice = el('launchNotice')
  const results = [...selected].filter(h => skyResults.has(h))
  const lines = results.map(h => (selected.size > 1 ? macName(h) + ' · ' : '') + skyResults.get(h))
  if (results.some(h => [skyStates.running, skyStates.background].includes(skyResults.get(h)))) {
    lines.push('To switch Voice mode, press ⌘D in Skydive on the Mac.')
  }
  notice.textContent = lines.join('\n')
  notice.hidden = !notice.textContent
}

function actions() {
  const pending = [...selected].some(h => tasks.has(h))
  for (const id of ['skydive','quit','skyStatus']) el(id).disabled = !online || pending
  el('fly').disabled = !online || pending || session?.state === 'starting'
  el('fly').hidden = !online || !!session
}

async function skydive(host, action, quiet = false) {
  if (tasks.has(host)) return
  const release = Date.now() + (action === 'open' ? 2100 : 700)
  tasks.set(host, action)
  if (!quiet) {
    panels.delete(host)
    skyResults.set(host, action.startsWith('start') ? 'Starting Skydive…' : 'Contacting Mac…')
  }
  actions()
  showResults()
  try {
    const result = await request(host, action)
    const state = result.state
    if (Object.hasOwn(voiceStates, state) || pauseTitle(state)) {
      panels.set(host, state)
      skyResults.delete(host)
    } else {
      panels.delete(host)
      skyResults.set(host, skyStates[state] || 'Check Skydive on the Mac.')
    }
    if (enhanced.has(host) && ['unknown','idle','connecting','listening'].includes(state)) {
      watching.set(host, Date.now() + (quiet && ['listening','idle'].includes(state) ? 15000 : 4000))
    } else watching.delete(host)
  } catch (error) {
    panels.delete(host)
    watching.delete(host)
    skyResults.set(host, error instanceof TypeError ? 'Unavailable. Check the dashboard link and sender approval.' : error.message)
  } finally {
    showResults()
    setTimeout(() => {
      tasks.delete(host)
      showResults()
      actions()
    }, Math.max(0, release - Date.now()))
  }
}

function command(action) {
  if (!online) return
  for (const host of selected) skydive(host, action)
}
el('skydive').onclick = () => command('open')
el('quit').onclick = () => {
  // A native confirm blocks audio events. Keep streaming while the user decides.
  const targets = [...selected]
  el('quitTargets').textContent = targets.map(macName).join(', ')
  el('confirmQuit').onclick = () => {
    el('quitDialog').close()
    if (!online || targets.length !== selected.size || targets.some(h => !selected.has(h))) {
      return message('Your destinations changed. Check the selected Macs before quitting.')
    }
    command('close')
  }
  el('quitDialog').showModal()
}
el('cancelQuit').onclick = () => el('quitDialog').close()
el('skyStatus').onclick = () => command('status')

async function listInputs() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const inputs = devices.filter(d => d.kind === 'audioinput' && d.label && d.deviceId && d.deviceId !== 'default')
    const select = el('input')
    select.length = 1
    for (const d of inputs) select.add(new Option(d.label, d.deviceId, false, d.deviceId === prefs.input))
    if (prefs.input && !inputs.some(d => d.deviceId === prefs.input)) {
      // Do not silently switch to a different microphone before permission.
      select.add(new Option('Saved microphone', prefs.input, false, true))
    }
  } catch { /* Some browsers hide inputs until permission is granted. */ }
}
navigator.mediaDevices?.addEventListener?.('devicechange', listInputs)
function constraints(id) {
  const audio = { channelCount: 1 }
  if (id) audio.deviceId = { exact: id }
  for (const name of filters) if (!el(name).disabled) audio[name] = prefs[name]
  return { audio }
}

function useTrack(s, stream) {
  const source = s.ctx.createMediaStreamSource(stream)
  const track = stream.getAudioTracks()[0]
  track.enabled = s.state !== 'muted'
  source.connect(s.gain)
  s.source.disconnect()
  s.track.onended = null
  s.stream.getTracks().forEach(t => t.stop())
  Object.assign(s, { stream, track, source })
  track.onended = () => { if (session === s) stop('Microphone disconnected.') }
}

el('input').onchange = async () => {
  const s = session, id = el('input').value
  if (s) {
    let stream
    el('input').disabled = true
    s.swapping = true
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints(id))
      if (s !== session) { stream.getTracks().forEach(t => t.stop()); return }
      useTrack(s, stream)
    } catch {
      stream?.getTracks().forEach(t => t.stop())
      if (s === session) message('Could not switch inputs. Check the selected microphone.')
      el('input').value = prefs.input
      return
    } finally {
      s.swapping = false
      el('input').disabled = session?.state === 'starting'
    }
  }
  prefs.input = id
  savePrefs(prefs)
}

function meter(peak = 0) {
  const live = session?.state === 'live'
  const muted = session?.state === 'muted'
  if (live) {
    levels.unshift(Math.min(1, Math.sqrt(peak) * 1.5))
    levels.pop()
  } else levels.fill(0)
  const width = canvas.clientWidth, height = canvas.clientHeight
  if (!width || !height) return
  const cx = width / 2, cy = height / 2
  const radius = document.querySelector('.dial').offsetWidth / 2 + 17
  context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
  context.clearRect(0, 0, width, height)
  context.lineCap = 'round'
  // A ring of fine ticks follows the signal around the microphone.
  for (let i = 0; i < 72; i++) {
    const a = i * Math.PI / 36 - Math.PI / 2
    const lit = live && Math.min(i, 72 - i) <= levels[0] * 36
    const length = (i % 6 === 0 ? 6 : 2.5) + (lit ? 2 : 0)
    context.lineWidth = i % 6 === 0 ? 1.6 : 1.1
    context.strokeStyle = muted || lit || i === 0 ? palette.clay : palette.primary
    context.globalAlpha = lit || i === 0 ? 1 : i % 6 === 0 ? .55 : .24
    context.beginPath()
    context.moveTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius)
    context.lineTo(cx + Math.cos(a) * (radius + length), cy + Math.sin(a) * (radius + length))
    context.stroke()
  }
  const bars = Math.min(levels.length, Math.max(1, Math.floor((cx - radius - 16) / 5.4)))
  for (let i = 0; i < bars; i++) {
    const distance = i / bars
    const taper = Math.pow(1 - distance, .65)
    const ripple = 10 + 12 * Math.sin(i * .51 + .3) + 7 * Math.cos(i * 2.84)
    const base = muted ? 1 : live ? 1 + levels[i] * 49 : 3 + Math.abs(ripple)
    const half = .8 + base * taper
    context.lineWidth = 2.4
    context.globalAlpha = (.2 + .8 * taper) * (live ? 1 : .78)
    context.strokeStyle = muted ? palette.clay : palette.green
    for (const x of [cx - radius - 16 - i * 5.4, cx + radius + 16 + i * 5.4]) {
      context.beginPath()
      context.moveTo(x, cy - half)
      context.lineTo(x, cy + half)
      context.stroke()
    }
  }
}

function theme() {
  const dark = prefs.theme === 'system' ? systemDark.matches : prefs.theme === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  const style = getComputedStyle(document.documentElement)
  const color = name => style.getPropertyValue('--' + name).trim()
  palette = { primary: color('primary'), green: color('green'), clay: color('clay') }
  document.querySelector('meta[name=theme-color]').content = color('bg')
  meter()
}
systemDark.addEventListener('change', theme)
window.addEventListener('resize', () => meter())

function setGain() {
  const db = prefs.gain
  el('gain').value = String(db)
  el('gainValue').textContent = (db > 0 ? '+' : '') + db + ' dB'
  el('gain').setAttribute('aria-valuetext', db + ' decibels')
  if (session?.gain) session.gain.gain.setTargetAtTime(gainFactor(db), session.ctx.currentTime, .012)
}
el('gain').oninput = () => {
  prefs.gain = Number(el('gain').value)
  setGain()
  savePrefs(prefs)
}

function applySettings() {
  for (const radio of document.querySelectorAll('[name=profile]')) radio.checked = radio.value === prefs.profile
  el('profileNote').textContent = profiles[prefs.profile].note +
    (session && session.profile !== profiles[prefs.profile] ? ' Applies on next start.' : '')
  for (const radio of document.querySelectorAll('[name=theme]')) radio.checked = radio.value === prefs.theme
  for (const id of [...filters, 'startMuted', 'wake']) el(id).checked = !el(id).disabled && prefs[id]
  el('limit').value = String(prefs.limit)
  theme()
  setGain()
  updateHint()
  wake()
}

for (const name of filters) el(name).disabled = !!supported && !supported[name]
if (filters.some(name => el(name).disabled)) {
  el('processingNote').textContent = 'Unavailable controls are dimmed. Changes apply on the next start.'
}
el('wake').disabled = !navigator.wakeLock
el('settings').onclick = () => { applySettings(); el('prefs').showModal() }
el('done').onclick = el('dismiss').onclick = () => el('prefs').close()
el('prefs').onchange = event => {
  const target = event.target
  if (target.name === 'theme') prefs.theme = target.value
  else if (target.name === 'profile') prefs.profile = target.value
  else if (target.id === 'limit') prefs.limit = Number(target.value)
  else prefs[target.id] = target.checked
  savePrefs(prefs)
  applySettings()
}
el('defaults').onclick = () => {
  Object.assign(prefs, defaults, session ? { input: prefs.input } : {})
  savePrefs(prefs)
  applySettings()
  listInputs()
}

function updateHint() {
  const next = prefs.startMuted ? 'Mic only · muted' : 'Mic only'
  const voice = [...selected].some(h => enhanced.has(h))
  el('fly').querySelector('span').textContent = prefs.startMuted ? 'Open Skydive + muted mic' :
    voice ? 'Start mic + Skydive Voice' : 'Start mic + open Skydive'
  el('start').querySelector('span').textContent = next
  const note = session?.wakeFailed ? 'Screen wake lock unavailable. Keep your screen on.' :
    ios ? 'Keep Wingsuit open and the screen on while using your mic.' : ''
  el('wakeNote').textContent = note
}

const labels = {
  idle: ['Ready to speak', 'Your microphone is off.'],
  starting: ['Connecting…', 'Allow microphone access if prompted.'],
  live: ['Microphone live', 'Streaming to ' + device],
  muted: ['Microphone muted', 'Audio paused']
}
function display(state) {
  if (session) session.state = state
  document.body.dataset.state = state
  const muted = state === 'muted'
  const [title, caption] = state === 'idle' && !online
    ? ['Mac unavailable', 'Your microphone is off.'] : labels[state]
  if (state !== 'live') el('clip').hidden = true
  el('state').textContent = title
  el('caption').textContent = caption
  el('hero').setAttribute('href', muted ? '#muted' : '#mic')
  el('input').disabled = state === 'starting' || !!session?.swapping
  el('start').hidden = state !== 'idle' || !online
  el('stop').hidden = state === 'idle'
  el('mute').hidden = state === 'idle' || state === 'starting'
  el('mute').querySelector('span').textContent = muted ? 'Unmute' : 'Mute'
  el('mute').querySelector('use').setAttribute('href', muted ? '#mic' : '#muted')
  el('clock').hidden = state === 'idle' || state === 'starting'
  updateHint()
  syncSelection()
  meter()
}

async function wake() {
  const s = session
  if (!s || !s.started || document.hidden) return
  s.wakeFailed = false
  if (!el('wake').checked) {
    const old = s.lock
    s.lock = null
    await old?.release().catch(() => {})
    return
  }
  if (s.requesting || (s.lock && !s.lock.released)) return
  s.requesting = true
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (session !== s || !el('wake').checked) await lock.release()
    else s.lock = lock
  } catch {
    if (session === s) { s.wakeFailed = true; updateHint() }
  } finally { s.requesting = false }
}

function stop(reason = '') {
  const s = session
  session = null
  if (s) {
    clearInterval(s.watch)
    clearTimeout(s.startup)
    clearTimeout(s.autoStop)
    s.stream?.getTracks().forEach(track => track.stop())
    s.source?.disconnect()
    s.gain?.disconnect()
    s.node?.disconnect()
    s.node?.port.close()
    s.ctx?.close().catch(() => {})
    s.lock?.release().catch(() => {})
    s.fleet?.stop()
  }
  display('idle')
  message(reason)
}

function monitor(s) {
  if (session !== s) return
  const now = Date.now()
  if (now >= s.until) return stop('Session ended at your auto-stop limit.')
  el('clock').textContent = elapsed(now - s.started)
  if (s.state === 'live' && now - s.lastAudio > 4000) {
    return stop('Microphone interrupted. Return to this page and start again.')
  }
  if (!document.hidden && s.state === 'live') {
    for (const [host, due] of watching) {
      if (now >= due && s.fleet.routes.get(host)?.receiving && !tasks.has(host)) skydive(host, 'status', true)
    }
  }
  if (now - s.lastPing >= 2000) {
    s.fleet.ping(now)
    s.lastPing = now
  }
}

function begin(s) {
  clearTimeout(s.startup)
  connection(true)
  s.started = s.lastAudio = s.lastPing = Date.now()
  s.until = autoStopAt(s.started, s.limit)
  if (s.limit) s.autoStop = setTimeout(() => monitor(s), s.limit * 60_000)
  display(s.startMuted ? 'muted' : 'live')
  wake()
  s.node.port.onmessage = ({ data }) => {
    if (session !== s || s.state !== 'live') return
    if (s.ctx.currentTime - data.at > .06) return s.fleet.write(null)
    const now = Date.now()
    if (now >= s.until) return monitor(s)
    s.lastAudio = now
    if (data.peak >= 1) s.clipUntil = now + 1200
    const clip = el('clip')
    const isClipping = now < s.clipUntil
    if (clip.hidden === isClipping) clip.hidden = !isClipping
    if (now - (s.lastPaint || 0) >= (reduceMotion.matches ? 200 : s.profile.ms === 20 ? 60 : 20)) {
      meter(data.peak)
      s.lastPaint = now
    }
    s.fleet.write(data.pcm)
  }
  s.node.port.postMessage(s.startMuted)
  s.source.connect(s.gain).connect(s.node).connect(s.ctx.destination)
  monitor(s)
  s.watch = setInterval(() => monitor(s), 1000)
}

async function start(withSkydive) {
  if (session || !online) return
  message()
  skyResults.clear()
  if (withSkydive) { panels.clear(); watching.clear() }
  const s = session = { profile: profiles[prefs.profile], startMuted: prefs.startMuted, limit: prefs.limit,
    pendingStart: new Set(withSkydive ? selected : []), voiceTargets: new Set(enhanced) }
  display('starting')
  s.startup = setTimeout(() => { if (s === session) stop('Connection timed out. Try starting again.') }, 30000)
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return stop('Open the secure link in a current version of Safari, Edge or Chrome.')
    }
    s.ctx = new AudioContext({ latencyHint: 'interactive' })
    const resumed = s.ctx.resume().then(() => true, () => false)
    const stream = await navigator.mediaDevices.getUserMedia(constraints(prefs.input))
    if (s !== session) { stream.getTracks().forEach(t => t.stop()); return }
    s.stream = stream
    s.track = stream.getAudioTracks()[0]
    s.track.enabled = !s.startMuted
    s.track.onended = () => { if (session === s) stop('Microphone disconnected.') }
    listInputs()
    if (!await resumed) throw Error('Audio context could not start')
    await s.ctx.audioWorklet.addModule('/worklet.js')
    if (s !== session) return
    s.source = s.ctx.createMediaStreamSource(stream)
    s.gain = s.ctx.createGain()
    s.gain.gain.value = gainFactor(prefs.gain)
    s.node = new AudioWorkletNode(s.ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit', processorOptions: { frameMs: s.profile.ms } })
    s.node.onprocessorerror = () => { if (s === session) stop('Audio processing stopped. Try starting again.') }
    s.fleet = new Fleet({
      frameMs: s.profile.ms, capabilities: host => receivers.get(host),
      onStats(host, report) {
        const link = s.fleet.routes.get(host)
        if (s !== session || !link) return
        link.report = report
        diagnostics()
      },
      onChange(host, state, reason) {
        setStatus(host, state, reason)
        if (s !== session) return
        if (state === 'failed') {
          s.pendingStart.delete(host)
          // Refresh or an unrelated selection must not resume a dropped route.
          // Keep a final failed destination for an explicit mic restart only.
          if (selected.size > 1) selected.delete(host)
        }
        syncSelection()
      },
      onEmpty(reason) {
        if (s !== session) return
        connection(false)
        stop(reason)
      },
      onReady(host) {
        if (s !== session) return
        if (!s.started) {
          try { begin(s) } catch { stop('Could not start audio processing.'); return }
        }
        // A muted start never sends audio, so launch as soon as the receiver is ready.
        if (s.startMuted && s.pendingStart.delete(host)) skydive(host, 'open')
      },
      onAudio(host) {
        if (s === session) showResults()
        if (s === session && s.pendingStart.delete(host)) skydive(host, s.voiceTargets.has(host) ? 'start-voice' : 'start')
      }
    })
    s.fleet.route(selected, s.startMuted)
  } catch (err) {
    if (s !== session) return
    if (err.name === 'NotAllowedError') return stop('Allow microphone access in your browser settings, then try again.')
    if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
      return stop('Input unavailable. Choose another microphone and start again.')
    }
    stop('Could not open this microphone. Check your input and browser permissions.')
  }
}

el('start').onclick = () => start(false)
el('fly').onclick = () => start(true)
el('stop').onclick = () => stop()
el('mute').onclick = () => {
  const s = session
  if (!s?.fleet || !s.started) return
  const mute = s.state === 'live'
  s.track.enabled = !mute
  s.node.port.postMessage(mute)
  if (mute) s.pendingStart.clear()
  s.fleet.mute(mute)
  s.lastAudio = Date.now()
  display(mute ? 'muted' : 'live')
}
window.addEventListener('pagehide', () => { el('quitDialog').close(); stop() })
window.addEventListener('pageshow', e => { if (e.persisted) initialize() })
window.addEventListener('offline', () => { connection(false); stop('Network disconnected.') })
window.addEventListener('online', () => { if (!session) initialize() })
document.addEventListener('visibilitychange', () => {
  if (ios && document.hidden && session) stop('Wingsuit left the foreground. Tap Start to resume.')
  if (!document.hidden && session) wake()
})
applySettings()
initialize()
