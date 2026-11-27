/**
 * The keymap: every bindable chord in the app, its factory default, and the
 * words a human uses for it.
 *
 * One module owns the vocabulary so the handler, the help window, the settings
 * recorder and the search index can never disagree about what a binding is.
 * Combos are stored as canonical strings — `ctrl+shift+k`, `f11` — modifiers
 * in the order ctrl, alt, shift, meta, then the key lowercased; `comboFromEvent`
 * is the only thing that reads a raw KeyboardEvent, and `formatCombo` is the
 * only thing that prints one, so the whole app shows chords the same way.
 *
 * Tool bindings are actions too (`tool:<name>`), which is what makes "give me
 * a chord for my favourite CLI" the same mechanism as "rebind Spotlight" — one
 * recorder, one conflict check, one help page.
 *
 * Customisations live in `keymap.json` beside the other Electron-only state
 * (window-state.json, agent-state.json): the settings blob mirrors the
 * Avalonia build field for field and stays portable, and a keymap is per
 * install by nature.
 */

export type KeyActionId =
  | 'spotlight'
  | 'openAgentDial'
  | 'newTerminal'
  | 'newBrowser'
  | 'toggleAiBar'
  | 'toggleWorkspaceRail'
  | 'toggleFullscreen'
  | 'cycleWorkspaceNext'
  | 'cycleWorkspacePrev'
  | 'movePaneEarlier'
  | 'movePaneLater'
  | 'focusPaneNext'
  | 'focusPanePrev'
  | 'toggleFocusMode'
  | 'closeActivePane'
  | 'findInPane'

export interface KeyAction {
  id: KeyActionId
  /** The chord as shipped. */
  defaultCombo: string
  label: string
  /** Where it appears in the help window. */
  category: 'Global' | 'Panes' | 'Browser panes'
}

export const KEY_ACTIONS: KeyAction[] = [
  { id: 'spotlight', defaultCombo: 'ctrl+k', label: 'Open Spotlight', category: 'Global' },
  { id: 'openAgentDial', defaultCombo: 'ctrl+shift+a', label: 'Open agent dial', category: 'Global' },
  { id: 'newTerminal', defaultCombo: 'ctrl+t', label: 'New terminal pane', category: 'Global' },
  { id: 'newBrowser', defaultCombo: 'ctrl+b', label: 'New browser pane', category: 'Global' },
  { id: 'toggleAiBar', defaultCombo: 'ctrl+d', label: 'Show or hide the AI bar', category: 'Global' },
  { id: 'toggleWorkspaceRail', defaultCombo: 'ctrl+shift+e', label: 'Show or hide the workspace rail', category: 'Global' },
  { id: 'toggleFullscreen', defaultCombo: 'f11', label: 'Toggle fullscreen', category: 'Global' },
  { id: 'cycleWorkspaceNext', defaultCombo: 'ctrl+tab', label: 'Next workspace (hold to preview)', category: 'Global' },
  { id: 'cycleWorkspacePrev', defaultCombo: 'ctrl+shift+tab', label: 'Previous workspace', category: 'Global' },
  { id: 'movePaneEarlier', defaultCombo: 'ctrl+shift+arrowleft', label: 'Move active pane earlier', category: 'Panes' },
  { id: 'movePaneLater', defaultCombo: 'ctrl+shift+arrowright', label: 'Move active pane later', category: 'Panes' },
  { id: 'focusPaneNext', defaultCombo: 'alt+arrowright', label: 'Focus next pane', category: 'Panes' },
  { id: 'focusPanePrev', defaultCombo: 'alt+arrowleft', label: 'Focus previous pane', category: 'Panes' },
  { id: 'toggleFocusMode', defaultCombo: 'ctrl+shift+m', label: 'Toggle focus / maximize pane', category: 'Panes' },
  { id: 'closeActivePane', defaultCombo: 'ctrl+shift+w', label: 'Close active pane', category: 'Panes' },
  { id: 'findInPane', defaultCombo: 'ctrl+f', label: 'Find in page', category: 'Browser panes' }
]

/**
 * Chords the app deliberately does not own, listed by the help window so a
 * user is never told a binding exists that the settings cannot show.
 * Escape is the universal cancel and stays fixed on purpose; the rest are
 * handled inside the browser guest itself, where no renderer keymap reaches.
 */
