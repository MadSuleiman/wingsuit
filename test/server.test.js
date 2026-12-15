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
  h.token = h.access.redeem(peer, h.access.issue(peer))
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

function client(h, token = h.token, origin = h.origin) {
  const socket = new WebSocket('wss://' + h.host + '/stream', { origin, rejectUnauthorized: false })
  socket.on('open', () => socket.send(token))
  return socket
}

test('private pages, origin, host, pairing and wrong-device replay', async t => {
  const h = await setup(t)
  const root = await http(h, '/')
  assert.equal(root.status, 200)
  assert.equal(root.headers['cache-control'], 'no-store')
  assert.match(root.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal((await http(h, '/access.json')).status, 403)
  assert.equal((await http(h, '/', { Host: 'other.test' })).status, 403)
  const code = h.access.issue(peer)
  assert.equal((await http(h, '/pair', { Origin: 'https://other.test' }, code)).status, 403)
  const token = JSON.parse((await http(h, '/pair', {}, code)).data).token
  assert(h.access.permits(peer, token))
  assert.equal((await http(h, '/pair', {}, code)).status, 403)
  h.options.ip = '100.88.77.67'
  await assert.rejects(http(h, '/', { 'X-Forwarded-For': address, 'Tailscale-User-Login': 'same-user' }))
  h.access.allow(otherPeer)
  assert.equal((await once(client(h, token), 'close'))[0], 4003)
  assert.equal(h.stats.opened, 0)
})

test('no raw HTTP or cross-site WebSocket bypass', async t => {
  const h = await setup(t)
  const raw = connect(h.server.server.address().port, '127.0.0.1')
  raw.write('GET / HTTP/1.1\r\nHost: ' + h.host + '\r\nX-Forwarded-For: ' + address + '\r\n\r\n')
  raw.resume()
  await once(raw, 'close')
  assert.equal(raw.bytesRead, 0)
  await once(client(h, h.token, 'https://other.test'), 'error')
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

test('forget invalidates the browser credential while keeping device approval', async t => {
  const h = await setup(t)
  const auth = { Authorization: 'Bearer ' + h.token }
  await http(h, '/forget', { Authorization: 'Bearer wrong' }, '')
  assert(h.access.permits(peer, h.token))
  const result = await http(h, '/forget', auth, '')
  assert.equal(result.status, 200)
  assert(!h.access.permits(peer, h.token))
  assert.equal(h.access.issue(peer).length, 8)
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
