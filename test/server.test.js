import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:https'
import { connect } from 'node:net'
import WebSocket from 'ws'
import { harness, peer, otherPeer, address } from './harness.js'

async function setup(t) {
  const h = await harness()
  t.after(() => h.close())
  h.access.allow(peer)
  return h
}

function http(h, path, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = request(h.origin + path, {
      rejectUnauthorized: false, agent: false, method: body == null ? 'GET' : 'POST',
      headers: { Origin: h.origin, ...headers }
    }, res => {
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

function client(h, command = 'start', origin = h.origin) {
  const socket = new WebSocket('wss://' + h.host + '/stream', { origin, rejectUnauthorized: false })
  socket.on('open', () => socket.send(command))
  return socket
}

test('pages, manifest and stream require device approval with no browser secrets', async t => {
  const h = await setup(t)
  const root = await http(h, '/')
  assert.equal(root.status, 200)
  assert.equal(root.headers['cache-control'], 'no-store')
  assert.match(root.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal((await http(h, '/access.json')).status, 403)
  assert.equal((await http(h, '/', { Host: 'other.test' })).status, 403)
  const info = await http(h, '/session', {}, '')
  assert.equal(info.status, 200)
  assert.deepEqual(JSON.parse(info.data), { busy: false })
  assert.equal((await http(h, '/pair', {}, '01234567')).status, 404)
  assert.equal((await http(h, '/forget', {}, '')).status, 404)
  assert.equal((await http(h, '/session', { Origin: 'https://other.test' }, '')).status, 403)
  const manifest = await http(h, '/manifest.webmanifest')
  assert.equal(manifest.headers['content-type'], 'application/manifest+json')
  assert.equal(JSON.parse(manifest.data).display, 'standalone')
  for (const { src } of JSON.parse(manifest.data).icons) assert.equal((await http(h, src)).status, 200)
  h.options.ip = '100.88.77.67'
  await assert.rejects(http(h, '/', { 'X-Forwarded-For': address, 'Tailscale-User-Login': 'same-user' }))
  await assert.rejects(http(h, '/manifest.webmanifest'))
  await once(client(h), 'error')
  assert.equal(h.stats.opened, 0)
  h.access.allow(otherPeer)
  const allowed = client(h)
  assert.equal(String((await once(allowed, 'message'))[0]), 'ready')
  allowed.send('stop')
  await once(allowed, 'close')
})

test('no raw HTTP or cross-site WebSocket bypass', async t => {
  const h = await setup(t)
  const raw = connect(h.server.server.address().port, '127.0.0.1')
  raw.write('GET / HTTP/1.1\r\nHost: ' + h.host + '\r\nX-Forwarded-For: ' + address + '\r\n\r\n')
  raw.resume()
  await once(raw, 'close')
  assert.equal(raw.bytesRead, 0)
  await once(client(h, 'start', 'https://other.test'), 'error')
  assert.equal(h.stats.opened, 0)
})

test('one live sender, audio framing, mute, and immediate CLI revocation', async t => {
  const h = await setup(t)
  const first = client(h)
  assert.equal(String((await once(first, 'message'))[0]), 'ready')
  assert.equal((await once(client(h), 'close'))[0], 4009)
  first.send(Buffer.alloc(1920))
  first.send('mute')
  first.send(Buffer.alloc(1920))
  first.send('unmute')
  first.send(Buffer.alloc(1920))
  first.send('ping')
  assert.equal(String((await once(first, 'message'))[0]), 'pong')
  assert.equal(h.stats.packets, 2)
  assert.equal(h.stats.flushed, 1)
  h.access.revoke(peer)
  assert.equal((await once(first, 'close'))[0], 4003)
  assert.equal(h.stats.closed, 1)
  assert(!h.server.active)
})

test('driver failure, malformed audio and lost network identity release the receiver', async t => {
  const h = await setup(t)
  h.options.fail = true
  assert.equal((await once(client(h), 'close'))[0], 4010)
  h.options.fail = false
  const bad = client(h)
  await once(bad, 'message')
  bad.send(Buffer.alloc(8))
  assert.equal((await once(bad, 'close'))[0], 4000)
  const live = client(h)
  await once(live, 'message')
  h.peers.clear()
  assert.equal((await once(live, 'close'))[0], 4003)
  assert.equal(h.stats.closed, 3)
})

test('start muted drops even unsolicited audio until unmute', async t => {
  const h = await setup(t)
  const muted = client(h, 'start-muted')
  await once(muted, 'message')
  muted.send(Buffer.alloc(1920, 1))
  muted.send('ping')
  await once(muted, 'message')
  assert.equal(h.stats.packets, 0)
  muted.send('unmute')
  muted.send(Buffer.alloc(1920, 1))
  muted.send('ping')
  await once(muted, 'message')
  assert.equal(h.stats.nonzero, 1)
  muted.send('stop')
  await once(muted, 'close')
})

test('stale clients must reload before using the new stream protocol', async t => {
  const h = await setup(t)
  assert.equal((await once(client(h, 'old-browser-token'), 'close'))[0], 4000)
  assert.equal(h.stats.opened, 0)
})

test('an abrupt browser loss frees the only source for another connection', async t => {
  const h = await setup(t)
  const first = client(h)
  await once(first, 'message')
  first.terminate()
  await once(first, 'close')
  for (let i = 0; i < 50 && h.server.active; i++) await new Promise(done => setTimeout(done, 10))
  assert(!h.server.active)
  const next = client(h)
  assert.equal(String((await once(next, 'message'))[0]), 'ready')
  next.send('stop')
  await once(next, 'close')
  assert.equal(h.stats.closed, 2)
})
