import { cpSync, existsSync, writeFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync,
  renameSync, readlinkSync, symlinkSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { root, privateDir } from './lib/state.js'

function install() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw Error('Node.js 22 or newer is required.')
  const bin = join(homedir(), '.local/bin')
  const link = join(bin, 'micrelay')
  const launcher = join(root, 'micrelay')
  const app = join(root, 'app')
  const marker = join(root, '.micrelay-install-v1')
  const label = 'local.micrelay.receiver'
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
  const stage = mkdtempSync(join(root, 'stage-'))
  try {
    const next = join(stage, 'app')
    mkdirSync(next)
    for (const name of ['package.json', 'package-lock.json', 'cli.js', 'lib', 'web', 'audio.c']) {
      cpSync(name, join(next, name), { recursive: true })
    }
    const opts = { cwd: next, stdio: 'inherit' }
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit'], opts)
    execFileSync('npm', ['run', 'build'], opts)
    execFileSync(join(next, 'receiver'), ['--self-test'], opts)
    if (upgrade && existsSync(launcher)) execFileSync(launcher, ['stop'], { stdio: 'inherit' })
    const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
    writeFileSync(join(stage, 'micrelay'), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' +
      quote(join(app, 'cli.js')) + ' "$@"\n', { mode: 0o700 })
    mkdirSync(bin, { recursive: true })
    if (existsSync(app)) renameSync(app, join(stage, 'previous'))
    try {
      renameSync(next, app)
      renameSync(join(stage, 'micrelay'), launcher)
      writeFileSync(marker, label + '\n', { mode: 0o600 })
      if (!linked) symlinkSync(launcher, link)
    } catch (err) {
      if (existsSync(join(stage, 'previous')) && !existsSync(app)) renameSync(join(stage, 'previous'), app)
      throw err
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  console.log('Installed for your account. No driver or network configuration was changed.')
  console.log('Next: ' + (process.env.PATH.split(':').includes(bin) ? 'micrelay' : '"$HOME/.local/bin/micrelay"') + ' doctor')
}
try { install() }
catch (err) { console.error('Install failed:', err.message); process.exitCode = 1 }
