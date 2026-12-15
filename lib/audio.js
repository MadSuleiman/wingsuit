import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const executable = fileURLToPath(new URL('../receiver', import.meta.url))
export const driverHelp = 'BlackHole 2ch is unavailable. Run wingsuit doctor on the Mac.'
export const packetBytes = 960 * 2

export function probe() {
  const result = spawnSync(executable, ['--check'], { timeout: 3000, encoding: 'utf8' })
  return { ready: result.status === 0, detail: result.error?.message ||
    (result.stderr || result.stdout).trim() || driverHelp }
}

// The helper has no default-output path. It accepts one byte (0 = flush,
// 1 = audio) followed by exactly 960 mono signed 16-bit samples for audio.
export function output(onReady, onError) {
  const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'ignore'] })
  let closed = false
  function fail() { if (!closed) onError(driverHelp) }
  const timeout = setTimeout(fail, 5000)
  child.once('error', fail)
  child.once('exit', fail)
  child.stdin.on('error', fail)
  child.stdout.once('data', () => {
    clearTimeout(timeout)
    if (!closed) onReady()
  })
  return {
    write(pcm) {
      if (closed || child.stdin.writableLength > packetBytes * 3) return
      child.stdin.write(Buffer.concat([Buffer.of(1), pcm]))
    },
    flush() { if (!closed) child.stdin.write(Buffer.of(0)) },
    close() {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      child.stdin.destroy()
      child.kill('SIGTERM')
    }
  }
}
