import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:tls'
import { connect } from 'node:net'
import { once } from 'node:events'
import { Access } from '../lib/state.js'
import { relay } from '../lib/server.js'

export const peer = 'n0123456789ABC'
export const otherPeer = 'n9876543210ABC'
export const address = '100.88.77.66'

export function header(ip = address) {
  return Buffer.concat([
    Buffer.from('0d0a0d0a000d0a515549540a2111000c', 'hex'),
    Buffer.from(ip.split('.').map(Number)), Buffer.from('64400001c12324e3', 'hex')
  ])
}

// Local HTTPS proxy stands in for Tailscale. No test opens a tailnet port,
// touches the real access list, or starts the Core Audio receiver.
export async function harness(name = '127.0.0.1', overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wingsuit-test-'))
  const access = new Access(dir)
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
  const stats = { launches: 0, opened: 0, packets: 0, closed: 0, flushed: 0, nonzero: 0, maxSample: 0 }
  const peers = new Map([[address, peer], ['100.88.77.67', otherPeer]])
  const options = { ip: address, fail: false, linked: [] }
  const sockets = new Set()
  const tls = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, client => {
    const pipe = connect(server.server.address().port, '127.0.0.1')
    for (const socket of [client, pipe]) {
      sockets.add(socket)
      socket.on('close', () => { sockets.delete(socket); client.destroy(); pipe.destroy() })
      socket.on('error', () => socket.destroy())
    }
    pipe.write(header(options.ip))
    client.pipe(pipe).pipe(client)
  })
  tls.listen(0, '127.0.0.1')
  await once(tls, 'listening')
  const host = name + ':' + tls.address().port
  const server = relay({
    host, access, resolve: ip => peers.get(ip), tickMs: 50,
    linked: () => options.linked,
    async control(action) {
      stats[action] = (stats[action] || 0) + 1
      return action === 'close' ? 'closed' : 'running'
    },
    async combined(valid, launch) {
      if (!valid()) return 'cancelled'
      stats.firstLaunchPackets = stats.packets
      await launch()
      return 'running'
    },
    async launch() {
      stats.launches++
      if (options.failLaunch) throw Error('Simulated local error')
    },
    sink(ready, fail) {
      stats.opened++
      queueMicrotask(() => options.fail ? fail('Missing audio device') : ready())
      return {
        write(frame) {
          stats.packets++
          stats.lastSample = frame.readInt16LE(120)
          stats.maxSample = Math.max(stats.maxSample, stats.lastSample)
          if (frame.some(b => b !== 0)) stats.nonzero++
        },
        flush() { stats.flushed++ },
        close() { stats.closed++ }
      }
    },
    ...overrides
  })
  server.server.listen(0, '127.0.0.1')
  await once(server.server, 'listening')
  return {
    access, dir, options, server, peers, stats, host, origin: 'https://' + host,
    close() {
      for (const socket of sockets) socket.destroy()
      server.close()
      tls.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
