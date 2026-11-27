/**
 * Pane nicknames.
 *
 * The Avalonia build produced `adjective-animal` pairs — `swift-fox`. Two words
 * are awkward to say aloud, slow to type, and ambiguous by prefix: "swift",
 * "fox" and "f" all match a dozen panes. These are single words instead, which is
 * what the agent needs when a user says "the quill pane".
 */
import { fuzzyScore } from './fuzzy'

const WORDS = [
  // Conifers and hardwoods
  'thorn', 'quill', 'bracken', 'flint', 'ember', 'hollow', 'marrow', 'pebble',
  'sable', 'tinder', 'willow', 'yarrow', 'cinder', 'hazel', 'juniper', 'lichen',
  'rowan', 'sorrel', 'thistle', 'umbra', 'yew', 'alder', 'ash', 'beech', 'birch',
  'cedar', 'elm', 'larch', 'maple', 'spruce', 'alpine',

  // Stone, metal, glass
  'slate', 'basalt', 'gypsum', 'mica', 'quartz', 'shale', 'chert', 'copper',
  'zinc', 'iron', 'steel', 'bronze', 'nickel', 'cobalt', 'verdigris', 'patina',

  // Water and weather
  'mistral', 'drizzle', 'squall', 'gust', 'nimbus', 'cirrus', 'stratus',
  'tide', 'shoal', 'spray', 'kelp', 'otter', 'heron', 'tern', 'gull',
  'brine', 'current', 'eddy',

  // Field and meadow
  'fennel', 'clover', 'thrift', 'comfrey', 'burdock', 'teasel', 'trefoil',
  'vetch', 'chickweed', 'ribwort', 'selfheal', 'sanicle', 'valerian', 'lovage',

  // Small creatures
  'shrew', 'vole', 'mole', 'hare', 'stoat', 'fennec', 'pika', 'lemming',
  'marten', 'polecat', 'quokka', 'bandicoot', 'dugong', 'tapir', 'pangolin',
  'ocelot', 'caracal', 'serval', 'lynx', 'genet',

  // Terrain
  'cairn', 'crag', 'saddle', 'gorge', 'delta', 'estuary', 'fen',
  'moor', 'heath', 'chalk', 'boulder', 'couloir', 'moraine', 'talus',

  // Instruments and marks
  'beacon', 'compass', 'astrolabe', 'sextant', 'plumb', 'chisel', 'anvil',
  'lantern', 'wick', 'bellows', 'crucible', 'tinderbox'
] as const

let used = new Set<string>()

export function resetNicknames(): void {
  used = new Set<string>()
}

export function rememberNickname(name: string): void {
  if (name) used.add(name.toLowerCase())
}

/**
 * A single word, never previously handed out in this session.
 *
 * Suffix rather than reuse on exhaustion: the agent addresses panes by nickname,
 * so two panes sharing a name is a correctness bug, not a cosmetic one.
 */
export function generateNickname(): string {
  const available = WORDS.filter((w) => !used.has(w))
  const pool = available.length ? available : WORDS
  const base = pool[Math.floor(Math.random() * pool.length)]
  if (!used.has(base)) {
    used.add(base)
    return base
  }
  for (let n = 2; n < 500; n++) {
    const next = `${base}${n}`
    if (!used.has(next)) {
      used.add(next)
      return next
    }
  }
  return `${base}${used.size}`
}

/**
 * Give a name back.
 *
 * A closed pane's nickname must not stay claimed, or the pool drains monotonically
 * over a session: open and close twenty terminals and every name is burnt, and the
 * next twenty get numeric suffixes (`thorn2`, `thorn3`) for no reason other than
 * that the app forgot. The Avalonia build had `Release` for exactly this.
 *
 * Releasing also collapses a suffix back to its base word when that becomes free,
 * so `thorn2` closing after `thorn` did gives the next pane plain `thorn` instead
 * of drifting further out.
 */
export function releaseNickname(name: string): void {
  if (!name) return
  const key = name.toLowerCase()
  used.delete(key)

  // `thorn2` -> `thorn`, if `thorn` is now unclaimed. Only the numeric-suffix shape
  // the generator actually produces matches, and no vocabulary word ends in a
  // digit, so there is nothing else this could eat.
  const base = /^([a-z]+?)(\d+)$/.exec(key)
  if (base && !used.has(base[1])) used.delete(base[1])
}

/** Whether a name is currently claimed. Used by tests and diagnostics. */
export function nicknameInUse(name: string): boolean {
  return used.has(name.toLowerCase())
}
export const NICKNAME_WORDS: readonly string[] = WORDS

/**
 * Lenient resolution, matching how the agent is told to read nicknames aloud:
 * "qu" resolves to `quill`. Every candidate is returned so the caller can ask the
 * user to disambiguate rather than guessing.
 */
export function resolveNickname(needle: string, haystacks: string[]): string[] {
  const q = needle.trim().toLowerCase()
  if (!q) return []
  const exact = haystacks.filter((h) => h.toLowerCase() === q)
  if (exact.length) return exact

  const prefix = haystacks.filter((h) => h.toLowerCase().startsWith(q))
  if (prefix.length) return prefix

  const contains = haystacks.filter((h) => h.toLowerCase().includes(q))
  if (contains.length) return contains

  return haystacks
    .map((h) => ({ h, score: fuzzyScore(h.toLowerCase(), q).score }))
    .filter((r) => r.score >= 300)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.h)
}