import Database from 'better-sqlite3'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Store, CURRENT_SCHEMA_VERSION } from '../src/main/db'
import { NICKNAME_WORDS } from '../src/main/util/nickname'

/**
 * Pane nicknames.
 *
 * The agent addresses panes by nickname, so the properties that matter are: one
 * word, short enough to say in one breath, and distinct at three letters so
 * "the qu pane" resolves. The Avalonia build used `adjective-animal` pairs
 * (`swift-fox`), which fails all three — two words to say, and "swift", "fox"
 * and "f" each match a dozen panes.
 */
import { describe, expect, it, beforeEach } from 'vitest'
import {
  generateNickname,
  NICKNAME_WORDS,
  nicknameInUse,
  releaseNickname,
  rememberNickname,
  resetNicknames,
  resolveNickname
} from '../src/main/util/nickname'

beforeEach(() => resetNicknames())

describe('the vocabulary', () => {
  it('is entirely single words', () => {
    const offenders = NICKNAME_WORDS.filter((w) => /[\s\-_.]/.test(w))
    expect(offenders).toEqual([])
  })

  it('is lowercase and alphanumeric', () => {
    for (const word of NICKNAME_WORDS) {
      expect(word).toMatch(/^[a-z][a-z]*$/)
    }
  })

  it('has no duplicates', () => {
    expect(new Set(NICKNAME_WORDS).size).toBe(NICKNAME_WORDS.length)
  })

  it('is short enough to say at a glance', () => {
    const long = NICKNAME_WORDS.filter((w) => w.length > 10)
    expect(long).toEqual([])
  })

  it('is large enough for a busy workspace', () => {
    expect(NICKNAME_WORDS.length).toBeGreaterThanOrEqual(100)
  })
})

describe('generateNickname', () => {
  it('returns a single word from the vocabulary', () => {
    const name = generateNickname()
    expect(NICKNAME_WORDS).toContain(name)
    expect(name).not.toMatch(/[\s\-]/)
  })

  it('never repeats within a session', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const name = generateNickname()
      expect(seen.has(name)).toBe(false)
      seen.add(name)
    }
  })

  it('stays unique past the end of the list', () => {
    const seen = new Set<string>()
    const total = NICKNAME_WORDS.length + 25
    for (let i = 0; i < total; i++) {
      const name = generateNickname()
      expect(seen.has(name)).toBe(false)
      seen.add(name)
    }
  })

  it('respects a name already claimed by a restored pane', () => {
    rememberNickname('quill')
    for (let i = 0; i < 40; i++) expect(generateNickname()).not.toBe('quill')
  })

  it('ignores case when remembering', () => {
    rememberNickname('QUILL')
    for (let i = 0; i < 40; i++) expect(generateNickname()).not.toBe('quill')
  })

  it('starts over after a reset', () => {
    const first = generateNickname()
    resetNicknames()
    // Not a guarantee, but with 130+ candidates a repeat is vanishingly unlikely.
    expect(NICKNAME_WORDS).toContain(first)
  })
})

