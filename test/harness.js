import { mkdtempSync, readFileSync, rmSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:tls'
import { connect } from 'node:net'
import { once } from 'node:events'

export const peer = 'n0123456789ABC'
export const otherPeer = 'n9876543210ABC'
export const address = '100.88.77.66'

function header(ip) {
  return Buffer.concat([
    Buffer.from('0d0a0d0a000d0a515549540a2111000c', 'hex'),
    Buffer.from(ip.split('.').map(Number)), Buffer.from('64400001c12324e3', 'hex')
  ])
}

// TLS stands in for Tailscale Serve. HTTP and WebSocket requests go through
// the Rust receiver. Only the network map and native outputs are simulated.
export async function harness(name = '127.0.0.1', benchmark = false) {
  const dir = mkdtempSync(join(tmpdir(), 'wingsuit-test-'))
  const save = (file, data) => {
    writeFileSync(join(dir, 'tmp'), JSON.stringify(data), { mode: 0o600 })
    renameSync(join(dir, 'tmp'), join(dir, file))
  }
  const ids = new Set()
  const persist = () => save('access.json', [...ids].map(id => ({ id })))
  const access = {
    allow(id) { ids.add(id); persist() },
    revoke(id) { ids.delete(id); persist() }
  }
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
  save('stats', { launches: 0, opened: 0, packets: 0, closed: 0, flushed: 0, nonzero: 0, maxSample: 0, status: 0 })
  const read = () => JSON.parse(readFileSync(join(dir, 'stats')))
  const stats = new Proxy({}, { get: (_, key) => read()[key] })
  const options = new Proxy({ ip: address, linked: [], peers: { [address]: peer, '100.88.77.67': otherPeer } }, {
    set(obj, key, value) { obj[key] = value; save('options', obj); return true }
  })
  save('options', options)
  const sockets = new Set()
  let port
  const tls = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, client => {
    const pipe = connect(port, '127.0.0.1')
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
  const child = spawn(join(process.env.CARGO_TARGET_DIR || 'target',benchmark ? 'release/examples/fixture' : 'debug/examples/fixture'), [dir,host],
    { env: { ...process.env, WINGSUIT_TEST_SILENCE: benchmark ? '1' : undefined }, stdio: ['ignore','pipe','inherit'] })
  function close() {
    for (const socket of sockets) socket.destroy()
    tls.close()
    child.kill()
    child.once('exit', () => rmSync(dir, { recursive:true, force:true }))
  }
  try {
    port = await new Promise((resolve,reject) => {
      child.on('error', reject)
      child.once('exit', () => reject(Error('Fixture stopped')))
      child.stdout.once('data', b => resolve(Number(b)))
    })
  } catch (err) { close(); throw err }
  const server = {
    server: { address: () => ({port}) },
    get active() { const s=read(); return s.opened > s.closed }
  }
  const traffic = () => [...sockets].filter(s => s.encrypted).reduce((total,s) => total + s.bytesRead + s.bytesWritten, 0)
  return { pid: child.pid, traffic, access, dir, options, server, stats, host, origin: 'https://' + host, close }
}
