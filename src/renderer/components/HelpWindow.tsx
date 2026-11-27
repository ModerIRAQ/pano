/**
 * The keyboard help window (`?window=help`, opened from the title bar's `?`).
 *
 * Every chord the app answers to, live from the keymap: the rebindable globals
 * and pane chords, the per-tool chords the user minted in Settings, and —
 * listed as fixed, on purpose — the ones the app deliberately does not hand
 * over (Escape's cancel cascade) or cannot own (the browser guest's own
 * accelerators). A help page that hides the fixed chords teaches the user the
 * wrong keyboard; one that pretends they are rebindable teaches a lie.
 *
 * The list is a view, never a second source: combos come from the store's
 * keymap, which main pushes on every change, so a rebinding in Settings is
 * already true here by the time the user switches windows.
 */
import { useEffect, useMemo } from 'react'
import { Keyboard, X } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { FIXED_CHORDS, KEY_ACTIONS, formatCombo, isToolAction, toolActionId } from '@shared/keymap'
import { ToolIcon } from './ToolIcon'

export function HelpWindow(): JSX.Element {
  const keymap = useStore((s) => s.keymap)
  const tools = useStore((s) => s.settings.tools)

  useEffect(() => {
    void window.pano.keymap.get().then((map) => useStore.getState().setKeymap(map))
    return window.pano.keymap.onChanged((map) => useStore.getState().setKeymap(map))
  }, [])

  const categories = useMemo(() => {
    const names = ['Global', 'Panes', 'Browser panes'] as const
    return names.map((name) => ({
      name,
      actions: KEY_ACTIONS.filter((action) => action.category === name)
    }))
  }, [])

  const toolBindings = useMemo(
    () =>
      tools
        .map((tool) => ({ tool, combo: keymap[toolActionId(tool.name)] ?? null }))
        .filter((entry): entry is { tool: (typeof tools)[number]; combo: string } => Boolean(entry.combo)),
    [tools, keymap]
  )

  return (
    <div className="help-shell">
      <div className="help-card glass">
        <header className="help-head">
          <span className="help-wordmark">
            <Keyboard size={15} strokeWidth={1.75} aria-hidden />
            Keyboard
          </span>
          <span className="help-head-actions">
            <button
              className="icon-btn"
              title="Change bindings in Settings"
              aria-label="Change bindings in Settings"
              onClick={() => window.pano.app.command('open-settings')}
            >
              <SettingsGlyph />
            </button>
            <button className="icon-btn" aria-label="Close help" onClick={() => window.close()}>
              <X size={11} strokeWidth={1.75} />
            </button>
          </span>
        </header>

        <div className="help-scroll scroll-fade">
          {categories.map((category) => (
            <section key={category.name} className="help-section">
              <h2>{category.name}</h2>
              <ul>
                {category.actions.map((action) => (
                  <li key={action.id}>
                    <span className="help-label">{action.label}</span>
                    <kbd>{formatCombo(keymap[action.id] ?? action.defaultCombo)}</kbd>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          <section className="help-section">
            <h2>Tools</h2>
            {toolBindings.length === 0 ? (
              <p className="help-note">
                No tool chords yet. Give any tool a chord in Settings → Tools &amp; Agents and it appears here.
              </p>
            ) : (
              <ul>
                {toolBindings.map(({ tool, combo }) => (
                  <li key={tool.name}>
                    <span className="help-label">
                      <ToolIcon name={tool.name} command={tool.command} size={14} style={{ flexShrink: 0 }} />
                      Open {tool.name}
                    </span>
                    <kbd>{formatCombo(combo)}</kbd>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="help-section">
            <h2>Fixed</h2>
            <ul>
              {FIXED_CHORDS.map((chord) => (
                <li key={chord.combo}>
                  <span className="help-label">{chord.label}</span>
                  <kbd>{formatCombo(chord.combo)}</kbd>
                </li>
              ))}
            </ul>
            <p className="help-note">
              Escape is the universal cancel and stays fixed on purpose; the browser chords are handled inside the
              page itself, where no app keymap reaches.
            </p>
          </section>
        </div>

        <footer className="help-foot">
          <span>
            Every rebindable chord lives in Settings → Keyboard.{' '}
            {Object.keys(keymap).filter((id) => isToolAction(id)).length > 0 ? 'Tool chords included.' : ''}
          </span>
        </footer>
      </div>
    </div>
  )
}

function SettingsGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  )
}
