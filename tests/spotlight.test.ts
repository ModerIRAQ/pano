/**
 * Fuzzy matching and Spotlight ranking.
 *
 * The ranking contract comes from `Services/SpotlightRanker.cs`: an empty query
 * shows two sections (recents then suggestions), a non-empty query is a flat
 * best-first list with no headers, and matched title runs are highlighted.
 */
import { describe, expect, it } from 'vitest'
import { fuzzyScore, match, toRuns } from '../src/main/util/fuzzy'
import {
  builtInCommands,
  builtInSuggestionIds,
  rank,
  settingCommands,
  workspaceCommands,
  toolCommands,
  paneCommands,
  type SpotlightCommand
} from '../src/main/spotlight'
import type { AppSettings } from '../src/shared/types'
import { defaultAppSettings } from '../src/shared/types'

describe('fuzzyScore tiers', () => {
  it('scores an exact match highest', () => {
    const exact = match('settings', 'settings')
    const prefix = match('settings', 'sett')
    const substring = match('my settings file', 'settings')
    const subsequence = match('somewhere in the text', 'st')
    expect(exact.score).toBeGreaterThan(prefix.score)
    expect(prefix.score).toBeGreaterThan(substring.score)
    expect(substring.score).toBeGreaterThan(subsequence.score)
  })

  it('reports no match for an absent subsequence', () => {
    expect(match('settings', 'zzz').score).toBe(-1)
    expect(match('', 'x').score).toBe(-1)
  })

  it('prefers a word-start match over a mid-word one', () => {
    const word = match('open settings now', 'settings')
    const mid = match('opensettings', 'settings')
    expect(word.score).toBeGreaterThan(mid.score)
  })

  it('prefers an earlier match', () => {
    expect(match('settings-panel', 'set').score).toBeGreaterThan(match('panel-settings', 'set').score)
  })

  it('is case insensitive', () => {
    expect(match('Settings', 'settings').score).toBe(match('settings', 'SETTINGS').score)
  })

  it('gives an empty query a positive score', () => {
    expect(fuzzyScore('anything', '').score).toBeGreaterThan(0)
  })

  it('treats -, _, ., / and space as word boundaries', () => {
    for (const sep of ['-', '_', '.', '/', ' ', ':']) {
      expect(match(`foo${sep}bar`, 'bar').score).toBeGreaterThan(500)
    }
  })
})

describe('match spans and highlight runs', () => {
  it('produces a span covering the match', () => {
    const result = match('open settings', 'settings')
    expect(result.spans).toHaveLength(1)
    expect(result.spans[0]).toEqual({ start: 5, end: 13 })
  })

  it('merges adjacent subsequence hits into one span', () => {
    const result = match('abcdef', 'abc')
    expect(result.spans).toHaveLength(1)
  })

  it('splits a gapped subsequence into separate spans', () => {
    const result = match('a-b-c', 'abc')
    expect(result.spans.length).toBeGreaterThan(1)
  })

  it('turns spans into alternating plain and match runs', () => {
    const runs = toRuns('open settings', [{ start: 5, end: 13 }])
    expect(runs).toEqual([
      { text: 'open ', isMatch: false },
      { text: 'settings', isMatch: true }
    ])
  })

  it('returns a single plain run for no spans', () => {
    expect(toRuns('text', [])).toEqual([{ text: 'text', isMatch: false }])
  })

  it('rebuilds the original string from the runs', () => {
    const text = 'the quick brown fox'
    const runs = toRuns(text, [{ start: 16, end: 19 }])
    expect(runs.map((r) => r.text).join('')).toBe(text)
  })

  it('drops overlapping spans', () => {
    const runs = toRuns('abcd', [
      { start: 0, end: 2 },
      { start: 1, end: 3 }
    ])
    expect(runs.map((r) => r.text).join('')).toBe('abcd')
  })
})

// ---------------------------------------------------------------------------

const commands: SpotlightCommand[] = [
  ...builtInCommands(),
  ...workspaceCommands([
    { uid: 'w1', name: 'superdev', path: 'C:\\Projects\\superdev' },
    { uid: 'w2', name: 'Documents', path: 'C:\\Users\\dev\\Documents' }
  ]),
...toolCommands([
    { name: 'opencode', command: 'opencode', workingDirectory: '', shell: '', launchDirectly: true },
    { name: 'claude', command: 'claude', workingDirectory: '', shell: '', launchDirectly: false }
  ]),
  ...settingCommands(defaultAppSettings()),
  ...paneCommands([{ uid: 'p1', nickname: 'swift-fox', kind: 'Terminal' }])
]

const noBoost = (): number => 0

