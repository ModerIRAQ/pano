/**
 * Terminal — copy/paste behaviour, scrollback, and the font & colour system
 * with a live preview strip so every choice is visible before it is made.
 */
import { ChevronDown } from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import {
  resolveTerminalTheme,
  TERMINAL_FONTS,
  TERMINAL_THEMES,
  TERMINAL_THEME_OPTIONS
} from '@renderer/state/theme'
import { SettingRow, Slider, Switch, TerminalPreview, ThemeSwatch } from '../controls'
import type { SettingsEntry } from '../registry'

export function useTerminalEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)

  const spec = resolveTerminalTheme(settings.terminalThemeId, settings.highContrast, settings.theme)
  const fontName = settings.terminalFontFamily.split(',')[0].trim()

  return [
    {
      id: 'terminal.copyOnSelect',
      group: 'terminal',
      title: 'Copy selection automatically',
      description: 'Copy on mouse release, the way a terminal should.',
      keywords: ['copy', 'select', 'clipboard'],
      render: () => (
        <SettingRow
          title="Copy selection automatically"
          description="Copy on mouse release, the way a terminal should."
          control={
            <Switch
              label="Copy selection automatically on mouse release"
              checked={settings.copyOnSelect}
              onChange={(next) => void patch({ copyOnSelect: next })}
            />
          }
        />
      )
    },
    {
      id: 'terminal.confirmPaste',
      group: 'terminal',
      title: 'Confirm multi-line paste',
      description: 'A paste can hide a destructive line — ask before sending several.',
      keywords: ['paste', 'confirm', 'safety', 'multiline'],
      render: () => (
        <SettingRow
          title="Confirm multi-line paste"
          description="A paste can hide a destructive line — ask before sending several."
          control={
            <Switch
              label="Confirm pasting multi-line text"
              checked={settings.confirmMultilinePaste}
              onChange={(next) => void patch({ confirmMultilinePaste: next })}
            />
          }
        />
      )
    },
    {
      id: 'terminal.copyFormatting',
      group: 'terminal',
      title: 'Copy with colours',
      description: 'Also write the rich-text flavour, so editors keep the colours.',
      keywords: ['copy', 'html', 'colors', 'rich text'],
      render: () => (
        <SettingRow
          title="Copy with colours"
          description="Also write the rich-text flavour, so editors keep the colours."
          control={
            <Switch
              label="Copy with colors (HTML formatting)"
              checked={settings.copyWithFormatting}
              onChange={(next) => void patch({ copyWithFormatting: next })}
            />
          }
        />
      )
    },
    {
      id: 'terminal.scrollback',
      group: 'terminal',
      title: 'Remember scrollback',
      description: 'Restore terminal history across restarts.',
      keywords: ['scrollback', 'history', 'restore', 'persist'],
      render: () => (
        <SettingRow
          title="Remember scrollback"
          description="Restore terminal history across restarts."
          control={
            <Switch
              label="Remember terminal scrollback across restarts"
              checked={settings.persistTerminalScrollback}
              onChange={(next) => void patch({ persistTerminalScrollback: next })}
            />
          }
        />
      )
    },
    {
      id: 'terminal.font',
      group: 'terminal',
      sub: 'Font & colours',
      title: 'Font',
      description: 'The stack every terminal pane starts from.',
      keywords: ['font', 'typeface', 'cascadia', 'consolas', 'jetbrains'],
      render: () => (
        <SettingRow
          title="Font"
          description="The stack every terminal pane starts from."
          control={
            <span className="stg-select-wrap">
              <select
                className="field"
                aria-label="Terminal font"
                value={settings.terminalFontFamily}
                onChange={(e) => void patch({ terminalFontFamily: e.target.value })}
              >
                {TERMINAL_FONTS.map((font) => (
                  <option key={font} value={font}>
                    {font.split(',')[0]}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} strokeWidth={1.75} aria-hidden />
            </span>
          }
        />
      )
    },
    {
      id: 'terminal.fontSize',
      group: 'terminal',
      sub: 'Font & colours',
      title: 'Font size',
      description: '8 to 24 points.',
      keywords: ['size', 'text', 'zoom'],
      render: () => (
        <Slider
          label="Font size"
          value={settings.terminalFontSize}
          min={8}
          max={24}
          step={1}
          format={(value) => `${Math.round(value)} pt`}
          onChange={(value) => void patch({ terminalFontSize: value })}
        />
      )
    },
    {
      id: 'terminal.theme',
      group: 'terminal',
      sub: 'Font & colours',
      title: 'Colour theme',
      description: 'Shown as the palettes themselves, with a live sample below.',
      keywords: ['theme', 'colors', 'palette', 'one dark', 'solarized', 'nord'],
      render: () => (
        <div className="stg-theme-block">
          <div className="stg-swatches" role="radiogroup" aria-label="Terminal colour theme">
            {TERMINAL_THEME_OPTIONS.map((option) => {
              const theme = TERMINAL_THEMES[option.id]
              return (
                <ThemeSwatch
                  key={option.id}
                  name={option.name}
                  background={theme.background}
                  foreground={theme.foreground}
                  signal={theme.green}
                  selected={settings.terminalThemeId === option.id}
                  onSelect={() => void patch({ terminalThemeId: option.id })}
                />
              )
            })}
          </div>
          {settings.highContrast && (
            <p className="stg-note">High contrast is on — panes render in the Contrast palette regardless of this choice.</p>
          )}
          <TerminalPreview
            fontFamily={fontName}
            fontSize={settings.terminalFontSize}
            background={spec.background}
            foreground={spec.foreground}
            accent={spec.brightGreen}
            muted={spec.brightBlack}
          />
        </div>
      )
    }
  ]
}
