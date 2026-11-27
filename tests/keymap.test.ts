/**
 * The chord vocabulary.
 *
 * These pin the properties the whole feature hangs on: a canonical form (so a
 * press, a stored override and a help listing can never disagree), one printer
 * (so no surface shows `Ctrl+K` while another shows `ctrl+k`), and a conflict
 * check that names the owner (so a rebinding steals nothing silently). A
 * regression in any of them shows up as two actions on one key — the exact
 * bug the recorder exists to prevent.
 */
import { describe, expect, it } from 'vitest'
import {
  FIXED_CHORDS,
  KEY_ACTIONS,
  actionLabel,
  canonicalCombo,
  comboFromEvent,
  defaultKeymap,
  effectiveKeymap,
  findConflict,
  formatCombo,
  isBindable,
  isToolAction,
  toolActionId
} from '../src/shared/keymap'

const press = (key: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
  comboFromEvent({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods })

describe('defaults', () => {
  it('binds every action exactly once, with no two actions sharing a chord', () => {
    const map = defaultKeymap()
    expect(Object.keys(map).sort()).toEqual(KEY_ACTIONS.map((a) => a.id).sort())
    const combos = Object.values(map)
    expect(new Set(combos).size).toBe(combos.length)
  })

  it('binds the agent dial to Ctrl+Shift+A', () => {
    expect(defaultKeymap().openAgentDial).toBe('ctrl+shift+a')
    expect(press('A', { ctrlKey: true, shiftKey: true })).toBe('ctrl+shift+a')
  })

  it('binds the workspace rail toggle to Ctrl+Shift+E', () => {
    expect(defaultKeymap().toggleWorkspaceRail).toBe('ctrl+shift+e')
    expect(press('E', { ctrlKey: true, shiftKey: true })).toBe('ctrl+shift+e')
    expect(actionLabel('toggleWorkspaceRail')).toBe('Show or hide the workspace rail')
  })

  it('lists the fixed chords the settings deliberately does not offer', () => {
    const defaults = new Set(Object.values(defaultKeymap()))
    for (const chord of FIXED_CHORDS) expect(defaults.has(chord.combo)).toBe(false)
  })

  it('lays overrides over defaults and carries tool chords through', () => {
    const map = effectiveKeymap({ spotlight: 'ctrl+space', [toolActionId('opencode')]: 'ctrl+alt+o' })
    expect(map.spotlight).toBe('ctrl+space')
    expect(map.newTerminal).toBe('ctrl+t')
    expect(map[toolActionId('opencode')]).toBe('ctrl+alt+o')
    expect(isToolAction(toolActionId('opencode'))).toBe(true)
    expect(isToolAction('spotlight')).toBe(false)
  })

  it('binds nothing the app could not safely consume globally', () => {
    // Every factory chord must be bindable, or the dispatcher would ignore it.
    for (const combo of Object.values(defaultKeymap())) expect(isBindable(combo)).toBe(true)
    // A bare letter would eat the letter everywhere — Spotlight, fields, the shell.
    expect(isBindable('k')).toBe(false)
    expect(isBindable('shift+k')).toBe(false)
    expect(isBindable('shift+tab')).toBe(false)
    // Ctrl/Alt/Win with any key, and bare function keys, are real chords.
    expect(isBindable('ctrl+k')).toBe(true)
    expect(isBindable('alt+f4')).toBe(true)
    expect(isBindable('meta+space')).toBe(true)
    expect(isBindable('f11')).toBe(true)
    expect(isBindable('shift+f5')).toBe(true)
    expect(isBindable(null)).toBe(false)
  })
})

describe('canonical form', () => {
  it('orders modifiers ctrl, alt, shift, meta and lowercases the key', () => {
    expect(canonicalCombo({ ctrl: true, alt: true, shift: true, meta: true }, 'K')).toBe('ctrl+alt+shift+meta+k')
    expect(canonicalCombo({ ctrl: false, alt: false, shift: true, meta: false }, 'Tab')).toBe('shift+tab')
  })

  it('reads a press, ignoring modifier-only events and naming space', () => {
    expect(press('Control')).toBeNull()
    expect(press('Shift')).toBeNull()
    expect(press('k', { ctrlKey: true })).toBe('ctrl+k')
    expect(press('Tab', { ctrlKey: true, shiftKey: true })).toBe('ctrl+shift+tab')
    expect(press(' ')).toBe('space')
  })

  it('round-trips: what comboFromEvent produces, formatCombo prints', () => {
    const combo = press('ArrowLeft', { ctrlKey: true, shiftKey: true })
    expect(combo).toBe('ctrl+shift+arrowleft')
    expect(formatCombo(combo!)).toBe('Ctrl+Shift+←')
  })
})

describe('formatting', () => {
  it('prints every shape the app uses the same way', () => {
    expect(formatCombo('ctrl+k')).toBe('Ctrl+K')
    expect(formatCombo('f11')).toBe('F11')
    expect(formatCombo('ctrl+shift+tab')).toBe('Ctrl+Shift+Tab')
    expect(formatCombo('meta+space')).toBe('Win+Space')
    expect(formatCombo('escape')).toBe('Esc')
    expect(formatCombo('ctrl+alt+o')).toBe('Ctrl+Alt+O')
  })
})

describe('conflicts', () => {
  it('names the owner of a chord and never the action being rebound', () => {
    const keymap = { spotlight: 'ctrl+k', newTerminal: 'ctrl+t' }
    expect(findConflict(keymap, 'ctrl+k')).toBe('spotlight')
    expect(findConflict(keymap, 'ctrl+k', 'spotlight')).toBeNull()
    expect(findConflict(keymap, 'ctrl+j')).toBeNull()
  })

  it('labels any action, tool chords included', () => {
    expect(actionLabel('spotlight')).toBe('Open Spotlight')
    expect(actionLabel(toolActionId('opencode'), ['opencode'])).toBe('Open opencode')
    expect(actionLabel(toolActionId('gone'), ['opencode'])).toContain('missing')
  })
})
