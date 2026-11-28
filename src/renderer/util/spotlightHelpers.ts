/**
 * Pure UX helpers for Spotlight prefix filtering, direct URL opening, and
 * right-aligned keyboard shortcut badges.
 */
import { formatCombo, toolActionId } from '@shared/keymap'
import type { SpotlightRow } from '@shared/types'

export type SpotlightPrefixFilter = 'Pane' | 'Workspace' | 'Command' | null

export function parseSpotlightPrefix(rawQuery: string): {
  filterGroup: SpotlightPrefixFilter
  cleanQuery: string
} {
  if (rawQuery.startsWith('@')) {
    return { filterGroup: 'Pane', cleanQuery: rawQuery.slice(1).trimStart() }
  }
  if (rawQuery.startsWith('/')) {
    return { filterGroup: 'Workspace', cleanQuery: rawQuery.slice(1).trimStart() }
  }
  if (rawQuery.startsWith('>')) {
    return { filterGroup: 'Command', cleanQuery: rawQuery.slice(1).trimStart() }
  }
  return { filterGroup: null, cleanQuery: rawQuery }
}

export function matchesSpotlightPrefix(row: SpotlightRow, filterGroup: SpotlightPrefixFilter): boolean {
  if (!filterGroup) return true
  if (filterGroup === 'Pane') return row.group === 'Pane'
  if (filterGroup === 'Workspace') return row.group === 'Workspace'
  return row.group === 'Action' || row.group === 'Settings' || row.group === 'Tool'
}

export function isDirectUrlQuery(rawQuery: string): string | null {
  const trimmed = rawQuery.trim()
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null
  return trimmed
}

const SPOTLIGHT_TO_ACTION: Record<string, string> = {
  'pano.terminal.new': 'newTerminal',
  'pano.browser.new': 'newBrowser',
  'pano.ai.toggle': 'toggleAiBar',
  'pano.workspace.next': 'cycleWorkspaceNext',
  'pano.workspace.previous': 'cycleWorkspacePrev'
}

export function shortcutForSpotlightId(
  id: string,
  keymap: Record<string, string>
): string | null {
  if (id === 'pano.settings.open') return 'Ctrl+,'

  const actionId = SPOTLIGHT_TO_ACTION[id]
  if (actionId) {
    const combo = keymap[actionId]
    return combo ? formatCombo(combo) : null
  }

  if (id.startsWith('pano.tool.run:')) {
    const toolName = id.slice('pano.tool.run:'.length)
    const combo = keymap[toolActionId(toolName)]
    return combo ? formatCombo(combo) : null
  }

  return null
}
