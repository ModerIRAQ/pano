/**
 * Keyboard — every rebindable chord, one row each.
 *
 * One entry per action rather than a single block, so search finds the *action*
 * ("spotlight", "fullscreen") and not a heading: the registry's promise is that
 * a setting exists in exactly one place and is findable by the words a person
 * would use for it. The recorder itself is `KeybindRecorder` in controls —
 * click, press, done — with collisions refused by name and a chip that drops a
 * chord back to factory. Tool chords live with their tool, in Tools & Agents,
 * because that is where the tool's identity is already being edited.
 *
 * The chords the app does *not* hand over (Escape's cancel cascade, the browser
 * guest's own accelerators) are not rows here — they are listed in the help
 * window as Fixed. A settings row that cannot save is a broken promise.
 */
import { useStore } from '@renderer/state/store'
import { KEY_ACTIONS, defaultKeymap, formatCombo } from '@shared/keymap'
import { KeybindRecorder, SettingRow } from '../controls'
import type { SettingsEntry } from '../registry'

export function useKeyboardEntries(): SettingsEntry[] {
  const keymap = useStore((s) => s.keymap)

  const rows: SettingsEntry[] = KEY_ACTIONS.map((action) => ({
    id: `keyboard.${action.id}`,
    group: 'keyboard',
    sub: action.category,
    title: action.label,
    description: `Default ${formatCombo(action.defaultCombo)}.`,
    keywords: ['keyboard', 'shortcut', 'keybind', 'chord', action.id, action.label.toLowerCase()],
    render: () => (
      <SettingRow
        title={action.label}
        description={`Default ${formatCombo(action.defaultCombo)}`}
        control={
          <KeybindRecorder
            actionId={action.id}
            combo={keymap[action.id] ?? action.defaultCombo}
            defaultCombo={action.defaultCombo}
            onSet={(combo) => void window.pano.keymap.set(action.id, combo)}
          />
        }
      />
    )
  }))

  const reset: SettingsEntry = {
    id: 'keyboard.reset',
    group: 'keyboard',
    sub: 'All',
    title: 'Reset every chord',
    description: 'Drop all custom bindings, including tool chords, back to factory.',
    keywords: ['keyboard', 'reset', 'default', 'restore', 'chords'],
    inline: false,
    render: () => (
      <div className="stg-reset-block">
        <p>
          Every chord here is live across the app — the help window (the <strong>?</strong> in the title bar) shows
          them as they are right now. Escape and the browser page's own accelerators stay fixed; the help window lists
          those under <em>Fixed</em>.
        </p>
        <button
          className="btn btn-ghost"
          onClick={() => {
            void window.pano.keymap.reset().then((map) => useStore.getState().setKeymap(map))
          }}
        >
          Reset every chord to default
        </button>
        <p className="stg-row-desc">
          Factory chords include {Object.entries(defaultKeymap())
            .slice(0, 3)
            .map(([, combo]) => formatCombo(combo))
            .join(', ')}
          …
        </p>
      </div>
    )
  }

  return [...rows, reset]
}
