import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:https'
import { readFileSync, readdirSync } from 'node:fs'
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
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const bytes = Buffer.concat(chunks)
        resolve({ status: res.statusCode, headers: res.headers, bytes, data: bytes.toString() })
      })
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
  assert.deepEqual(JSON.parse(info.data), { frameMs: 10, frameSizes: [5,10,20], busy: false, receivers: [] })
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
  // An immediate rejection with unread bytes may end with TCP reset.
  await new Promise((resolve, reject) => {
    raw.once('error', error => { if (error.code !== 'ECONNRESET') reject(error) })
    raw.once('close', resolve)
  })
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
  assert.equal(String((await once(first, 'message'))[0]), 'receiving')
  first.send('mute')
  first.send(Buffer.alloc(1920))
  first.send('unmute')
  first.send(Buffer.alloc(1920))
  assert.equal(String((await once(first, 'message'))[0]), 'receiving')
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
  h.options.peers = {}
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
  assert.equal(String((await once(muted, 'message'))[0]), 'receiving')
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

const launchHeaders = { 'X-Wingsuit-Action': 'open' }

test('Skydive requires device approval, exact origin and an explicit empty action', async t => {
  const h = await setup(t)
  assert.equal((await http(h, '/skydive', launchHeaders)).status, 403)
  assert.equal((await http(h, '/skydive', {}, '')).status, 400)
  assert.equal((await http(h, '/skydive', launchHeaders, 'unexpected')).status, 400)
  assert.equal((await http(h, '/skydive?extra=1', launchHeaders, '')).status, 404)
  for (const Origin of ['null', '', 'https://example.org']) {
    assert.equal((await http(h, '/skydive', { ...launchHeaders, Origin }, '')).status, 403)
  }
  h.options.ip = '100.88.77.67'
  await assert.rejects(http(h, '/skydive', launchHeaders, ''))
  assert.equal(h.stats.launches, 0)
  h.options.ip = address
  assert.equal((await http(h, '/skydive', launchHeaders, '')).status, 200)
  assert.equal((await http(h, '/skydive', launchHeaders, '')).status, 429)
  assert.equal(h.stats.launches, 1)
  assert(!h.server.active)
  h.access.revoke(peer)
  await assert.rejects(http(h, '/skydive', launchHeaders, ''))
})

test('only the sending device can open Skydive during its stream, with no audio changes', async t => {
  const h = await setup(t)
  h.access.allow(otherPeer)
  const stream = client(h, 'start-muted')
  await once(stream, 'message')
  h.options.ip = '100.88.77.67'
  assert.equal((await http(h, '/skydive', launchHeaders, '')).status, 409)
  h.options.ip = address
  assert.equal((await http(h, '/skydive', launchHeaders, '')).status, 200)
  assert.equal(h.stats.launches, 1)
  stream.send(Buffer.alloc(1920, 1))
  stream.send('ping')
  await once(stream, 'message')
  assert.equal(h.stats.packets, 0)
  assert(h.server.active)
  stream.send('stop')
  await once(stream, 'close')
})

test('Skydive launch failures do not disclose local details', async t => {
  const h = await setup(t)
  h.options.failLaunch = true
  const response = await http(h, '/skydive', launchHeaders, '')
  assert.equal(response.status, 503)
  assert.equal(response.data, '{}')
})

test('linked dashboards require exact origins and independent sender approval', async t => {
  const h = await setup(t)
  const origin = 'https://home.test.ts.net:9443'
  const Origin = origin
  const actions = { Origin, 'X-Wingsuit-Action': 'status' }
  assert.equal((await http(h, '/skydive', actions, '')).status, 403)
  h.options.linked = ['home.test.ts.net:9443']
  const page = await http(h, '/')
  assert.match(page.headers['content-security-policy'], /wss:\/\/home\.test\.ts\.net:9443/)
  const session = await http(h, '/session', { Origin }, '')
  assert.equal(session.headers['access-control-allow-origin'], origin)
  assert.deepEqual(JSON.parse(session.data), { frameMs: 10, frameSizes: [5,10,20], busy: false })
  assert.equal((await http(h, '/skydive', actions, '')).status, 200)
  for (const bad of ['http://home.test.ts.net:9443','https://home.test.ts.net','https://unknown.test.ts.net:9443']) {
    assert.equal((await http(h, '/session', { Origin: bad }, '')).status, 403)
  }
  h.options.ip = '100.88.77.67'
  await assert.rejects(http(h, '/session', { Origin }, ''))
  h.options.ip = address
  const live = client(h, 'start', origin)
  await once(live, 'message')
  h.options.linked = []
  assert.equal((await once(live, 'close'))[0], 4003)
  assert(!h.server.active)
})

