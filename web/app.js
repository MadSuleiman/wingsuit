const el = id => document.getElementById(id)
const storageKey = 'micrelay.session'
const device = location.hostname === '127.0.0.1' ? 'Local Mac' : location.hostname.split('.')[0]
const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
let token = '', session = null
el('host').textContent = device

function connection(online) {
  el('connection').textContent = online ? 'Online' : 'Offline'
  el('connection').classList.toggle('online', online)
}

function message(text = '') {
  el('notice').textContent = text
  el('notice').hidden = !text
}

function paired(yes) {
  el('pair').hidden = yes
  el('controls').hidden = !yes
  el('forget').hidden = !yes
  el('code').value = ''
  if (yes) {
    display('idle')
    listInputs()
  }
}

async function post(path, options) {
  return fetch(path, { method: 'POST', signal: AbortSignal.timeout(8000), ...options })
}

async function initialize() {
  message()
  el('retry').hidden = true
  try {
    try { token = localStorage.getItem(storageKey) || '' } catch {}
    const res = await post('/session', { headers: token ? { Authorization: 'Bearer ' + token } : {} })
    if (!res.ok) throw Error()
    const result = await res.json()
    connection(true)
    paired(result.paired)
    if (result.paired && result.busy) message('Another microphone is connected. Stop it before starting here.')
  } catch {
    connection(false)
    el('retry').hidden = false
    message('Cannot reach the receiver. Check Tailscale and device approval on the Mac.')
  }
}
el('retry').onclick = initialize

el('pair').onsubmit = async event => {
  event.preventDefault()
  const button = el('pair').querySelector('button')
  button.disabled = true
  try {
    const res = await post('/pair', { body: el('code').value })
    if (!res.ok) {
      message('Invalid or expired code. Check the code or run micrelay pair again on the Mac.')
      el('code').select()
      return
    }
    token = (await res.json()).token
    message()
    try { localStorage.setItem(storageKey, token) }
    catch { message('Browser storage is unavailable. Pairing will last until you leave this page.') }
    connection(true)
    paired(true)
  } catch { message('Pairing failed. Check the connection to your Mac.') }
  finally { button.disabled = false }
}

el('forget').onclick = async () => {
  stop()
  const old = token
  token = ''
  try { localStorage.removeItem(storageKey) } catch {}
  paired(false)
  try {
    const res = await post('/forget', { headers: { Authorization: 'Bearer ' + old } })
    if (!res.ok) throw Error()
  } catch {
    message('Local sign-in removed. Run micrelay revoke on the Mac to end device access.')
  }
}

async function listInputs() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const selected = el('input').value
    el('input').length = 1
    for (const d of devices) {
      if (d.kind !== 'audioinput' || !d.label || !d.deviceId || d.deviceId === 'default') continue
      el('input').add(new Option(d.label, d.deviceId, false, d.deviceId === selected))
    }
  } catch { /* Before permission some browsers hide inputs. */ }
}

const canvas = document.querySelector('canvas')
const context = canvas.getContext('2d')
const levels = Array(32).fill(0)
function meter(peak = 0) {
  const live = session?.state === 'live'
  if (live) {
    levels.unshift(Math.min(1, Math.sqrt(peak) * 1.4))
    levels.pop()
  } else levels.fill(0)
  context.clearRect(0, 0, 900, 300)
  context.lineWidth = 5
  context.lineCap = 'round'
  for (let i = 0; i < 32; i++) {
    const envelope = 1 - i / 32
    const base = live ? 1 : 3 + 18 * (0.55 + 0.45 * Math.sin(0.61 * i)) * (1 + Math.cos(i * 2.7))
    const half = 1 + (base + levels[i] * 121) * Math.sqrt(envelope)
    context.strokeStyle = live ? '#70eac4' : '#66948c'
    context.globalAlpha = envelope * (live ? 1 : 0.72)
    for (const x of [326 - i * 10, 574 + i * 10]) {
      context.beginPath()
      context.moveTo(x, 150 - half)
      context.lineTo(x, 150 + half)
      context.stroke()
    }
  }
}

const labels = {
  idle: ['Ready to connect', 'Your microphone is off.'],
  starting: ['Connecting…', 'Allow microphone access if prompted.'],
  live: ['Microphone live', 'Sending audio to ' + device + '.'],
  muted: ['Microphone muted', 'No audio is being sent.']
}
function display(state) {
  if (session) session.state = state
  document.body.dataset.state = state
  const muted = state === 'muted'
  const [title, caption] = labels[state]
  el('state').textContent = title
  el('caption').textContent = caption
  el('hero').setAttribute('href', muted ? '#muted' : '#mic')
  el('input').disabled = state !== 'idle'
  el('start').hidden = state !== 'idle'
  el('stop').hidden = state === 'idle'
  el('mute').hidden = state === 'idle' || state === 'starting'
  el('mute').querySelector('span').textContent = muted ? 'Unmute' : 'Mute'
  el('mute').querySelector('use').setAttribute('href', muted ? '#mic' : '#muted')
  el('wakeNote').textContent = iphone ? 'Keep Safari in the foreground. Locking your iPhone can stop audio.' : ''
  meter()
}

