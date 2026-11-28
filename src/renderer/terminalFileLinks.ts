/**
 * Clickable `file:line:col` path detection and resolution for xterm.js lines.
 */

export interface FileLinkMatch {
  text: string
  path: string
  line?: number
  col?: number
  startIndex: number
  endIndex: number
}

const URL_SPAN_RE = /[a-z][a-z0-9+.-]*:\/\/\S+/gi

const FILE_CANDIDATE_RE =
  /(?:[A-Za-z]:[\\/][^\s"'<>|*?\x00-\x1f`]+|(?:\.{1,2}[\\/]|[A-Za-z0-9_.@-]+[\\/])[A-Za-z0-9_.@\\/-]+\.[A-Za-z0-9]{1,12})(?:\(\d+(?:,\s*\d+)?\)|:\d+(?::\d+)?)?/g

const TRAILING_NOISE_RE = /[.,;'"`\]]+$/
const LOCATION_SUFFIX_RE = /^(.*?)(?:\((\d+)(?:,\s*(\d+))?\)|:(\d+)(?::(\d+))?)$/

/** Extract clickable local/workspace file references from a terminal output line. */
export function extractFileLinks(line: string): FileLinkMatch[] {
  if (!line) return []

  const urlRanges: Array<[number, number]> = []
  URL_SPAN_RE.lastIndex = 0
  let urlMatch: RegExpExecArray | null
  while ((urlMatch = URL_SPAN_RE.exec(line))) {
    urlRanges.push([urlMatch.index, urlMatch.index + urlMatch[0].length])
  }

  const matches: FileLinkMatch[] = []
  FILE_CANDIDATE_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = FILE_CANDIDATE_RE.exec(line))) {
    const startIndex = match.index
    let raw = match[0]

    // Skip anything before the candidate if attached mid-word (e.g. foo:C:\bar).
    if (startIndex > 0 && /[A-Za-z0-9_]/.test(line[startIndex - 1])) continue

    raw = raw.replace(TRAILING_NOISE_RE, '')
    // Strip unmatched trailing ')' when not part of `(line[,col])`.
    if (raw.endsWith(')') && !/\(\d+(?:,\s*\d+)?\)$/.test(raw)) {
      raw = raw.slice(0, -1)
    }
    if (!raw) continue

    const endIndex = startIndex + raw.length
    if (urlRanges.some(([uStart, uEnd]) => startIndex >= uStart && endIndex <= uEnd)) continue

    // Reject bare hh:mm:ss timestamps or drive-only strings.
    if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(raw)) continue

    const loc = LOCATION_SUFFIX_RE.exec(raw)
    if (!loc) continue

    const pathPart = loc[1]
    if (!pathPart || pathPart.length < 3) continue

    const lineStr = loc[2] ?? loc[4]
    const colStr = loc[3] ?? loc[5]

    matches.push({
      text: raw,
      path: pathPart,
      line: lineStr ? Number(lineStr) : undefined,
      col: colStr ? Number(colStr) : undefined,
      startIndex,
      endIndex
    })
  }

  return matches
}

/** Resolve a matched file path against a workspace/pane working directory. */
export function resolveFileLinkPath(rawPath: string, workingDirectory?: string | null): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''

  // Windows drive-letter or UNC absolute path.
  if (/^[A-Za-z]:[\\/]/.test(trimmed) || /^\\\\/.test(trimmed)) {
    return trimmed.replace(/\//g, '\\')
  }
  // POSIX root path.
  if (trimmed.startsWith('/')) {
    return trimmed
  }

  const cwd = (workingDirectory ?? '').trim()
  if (!cwd) return trimmed

  const useWinSep = /^[A-Za-z]:/.test(cwd) || cwd.includes('\\')
  const sep = useWinSep ? '\\' : '/'
  const combined = `${cwd.replace(/[\\/]+$/, '')}/${trimmed}`.replace(/\\/g, '/')

  const parts = combined.split('/')
  const resolved: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]
    if (!seg || seg === '.') continue
    if (seg === '..') {
      // Keep drive root (`C:`) intact.
      if (resolved.length > 0 && !(resolved.length === 1 && /^[A-Za-z]:$/.test(resolved[0]))) {
        resolved.pop()
      }
      continue
    }
    resolved.push(seg)
  }

  const prefix = combined.startsWith('/') ? '/' : ''
  const joined = prefix + resolved.join(sep)
  return useWinSep ? joined : joined.replace(/\\/g, '/')
}
