#!/usr/bin/env node
import { Access, Links } from './lib/state.js'
import { snapshot, select, tsJSON, checkPort } from './lib/tailscale.js'
import { controlSkydive } from './lib/skydive.js'
import { probe } from './lib/audio.js'
import { run } from './lib/service.js'
import { start, stop, status, autostart, uninstall, agent } from './lib/manage.js'

const help = `Wingsuit · browser microphone for a remote Mac

  wingsuit permissions        Request access for Skydive voice controls
  wingsuit doctor             Check the Mac and Tailscale
  wingsuit devices            List eligible Tailscale devices and IDs
  wingsuit allow <device>     Approve a Tailscale device
  wingsuit revoke <device>    Remove access and end its stream
  wingsuit link <mac>         Trust a Mac dashboard (run on both Macs)
  wingsuit unlink <mac>       Remove a dashboard link
  wingsuit links              Show linked Mac dashboards
  wingsuit start              Start for this login session
  wingsuit status             Show the private URL and service state
  wingsuit stop               End the receiver and its Serve session
  wingsuit login on|off       Set automatic startup for future logins
  wingsuit run                Run interactively until Ctrl+C
  wingsuit uninstall          Remove the installed app and all approvals

Use an exact device name, Tailscale IP or stable ID.`

async function main([command, query, extra]) {
  if (extra || (query && !['allow', 'revoke', 'login', 'link', 'unlink'].includes(command))) throw Error(help)
  switch (command) {
    case undefined: case 'help': case '--help': return console.log(help)
    case 'run': return run()
    case 'start': return start()
    case 'stop': return stop()
    case 'login':
      if (!['on', 'off'].includes(query)) throw Error('Use wingsuit login on or wingsuit login off')
      return autostart(query === 'on')
    case 'uninstall': return uninstall()
    case 'status':
      status()
      console.log('Approved devices:', new Access().read().length)
      return
    case 'permissions': {
      const state = await controlSkydive('authorize')
      return console.log(state === 'authorized' ? 'Voice controls authorized.' :
        'On this Mac, enable Wingsuit Controls in System Settings → Privacy & Security → Accessibility.')
    }
    case 'doctor': {
      const access = await controlSkydive('access').catch(() => 'missing')
      console.log('Skydive voice controls:', access === 'authorized' ? 'authorized' :
        access === 'missing' ? 'rebuild the helper' : 'optional, run wingsuit permissions')
      const audio = probe()
      console.log(audio.detail)
      if (!audio.ready) process.exitCode = 1
      const [net, config] = await Promise.all([snapshot(), tsJSON('serve', 'status')])
      console.log('Tailscale connected · ' + net.peers.length + ' eligible devices')
      if (!agent()?.pid) checkPort(config)
      console.log('Approved devices:', new Access().read().length)
      return
    }
    case 'link': case 'unlink': case 'links': case 'devices': case 'allow': case 'revoke': break
    default: throw Error(help)
  }
  const access = new Access()
  const approved = access.read()
  if (command === 'revoke' && approved.some(d => d.id === query)) {
    access.revoke(query)
    return console.log('Access revoked.')
  }
  const links = new Links()
  if (command === 'unlink' && links.permits(query)) {
    links.revoke(query)
    return console.log('Mac unlinked.')
  }
  const { peers, host } = await snapshot()
  if (command === 'links') {
    const records = links.read()
    if (!records.length) console.log('No linked Macs. Use wingsuit link <mac> on both receivers.')
    for (const { id } of records) {
      const p = peers.find(p => p.id === id)
      console.log([p?.name || 'Unavailable', id, p?.online ? 'online' : 'offline'].join('\t'))
    }
    return
  }
  if (command === 'devices') {
    for (const p of peers.sort((a,b) => a.name.localeCompare(b.name))) {
      const d = approved.find(d => d.id === p.id)
      console.log([d ? 'allowed' : '-', p.name, p.id, p.ips[0], p.online ? 'online' : 'offline'].join('\t'))
    }
    for (const d of approved.filter(d => !peers.some(p => p.id === d.id))) {
      console.log('unavailable\t-\t' + d.id + '\t-\tUse the ID to revoke.')
    }
    return
  }
  const device = select(peers, query)
  if (command === 'link') {
    if (!device.host) throw Error('Choose a Mac on this tailnet with a MagicDNS name.')
    links.allow(device.id)
    console.log('Linked ' + device.name + '. On that Mac run: wingsuit link ' + host.split('.')[0])
    console.log('Allow your sending device on each Mac and reload the dashboard.')
    return
  }
  if (command === 'unlink') {
    links.revoke(device.id)
    return console.log('Unlinked ' + device.name)
  }
  if (command === 'revoke') {
    access.revoke(device.id)
    return console.log('Access revoked for ' + device.name)
  }
  access.allow(device.id)
  console.log('Access approved for ' + device.name + '. Open the address from wingsuit status.')
}

main(process.argv.slice(2)).catch(err => {
  console.error('Wingsuit:', err.message)
  process.exitCode = 1
})