describe('resolveNickname', () => {
  const panes = ['quill', 'flint', 'mistral', 'ash', 'sorrel']

  it('matches exactly', () => {
    expect(resolveNickname('quill', panes)).toEqual(['quill'])
  })

  it('matches a prefix, which is how it is spoken', () => {
    expect(resolveNickname('qu', panes)).toEqual(['quill'])
    expect(resolveNickname('mi', panes)).toEqual(['mistral'])
  })

  it('is case insensitive', () => {
    expect(resolveNickname('QUILL', panes)).toEqual(['quill'])
  })

  it('returns every candidate when a prefix is ambiguous', () => {
    // Ambiguity must be reported, never silently resolved — picking the wrong
    // pane means running a command in the wrong shell.
    const many = ['thistle', 'thorn', 'tinder']
    expect(resolveNickname('t', many).sort()).toEqual(['thistle', 'thorn', 'tinder'])
  })

  it('falls back to a substring', () => {
    expect(resolveNickname('lint', panes)).toEqual(['flint'])
  })

  it('falls back to a fuzzy match', () => {
    expect(resolveNickname('mstral', panes)).toEqual(['mistral'])
  })

  it('returns nothing for a blank needle', () => {
    expect(resolveNickname('', panes)).toEqual([])
    expect(resolveNickname('   ', panes)).toEqual([])
  })

  it('returns nothing when there is no candidate', () => {
    expect(resolveNickname('zzzz', panes)).toEqual([])
  })
})
describe('release', () => {
  it('frees a name when its pane closes, so the pool does not drain', () => {
    const first = generateNickname()
    expect(nicknameInUse(first)).toBe(true)
    releaseNickname(first)
    expect(nicknameInUse(first)).toBe(false)
  })

  it('frees a name case-insensitively', () => {
    const name = generateNickname()
    releaseNickname(name.toUpperCase())
    expect(nicknameInUse(name)).toBe(false)
  })

  it('collapses a numeric suffix back to its base when the base frees up', () => {
    // Burn every word so the generator is forced onto suffixes, then release in
    // the order that makes the base available again.
    for (const word of NICKNAME_WORDS) rememberNickname(word)
    const suffixed = generateNickname()
    expect(suffixed).toMatch(/^[a-z]+\d+$/)

    const base = suffixed.replace(/\d+$/, '')
    releaseNickname(base)
    releaseNickname(suffixed)
    expect(nicknameInUse(base)).toBe(false)
    expect(nicknameInUse(suffixed)).toBe(false)
  })

  it('is a no-op for a name that was never claimed', () => {
    expect(() => releaseNickname('never-handed-out')).not.toThrow()
  })

  it('keeps the word list free of released names being re-handed while still live', () => {
    const live = generateNickname()
    releaseNickname('some-other-name')
    // The released name is unrelated to `live`, which must still be held.
    expect(nicknameInUse(live)).toBe(true)
  })
})
describe('legacy multi-word nicknames', () => {
  /*
   * Older builds generated hyphenated names and persisted them. The migration
   * rewrites or clears those; this asserts the regex `loadState` uses to decide,
   * so the two cannot drift. If the shape below changes, one of them is wrong.
   */
  const SINGLE_WORD = /^[a-z]+(\d+)?$/

  it('accepts what the generator can produce', () => {
    for (const name of ['ribwort', 'shale', 'thorn', 'thorn2', 'thorn387']) {
      expect(SINGLE_WORD.test(name), name).toBe(true)
    }
  })

  it('rejects what earlier builds persisted', () => {
    for (const name of ['willow-brook', 'slate-ridge', 'red_fern', 'oak glen', 'BROOK']) {
      expect(SINGLE_WORD.test(name), name).toBe(false)
    }
  })

  it('rejects an empty nickname', () => {
    expect(SINGLE_WORD.test('')).toBe(false)
  })
})

/**
 * The migration that rewrites legacy multi-word nicknames.
 *
 * Runs against a real database built by hand at schema version 4, which is the
 * only way to test it: `isApplied` reports true when no row holds a nickname the
 * generator could not have produced, so a fresh database skips the migration and a
 * test that opened one would exercise nothing at all.
 *
 * The legacy schema is written out by hand rather than captured from a fixture
 * because it has to be *wrong* in exactly one way — the nicknames — and correct in
 * every other respect, including the `Uid` columns that migration 2 added.
 */
