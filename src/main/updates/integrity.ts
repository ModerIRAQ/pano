/**
 * Update integrity rules.
 *
 * Kept apart from `updateService.ts` so the security-critical parts — URL
 * allow-listing, manifest validation, digest comparison, version ordering — are
 * pure and testable without a network, a temp directory or a stubbed `spawn`.
 *
 * The rule the whole service rests on: an update is *only* accepted if it comes
 * over HTTPS from an allow-listed host **and** its SHA-256 matches. Neither
 * alone is sufficient, and Authenticode is deliberately not required because CI
 * does not code-sign (requiring it would reject every update).
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { UpdateManifest } from '../../shared/types'

export const ALLOWED_HOST = 'pano.iqtp.top'
export const ALLOWED_PATH_PREFIX = '/download/'
export const MANIFEST_URL = `https://${ALLOWED_HOST}${ALLOWED_PATH_PREFIX}update-manifest.json`
export const MAX_INSTALLER_BYTES = 512 * 1024 * 1024

/**
 * @returns a human-readable reason the URL is untrusted, or `null` when it is fine.
 *          Every rejection path is named, because "update blocked" with no cause
 *          is unactionable for the user.
 */
export function validateUpdateUrl(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'not a valid absolute URL'
  }
  if (url.protocol !== 'https:') return 'not HTTPS'
  // Host and path both have to match: an allow-listed host with an arbitrary
  // path would still let a redirect-ish object reference something else.
  if (url.hostname.toLowerCase() !== ALLOWED_HOST) return 'host is not allow-listed'
  if (!url.pathname.startsWith(ALLOWED_PATH_PREFIX)) return 'path is outside /download/'
  // Credentials in the URL are a phishing trick and have no legitimate use.
  if (url.username || url.password) return 'URL carries credentials'
  return null
}

export function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test((value ?? '').trim())
}

/** Compare two dotted versions numerically, component by component. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .replace(/^v/i, '')
      .split('.')
      .map((part) => {
        const n = parseInt(part, 10)
        return Number.isFinite(n) ? n : 0
      })
  const left = parse(a)
  const right = parse(b)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/**
 * Normalize manifest object to ensure camelCase properties regardless of whether
 * it was published with PascalCase (C# .NET) or camelCase (JS/Node).
 */
export function normalizeManifest(raw: unknown): Partial<UpdateManifest> {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  return {
    latestVersion: String(r.latestVersion ?? r.LatestVersion ?? r.version ?? ''),
    releaseNotes: String(r.releaseNotes ?? r.ReleaseNotes ?? ''),
    downloadUrl: String(r.downloadUrl ?? r.DownloadUrl ?? r.url ?? ''),
    sha256: String(r.sha256 ?? r.Sha256 ?? ''),
    isMandatory: Boolean(r.isMandatory ?? r.IsMandatory ?? false)
  }
}

/**
 * Validate a manifest before anything is downloaded. Returns a reason on
 * failure so the user-facing message says what was wrong with it.
 */
export function validateManifest(manifest: unknown): string | null {
  if (!manifest || typeof manifest !== 'object') return 'the manifest is not an object'
  const m = normalizeManifest(manifest)
  if (!m.latestVersion || !m.latestVersion.trim()) return 'the manifest has no version'
  if (compareVersions(m.latestVersion, '0.0.0') === 0) return 'the manifest version is malformed'
  const urlError = validateUpdateUrl(m.downloadUrl ?? '')
  if (urlError) return `the installer URL is untrusted: ${urlError}`
  if (!isSha256(m.sha256 ?? '')) return 'the manifest has no valid SHA-256'
  return null
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/**
 * Constant-time digest comparison.
 *
 * `timingSafeEqual` throws on a length mismatch, so the lengths are compared
 * first — which leaks only the digest's length, never its contents.
 */
export function digestsMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected.trim().toLowerCase(), 'utf8')
  const b = Buffer.from(actual.trim().toLowerCase(), 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}