/**
 * Settings search ranking.
 *
 * The pure half of the Settings window's search field: given the registry's
 * entries and a query, which entries match and in what order. Kept out of the
 * component so the ranking is a test rather than a subjective squint at a list.
 *
 * The tiers, in order: the title starts with the whole query; every query word
 * appears in the title; every query word appears somewhere in the entry's
 * description, keywords, group or sub-header. Ties keep registry order, so
 * related settings stay adjacent.
 */
export interface SearchEntry {
  id: string
  group: string
  sub?: string
  title: string
  description?: string
  keywords?: string[]
}

/** null = no match; higher = better. */
export function scoreEntry(entry: SearchEntry, query: string): number | null {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const title = entry.title.toLowerCase()
  const haystacks = [
    entry.description ?? '',
    (entry.keywords ?? []).join(' '),
    entry.group,
    entry.sub ?? ''
  ].map((text) => text.toLowerCase())
  const words = q.split(/\s+/)

  if (title.startsWith(q) && words.every((word) => title.includes(word))) return 100
  if (words.every((word) => title.includes(word))) return 70
  if (words.every((word) => haystacks.some((text) => text.includes(word)))) return 40
  return null
}

export function filterSettings<T extends SearchEntry>(entries: T[], query: string): T[] {
  const q = query.trim()
  if (!q) return entries
  return entries
    .map((entry, index) => ({ entry, index, score: scoreEntry(entry, q) }))
    .filter((row): row is { entry: T; index: number; score: number } => row.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.entry)
}
