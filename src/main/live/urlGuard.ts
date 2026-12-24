/**
 * Strict URL validation and host-matching helpers for Live Mode / External STT / TTS.
 *
 * Security invariants:
 *  - User-configured base URLs must use `http:` or `https:` with no embedded credentials.
 *  - Same-host API key inheritance MUST match parsed `URL.hostname` over `https:`,
 *    never substring `.includes(...)` (which would match `https://evil.com/openrouter.ai`).
 *  - IPC audio/text payloads are bounded to prevent unbounded memory allocation.
 */

export const MAX_WAV_BASE64_BYTES = 25 * 1024 * 1024
export const MAX_PCM_CHUNK_BASE64_BYTES = 512 * 1024
export const MAX_LIVE_TEXT_CHARS = 16_000
export const MAX_TTS_TEST_CHARS = 1_000

export function parseHttpBaseUrl(
  rawUrl: string
): { ok: true; baseUrl: string; hostname: string; protocol: 'http:' | 'https:' } | { ok: false; error: string } {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) return { ok: false, error: 'Base URL is empty.' }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Base URL is not a valid URL.' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Base URL must start with https:// or http://.' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Base URL must not contain embedded credentials.' }
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Base URL is missing a hostname.' }
  }

  return {
    ok: true,
    baseUrl: trimmed,
    hostname: parsed.hostname.toLowerCase(),
    protocol: parsed.protocol
  }
}

export function isOpenRouterHost(rawUrl: string): boolean {
  const res = parseHttpBaseUrl(rawUrl)
  if (!res.ok || res.protocol !== 'https:') return false
  return res.hostname === 'openrouter.ai' || res.hostname.endsWith('.openrouter.ai')
}

export function isGoogleAiHost(rawUrl: string): boolean {
  const res = parseHttpBaseUrl(rawUrl)
  if (!res.ok || res.protocol !== 'https:') return false
  return res.hostname === 'generativelanguage.googleapis.com'
}

export function isLocalHost(rawUrl: string): boolean {
  const res = parseHttpBaseUrl(rawUrl)
  if (!res.ok) return false
  return (
    res.hostname === 'localhost' ||
    res.hostname === '127.0.0.1' ||
    res.hostname === '::1' ||
    res.hostname === '[::1]'
  )
}
