/**
 * AI — the safety rails and the providers that drive the agent. The tools it
 * can open live next door in Tools & Agents; only the presentation of what
 * remains is new.
 */
import { useEffect, useMemo, useRef } from 'react'
import { KeyRound, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { Field, SettingRow, SmartDropdown, Switch } from '../controls'
import type { SettingsEntry } from '../registry'

export function useAiEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const patch = useSettingsStore((s) => s.patch)

  // ---- providers editor ---------------------------------------------------
  const providers = useSettingsStore((s) => s.settings.aiProviders)
  const selectedId = useSettingsStore((s) => s.selectedProviderId)
  const setSelectedProvider = useSettingsStore((s) => s.setSelectedProvider)
  const addProvider = useSettingsStore((s) => s.addProvider)
  const removeProvider = useSettingsStore((s) => s.removeProvider)
  const patchProvider = useSettingsStore((s) => s.patchProvider)
  const setApiKey = useSettingsStore((s) => s.setApiKey)
  const hasApiKey = useSettingsStore((s) => s.hasApiKey)
  const fetchModels = useSettingsStore((s) => s.fetchModels)
  const models = useSettingsStore((s) => s.models)
  const modelsLoading = useSettingsStore((s) => s.modelsLoading)
  const modelsError = useSettingsStore((s) => s.modelsError)

  const selected = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null

  const autoFetched = useRef(new Set<string>())
  useEffect(() => {
    if (!selected) return
    if (!selected.encryptedApiKey) return
    if ((selected.models?.length ?? 0) > 0 || modelsLoading) return
    const attemptKey = `${selected.id}:${selected.encryptedApiKey}`
    if (autoFetched.current.has(attemptKey)) return
    autoFetched.current.add(attemptKey)
    void fetchModels(selected.id)
  }, [selected?.id, selected?.encryptedApiKey, selected?.models?.length, modelsLoading, fetchModels])

  const modelOptions = useMemo(() => models.map((m) => ({ value: m, label: m })), [models])

  const selectedHasKey = selected ? hasApiKey(selected.id) : false

  return [
    {
      id: 'ai.confirmCommands',
      group: 'ai',
      sub: 'Safety',
      title: 'Confirm destructive commands',
      description: 'Ask before anything risky. A fork bomb stays refused regardless of this switch.',
      keywords: ['safety', 'destructive', 'confirm', 'rm -rf'],
      render: () => (
        <SettingRow
          title="Confirm destructive commands"
          description="Ask before anything risky. A fork bomb stays refused regardless of this switch."
          control={
            <Switch
              label="Confirm destructive commands and typed input"
              checked={settings.confirmDestructiveCommands}
              onChange={(next) => void patch({ confirmDestructiveCommands: next })}
            />
          }
        />
      )
    },
    {
      id: 'ai.browserScripts',
      group: 'ai',
      sub: 'Safety',
      title: 'Allow browser scripts',
      description: 'Let the AI read and run JavaScript in browser panes.',
      keywords: ['safety', 'javascript', 'browser', 'script'],
      render: () => (
        <SettingRow
          title="Allow browser scripts"
          description="Let the AI read and run JavaScript in browser panes."
          control={
            <Switch
              label="Allow AI to run JavaScript in browsers"
              checked={settings.allowBrowserScripts}
              onChange={(next) => void patch({ allowBrowserScripts: next })}
            />
          }
        />
      )
    },
    {
      id: 'ai.providers',
      group: 'ai',
      title: 'Text AI',
      description: 'The models that read and write for the agent — OpenRouter-compatible endpoints.',
      keywords: ['openrouter', 'api key', 'model', 'provider', 'endpoint', 'token', 'text ai', 'llm'],
      inline: false,
      render: () => (
        <div className="stg-split">
          <aside className="stg-list" aria-label="AI providers">
            <ul className="stg-list-rows">
              {providers.map((provider) => {
                const keyStored = hasApiKey(provider.id)
                return (
                  <li key={provider.id}>
                    <button
                      type="button"
                      className={`stg-list-row${provider.id === selected?.id ? ' is-selected' : ''}`}
                      onClick={() => setSelectedProvider(provider.id)}
                    >
                      <span className={`stg-list-dot${provider.isEnabled ? ' is-on' : ''}`} aria-hidden />
                      <span className="stg-list-row-main">
                        <span className="stg-list-name">{provider.name || '(unnamed)'}</span>
                        <span className="stg-list-sub">
                          {provider.model || (keyStored ? 'Key stored' : 'No API key')}
                        </span>
                      </span>
                      {!provider.isEnabled && <span className="stg-list-badge">off</span>}
                    </button>
                  </li>
                )
              })}
            </ul>
            <div className="stg-list-foot">
              <div className="stg-list-actions">
                <button
                  type="button"
                  className="stg-list-add"
                  title="Add provider"
                  aria-label="Add provider"
                  onClick={() => void addProvider()}
                >
                  <Plus size={13} strokeWidth={2} aria-hidden />
                  <span>Add</span>
                </button>
                <button
                  type="button"
                  className="stg-list-del"
                  title="Delete selected provider"
                  aria-label="Delete selected provider"
                  disabled={!selected}
                  onClick={() => selected && void removeProvider(selected.id)}
                >
                  <Trash2 size={13.5} strokeWidth={1.75} />
                </button>
              </div>
              <span className="stg-list-count">
                {providers.length} {providers.length === 1 ? 'provider' : 'providers'}
              </span>
            </div>
          </aside>

          <div className="stg-editor">
            {selected ? (
              <>
                <div className="stg-editor-hero">
                  <div className="stg-editor-identity">
                    <span className="stg-provider-icon" aria-hidden>
                      <Sparkles size={16} strokeWidth={1.85} />
                    </span>
                    <div className="stg-editor-titles">
                      <span className="stg-editor-name">{selected.name || 'Unnamed provider'}</span>
                      <div className="stg-editor-badges">
                        <span className={`stg-chip${selectedHasKey ? ' is-ok' : ' is-warn'}`}>
                          {selectedHasKey && <KeyRound size={10.5} strokeWidth={2} aria-hidden />}
                          {selectedHasKey ? 'Key stored' : 'No API key'}
                        </span>
                        <span className="stg-chip">{selected.isEnabled ? 'Active' : 'Disabled'}</span>
                      </div>
                    </div>
                  </div>
                  <div className="stg-editor-actions">
                    <span className="stg-editor-switch-label">
                      {selected.isEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <Switch
                      label="Provider enabled"
                      checked={selected.isEnabled}
                      onChange={(next) => void patchProvider(selected.id, { isEnabled: next })}
                    />
                  </div>
                </div>

                <div className="stg-field-grid">
                  <Field label="Name">
                    <input
                      className="field"
                      value={selected.name}
                      onChange={(e) => void patchProvider(selected.id, { name: e.target.value })}
                    />
                  </Field>

                  <Field label="Base URL">
                    <input
                      className="field stg-mono-field"
                      placeholder="https://openrouter.ai/api/v1"
                      value={selected.baseUrl}
                      onChange={(e) => void patchProvider(selected.id, { baseUrl: e.target.value })}
                    />
                  </Field>
                </div>

                <Field
                  label="API key"
                  help={
                    selectedHasKey
                      ? 'A key is stored in the OS keystore. Leave empty to keep it, or type a new one to replace it.'
                      : 'Stored with the operating system keystore. It never reaches the interface layer.'
                  }
                >
                  <div className="stg-input-row">
                    <input
                      className="field stg-mono-field"
                      type="password"
                      placeholder={selectedHasKey ? '•••••••••••••••• stored' : 'sk-or-v1-…'}
                      aria-label="API key"
                      onChange={(e) => {
                        const value = e.target.value
                        if (value) void setApiKey(selected.id, value)
                      }}
                    />
                    {selectedHasKey && (
                      <button
                        type="button"
                        className="stg-refresh-btn"
                        onClick={() => void setApiKey(selected.id, '')}
                      >
                        Clear key
                      </button>
                    )}
                  </div>
                </Field>

                <Field
                  label="Model"
                  help={
                    models.length > 0
                      ? `${models.length} models cached from this provider`
                      : 'OpenRouter-compatible model identifier'
                  }
                >
                  <div className="stg-input-row">
                    <SmartDropdown
                      value={selected.model}
                      placeholder="Select a model…"
                      options={modelOptions}
                      searchable
                      filterId="stg-model-filter"
                      searchPlaceholder="Search models… (free, claude, gpt…)"
                      allowCustom
                      loading={modelsLoading}
                      error={modelsError ? `Could not load models — ${modelsError}` : null}
                      emptyMessage="No models loaded — enter an API key and refresh."
                      countLabel={`${models.length} models`}
                      onChange={(model) => void patchProvider(selected.id, { model })}
                    />
                    <button
                      type="button"
                      className="stg-refresh-btn"
                      disabled={modelsLoading}
                      onClick={() => void fetchModels(selected.id)}
                      title="Refresh model list"
                    >
                      <RefreshCw
                        size={12.5}
                        strokeWidth={2}
                        className={modelsLoading ? 'stg-spin' : ''}
                        aria-hidden
                      />
                      <span>{modelsLoading ? 'Loading…' : 'Refresh'}</span>
                    </button>
                  </div>
                </Field>
              </>
            ) : (
              <p className="stg-empty">No provider selected.</p>
            )}
          </div>
        </div>
      )
    }
  ]
}
