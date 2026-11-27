/**
 * AI — the safety rails and the providers that drive the agent. The tools it
 * can open live next door in Tools & Agents; only the presentation of what
 * remains is new.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Plus, Trash2 } from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { EASE } from '@renderer/motion/springs'
import { Field, SettingRow, Switch } from '../controls'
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
  const [modelQuery, setModelQuery] = useState('')
  const [modelOpen, setModelOpen] = useState(false)

  const selected = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null

  /*
   * Fetch the catalogue the first time a keyed provider is opened.
   *
   * One attempt per provider *and key*: `fetchModels` ends with an empty list
   * whether the request failed or the catalogue is empty, so an unguarded
   * effect would immediately retry on the next render and loop forever. A new
   * key produces a new ciphertext, which re-arms the automatic fetch; a failed
   * one is retried explicitly through Refresh, never invisibly.
   */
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

  useEffect(() => {
    if (!modelOpen) return
    setModelQuery('')
    // Focus the filter so the keyboard works immediately.
    window.requestAnimationFrame(() => document.getElementById('stg-model-filter')?.focus())
  }, [modelOpen])

  const filteredModels = useMemo(() => {
    if (!modelQuery.trim()) return models.slice(0, 300)
    const query = modelQuery.toLowerCase()
    return models.filter((model) => model.toLowerCase().includes(query)).slice(0, 300)
  }, [models, modelQuery])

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
          <aside className="stg-list">
            <ul className="stg-list-rows">
              {providers.map((provider) => (
                <li key={provider.id}>
                  <button
                    className={`stg-list-row${provider.id === selected?.id ? ' is-selected' : ''}`}
                    onClick={() => setSelectedProvider(provider.id)}
                  >
                    <span className={`stg-list-dot${provider.isEnabled ? ' is-on' : ''}`} aria-hidden />
                    <span className="stg-list-name">{provider.name}</span>
                    {!provider.isEnabled && <span className="stg-list-badge">off</span>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="stg-list-foot">
              <button className="icon-btn" title="Add provider" aria-label="Add provider" onClick={() => void addProvider()}>
                <Plus size={16} strokeWidth={1.75} />
              </button>
              <button
                className="icon-btn"
                title="Delete selected provider"
                aria-label="Delete selected provider"
                onClick={() => selected && void removeProvider(selected.id)}
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </div>
          </aside>

          <div className="stg-editor scroll-fade">
            {selected ? (
              <>
                <Field label="Name">
                  <input
                    className="field"
                    value={selected.name}
                    onChange={(e) => void patchProvider(selected.id, { name: e.target.value })}
                  />
                </Field>

                <Field
                  label="API key"
                  help={
                    hasApiKey(selected.id)
                      ? 'A key is stored. Leave the field empty to keep it, or type a new one to replace it.'
                      : 'Stored with the operating system keystore. It never reaches the interface layer.'
                  }
                >
                  <input
                    className="field"
                    type="password"
                    placeholder={hasApiKey(selected.id) ? '•••••••••••••••• stored' : 'sk-or-v1-…'}
                    aria-label="API key"
                    onChange={(e) => {
                      const value = e.target.value
                      if (value) void setApiKey(selected.id, value)
                    }}
                  />
                  {hasApiKey(selected.id) && (
                    <button className="btn btn-ghost stg-inline-action" onClick={() => void setApiKey(selected.id, '')}>
                      Clear key
                    </button>
                  )}
                </Field>

                <Field label="Model">
                  <div className="stg-model">
                    <button className="stg-model-trigger" onClick={() => setModelOpen((open) => !open)}>
                      <span>{selected.model || 'Select a model…'}</span>
                      <motion.svg
                        viewBox="0 0 16 16"
                        width="14"
                        height="14"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        animate={{ rotate: modelOpen ? 180 : 0 }}
                        transition={{ duration: 0.16, ease: EASE.out }}
                        aria-hidden
                      >
                        <path d="M4 6.5 8 10.5 12 6.5" />
                      </motion.svg>
                    </button>
                    <AnimatePresence>
                      {modelOpen && (
                        <motion.div
                          className="stg-model-menu glass"
                          initial={{ opacity: 0, y: -6, scale: 0.98 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.98 }}
                          transition={{ type: 'spring', stiffness: 520, damping: 38 }}
                        >
                          <input
                            id="stg-model-filter"
                            className="field"
                            autoFocus
                            placeholder="Search models… (free, claude, gpt…)"
                            aria-label="Search models"
                            value={modelQuery}
                            onChange={(e) => setModelQuery(e.target.value)}
                          />
                          <div className={`stg-model-count${modelsError && models.length === 0 ? ' is-error' : ''}`}>
                            {models.length === 0
                              ? modelsLoading
                                ? 'Loading models…'
                                : modelsError
                                  ? `Could not load models — ${modelsError}`
                                  : 'No models loaded — enter an API key and refresh.'
                              : modelQuery
                                ? `Showing ${filteredModels.length} of ${models.length}`
                                : `${models.length} models`}
                          </div>
                          {modelsError && models.length > 0 && (
                            <div className="stg-model-count is-error">Refresh failed — {modelsError}</div>
                          )}
                          <div className="stg-model-list scroll-fade">
                            {filteredModels.map((model) => (
                              <button
                                key={model}
                                className={`stg-model-item${model === selected.model ? ' is-selected' : ''}`}
                                onClick={() => {
                                  void patchProvider(selected.id, { model })
                                  setModelOpen(false)
                                }}
                              >
                                {model}
                              </button>
                            ))}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                  {/*
                    Disabled while a fetch is in flight, with the label saying so —
                    a second press otherwise issues a second request and the two
                    responses race, so the slower one can land last.
                  */}
                  <button
                    className="btn btn-ghost stg-inline-action"
                    disabled={modelsLoading}
                    onClick={() => void fetchModels(selected.id)}
                  >
                    {modelsLoading ? 'Loading models…' : 'Refresh model list'}
                  </button>
                </Field>

                <Field label="Base URL">
                  <input
                    className="field"
                    value={selected.baseUrl}
                    onChange={(e) => void patchProvider(selected.id, { baseUrl: e.target.value })}
                  />
                </Field>

                <SettingRow
                  title="Enabled"
                  control={
                    <Switch
                      label="Provider enabled"
                      checked={selected.isEnabled}
                      onChange={(next) => void patchProvider(selected.id, { isEnabled: next })}
                    />
                  }
                />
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
