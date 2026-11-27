/**
 * Browser frecency for the start page's "Recent" grid.
 *
 * Which pages this machine actually goes to, scored by how often and how
 * recently — the same idea as a browser history's smart ranking, kept to a
 * forty-entry JSON beside `spotlight-recents.json` rather than in the SQLite
 * schema (which mirrors the Avalonia build field for field) or the portable
 * settings blob (which travels between the two apps). A visit log is per
 * install by nature; neither portable store is its home.
 *
 * The scoring and selection halves are pure functions over a plain array so
 * `tests/frecency.test.ts` can pin them without touching disk; the class is
 * only the IO shell, in the same shape as `SpotlightRecents`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface FrecencyEntry {
  url: string
  title: string
  visits: number
  last: number
}

const MAX_ENTRIES = 40
const RECENT_COUNT = 8
const DAY_MS = 86_400_000

/** Only real pages are worth remembering. */
function recordable(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/**
 * Frequency over recency: visits decayed by age in days. A page visited daily
 * outranks a page visited forty times in one afternoon a month ago, and a
 * fresh single visit still surfaces — which is what "recent" on a start page
 * should mean.
 */
export function frecencyScore(entry: FrecencyEntry, now: number): number {
  const days = Math.max(0, (now - entry.last) / DAY_MS)
  return entry.visits / Math.pow(1 + days, 1.5)
}

/** Record one committed navigation. Returns the next state; never mutates. */
export function recordVisit(entries: FrecencyEntry[], url: string, title: string, now: number): FrecencyEntry[] {
  if (!recordable(url)) return entries
  const key = url.replace(/\/$/, '')
  const next = entries.map((e) => ({ ...e }))
  const hit = next.find((e) => e.url.replace(/\/$/, '') === key)
  if (hit) {
    hit.visits += 1
    hit.last = now
    if (title) hit.title = title
  } else {
    next.push({ url, title, visits: 1, last: now })
  }
  next.sort((a, b) => frecencyScore(b, now) - frecencyScore(a, now))
  return next.length > MAX_ENTRIES ? next.slice(0, MAX_ENTRIES) : next
}

/** Top scored pages, skipping anything the caller already shows elsewhere. */
export function topFrecency(entries: FrecencyEntry[], now: number, exclude: ReadonlySet<string> = new Set()): FrecencyEntry[] {
  const norm = (u: string): string => u.replace(/\/$/, '')
  // Callers hand over URLs as they appear (address bars keep the slash), so the
  // exclude set is normalised too — an exclusion that misses on punctuation is
  // a duplicate row on the start page.
  const skip = new Set([...exclude].map(norm))
  return entries
    .filter((e) => !skip.has(norm(e.url)))
    .sort((a, b) => frecencyScore(b, now) - frecencyScore(a, now))
    .slice(0, RECENT_COUNT)
}

export class BrowserFrecency {
  private entries: FrecencyEntry[] = []
  private path: string
  private loadAttempted = false

  constructor(stateDir: string) {
    this.path = join(stateDir, 'browser-frecency.json')
  }

  private ensureLoaded(): void {
    if (this.loadAttempted) return
    this.loadAttempted = true
    try {
      if (!existsSync(this.path)) return
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as FrecencyEntry[]
      if (Array.isArray(parsed)) {
        this.entries = parsed.filter((e) => typeof e?.url === 'string' && typeof e?.visits === 'number')
      }
    } catch {
      // A corrupt log costs the Recent grid, never the start page itself.
      this.entries = []
    }
  }

  record(url: string, title: string): void {
    if (!recordable(url)) return
    this.ensureLoaded()
    this.entries = recordVisit(this.entries, url, title, Date.now())
    // Fire-and-forget, like the spotlight recents: a navigation must never wait
    // on a disk write.
    try {
      writeFileSync(this.path, JSON.stringify(this.entries), 'utf8')
    } catch {
      /* read-only profile: the grid stays session-only */
    }
  }

  top(exclude: ReadonlySet<string> = new Set()): FrecencyEntry[] {
    this.ensureLoaded()
    return topFrecency(this.entries, Date.now(), exclude)
  }
}