export const FIXED_CHORDS: Array<{ combo: string; label: string }> = [
  { combo: 'escape', label: 'Cancel the agent, close the topmost overlay, leave focus mode' },
  { combo: 'ctrl+r', label: 'Reload (handled by the browser page itself)' },
  { combo: 'ctrl+w', label: 'Close tab (handled by the browser page itself)' },
  { combo: 'ctrl+l', label: 'Focus the address bar (handled by the browser page itself)' }
]

/** `tool:<name>` — a chord that opens one configured tool in its own pane. */
export function toolActionId(toolName: string): string {
  return `tool:${toolName}`
}

export function isToolAction(id: string): boolean {
  return id.startsWith('tool:')
}

/** Factory defaults as an id → combo map. */
export function defaultKeymap(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const action of KEY_ACTIONS) map[action.id] = action.defaultCombo
  return map
}

/**
 * A live keymap: defaults with the user's overrides laid over them. Tool
 * bindings only ever exist as overrides, so they appear exactly when set.
 */
export function effectiveKeymap(overrides: Record<string, string>): Record<string, string> {
  return { ...defaultKeymap(), ...overrides }
}

const MOD_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const

/** Canonical form of a chord: modifiers in fixed order, key lowercased. */
export function canonicalCombo(mods: { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }, key: string): string {
  const parts: string[] = []
  if (mods.ctrl) parts.push('ctrl')
  if (mods.alt) parts.push('alt')
  if (mods.shift) parts.push('shift')
  if (mods.meta) parts.push('meta')
  parts.push(key.toLowerCase())
  return parts.join('+')
}

/** Read a raw keydown as a canonical combo, or null for a bare modifier press. */
export function comboFromEvent(event: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; key: string }): string | null {
  const key = event.key
  if (!key) return null
  // A modifier on its own is not a chord; the recorder waits for the key.
  if (key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta') return null
  const normalised = key === ' ' ? 'space' : key
  return canonicalCombo(
    { ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey },
    normalised
  )
}

/**
 * Whether a combo is safe to make a global chord: Ctrl, Alt or Win carrying
 * any key, or a bare function key (`F11` ships as the fullscreen default).
 *
 * A bare letter would turn every press of that letter app-wide into the
 * action — the letter could never be typed again in Spotlight, in a field, or
 * in a terminal — so the recorder refuses it and the dispatcher ignores it in
 * a hand-edited `keymap.json`. Shift alone does not qualify either: `Shift+A`
 * is how a person types a capital.
 */
export function isBindable(combo: string | null | undefined): boolean {
  if (!combo) return false
  const parts = combo.split('+')
  const key = parts[parts.length - 1]
  if (parts.slice(0, -1).some((m) => m === 'ctrl' || m === 'alt' || m === 'meta')) return true
  return /^f\d{1,2}$/.test(key)
}

/**
 * The chord as a person reads it: `ctrl+shift+arrowleft` → `Ctrl+Shift+←`.
 * The only printer in the app, so help, settings and tooltips agree.
 */
export function formatCombo(combo: string): string {
  const parts = combo.split('+')
  const key = parts.pop() ?? ''
  const pretty: Record<string, string> = {
    ctrl: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
    meta: 'Win',
    arrowleft: '←',
    arrowright: '→',
    arrowup: '↑',
    arrowdown: '↓',
    space: 'Space',
    tab: 'Tab',
    escape: 'Esc',
    enter: 'Enter',
    backspace: 'Backspace',
    delete: 'Del'
  }
  const mods = parts.filter((p): p is (typeof MOD_ORDER)[number] => (MOD_ORDER as readonly string[]).includes(p))
  const printedKey = pretty[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1))
  return [...mods.map((m) => pretty[m]), printedKey].join('+')
}

/**
 * The inverse of `formatCombo`'s ordering: which action, if any, owns a combo.
 * Used by the recorder to refuse a chord that is already spoken for.
 */
export function findConflict(keymap: Record<string, string>, combo: string, exceptId?: string): string | null {
  for (const [id, owned] of Object.entries(keymap)) {
    if (id === exceptId) continue
    if (owned === combo) return id
  }
  return null
}

/** A label for any action id, tool bindings included. */
export function actionLabel(id: string, toolNames: string[] = []): string {
  if (isToolAction(id)) {
    const name = id.slice('tool:'.length)
    return toolNames.includes(name) ? `Open ${name}` : `Open ${name} (missing tool)`
  }
  return KEY_ACTIONS.find((a) => a.id === id)?.label ?? id
}
