// One browser capture, one independent connection per destination. A stalled
// receiver loses its own late packets and cannot hold up the other Macs.
export class Fleet {
  constructor({ onChange, onEmpty, onReady, onAudio, onStats, frameMs = 10, capabilities = () => ({ frameSizes: [5,10,20] }), socket = url => new WebSocket(url) }) {
    this.change = onChange
    this.empty = onEmpty
    this.ready = onReady
    this.audio = onAudio
    this.socket = socket
    this.frameMs = frameMs
    this.capabilities = capabilities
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
      // Older receivers support either 10 ms with diagnostics or legacy 20 ms.
      const info = this.capabilities(host)
      const modern = info?.frameSizes?.includes(this.frameMs)
      const ms = modern ? this.frameMs : info?.frameMs === 10 && this.frameMs <= 10 ? 10 : 20
      const diagnostic = modern || ms === 10
      const link = { host, ms, diagnostic, pending: 0, skipped: 0, last: Date.now(), ready: false, receiving: false }
      this.routes.set(host, link)
      this.change(host, 'connecting')
      try {
        const ws = link.ws = this.socket('wss://' + host + '/stream')
        const current = () => this.routes.get(host) === link
        ws.onopen = () => {
          if (!current()) return
          link.initialMute = this.muted
          ws.send(diagnostic ? (this.muted ? 'muted-' : 'start-') + ms
            : (this.muted ? 'start-muted' : 'start'))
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
      link.pending = 0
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
      if (!pcm || ws.bufferedAmount + link.ms * 96 > 3840) {
        link.skipped += this.frameMs + link.pending / 96
        link.pending = 0
        continue
      }
      if (link.ms === this.frameMs) ws.send(pcm)
      else {
        // Only older receivers need aggregation. Never reuse a pre-mute fragment.
        if (!link.pending) link.partial = new Uint8Array(link.ms * 96)
        link.partial.set(new Uint8Array(pcm), link.pending)
        link.pending += pcm.byteLength
        if (link.pending === link.partial.length) {
          ws.send(link.partial)
          link.pending = 0
        }
      }
    }
  }

  ping(now = Date.now()) {
    for (const link of this.routes.values()) {
      if (!link.ready) continue
      if (now - link.last > 8000) this.fail(link, 'Connection lost. Reconnect to resume.')
      else if (link.ready && link.ws.readyState === 1 && link.probe == null) {
        link.probe = performance.now()
        link.ws.send(link.diagnostic ? 'probe' : 'ping')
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
