import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto'
import { mkdirSync, lstatSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const root = join(homedir(), 'Library/Application Support/MicRelay')
export const hash = value => createHash('sha256').update(value).digest('hex')
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{4,100}$/.test(id)
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)

export function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error('Expected a private directory owned by you (mode 700): ' + path)
  }
}

export function writeJSON(path, obj) {
  const tmp = path + '.' + randomBytes(8).toString('hex')
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(tmp, path)
}

// The CLI and receiver share this file. Synchronous, locked updates ensure a
// simultaneous pairing attempt cannot undo a revocation or reuse a code.
export class Access {
  constructor(directory = root) {
    privateDir(directory)
    this.path = join(directory, 'access.json')
  }

  read() {
    let data
    try {
      data = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (err) {
      if (err.code === 'ENOENT') return []
      throw err
    }
    if (!Array.isArray(data) || data.some(d => !validId(d?.id) ||
      (d.session != null && !digest(d.session)) ||
      (d.pair != null && (!digest(d.pair.hash) || !Number.isSafeInteger(d.pair.until) ||
        !Number.isSafeInteger(d.pair.left) || d.pair.left < 1)))) {
      throw new Error('Invalid device settings. Access is disabled.')
    }
    return data
  }

  update(fn) {
    const lock = this.path + '.lock'
    try { mkdirSync(lock, { mode: 0o700 }) }
    catch { throw new Error('Device settings busy. Try again.') }
    try {
      const data = this.read()
      const result = fn(data)
      writeJSON(this.path, data)
      return result
    } finally {
      rmSync(lock, { recursive: true })
    }
  }

  allow(id) {
    if (!validId(id)) throw new Error('Invalid device ID')
    this.update(data => {
      if (!data.some(d => d.id === id)) data.push({ id })
    })
  }

  revoke(id) {
    this.update(data => {
      const index = data.findIndex(d => d.id === id)
      if (index === -1) throw new Error('Device is not approved')
      data.splice(index, 1)
    })
  }

  issue(id, now = Date.now()) {
    const code = String(randomInt(100_000_000)).padStart(8, '0')
    return this.update(data => {
      const device = data.find(d => d.id === id)
      if (!device) throw new Error('Approve this device first')
      device.pair = { hash: hash(code), left: 5, until: now + 300_000 }
      return code
    })
  }

  redeem(id, code, now = Date.now()) {
    return this.update(data => {
      const device = data.find(d => d.id === id)
      const pair = device?.pair
      if (!pair) return null
      if (now >= pair.until) {
        delete device.pair
        return null
      }
      if (!/^[0-9]{8}$/.test(code) ||
          !timingSafeEqual(Buffer.from(pair.hash), Buffer.from(hash(code)))) {
        if (--pair.left === 0) delete device.pair
        return null
      }
      delete device.pair
      const token = randomBytes(32).toString('base64url')
      device.session = hash(token)
      return token
    })
  }

  permits(id, token) {
    return typeof token === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(token) &&
      this.read().some(d => d.id === id && d.session === hash(token))
  }

  forget(id, token) {
    if (!this.permits(id, token)) return
    this.update(data => {
      const device = data.find(d => d.id === id && d.session === hash(token))
      if (device) delete device.session
    })
  }
}
