#!/usr/bin/env node
import { Access } from './lib/state.js'
import { snapshot, select, tsJSON, checkPort } from './lib/tailscale.js'
import { probe } from './lib/audio.js'
import { run } from './lib/service.js'
import { start, stop, status, autostart, uninstall, agent } from './lib/manage.js'

const help = `MicRelay · browser microphone for a remote Mac

  micrelay doctor             Check the Mac and Tailscale
  micrelay devices            List eligible Tailscale devices and IDs
  micrelay allow <device>     Approve a device and issue a pairing code
  micrelay pair [device]      Generate a new five-minute code
  micrelay revoke <device>    Remove access and end its stream
  micrelay start              Start for this login session
  micrelay status             Show the private URL and service state
  micrelay stop               End the receiver and its Serve session
  micrelay login on|off       Set automatic startup for future logins
  micrelay run                Run interactively until Ctrl+C
  micrelay uninstall          Remove the installed app and all approvals

Use an exact device name, Tailscale IP or stable ID.`

async function main([command, query, extra]) {
  if (extra || (query && !['allow', 'pair', 'revoke', 'login'].includes(command))) throw Error(help)
  switch (command) {
    case undefined: case 'help': case '--help': return console.log(help)
    case 'run': return run()
    case 'start': return start()
    case 'stop': return stop()
    case 'login':
      if (!['on', 'off'].includes(query)) throw Error('Use micrelay login on or micrelay login off')
      return autostart(query === 'on')
    case 'uninstall': return uninstall()
    case 'status':
      status()
      console.log('Approved devices:', new Access().read().length)
      return
    case 'doctor': {
      const audio = probe()
      console.log(audio.detail)
      if (!audio.ready) process.exitCode = 1
      const [net, config] = await Promise.all([snapshot(), tsJSON('serve', 'status')])
      console.log('Tailscale connected · ' + net.peers.length + ' eligible devices')
      if (!agent()?.pid) checkPort(config)
      console.log('Approved devices:', new Access().read().length)
      return
    }
    case 'devices': case 'allow': case 'pair': case 'revoke': break
    default: throw Error(help)
  }
  const access = new Access()
  const approved = access.read()
  if (command === 'revoke' && approved.some(d => d.id === query)) {
    access.revoke(query)
    return console.log('Access revoked.')
  }
  const { peers } = await snapshot()
  if (command === 'devices') {
    for (const p of peers.sort((a,b) => a.name.localeCompare(b.name))) {
      const d = approved.find(d => d.id === p.id)
      console.log([d?.session ? 'paired' : d ? 'allowed' : '-', p.name, p.id, p.ips[0], p.online ? 'online' : 'offline'].join('\t'))
    }
    for (const d of approved.filter(d => !peers.some(p => p.id === d.id))) {
      console.log('unavailable\t-\t' + d.id + '\t-\tUse the ID to revoke.')
    }
    return
  }
  if (command === 'pair' && !query && approved.length === 1) query = approved[0].id
  const device = select(peers, query)
  if (command === 'revoke') {
    access.revoke(device.id)
    return console.log('Access revoked for ' + device.name)
  }
  if (command === 'allow') access.allow(device.id)
  console.log('Pair ' + device.name + ' within five minutes using ' + access.issue(device.id))
}

main(process.argv.slice(2)).catch(err => {
  console.error('MicRelay:', err.message)
  process.exitCode = 1
})
