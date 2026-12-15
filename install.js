import { cpSync, existsSync, writeFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync,
  renameSync, readlinkSync, symlinkSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { root, privateDir, Access, writeJSON } from './lib/state.js'

const command = (launcher, ...args) => execFileSync(launcher, args, { stdio: 'inherit' })

function legacyInstall() {
  const dir = join(homedir(), 'Library/Application Support/MicRelay')
  const marker = join(dir, '.micrelay-install-v1')
  if (!existsSync(marker)) return null
  if (readFileSync(marker, 'utf8').trim() !== 'local.micrelay.receiver') {
    throw Error('Unexpected MicRelay install marker. Left untouched.')
  }
  const launcher = join(dir, 'micrelay')
  const login = existsSync(join(homedir(), 'Library/LaunchAgents/local.micrelay.receiver.plist'))
  const access = new Access(dir).read().map(({ id }) => ({ id }))
  const status = execFileSync(launcher, ['status'], { encoding: 'utf8' })
  if (status.startsWith('Streaming') || status.startsWith('Starting')) {
    throw Error('Stop the current MicRelay session before upgrading.')
  }
  return { launcher, login, access, running: status.startsWith('Ready') }
}

function install() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Node.js 22 or newer is required.')
  const bin = join(homedir(), '.local/bin')
  const link = join(bin, 'wingsuit')
  const launcher = join(root, 'wingsuit')
  const app = join(root, 'app')
  const marker = join(root, '.wingsuit-install-v1')
  const label = 'local.wingsuit.receiver'
  let linked = false
  try {
    if (readlinkSync(link) !== launcher) throw Error('Link already in use: ' + link)
    linked = true
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  privateDir(root)
  const upgrade = existsSync(marker)
  if (upgrade && readFileSync(marker, 'utf8').trim() !== label) throw Error('Unrecognized installation marker.')
  if (!upgrade && readdirSync(root).some(s => s !== 'access.json')) throw Error('Refusing to replace unrecognized files in ' + root)
  const legacy = !upgrade && !existsSync(join(root, 'access.json')) ? legacyInstall() : null
  const stage = mkdtempSync(join(root, 'stage-'))
  try {
    const next = join(stage, 'app')
    mkdirSync(next)
    for (const name of ['package.json', 'package-lock.json', 'cli.js', 'lib', 'web', 'audio.c', 'skydive.m', 'Controls.plist', 'build.sh', 'LICENSE']) {
      cpSync(name, join(next, name), { recursive: true })
    }
    const opts = { cwd: next, stdio: 'inherit' }
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit'], opts)
    execFileSync('npm', ['run', 'build'], opts)
    execFileSync(join(next, 'receiver'), ['--self-test'], opts)
    if (upgrade && existsSync(launcher)) {
      const status = execFileSync(launcher, ['status'], { encoding: 'utf8' })
      if (status.startsWith('Streaming')) throw Error('Stop the current microphone before upgrading.')
      command(launcher, 'stop')
    }
    const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
    writeFileSync(join(stage, 'wingsuit'), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' +
      quote(join(app, 'cli.js')) + ' "$@"\n', { mode: 0o700 })
    mkdirSync(bin, { recursive: true })
    if (legacy?.running) command(legacy.launcher, 'stop')
    if (existsSync(app)) renameSync(app, join(stage, 'previous'))
    try {
      renameSync(next, app)
      renameSync(join(stage, 'wingsuit'), launcher)
      writeFileSync(marker, label + '\n', { mode: 0o600 })
      if (!linked) symlinkSync(launcher, link)
      if (legacy) {
        writeJSON(join(root, 'access.json'), legacy.access)
        if (legacy.login) command(launcher, 'login', 'on')
        if (legacy.running) command(launcher, 'start')
      }
    } catch (err) {
      if (legacy) {
        if (existsSync(marker) && existsSync(launcher)) command(launcher, 'uninstall')
        if (legacy.running) command(legacy.launcher, 'start')
      }
      if (existsSync(join(stage, 'previous'))) {
        if (existsSync(app)) renameSync(app, join(stage, 'failed'))
        renameSync(join(stage, 'previous'), app)
      }
      throw err
    }
    if (legacy) {
      command(legacy.launcher, 'uninstall')
      console.log('Migrated MicRelay approvals and login preference to Wingsuit.')
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  console.log('Installed Wingsuit for your account. BlackHole and tailnet policy are unchanged.')
  console.log('Next: ' + (process.env.PATH.split(':').includes(bin) ? 'wingsuit' : '"$HOME/.local/bin/wingsuit"') + ' doctor')
}
try { install() }
catch (err) { console.error('Install failed:', err.message); process.exitCode = 1 }