describe('rank — empty query', () => {
  it('shows recents first, then suggestions, in section order', () => {
    const rows = rank('', commands, ['pano.settings.open'], builtInSuggestionIds(), noBoost)
    const sections = rows.map((r) => r.sectionTitle)
    expect(sections[0]).toBe('Recent')
    expect(sections).toContain('Suggestions')
    expect(rows[0].id).toBe('pano.settings.open')
  })

  it('marks only the first row of a section as its start', () => {
    const rows = rank('', commands, ['pano.settings.open'], builtInSuggestionIds(), noBoost)
    expect(rows.filter((r) => r.isSectionStart).length).toBe(2)
  })

it('caps recents at 5 and suggestions at 7', () => {
    // A synthetic list with 20 plain commands, so nothing is skipped for being
    // search-only and each section's cap is what limits it.
    const many: SpotlightCommand[] = Array.from({ length: 20 }, (_, i) => ({
      id: `c${i}`,
      title: `Command ${i}`,
      subtitle: null,
      group: 'Action',
      keywords: null,
      searchableOnly: false
    }))
    const ids = many.map((c) => c.id)
    const rows = rank('', many, ids.slice(0, 9), ids.slice(9, 20), noBoost)
    expect(rows.filter((r) => r.sectionTitle === 'Recent')).toHaveLength(5)
    expect(rows.filter((r) => r.sectionTitle === 'Suggestions')).toHaveLength(7)
  })

  it('never repeats an id across the two sections', () => {
    const ids = ['pano.terminal.new', 'pano.settings.open']
    const rows = rank('', commands, ids, ids, noBoost)
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
  })

  it('ignores an unknown recency id', () => {
    const rows = rank('', commands, ['nope'], builtInSuggestionIds(), noBoost)
    expect(rows.every((r) => r.id !== 'nope')).toBe(true)
  })

  it('omits search-only commands from the suggestions', () => {
    const rows = rank('', commands, [], ['pano.pane.close:swift-fox'], noBoost)
    expect(rows.some((r) => r.id === 'pano.pane.close:swift-fox')).toBe(false)
  })

  it('produces an unhighlighted title for an unranked row', () => {
    const rows = rank('', commands, ['pano.settings.open'], [], noBoost)
    expect(rows[0].name).toBe('Settings')
    expect(rows[0].titleRuns).toEqual([{ text: 'Settings', isMatch: false }])
  })
})

describe('rank — with a query', () => {
  it('returns a flat list with no section headers', () => {
    const rows = rank('new', commands, [], [], noBoost)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.sectionTitle === null)).toBe(true)
  })

  it('finds a command by its title', () => {
    const rows = rank('browser', commands, [], [], noBoost)
    expect(rows[0].id).toBe('pano.browser.new')
  })

  it('finds a workspace by its name', () => {
    const rows = rank('superdev', commands, [], [], noBoost)
    expect(rows.some((r) => r.name === 'Go to superdev')).toBe(true)
  })

  it('finds a tool by its name', () => {
    const rows = rank('opencode', commands, [], [], noBoost)
    expect(rows[0].id).toBe('pano.tool.run:opencode')
  })

it('matches a hidden keyword', () => {
    // "topmost" appears only in the keywords of the always-on-top toggle.
    const rows = rank('topmost', commands, [], [], noBoost)
    expect(rows.some((r) => r.id === 'pano.setting.alwaysOnTop')).toBe(true)
  })

  it('drops commands that match nothing', () => {
    const rows = rank('zzzzqqqq', commands, [], [], noBoost)
    expect(rows).toHaveLength(0)
  })

  it('highlights the matched run', () => {
    const rows = rank('brow', commands, [], [], noBoost)
    const browser = rows.find((r) => r.id === 'pano.browser.new')!
    expect(browser.titleRuns.some((run) => run.isMatch)).toBe(true)
    expect(browser.name).toBe('New Browser')
    expect(browser.titleRuns.map((r) => r.text).join('')).toBe('New Browser')
  })

  it('orders a title match ahead of a keyword-only match', () => {
    // "term" is a title for one command and only a keyword for another.
    const flat: SpotlightCommand[] = [
      { id: 'kw', title: 'zzz', subtitle: null, group: 'Action', keywords: 'term', searchableOnly: false },
      { id: 'ti', title: 'term', subtitle: null, group: 'Action', keywords: null, searchableOnly: false }
    ]
    expect(rank('term', flat, [], [], noBoost).map((r) => r.id)).toEqual(['ti', 'kw'])
  })

  it('breaks a score tie with the recency boost', () => {
    // Identical titles score identically, so only the boost can order them.
    const flat: SpotlightCommand[] = [
      { id: 'a', title: 'alpha', subtitle: null, group: 'Action', keywords: null, searchableOnly: false },
      { id: 'b', title: 'alpha', subtitle: null, group: 'Action', keywords: null, searchableOnly: false }
    ]
    const rows = rank('al', flat, [], [], (id) => (id === 'b' ? 10 : 0))
    expect(rows.map((r) => r.id)).toEqual(['b', 'a'])
  })