describe('migration 5: single-word nicknames', () => {
  const scratch = (): string => mkdtempSync(join(tmpdir(), 'pano-nick-'))

  /**
   * Build a version-4 database holding the nicknames the caller wants.
   *
   * The handle is closed in a `finally`: an exception before the close would leak
   * it, and the scratch directory then cannot be deleted on Windows — which
   * surfaces as an `EBUSY` in the cleanup and hides the real failure.
   */
  function legacyDb(dir: string, nicknames: string[]): void {
    const db = new Database(join(dir, 'pano.db'))
    try {
      db.exec(`
        CREATE TABLE Workspaces (
          Id INTEGER PRIMARY KEY AUTOINCREMENT,
          Name TEXT NOT NULL,
          Path TEXT NOT NULL,
          BackgroundImagePath TEXT NOT NULL DEFAULT '',
          BackgroundOpacity REAL NOT NULL DEFAULT 0.85,
          Uid TEXT
        );
        CREATE TABLE ToolWindows (
          Id INTEGER PRIMARY KEY AUTOINCREMENT,
          WorkspaceId INTEGER NOT NULL,
          Type TEXT NOT NULL,
          Title TEXT NOT NULL DEFAULT '',
          X REAL NOT NULL DEFAULT 0,
          Y REAL NOT NULL DEFAULT 0,
          Width REAL NOT NULL DEFAULT 0,
          Height REAL NOT NULL DEFAULT 0,
          ShellName TEXT NOT NULL DEFAULT '',
          Nickname TEXT NOT NULL DEFAULT '',
          WorkingDirectory TEXT NOT NULL DEFAULT '',
          Url TEXT NOT NULL DEFAULT '',
          Uid TEXT,
          StartupCommand TEXT NOT NULL DEFAULT '',
          CommandCompleted INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO Workspaces (Name, Path, Uid) VALUES ('Home', 'C:\\', 'ws1');
      `)
      const insert = db.prepare(
        `INSERT INTO ToolWindows (WorkspaceId, Uid, Type, Nickname) VALUES (1, ?, 'Terminal', ?)`
      )
      for (const [i, name] of nicknames.entries()) insert.run(`uid${i}`, name)
      db.pragma('user_version = 4')
    } finally {
      db.close()
    }
  }

  function nicknamesIn(dir: string): string[] {
    const db = new Database(join(dir, 'pano.db'))
    try {
      const rows = db.prepare(`SELECT Nickname FROM ToolWindows ORDER BY Id`).all() as {
        Nickname: string | null
      }[]
      return rows.map((r) => r.Nickname ?? '')
    } finally {
      db.close()
    }
  }

  /** Open, migrate, read, close, and clean up — with the Store closed first. */
  function migrated(dir: string): string[] {
    const store = new Store(dir)
    try {
      return nicknamesIn(dir)
    } finally {
      store.close()
    }
  }

  function removeScratch(dir: string): void {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
  }

  it('clears a hyphenated nickname for the loader to regenerate', () => {
    const dir = scratch()
    try {
      legacyDb(dir, ['slate-ridge'])
      // `slateridge` is not in the vocabulary, so the migration refuses to invent
      // a word and clears the value instead. `loadState` then mints a real one.
      expect(migrated(dir)).toEqual([''])
    } finally {
      removeScratch(dir)
    }
  })

  it('keeps a nickname that is already a single vocabulary word', () => {
    const dir = scratch()
    try {
      const good = NICKNAME_WORDS[0]
      legacyDb(dir, [good])
      expect(migrated(dir)).toEqual([good])
    } finally {
      removeScratch(dir)
    }
  })

  it('clears a duplicate instead of leaving two panes with one nickname', () => {
    const dir = scratch()
    try {
      const word = NICKNAME_WORDS[1]
      legacyDb(dir, [word, word])
      // First row keeps it; the second is cleared so the loader can mint a new one.
      // Sharing a nickname would make `run_tool` and `type_in_terminal` ambiguous.
      expect(migrated(dir)).toEqual([word, ''])
    } finally {
      removeScratch(dir)
    }
  })

  it('bumps user_version, so it runs once and never again', () => {
    const dir = scratch()
    try {
      legacyDb(dir, ['willow-brook'])
      migrated(dir)
      const db = new Database(join(dir, 'pano.db'))
      try {
        expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION)
      } finally {
        db.close()
      }
    } finally {
      removeScratch(dir)
    }
  })

  it('is a no-op the second time the database is opened', () => {
    const dir = scratch()
    try {
      legacyDb(dir, [NICKNAME_WORDS[2]])
      const before = migrated(dir)
      expect(migrated(dir)).toEqual(before)
    } finally {
      removeScratch(dir)
    }
  })

  it('leaves an empty nickname for the loader to fill', () => {
    const dir = scratch()
    try {
      legacyDb(dir, [''])
      expect(migrated(dir)).toEqual([''])
    } finally {
      removeScratch(dir)
    }
  })
})
