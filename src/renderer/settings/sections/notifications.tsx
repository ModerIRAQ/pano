/**
 * Notifications — the Windows toasts, per group, all gated on "Pano is not
 * focused". The group rows dim rather than disappear when the master is off,
 * so their existence stays discoverable.
 */
import { useSettingsStore } from '@renderer/state/settingsStore'
import { SettingRow, Switch } from '../controls'
import type { SettingsEntry } from '../registry'

export function useNotificationEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)
  const enabled = settings.notificationsEnabled

  return [
    {
      id: 'notifications.master',
      group: 'notifications',
      title: 'Windows toast notifications',
      description: 'Shown only when Pano is not focused — a toast for something you are watching is an interruption.',
      keywords: ['toast', 'notifications', 'windows', 'alerts'],
      render: () => (
        <SettingRow
          title="Windows toast notifications"
          description="Shown only when Pano is not focused — a toast for something you are watching is an interruption."
          control={
            <Switch
              label="Windows toast notifications"
              checked={enabled}
              onChange={(next) => void patch({ notificationsEnabled: next })}
            />
          }
        />
      )
    },
    {
      id: 'notifications.agent',
      group: 'notifications',
      title: 'When an agent run finishes',
      description: 'The click brings Pano forward.',
      keywords: ['agent', 'finish', 'completed', 'ai'],
      render: () => (
        <SettingRow
          title="When an agent run finishes"
          description="The click brings Pano forward."
          control={
            <Switch
              label="Notify when an agent run finishes"
              checked={settings.notifyOnAgentDone}
              disabled={!enabled}
              onChange={(next) => void patch({ notifyOnAgentDone: next })}
            />
          }
        />
      )
    },
    {
      id: 'notifications.errors',
      group: 'notifications',
      title: 'When a shell errors or a browser pane crashes',
      description: 'The click lands on the failing pane.',
      keywords: ['error', 'crash', 'shell', 'terminal', 'browser'],
      render: () => (
        <SettingRow
          title="When a shell errors or a browser pane crashes"
          description="The click lands on the failing pane."
          control={
            <Switch
              label="Notify on shell errors and browser crashes"
              checked={settings.notifyOnErrors}
              disabled={!enabled}
              onChange={(next) => void patch({ notifyOnErrors: next })}
            />
          }
        />
      )
    },
    {
      id: 'notifications.updates',
      group: 'notifications',
      title: 'When an update is ready',
      description: 'One quiet notice per release.',
      keywords: ['update', 'release', 'version'],
      render: () => (
        <SettingRow
          title="When an update is ready"
          description="One quiet notice per release."
          control={
            <Switch
              label="Notify when an update is ready"
              checked={settings.notifyOnUpdate}
              disabled={!enabled}
              onChange={(next) => void patch({ notifyOnUpdate: next })}
            />
          }
        />
      )
    }
  ]
}
