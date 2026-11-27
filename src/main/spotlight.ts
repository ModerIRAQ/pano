/**
 * Spotlight: the command registry and the tiered ranker, ported from
 * `Services/SpotlightCommands.cs` + `Services/SpotlightRanker.cs`.
 *
 * With an empty query the palette shows two sections — recents (cap 5) then
 * suggestions (cap 7). With a query it is a flat best-first list with no section
 * headers and matched runs highlighted, sorted lexicographically by
 * (title score, secondary score, recency, title).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fuzzyScore, toRuns, type MatchSpan } from './util/fuzzy'
import type { AppSettings, SpotlightCommand, SpotlightRow, ToolDefinition } from '../shared/types'

export const RECENT_CAP = 5
export const SUGGESTION_CAP = 7
const DEFAULT_MAX_RESULTS = 50
const MAX_RECENT_ENTRIES = 40
const MAX_BOOST = 60

export const GROUP = {
  action: 'Action',
  workspace: 'Workspace',
  pane: 'Pane',
  settings: 'Settings',
  tool: 'Tool',
  recent: 'Recent',
  suggestion: 'Suggestion'
} as const

/** Curated empty-query ordering, matching the Avalonia build. */
const BUILT_IN_SUGGESTION_IDS = [
  'pano.terminal.new',
  'pano.browser.new',
  'pano.settings.open',
  'pano.ai.toggle',
  'pano.workspace.add',
  'pano.workspace.next',
  'pano.tools.closeAll'
]

export function builtInSuggestionIds(): string[] {
  return [...BUILT_IN_SUGGESTION_IDS]
}

// ---------------------------------------------------------------------------
// Recents
// ---------------------------------------------------------------------------

interface RecentEntry {
  id: string
  count: number
  lastUsed: number
}

export class SpotlightRecents {
  private entries: RecentEntry[] = []
  private path: string
  private loadAttempted = false

  constructor(stateDir: string) {
    this.path = join(stateDir, 'spotlight-recents.json')
  }

  ensureLoaded(): void {
    if (this.loadAttempted) return
    this.loadAttempted = true
    try {
      if (!existsSync(this.path)) return
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as RecentEntry[]
      if (Array.isArray(parsed)) this.entries = parsed.filter((e) => typeof e?.id === 'string')
    } catch {
      this.entries = []
    }
  }

  /** 0 = most recently used, -1 = never. */
  recencyIndex(id: string): number {
    this.ensureLoaded()
    const target = this.entries.find((e) => e.id === id)
    if (!target) return -1
    return this.entries.filter((e) => e.lastUsed > target.lastUsed).length
  }

  recentIds(max: number): string[] {
    this.ensureLoaded()
    if (max <= 0) return []
    return [...this.entries]
      .sort((a, b) => b.lastUsed - a.lastUsed)
      .slice(0, max)
      .map((e) => e.id)
  }

  boost(id: string): number {
    const index = this.recencyIndex(id)
    return index < 0 ? 0 : Math.max(0, MAX_BOOST - index * 4)
  }

  record(id: string): void {
    if (!id) return
    this.ensureLoaded()
    const hit = this.entries.find((e) => e.id === id)
    if (hit) hit.count++
    else this.entries.push({ id, count: 1, lastUsed: 0 })
    const entry = this.entries.find((e) => e.id === id)!
    entry.lastUsed = Date.now()
    this.entries.sort((a, b) => b.lastUsed - a.lastUsed)
    if (this.entries.length > MAX_RECENT_ENTRIES) {
      this.entries = this.entries.slice(0, MAX_RECENT_ENTRIES)
    }
    // Fire-and-forget: closing the palette must never wait on a disk write.
    try {
      writeFileSync(this.path, JSON.stringify(this.entries), 'utf8')
    } catch {
      /* recents are a convenience, not a requirement */
    }
  }
}

// ---------------------------------------------------------------------------
// Ranker
// ---------------------------------------------------------------------------

interface Candidate {
  command: SpotlightCommand
  titleSpans: MatchSpan[]
  titleScore: number
  secondaryScore: number
}