it('keeps input order when nothing separates two identical entries', () => {
    // With identical titles the alphabetical tie-break compares equal, so the
    // sort is stable and the caller's order survives — the documented behaviour.
    const flat: SpotlightCommand[] = [
      { id: 'z', title: 'alpha', subtitle: null, group: 'Action', keywords: null, searchableOnly: false },
      { id: 'a', title: 'alpha', subtitle: null, group: 'Action', keywords: null, searchableOnly: false }
    ]
    expect(rank('al', flat, [], [], noBoost).map((r) => r.id)).toEqual(['z', 'a'])
  })

  it('truncates to maxResults after sorting', () => {
    const rows = rank('e', commands, [], [], noBoost, 3)
    expect(rows).toHaveLength(3)
  })

  it('returns nothing when there are no commands', () => {
    expect(rank('x', [], [], [], noBoost)).toHaveLength(0)
    expect(rank('', commands, [], [], noBoost, 0)).toHaveLength(0)
  })

  it('keeps search-only commands out of a query that does not match their title', () => {
    const rows = rank('close', commands, [], [], noBoost)
    const closeRow = rows.find((r) => r.id === 'pano.pane.close:swift-fox')
    expect(closeRow?.titleRuns.some((r) => r.isMatch)).toBe(true)
  })
})

describe('command registry content', () => {
  it('exposes the built-in actions, including the remote-workspace pair', () => {
    const ids = builtInCommands().map((c) => c.id)
    expect(ids).toEqual([
      'pano.terminal.new',
      'pano.browser.new',
      'pano.ai.toggle',
      'pano.settings.open',
      'pano.tools.closeAll',
      'pano.workspace.next',
      'pano.workspace.previous',
      'pano.workspace.add',
      'pano.workspace.addRemote',
      'pano.remote.forwardPort'
    ])
  })

  it('curates the empty-query suggestions in the documented order', () => {
    expect(builtInSuggestionIds()).toEqual([
      'pano.terminal.new',
      'pano.browser.new',
      'pano.settings.open',
      'pano.ai.toggle',
      'pano.workspace.add',
      'pano.workspace.next',
      'pano.tools.closeAll'
    ])
  })

  it('creates three pane commands per pane', () => {
    const rows = paneCommands([{ uid: 'a', nickname: 'witty-moose', kind: 'Terminal' }])
    expect(rows.map((r) => r.id)).toEqual([
      'pano.pane.focus:witty-moose',
      'pano.pane.zoom:witty-moose',
      'pano.pane.close:witty-moose'
    ])
  })

  it('marks zoom and close as search-only but not focus', () => {
    const rows = paneCommands([{ uid: 'a', nickname: 'x', kind: 'Terminal' }])
    expect(rows[0].searchableOnly).toBe(false)
    expect(rows[1].searchableOnly).toBe(true)
    expect(rows[2].searchableOnly).toBe(true)
  })

  it('distinguishes a native tool pane from a shell tool', () => {
    const rows = toolCommands([
      { name: 'a', command: 'a', workingDirectory: '', shell: '', launchDirectly: true },
      { name: 'b', command: 'b', workingDirectory: '', shell: '', launchDirectly: false }
    ])
    expect(rows[0].subtitle).toContain('native pane')
    expect(rows[1].subtitle).toContain('in a terminal')
  })

  it('skips a tool with a blank name', () => {
    expect(toolCommands([{ name: '  ', command: '', workingDirectory: '', shell: '', launchDirectly: false }])).toHaveLength(0)
  })

  it('reflects the live on/off state in a setting subtitle', () => {
    const settings: AppSettings = { ...defaultAppSettings(), alwaysOnTop: true }
    const row = settingCommands(settings).find((c) => c.id === 'pano.setting.alwaysOnTop')!
    expect(row.subtitle).toContain('currently on')
    const off = settingCommands({ ...settings, alwaysOnTop: false }).find(
      (c) => c.id === 'pano.setting.alwaysOnTop'
    )!
    expect(off.subtitle).toContain('currently off')
  })

  it('exposes a command for every setting toggle', () => {
    expect(settingCommands(defaultAppSettings())).toHaveLength(6)
  })
})