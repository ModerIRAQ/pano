/**
 * Voice AI — clean engine selector (Windows Speech vs External STT) and
 * compact, balanced External STT provider studio with smart bottom-aware dropdowns.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  AudioLines,
  Check,
  KeyRound,
  Mic,
  Plus,
  RefreshCw,
  Square,
  Trash2
} from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { EASE } from '@renderer/motion/springs'
import { ExternalSttRecorder } from '@renderer/live/audioEngine'
import {
  newUid,
  type ExternalSttPreset,
  type ExternalSttProvider
} from '@shared/types'
import { Field, Segmented, SmartDropdown } from '../controls'
import type { SettingsEntry } from '../registry'

const STT_PRESETS: Record<
  ExternalSttPreset,
  {
    label: string
    name: string
    baseUrl: string
    model: string
    transport: 'chat-audio' | 'transcriptions'
    starterModels: string[]
  }
> = {
  openrouter: {
    label: 'OpenRouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
    transport: 'chat-audio',
    starterModels: [
      'google/gemini-2.5-flash',
      'google/gemini-2.5-pro',
      'openai/gpt-4o-audio-preview',
      'mistralai/voxtral-small-24b-2507'
    ]
  },
  openai: {
    label: 'OpenAI',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-transcribe',
    transport: 'transcriptions',
    starterModels: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1']
  },
  groq: {
    label: 'Groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
    transport: 'transcriptions',
    starterModels: ['whisper-large-v3-turbo', 'whisper-large-v3']
  },
  google: {
    label: 'Google Gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    transport: 'chat-audio',
    starterModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']
  },
  custom: {
    label: 'Custom',
    name: 'Custom STT',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'whisper-1',
    transport: 'transcriptions',
    starterModels: ['whisper-1']
  }
}

export function useVoiceEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const voice = settings.voice
  const aiProviders = settings.aiProviders
  const patch = useSettingsStore((s) => s.patch)

  const [winListening, setWinListening] = useState(false)
  const [winStatus, setWinStatus] = useState('Ready to test local dictation.')
  const [winLastText, setWinLastText] = useState('')

  const providers = voice?.externalSttProviders ?? []
  const [selectedId, setSelectedId] = useState<string>(
    voice?.activeExternalSttProviderId || providers[0]?.id || ''
  )
  const selected = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null
  const activeProvider =
    providers.find((p) => p.id === voice?.activeExternalSttProviderId) ?? providers[0] ?? null

  const hasOpenRouterAiKey = useMemo(
    () => aiProviders.some((p) => p.encryptedApiKey && p.baseUrl.toLowerCase().includes('openrouter.ai')),
    [aiProviders]
  )
  const hasGoogleLiveKey = useMemo(
    () => settings.liveMode.nativeProviders.some((p) => p.providerType === 'google' && p.encryptedApiKey),
    [settings.liveMode.nativeProviders]
  )

  const [modelsByKey, setModelsByKey] = useState<Record<string, string[]>>({})
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const autoFetched = useRef(new Set<string>())

  const [extRecording, setExtRecording] = useState(false)
  const [extTesting, setExtTesting] = useState(false)
  const [extTestOutput, setExtTestOutput] = useState('')
  const recorderRef = useRef<ExternalSttRecorder | null>(null)

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id)
    }
  }, [selected, selectedId])

  useEffect(() => {
    return window.pano.shell.onSpeech((message) => {
      if (message.kind === 'final' && message.text) {
        setWinLastText(message.text)
        setWinStatus('Heard you.')
        return
      }
      if (message.kind === 'partial' && message.text) {
        setWinLastText(message.text)
        return
      }
      if (message.kind !== 'state') return
      if (message.state === 'started') {
        setWinListening(true)
        setWinStatus('Listening… speak now')
      } else if (message.state === 'stopped') {
        setWinListening(false)
        setWinStatus('Stopped.')
      } else if (message.state === 'failed') {
        setWinListening(false)
        setWinStatus(`Unavailable — ${message.message ?? 'unknown reason'}`)
      }
    })
  }, [])

  useEffect(() => {
    return () => {
      if (recorderRef.current?.isRecording) {
        recorderRef.current.stopAndEncodeWav()
      }
    }
  }, [])

  const patchVoice = useCallback(
    (next: Partial<typeof voice>) => {
      void patch({ voice: { ...voice, ...next } })
    },
    [patch, voice]
  )

  const patchSttProvider = useCallback(
    (id: string, delta: Partial<ExternalSttProvider>) => {
      const nextProviders = providers.map((p) => (p.id === id ? { ...p, ...delta } : p))
      patchVoice({ externalSttProviders: nextProviders })
    },
    [patchVoice, providers]
  )

  const addSttProvider = useCallback(
    (preset: ExternalSttPreset = 'openrouter') => {
      const spec = STT_PRESETS[preset]
      const created: ExternalSttProvider = {
        id: newUid(),
        name: `${spec.name}${providers.some((p) => p.name === spec.name) ? ` ${providers.length + 1}` : ''}`,
        preset,
        baseUrl: spec.baseUrl,
        model: spec.model,
        transport: spec.transport,
        encryptedApiKey: ''
      }
      patchVoice({
        sttMode: 'external',
        externalSttProviders: [...providers, created],
        activeExternalSttProviderId: created.id
      })
      setSelectedId(created.id)
    },
    [patchVoice, providers]
  )

  const removeSttProvider = useCallback(
    (id: string) => {
      if (providers.length <= 1) return
      const next = providers.filter((p) => p.id !== id)
      const nextActive =
        voice.activeExternalSttProviderId === id ? (next[0]?.id ?? '') : voice.activeExternalSttProviderId
      patchVoice({
        externalSttProviders: next,
        activeExternalSttProviderId: nextActive
      })
      setSelectedId(next[0]?.id ?? '')
    },
    [patchVoice, providers, voice.activeExternalSttProviderId]
  )

  const setSttKey = useCallback(async (id: string, key: string) => {
    const updated = await window.pano.shell.sttSetApiKey(id, key)
    useSettingsStore.setState({ settings: updated })
  }, [])

  const refreshModels = useCallback(async (provider: ExternalSttProvider) => {
    const cacheKey = `${provider.id}|${provider.baseUrl.replace(/\/+$/, '')}`
    setModelsLoading(true)
    setModelsError(null)
    try {
      const res = await window.pano.shell.sttFetchModels(provider.id)
      if (res.error) setModelsError(res.error)
      else setModelsByKey((prev) => ({ ...prev, [cacheKey]: res.models }))
    } catch (err) {
      setModelsError((err as Error).message || 'Could not load models.')
    } finally {
      setModelsLoading(false)
    }
  }, [])

  // Auto-populate the model list once per (provider, baseUrl) when ready.
  useEffect(() => {
    if (voice.sttMode !== 'external' || !selected || modelsLoading) return
    const base = selected.baseUrl.toLowerCase()
    const isOpenRouter = base.includes('openrouter.ai')
    const hasKey =
      Boolean(selected.encryptedApiKey) ||
      (isOpenRouter && hasOpenRouterAiKey) ||
      (base.includes('generativelanguage.googleapis.com') && hasGoogleLiveKey)
    if (!hasKey && !isOpenRouter) return
    const cacheKey = `${selected.id}|${selected.baseUrl.replace(/\/+$/, '')}`
    if ((modelsByKey[cacheKey]?.length ?? 0) > 0) return
    const attemptKey = `${cacheKey}:${selected.encryptedApiKey || 'shared'}`
    if (autoFetched.current.has(attemptKey)) return
    autoFetched.current.add(attemptKey)
    void refreshModels(selected)
  }, [voice.sttMode, selected, modelsLoading, hasOpenRouterAiKey, hasGoogleLiveKey, modelsByKey, refreshModels])

  const toggleWindowsDictation = useCallback(async () => {
    const result = await window.pano.shell.toggleDictation()
    setWinListening(result.isListening)
    if (!result.supported) {
      setWinStatus('Windows Speech is unavailable here — switch to External STT.')
      return
    }
    setWinStatus(result.isListening ? 'Listening… speak now' : 'Stopped.')
  }, [])

  const toggleExternalTest = useCallback(async () => {
    if (!selected || extTesting) return
    if (extRecording && recorderRef.current) {
      const wav = recorderRef.current.stopAndEncodeWav()
      setExtRecording(false)
      if (!wav) return
      setExtTesting(true)
      setExtTestOutput('Transcribing…')
      const t0 = performance.now()
      try {
        const res = await window.pano.shell.sttTranscribe(wav, selected.id)
        const ms = Math.round(performance.now() - t0)
        if (!res.ok) setExtTestOutput(`Error: ${res.error || 'Transcription failed'}`)
        else if (!res.text.trim()) setExtTestOutput(`No speech detected (${ms} ms)`)
        else setExtTestOutput(`“${res.text.trim()}” · ${ms} ms`)
      } finally {
        setExtTesting(false)
      }
      return
    }
    const rec = new ExternalSttRecorder()
    try {
      await rec.start()
      recorderRef.current = rec
      setExtRecording(true)
      setExtTestOutput('Recording… click Stop to transcribe')
    } catch (err) {
      setExtTestOutput(`Mic error: ${(err as Error).message}`)
    }
  }, [extRecording, extTesting, selected])

  const selectedCacheKey = selected ? `${selected.id}|${selected.baseUrl.replace(/\/+$/, '')}` : ''
  const fetchedModels = selectedCacheKey ? (modelsByKey[selectedCacheKey] ?? []) : []
  const activeModels = useMemo(() => {
    if (!selected) return []
    const base = fetchedModels.length > 0 ? fetchedModels : (STT_PRESETS[selected.preset]?.starterModels ?? [])
    if (selected.model && !base.includes(selected.model)) {
      return [selected.model, ...base]
    }
    return base
  }, [fetchedModels, selected])
  const sttModelOptions = useMemo(
    () => activeModels.map((m) => ({ value: m, label: m })),
    [activeModels]
  )

  const providerKeyReady = (p: ExternalSttProvider): 'stored' | 'inherited-ai' | 'inherited-live' | 'missing' => {
    if (p.encryptedApiKey) return 'stored'
    const base = p.baseUrl.toLowerCase()
    if (base.includes('openrouter.ai') && hasOpenRouterAiKey) return 'inherited-ai'
    if (base.includes('generativelanguage.googleapis.com') && hasGoogleLiveKey) return 'inherited-live'
    return 'missing'
  }

  const activeKeyStatus = activeProvider ? providerKeyReady(activeProvider) : 'missing'

  return [
    {
      id: 'voice.studio',
      group: 'voice',
      title: 'Voice AI & Speech-to-Text',
      description:
        'Choose Windows Speech or an External STT provider (OpenRouter, OpenAI, Groq, or custom) for dictation and Chained Live Mode.',
      keywords: [
        'speech',
        'microphone',
        'mic',
        'dictation',
        'stt',
        'external',
        'openrouter',
        'openai',
        'groq',
        'whisper',
        'model',
        'api key'
      ],
      inline: false,
      render: () => (
        <div className="stg-voice-deck">
          {/* Top 2-card engine selector */}
          <div className="stg-mode-grid" role="radiogroup" aria-label="Speech-to-Text engine">
            <button
              type="button"
              role="radio"
              aria-checked={voice.sttMode === 'windows'}
              className={`stg-mode-card${voice.sttMode === 'windows' ? ' is-selected' : ''}`}
              onClick={() => patchVoice({ sttMode: 'windows' })}
            >
              <div className="stg-mode-card-head">
                <span className="stg-mode-icon" aria-hidden>
                  <Mic size={16} strokeWidth={1.9} />
                </span>
                <div className="stg-mode-meta">
                  <span className="stg-mode-title">Windows Speech</span>
                  <span className="stg-mode-badge">Local · Free</span>
                </div>
                <span className={`stg-mode-check${voice.sttMode === 'windows' ? ' is-on' : ''}`} aria-hidden>
                  {voice.sttMode === 'windows' && <Check size={11} strokeWidth={2.8} />}
                </span>
              </div>
              <p className="stg-mode-desc">
                Built-in Windows dictation engine. Runs locally with zero setup or API cost.
              </p>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={voice.sttMode === 'external'}
              className={`stg-mode-card${voice.sttMode === 'external' ? ' is-selected' : ''}`}
              onClick={() => patchVoice({ sttMode: 'external' })}
            >
              <div className="stg-mode-card-head">
                <span className="stg-mode-icon" aria-hidden>
                  <AudioLines size={16} strokeWidth={1.9} />
                </span>
                <div className="stg-mode-meta">
                  <span className="stg-mode-title">External STT</span>
                  <span className={`stg-mode-badge${activeKeyStatus !== 'missing' ? ' is-ready' : ''}`}>
                    {activeKeyStatus !== 'missing' ? 'Ready' : 'Setup'}
                  </span>
                </div>
                <span className={`stg-mode-check${voice.sttMode === 'external' ? ' is-on' : ''}`} aria-hidden>
                  {voice.sttMode === 'external' && <Check size={11} strokeWidth={2.8} />}
                </span>
              </div>
              <p className="stg-mode-desc">
                {activeProvider
                  ? `${activeProvider.name} · ${activeProvider.model || 'Select model'}`
                  : 'Use OpenRouter, OpenAI Whisper, Groq, or a custom endpoint.'}
              </p>
            </button>
          </div>

          {/* Contextual workspace for the selected STT engine */}
          <AnimatePresence mode="wait" initial={false}>
            {voice.sttMode === 'windows' ? (
              <motion.div
                key="windows-stt"
                className="stg-surface-box"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: EASE.out }}
              >
                <div className="stg-voice-test-bar">
                  <div className="stg-voice-test-info">
                    <span className="stg-row-title">Microphone check</span>
                    <span className="stg-row-desc">
                      {winLastText ? `“${winLastText}” — ${winStatus}` : winStatus}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`stg-pill-btn${winListening ? ' is-recording' : ''}`}
                    onClick={() => void toggleWindowsDictation()}
                  >
                    {winListening ? <Square size={12} fill="currentColor" /> : <Mic size={13} strokeWidth={2} />}
                    <span>{winListening ? 'Stop' : 'Test mic'}</span>
                  </button>
                </div>
                <p className="stg-note">
                  Dictation appends to the AI capsule prompt without erasing what you already typed. Switch to
                  External STT above for higher-accuracy multilingual models via OpenRouter, OpenAI, or Groq.
                </p>
              </motion.div>
            ) : (
              <motion.div
                key="external-stt"
                className="stg-split"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: EASE.out }}
              >
                <aside className="stg-list" aria-label="External STT providers">
                  <ul className="stg-list-rows">
                    {providers.map((provider) => {
                      const isActive = provider.id === voice.activeExternalSttProviderId
                      return (
                        <li key={provider.id}>
                          <button
                            type="button"
                            className={`stg-list-row${provider.id === selected?.id ? ' is-selected' : ''}`}
                            onClick={() => {
                              setSelectedId(provider.id)
                              setModelsError(null)
                              setExtTestOutput('')
                            }}
                          >
                            <span className={`stg-list-dot${isActive ? ' is-on' : ''}`} aria-hidden />
                            <span className="stg-list-row-main">
                              <span className="stg-list-name">{provider.name || '(unnamed)'}</span>
                              <span className="stg-list-sub">{provider.model || 'Pick a model'}</span>
                            </span>
                            {isActive && <span className="stg-list-badge is-accent">active</span>}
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
                        title="Add External STT provider"
                        onClick={() => addSttProvider('openrouter')}
                      >
                        <Plus size={13} strokeWidth={2} aria-hidden />
                        <span>Add</span>
                      </button>
                      <button
                        type="button"
                        className="stg-list-del"
                        title="Delete selected provider"
                        disabled={!selected || providers.length <= 1}
                        onClick={() => selected && removeSttProvider(selected.id)}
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
                    (() => {
                      const keyState = providerKeyReady(selected)
                      const isActive = voice.activeExternalSttProviderId === selected.id
                      return (
                        <>
                          <div className="stg-editor-hero">
                            <div className="stg-editor-identity">
                              <span className="stg-provider-icon" aria-hidden>
                                <AudioLines size={16} strokeWidth={1.85} />
                              </span>
                              <div className="stg-editor-titles">
                                <span className="stg-editor-name">{selected.name || 'Unnamed STT'}</span>
                                <div className="stg-editor-badges">
                                  <span className={`stg-chip${keyState !== 'missing' ? ' is-ok' : ''}`}>
                                    {keyState !== 'missing' && <KeyRound size={10.5} strokeWidth={2} aria-hidden />}
                                    {keyState === 'stored'
                                      ? 'Key stored'
                                      : keyState === 'inherited-ai'
                                        ? 'Using AI tab key'
                                        : keyState === 'inherited-live'
                                          ? 'Using Live tab key'
                                          : 'No API key'}
                                  </span>
                                  <span className="stg-chip">
                                    {selected.transport === 'chat-audio' ? 'Chat Audio' : 'Whisper API'}
                                  </span>
                                </div>
                              </div>
                            </div>
                            <div className="stg-editor-actions">
                              {isActive ? (
                                <span className="stg-active-pill">
                                  <Check size={12} strokeWidth={2.5} aria-hidden />
                                  <span>Active</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="stg-pill-btn"
                                  onClick={() => patchVoice({ activeExternalSttProviderId: selected.id })}
                                >
                                  Set active
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Balanced Preset + Audio Format toolbar */}
                          <div className="stg-voice-toolbar">
                            <div className="stg-preset-row" role="group" aria-label="Provider preset">
                              {(['openrouter', 'openai', 'groq', 'google', 'custom'] as ExternalSttPreset[]).map((preset) => {
                                const spec = STT_PRESETS[preset]
                                const active = selected.preset === preset
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    className={`stg-preset-chip${active ? ' is-active' : ''}`}
                                    onClick={() =>
                                      patchSttProvider(selected.id, {
                                        preset,
                                        name: spec.name,
                                        baseUrl: spec.baseUrl,
                                        model: spec.model,
                                        transport: spec.transport
                                      })
                                    }
                                  >
                                    {spec.label}
                                  </button>
                                )
                              })}
                            </div>

                            <Segmented
                              label="Audio API format"
                              value={selected.transport}
                              options={[
                                { value: 'chat-audio', label: 'Chat Audio' },
                                { value: 'transcriptions', label: 'Whisper API' }
                              ]}
                              onChange={(next) => patchSttProvider(selected.id, { transport: next })}
                            />
                          </div>

                          <div className="stg-field-grid">
                            <Field label="Name">
                              <input
                                className="field"
                                value={selected.name}
                                onChange={(e) => patchSttProvider(selected.id, { name: e.target.value })}
                              />
                            </Field>

                            <Field label="Base URL">
                              <input
                                className="field stg-mono-field"
                                placeholder="https://openrouter.ai/api/v1"
                                value={selected.baseUrl}
                                onChange={(e) => patchSttProvider(selected.id, { baseUrl: e.target.value })}
                              />
                            </Field>
                          </div>

                          <Field label="API key">
                            <div className="stg-input-row">
                              <input
                                className="field stg-mono-field"
                                type="password"
                                placeholder={
                                  keyState === 'stored'
                                    ? '•••••••••••••••• stored'
                                    : keyState === 'inherited-ai'
                                      ? 'Inherited from AI tab — paste a key here to override'
                                      : keyState === 'inherited-live'
                                        ? 'Inherited from Live Mode — paste a key here to override'
                                        : 'sk-…'
                                }
                                aria-label="External STT API key"
                                onChange={(e) => {
                                  const value = e.target.value
                                  if (value) void setSttKey(selected.id, value)
                                }}
                              />
                              {selected.encryptedApiKey && (
                                <button
                                  type="button"
                                  className="stg-refresh-btn"
                                  onClick={() => void setSttKey(selected.id, '')}
                                >
                                  Clear
                                </button>
                              )}
                            </div>
                          </Field>

                          <Field label="Model">
                            <div className="stg-input-row">
                              <SmartDropdown
                                value={selected.model}
                                placeholder="Select a model…"
                                options={sttModelOptions}
                                searchable
                                searchPlaceholder="Search or type model ID…"
                                allowCustom
                                loading={modelsLoading}
                                error={modelsError}
                                emptyMessage="Press Refresh to fetch models, or Enter to use typed ID."
                                countLabel={
                                  fetchedModels.length > 0
                                    ? `${fetchedModels.length} ${selected.name} models`
                                    : `${activeModels.length} starter models (press Refresh for full list)`
                                }
                                onChange={(model) => patchSttProvider(selected.id, { model })}
                              />
                              <button
                                type="button"
                                className="stg-refresh-btn"
                                disabled={modelsLoading}
                                onClick={() => void refreshModels(selected)}
                              >
                                <RefreshCw
                                  size={12.5}
                                  strokeWidth={2}
                                  className={modelsLoading ? 'stg-spin' : ''}
                                  aria-hidden
                                />
                                <span>{modelsLoading ? '…' : 'Refresh'}</span>
                              </button>
                            </div>
                          </Field>

                          <div className="stg-editor-foot">
                            <button
                              type="button"
                              className={`stg-pill-btn${extRecording ? ' is-recording' : ''}`}
                              disabled={extTesting}
                              onClick={() => void toggleExternalTest()}
                            >
                              {extRecording ? (
                                <Square size={11.5} fill="currentColor" />
                              ) : (
                                <Mic size={13} strokeWidth={2} />
                              )}
                              <span>
                                {extTesting
                                  ? 'Transcribing…'
                                  : extRecording
                                    ? 'Stop & transcribe'
                                    : 'Test mic'}
                              </span>
                            </button>
                            {extTestOutput ? (
                              <span className="stg-test-readout">{extTestOutput}</span>
                            ) : (
                              <span className="stg-note">
                                Used by the AI capsule mic and synced with Chained Live Mode.
                              </span>
                            )}
                          </div>
                        </>
                      )
                    })()
                  ) : (
                    <p className="stg-empty">No External STT provider selected.</p>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )
    }
  ]
}
