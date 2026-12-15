import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { WebSocketServer, WebSocket } from 'ws'
import { output, packetBytes } from './audio.js'
import { proxy } from './proxy.js'
import { openSkydive, showSkydive, startSkydive, controlSkydive } from './skydive.js'

const assets = new Map()
for (const [path, file, mime] of [
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/worklet.js', 'worklet.js', 'text/javascript'],
  ['/icon.svg', 'icon.svg', 'image/svg+xml'],
  ['/manifest.webmanifest', 'manifest.webmanifest', 'application/manifest+json'],
  ['/apple-touch-icon.png', 'apple-touch-icon.png', 'image/png'],
  ['/icon-192.png', 'icon-192.png', 'image/png'],
  ['/icon-512.png', 'icon-512.png', 'image/png'],
  ['/bricolage.woff2', 'bricolage.woff2', 'font/woff2'],
  ['/fleet.js', 'fleet.js', 'text/javascript'],
  ['/preferences.js', 'preferences.js', 'text/javascript']
]) assets.set(path, { data: readFileSync(new URL('../web/' + file, import.meta.url)), mime })

function reply(res, status, body = {}, type = 'application/json') {
  const extra = res.destinations?.map(host => 'https://' + host + ' wss://' + host).join(' ') || ''
  res.writeHead(status, {
    'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' wss://" +
      res.req.headers.host + ' ' + extra + "; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  })
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

export function relay({ host, resolve, access, refresh = async () => {}, sink = output, launch = openSkydive, control = controlSkydive, combined = startSkydive, linked = () => [], tickMs = 1000 }) {
  const origin = 'https://' + host
  const ws = new WebSocketServer({ noServer: true, maxPayload: packetBytes, perMessageDeflate: false })
  let active = null, launching = false, nextLaunch = 0
  function approved(ip) {
    const id = resolve(ip)
    return access.permits(id) ? id : null
  }
  function trusted(origin) {
    return origin === 'https://' + host || linked().some(other => origin === 'https://' + other)
  }
  function identify(req) {
    if (req.headers.host !== host || (req.headers.origin && !trusted(req.headers.origin))) return
    return approved(req.socket.peerIP)
  }

  const http = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    try {
      await refresh()
      const id = identify(req)
      if (!id) return reply(res, 403)
      const source = req.headers.origin
      const remote = source && source !== origin
      const asset = assets.get(req.url)
      if (req.method === 'GET' && asset && !remote) {
        if (req.url === '/') res.destinations = linked()
        return reply(res, 200, asset.data, asset.mime)
      }
      if (!source || !trusted(source)) return reply(res, 403)
      if (remote) {
        res.setHeader('Access-Control-Allow-Origin', source)
        res.setHeader('Vary', 'Origin')
      }
      if (req.method === 'OPTIONS' && ['/session', '/skydive'].includes(req.url)) {
        if (req.headers['access-control-request-method'] !== 'POST') return reply(res, 403)
        res.setHeader('Access-Control-Allow-Methods', 'POST')
        res.setHeader('Access-Control-Allow-Headers', 'X-Wingsuit-Action')
        return reply(res, 204)
      }
      if (req.method !== 'POST') return reply(res, 403)
      if (req.url === '/session') return reply(res, 200, {
        busy: !!active, ...(!remote && { receivers: linked() })
      })
      if (req.url !== '/skydive') return reply(res, 404)
      const action = req.headers['x-wingsuit-action']
      if (!['open','start','voice-off','close','status'].includes(action) ||
          req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) {
        return reply(res, 400)
      }
      if (active && active.device !== id) return reply(res, 409)
      const original = active
      const muteCount = original?.muteCount
      const valid = () => (!active || active.device === id) && identify(req) === id && !res.destroyed
      const live = () => original && active === original && original.receiving &&
        original.muteCount === muteCount && valid()
      if (action === 'start' && !live()) return reply(res, 409)
      if (launching || Date.now() < nextLaunch) return reply(res, 429)
      launching = true
      nextLaunch = Date.now() + (action === 'open' ? 2000 : 600)
      try {
        if (action === 'open') {
          const state = await showSkydive({ open: launch, control, valid, openOnly: true })
          return reply(res, 200, { state })
        }
        const state = action === 'start' ? await combined(live, launch, control) : await control(action)
        return reply(res, 200, { state })
      } catch {
        return reply(res, 503)
      } finally { launching = false }
    } catch {
      if (!res.headersSent) reply(res, 503)
      else res.destroy()
    }
  })
  http.on('connection', socket => socket.setTimeout(10_000, () => socket.destroy()))
  http.on('upgrade', async (req, socket, head) => {
    socket.pause()
    try {
      await refresh()
      if (socket.destroyed) return
      const id = identify(req)
      if (!id || !trusted(req.headers.origin) || req.url !== '/stream') return socket.destroy()
      socket.setTimeout(0)
      ws.handleUpgrade(req, socket, head, client => attach(client, id, socket.peerIP, req.headers.origin))
      socket.resume()
    } catch { socket.destroy() }
  })

  function attach(client, id, ip, source) {
    let started = false, receiver, ready = false, muted = false, closed = false
    let last = Date.now(), budget = 80, refill = last
    function valid() { return approved(ip) === id && trusted(source) }
    function end(reason, code = 4000) {
      if (closed) return
      closed = true
      clearInterval(timer)
      if (active === client) active = null
      receiver?.close()
      if (client.readyState === WebSocket.OPEN) client.close(code, reason)
    }
    const timer = setInterval(() => {
      try {
        if (Date.now() - last > (started ? 12000 : 4000)) return end('Connection timed out')
        if (!valid()) end('Device access ended', 4003)
      } catch { end('Could not verify device', 4003) }
    }, tickMs)
    client.on('close', () => end('Closed'))
    client.on('error', () => end('Connection lost'))
    client.on('message', (data, binary) => {
      if (closed) return
      try {
        last = Date.now()
        budget = Math.min(80, budget + (last - refill) * 0.065) - 1
        refill = last
        if (budget < 0) return end('Too many messages')
        if (!started) {
          if (!valid()) return end('Device access ended', 4003)
          const command = binary ? '' : data.toString()
          if (!['start', 'start-muted'].includes(command)) return end('Reload Wingsuit to update')
          muted = command === 'start-muted'
          started = true
          if (active) return end('Another microphone is connected', 4009)
          client.device = id
          client.muteCount = 0
          active = client
          receiver = sink(() => {
            if (closed) return
            ready = true
            client.send('ready')
          }, msg => end(msg, 4010))
          return
        }
        if (!ready) return end('Receiver is starting')
        if (binary) {
          if (data.length !== packetBytes) return end('Invalid audio frame')
          if (!muted) {
            receiver.write(data)
            if (!client.receiving) {
              client.receiving = true
              client.send('receiving')
            }
          }
          return
        }
        switch (data.toString()) {
          case 'mute': client.muteCount++; client.receiving = false; muted = true; receiver.flush(); break
          case 'unmute': muted = false; break
          case 'ping': client.send('pong'); break
          case 'stop': end('Stopped', 1000); break
          default: end('Unknown command')
        }
      } catch { end('Receiver error') }
    })
  }
  const server = proxy(http, async ip => {
    if (!access.read().length) return false
    await refresh()
    return approved(ip)
  })
  return {
    server,
    get active() { return !!active },
    close() {
      for (const client of ws.clients) client.terminate()
      server.disconnect()
      if (server.listening) server.close()
      ws.close()
    }
  }
}
