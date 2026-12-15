import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

const run = promisify(execFile)
const helper = fileURLToPath(new URL('../skydive-control', import.meta.url))

export function openSkydive(execute = run) {
  return execute('/usr/bin/open', ['-b', 'com.openai.sky.dive'], {
    timeout: 5000, maxBuffer: 8192
  })
}

export async function controlSkydive(action, execute = run) {
  if (!['status', 'close'].includes(action)) throw Error('Invalid action')
  const { stdout } = await execute(helper, [action], { timeout: 5000, maxBuffer: 1024 })
  const state = stdout.trim()
  if (!['closed', 'closing', 'background', 'running', 'input', 'blackhole'].includes(state)) {
    throw Error('Unknown Skydive status')
  }
  return state
}

// A cold launch can start only the background process. Reopen in that case
// while the original request is still valid. Voice stays under user control.
export async function showSkydive({ open = openSkydive, control = controlSkydive,
  pause = wait, valid = () => true } = {}) {
  if (!valid()) return 'cancelled'
  const before = await control('status')
  if (!valid()) return 'cancelled'
  await open()
  await pause(before === 'closed' ? 3200 : 650)
  let state = await control('status')
  if (before === 'closed' && state === 'background') {
    if (!valid()) return 'cancelled'
    await open()
    await pause(750)
    state = await control('status')
  }
  return state
}

export function startSkydive(stillLive, open, control, pause) {
  return showSkydive({ open, control, pause, valid: stillLive })
}
