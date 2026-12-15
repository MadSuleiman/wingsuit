import { defaults, filters, loadPrefs, savePrefs, gainFactor, autoStopAt, elapsed } from './preferences.js'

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
let session = null, online = false, palette, launching = false
el('host').textContent = device

function connection(connected) {
  online = connected
  el('connection').textContent = connected ? 'Online' : 'Offline'
  el('connection').classList.toggle('online', connected)
  el('retry').hidden = connected
  el('skydive').disabled = !connected || launching
  el('start').hidden = !!session || !connected
  el('start').disabled = !connected
  if (!session) display('idle')
}

function message(text = '') {
  el('notice').textContent = text
  el('notice').hidden = !text
}

async function initialize() {
  message()
  el('retry').disabled = true
  try {
    const res = await fetch('/session', { method: 'POST', signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw Error()
    const result = await res.json()
    if (session) return
    connection(true)
    if (result.busy) message('Another microphone is connected. Stop it before starting here.')
    listInputs()
  } catch {
    if (session) return
    connection(false)
    message('Cannot reach this Mac. Check Tailscale and your device approval, then reconnect.')
  } finally { el('retry').disabled = false }
}
el('retry').onclick = initialize

// Launching Skydive never requests, stops or unmutes the browser microphone.
el('skydive').onclick = async () => {
  if (!online || launching) return
  launching = true
  const button = el('skydive')
  const label = button.querySelector('span')
  const notice = el('launchNotice')
  notice.hidden = true
  button.disabled = true
  label.textContent = 'Opening Skydive…'
  try {
    const res = await fetch('/skydive', {
      method: 'POST', headers: { 'X-MicRelay-Action': 'open-skydive' },
      signal: AbortSignal.timeout(8000)
    })
    if (res.ok) label.textContent = 'Launch requested'
    else {
      notice.textContent = ({
        403: 'Check this device’s approval on the Mac.',
        409: 'Another device is using the microphone. Stop its stream first.',
        429: 'Wait a few seconds before opening Skydive again.',
        503: 'Open Skydive once from ChatGPT on the Mac, then try again.'
      })[res.status] || 'Could not open Skydive. Check MicRelay on the Mac.'
      notice.hidden = false
    }
  } catch {
    notice.textContent = 'No reply from the Mac. Check Skydive there before retrying.'
    notice.hidden = false
  } finally {
    if (!notice.hidden) label.textContent = 'Open Skydive'
    setTimeout(() => {
      launching = false
      button.disabled = !online
      label.textContent = 'Open Skydive'
    }, 3000)
  }
}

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
el('input').onchange = () => { prefs.input = el('input').value; savePrefs(prefs) }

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
el('settings').onclick = () => el('prefs').showModal()
el('done').onclick = el('dismiss').onclick = () => el('prefs').close()
el('prefs').onchange = event => {
  const target = event.target
  if (target.name === 'theme') prefs.theme = target.value
  else if (target.id === 'limit') prefs.limit = Number(target.value)
  else prefs[target.id] = target.checked
  savePrefs(prefs)
  applySettings()
}
el('defaults').onclick = () => {
  Object.assign(prefs, defaults)
  savePrefs(prefs)
  applySettings()
  listInputs()
}

function updateHint() {
  const next = prefs.startMuted ? 'Start muted' : 'Start microphone'
  el('start').querySelector('span').textContent = next
  const note = session?.wakeFailed ? 'Screen wake lock unavailable. Keep your screen on.' :
    ios ? 'Keep MicRelay open and the screen on while using your mic.' : ''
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
  el('input').disabled = state !== 'idle'
  el('start').hidden = state !== 'idle' || !online
  el('stop').hidden = state === 'idle'
  el('mute').hidden = state === 'idle' || state === 'starting'
  el('mute').querySelector('span').textContent = muted ? 'Unmute' : 'Mute'
  el('mute').querySelector('use').setAttribute('href', muted ? '#mic' : '#muted')
  el('clock').hidden = state === 'idle' || state === 'starting'
  updateHint()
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
    if (s.socket?.readyState === WebSocket.OPEN) s.socket.send('stop')
    s.socket?.close()
  }
  display('idle')
  message(reason)
}

function monitor(s) {
  if (session !== s) return
  const now = Date.now()
  if (now >= s.until) return stop('Session ended at your auto-stop limit.')
  el('clock').textContent = elapsed(now - s.started)
  if (now - s.lastReply > 8000) {
    connection(false)
    return stop('Connection lost. Check Tailscale and reconnect.')
  }
  if (s.state === 'live' && now - s.lastAudio > 4000) {
    return stop('Microphone interrupted. Return to this page and start again.')
  }
  if (s.socket.readyState === WebSocket.OPEN && now - s.lastPing >= 2000) {
    s.socket.send('ping')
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
    if (session !== s || s.state !== 'live' || s.socket.readyState !== WebSocket.OPEN) return
    if (s.ctx.currentTime - data.at > .2) return
    const now = Date.now()
    if (now >= s.until) return monitor(s)
    s.lastAudio = now
    if (data.peak >= 1) s.clipUntil = now + 1200
    const clip = el('clip')
    const isClipping = now < s.clipUntil
    if (clip.hidden === isClipping) clip.hidden = !isClipping
    if (!reduceMotion.matches || (now - (s.lastPaint || 0) >= 200)) {
      meter(data.peak)
      s.lastPaint = now
    }
    if (s.socket.bufferedAmount < 9600) s.socket.send(data.pcm)
  }
  s.node.port.postMessage(s.startMuted)
  s.source.connect(s.gain).connect(s.node).connect(s.ctx.destination)
  monitor(s)
  s.watch = setInterval(() => monitor(s), 1000)
}

async function start() {
  if (session || !online) return
  message()
  const s = session = { startMuted: prefs.startMuted, limit: prefs.limit }
  display('starting')
  s.startup = setTimeout(() => { if (s === session) stop('Connection timed out. Try starting again.') }, 30000)
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return stop('Open the secure link in a current version of Safari, Edge or Chrome.')
    }
    s.ctx = new AudioContext({ latencyHint: 'interactive' })
    const resumed = s.ctx.resume().then(() => true, () => false)
    const audio = { channelCount: 1 }
    if (prefs.input) audio.deviceId = { exact: prefs.input }
    for (const name of filters) if (!el(name).disabled) audio[name] = prefs[name]
    const stream = await navigator.mediaDevices.getUserMedia({ audio })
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
    s.node = new AudioWorkletNode(s.ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' })
    s.node.onprocessorerror = () => { if (s === session) stop('Audio processing stopped. Try starting again.') }
    const socket = s.socket = new WebSocket('wss://' + location.host + '/stream')
    socket.onopen = () => { if (s === session) socket.send(s.startMuted ? 'start-muted' : 'start') }
    socket.onclose = event => {
      if (s !== session) return
      if (event.code === 4003 || event.code === 1006) connection(false)
      stop(event.reason || 'Connection lost. Check Tailscale and device approval, then reconnect.')
    }
    socket.onmessage = ({ data }) => {
      if (s !== session) return
      s.lastReply = Date.now()
      if (data === 'ready' && s.state === 'starting') {
        try { begin(s) } catch { stop('Could not start audio processing.') }
      }
    }
  } catch (err) {
    if (s !== session) return
    if (err.name === 'NotAllowedError') return stop('Allow microphone access in your browser settings, then try again.')
    if (err.name === 'OverconstrainedError' || err.name === 'NotFoundError') {
      return stop('Input unavailable. Choose another microphone and start again.')
    }
    stop('Could not open this microphone. Check your input and browser permissions.')
  }
}

el('start').onclick = start
el('stop').onclick = () => stop()
el('mute').onclick = () => {
  const s = session
  if (s?.socket?.readyState !== WebSocket.OPEN) return
  const mute = s.state === 'live'
  s.track.enabled = !mute
  s.node.port.postMessage(mute)
  s.socket.send(mute ? 'mute' : 'unmute')
  s.lastAudio = Date.now()
  display(mute ? 'muted' : 'live')
}
window.addEventListener('pagehide', () => stop())
window.addEventListener('pageshow', e => { if (e.persisted) initialize() })
window.addEventListener('offline', () => { connection(false); stop('Network disconnected.') })
window.addEventListener('online', () => { if (!session) initialize() })
document.addEventListener('visibilitychange', () => {
  if (ios && document.hidden && session) stop('MicRelay left the foreground. Tap Start to resume.')
  if (!document.hidden && session) wake()
})
applySettings()
initialize()
