/**
 * Tiered fuzzy matcher used by Spotlight and by the agent's nickname resolver.
 *
 * The Avalonia build (`Services/FuzzyMatcher.cs`) ranked with a tiered score and
 * returned match spans for highlighting. This is a faithful reimplementation of
 * that contract:
 *
 *   score < 0            no match
 *   tier 5 (900+)        exact, case-insensitive
 *   tier 4 (700+)        whole query is a prefix of the text
 *   tier 3 (500+)        query starts a word inside the text
 *   tier 2 (300+)        query is a contiguous substring
 *   tier 1 (100+)        query matches as a subsequence
 *
 * Within a tier the score rises with earlier first-match positions and with
 * tighter length ratios, so `term` beats `terminal-fallback-service`.
 */

export interface MatchSpan {
  start: number
  end: number
}

export interface FuzzyResult {
  score: number
  spans: MatchSpan[]
}

const TIER_EXACT = 900
const TIER_PREFIX = 700
const TIER_WORD = 500
const TIER_SUBSTRING = 300
const TIER_SUBSEQUENCE = 100

const WORD_BOUNDARY = /[\s\-_./\\:@#+([{'"`]/

function isBoundary(text: string, index: number): boolean {
  if (index <= 0) return true
  return WORD_BOUNDARY.test(text[index - 1])
}

/**
 * @param text  haystack
 * @param query needle, already lower-cased
 * @param lowerText pre-lowercased haystack (avoids re-allocating per candidate)
 */
export function fuzzyScore(lowerText: string, query: string): FuzzyResult {
  if (!query) return { score: TIER_EXACT + 50, spans: [] }
  if (!lowerText) return { score: -1, spans: [] }

  if (lowerText === query) {
    return { score: TIER_EXACT + 50, spans: [{ start: 0, end: lowerText.length }] }
  }

  if (lowerText.startsWith(query)) {
    return {
      score: TIER_PREFIX + posBonus(0) + densityBonus(0, query.length, lowerText.length),
      spans: [{ start: 0, end: query.length }]
    }
  }

  const boundaryAt = wordStartIndex(lowerText, query)
  if (boundaryAt >= 0) {
    return {
      score: TIER_WORD + posBonus(boundaryAt) + densityBonus(boundaryAt, query.length, lowerText.length),
      spans: [{ start: boundaryAt, end: boundaryAt + query.length }]
    }
  }

  const sub = lowerText.indexOf(query)
  if (sub >= 0) {
    return {
      score: TIER_SUBSTRING + posBonus(sub) + densityBonus(sub, query.length, lowerText.length),
      spans: [{ start: sub, end: sub + query.length }]
    }
  }

  const spans = subsequenceSpans(lowerText, query)
  if (spans.length === query.length) {
    const first = spans[0].start
    const last = spans[spans.length - 1].end
    return {
      score:
        TIER_SUBSEQUENCE +
        posBonus(first) +
        densityBonus(first, last - first, lowerText.length) +
        compactBonus(spans),
      spans: mergeSpans(spans)
    }
  }

  return { score: -1, spans: [] }
}

function wordStartIndex(lowerText: string, query: string): number {
  let from = 0
  for (;;) {
    const at = lowerText.indexOf(query, from)
    if (at < 0) return -1
    if (isBoundary(lowerText, at)) return at
    from = at + 1
  }
}

function subsequenceSpans(lowerText: string, query: string): MatchSpan[] {
  const spans: MatchSpan[] = []
  let qi = 0
  for (let ti = 0; ti < lowerText.length && qi < query.length; ti++) {
    if (lowerText[ti] === query[qi]) {
      spans.push({ start: ti, end: ti + 1 })
      qi++
    }
  }
  return spans
}

function mergeSpans(spans: MatchSpan[]): MatchSpan[] {
  const out: MatchSpan[] = []
  for (const span of spans) {
    const last = out[out.length - 1]
    if (last && last.end === span.start) last.end = span.end
    else out.push({ ...span })
  }
  return out
}

/** Earlier first match is worth up to +90. */
function posBonus(first: number): number {
  return Math.max(0, 90 - Math.min(90, first * 3))
}

/** Tighter hit relative to the haystack is worth up to +90. */
function densityBonus(start: number, length: number, total: number): number {
  if (total <= 0) return 0
  const tail = total - (start + length)
  return Math.max(0, 90 - (start + tail) * 2)
}

/** Adjacent (non-gapped) subsequence matches win. */
function compactBonus(spans: MatchSpan[]): number {
  let gaps = 0
  for (let i = 1; i < spans.length; i++) if (spans[i].start > spans[i - 1].end) gaps++
  return Math.max(0, 60 - gaps * 12)
}

/** Convenience wrapper used where the lower-cased haystack is not cached. */
export function match(text: string, query: string): FuzzyResult {
  return fuzzyScore(text.toLowerCase(), query.toLowerCase())
}

/** Split `text` into alternating plain / highlighted runs for rendering. */
export function toRuns(text: string, spans: MatchSpan[]): { text: string; isMatch: boolean }[] {
  const ordered = [...spans].filter((s) => s.end > s.start).sort((a, b) => a.start - b.start)
  const runs: { text: string; isMatch: boolean }[] = []
  let cursor = 0
  for (const span of ordered) {
    const start = Math.max(cursor, span.start)
    if (span.end <= start) continue
    if (start > cursor) runs.push({ text: text.slice(cursor, start), isMatch: false })
    runs.push({ text: text.slice(start, span.end), isMatch: true })
    cursor = span.end
  }
  if (cursor < text.length) runs.push({ text: text.slice(cursor), isMatch: false })
  return runs.length ? runs : [{ text, isMatch: false }]
}
