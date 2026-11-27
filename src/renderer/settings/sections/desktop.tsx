/**
 * Desktop — the OS-facing behaviours: tray, window, shortcuts, startup, updates.
 */
import { RotateCw, Sparkles } from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { SettingRow, SubHeader, Switch } from '../controls'
import type { SettingsEntry } from '../registry'

export function useDesktopEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)
  const checkForUpdates = useSettingsStore((s) => s.checkForUpdates)
  const updateStatus = useSettingsStore((s) => s.updateStatus)

  return [
    {
      id: 'desktop.tray',
      group: 'desktop',
      title: 'Tray icon',
      description: 'Keep a shell icon for switching back and closing to the background.',
      keywords: ['tray', 'notification area', 'background'],
      render: () => (
        <SettingRow
          title="Tray icon"
          description="Keep a shell icon for switching back and closing to the background."
          control={
            <Switch
              label="Tray icon"
              checked={settings.showTrayIcon}
              onChange={(next) => void patch({ showTrayIcon: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.alwaysOnTop',
      group: 'desktop',
      title: 'Always on top',
      description: 'Keep the workspace above other windows.',
      keywords: ['topmost', 'float'],
      render: () => (
        <SettingRow
          title="Always on top"
          description="Keep the workspace above other windows."
          resetKey="alwaysOnTop"
          control={
            <Switch
              label="Always on top"
              checked={settings.alwaysOnTop}
              onChange={(next) => void patch({ alwaysOnTop: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.autoHideTitleBar',
      group: 'desktop',
      title: 'Auto-hide the title bar',
      description: 'Hover the top edge to reveal it. Applies in every window mode; the panes grow into the strip the bar leaves behind.',
      keywords: ['title bar', 'hide', 'fullscreen', 'windowed', 'immersive'],
      render: () => (
        <SettingRow
          title="Auto-hide the title bar"
          description="Hover the top edge to reveal it. Applies in every window mode; the panes grow into the strip the bar leaves behind."
          resetKey="autoHideTitleBar"
          control={
            <Switch
              label="Auto-hide the title bar"
              checked={settings.autoHideTitleBar}
              onChange={(next) => void patch({ autoHideTitleBar: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.globalShortcut',
      group: 'desktop',
      title: 'Global summon shortcut',
      description: 'Ctrl+Shift+Space shows and focuses Pano from anywhere. If another app owns the chord, Pano reports it and leaves this off.',
      keywords: ['hotkey', 'shortcut', 'global', 'summon', 'ctrl shift space'],
      render: () => (
        <SettingRow
          title="Global summon shortcut"
          description="Ctrl+Shift+Space shows and focuses Pano from anywhere. If another app owns the chord, Pano reports it and leaves this off."
          control={
            <Switch
              label="Global summon shortcut (Ctrl+Shift+Space)"
              checked={settings.globalShortcutEnabled}
              onChange={(next) => void patch({ globalShortcutEnabled: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.launchAtLogin',
      group: 'desktop',
      title: 'Start Pano when I sign in',
      description: 'Registers this build with the OS startup list.',
      keywords: ['startup', 'login', 'autostart', 'boot'],
      render: () => (
        <SettingRow
          title="Start Pano when I sign in"
          description="Registers this build with the OS startup list."
          control={
            <Switch
              label="Start Pano when I sign in"
              checked={settings.launchAtLogin}
              onChange={(next) => void patch({ launchAtLogin: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.autoCheckUpdates',
      group: 'desktop',
      sub: 'Updates',
      title: 'Check for updates daily',
      description: 'A quiet background check against the release manifest.',
      keywords: ['update', 'version', 'automatic'],
      render: () => (
        <SettingRow
          title="Check for updates automatically"
          description="A quiet periodic background check against the release manifest every few hours and on wake."
          control={
            <Switch
              label="Check for updates automatically"
              checked={settings.autoCheckUpdates}
              onChange={(next) => void patch({ autoCheckUpdates: next })}
            />
          }
        />
      )
    },
    {
      id: 'desktop.checkNow',
      group: 'desktop',
      sub: 'Updates',
      title: 'Check for updates',
      description: 'Ask the release manifest right now.',
      keywords: ['update', 'check', 'version', 'now'],
      render: () => (
        <div className="stg-check-now">
          <button className="btn btn-accent" onClick={() => void checkForUpdates()}>
            <RotateCw size={13} strokeWidth={1.75} aria-hidden />
            Check for Updates
          </button>
          {updateStatus && <span className="stg-status">{updateStatus}</span>}
          <SubHeader>Updates arrive signed by SHA-256 over an allow-listed host.</SubHeader>
        </div>
      )
    },
    {
      id: 'desktop.whatsNew',
      group: 'desktop',
      sub: 'Updates',
      title: "What's New in Pano",
      description: 'View release notes and changelog for recent updates.',
      keywords: ['changelog', 'release notes', 'what new', 'version', 'updates'],
      render: () => (
        <div className="stg-check-now" style={{ marginTop: '10px' }}>
          <button
            className="btn btn-ghost"
            onClick={() => {
              window.pano.app.command('open-whats-new')
            }}
          >
            <Sparkles size={13} strokeWidth={1.75} aria-hidden />
            View What&apos;s New &amp; Changelog
          </button>
        </div>
      )
    }
  ]
}
