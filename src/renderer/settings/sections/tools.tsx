/**
 * Tools & Agents — the CLI tools the agent can open and drive.
 *
 * Lifted wholesale out of the AI section: a tool is a *pane* concern (name,
 * command, shell, chord) long before it is an AI concern, and burying it under
 * provider keys meant the people who only configure CLIs had to walk past the
 * LLM settings to reach it. The editor is behaviour-for-behaviour the one that
 * used to live in `ai.tsx` — same validation, same run gating — plus the
 * per-tool keyboard chord, which is what makes a tool a first-class citizen
 * of the keyboard-first UI: bind `ctrl+alt+o` and opencode is one press away.
 */
import { useMemo, useState } from 'react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { validateTool } from '@shared/toolValidation'
import { formatCombo, toolActionId } from '@shared/keymap'
import { Play, Plus, Search, Trash2, X } from 'lucide-react'
import { Field, KeybindRecorder, SettingRow, Switch } from '../controls'
import { ToolGlyph, ToolIcon } from '@renderer/components/ToolIcon'
import type { SettingsEntry } from '../registry'

export function useToolsEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const selectedToolIndex = useSettingsStore((s) => s.selectedToolIndex)
  const setSelectedTool = useSettingsStore((s) => s.setSelectedTool)
  const addTool = useSettingsStore((s) => s.addTool)
  const removeTool = useSettingsStore((s) => s.removeTool)
  const patchTool = useSettingsStore((s) => s.patchTool)
  const patch = useSettingsStore((s) => s.patch)
  const runTool = useSettingsStore((s) => s.runTool)
  const toolStatus = useSettingsStore((s) => s.toolStatus)
  const keymap = useStore((s) => s.keymap)
  const [toolQuery, setToolQuery] = useState('')

  const tools = settings.tools
  const selectedTool = tools[selectedToolIndex] ?? null
  /**
   * The same rules main applies, so the button's state and the error it would
   * produce cannot disagree — `tests/toolValidation.test.ts` asserts the two
   * stay in step.
   */
  const toolProblem = selectedTool ? validateTool(selectedTool) : null

  const filteredTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase()
    const indexed = tools.map((tool, index) => ({ tool, index }))
    if (!q) return indexed
    return indexed.filter(
      ({ tool }) =>
        tool.name.toLowerCase().includes(q) || tool.command.toLowerCase().includes(q)
    )
  }, [tools, toolQuery])

  return [
    {
      id: 'tools.showUndetected',
      group: 'tools',
      title: 'Show all agents in the UI',
      description:
        'Include agents and tools that are not installed or not on PATH in the workspace card and Spotlight. Settings always lists every configured tool.',
      keywords: ['detected', 'installed', 'undetected', 'show all', 'catalog', 'agents'],
      render: () => (
        <SettingRow
          title="Show all agents in the UI"
          description="Include agents and tools that are not installed or not on PATH in the workspace card and Spotlight. Settings always lists every configured tool."
          control={
            <Switch
              label="Show all agents in the UI"
              checked={settings.showUndetectedAgents}
              onChange={(next) => void patch({ showUndetectedAgents: next })}
            />
          }
          resetKey="showUndetectedAgents"
        />
      )
    },
    {
      id: 'tools.editor',
      group: 'tools',
      title: 'Configured tools',
      description: 'CLI tools the agent can open and drive in their own panes — and the chords that open them.',
      keywords: [
        'tools',
        'cli',
        'command',
        'spotlight',
        'opencode',
        'codex',
        'claude',
        'keybind',
        'shortcut'
      ],
      inline: false,
      render: () => (
        <div className="stg-split">
          <aside className="stg-list" aria-label="Configured tools">
            <div className="stg-list-search">
              <Search size={12.5} strokeWidth={1.75} aria-hidden />
              <input
                className="stg-list-search-input"
                value={toolQuery}
                spellCheck={false}
                placeholder="Filter tools…"
                aria-label="Filter tools"
                onChange={(e) => setToolQuery(e.target.value)}
              />
              {toolQuery && (
                <button
                  type="button"
                  className="stg-list-search-clear"
                  aria-label="Clear tool filter"
                  onClick={() => setToolQuery('')}
                >
                  <X size={11} strokeWidth={1.75} />
                </button>
              )}
            </div>

            <ul className="stg-list-rows">
              {filteredTools.length === 0 ? (
                <li className="stg-list-empty">No matching tools</li>
              ) : (
                filteredTools.map(({ tool, index }) => {
                  const chord = tool.name ? keymap[toolActionId(tool.name)] ?? null : null
                  return (
                    <li key={index}>
                      <button
                        type="button"
                        className={`stg-list-row${index === selectedToolIndex ? ' is-selected' : ''}`}
                        onClick={() => setSelectedTool(index)}
                      >
                        <ToolIcon name={tool.name} command={tool.command} size={15} style={{ flexShrink: 0 }} />
                        <span className="stg-list-name">{tool.name || '(unnamed)'}</span>
                        {chord && <kbd className="stg-list-kbd">{formatCombo(chord)}</kbd>}
                      </button>
                    </li>
                  )
                })
              )}
            </ul>

            <div className="stg-list-foot">
              <div className="stg-list-actions">
                <button
                  type="button"
                  className="stg-list-add"
                  title="Add tool"
                  aria-label="Add tool"
                  onClick={() => {
                    setToolQuery('')
                    void addTool()
                  }}
                >
                  <Plus size={13} strokeWidth={2} aria-hidden />
                  <span>Add</span>
                </button>
                <button
                  type="button"
                  className="stg-list-del"
                  title="Delete selected tool"
                  aria-label="Delete selected tool"
                  disabled={!selectedTool}
                  onClick={() => selectedTool && void removeTool(selectedToolIndex)}
                >
                  <Trash2 size={13.5} strokeWidth={1.75} />
                </button>
              </div>
              <span className="stg-list-count">
                {toolQuery.trim() ? `${filteredTools.length}/${tools.length}` : `${tools.length} tools`}
              </span>
            </div>
          </aside>

          <div className="stg-editor">
            {selectedTool ? (
              <>
                <div className="stg-editor-hero">
                  <div className="stg-editor-identity">
                    <ToolGlyph name={selectedTool.name} command={selectedTool.command} size={20} />
                    <div className="stg-editor-titles">
                      <span className="stg-editor-name">{selectedTool.name || 'Untitled tool'}</span>
                      <span className="stg-editor-sub">
                        {selectedTool.command.trim() || 'No command configured'}
                      </span>
                    </div>
                  </div>
                  <div className="stg-editor-actions">
                    {/*
                      Disabled rather than throwing on click, and the reason is shown
                      inline: a tool mid-edit is the normal state of this panel, and a
                      dialog every time the command field is briefly empty would be
                      unusable. Run tool is the only action here that can waste time,
                      so it is the only one gated.
                    */}
                    <button
                      type="button"
                      className="stg-run-btn"
                      disabled={toolProblem !== null}
                      title={toolProblem ?? 'Open this tool in its own pane'}
                      onClick={() => void runTool(selectedTool.name)}
                    >
                      <Play size={12.5} fill="currentColor" strokeWidth={2} aria-hidden />
                      <span>Run tool</span>
                    </button>
                  </div>
                </div>

                {toolStatus && <div className="stg-status-banner">{toolStatus}</div>}
                {toolProblem && <p className="stg-warn">{toolProblem}</p>}

                <div className="stg-field-grid">
                  <Field label="Name" help="Identifier used by Spotlight and AI">
                    <input
                      className="field"
                      value={selectedTool.name}
                      onChange={(e) => patchTool(selectedToolIndex, { name: e.target.value })}
                    />
                  </Field>

                  {/*
                    The chord. Keyed on the tool's *name* (`tool:<name>`), which is
                    also how the help window and the keymap handler find it — a
                    rename orphans the old key silently, so the recorder next to a
                    freshly renamed tool shows nothing: the honest answer, and
                    one keystroke from being fixed. A dedicated rename migration
                    is not worth the machinery for a chord.
                  */}
                  <Field label="Keyboard chord" help="Global shortcut to launch this tool">
                    <KeybindRecorder
                      actionId={toolActionId(selectedTool.name)}
                      combo={selectedTool.name ? (keymap[toolActionId(selectedTool.name)] ?? null) : null}
                      onSet={(combo) => void window.pano.keymap.set(toolActionId(selectedTool.name), combo)}
                    />
                  </Field>
                </div>

                <Field
                  label="Command"
                  help="Installed CLI or script. For quoted paths use & 'C:\Tools\My CLI.exe' --flag."
                >
                  <textarea
                    className="field stg-textarea stg-mono-field"
                    rows={2}
                    placeholder="my-cli --interactive"
                    value={selectedTool.command}
                    onChange={(e) => patchTool(selectedToolIndex, { command: e.target.value })}
                  />
                </Field>

                <div className="stg-field-grid">
                  <Field label="Working directory" help="Blank uses the workspace folder">
                    <input
                      className="field stg-mono-field"
                      placeholder="Workspace folder"
                      value={selectedTool.workingDirectory}
                      onChange={(e) => patchTool(selectedToolIndex, { workingDirectory: e.target.value })}
                    />
                  </Field>

                  <Field label="Shell" help="Blank auto-selects pwsh or powershell">
                    <input
                      className="field stg-mono-field"
                      placeholder="Auto (pwsh)"
                      value={selectedTool.shell}
                      onChange={(e) => patchTool(selectedToolIndex, { shell: e.target.value })}
                    />
                  </Field>
                </div>

                <div className="stg-editor-toggle">
                  <SettingRow
                    title="Dedicated command pane"
                    description="Runs with no shell prompt and closes on success — stays open when it errors."
                    control={
                      <Switch
                        label="Dedicated command pane"
                        checked={selectedTool.launchDirectly}
                        onChange={(next) => patchTool(selectedToolIndex, { launchDirectly: next })}
                      />
                    }
                  />
                </div>
              </>
            ) : (
              <p className="stg-empty">No tool selected.</p>
            )}
          </div>
        </div>
      )
    }
  ]
}