async function wake() {
  const s = session
  if (!s) return
  if (!el('wake').checked) {
    await s.lock?.release().catch(() => {})
    s.lock = null
    return
  }
  if (s.lock && !s.lock.released) return
  try {
    const lock = await navigator.wakeLock.request('screen')
    if (session !== s || !el('wake').checked) await lock.release()
    else s.lock = lock
  } catch {
    if (session === s) el('wakeNote').textContent = 'Screen wake lock unavailable. Keep the screen on while streaming.'
  }
}
el('wake').onchange = wake
if (!navigator.wakeLock) {
  el('wake').checked = false
  el('wake').disabled = true
}

function stop(reason = '') {
  const s = session
  session = null
  if (s) {
    clearInterval(s.watch)
    clearTimeout(s.startup)
    s.stream?.getTracks().forEach(track => track.stop())
    s.source?.disconnect()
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

async function start() {
  if (session) return
  message()
  const s = session = {}
  display('starting')
  s.startup = setTimeout(() => { if (s === session) stop('Connection timed out. Try starting again.') }, 30000)
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return stop('Open the secure link in a current version of Safari, Edge or Chrome.')
    }
    s.ctx = new AudioContext({ latencyHint: 'interactive' })
    // Attach a rejection handler immediately. Safari can reject a pending
    // resume when the user denies permission and Stop closes the context.
    const resumed = s.ctx.resume().then(() => true, () => false)
    const id = el('input').value
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      ...(id && { deviceId: { exact: id } }), channelCount: 1, echoCancellation: true,
      noiseSuppression: true, autoGainControl: true
    } })
    if (s !== session) { stream.getTracks().forEach(t => t.stop()); return }
    s.stream = stream
    s.track = stream.getAudioTracks()[0]
    s.track.onended = () => { if (session === s) stop('Microphone disconnected.') }
    listInputs()
    if (!await resumed) throw Error('Audio context could not start')
    await s.ctx.audioWorklet.addModule('/worklet.js')
    if (s !== session) return
    s.source = s.ctx.createMediaStreamSource(stream)
    s.node = new AudioWorkletNode(s.ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' })
    const socket = s.socket = new WebSocket('wss://' + location.host + '/stream')
    socket.onopen = () => { if (s === session) socket.send(token) }
    socket.onclose = event => {
      if (s !== session) return
      stop(event.reason || 'Connection lost. Check Tailscale, then start again.')
      if (event.code === 4003) paired(false)
      if (event.code === 1006) connection(false)
    }
    socket.onmessage = ({ data }) => {
      if (s !== session) return
      s.lastReply = Date.now()
      if (data !== 'ready' || s.state !== 'starting') return
      clearTimeout(s.startup)
      connection(true)
      display('live')
      wake()
      s.lastAudio = Date.now()
      s.node.port.onmessage = ({ data }) => {
        if (session !== s || s.state !== 'live' || socket.readyState !== WebSocket.OPEN) return
        if (s.ctx.currentTime - data.at > 0.2) return
        s.lastAudio = Date.now()
        meter(data.peak)
        if (socket.bufferedAmount < 9600) socket.send(data.pcm)
      }
      s.source.connect(s.node).connect(s.ctx.destination)
      s.watch = setInterval(() => {
        if (s !== session) return
        if (Date.now() - s.lastReply > 8000) return stop('Connection lost. Start again to reconnect.')
        if (s.state === 'live' && Date.now() - s.lastAudio > 4000) {
          return stop('Microphone interrupted. Return to this page and start again.')
        }
        if (socket.readyState === WebSocket.OPEN) socket.send('ping')
      }, 2000)
    }
  } catch (err) {
    if (s !== session) return
    stop(err.name === 'NotAllowedError' ? 'Allow microphone access in your browser settings, then try again.' :
      'Could not open this microphone. Check your input device and browser permissions.')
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
window.addEventListener('offline', () => { connection(false); stop('Network disconnected.') })
document.addEventListener('visibilitychange', () => {
  if (iphone && document.hidden && session) stop('Safari left the foreground. Tap Start to resume.')
  if (!document.hidden && session) wake()
})
initialize()
