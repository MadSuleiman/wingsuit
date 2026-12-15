import test from 'node:test'
import assert from 'node:assert/strict'
import { statSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { Access } from '../lib/state.js'
import { normalizePrefs, defaults, elapsed, gainFactor, autoStopAt } from '../web/preferences.js'
import { decode } from '../lib/proxy.js'
import { network, select, checkPort, serveArgs } from '../lib/tailscale.js'
import { address, peer, otherPeer, header } from './harness.js'

function store(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wingsuit-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return new Access(dir)
}

test('device approval persists, is idempotent and revocable without browser state', t => {
  const a = store(t)
  assert.deepEqual(a.read(), [])
  assert.equal(a.permits(peer), false)
  a.allow(peer)
  a.allow(peer)
  assert(a.permits(peer))
  assert(!a.permits(otherPeer))
  assert.deepEqual(a.read(), [{ id: peer }])
  assert.equal(statSync(a.path).mode & 0o777, 0o600)
  a.revoke(peer)
  assert(!a.permits(peer))
})

test('upgrade keeps both used and unused approvals and removes old secrets', t => {
  const a = store(t)
  a.update(data => data.push({ id: peer, session: 'old' }, { id: otherPeer, pair: { hash: 'old' } }))
  a.migrate()
  a.migrate()
  assert.deepEqual(JSON.parse(readFileSync(a.path)), [{ id: peer }, { id: otherPeer }])
  assert(a.permits(peer))
  assert(a.permits(otherPeer))
})

test('invalid state and ambiguous identities fail closed', t => {
  const a = store(t)
  writeFileSync(a.path, '[{}]')
  assert.throws(() => a.read())
  assert.throws(() => select([{ id: peer, name: 'pc', ips: [] }, { id: otherPeer, name: 'pc', ips: [] }], 'pc'))
})

test('PROXY v2 parses fragments, IPv4, IPv6 and optional extensions', () => {
  const v4 = header()
  for (let i = 0; i < v4.length; i++) assert.equal(decode(v4.subarray(0, i)), undefined)
  assert.deepEqual(decode(v4), { ip: address, size: 28 })
  const v6 = Buffer.concat([v4.subarray(0, 13), Buffer.from('210027fd7a115ca1e000000000000000000001', 'hex'), Buffer.alloc(23)])
  assert.deepEqual(decode(v6), { ip: 'fd7a:115c:a1e0::1', size: 55 })
  assert.throws(() => decode(Buffer.from('GET / HTTP/1.1\r\nHost: test')))
  for (const [pos, bad] of [[12, 0x20], [13, 0x12], [14, 0x03], [15, 0x00]]) {
    const broken = Buffer.from(v4)
    broken[pos] = bad
    assert.throws(() => decode(broken))
  }
})

test('Tailscale peers require stable unique addresses and valid network membership', () => {
  const item = { ID: peer, DNSName: 'phone.test.ts.net.', InNetworkMap: true, TailscaleIPs: [address] }
  const status = { BackendState: 'Running', Self: { ID: 'self', Online: true, DNSName: 'mini.test.ts.net.' },
    Peer: { a: item, b: { ...item, ID: otherPeer, Expired: true } } }
  const n = network(status)
  assert.equal(n.host, 'mini.test.ts.net:9443')
  assert.equal(n.byIP.get(address), peer)
  assert.equal(select(n.peers, 'phone').id, peer)
  status.Peer.b.Expired = false
  assert.equal(network(status).byIP.get(address), null)
  status.BackendState = 'Stopped'
  assert.throws(() => network(status))
})

test('only foreground Serve uses the dedicated port and existing routes are protected', () => {
  checkPort({ TCP: { 443: {} } })
  assert.throws(() => checkPort({ Foreground: { tmp: { TCP: { 9443: {} } } } }))
  assert.throws(() => checkPort({ AllowFunnel: { 'mini.test.ts.net:9443': true } }))
  assert.deepEqual(serveArgs(8000), ['serve', '--proxy-protocol=2', '--tls-terminated-tcp=9443', 'tcp://127.0.0.1:8000'])
})

for (const sampleRate of [44100, 48000, 96000]) {
  test('worklet converts ' + sampleRate + ' Hz to 20 ms bounded PCM and respects mute', () => {
    const packets = []
    let capture
    runInNewContext(readFileSync(new URL('../web/worklet.js', import.meta.url), 'utf8'), {
      sampleRate, currentTime: 0,
      AudioWorkletProcessor: class { port = { postMessage: m => packets.push(new Int16Array(m.pcm)) } },
      registerProcessor(name, Class) { capture = new Class() }
    })
    const chunk = new Float32Array(128).fill(0.5)
    for (let i = 0; i < sampleRate; i += 128) capture.process([[chunk]])
    assert.equal(packets.length, 50)
    assert(packets.every(p => p.length === 960 && p[900] === 16384))
    capture.port.onmessage({ data: true })
    for (let i = 0; i < 50; i++) capture.process([[chunk]])
    assert.equal(packets.length, 50)
  })
}

test('network cache coalesces requests, expires and rejects a changed receiver', async () => {
  const { directory, normalize, verifyRoute } = await import('../lib/tailscale.js')
  const original = { self: 'self', host: 'mini.test.ts.net:9443', byIP: new Map([[address, peer]]) }
  let time = 0, calls = 0, next = original
  const d = directory(original, async () => { calls++; if (!next) throw Error('offline'); return next }, () => time)
  assert.equal(d.resolve(address), peer)
  time = 6000
  await Promise.all([d.refresh(), d.refresh(), d.refresh()])
  assert.equal(calls, 1)
  time += 13000
  assert.equal(d.resolve(address), undefined)
  next = { ...original, self: 'newnode' }
  await d.refresh()
  assert.equal(d.resolve(address), undefined)
  time += 5001
  next = original
  await d.refresh()
  assert.equal(d.resolve(address), peer)
  time += 5001
  next = null
  await d.refresh()
  assert.equal(d.resolve(address), undefined)
  assert.equal(normalize('::ffff:6458:4d42'), address)
  const route = { TCPForward: '127.0.0.1:8090', ProxyProtocol: 2, TerminateTLS: 'mini.test.ts.net' }
  const config = { Foreground: { instance: { TCP: { 9443: route } } } }
  assert(verifyRoute(config, 8090, original.host))
  assert(!verifyRoute(config, 8091, original.host))
  route.ProxyProtocol = 1
  assert(!verifyRoute(config, 8090, original.host))
  route.ProxyProtocol = 2
  config.AllowFunnel = { [original.host]: true }
  assert(!verifyRoute(config, 8090, original.host))
})

test('only valid browser settings are restored, gain is bounded and timers are optional', () => {
  assert.deepEqual(normalizePrefs(null), defaults)
  const restored = normalizePrefs({ theme: 'forest', gain: 35, startMuted: true,
    limit: -1, wake: 'false', noiseSuppression: false, session: 'old' })
  assert.deepEqual(restored, { ...defaults, gain: 12, startMuted: true, noiseSuppression: false })
  assert.equal(normalizePrefs({ gain: -500 }).gain, -12)
  assert.equal(gainFactor(0), 1)
  assert(Math.abs(gainFactor(6) - 2) < .01)
  assert.equal(autoStopAt(6000, 0), Infinity)
  assert.equal(autoStopAt(6000, 5), 306000)
  assert.equal(elapsed(60123), '01:00')
})

test('Mac links bind stable IDs to unique current tailnet names without approving senders', async t => {
  const { Links } = await import('../lib/state.js')
  const dir = mkdtempSync(join(tmpdir(), 'wingsuit-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const links = new Links(dir)
  const sender = new Access(dir)
  const data = { BackendState: 'Running', Self: { ID: 'self', Online: true, DNSName: 'home.test.ts.net.' },
    Peer: { b: { ID: peer, OS: 'macOS', InNetworkMap: true, DNSName: 'studio.test.ts.net.' } } }
  links.allow(peer)
  assert(!sender.permits(peer))
  assert.deepEqual(links.hosts(network(data).peers), ['studio.test.ts.net:9443'])
  data.Peer.b.OS = 'windows'
  assert.deepEqual(links.hosts(network(data).peers), [])
  data.Peer.b.OS = 'macOS'
  data.Peer.b.DNSName = 'studio.other.ts.net.'
  assert.deepEqual(links.hosts(network(data).peers), [])
  data.Peer.b.DNSName = 'studio.test.ts.net.'
  data.Peer.c = { ...data.Peer.b, ID: otherPeer }
  assert.deepEqual(links.hosts(network(data).peers), [])
  delete data.Peer.b
  assert.deepEqual(links.hosts(network(data).peers), [])
})
