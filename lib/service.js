import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { join } from 'node:path'
import { readFileSync, rmSync, existsSync } from 'node:fs'
import { Access, Links, root, writeJSON } from './state.js'
import { snapshot, directory, checkPort, serveArgs, tailscale, tsJSON, verifyRoute, cliEnv } from './tailscale.js'
import { relay } from './server.js'

export const statusFile = join(root, 'service.json')
export const stopFile = join(root, 'service.stop')

async function initialNetwork() {
  // An opt-in login job can start before the user's VPN client has connected.
  for (let i = 0; ; i++) {
    try { return await Promise.all([snapshot(), tsJSON('serve', 'status')]) }
    catch (err) {
      if (!process.env.WINGSUIT_LOGIN || i >= 20) throw err
      await wait(3000)
    }
  }
}

// Keep Serve in the foreground. Its route belongs to this child process and
// vanishes when the session ends. Never write a global Serve configuration.
export async function run() {
  const access = new Access()
  access.migrate()
  const [network, config] = await initialNetwork()
  checkPort(config)
  const peers = directory(network)
  const links = new Links()
  const app = relay({ host: network.host, access, ...peers, linked: () => links.hosts(peers.members()) })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  const localPort = app.server.address().port
  const child = spawn(tailscale, serveArgs(localPort), { env: cliEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  let ended = false, stopping = false, timer, published = false, active
  const done = new Promise(resolve => {
    function finish() {
      ended = true
      app.close()
      clearInterval(timer)
      if (published) {
        rmSync(stopFile, { force: true })
        rmSync(statusFile, { force: true })
      }
      resolve()
    }
    child.once('exit', finish)
    child.once('error', finish)
  })
  function shutdown() {
    if (ended || stopping) return
    stopping = true
    app.close()
    child.kill('SIGINT')
    setTimeout(() => { if (!ended) child.kill('SIGKILL') }, 3000).unref()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('exit', shutdown)
  child.stdout.on('data', data => process.stdout.write(data))
  child.stderr.on('data', data => process.stderr.write(data))
  try {
    for (let i = 0; i < 8 && !ended && !stopping; i++) {
      await wait(500)
      if (verifyRoute(await tsJSON('serve', 'status'), localPort, network.host)) {
        if (ended || stopping) break
        published = true
        break
      }
    }
    if (!published) {
      if (stopping) return
      throw Error('Could not verify the secure Tailscale Serve endpoint. Check Tailscale HTTPS and port 9443.')
    }
    const url = 'https://' + network.host
    console.log('Wingsuit ready at ' + url)
    function update() {
      if (existsSync(stopFile) && readFileSync(stopFile, 'utf8') === String(process.pid)) return shutdown()
      if (app.active) void peers.refresh()
      if (active !== app.active) {
        active = app.active
        writeJSON(statusFile, { pid: process.pid, url, active })
      }
    }
    update()
    timer = setInterval(update, 1000)
    await done
    if (!stopping) throw Error('Tailscale Serve exited. Wingsuit stopped.')
  } finally {
    shutdown()
    await done
  }
}
