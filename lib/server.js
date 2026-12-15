import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { WebSocketServer, WebSocket } from 'ws'
import { output, packetBytes } from './audio.js'
import { proxy } from './proxy.js'

const assets = new Map()
for (const [path, file, mime] of [
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/worklet.js', 'worklet.js', 'text/javascript'],
  ['/icon.svg', 'icon.svg', 'image/svg+xml']
]) assets.set(path, { data: readFileSync(new URL('../web/' + file, import.meta.url)), mime })

function reply(res, status, body = {}, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' wss://" +
      res.req.headers.host + "; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  })
  res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

export function relay({ host, resolve, access, refresh = async () => {}, sink = output, tickMs = 1000 }) {
  const origin = 'https://' + host
  const ws = new WebSocketServer({ noServer: true, maxPayload: packetBytes, perMessageDeflate: false })
  let active = null
  function approved(ip) {
    const id = resolve(ip)
    return id && access.read().some(d => d.id === id) ? id : null
  }
  function identify(req) {
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return
    return approved(req.socket.peerIP)
  }

  const http = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    try {
      const id = identify(req)
      if (!id) return reply(res, 403)
      const asset = assets.get(req.url)
      if (req.method === 'GET' && asset) return reply(res, 200, asset.data, asset.mime)
      if (req.method !== 'POST' || req.headers.origin !== origin) return reply(res, 403)
      if (req.url === '/session' || req.url === '/forget') {
        const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]
        if (req.url === '/forget') {
          access.forget(id, token)
          return reply(res, 200)
        }
        return reply(res, 200, { paired: access.permits(id, token), busy: !!active })
      }
      if (req.url !== '/pair') return reply(res, 404)
      if (req.headers['content-length'] !== '8') return reply(res, 400)
      let code = ''
      for await (const chunk of req) code += chunk.toString()
      if (id !== identify(req)) return reply(res, 403)
      const token = access.redeem(id, code)
      return token ? reply(res, 200, { token }) : reply(res, 403)
    } catch {
      if (!res.headersSent) reply(res, 503)
      else res.destroy()
    }
  })
  http.on('connection', socket => socket.setTimeout(10_000, () => socket.destroy()))
  http.on('upgrade', (req, socket, head) => {
    try {
      const id = identify(req)
      if (!id || req.headers.origin !== origin || req.url !== '/stream') return socket.destroy()
      socket.setTimeout(0)
      ws.handleUpgrade(req, socket, head, client => attach(client, id, socket.peerIP))
    } catch { socket.destroy() }
  })

  function attach(client, id, ip) {
    let token, receiver, ready = false, muted = false, closed = false
    let last = Date.now(), budget = 80, refill = last
    function valid() { return resolve(ip) === id && access.permits(id, token) }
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
        if (Date.now() - last > (token ? 12000 : 4000)) return end('Connection timed out')
        if (token && !valid()) end('Device access ended', 4003)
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
        if (!token) {
          token = binary ? '' : data.toString()
          if (!valid()) return end('Pair this browser again', 4003)
          if (active) return end('Another microphone is connected', 4009)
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
          if (!muted) receiver.write(data)
          return
        }
        switch (data.toString()) {
          case 'mute': muted = true; receiver.flush(); break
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
