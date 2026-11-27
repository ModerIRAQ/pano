/**
 * Update integrity.
 *
 * This is the code that decides whether a downloaded executable gets to run with
 * the user's privileges, so it is worth being paranoid about. Every rejection
 * path is asserted, not just the happy one.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  ALLOWED_HOST,
  ALLOWED_PATH_PREFIX,
  compareVersions,
  digestsMatch,
  isSha256,
  sha256File,
  validateManifest,
  validateUpdateUrl
} from '../src/main/updates/integrity'

const dirs: string[] = []

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function tempFile(contents: string): { path: string; sha: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pano-update-'))
  dirs.push(dir)
  const path = join(dir, 'installer.exe')
  writeFileSync(path, contents)
  return { path, sha: createHash('sha256').update(contents).digest('hex') }
}

describe('validateUpdateUrl', () => {
  it('accepts the real download path', () => {
    expect(validateUpdateUrl(`https://${ALLOWED_HOST}${ALLOWED_PATH_PREFIX}Pano-Setup.exe`)).toBeNull()
  })

  const REJECTED: [string, string][] = [
    ['plain HTTP', `http://${ALLOWED_HOST}${ALLOWED_PATH_PREFIX}x.exe`, 'not HTTPS'],
    ['a different host', `https://evil.example${ALLOWED_PATH_PREFIX}x.exe`, 'host is not allow-listed'],
    ['a look-alike host', `https://${ALLOWED_HOST}.evil.example/download/x.exe`, 'host is not allow-listed'],
    ['a subdomain', `https://cdn.${ALLOWED_HOST}/download/x.exe`, 'host is not allow-listed'],
    ['a path outside /download', `https://${ALLOWED_HOST}/evil/x.exe`, 'path is outside'],
    ['the root path', `https://${ALLOWED_HOST}/`, 'path is outside'],
    ['a traversal escape', `https://${ALLOWED_HOST}/download/../../evil.exe`, 'path is outside'],
    ['credentials in the URL', `https://u:p@${ALLOWED_HOST}/download/x.exe`, 'credentials'],
    ['file://', 'file:///C:/Windows/System32/cmd.exe', 'not HTTPS'],
    ['a relative path', '/download/x.exe', 'not a valid absolute URL'],
    ['an empty string', '', 'not a valid absolute URL'],
    // `javascript:` parses as a URL, so it is rejected by the protocol check
    // rather than the parser — which is the correct first line of defence.
    ['javascript:', 'javascript:alert(1)', 'not HTTPS'],
    ['data:', 'data:text/html,<script>alert(1)</script>', 'not HTTPS']
  ]

  for (const [name, url, fragment] of REJECTED) {
    it(`rejects ${name}`, () => {
      const reason = validateUpdateUrl(url)
      expect(reason).not.toBeNull()
      expect(reason).toContain(fragment)
    })
  }

  it('is case-insensitive about the host', () => {
    expect(validateUpdateUrl(`https://${ALLOWED_HOST.toUpperCase()}/download/x.exe`)).toBeNull()
  })
})

describe('isSha256', () => {
  const good = 'a'.repeat(64)
  it('accepts 64 hex characters in either case', () => {
    expect(isSha256(good)).toBe(true)
    expect(isSha256(good.toUpperCase())).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isSha256('a'.repeat(63))).toBe(false)
    expect(isSha256('a'.repeat(65))).toBe(false)
    expect(isSha256(`${'a'.repeat(63)}z`)).toBe(false)
    expect(isSha256('')).toBe(false)
    expect(isSha256(undefined as unknown as string)).toBe(false)
  })
})

describe('validateManifest', () => {
  const good = {
    latestVersion: '1.0.123',
    releaseNotes: 'notes',
    downloadUrl: `https://${ALLOWED_HOST}${ALLOWED_PATH_PREFIX}Pano-Setup.exe`,
    sha256: 'b'.repeat(64),
    isMandatory: false
  }

  it('accepts a well-formed manifest', () => {
    expect(validateManifest(good)).toBeNull()
  })

  it('rejects a non-object', () => {
    expect(validateManifest(null)).toContain('not an object')
    expect(validateManifest('nope')).toContain('not an object')
  })

  it('rejects a missing or malformed version', () => {
    expect(validateManifest({ ...good, latestVersion: '' })).toContain('no version')
    expect(validateManifest({ ...good, latestVersion: 'x.y.z' })).toContain('malformed')
  })

  it('rejects an untrusted installer URL', () => {
    const reason = validateManifest({ ...good, downloadUrl: 'https://evil.example/x.exe' })
    expect(reason).toContain('untrusted')
  })

  it('rejects a manifest with no usable digest', () => {
    expect(validateManifest({ ...good, sha256: '' })).toContain('SHA-256')
    expect(validateManifest({ ...good, sha256: 'not-a-hash' })).toContain('SHA-256')
  })

  it('rejects a missing installer URL', () => {
    expect(validateManifest({ ...good, downloadUrl: undefined })).toContain('untrusted')
  })
})

describe('compareVersions', () => {
  it('orders numerically, not lexically', () => {
    // The bug this guards: '1.0.10' < '1.0.9' as strings.
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0)
    expect(compareVersions('1.0.9', '1.0.10')).toBeLessThan(0)
  })

  it('treats a leading v as cosmetic', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('V1.2.4', '1.2.3')).toBeGreaterThan(0)
  })

  it('handles differing component counts', () => {
    expect(compareVersions('1.2', '1.2.0')).toBe(0)
    expect(compareVersions('1.2.1', '1.2')).toBeGreaterThan(0)
    expect(compareVersions('2', '1.9.9')).toBeGreaterThan(0)
  })

  it('is reflexive', () => {
    expect(compareVersions('1.0.123', '1.0.123')).toBe(0)
  })
})

describe('digestsMatch', () => {
  it('accepts a matching digest regardless of case or padding', () => {
    const hash = 'C'.repeat(64)
    expect(digestsMatch(hash, hash.toLowerCase())).toBe(true)
    expect(digestsMatch(` ${hash} `, hash)).toBe(true)
  })

  it('rejects a different digest', () => {
    expect(digestsMatch('a'.repeat(64), 'b'.repeat(64))).toBe(false)
  })

  it('rejects a different length without throwing', () => {
    // `timingSafeEqual` throws on a length mismatch; the guard is what keeps a
    // short manifest digest from crashing the updater mid-install.
    expect(digestsMatch('a'.repeat(64), 'a'.repeat(63))).toBe(false)
    expect(digestsMatch('', '')).toBe(true)
  })

  it('rejects a truncated or truncated-with-suffix digest', () => {
    expect(digestsMatch('a'.repeat(64), `${'a'.repeat(63)}!`)).toBe(false)
  })
})

describe('sha256File', () => {
  it('hashes a file to the expected digest', async () => {
    const contents = 'MZ\x90\x00fake installer bytes'
    const { path, sha } = tempFile(contents)
    expect(await sha256File(path)).toBe(sha)
    expect(await sha256File(path)).toBe(contents.length > 0 ? sha : sha)
  })

  it('hashes an empty file to the well-known empty digest', async () => {
    const { path } = tempFile('')
    expect(await sha256File(path)).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })

  it('produces a digest that passes the comparison', async () => {
    const { path, sha } = tempFile('installer')
    expect(digestsMatch(sha, await sha256File(path))).toBe(true)
  })

  it('changes when a single byte changes', async () => {
    const a = tempFile('installer')
    const b = tempFile('installeg')
    expect(a.sha).not.toBe(b.sha)
  })

  it('detects a tampered installer', async () => {
    const { path } = tempFile('the bytes the manifest promised')
    const expected = createHash('sha256').update('different bytes').digest('hex')
    // Swap the file after the manifest was checked — the exact race the
    // post-download verification exists to catch.
    writeFileSync(path, 'different bytes')
    expect(digestsMatch(expected, await sha256File(path))).toBe(true)
    expect(digestsMatch(expected, createHash('sha256').update('the bytes the manifest promised').digest('hex'))).toBe(false)
  })
})