test('combined launch requires actual unmuted audio and rejects remote authorization commands', async t => {
  const h = await setup(t)
  const send = action => http(h, '/skydive', { 'X-Wingsuit-Action': action }, '')
  for (const action of ['authorize', 'listen', 'access', 'voice', 'voice-off', 'voice-on', 'arbitrary']) assert.equal((await send(action)).status, 400)
  assert.equal((await send('start')).status, 409)
  const live = client(h, 'start-muted')
  await once(live, 'message')
  assert.equal((await send('start')).status, 409)
  live.send('unmute')
  live.send(Buffer.alloc(1920))
  assert.equal(String((await once(live, 'message'))[0]), 'receiving')
  assert.equal((await send('start')).status, 200)
  assert.equal(h.stats.firstLaunchPackets, 1)
  live.send('stop')
  await once(live, 'close')
})

test('mute during a pending launch cancels the open request even after an immediate unmute', async t => {
  const h = await setup(t)
  h.options.slow = true
  const live = client(h)
  await once(live, 'message')
  live.send(Buffer.alloc(1920))
  await once(live, 'message')
  const pending = http(h, '/skydive', { 'X-Wingsuit-Action': 'start' }, '')
  while (!h.stats.status) await new Promise(done => setTimeout(done, 5))
  live.send('mute')
  live.send('unmute')
  live.send(Buffer.alloc(1920))
  assert.equal(String((await once(live, 'message'))[0]), 'receiving')
  assert.deepEqual(JSON.parse((await pending).data), { state: 'cancelled' })
  live.send('stop')
  await once(live, 'close')
})

test('a second approved sender cannot change or close the active sender’s Skydive', async t => {
  const h = await setup(t)
  h.access.allow(otherPeer)
  const live = client(h)
  await once(live, 'message')
  live.send(Buffer.alloc(1920))
  await once(live, 'message')
  h.options.ip = '100.88.77.67'
  for (const action of ['open', 'start', 'status', 'close', 'start-voice', 'resume', 'continue', 'enable-voice', 'mute-voice']) {
    const res = await http(h, '/skydive', { 'X-Wingsuit-Action': action }, '')
    assert.equal(res.status, 409)
  }
  assert.equal(h.stats.launches, 0)
  assert(!h.stats.close)
  assert.equal(h.stats.closed, 0)
  live.send('stop')
  await once(live, 'close')
})

test('the embedded dashboard, worklet, PWA assets and font match the original files', async t => {
  const h = await setup(t)
  const web = new URL('../web/', import.meta.url)
  for (const file of readdirSync(web).filter(f => /\.(html|js|css|png|svg|webmanifest|woff2)$/.test(f))) {
    const res = await http(h, file === 'index.html' ? '/' : '/' + file)
    assert.equal(res.status, 200, file)
    assert.deepEqual(res.bytes, readFileSync(new URL(file, web)), file)
  }
})

test('optional controls need opt-in, an active sender and fresh unmuted audio', async t => {
  const h = await setup(t)
  const send = action => http(h, '/skydive', { 'X-Wingsuit-Action': action }, '')
  const live = client(h)
  await once(live, 'message')
  for (const action of ['continue', 'resume', 'enable-voice', 'start-voice']) assert.equal((await send(action)).status, 409)
  live.send(Buffer.alloc(1920))
  await once(live, 'message')
  assert.equal((await send('resume')).status, 503)
  h.options.controls = true
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.deepEqual(JSON.parse((await send('start-voice')).data), { state: 'listening' })
  assert.equal(h.stats['control-voice'], 1)
  assert.equal(h.stats.firstLaunchPackets, 1)
  live.send('mute')
  while (!h.stats.flushed) await new Promise(resolve => setTimeout(resolve, 5))
  for (const action of ['continue', 'resume', 'enable-voice', 'start-voice']) assert.equal((await send(action)).status, 409)
  live.send('stop')
  await once(live, 'close')
})

test('cold background launcher reopens once and reports a pause without pressing any button', async t => {
  const h = await setup(t)
  h.options.cold = true
  h.options.controls = true
  h.options.panel = 'weekly-86'
  const live = client(h)
  await once(live, 'message')
  live.send(Buffer.alloc(1920))
  await once(live, 'message')
  const response = await http(h, '/skydive', { 'X-Wingsuit-Action': 'start-voice' }, '')
  assert.deepEqual(JSON.parse(response.data), { state: 'weekly-86' })
  assert.equal(h.stats.launches, 2)
  for (const key of ['voice', 'continue', 'resume']) assert.equal(h.stats['control-' + key], undefined)
  live.send('stop')
  await once(live, 'close')
})

for (const ms of [5, 10, 20]) test(ms + ' ms packets, live metrics, mute and strict framing', async t => {
  const h = await setup(t)
  const s = client(h, 'muted-' + ms)
  await once(s, 'message')
  s.send(Buffer.alloc(ms * 96))
  s.send('unmute')
  s.send(Buffer.alloc(ms * 96))
  assert.equal(String((await once(s, 'message'))[0]), 'receiving')
  assert.equal(h.stats.frameMs, ms)
  assert.equal(h.stats.packets, 1)
  s.send('probe')
  const report = JSON.parse((await once(s, 'message'))[0])
  assert.deepEqual(report, { queued:18, target:30, jitter:0, skipped:0, underruns:0 })
  s.send(Buffer.alloc(ms === 20 ? 960 : 1920))
  assert.equal((await once(s,'close'))[0], 4000)
})
