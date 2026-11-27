/**
 * Workspaces — how new workspaces are born and how the rail behaves.
 *
 * New workspaces are always empty: the canvas shows the Initialize Workspace
 * card and nothing is spawned until the user picks a tool. There is no
 * auto-open setting to contradict that.
 */
import { useSettingsStore } from '@renderer/state/settingsStore'
import { Kbd, SettingRow, Switch } from '../controls'
import type { SettingsEntry } from '../registry'

export function useWorkspaceEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)

  return [
    {
      id: 'workspaces.railPinned',
      group: 'workspaces',
      title: 'Pin the rail to the canvas',
      description: 'Docks the rail to the left edge and reserves a band on the canvas. Unpinning puts it away entirely.',
      keywords: ['rail', 'sidebar', 'pin', 'dock', 'canvas'],
      render: () => (
        <SettingRow
          title="Pin the rail to the canvas"
          description="Docks the rail to the left edge and reserves a band on the canvas. Unpinning puts it away entirely."
          control={
            <Switch
              label="Pin the rail to the canvas"
              checked={settings.railPinned}
              onChange={(next) => void patch({ railPinned: next })}
            />
          }
        />
      )
    },
    {
      id: 'workspaces.shortcuts',
      group: 'workspaces',
      title: 'Switching cheatsheet',
      description: 'Every surface a workspace has.',
      keywords: ['shortcut', 'keyboard', 'ctrl tab', 'carousel', 'rail', 'sidebar'],
      render: () => (
        <div className="stg-hint-row">
          <span className="stg-hint">
            <Kbd>Ctrl</Kbd>
            <Kbd>Shift</Kbd>
            <Kbd>E</Kbd> toggle workspace rail
          </span>
          <span className="stg-hint">
            <Kbd>Ctrl</Kbd>
            <Kbd>Tab</Kbd> hold to peek at workspaces
          </span>
          <span className="stg-hint">
            <Kbd>Ctrl</Kbd>
            <Kbd>T</Kbd> / <Kbd>Ctrl</Kbd>
            <Kbd>B</Kbd> new terminal / browser
          </span>
        </div>
      )
    }
  ]
}
