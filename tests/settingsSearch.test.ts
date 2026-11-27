/**
 * Settings search ranking.
 *
 * The pure half of the Settings window's search field: given the registry's
 * entries and a query, which entries match and in what order. Kept out of the
 * component so the ranking is a test rather than a subjective squint at a list.
 */
import { describe, expect, it } from 'vitest'
import { filterSettings, scoreEntry, type SearchEntry } from '../src/renderer/settings/settingsSearch'

const entry = (patch: Partial<SearchEntry> & { id: string; title: string }): SearchEntry => ({
  group: 'appearance',
  ...patch
})

describe('filterSettings', () => {
  it('returns every entry, in order, for an empty query', () => {
    const entries = [entry({ id: 'a', title: 'Always on top' }), entry({ id: 'b', title: 'Glass panes' })]
    expect(filterSettings(entries, '   ')).toBe(entries)
  })

  it('ranks a title prefix above a title substring', () => {
    const entries = [
      entry({ id: 'substring', title: 'Frosted glass' }),
      entry({ id: 'prefix', title: 'Glass panes' })
    ]
    expect(filterSettings(entries, 'glass').map((e) => e.id)).toEqual(['prefix', 'substring'])
  })

  it('ranks keywords and descriptions below title matches', () => {
    const entries = [
      entry({ id: 'keyword', title: 'Mica', keywords: ['glass'] }),
      entry({ id: 'description', title: 'Backdrop', description: 'frosted glass behind the window' }),
      entry({ id: 'title', title: 'Glass panes' })
    ]
    expect(filterSettings(entries, 'glass').map((e) => e.id)).toEqual(['title', 'keyword', 'description'])
  })

  it('is case-insensitive', () => {
    const entries = [entry({ id: 'a', title: 'Global shortcut' })]
    expect(filterSettings(entries, 'GLOBAL')).toHaveLength(1)
  })

  it('matches multi-word queries across title and keywords', () => {
    const entries = [
      entry({
        id: 'login',
        title: 'Start automatically at sign-in',
        keywords: ['auto', 'login', 'startup']
      })
    ]
    expect(filterSettings(entries, 'auto start').map((e) => e.id)).toEqual(['login'])
  })

  it('returns nothing when nothing matches', () => {
    const entries = [entry({ id: 'a', title: 'Glass panes' })]
    expect(filterSettings(entries, 'quantum')).toEqual([])
  })

  it('keeps original order for equal scores', () => {
    const entries = [
      entry({ id: 'first', title: 'Copy on select' }),
      entry({ id: 'second', title: 'Copy with formatting' })
    ]
    // Both are plain title-substring matches: 70 each, so order must be preserved.
    expect(filterSettings(entries, 'copy').map((e) => e.id)).toEqual(['first', 'second'])
    expect(scoreEntry(entries[0], 'copy')).toBe(scoreEntry(entries[1], 'copy'))
  })

  it('matches shadows entry by keyword and title', () => {
    const entries = [
      entry({
        id: 'appearance.shadows',
        title: 'UI shadows',
        description: 'Soft drop shadows around panes, rails, and floating surfaces. Off renders crisp flat borders.',
        keywords: ['shadow', 'shadows', 'drop shadow', 'elevation', 'flat', 'border', 'minimal']
      }),
      entry({ id: 'other', title: 'Other' })
    ]
    expect(filterSettings(entries, 'shadow').map((e) => e.id)).toEqual(['appearance.shadows'])
    expect(filterSettings(entries, 'flat').map((e) => e.id)).toEqual(['appearance.shadows'])
  })
})
