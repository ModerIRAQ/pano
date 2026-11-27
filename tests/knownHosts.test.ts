import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  checkHostKey,
  fingerprint,
  hostToken,
  keyTypeOf
} from '../src/main/remote/knownHosts'

const KEY_TYPE = 'ssh-ed25519'
const KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyMaterialForTestsOnly0000'

/** `|1|salt|hmac-sha1(salt, token)` — the hashed form ssh-keygen -H writes. */
function hashedToken(token: string): string {
  const salt = Buffer.from('0123456789abcdef0123', 'utf8')
  const hash = createHmac('sha1', salt).update(token).digest()
  return `|1|${salt.toString('base64')}|${hash.toString('base64')}`
}

describe('hostToken', () => {
  it('is the bare host on port 22 and [host]:port otherwise', () => {
    expect(hostToken('box.example.com', 22)).toBe('box.example.com')
    expect(hostToken('box.example.com', 2222)).toBe('[box.example.com]:2222')
  })
})

describe('checkHostKey', () => {
  it('matches a plain entry', () => {
    const text = `box.example.com ${KEY_TYPE} ${KEY}\n`
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, text)).toBe('match')
  })

  it('matches a [host]:port entry only for that port', () => {
    const text = `[box.example.com]:2222 ${KEY_TYPE} ${KEY}\n`
    expect(checkHostKey('box.example.com', 2222, KEY_TYPE, KEY, text)).toBe('match')
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, text)).toBe('unknown')
  })

  it('matches a hashed entry', () => {
    const token = hashedToken('secret.example.com')
    const text = `${token} ${KEY_TYPE} ${KEY}\n`
    expect(checkHostKey('secret.example.com', 22, KEY_TYPE, KEY, text)).toBe('match')
    expect(checkHostKey('other.example.com', 22, KEY_TYPE, KEY, text)).toBe('unknown')
  })

  it('matches a hashed [host]:port entry', () => {
    const token = hashedToken('[secret.example.com]:2222')
    const text = `${token} ${KEY_TYPE} ${KEY}\n`
    expect(checkHostKey('secret.example.com', 2222, KEY_TYPE, KEY, text)).toBe('match')
  })

  it('reports mismatch when the same key type carries a different key', () => {
    const text = `box.example.com ${KEY_TYPE} DIFFERENTKEYBASE64==\n`
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, text)).toBe('mismatch')
  })

  it('reports unknown when only other key types are present', () => {
    const text = `box.example.com ssh-rsa ${KEY}\n`
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, text)).toBe('unknown')
  })

  it('reports unknown when the host never appears', () => {
    const text = `unrelated.example.com ${KEY_TYPE} ${KEY}\n`
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, text)).toBe('unknown')
    expect(checkHostKey('box.example.com', 22, KEY_TYPE, KEY, '')).toBe('unknown')
  })

  it('ignores comments, blank lines and comma host lists that do not contain the host', () => {
    const text = [
      '# a comment',
      '',
      'a.example.com,b.example.com ' + KEY_TYPE + ' ' + KEY
    ].join('\n')
    expect(checkHostKey('b.example.com', 22, KEY_TYPE, KEY, text)).toBe('match')
    expect(checkHostKey('c.example.com', 22, KEY_TYPE, KEY, text)).toBe('unknown')
  })
})

describe('fingerprint / keyTypeOf', () => {
  const blob = Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519', 'utf8'),
    Buffer.from('key-material')
  ])

  it('formats a SHA256 fingerprint like ssh-keygen -l (no padding)', () => {
    const fp = fingerprint(blob)
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]+$/)
    expect(fp).not.toContain('=')
    // Deterministic for a fixed blob.
    expect(fingerprint(blob)).toBe(fp)
  })

  it('reads the key type from the blob prefix', () => {
    expect(keyTypeOf(blob)).toBe('ssh-ed25519')
    expect(keyTypeOf(Buffer.from([0, 0]))).toBe('')
  })
})
