import { randomBytes } from 'node:crypto'
import { mkdirSync, lstatSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const root = join(homedir(), 'Library/Application Support/Wingsuit')
export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{4,100}$/.test(id)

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

// CLI writes are serialized so concurrent approvals cannot undo a revocation.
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
    if (!Array.isArray(data) || data.some(d => !validId(d?.id))) {
      throw new Error('Invalid device settings. Access is disabled.')
    }
    return data
  }

  // Discard legacy pairing secrets while retaining only explicitly approved IDs.
  migrate() {
    if (this.read().some(d => Object.keys(d).length !== 1)) {
      this.update(data => {
        for (const [i, { id }] of data.entries()) data[i] = { id }
      })
    }
  }

  permits(id) {
    return validId(id) && this.read().some(device => device.id === id)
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
}

// Trust between two dashboards is separate from sender approval. Only the CLI
// may modify it. Hostnames always come from the current Tailscale map.
export class Links extends Access {
  constructor(directory = root) {
    super(directory)
    this.path = join(directory, 'links.json')
  }

  hosts(peers = []) {
    const ids = new Set(this.read().map(d => d.id))
    return peers.filter(p => ids.has(p.id) && p.host &&
      peers.filter(other => other.host === p.host).length === 1).map(p => p.host)
  }
}