export function rank(
  query: string,
  commands: SpotlightCommand[],
  recentIds: string[],
  suggestionIds: string[],
  recencyBoost: (id: string) => number,
  maxResults = DEFAULT_MAX_RESULTS
): SpotlightRow[] {
  if (!commands.length || maxResults <= 0) return []
  const byId = new Map(commands.map((c) => [c.id, c]))

  if (!query || !query.trim()) {
    const rows: SpotlightRow[] = []
    const pushSection = (ids: string[], cap: number, sectionTitle: string): void => {
      let first = true
      for (const id of ids.slice(0, cap)) {
        const command = byId.get(id)
        if (!command || command.searchableOnly) continue
        if (rows.some((r) => r.id === id)) continue
        rows.push({
          id: command.id,
          name: command.title,
          description: command.subtitle,
          group: command.group,
          sectionTitle,
          isSectionStart: first,
          titleRuns: [{ text: command.title, isMatch: false }]
        })
        first = false
      }
    }
    pushSection(recentIds, RECENT_CAP, 'Recent')
    pushSection(suggestionIds, SUGGESTION_CAP, 'Suggestions')
    return rows
  }

  const needle = query.toLowerCase()
  const candidates: Candidate[] = []
  for (const command of commands) {
    const title = fuzzyScore(command.title.toLowerCase(), needle)
    if (command.searchableOnly && title.score < 0) continue
    const subtitle = command.subtitle ? fuzzyScore(command.subtitle.toLowerCase(), needle).score : -1
    const keywords = command.keywords ? fuzzyScore(command.keywords.toLowerCase(), needle).score : -1
    const group = fuzzyScore(command.group.toLowerCase(), needle).score
    const secondary = Math.max(subtitle, keywords, group)

    if (title.score < 0 && secondary < 0) continue
    candidates.push({
      command,
      titleSpans: title.score >= 0 ? title.spans : [],
      titleScore: title.score,
      secondaryScore: secondary
    })
  }

  candidates.sort((a, b) => {
    if (b.titleScore !== a.titleScore) return b.titleScore - a.titleScore
    if (b.secondaryScore !== a.secondaryScore) return b.secondaryScore - a.secondaryScore
    const boost = recencyBoost(b.command.id) - recencyBoost(a.command.id)
    if (boost !== 0) return boost
    return a.command.title.localeCompare(b.command.title, undefined, { sensitivity: 'base' })
  })

  return candidates.slice(0, maxResults).map(({ command, titleSpans }) => ({
    id: command.id,
    name: command.title,
    description: command.subtitle,
    group: command.group,
    sectionTitle: null,
    isSectionStart: false,
    titleRuns: toRuns(command.title, titleSpans)
  }))
}

// ---------------------------------------------------------------------------
// Command registry
// ---------------------------------------------------------------------------

export type CommandTarget =
  | { kind: 'action'; action: string; payload?: unknown }
  | { kind: 'tool'; name: string }

/** Electron-era additional commands for Spotlight. */
export function electronCommands(): SpotlightCommand[] {
  return [
    {
      id: 'pano.workspace.rail',
      title: 'Toggle workspace rail',
      subtitle: 'Show or hide the left workspace sidebar (Ctrl+Shift+E)',
      group: GROUP.workspace,
      keywords: 'rail sidebar workspaces left panel dock switcher',
      searchableOnly: false
    },
    {
      id: 'pano.whatsNew.open',
      title: "What's New in Pano",
      subtitle: 'View release notes and recent updates changelog',
      group: GROUP.action,
      keywords: 'changelog release notes what new updates features version',
      searchableOnly: false
    }
  ]
}

/** Static commands, seeded once. Targets are resolved by the host at invoke. */
export function builtInCommands(): SpotlightCommand[] {
  return [
    {
      id: 'pano.terminal.new',
      title: 'New Terminal',
      subtitle: 'Spawn a terminal pane (Ctrl+T)',
      group: GROUP.action,
      keywords: 'shell spawn open create',
      searchableOnly: false
    },
    {
      id: 'pano.browser.new',
      title: 'New Browser',
      subtitle: 'Spawn an embedded browser pane',
      group: GROUP.action,
      keywords: 'web browser tab open new',
      searchableOnly: false
    },
    {
      id: 'pano.ai.toggle',
      title: 'Toggle AI bar',
      subtitle: 'Show or hide the AI prompt bar (Ctrl+D)',
      group: GROUP.action,
      keywords: 'agent prompt chat bar',
      searchableOnly: false
    },
    {
      id: 'pano.settings.open',
      title: 'Settings',
      subtitle: 'Open the settings window',
      group: GROUP.action,
      keywords: 'preferences options configure',
      searchableOnly: false
    },
    {
      id: 'pano.tools.closeAll',
      title: 'Close all tools',
      subtitle: 'Close every pane in the active workspace',
      group: GROUP.action,
      keywords: 'kill quit panes windows',
      searchableOnly: false
    },
    {
      id: 'pano.workspace.next',
      title: 'Next workspace',
      subtitle: 'Switch to the next workspace',
      group: GROUP.workspace,
      keywords: null,
      searchableOnly: false
    },
    {
      id: 'pano.workspace.previous',
      title: 'Previous workspace',
      subtitle: 'Switch to the previous workspace',
      group: GROUP.workspace,
      keywords: null,
      searchableOnly: false
    },
    {
      id: 'pano.workspace.add',
      title: 'Add workspace…',
      subtitle: 'Pick a folder and add it as a workspace',
      group: GROUP.workspace,
      keywords: 'folder open import',
      searchableOnly: false
    },
    {
      id: 'pano.workspace.addRemote',
      title: 'Add remote workspace…',
      subtitle: 'Open a folder on an SSH server or WSL',
      group: GROUP.workspace,
      keywords: 'ssh remote server wsl linux',
      searchableOnly: false
    },
    {
      id: 'pano.remote.forwardPort',
      title: 'Forward port…',
      subtitle: 'Tunnel a port on the selected remote workspace to localhost',
      group: GROUP.workspace,
      keywords: 'port forward tunnel localhost remote ssh',
      searchableOnly: false
    }
  ]
}

