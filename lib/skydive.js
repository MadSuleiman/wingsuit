import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Ask Launch Services to open or reopen the same app as the Skydive Dock icon.
// No URL, path, keystroke, instruction or argument comes from the client.
export function openSkydive(execute = run) {
  return execute('/usr/bin/open', ['-b', 'com.openai.sky.dive'], {
    timeout: 5000, maxBuffer: 8192
  })
}
