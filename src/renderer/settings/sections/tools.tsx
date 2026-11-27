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
import { useSettingsStore } from '@renderer/state/settingsStore'
import { useStore } from '@renderer/state/store'
import { validateTool } from '@shared/toolValidation'
import { toolActionId } from '@shared/keymap'
import { Plus, Trash2 } from 'lucide-react'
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

  const tools = settings.tools
  const selectedTool = tools[selectedToolIndex] ?? null
  /**
   * The same rules main applies, so the button's state and the error it would
   * produce cannot disagree — `tests/toolValidation.test.ts` asserts the two
   * stay in step.
   */
  const toolProblem = selectedTool ? validateTool(selectedTool) : null

  return [
    {
      id: 'tools.editor',
      group: 'tools',
      title: 'Tools',
      description: 'CLI tools the agent can open and drive in their own panes — and the chords that open them.',
      keywords: [
        'tools',
        'cli',
        'command',
        'spotlight',
        'opencode',
        'codex',
        'keybind',
        'shortcut',
        'detected',
        'installed',
        'undetected',
        'show all',
        'catalog'
      ],
      inline: false,
      render: () => (
        <div className="stg-tools">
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
          <div className="stg-split">
          <aside className="stg-list">
            <ul className="stg-list-rows">
              {tools.map((tool, index) => (
                <li key={`${tool.name}-${index}`}>
                  <button
                    className={`stg-list-row${index === selectedToolIndex ? ' is-selected' : ''}`}
                    onClick={() => setSelectedTool(index)}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0, overflow: 'hidden' }}>
                      <ToolIcon name={tool.name} command={tool.command} size={14} style={{ flexShrink: 0 }} />
                      <span className="stg-list-name">{tool.name || '(unnamed)'}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="stg-list-foot">
              <button className="icon-btn" title="Add tool" aria-label="Add tool" onClick={() => void addTool()}>
                <Plus size={16} strokeWidth={1.75} />
              </button>
              <button
                className="icon-btn"
                title="Delete selected tool"
                aria-label="Delete selected tool"
                onClick={() => removeTool(selectedToolIndex)}
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </div>
          </aside>

          <div className="stg-editor scroll-fade">
            {selectedTool ? (
              <>
                <div className="stg-editor-head" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <ToolGlyph name={selectedTool.name} command={selectedTool.command} size={18} />
                  {/*
                    Disabled rather than throwing on click, and the reason is shown
                    inline: a tool mid-edit is the normal state of this panel, and a
                    dialog every time the command field is briefly empty would be
                    unusable. Run tool is the only action here that can waste time,
                    so it is the only one gated.
                  */}
                  <button
                    className="btn btn-accent"
                    disabled={toolProblem !== null}
                    title={toolProblem ?? 'Open this tool in its own pane'}
                    onClick={() => void runTool(selectedTool.name)}
                  >
                    Run tool
                  </button>
                  {toolStatus && <span className="stg-status">{toolStatus}</span>}
                </div>

                {toolProblem && <p className="stg-warn">{toolProblem}</p>}

                <Field label="Name" help="Name the AI uses to call this tool">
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
                <Field
                  label="Keyboard chord"
                  help="Press a combination to open this tool from anywhere. Collisions are refused by name."
                >
                  <KeybindRecorder
                    actionId={toolActionId(selectedTool.name)}
                    combo={selectedTool.name ? (keymap[toolActionId(selectedTool.name)] ?? null) : null}
                    onSet={(combo) => void window.pano.keymap.set(toolActionId(selectedTool.name), combo)}
                  />
                </Field>

                <Field
                  label="Command"
                  help="Any installed CLI or script. For a quoted executable path, use & 'C:\Tools\My CLI.exe' --flag."
                >
                  <textarea
                    className="field stg-textarea"
                    rows={3}
                    placeholder="my-cli --interactive"
                    value={selectedTool.command}
                    onChange={(e) => patchTool(selectedToolIndex, { command: e.target.value })}
                  />
                </Field>

                <Field label="Working directory" help="Folder the tool's command starts in">
                  <input
                    className="field"
                    value={selectedTool.workingDirectory}
                    onChange={(e) => patchTool(selectedToolIndex, { workingDirectory: e.target.value })}
                  />
                </Field>

                <Field label="Shell" help="Dedicated panes use pwsh or powershell; leave blank to auto-select.">
                  <input
                    className="field"
                    value={selectedTool.shell}
                    onChange={(e) => patchTool(selectedToolIndex, { shell: e.target.value })}
                  />
                </Field>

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
              </>
            ) : (
              <p className="stg-empty">No tool selected.</p>
            )}
          </div>
          </div>
        </div>
      )
    }
  ]
}
