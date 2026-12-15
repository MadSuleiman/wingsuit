import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readlinkSync, rmSync, rmdirSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { root } from './state.js'
import { statusFile, stopFile } from './service.js'

const label = 'local.wingsuit.receiver'
const domain = 'gui/' + process.getuid()
const target = domain + '/' + label
const plist = label + '.plist'
const agents = join(homedir(), 'Library/LaunchAgents')
const automatic = join(agents, plist)
const manual = join(root, plist)
const log = join(root, 'service.log')
const app = join(root, 'app')
const launcher = join(root, 'wingsuit')
const link = join(homedir(), '.local/bin/wingsuit')
const marker = join(root, '.wingsuit-install-v1')
const xml = str => str.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const installed = () => existsSync(marker) && readFileSync(marker, 'utf8').trim() === label
const ctl = (...args) => spawnSync('/bin/launchctl', args, { encoding: 'utf8', timeout: 12000 })

export function agent() {
  const { status, stdout, stderr } = ctl('print', target)
  if (status !== 0) {
    if (stderr?.includes('Could not find service') || status === 113) return null
    throw Error('Unable to inspect this login session. Use Terminal on the Mac.')
  }
  if (!stdout.includes(join(app, 'cli.js'))) throw Error('Unrelated launch agent has the same label. Left untouched.')
  return { pid: Number(stdout.match(/\bpid = (\d+)/)?.[1] ?? 0) }
}

function plistText(login = false) {
  if (!installed()) throw Error('Run ./install.sh first.')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>${xml(join(app, 'cli.js'))}</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    ${login ? '<key>WINGSUIT_LOGIN</key><string>1</string>' : ''}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`
}

function ownedPlist(file) {
  if (!existsSync(file)) return false
  const data = readFileSync(file, 'utf8')
  if (!data.includes('<string>' + label + '</string>') ||
      !data.includes('<string>' + xml(join(app, 'cli.js')) + '</string>')) {
    throw Error('Found an unrelated file at ' + file + '. Left untouched.')
  }
  return true
}

export function autostart(enabled) {
  if (!installed()) throw Error('Run ./install.sh first.')
  const exists = ownedPlist(automatic)
  if (enabled) {
    mkdirSync(agents, { recursive: true })
    writeFileSync(automatic, plistText(true), { mode: 0o600 })
  } else if (exists) rmSync(automatic)
  console.log('Start at next login ' + (enabled ? 'enabled.' : 'disabled.'))
}

function running() {
  try {
    const state = JSON.parse(readFileSync(statusFile, 'utf8'))
    if (!Number.isSafeInteger(state.pid) || state.pid <= 1) return
    process.kill(state.pid, 0) // Existence check only, never signal a PID read from disk.
    return state
  } catch { return undefined }
}

export function status() {
  const job = agent()
  const state = running()
  if (state && (!job || job.pid === state.pid)) {
    console.log((state.active ? 'Streaming' : 'Ready') + ' · ' + state.url)
  } else if (job?.pid) console.log('Starting…')
  else console.log('Stopped')
  console.log('Start at login ' + (ownedPlist(automatic) ? 'on' : 'off'))
}

export async function stop() {
  if (agent()) {
    const result = ctl('bootout', target)
    if (result.status !== 0 && agent()) throw Error(result.stderr || 'Unable to stop service')
    for (let i = 0; i < 40 && (agent() || running()); i++) await wait(100)
    if (agent()) throw Error('Service has not stopped. Try again in a moment.')
  }
  const state = running()
  if (state) {
    writeFileSync(stopFile, String(state.pid), { mode: 0o600 })
    for (let i = 0; i < 55 && running(); i++) await wait(100)
    if (running()) throw Error('Stop the interactive wingsuit run process with Ctrl+C and retry.')
  }
  rmSync(stopFile, { force: true })
  rmSync(statusFile, { force: true })
  console.log('Wingsuit stopped.')
}

export async function start() {
  if (!installed()) throw Error('Run ./install.sh first.')
  const job = agent()
  if (job?.pid || running()) return status()
  if (job) await stop()
  const file = ownedPlist(automatic) ? automatic : manual
  ownedPlist(file)
  writeFileSync(file, plistText(file === automatic), { mode: 0o600 })
  writeFileSync(log, '', { mode: 0o600 })
  rmSync(statusFile, { force: true })
  const result = ctl('bootstrap', domain, file)
  if (result.status !== 0) throw Error(result.stderr || 'Could not load the Wingsuit launch agent.')
  for (let i = 0; i < 80; i++) {
    await wait(250)
    if (existsSync(statusFile)) return status()
    if (i % 4 === 3 && !agent()?.pid) break
  }
  await stop()
  throw Error('Startup failed. Check ' + log + ' or use wingsuit run for details.')
}

export async function uninstall() {
  if (!existsSync(root)) return console.log('Already removed.')
  if (!installed()) throw Error('No installation marker. This directory was left intact: ' + root)
  await stop()
  autostart(false)
  if (ownedPlist(manual)) rmSync(manual)
  try { if (readlinkSync(link) === launcher) rmSync(link) }
  catch (err) { if (!['ENOENT','EINVAL'].includes(err.code)) throw err }
  for (const file of [app, launcher, log, statusFile, join(root, 'access.json'), join(root, 'access.json.lock'), join(root, 'links.json'), join(root, 'links.json.lock')]) {
    rmSync(file, { recursive: true, force: true })
  }
  for (const file of readdirSync(root)) {
    if (/^(access|links|service)\.json\.[a-f0-9]{16}$/.test(file)) rmSync(join(root, file))
  }
  rmSync(marker)
  if (!readdirSync(root).length) rmdirSync(root)
  else console.log('Kept unrecognized files in ' + root)
  console.log('Removed Wingsuit and its device approvals. BlackHole and Tailscale are unchanged.')
}
