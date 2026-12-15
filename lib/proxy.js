import { createServer } from 'node:net'
import { normalize } from './tailscale.js'

const signature = Buffer.from('0d0a0d0a000d0a515549540a', 'hex')

// A TCP connection from Tailscale Serve begins with exactly one PROXY v2
// record. No address supplied in an HTTP header is used for authorization.
export function decode(header) {
  if (header.length < 16) return
  if (!header.subarray(0, 12).equals(signature) || header[12] !== 0x21) throw Error('PROXY v2 required')
  const length = header.readUInt16BE(14)
  const family = header[13]
  const minimum = { 0x11: 12, 0x21: 36 }[family]
  if (!minimum || length < minimum || length > 512) throw Error('Invalid TCP address block')
  if (header.length < 16 + length) return
  const ip = family === 0x11 ? header.subarray(16, 20).join('.') :
    Array.from({ length: 8 }, (_, i) => header.readUInt16BE(16 + i * 2).toString(16)).join(':')
  return { ip: normalize(ip), size: 16 + length }
}

export function proxy(http, authorize) {
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    const timeout = setTimeout(() => socket.destroy(), 5000)
    socket.on('close', () => { sockets.delete(socket); clearTimeout(timeout) })
    let bytes = Buffer.alloc(0)
    async function receive(chunk) {
      try {
        bytes = Buffer.concat([bytes, chunk])
        const result = decode(bytes)
        if (!result) return
        clearTimeout(timeout)
        socket.pause()
        socket.off('data', receive)
        socket.peerIP = result.ip
        if (!await authorize(socket.peerIP) || socket.destroyed) return socket.destroy()
        if (bytes.length > result.size) socket.unshift(bytes.subarray(result.size))
        http.emit('connection', socket)
        socket.resume()
      } catch {
        socket.destroy()
      }
    }
    socket.on('data', receive)
  })
  server.maxConnections = 64
  server.disconnect = () => { for (const socket of sockets) socket.destroy() }
  return server
}
