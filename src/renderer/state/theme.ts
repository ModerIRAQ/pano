/**
 * Terminal colour themes, mirroring `TerminalThemes` in the Avalonia build
 * (`Pano`, `One Dark`, `Solarized Dark`, `Nord`) plus the high-contrast variant
 * used when `settings.highContrast` is on.
 */
import type { TerminalThemeSpec } from '@shared/protocol'

export const TERMINAL_THEMES: Record<string, TerminalThemeSpec> = {
  Pano: {
    background: '#0b0d15',
    foreground: '#e8e8f0',
    cursor: '#7c8cff',
    cursorAccent: '#0b0d15',
    selectionBackground: '#2b3357',
    black: '#000000',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#ffffff'
  },
  'One Dark': {
    background: '#282c34',
    foreground: '#abb2bf',
    cursor: '#528bff',
    cursorAccent: '#282c34',
    selectionBackground: '#3e4451',
    black: '#282c34',
    red: '#e06c75',
    green: '#98c379',
    yellow: '#e5c07b',
    blue: '#61afef',
    magenta: '#c678dd',
    cyan: '#56b6c2',
    white: '#abb2bf',
    brightBlack: '#5c6370',
    brightRed: '#ef717a',
    brightGreen: '#a9d67a',
    brightYellow: '#efd093',
    brightBlue: '#7cc0f7',
    brightMagenta: '#d19ae6',
    brightCyan: '#6fc7d3',
    brightWhite: '#ffffff'
  },
  'Solarized Dark': {
    background: '#002b36',
    foreground: '#839496',
    cursor: '#d33682',
    cursorAccent: '#002b36',
    selectionBackground: '#073642',
    black: '#073642',
    red: '#dc322f',
    green: '#859900',
    yellow: '#b58900',
    blue: '#268bd2',
    magenta: '#d33682',
    cyan: '#2aa198',
    white: '#eee8d5',
    brightBlack: '#002b36',
    brightRed: '#cb4b16',
    brightGreen: '#586e75',
    brightYellow: '#657b83',
    brightBlue: '#839496',
    brightMagenta: '#6c71c4',
    brightCyan: '#93a1a1',
    brightWhite: '#fdf6e3'
  },
  Nord: {
    background: '#2e3440',
    foreground: '#d8dee9',
    cursor: '#88c0d0',
    cursorAccent: '#2e3440',
    selectionBackground: '#434c5e',
    black: '#3b4252',
    red: '#bf616a',
    green: '#a3be8c',
    yellow: '#ebcb8b',
    blue: '#81a1c1',
    magenta: '#b48ead',
    cyan: '#88c0d0',
    white: '#e5e9f0',
    brightBlack: '#4c566a',
    brightRed: '#bf616a',
    brightGreen: '#a3be8c',
    brightYellow: '#ebcb8b',
    brightBlue: '#81a1c1',
    brightMagenta: '#b48ead',
    brightCyan: '#8fbcbb',
    brightWhite: '#eceff4'
  },
  Contrast: {
    background: '#000000',
    foreground: '#ffffff',
    cursor: '#ffff00',
    cursorAccent: '#000000',
    selectionBackground: '#333300',
    black: '#000000',
    red: '#ff5555',
    green: '#55ff55',
    yellow: '#ffff55',
    blue: '#5555ff',
    magenta: '#ff55ff',
    cyan: '#55ffff',
    white: '#ffffff',
    brightBlack: '#aaaaaa',
    brightRed: '#ff5555',
    brightGreen: '#55ff55',
    brightYellow: '#ffff55',
    brightBlue: '#5555ff',
    brightMagenta: '#ff55ff',
    brightCyan: '#55ffff',
    brightWhite: '#ffffff'
  }
}

export const TERMINAL_THEME_OPTIONS = [
  { id: 'Pano', name: 'Pano' },
  { id: 'One Dark', name: 'One Dark' },
  { id: 'Solarized Dark', name: 'Solarized Dark' },
  { id: 'Nord', name: 'Nord' }
]

/** Font stacks offered by the settings picker, in menu order. */
export const TERMINAL_FONTS = [
  'Cascadia Mono, Consolas, monospace',
  'Consolas, monospace',
  'Cascadia Code, Consolas, monospace',
  'JetBrains Mono, Consolas, monospace',
  'Lucida Console, monospace',
  'Courier New, monospace'
]

