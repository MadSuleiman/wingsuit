import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const run = promisify(execFile)
const helper = fileURLToPath(new URL('../Wingsuit Controls.app', import.meta.url))

export function openSkydive(execute = run) {
  return execute('/usr/bin/open', ['-b', 'com.openai.sky.dive'], {
    timeout: 5000, maxBuffer: 8192
  })
}

// Launch a dedicated helper with its own Accessibility identity. The CLI alone
// can request authorization. HTTP routes accept only the documented actions.
export async function controlSkydive(action, execute = run) {
  if (!['access', 'authorize', 'status', 'listen', 'voice-off', 'close'].includes(action)) throw Error('Invalid action')
  const dir = await mkdtemp(join(tmpdir(), 'wingsuit-controls-'))
  const out = join(dir, 'state')
  try {
    await writeFile(out, '', { mode: 0o600 })
    const args = ['-n', '-g', '--stdout', out, helper, '--args', action]
    await execute('/usr/bin/open', args, { timeout: 4000, maxBuffer: 1024 })
    for (let i = 0; i < 110; i++) {
      const state = (await readFile(out, 'utf8')).trim()
      if (state) return state
      await wait(50)
    }
    throw Error('Skydive action timed out')
  } finally { await rm(dir, { recursive: true, force: true }) }
}

// Opening a stopped companion can launch its background process first.
// A second Dock-style open exposes the composer on those versions.
export async function showSkydive({ open = openSkydive, control = controlSkydive,
  pause = wait, valid = () => true, openOnly = false } = {}) {
  const before = await control('status')
  if (!valid()) return 'cancelled'
  if (!openOnly && (before === 'listening' || before === 'idle')) return before
  await open()
  if (openOnly && before !== 'closed') return 'opened'
  await pause(before === 'closed' ? 3200 : 650)
  let state = await control('status')
  if (before === 'closed' && ['background', 'permission'].includes(state)) {
    if (!valid()) return 'cancelled'
    await open()
    if (openOnly) return 'opened'
    await pause(750)
    state = await control('status')
  }
  return openOnly ? 'opened' : state
}

export async function startSkydive(stillLive, open = openSkydive, control = controlSkydive, pause = wait) {
  if (!stillLive()) return 'cancelled'
  let state = await showSkydive({ open, control, pause, valid: stillLive })
  for (let i = 0; i < 3 && ['unknown','background'].includes(state); i++) {
    if (!stillLive()) return 'cancelled'
    await pause(400)
    state = await control('status')
  }
  if (state !== 'idle') return state
  if (!stillLive()) return 'cancelled'
  // "listen" checks the label again and cannot mute an already live session.
  return control('listen')
}
