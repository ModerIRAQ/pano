/**
 * `~/.ssh/config` parsing.
 *
 * Only literal `Host` blocks become entries — patterns containing `*`, `?` or
 * `!` are matchers, not connectable targets. As in real ssh, the first value
 * obtained wins: a keyword's first occurrence inside a block applies, and when
 * two blocks carry the same alias the earlier block's settings apply.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SshConfigHost } from '../../shared/types'

export function sshConfigPath(): string {
  return join(homedir(), '.ssh', 'config')
}

/** A `Host` pattern that names one machine rather than matching many. */
function isLiteralAlias(pattern: string): boolean {
  return pattern.length > 0 && !/[*?!]/.test(pattern)
}

/** Strip a trailing comment: `#` starts one outside quotes. */
function stripComment(line: string): string {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return line.slice(0, i)
  }
  return line
}

/** Split a keyword line into keyword + raw value, allowing `Key = value`. */
function splitKeyword(line: string): { key: string; value: string } | null {
  const match = /^\s*([A-Za-z][A-Za-z0-9]*)\s*(?:=\s*|\s+)(.*)$/.exec(line)
  if (!match) return null
  return { key: match[1].toLowerCase(), value: match[2].trim() }
}

/** Remove one layer of surrounding double quotes. */
function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value
}

const KNOWN_KEYS = new Set(['hostname', 'user', 'port', 'identityfile', 'proxyjump'])

export function parseSshConfig(text: string): SshConfigHost[] {
  const entries = new Map<string, SshConfigHost>()
  /** The aliases the current block applies to; empty before the first Host. */
  let current: string[] = []
  /** Keywords already seen in this block — first value wins. */
  let seen = new Set<string>()

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim()
    if (!line) continue
    const parsed = splitKeyword(line)
    if (!parsed) continue
    const { key, value } = parsed

    if (key === 'host') {
      current = []
      seen = new Set()
      for (const pattern of value.split(/\s+/).map(unquote)) {
        if (!isLiteralAlias(pattern)) continue
        current.push(pattern)
        if (!entries.has(pattern)) {
          entries.set(pattern, {
            alias: pattern,
            hostName: '',
            user: '',
            port: 22,
            identityFile: '',
            proxyJump: ''
          })
        }
      }
      continue
    }
    // `Include` and every keyword we do not model are ignored.
    if (!current.length || !KNOWN_KEYS.has(key)) continue
    // First occurrence of a keyword inside the block applies to all its aliases.
    if (seen.has(key)) continue
    seen.add(key)

    for (const alias of current) {
      const entry = entries.get(alias)
      if (!entry) continue
      switch (key) {
        // An earlier block already claimed the value: first match wins.
        case 'hostname':
          if (!entry.hostName) entry.hostName = unquote(value)
          break
        case 'user':
          if (!entry.user) entry.user = unquote(value)
          break
        case 'port': {
          const port = Number.parseInt(value, 10)
          if (entry.port === 22 && Number.isFinite(port) && port > 0) entry.port = port
          break
        }
        case 'identityfile':
          if (!entry.identityFile) entry.identityFile = unquote(value)
          break
        case 'proxyjump':
          if (!entry.proxyJump) entry.proxyJump = unquote(value)
          break
      }
    }
  }

  return [...entries.values()]
}

/** `~/.ssh/config` as entries; a missing or unreadable file is an empty list. */
export function loadSshConfigHosts(): SshConfigHost[] {
  try {
    const path = sshConfigPath()
    if (!existsSync(path)) return []
    return parseSshConfig(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
}