/**
 * The default "Pano" terminal palette, per app theme.
 *
 * A theme switch used to recolour every surface except the one with the most
 * text on it: the shell kept its indigo cursor under violet chrome. The
 * explicit palettes (One Dark, Nord…) stay exactly as chosen — they are a
 * deliberate override — but the default follows the room, with ANSI colours
 * picked for contrast against each variant's own background. The settings
 * schema is untouched: `terminalThemeId` values are unchanged, so the blob
 * still mirrors the Avalonia build.
 */
const PANO_BY_APP_THEME: Record<string, TerminalThemeSpec> = {
  carbon: {
    background: '#0a0a0a',
    foreground: '#ededed',
    cursor: '#52a8ff',
    cursorAccent: '#000000',
    selectionBackground: '#262930',
    black: '#111111',
    red: '#ff6166',
    green: '#46a758',
    yellow: '#f5a623',
    blue: '#52a8ff',
    magenta: '#bf7af0',
    cyan: '#50e3c2',
    white: '#ededed',
    brightBlack: '#666666',
    brightRed: '#ff8085',
    brightGreen: '#62c073',
    brightYellow: '#ffb84d',
    brightBlue: '#79bdff',
    brightMagenta: '#d49eff',
    brightCyan: '#79ffe1',
    brightWhite: '#ffffff'
  },
  obsidian: TERMINAL_THEMES.Pano,
  crystal: {
    background: '#0c1634',
    foreground: '#dbeafe',
    cursor: '#7fdcff',
    cursorAccent: '#0c1634',
    selectionBackground: '#1e3a5f',
    black: '#0c1634',
    red: '#f87171',
    green: '#6ee7b7',
    yellow: '#fde68a',
    blue: '#93c5fd',
    magenta: '#c4b5fd',
    cyan: '#67e8f9',
    white: '#dbeafe',
    brightBlack: '#64748b',
    brightRed: '#fca5a5',
    brightGreen: '#a7f3d0',
    brightYellow: '#fef3c7',
    brightBlue: '#bfdbfe',
    brightMagenta: '#ddd6fe',
    brightCyan: '#a5f3fc',
    brightWhite: '#ffffff'
  },
  prismatic: {
    background: '#120c2b',
    foreground: '#ece6ff',
    cursor: '#a78bfa',
    cursorAccent: '#120c2b',
    selectionBackground: '#3b2d63',
    black: '#120c2b',
    red: '#fb7185',
    green: '#6ee7b7',
    yellow: '#fcd34d',
    blue: '#818cf8',
    magenta: '#ff7ad9',
    cyan: '#6ef3ff',
    white: '#ece6ff',
    brightBlack: '#7c6fa8',
    brightRed: '#fda4af',
    brightGreen: '#a7f3d0',
    brightYellow: '#fde68a',
    brightBlue: '#c7d2fe',
    brightMagenta: '#ffb3ec',
    brightCyan: '#b5f8ff',
    brightWhite: '#ffffff'
  },
  light: {
    background: '#fafbfc',
    foreground: '#16181d',
    cursor: '#0e9f6e',
    cursorAccent: '#ffffff',
    selectionBackground: '#bfe6d6',
    black: '#16181d',
    red: '#b91c1c',
    green: '#047857',
    yellow: '#a16207',
    blue: '#1d4ed8',
    magenta: '#a21caf',
    cyan: '#0e7490',
    white: '#f4f4f5',
    brightBlack: '#52525b',
    brightRed: '#dc2626',
    brightGreen: '#059669',
    brightYellow: '#ca8a04',
    brightBlue: '#2563eb',
    brightMagenta: '#c026d3',
    brightCyan: '#0891b2',
    brightWhite: '#ffffff'
  }
}

export function resolveTerminalTheme(
  themeId: string,
  highContrast: boolean,
  appTheme: string = 'obsidian'
): TerminalThemeSpec {
  if (highContrast) return TERMINAL_THEMES.Contrast
  if (themeId === 'Pano') return PANO_BY_APP_THEME[appTheme] ?? TERMINAL_THEMES.Pano
  return TERMINAL_THEMES[themeId] ?? TERMINAL_THEMES.Pano
}
