// One browser capture, one independent connection per destination. A stalled
// receiver loses its own late packets and cannot hold up the other Macs.
export class Fleet {
  constructor({ onChange, onEmpty, onReady, onAudio, onStats, fast = () => true, socket = url => new WebSocket(url) }) {
    this.change = onChange
    this.empty = onEmpty
    this.ready = onReady
    this.audio = onAudio
    this.socket = socket
    this.fast = fast
    this.stats = onStats
    this.routes = new Map()
  }

  route(hosts, muted) {
    this.muted = muted
    for (const [host, link] of this.routes) {
      if (!hosts.has(host)) this.drop(link)
    }
    for (const host of hosts) {
      if (this.routes.has(host)) continue
      const link = { host, fast: this.fast(host), skipped: 0, last: Date.now(), ready: false, receiving: false }
      this.routes.set(host, link)
      this.change(host, 'connecting')
      try {
        const ws = link.ws = this.socket('wss://' + host + '/stream')
        const current = () => this.routes.get(host) === link
        ws.onopen = () => {
          if (!current()) return
          link.initialMute = this.muted
          ws.send(link.fast ? (this.muted ? 'muted-10' : 'start-10') : (this.muted ? 'start-muted' : 'start'))
        }
        ws.onmessage = ({ data }) => {
          if (!current()) return
          link.last = Date.now()
          if (link.probe != null && (data === 'pong' || (typeof data === 'string' && data.startsWith('{')))) {
            const rtt = Math.round(performance.now() - link.probe)
            link.probe = null
            let report = {}
            if (data !== 'pong') {
              try { report = JSON.parse(data) } catch { return }
            }
            this.stats?.(host, { ...report, rtt, senderSkipped: link.skipped })
          }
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
      link.partial = null
      link.receiving = false
      link.ws.send(value ? 'mute' : 'unmute')
      this.change(link.host, value ? 'muted' : 'connected')
    }
  }

  write(pcm) {
    if (this.muted) return
    for (const link of this.routes.values()) {
      const { ws, ready } = link
      if (!ready || ws.readyState !== 1) continue
      // Limit each link to 40 ms of pending PCM. Never queue behind a slow Mac.
      if (!pcm || ws.bufferedAmount >= 3840) {
        link.skipped += link.partial ? 20 : 10
        link.partial = null
        continue
      }
      if (link.fast) ws.send(pcm)
      else if (!link.partial) link.partial = pcm
      else {
        const pair = new Uint8Array(1920)
        pair.set(new Uint8Array(link.partial))
        pair.set(new Uint8Array(pcm), 960)
        link.partial = null
        ws.send(pair)
      }
    }
  }

  ping(now = Date.now()) {
    for (const link of this.routes.values()) {
      if (!link.ready) continue
      if (now - link.last > 8000) this.fail(link, 'Connection lost. Reconnect to resume.')
      else if (link.ready && link.ws.readyState === 1 && link.probe == null) {
        link.probe = performance.now()
        link.ws.send(link.fast ? 'probe' : 'ping')
      }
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