/** Per-workspace "go to" entries. */
export function workspaceCommands(workspaces: { uid: string; name: string; path: string }[]): SpotlightCommand[] {
  return workspaces.map((w) => ({
    id: `pano.workspace:${w.path}`,
    title: `Go to ${w.name}`,
    subtitle: w.path,
    group: GROUP.workspace,
    keywords: 'workspace switch go open jump',
    searchableOnly: false
  }))
}

/** Three entries per pane: focus, zoom, close. */
export function paneCommands(
  panes: { uid: string; nickname: string; kind: string }[]
): SpotlightCommand[] {
  const out: SpotlightCommand[] = []
  for (const pane of panes) {
    const kind = pane.kind || 'Pane'
    out.push({
      id: `pano.pane.focus:${pane.nickname}`,
      title: `Focus ${pane.nickname}`,
      subtitle: `${kind} — make this the active pane`,
      group: GROUP.pane,
      keywords: `pane activate select ${kind}`,
      searchableOnly: false
    })
    out.push({
      id: `pano.pane.zoom:${pane.nickname}`,
      title: `Zoom ${pane.nickname}`,
      subtitle: `${kind} — toggle focus mode (expands the pane)`,
      group: GROUP.pane,
      keywords: `pane zoom expand focus mode ${kind}`,
      searchableOnly: true
    })
    out.push({
      id: `pano.pane.close:${pane.nickname}`,
      title: `Close ${pane.nickname}`,
      subtitle: `${kind} — close this pane`,
      group: GROUP.pane,
      keywords: `pane close kill exit ${kind}`,
      searchableOnly: true
    })
  }
  return out
}

export function toolCommands(tools: ToolDefinition[]): SpotlightCommand[] {
  return tools
    .filter((t) => t.name.trim())
    .map((t) => ({
      id: `pano.tool.run:${t.name}`,
      title: t.name,
      subtitle: t.launchDirectly
        ? `Open ${t.name} — native pane`
        : `Run ${t.name} in a terminal`,
      group: GROUP.tool,
      keywords: `tool open run launch ${t.launchDirectly ? 'native' : 'terminal'} ${t.name}`,
      searchableOnly: false
    }))
}

interface ToggleSpec {
  id: string
  title: string
  description: string
  key: keyof AppSettings
  keywords: string
}

const TOGGLES: ToggleSpec[] = [
  {
    id: 'pano.setting.alwaysOnTop',
    title: 'Always on top',
    description: 'Keep Pano above other windows',
    key: 'alwaysOnTop',
    keywords: 'settings toggle window pin topmost'
  },
  {
    id: 'pano.setting.autoHideTitleBar',
    title: 'Auto-hide title bar',
    description: 'Hide the title bar until hovered',
    key: 'autoHideTitleBar',
    keywords: 'settings toggle chrome header hover'
  },
  {
    id: 'pano.setting.confirmDestructiveCommands',
    title: 'Confirm destructive commands',
    description: 'Ask before the AI runs a risky command',
    key: 'confirmDestructiveCommands',
    keywords: 'settings toggle safety policy rm delete'
  },
  {
    id: 'pano.setting.allowBrowserScripts',
    title: 'Allow browser scripts',
    description: 'Let the AI run JavaScript in browser panes',
    key: 'allowBrowserScripts',
    keywords: 'settings toggle javascript eval web'
  },
  {
    id: 'pano.setting.persistTerminalScrollback',
    title: 'Persist terminal scrollback',
    description: 'Restore terminal history after a restart',
    key: 'persistTerminalScrollback',
    keywords: 'settings toggle history save disk'
  },
  {
    id: 'pano.setting.autoCheckUpdates',
    title: 'Check for updates automatically',
    description: 'Look for new versions in the background',
    key: 'autoCheckUpdates',
    keywords: 'settings toggle version upgrade'
  }
]

export function settingCommands(settings: AppSettings): SpotlightCommand[] {
  return TOGGLES.map((t) => {
    const on = !!settings[t.key]
    return {
      id: t.id,
      title: t.title,
      subtitle: `${t.description} — currently ${on ? 'on' : 'off'}`,
      group: GROUP.settings,
      keywords: t.keywords,
      searchableOnly: false
    }
  })
}

export function toggleSpecFor(id: string): ToggleSpec | null {
  return TOGGLES.find((t) => t.id === id) ?? null
}

export function workspaceTargetUid(id: string, workspaces: { uid: string; path: string }[]): string | null {
  const match = workspaces.find((w) => id === `pano.workspace:${w.path}`)
  return match?.uid ?? null
}

export function paneTargetNickname(id: string): { action: 'focus' | 'zoom' | 'close'; nickname: string } | null {
  const m = /^pano\.pane\.(focus|zoom|close):(.+)$/.exec(id)
  if (!m) return null
  return { action: m[1] as 'focus' | 'zoom' | 'close', nickname: m[2] }
}

export function toolTargetName(id: string): string | null {
  return id.startsWith('pano.tool.run:') ? id.slice('pano.tool.run:'.length) : null
}
