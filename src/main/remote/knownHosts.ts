/**
 * `~/.ssh/known_hosts` handling: plain and `|1|` hashed host tokens, the
 * match/mismatch/unknown verdict the connection layer needs, and appending a
 * newly trusted key.
 */
import { createHash, createHmac } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export function knownHostsPath(): string {
  return join(homedir(), '.ssh', 'known_hosts')
}

/** The token `known_hosts` keys an entry by: bare host on port 22, `[h]:p` else. */
export function hostToken(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`
}

/** `SHA256:…` — the same fingerprint `ssh-keygen -l` prints. */
export function fingerprint(keyBlob: Buffer): string {
  const digest = createHash('sha256').update(keyBlob).digest('base64')
  return `SHA256:${digest.replace(/=+$/, '')}`
}

/** The key type is the length-prefixed string at the start of the blob. */
export function keyTypeOf(keyBlob: Buffer): string {
  if (keyBlob.length < 4) return ''
  const length = keyBlob.readUInt32BE(0)
  if (length <= 0 || 4 + length > keyBlob.length) return ''
  return keyBlob.subarray(4, 4 + length).toString('ascii')
}

interface KnownHostEntry {
  keyType: string
  keyBase64: string
  /** The host patterns this line answers for, or null when hashed. */
  plainHosts: string[]
  hashed: { salt: Buffer; digest: Buffer } | null
}

function parseEntry(line: string): KnownHostEntry | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  const fields = trimmed.split(/\s+/)
  if (fields.length < 3) return null
  const [hostsField, keyType, keyBase64] = fields
  if (!keyType.startsWith('ssh-') && !keyType.startsWith('ecdsa-')) return null

  if (hostsField.startsWith('|1|')) {
    const parts = hostsField.split('|')
    // `|1|salt|hash` splits to ['', '1', salt, hash].
    if (parts.length !== 4 || parts[1] !== '1') return null
    try {
      return {
        keyType,
        keyBase64,
        plainHosts: [],
        hashed: { salt: Buffer.from(parts[2], 'base64'), digest: Buffer.from(parts[3], 'base64') }
      }
    } catch {
      return null
    }
  }

  return { keyType, keyBase64, plainHosts: hostsField.split(','), hashed: null }
}

function entryMatchesHost(entry: KnownHostEntry, token: string): boolean {
  if (entry.hashed) {
    const computed = createHmac('sha1', entry.hashed.salt).update(token).digest()
    return computed.equals(entry.hashed.digest)
  }
  return entry.plainHosts.includes(token)
}

/**
 * `match` — the host presents a key we already trust.
 * `mismatch` — the host is known under the same key type with a *different*
 *   key, which is the classic signature of a changed machine or a MITM.
 * `unknown` — nothing for this host under that key type.
 */
export function checkHostKey(
  host: string,
  port: number,
  keyType: string,
  keyBase64: string,
  text: string
): 'match' | 'mismatch' | 'unknown' {
  const token = hostToken(host, port)
  let sawKeyType = false
  for (const line of text.split(/\r?\n/)) {
    const entry = parseEntry(line)
    if (!entry || !entryMatchesHost(entry, token)) continue
    if (entry.keyType !== keyType) continue
    if (entry.keyBase64 === keyBase64) return 'match'
    sawKeyType = true
  }
  return sawKeyType ? 'mismatch' : 'unknown'
}

export function readKnownHosts(): string {
  try {
    const path = knownHostsPath()
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  } catch {
    return ''
  }
}

/** Append a plain-text entry, creating `~/.ssh` when it does not exist yet. */
export function appendKnownHost(
  host: string,
  port: number,
  keyType: string,
  keyBase64: string
): void {
  const path = knownHostsPath()
  mkdirSync(dirname(path), { recursive: true })
  const line = `${hostToken(host, port)} ${keyType} ${keyBase64}\n`
  if (existsSync(path)) appendFileSync(path, line, 'utf8')
  else writeFileSync(path, line, 'utf8')
}
