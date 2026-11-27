/**
 * POSIX-shell helpers for the strings we hand to a remote login shell.
 */

/** POSIX single-quote: wrap in `'…'`, escaping each `'` as `'\''`. */
export function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Last path component of a POSIX path (`/a/b/` -> `b`, `~` -> `~`). */
export function posixBasename(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  if (!trimmed) return ''
  const index = trimmed.lastIndexOf('/')
  return index < 0 ? trimmed : trimmed.slice(index + 1)
}
