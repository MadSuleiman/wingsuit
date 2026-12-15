// One browser capture, one independent connection per destination. A stalled
// receiver loses its own late packets and cannot hold up the other Macs.
export class Fleet {
  constructor({ onChange, onEmpty, onReady, onAudio, socket = url => new WebSocket(url) }) {
    this.change = onChange
    this.empty = onEmpty
    this.ready = onReady
    this.audio = onAudio
    this.socket = socket
    this.routes = new Map()
  }

  route(hosts, muted) {
    this.muted = muted
    for (const [host, link] of this.routes) {
      if (!hosts.has(host)) this.drop(link)
    }
    for (const host of hosts) {
      if (this.routes.has(host)) continue
      const link = { host, last: Date.now(), ready: false, receiving: false }
      this.routes.set(host, link)
      this.change(host, 'connecting')
      try {
        const ws = link.ws = this.socket('wss://' + host + '/stream')
        const current = () => this.routes.get(host) === link
        ws.onopen = () => {
          if (!current()) return
          link.initialMute = this.muted
          ws.send(this.muted ? 'start-muted' : 'start')
        }
        ws.onmessage = ({ data }) => {
          if (!current()) return
          link.last = Date.now()
          if (data === 'ready' && !link.ready) {
            link.ready = true
            clearTimeout(link.timeout)
            if (this.muted !== link.initialMute) ws.send(this.muted ? 'mute' : 'unmute')
            this.change(host, this.muted ? 'muted' : 'connected')
            this.ready(host)
          }
          if (data === 'receiving' && link.ready && !this.muted && !link.receiving) {
            link.receiving = true
            this.change(host, 'live')
            this.audio(host)
          }
        }
        ws.onclose = event => {
          if (current()) this.fail(link, event.reason || 'Connection lost. Check Tailscale and device approval.')
        }
        link.timeout = setTimeout(() => {
          if (current()) this.fail(link, 'Connection timed out.')
        }, 10000)
      } catch {
        queueMicrotask(() => { if (this.routes.get(host) === link) this.fail(link, 'Cannot connect.') })
      }
    }
  }

  fail(link, reason) {
    this.drop(link)
    this.change(link.host, 'failed', reason)
    if (!this.routes.size) this.empty(reason)
  }

  drop(link) {
    this.routes.delete(link.host)
    clearTimeout(link.timeout)
    const ws = link.ws
    if (ws?.readyState === 1) ws.send('stop')
    ws?.close()
    this.change(link.host, 'idle')
  }

  mute(value) {
    this.muted = value
    for (const link of this.routes.values()) {
      if (!link.ready || link.ws.readyState !== 1) continue
      link.receiving = false
      link.ws.send(value ? 'mute' : 'unmute')
      this.change(link.host, value ? 'muted' : 'connected')
    }
  }

  write(pcm) {
    if (this.muted) return
    for (const { ws, ready } of this.routes.values()) {
      if (ready && ws.readyState === 1 && ws.bufferedAmount < 9600) ws.send(pcm)
    }
  }

  ping(now = Date.now()) {
    for (const link of this.routes.values()) {
      if (!link.ready) continue
      if (now - link.last > 8000) this.fail(link, 'Connection lost. Reconnect to resume.')
      else if (link.ws.readyState === 1) link.ws.send('ping')
    }
  }

  stop() {
    for (const link of this.routes.values()) this.drop(link)
  }
}

export async function request(host, action) {
  const res = await fetch('https://' + host + (action ? '/skydive' : '/session'), {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: action ? { 'X-Wingsuit-Action': action } : {},
    signal: AbortSignal.timeout(action ? 15000 : 6500)
  })
  if (!res.ok) throw Error(({
    403: 'Check the allowlist and dashboard link.',
    409: 'Receiver busy or audio stopped.',
    429: 'Wait a moment and try again.',
    503: 'Check Skydive setup on the Mac.'
  })[res.status] || 'Update Wingsuit on this Mac.')
  return res.json()
}
