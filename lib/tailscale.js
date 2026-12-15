import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { isIP } from 'node:net'
import { validId } from './state.js'

const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
export const tailscale = existsSync(app) ? app : 'tailscale'
// Without a terminal the macOS app otherwise tries to open its GUI.
export const cliEnv = { ...process.env, TAILSCALE_BE_CLI: '1' }
export const port = 9443
const exec = promisify(execFile)

export async function tsJSON(...args) {
  const { stdout } = await exec(tailscale, [...args, '--json'], {
    env: cliEnv, timeout: 6000, maxBuffer: 16 * 1024 * 1024
  })
  try { return JSON.parse(stdout) }
  catch { throw Error('Tailscale did not return JSON. Check that the Mac app is running and connected.') }
}

export function normalize(ip) {
  if (isIP(ip) === 6) {
    const normalized = new URL('http://[' + ip + ']').hostname.slice(1, -1)
    if (normalized.startsWith('::ffff:')) {
      const bytes = normalized.slice(7).split(':').map(hex => parseInt(hex, 16))
      if (bytes.length === 2) return bytes.flatMap(n => [n >> 8, n & 255]).join('.')
    }
    return normalized
  }
  if (isIP(ip) === 4) return ip
  throw new Error('Invalid peer address')
}

export function network(status) {
  if (status.BackendState !== 'Running' || !status.Self?.Online || !validId(status.Self.ID)) {
    throw new Error('Connect Tailscale on this Mac first.')
  }
  const host = status.Self.DNSName?.replace(/\.$/, '').toLowerCase()
  if (!host || !/^[a-z0-9.-]+\.ts\.net$/.test(host)) throw new Error('Tailscale DNS name unavailable.')
  const peers = [], byIP = new Map()
  for (const peer of Object.values(status.Peer ?? {})) {
    if (!validId(peer.ID) || peer.Expired || !peer.InNetworkMap) continue
    const ips = (peer.TailscaleIPs ?? []).map(normalize)
    const name = (peer.DNSName?.split('.')[0] || peer.HostName || peer.ID)
      .replace(/[^a-zA-Z0-9._-]/g, '_')
    const dns = peer.DNSName?.replace(/\.$/, '').toLowerCase()
    const sameTailnet = dns && dns !== host && /^[a-z0-9-]+$/.test(dns.split('.')[0]) &&
      dns.slice(dns.indexOf('.')) === host.slice(host.indexOf('.'))
    const mac = /^(macOS|darwin)$/i.test(peer.OS)
    peers.push({ id: peer.ID, name, ips, online: peer.Online,
      host: mac && sameTailnet ? dns + ':' + port : null })
    for (const ip of ips) byIP.set(ip, byIP.has(ip) ? null : peer.ID)
  }
  return { self: status.Self.ID, host: host + ':' + port, peers, byIP }
}

export async function snapshot() {
  return network(await tsJSON('status'))
}

export function select(peers, query) {
  if (!query) throw new Error('Specify a Tailscale device name, IP or stable ID.')
  const matches = peers.filter(p => p.id === query || p.name === query || p.ips.includes(query))
  if (matches.length !== 1) throw new Error('Device missing or ambiguous. Use its ID from wingsuit devices.')
  return matches[0]
}

// Never ask Serve to replace a pre-existing route, even a foreground route.
export function checkPort(config) {
  for (const route of [config, ...Object.values(config.Foreground ?? {})]) {
    if (route.TCP?.[port] || ['Web', 'AllowFunnel'].some(key =>
      Object.keys(route[key] ?? {}).some(host => host.endsWith(':' + port)))) {
      throw new Error('Tailscale port ' + port + ' is already in use. Existing routes were left alone.')
    }
  }
}

export function serveArgs(localPort) {
  return ['serve', '--proxy-protocol=2', '--tls-terminated-tcp=' + port,
    'tcp://127.0.0.1:' + localPort]
}

export function verifyRoute(config, localPort, host) {
  const routes = Object.values(config.Foreground ?? {})
  return routes.some(route => {
    const tcp = route.TCP?.[port]
    return tcp?.TCPForward === '127.0.0.1:' + localPort && tcp.ProxyProtocol === 2 &&
      tcp.TerminateTLS === host.split(':')[0] && !route.AllowFunnel?.[host]
  }) && !config.AllowFunnel?.[host] && !config.TCP?.[port]
}

// A fresh snapshot is shared across page assets. When idle there is no
// background polling. Reject moves to another node, hostname or tailnet.
export function directory(initial, fetch = snapshot, now = Date.now) {
  let current = initial, updated = now(), pending
  return {
    members() { return now() - updated < 12000 ? current?.peers ?? [] : [] },
    resolve(ip) { return now() - updated < 12000 ? current?.byIP.get(ip) : undefined },
    async refresh() {
      if (now() - updated < 5000) return
      if (!pending) pending = (async () => {
        try {
          const next = await fetch()
          current = next.self === initial.self && next.host === initial.host ? next : null
        } catch {
          current = null
        } finally {
          updated = now()
          pending = undefined
        }
      })()
      await pending
    }
  }
}
