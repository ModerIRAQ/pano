/**
 * Address-bar input normalisation. Mirrors `normalizeUrl` in the main process:
 * anything without a scheme becomes `https://`, and a bare localhost or an IP
 * gets `http://` because those are almost never served over TLS.
 */

const LOCALHOST = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/.*)?$/i

export function normalizeBrowserInput(raw: string): string | null {
  const text = (raw ?? '').trim()
  if (!text) return null

  if (/^(https?|ftp|file|about|data|chrome|edge|view-source|devtools):/i.test(text)) return text
  if (LOCALHOST.test(text)) return `http://${text}`
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) return text

  // A query string with no scheme is a search, not a URL.
  if (/^\s*\S+\s+\S+/.test(text) && !text.includes('/')) {
    return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`
  }
  return `https://${text}`
}
