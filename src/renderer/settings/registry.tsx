/**
 * The Settings registry.
 *
 * One entry per setting, one source of truth. The shell renders a group's
 * entries as a glass card; the search field filters the same list into a flat
 * result view; the nav knows the groups. A setting that exists in only one of
 * those places is a setting someone will not find, so everything is defined
 * here — never in the shell and never in a section's own JSX tree.
 *
 * `inline: false` marks a complex block (the providers editor, the tools
 * editor, the wallpaper picker): search matches it, but the result row jumps
 * to the block instead of trying to render it inside a list row.
 */
import type { ReactNode } from 'react'
import { Bell, Keyboard, LayoutGrid, Mic, Monitor, Radio, Sparkles, Sun, SquareTerminal, Wrench } from 'lucide-react'
import type { SearchEntry } from './settingsSearch'

export type GroupId =
  | 'appearance'
  | 'workspaces'
  | 'terminal'
  | 'tools'
  | 'ai'
  | 'keyboard'
  | 'voice'
  | 'live'
  | 'desktop'
  | 'notifications'

export interface SettingsEntry extends SearchEntry {
  group: GroupId
  /** false = complex block; search jumps to it instead of rendering inline. */
  inline?: boolean
  render: () => ReactNode
}

export interface GroupDef {
  id: GroupId
  label: string
  icon: ReactNode
}

/*
 * Lucide carries the settings nav's icons at the app's 15px/1.6 weight —
 * one icon vocabulary with the rest of the shell instead of a private 16px
 * grid that drifts from it.
 */
const navIcon = {
  size: 15,
  strokeWidth: 2,
  'aria-hidden': true
} as const

export const GROUPS: GroupDef[] = [
  { id: 'appearance', label: 'Appearance', icon: <Sun {...navIcon} /> },
  { id: 'workspaces', label: 'Workspaces', icon: <LayoutGrid {...navIcon} /> },
  { id: 'terminal', label: 'Terminal', icon: <SquareTerminal {...navIcon} /> },
  { id: 'tools', label: 'Tools & Agents', icon: <Wrench {...navIcon} /> },
  { id: 'ai', label: 'AI', icon: <Sparkles {...navIcon} /> },
  { id: 'keyboard', label: 'Keyboard', icon: <Keyboard {...navIcon} /> },
  { id: 'voice', label: 'Voice AI', icon: <Mic {...navIcon} /> },
  { id: 'live', label: 'Live Mode', icon: <Radio {...navIcon} /> },
  { id: 'desktop', label: 'Desktop', icon: <Monitor {...navIcon} /> },
  { id: 'notifications', label: 'Notifications', icon: <Bell {...navIcon} /> }
]

export function groupLabel(id: GroupId): string {
  return GROUPS.find((group) => group.id === id)?.label ?? id
}
