import { describe, expect, it } from 'vitest'
import { defaultKeymap } from '../src/shared/keymap'
import {
  isDirectUrlQuery,
  matchesSpotlightPrefix,
  parseSpotlightPrefix,
  shortcutForSpotlightId
} from '../src/renderer/util/spotlightHelpers'
import type { SpotlightRow } from '../src/shared/types'

function row(group: SpotlightRow['group']): SpotlightRow {
  return { id: 'x', name: 'Item', description: '', group, sectionTitle: '', isSectionStart: false, titleRuns: [] }
}

describe('parseSpotlightPrefix & matchesSpotlightPrefix', () => {
  it('parses @, /, > prefixes and keeps plain queries intact', () => {
    expect(parseSpotlightPrefix('@fox')).toEqual({ filterGroup: 'Pane', cleanQuery: 'fox' })
    expect(parseSpotlightPrefix('/ pano')).toEqual({ filterGroup: 'Workspace', cleanQuery: 'pano' })
    expect(parseSpotlightPrefix('>settings')).toEqual({ filterGroup: 'Command', cleanQuery: 'settings' })
    expect(parseSpotlightPrefix('new terminal')).toEqual({ filterGroup: null, cleanQuery: 'new terminal' })
  })

  it('filters rows by prefix group cleanly', () => {
    expect(matchesSpotlightPrefix(row('Pane'), 'Pane')).toBe(true)
    expect(matchesSpotlightPrefix(row('Workspace'), 'Pane')).toBe(false)
    expect(matchesSpotlightPrefix(row('Workspace'), 'Workspace')).toBe(true)
    expect(matchesSpotlightPrefix(row('Action'), 'Command')).toBe(true)
    expect(matchesSpotlightPrefix(row('Settings'), 'Command')).toBe(true)
    expect(matchesSpotlightPrefix(row('Tool'), 'Command')).toBe(true)
    expect(matchesSpotlightPrefix(row('Pane'), 'Command')).toBe(false)
  })
})

describe('isDirectUrlQuery', () => {
  it('recognizes http/https URLs and rejects plain queries', () => {
    expect(isDirectUrlQuery(' https://github.com/ModerIRAQ/pano ')).toBe('https://github.com/ModerIRAQ/pano')
    expect(isDirectUrlQuery('http://localhost:8085')).toBe('http://localhost:8085')
    expect(isDirectUrlQuery('new browser')).toBeNull()
    expect(isDirectUrlQuery('https://example.com extra words')).toBeNull()
  })
})

describe('shortcutForSpotlightId', () => {
  it('returns formatted shortcuts for built-in commands and custom tool bindings', () => {
    const keymap = {
      ...defaultKeymap(),
      newTerminal: 'ctrl+shift+t',
      'tool:Claude Code': 'alt+1'
    }
    expect(shortcutForSpotlightId('pano.terminal.new', keymap)).toBe('Ctrl+Shift+T')
    expect(shortcutForSpotlightId('pano.browser.new', keymap)).toBe('Ctrl+B')
    expect(shortcutForSpotlightId('pano.settings.open', keymap)).toBe('Ctrl+,')
    expect(shortcutForSpotlightId('pano.tool.run:Claude Code', keymap)).toBe('Alt+1')
    expect(shortcutForSpotlightId('pano.tool.run:Devin', keymap)).toBeNull()
  })
})
