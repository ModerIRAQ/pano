/**
 * Live Mode settings — Native Google Gemini Live + unified 3-stage Chained
 * Realtime Pipeline (01 Speech-to-Text -> 02 Brain -> 03 Text-to-Speech).
 *
 * Every dropdown uses `SmartDropdown`, which measures available vertical space
 * inside the settings card and flips upward automatically when near the bottom
 * edge so no dropdown ever expands page scroll.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  AudioWaveform,
  Brain,
  Check,
  ChevronRight,
  KeyRound,
  Layers,
  Mic,
  Radio,
  RefreshCw,
  Square,
  Volume2,
  Zap
} from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { EASE } from '@renderer/motion/springs'
import { ExternalSttRecorder } from '@renderer/live/audioEngine'
import type {
  ExternalSttProvider,
  LiveChainedBrainSource,
  LiveChainedTtsSource,
  LiveNativeProvider
} from '@shared/types'
import { Field, Segmented, Slider, SmartDropdown, Switch } from '../controls'
import type { SettingsEntry } from '../registry'

const GEMINI_VOICES = [
  { value: 'Aoede', label: 'Aoede — Warm & clear' },
  { value: 'Puck', label: 'Puck — Upbeat & lively' },
  { value: 'Kore', label: 'Kore — Calm & firm' },
  { value: 'Charon', label: 'Charon — Deep & informative' },
  { value: 'Fenrir', label: 'Fenrir — Bold & expressive' },
  { value: 'Leda', label: 'Leda — Youthful & bright' },
  { value: 'Orus', label: 'Orus — Steady & grounded' },
  { value: 'Zephyr', label: 'Zephyr — Light & breezy' }
]

const FALLBACK_GEMINI_LIVE_MODELS = [
  'models/gemini-2.5-flash-native-audio-preview-12-2025',
  'models/gemini-2.5-flash-native-audio-preview-09-2025',
  'models/gemini-2.0-flash-live-001'
]

const STT_STARTER_MODELS: Record<string, string[]> = {
  openrouter: [
    'google/gemini-2.5-flash',
    'google/gemini-2.5-pro',
    'openai/gpt-4o-audio-preview',
    'mistralai/voxtral-small-24b-2507'
  ],
  openai: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
  groq: ['whisper-large-v3-turbo', 'whisper-large-v3'],
  google: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
  custom: ['whisper-1']
}

const BRAIN_PRESETS = [
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  {
    id: 'google',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash'
  },
  { id: 'custom', label: 'Custom', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' }
] as const

const OPENAI_TTS_MODELS = [
  { value: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts (Expressive)' },
  { value: 'tts-1', label: 'tts-1 (Low latency)' },
  { value: 'tts-1-hd', label: 'tts-1-hd (High definition)' }
]

const TTS_EXTERNAL_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
    voice: 'nova'
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-audio-preview',
    voice: 'nova'
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'playai-tts',
    voice: 'Fritz-PlayAI'
  },
  {
    id: 'local',
    label: 'Local / Kokoro',
    baseUrl: 'http://127.0.0.1:8880/v1',
    model: 'kokoro',
    voice: 'af_heart'
  },
  {
    id: 'custom',
    label: 'Custom',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'tts-1',
    voice: 'alloy'
  }
] as const

const OPENAI_TTS_VOICES = [
  { value: 'nova', label: 'Nova — Warm, natural' },
  { value: 'alloy', label: 'Alloy — Balanced' },
  { value: 'ash', label: 'Ash — Clear, crisp' },
  { value: 'coral', label: 'Coral — Bright, expressive' },
  { value: 'echo', label: 'Echo — Smooth, deep' },
  { value: 'fable', label: 'Fable — Storyteller' },
  { value: 'onyx', label: 'Onyx — Authoritative' },
  { value: 'sage', label: 'Sage — Calm, steady' },
  { value: 'shimmer', label: 'Shimmer — Light, soft' }
]

const ELEVENLABS_MODELS = [
  { value: 'eleven_flash_v2_5', label: 'Flash v2.5 (Lowest latency · 75ms)' },
  { value: 'eleven_turbo_v2_5', label: 'Turbo v2.5 (Balanced)' },
  { value: 'eleven_multilingual_v2', label: 'Multilingual v2 (Highest quality)' }
]

const FALLBACK_ELEVENLABS_VOICES = [
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel (Calm, natural)' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah (Soft, clear)' },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni (Warm, grounded)' },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh (Deep, conversational)' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam (Narration)' }
]

type ChainStageId = 'stt' | 'brain' | 'tts'

export function useLiveEntries(): SettingsEntry[] {
  const settings = useSettingsStore((s) => s.settings)
  const liveMode = settings.liveMode
  const voice = settings.voice
  const aiProviders = settings.aiProviders
  const patch = useSettingsStore((s) => s.patch)

  const nativeProviders = liveMode.nativeProviders ?? []
  const activeNative =
    nativeProviders.find((p) => p.id === liveMode.activeNativeProviderId) ?? nativeProviders[0] ?? null

  const [activeStage, setActiveStage] = useState<ChainStageId>('stt')

  // ---- Native Gemini Live ----
  const [nativeModels, setNativeModels] = useState<string[]>(
    activeNative?.models?.length ? activeNative.models : FALLBACK_GEMINI_LIVE_MODELS
  )
  const [nativeLoading, setNativeLoading] = useState(false)
  const [nativeError, setNativeError] = useState<string | null>(null)

  // ---- Stage 1: STT ----
  const [sttModelsByKey, setSttModelsByKey] = useState<Record<string, string[]>>({})
  const [sttLoading, setSttLoading] = useState(false)
  const [sttError, setSttError] = useState<string | null>(null)
  const [sttRecording, setSttRecording] = useState(false)
  const [sttTesting, setSttTesting] = useState(false)
  const [sttTestResult, setSttTestResult] = useState('')
  const sttRecorderRef = useRef<ExternalSttRecorder | null>(null)
  const sttAutoFetched = useRef(new Set<string>())

  // ---- Stage 2: Brain ----
  const [brainModelsByKey, setBrainModelsByKey] = useState<Record<string, string[]>>({})
  const [brainLoading, setBrainLoading] = useState(false)
  const [brainError, setBrainError] = useState<string | null>(null)
  const [brainTesting, setBrainTesting] = useState(false)
  const [brainTestResult, setBrainTestResult] = useState('')

  // ---- Stage 3: TTS ----
  const [systemVoices, setSystemVoices] = useState<SpeechSynthesisVoice[]>([])
  const [ttsModelsByKey, setTtsModelsByKey] = useState<Record<string, string[]>>({})
  const [ttsModelsLoading, setTtsModelsLoading] = useState(false)
  const [ttsModelsError, setTtsModelsError] = useState<string | null>(null)
  const [elevenVoices, setElevenVoices] = useState<{ id: string; name: string }[]>(FALLBACK_ELEVENLABS_VOICES)
  const [ttsVoicesLoading, setTtsVoicesLoading] = useState(false)
  const [ttsVoicesError, setTtsVoicesError] = useState<string | null>(null)
  const [ttsTesting, setTtsTesting] = useState(false)
  const [ttsStatus, setTtsStatus] = useState('')

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
    const loadVoices = (): void => {
      const list = window.speechSynthesis.getVoices()
      if (list.length > 0) setSystemVoices(list)
    }
    loadVoices()
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices)
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (sttRecorderRef.current?.isRecording) sttRecorderRef.current.stopAndEncodeWav()
    }
  }, [])

  const patchLive = useCallback(
    (delta: Partial<typeof liveMode>) => {
      void patch({ liveMode: { ...liveMode, ...delta } })
    },
    [liveMode, patch]
  )

  const patchChained = useCallback(
    (delta: Partial<typeof liveMode.chained>) => {
      patchLive({ chained: { ...liveMode.chained, ...delta } })
    },
    [liveMode.chained, patchLive]
  )

  const patchNativeProvider = useCallback(
    (id: string, delta: Partial<LiveNativeProvider>) => {
      const next = nativeProviders.map((p) => (p.id === id ? { ...p, ...delta } : p))
      patchLive({ nativeProviders: next })
    },
    [nativeProviders, patchLive]
  )

  const patchSttProvider = useCallback(
    (id: string, delta: Partial<ExternalSttProvider>) => {
      const nextProviders = voice.externalSttProviders.map((p) => (p.id === id ? { ...p, ...delta } : p))
      void patch({ voice: { ...voice, externalSttProviders: nextProviders } })
    },
    [patch, voice]
  )

  // ---- Resolved Chained Stage Objects ----
  const chained = liveMode.chained
  const isSttWindows =
    chained.sttSource === 'windows' ||
    (chained.sttSource === 'voice-setting' && voice.sttMode === 'windows')

  const activeSttProvider = useMemo(() => {
    const targetId =
      chained.sttSource === 'external' && chained.sttProviderId
        ? chained.sttProviderId
        : voice.activeExternalSttProviderId
    return voice.externalSttProviders.find((p) => p.id === targetId) ?? voice.externalSttProviders[0] ?? null
  }, [chained.sttProviderId, chained.sttSource, voice.activeExternalSttProviderId, voice.externalSttProviders])

  const hasOpenRouterAiKey = useMemo(
    () => aiProviders.some((p) => p.encryptedApiKey && p.baseUrl.toLowerCase().includes('openrouter.ai')),
    [aiProviders]
  )
  const hasGoogleLiveKey = useMemo(
    () => nativeProviders.some((p) => p.providerType === 'google' && p.encryptedApiKey),
    [nativeProviders]
  )

  const sttKeyState: 'stored' | 'inherited-ai' | 'inherited-live' | 'missing' = useMemo(() => {
    if (!activeSttProvider) return 'missing'
    if (activeSttProvider.encryptedApiKey) return 'stored'
    const base = activeSttProvider.baseUrl.toLowerCase()
    if (base.includes('openrouter.ai') && hasOpenRouterAiKey) return 'inherited-ai'
    if (base.includes('generativelanguage.googleapis.com') && hasGoogleLiveKey) return 'inherited-live'
    return 'missing'
  }, [activeSttProvider, hasGoogleLiveKey, hasOpenRouterAiKey])

  const selectedTextAi = useMemo(() => {
    if (chained.brainProviderId) {
      const found = aiProviders.find((p) => p.id === chained.brainProviderId)
      if (found) return found
    }
    return (
      aiProviders.find((p) => p.isEnabled && p.encryptedApiKey) ??
      aiProviders.find((p) => p.encryptedApiKey) ??
      aiProviders[0] ??
      null
    )
  }, [aiProviders, chained.brainProviderId])

  const ttsUsesOpenRouter =
    chained.ttsSource === 'openai-compat' && chained.ttsBaseUrl.toLowerCase().includes('openrouter.ai')
  const ttsKeyInherited = ttsUsesOpenRouter && !chained.ttsEncryptedApiKey && hasOpenRouterAiKey
  const ttsIsLocal =
    chained.ttsSource === 'openai-compat' && /127\.0\.0\.1|localhost/i.test(chained.ttsBaseUrl)

  const sttReady = isSttWindows || sttKeyState !== 'missing'
  const brainReady =
    chained.brainSource === 'active-ai'
      ? Boolean(selectedTextAi?.encryptedApiKey)
      : Boolean(chained.brainEncryptedApiKey)
  const ttsReady =
    chained.ttsSource === 'browser' ||
    Boolean(chained.ttsEncryptedApiKey) ||
    ttsKeyInherited ||
    ttsIsLocal

  const chainedReadyCount = [sttReady, brainReady, ttsReady].filter(Boolean).length

  // ---- Actions ----
  const fetchNativeModels = useCallback(async (providerId: string) => {
    setNativeLoading(true)
    setNativeError(null)
    try {
      const res = await window.pano.live.fetchModels({ scope: 'native', providerId })
      if (res.models?.length) setNativeModels(res.models)
      if (res.error) setNativeError(res.error)
    } catch (err) {
      setNativeError((err as Error).message || 'Could not load Google Live models.')
    } finally {
      setNativeLoading(false)
    }
  }, [])

  const fetchSttModels = useCallback(async (provider: ExternalSttProvider) => {
    const cacheKey = `${provider.id}|${provider.baseUrl.replace(/\/+$/, '')}`
    setSttLoading(true)
    setSttError(null)
    try {
      const res = await window.pano.shell.sttFetchModels(provider.id)
      if (res.error) setSttError(res.error)
      else setSttModelsByKey((prev) => ({ ...prev, [cacheKey]: res.models }))
    } catch (err) {
      setSttError((err as Error).message || 'Could not load STT models.')
    } finally {
      setSttLoading(false)
    }
  }, [])

  // Auto-populate the selected STT provider's own models once when Chained Stage 1 is viewed.
  useEffect(() => {
    if (liveMode.mode !== 'chained' || activeStage !== 'stt' || isSttWindows || !activeSttProvider || sttLoading) {
      return
    }
    const base = activeSttProvider.baseUrl.toLowerCase()
    const isOpenRouter = base.includes('openrouter.ai')
    if (sttKeyState === 'missing' && !isOpenRouter) return
    const cacheKey = `${activeSttProvider.id}|${activeSttProvider.baseUrl.replace(/\/+$/, '')}`
    if ((sttModelsByKey[cacheKey]?.length ?? 0) > 0) return
    const attemptKey = `${cacheKey}:${activeSttProvider.encryptedApiKey || sttKeyState}`
    if (sttAutoFetched.current.has(attemptKey)) return
    sttAutoFetched.current.add(attemptKey)
    void fetchSttModels(activeSttProvider)
  }, [liveMode.mode, activeStage, isSttWindows, activeSttProvider, sttLoading, sttKeyState, sttModelsByKey, fetchSttModels])

  const toggleSttTest = useCallback(async () => {
    if (sttTesting) return
    if (isSttWindows) {
      const res = await window.pano.shell.toggleDictation()
      setSttRecording(res.isListening)
      setSttTestResult(
        !res.supported
          ? 'Windows Speech is unavailable on this machine.'
          : res.isListening
            ? 'Listening with Windows Speech…'
            : 'Stopped.'
      )
      return
    }
    if (!activeSttProvider) return
    if (sttRecording && sttRecorderRef.current) {
      const wav = sttRecorderRef.current.stopAndEncodeWav()
      setSttRecording(false)
      if (!wav) return
      setSttTesting(true)
      setSttTestResult('Transcribing…')
      const t0 = performance.now()
      try {
        const res = await window.pano.shell.sttTranscribe(wav, activeSttProvider.id)
        const ms = Math.round(performance.now() - t0)
        if (!res.ok) setSttTestResult(`Error: ${res.error || 'Failed'}`)
        else if (!res.text.trim()) setSttTestResult(`No speech detected (${ms} ms)`)
        else setSttTestResult(`“${res.text.trim()}” · ${ms} ms`)
      } finally {
        setSttTesting(false)
      }
      return
    }
    const rec = new ExternalSttRecorder()
    try {
      await rec.start()
      sttRecorderRef.current = rec
      setSttRecording(true)
      setSttTestResult('Recording… click Stop to transcribe')
    } catch (err) {
      setSttTestResult(`Mic error: ${(err as Error).message}`)
    }
  }, [activeSttProvider, isSttWindows, sttRecording, sttTesting])

  const fetchBrainModels = useCallback(async () => {
    setBrainLoading(true)
    setBrainError(null)
    try {
      if (chained.brainSource === 'active-ai' && selectedTextAi) {
        const key = `ai|${selectedTextAi.id}|${selectedTextAi.baseUrl.replace(/\/+$/, '')}`
        const res = await window.pano.settings.fetchModels(selectedTextAi.id)
        if (res.models?.length) setBrainModelsByKey((prev) => ({ ...prev, [key]: res.models }))
        if (res.error) setBrainError(res.error)
      } else {
        const key = `custom|${chained.brainBaseUrl.replace(/\/+$/, '')}`
        const res = await window.pano.live.fetchModels({ scope: 'chained-brain' })
        if (res.models?.length) setBrainModelsByKey((prev) => ({ ...prev, [key]: res.models }))
        if (res.error) setBrainError(res.error)
      }
    } catch (err) {
      setBrainError((err as Error).message || 'Could not load Brain models.')
    } finally {
      setBrainLoading(false)
    }
  }, [chained.brainBaseUrl, chained.brainSource, selectedTextAi])

  const testBrain = useCallback(async () => {
    setBrainTesting(true)
    setBrainTestResult('Contacting Brain model…')
    try {
      const res = await window.pano.live.testBrain()
      if (!res.ok) setBrainTestResult(`Error: ${res.error || 'Request failed'}`)
      else setBrainTestResult(`“${res.reply}” · ${res.ms} ms`)
    } catch (err) {
      setBrainTestResult(`Error: ${(err as Error).message}`)
    } finally {
      setBrainTesting(false)
    }
  }, [])

  const switchTtsEngine = useCallback(
    (next: LiveChainedTtsSource) => {
      setTtsStatus('')
      setTtsModelsError(null)
      setTtsVoicesError(null)
      if (next === 'browser') {
        patchChained({ ttsSource: 'browser' })
      } else if (next === 'openai-compat') {
        const isCurrentlyEleven = /elevenlabs/i.test(chained.ttsBaseUrl) || /eleven_/i.test(chained.ttsModel)
        patchChained({
          ttsSource: 'openai-compat',
          ttsBaseUrl: !chained.ttsBaseUrl || isCurrentlyEleven ? 'https://api.openai.com/v1' : chained.ttsBaseUrl,
          ttsModel: !chained.ttsModel || isCurrentlyEleven ? 'gpt-4o-mini-tts' : chained.ttsModel,
          ttsVoice: !chained.ttsVoice || isCurrentlyEleven || chained.ttsVoice.length > 16 ? 'nova' : chained.ttsVoice
        })
      } else {
        const isCurrentlyOpenAi = /openai\.com|openrouter\.ai|groq\.com|127\.0\.0\.1|localhost/i.test(chained.ttsBaseUrl) || !/^eleven_/i.test(chained.ttsModel)
        patchChained({
          ttsSource: 'elevenlabs',
          ttsBaseUrl: !chained.ttsBaseUrl || isCurrentlyOpenAi ? 'https://api.elevenlabs.io/v1' : chained.ttsBaseUrl,
          ttsModel: !chained.ttsModel || isCurrentlyOpenAi ? 'eleven_flash_v2_5' : chained.ttsModel,
          ttsVoice:
            !chained.ttsVoice || isCurrentlyOpenAi || OPENAI_TTS_VOICES.some((v) => v.value === chained.ttsVoice)
              ? FALLBACK_ELEVENLABS_VOICES[0].id
              : chained.ttsVoice
        })
      }
    },
    [chained.ttsBaseUrl, chained.ttsModel, chained.ttsVoice, patchChained]
  )

  const refreshTtsModels = useCallback(async () => {
    const key = `${chained.ttsSource}|${chained.ttsBaseUrl.replace(/\/+$/, '')}`
    setTtsModelsLoading(true)
    setTtsModelsError(null)
    try {
      const res = await window.pano.live.fetchTtsModels()
      if (res.error) setTtsModelsError(res.error)
      else setTtsModelsByKey((prev) => ({ ...prev, [key]: res.models ?? [] }))
    } catch (err) {
      setTtsModelsError((err as Error).message || 'Could not load TTS models.')
    } finally {
      setTtsModelsLoading(false)
    }
  }, [chained.ttsBaseUrl, chained.ttsSource])

  const refreshElevenVoices = useCallback(async () => {
    setTtsVoicesLoading(true)
    setTtsVoicesError(null)
    try {
      const res = await window.pano.live.fetchTtsVoices()
      if (res.error) setTtsVoicesError(res.error)
      else if (res.voices?.length) setElevenVoices(res.voices)
    } catch (err) {
      setTtsVoicesError((err as Error).message || 'Could not load voices.')
    } finally {
      setTtsVoicesLoading(false)
    }
  }, [])

  const testTts = useCallback(async () => {
    setTtsTesting(true)
    setTtsStatus('Synthesizing…')
    const t0 = performance.now()
    try {
      const res = await window.pano.live.testTts('Pano Live voice is ready to manage your workspace.')
      if (!res.ok) {
        setTtsStatus(`Error: ${res.error || 'TTS failed'}`)
        return
      }
      if (res.mode === 'browser') {
        if ('speechSynthesis' in window) {
          window.speechSynthesis.cancel()
          const u = new SpeechSynthesisUtterance(res.text || 'Pano Live voice is ready.')
          u.rate = res.rate || 1.05
          if (res.voiceName) {
            const found = window.speechSynthesis.getVoices().find((v) => v.name === res.voiceName)
            if (found) u.voice = found
          }
          u.onend = () => setTtsStatus('Playback complete.')
          setTtsStatus(`Playing (${res.voiceName || 'System default'})`)
          window.speechSynthesis.speak(u)
        } else {
          setTtsStatus('System speech synthesis unavailable.')
        }
        return
      }
      if (res.audioBase64) {
        const ms = Math.round(performance.now() - t0)
        setTtsStatus(`Playing · ${ms} ms`)
        const audio = new Audio(`data:${res.mimeType || 'audio/mpeg'};base64,${res.audioBase64}`)
        audio.onended = () => setTtsStatus(`Playback complete · ${ms} ms`)
        await audio.play()
      }
    } catch (err) {
      setTtsStatus(`Error: ${(err as Error).message}`)
    } finally {
      setTtsTesting(false)
    }
  }, [])

  // ---- Memoized Dropdown Option Lists ----
  const nativeModelOptions = useMemo(
    () => nativeModels.map((m) => ({ value: m, label: m })),
    [nativeModels]
  )

  const sttCacheKey = activeSttProvider
    ? `${activeSttProvider.id}|${activeSttProvider.baseUrl.replace(/\/+$/, '')}`
    : ''
  const fetchedSttModels = sttCacheKey ? (sttModelsByKey[sttCacheKey] ?? []) : []
  const activeSttModels = useMemo(() => {
    if (!activeSttProvider) return []
    const base =
      fetchedSttModels.length > 0
        ? fetchedSttModels
        : (STT_STARTER_MODELS[activeSttProvider.preset] ?? [])
    if (activeSttProvider.model && !base.includes(activeSttProvider.model)) {
      return [activeSttProvider.model, ...base]
    }
    return base
  }, [activeSttProvider, fetchedSttModels])
  const sttModelOptions = useMemo(
    () => activeSttModels.map((m) => ({ value: m, label: m })),
    [activeSttModels]
  )

  const sttProviderOptions = useMemo(
    () =>
      voice.externalSttProviders.map((p) => ({
        value: p.id,
        label: `${p.name} (${p.transport === 'chat-audio' ? 'Chat Audio' : 'Whisper API'})`
      })),
    [voice.externalSttProviders]
  )

  const textAiProviderOptions = useMemo(
    () =>
      aiProviders.map((p) => ({
        value: p.id,
        label: `${p.name} (${p.model || 'No model'})`
      })),
    [aiProviders]
  )

  const brainCacheKey =
    chained.brainSource === 'active-ai' && selectedTextAi
      ? `ai|${selectedTextAi.id}|${selectedTextAi.baseUrl.replace(/\/+$/, '')}`
      : `custom|${chained.brainBaseUrl.replace(/\/+$/, '')}`

  const effectiveBrainModels = useMemo(() => {
    const cached = brainModelsByKey[brainCacheKey]
    if (cached && cached.length > 0) return cached
    if (chained.brainSource === 'active-ai') {
      return selectedTextAi?.models ?? []
    }
    return []
  }, [brainCacheKey, brainModelsByKey, chained.brainSource, selectedTextAi?.models])

  const brainOverrideOptions = useMemo(() => {
    const base = effectiveBrainModels.map((m) => ({ value: m, label: m }))
    return [
      { value: '', label: `Use provider default (${selectedTextAi?.model || 'none'})` },
      ...base
    ]
  }, [effectiveBrainModels, selectedTextAi?.model])

  const customBrainOptions = useMemo(() => {
    const base = effectiveBrainModels.map((m) => ({ value: m, label: m }))
    if (chained.brainModel && !base.some((m) => m.value === chained.brainModel)) {
      base.unshift({ value: chained.brainModel, label: chained.brainModel })
    }
    return base
  }, [chained.brainModel, effectiveBrainModels])

  const systemVoiceOptions = useMemo(
    () => [
      { value: '', label: 'System default voice' },
      ...systemVoices.map((v) => ({ value: v.name, label: `${v.name} (${v.lang})` }))
    ],
    [systemVoices]
  )

  const ttsCacheKey = `${chained.ttsSource}|${chained.ttsBaseUrl.replace(/\/+$/, '')}`
  const fetchedTtsModels = ttsModelsByKey[ttsCacheKey] ?? []

  const externalTtsModelOptions = useMemo(() => {
    const base =
      fetchedTtsModels.length > 0
        ? fetchedTtsModels.map((m) => ({ value: m, label: m }))
        : chained.ttsBaseUrl.toLowerCase().includes('openrouter.ai')
          ? [{ value: 'openai/gpt-4o-audio-preview', label: 'openai/gpt-4o-audio-preview' }]
          : chained.ttsBaseUrl.toLowerCase().includes('groq.com')
            ? [{ value: 'playai-tts', label: 'playai-tts' }]
            : [...OPENAI_TTS_MODELS]
    if (chained.ttsModel && !base.some((m) => m.value === chained.ttsModel)) {
      base.unshift({ value: chained.ttsModel, label: chained.ttsModel })
    }
    return base
  }, [chained.ttsBaseUrl, chained.ttsModel, fetchedTtsModels])

  const externalTtsVoiceOptions = useMemo(() => {
    const base = [...OPENAI_TTS_VOICES]
    if (chained.ttsVoice && !base.some((v) => v.value === chained.ttsVoice)) {
      base.unshift({ value: chained.ttsVoice, label: chained.ttsVoice })
    }
    return base
  }, [chained.ttsVoice])

  const elevenModelOptions = useMemo(() => {
    const base =
      fetchedTtsModels.length > 0
        ? fetchedTtsModels.map((m) => ({ value: m, label: m }))
        : [...ELEVENLABS_MODELS]
    if (chained.ttsModel && !base.some((m) => m.value === chained.ttsModel)) {
      base.unshift({ value: chained.ttsModel, label: chained.ttsModel })
    }
    return base
  }, [chained.ttsModel, fetchedTtsModels])

  const elevenVoiceOptions = useMemo(() => {
    const list = elevenVoices.map((v) => ({ value: v.id, label: v.name }))
    if (chained.ttsVoice && !list.some((v) => v.value === chained.ttsVoice)) {
      list.unshift({ value: chained.ttsVoice, label: chained.ttsVoice })
    }
    return list
  }, [chained.ttsVoice, elevenVoices])

  // ---- Summaries for Rail Cards ----
  const sttSummary = isSttWindows
    ? 'Windows Speech · Local'
    : activeSttProvider
      ? `${activeSttProvider.name} · ${activeSttProvider.model.split('/').pop()}`
      : 'Select provider'

  const brainModelActive =
    chained.brainSource === 'active-ai'
      ? chained.brainModelOverride?.trim() || selectedTextAi?.model || 'No model'
      : chained.brainModel || 'Select model'
  const brainSummary =
    chained.brainSource === 'active-ai'
      ? `${selectedTextAi?.name || 'Text AI'} · ${brainModelActive.split('/').pop()}`
      : brainModelActive.split('/').pop() || 'Custom Brain'

  const ttsSummary = useMemo(() => {
    if (chained.ttsSource === 'browser') {
      const shortVoice = chained.ttsBrowserVoice
        ? chained.ttsBrowserVoice.replace(/^Microsoft\s+/i, '').split(' - ')[0]
        : 'Default'
      return `System · ${shortVoice}`
    }
    if (chained.ttsSource === 'elevenlabs') {
      const found = elevenVoices.find((v) => v.id === chained.ttsVoice)
      return `ElevenLabs · ${found ? found.name.split(' (')[0] : chained.ttsVoice.slice(0, 8)}`
    }
    return `OpenAI · ${chained.ttsVoice || 'nova'}`
  }, [chained.ttsBrowserVoice, chained.ttsSource, chained.ttsVoice, elevenVoices])

  const shortNativeModel = (activeNative?.model || '').replace(/^models\//, '')

  return [
    {
      id: 'live.studio',
      group: 'live',
      title: 'Live Mode',
      description:
        'Real-time voice calls wired directly into Pano — Native Google Gemini Live or a Chained STT -> Brain -> TTS pipeline.',
      keywords: [
        'live',
        'call',
        'realtime',
        'google',
        'gemini',
        'chained',
        'stt',
        'brain',
        'tts',
        'voice',
        'barge-in',
        'elevenlabs',
        'prompt'
      ],
      inline: false,
      render: () => (
        <div className="stg-live-deck">
          {/* Top 2-card architecture selector */}
          <div className="stg-mode-grid" role="radiogroup" aria-label="Live Mode architecture">
            <button
              type="button"
              role="radio"
              aria-checked={liveMode.mode === 'native'}
              className={`stg-mode-card${liveMode.mode === 'native' ? ' is-selected' : ''}`}
              onClick={() => patchLive({ mode: 'native' })}
            >
              <div className="stg-mode-card-head">
                <span className="stg-mode-icon" aria-hidden>
                  <Radio size={16} strokeWidth={1.9} />
                </span>
                <div className="stg-mode-meta">
                  <span className="stg-mode-title">Native Live</span>
                  <span className={`stg-mode-badge${activeNative?.encryptedApiKey ? ' is-ready' : ''}`}>
                    {activeNative?.encryptedApiKey ? 'Ready' : 'API key needed'}
                  </span>
                </div>
                <span className={`stg-mode-check${liveMode.mode === 'native' ? ' is-on' : ''}`} aria-hidden>
                  {liveMode.mode === 'native' && <Check size={11} strokeWidth={2.8} />}
                </span>
              </div>
              <p className="stg-mode-desc">
                Google Gemini Live · Full-duplex audio stream ({shortNativeModel || 'Select model'})
              </p>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={liveMode.mode === 'chained'}
              className={`stg-mode-card${liveMode.mode === 'chained' ? ' is-selected' : ''}`}
              onClick={() => patchLive({ mode: 'chained' })}
            >
              <div className="stg-mode-card-head">
                <span className="stg-mode-icon" aria-hidden>
                  <Layers size={16} strokeWidth={1.9} />
                </span>
                <div className="stg-mode-meta">
                  <span className="stg-mode-title">Chained Mode</span>
                  <span className={`stg-mode-badge${chainedReadyCount === 3 ? ' is-ready' : ''}`}>
                    {chainedReadyCount === 3 ? '3/3 Ready' : `${chainedReadyCount}/3 Configured`}
                  </span>
                </div>
                <span className={`stg-mode-check${liveMode.mode === 'chained' ? ' is-on' : ''}`} aria-hidden>
                  {liveMode.mode === 'chained' && <Check size={11} strokeWidth={2.8} />}
                </span>
              </div>
              <p className="stg-mode-desc">
                {sttSummary} → {brainSummary} → {ttsSummary}
              </p>
            </button>
          </div>

          {/* Active Engine Configuration */}
          <AnimatePresence mode="wait" initial={false}>
            {liveMode.mode === 'native' && activeNative ? (
              <motion.div
                key="native-engine"
                className="stg-surface-box"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: EASE.out }}
              >
                <div className="stg-editor-hero">
                  <div className="stg-editor-identity">
                    <span className="stg-provider-icon stg-live-icon" aria-hidden>
                      <Radio size={16} strokeWidth={1.9} />
                    </span>
                    <div className="stg-editor-titles">
                      <span className="stg-editor-name">{activeNative.name}</span>
                      <div className="stg-editor-badges">
                        <span className={`stg-chip${activeNative.encryptedApiKey ? ' is-ok' : ''}`}>
                          {activeNative.encryptedApiKey && <KeyRound size={10.5} strokeWidth={2} aria-hidden />}
                          {activeNative.encryptedApiKey ? 'Key stored' : 'No API key'}
                        </span>
                        <span className="stg-chip">Full-Duplex</span>
                        <span className="stg-chip">Pano Tools</span>
                      </div>
                    </div>
                  </div>
                </div>

                <Field
                  label="Google Gemini API key"
                  help={
                    activeNative.encryptedApiKey
                      ? 'Encrypted in the OS keystore. Paste a new key to replace it.'
                      : 'Create a key in Google AI Studio. Stored encrypted in the OS keystore.'
                  }
                >
                  <div className="stg-input-row">
                    <input
                      className="field stg-mono-field"
                      type="password"
                      placeholder={activeNative.encryptedApiKey ? '•••••••••••••••• stored' : 'AIza…'}
                      aria-label="Google Gemini API key"
                      onChange={(e) => {
                        const value = e.target.value
                        if (value) {
                          void window.pano.live
                            .setApiKey({ scope: 'native', providerId: activeNative.id, apiKey: value })
                            .then((updated) => useSettingsStore.setState({ settings: updated }))
                        }
                      }}
                    />
                    {activeNative.encryptedApiKey && (
                      <button
                        type="button"
                        className="stg-refresh-btn"
                        onClick={() =>
                          void window.pano.live
                            .setApiKey({ scope: 'native', providerId: activeNative.id, apiKey: '' })
                            .then((updated) => useSettingsStore.setState({ settings: updated }))
                        }
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </Field>

                <div className="stg-field-grid">
                  <Field label="Live Model">
                    <div className="stg-input-row">
                      <SmartDropdown
                        value={activeNative.model}
                        placeholder="Select model…"
                        options={nativeModelOptions}
                        searchable
                        searchPlaceholder="Search Gemini Live models…"
                        allowCustom
                        loading={nativeLoading}
                        error={nativeError}
                        countLabel={`${nativeModels.length} Gemini Live models`}
                        onChange={(model) => patchNativeProvider(activeNative.id, { model })}
                      />
                      <button
                        type="button"
                        className="stg-refresh-btn"
                        disabled={nativeLoading}
                        onClick={() => void fetchNativeModels(activeNative.id)}
                        title="Refresh live models from Google"
                      >
                        <RefreshCw
                          size={12.5}
                          strokeWidth={2}
                          className={nativeLoading ? 'stg-spin' : ''}
                          aria-hidden
                        />
                        <span>{nativeLoading ? '…' : 'Refresh'}</span>
                      </button>
                    </div>
                  </Field>

                  <Field label="Voice persona">
                    <SmartDropdown
                      value={activeNative.voiceName || 'Aoede'}
                      ariaLabel="Voice persona"
                      options={GEMINI_VOICES}
                      onChange={(voiceName) => patchNativeProvider(activeNative.id, { voiceName })}
                    />
                  </Field>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="chained-engine"
                className="stg-surface-box"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: EASE.out }}
              >
                {/* Interactive 3-Stage Pipeline Rail with live readiness dots */}
                <div className="stg-pipe-rail" role="tablist" aria-label="Chained pipeline stages">
                  {(
                    [
                      {
                        id: 'stt' as const,
                        step: '01',
                        label: 'Speech-to-Text',
                        summary: sttSummary,
                        ready: sttReady,
                        icon: <Mic size={14} strokeWidth={2} />
                      },
                      {
                        id: 'brain' as const,
                        step: '02',
                        label: 'Brain',
                        summary: brainSummary,
                        ready: brainReady,
                        icon: <Brain size={14} strokeWidth={2} />
                      },
                      {
                        id: 'tts' as const,
                        step: '03',
                        label: 'Text-to-Speech',
                        summary: ttsSummary,
                        ready: ttsReady,
                        icon: <Volume2 size={14} strokeWidth={2} />
                      }
                    ]
                  ).map((stage, idx) => {
                    const selected = activeStage === stage.id
                    return (
                      <div key={stage.id} className="stg-pipe-slot">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          className={`stg-pipe-card${selected ? ' is-selected' : ''}`}
                          onClick={() => setActiveStage(stage.id)}
                        >
                          <div className="stg-pipe-card-top">
                            <span className="stg-pipe-icon" aria-hidden>
                              {stage.icon}
                            </span>
                            <span className="stg-pipe-card-right">
                              <span
                                className={`stg-pipe-dot${stage.ready ? ' is-ready' : ' is-missing'}`}
                                title={stage.ready ? 'Ready' : 'Needs configuration'}
                              />
                              <span className="stg-pipe-step">{stage.step}</span>
                            </span>
                          </div>
                          <span className="stg-pipe-label">{stage.label}</span>
                          <span className="stg-pipe-val" title={stage.summary}>
                            {stage.summary}
                          </span>
                          {selected && (
                            <motion.span
                              layoutId="stg-pipe-indicator"
                              className="stg-pipe-bar"
                              transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                            />
                          )}
                        </button>
                        {idx < 2 && <ChevronRight size={14} className="stg-pipe-chevron" aria-hidden />}
                      </div>
                    )
                  })}
                </div>

                {/* Unified Stage Inspector */}
                <div className="stg-pipe-inspector">
                  {/* ============== STAGE 1: STT ============== */}
                  {activeStage === 'stt' && (
                    <div className="stg-pipe-panel">
                      <div className="stg-stage-head">
                        <div className="stg-stage-title-group">
                          <span className="stg-stage-title">01 · Speech-to-Text</span>
                          <span className={`stg-chip${sttReady ? ' is-ok' : ''}`}>
                            {isSttWindows
                              ? 'Local · Free'
                              : sttKeyState === 'stored'
                                ? 'Key stored'
                                : sttKeyState === 'inherited-ai'
                                  ? 'Using AI tab key'
                                  : sttKeyState === 'inherited-live'
                                    ? 'Using Live tab key'
                                    : 'API key needed'}
                          </span>
                        </div>
                        <Segmented
                          label="STT engine"
                          value={isSttWindows ? 'windows' : 'external'}
                          options={[
                            { value: 'external', label: 'External Provider' },
                            { value: 'windows', label: 'Windows Speech' }
                          ]}
                          onChange={(next) => {
                            setSttTestResult('')
                            if (next === 'windows') {
                              patchChained({ sttSource: 'windows' })
                            } else {
                              patchChained({
                                sttSource: 'external',
                                sttProviderId: activeSttProvider?.id || voice.externalSttProviders[0]?.id || ''
                              })
                            }
                          }}
                        />
                      </div>

                      {!isSttWindows && activeSttProvider ? (
                        <>
                          <div className="stg-field-grid">
                            <Field label="STT Provider">
                              <SmartDropdown
                                value={activeSttProvider.id}
                                ariaLabel="STT Provider"
                                options={sttProviderOptions}
                                onChange={(id) => {
                                  setSttError(null)
                                  patchChained({ sttSource: 'external', sttProviderId: id })
                                }}
                              />
                            </Field>

                            <Field label="API key">
                              <div className="stg-input-row">
                                <input
                                  className="field stg-mono-field"
                                  type="password"
                                  placeholder={
                                    sttKeyState === 'stored'
                                      ? '•••••••••••••••• stored'
                                      : sttKeyState === 'inherited-ai'
                                        ? 'Inherited from AI tab (override…)'
                                        : sttKeyState === 'inherited-live'
                                          ? 'Inherited from Live Mode (override…)'
                                          : 'sk-…'
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value
                                    if (value) {
                                      void window.pano.shell
                                        .sttSetApiKey(activeSttProvider.id, value)
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  }}
                                />
                                {activeSttProvider.encryptedApiKey && (
                                  <button
                                    type="button"
                                    className="stg-refresh-btn"
                                    onClick={() =>
                                      void window.pano.shell
                                        .sttSetApiKey(activeSttProvider.id, '')
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </Field>
                          </div>

                          <div className="stg-field-grid">
                            <Field label="STT Model">
                              <div className="stg-input-row">
                                <SmartDropdown
                                  value={activeSttProvider.model}
                                  placeholder="Select model…"
                                  options={sttModelOptions}
                                  searchable
                                  searchPlaceholder="Search or type model ID…"
                                  allowCustom
                                  loading={sttLoading}
                                  error={sttError}
                                  emptyMessage="Press Refresh to browse models, or Enter to use typed ID."
                                  countLabel={
                                    fetchedSttModels.length > 0
                                      ? `${fetchedSttModels.length} ${activeSttProvider.name} models`
                                      : `${activeSttModels.length} starter models (press Refresh for full list)`
                                  }
                                  onChange={(model) => patchSttProvider(activeSttProvider.id, { model })}
                                />
                                <button
                                  type="button"
                                  className="stg-refresh-btn"
                                  disabled={sttLoading}
                                  onClick={() => void fetchSttModels(activeSttProvider)}
                                >
                                  <RefreshCw
                                    size={12.5}
                                    strokeWidth={2}
                                    className={sttLoading ? 'stg-spin' : ''}
                                    aria-hidden
                                  />
                                  <span>{sttLoading ? '…' : 'Refresh'}</span>
                                </button>
                              </div>
                            </Field>

                            <div className="stg-grid-slider">
                              <Slider
                                label="End-of-speech pause (VAD)"
                                value={chained.vadSilenceMs}
                                min={400}
                                max={2200}
                                step={50}
                                format={(v) => `${v} ms`}
                                onChange={(next) => patchChained({ vadSilenceMs: next })}
                              />
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="stg-field-grid">
                          <div className="stg-inherit-card">
                            <span className="stg-list-dot is-on" />
                            <div className="stg-inherit-text">
                              <span className="stg-row-title">Windows Speech Recognition</span>
                              <span className="stg-row-desc">
                                Local dictation — zero API key required. Each recognized phrase triggers the Brain.
                              </span>
                            </div>
                          </div>
                          <div className="stg-grid-slider">
                            <Slider
                              label="End-of-speech pause (VAD)"
                              value={chained.vadSilenceMs}
                              min={400}
                              max={2200}
                              step={50}
                              format={(v) => `${v} ms`}
                              onChange={(next) => patchChained({ vadSilenceMs: next })}
                            />
                          </div>
                        </div>
                      )}

                      <div className="stg-editor-foot">
                        <button
                          type="button"
                          className={`stg-pill-btn${sttRecording ? ' is-recording' : ''}`}
                          disabled={sttTesting}
                          onClick={() => void toggleSttTest()}
                        >
                          {sttRecording ? (
                            <Square size={11.5} fill="currentColor" />
                          ) : (
                            <Mic size={13} strokeWidth={2} />
                          )}
                          <span>
                            {sttTesting
                              ? 'Transcribing…'
                              : sttRecording
                                ? isSttWindows
                                  ? 'Stop'
                                  : 'Stop & transcribe'
                                : 'Test STT'}
                          </span>
                        </button>
                        {sttTestResult && <span className="stg-test-readout">{sttTestResult}</span>}
                      </div>
                    </div>
                  )}

                  {/* ============== STAGE 2: BRAIN ============== */}
                  {activeStage === 'brain' && (
                    <div className="stg-pipe-panel">
                      <div className="stg-stage-head">
                        <div className="stg-stage-title-group">
                          <span className="stg-stage-title">02 · Brain (LLM + Pano Core Tools)</span>
                          <span className={`stg-chip${brainReady ? ' is-ok' : ''}`}>
                            {brainReady ? 'Ready' : 'API key needed'}
                          </span>
                        </div>
                        <Segmented
                          label="Brain source"
                          value={chained.brainSource}
                          options={[
                            { value: 'active-ai', label: 'Text AI Provider' },
                            { value: 'custom', label: 'Custom Provider' }
                          ]}
                          onChange={(next) => {
                            setBrainTestResult('')
                            setBrainError(null)
                            patchChained({ brainSource: next as LiveChainedBrainSource })
                          }}
                        />
                      </div>

                      {chained.brainSource === 'active-ai' ? (
                        <div className="stg-field-grid">
                          <Field label="Text AI Provider">
                            <SmartDropdown
                              value={selectedTextAi?.id || ''}
                              ariaLabel="Text AI Provider"
                              options={textAiProviderOptions}
                              onChange={(id) =>
                                patchChained({ brainProviderId: id, brainModelOverride: '' })
                              }
                            />
                          </Field>

                          <Field
                            label="Model override (optional)"
                            help="Leave blank to use the provider's default model, or pick a faster voice model."
                          >
                            <div className="stg-input-row">
                              <SmartDropdown
                                value={chained.brainModelOverride?.trim() || ''}
                                displayValue={
                                  chained.brainModelOverride?.trim() ||
                                  `Default (${selectedTextAi?.model || 'none'})`
                                }
                                options={brainOverrideOptions}
                                searchable
                                searchPlaceholder="Search or type model ID…"
                                allowCustom
                                loading={brainLoading}
                                error={brainError}
                                countLabel={`${effectiveBrainModels.length} models`}
                                onChange={(model) => patchChained({ brainModelOverride: model })}
                              />
                              <button
                                type="button"
                                className="stg-refresh-btn"
                                disabled={brainLoading}
                                onClick={() => void fetchBrainModels()}
                              >
                                <RefreshCw
                                  size={12.5}
                                  strokeWidth={2}
                                  className={brainLoading ? 'stg-spin' : ''}
                                  aria-hidden
                                />
                                <span>{brainLoading ? '…' : 'Refresh'}</span>
                              </button>
                            </div>
                          </Field>
                        </div>
                      ) : (
                        <>
                          <div className="stg-preset-row" role="group" aria-label="Brain provider preset">
                            {BRAIN_PRESETS.map((preset) => {
                              const active = chained.brainBaseUrl.replace(/\/+$/, '') === preset.baseUrl
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  className={`stg-preset-chip${active ? ' is-active' : ''}`}
                                  onClick={() =>
                                    patchChained({ brainBaseUrl: preset.baseUrl, brainModel: preset.model })
                                  }
                                >
                                  {preset.label}
                                </button>
                              )
                            })}
                          </div>

                          <div className="stg-field-grid">
                            <Field label="Base URL">
                              <input
                                className="field stg-mono-field"
                                placeholder="https://openrouter.ai/api/v1"
                                value={chained.brainBaseUrl}
                                onChange={(e) => patchChained({ brainBaseUrl: e.target.value })}
                              />
                            </Field>
                            <Field label="API key">
                              <div className="stg-input-row">
                                <input
                                  className="field stg-mono-field"
                                  type="password"
                                  placeholder={
                                    chained.brainEncryptedApiKey ? '•••••••••••••••• stored' : 'sk-…'
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value
                                    if (value) {
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-brain', apiKey: value })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  }}
                                />
                                {chained.brainEncryptedApiKey && (
                                  <button
                                    type="button"
                                    className="stg-refresh-btn"
                                    onClick={() =>
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-brain', apiKey: '' })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </Field>
                          </div>

                          <Field label="Brain Model">
                            <div className="stg-input-row">
                              <SmartDropdown
                                value={chained.brainModel}
                                placeholder="Select Brain model…"
                                options={customBrainOptions}
                                searchable
                                searchPlaceholder="Search or type model ID…"
                                allowCustom
                                loading={brainLoading}
                                error={brainError}
                                emptyMessage="Press Refresh to browse models, or Enter to use typed ID."
                                countLabel={`${effectiveBrainModels.length} models`}
                                onChange={(model) => patchChained({ brainModel: model })}
                              />
                              <button
                                type="button"
                                className="stg-refresh-btn"
                                disabled={brainLoading}
                                onClick={() => void fetchBrainModels()}
                              >
                                <RefreshCw
                                  size={12.5}
                                  strokeWidth={2}
                                  className={brainLoading ? 'stg-spin' : ''}
                                  aria-hidden
                                />
                                <span>{brainLoading ? '…' : 'Refresh'}</span>
                              </button>
                            </div>
                          </Field>
                        </>
                      )}

                      <div className="stg-editor-foot">
                        <button
                          type="button"
                          className="stg-pill-btn"
                          disabled={brainTesting || !brainReady}
                          onClick={() => void testBrain()}
                        >
                          <Zap size={13} strokeWidth={2} aria-hidden />
                          <span>{brainTesting ? 'Testing…' : 'Test Brain'}</span>
                        </button>
                        {brainTestResult && <span className="stg-test-readout">{brainTestResult}</span>}
                      </div>
                    </div>
                  )}

                  {/* ============== STAGE 3: TTS ============== */}
                  {activeStage === 'tts' && (
                    <div className="stg-pipe-panel">
                      <div className="stg-stage-head">
                        <div className="stg-stage-title-group">
                          <span className="stg-stage-title">03 · Text-to-Speech</span>
                          <span className={`stg-chip${ttsReady ? ' is-ok' : ''}`}>
                            {chained.ttsSource === 'browser'
                              ? 'Local · Instant'
                              : chained.ttsEncryptedApiKey
                                ? 'Key stored'
                                : ttsKeyInherited
                                  ? 'Using AI tab key'
                                  : ttsIsLocal
                                    ? 'Local endpoint'
                                    : 'API key needed'}
                          </span>
                        </div>
                        <Segmented
                          label="TTS engine"
                          value={chained.ttsSource}
                          options={[
                            { value: 'browser', label: 'System Voice' },
                            { value: 'openai-compat', label: 'External API' },
                            { value: 'elevenlabs', label: 'ElevenLabs' }
                          ]}
                          onChange={(next) => switchTtsEngine(next as LiveChainedTtsSource)}
                        />
                      </div>

                      {chained.ttsSource === 'browser' && (
                        <div className="stg-field-grid">
                          <Field label="System voice">
                            <SmartDropdown
                              value={chained.ttsBrowserVoice || ''}
                              ariaLabel="System voice"
                              options={systemVoiceOptions}
                              searchable={systemVoices.length > 8}
                              searchPlaceholder="Filter system voices…"
                              onChange={(ttsBrowserVoice) => patchChained({ ttsBrowserVoice })}
                            />
                          </Field>

                          <div className="stg-grid-slider">
                            <Slider
                              label="Speaking speed"
                              value={chained.ttsRate}
                              min={0.7}
                              max={1.6}
                              step={0.05}
                              format={(v) => `${v.toFixed(2)}×`}
                              onChange={(next) => patchChained({ ttsRate: next })}
                            />
                          </div>
                        </div>
                      )}

                      {chained.ttsSource === 'openai-compat' && (
                        <>
                          <div className="stg-preset-row" role="group" aria-label="TTS provider preset">
                            {TTS_EXTERNAL_PRESETS.map((preset) => {
                              const active = chained.ttsBaseUrl.replace(/\/+$/, '') === preset.baseUrl
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  className={`stg-preset-chip${active ? ' is-active' : ''}`}
                                  onClick={() => {
                                    setTtsModelsError(null)
                                    patchChained({
                                      ttsBaseUrl: preset.baseUrl,
                                      ttsModel: preset.model,
                                      ttsVoice: preset.voice
                                    })
                                  }}
                                >
                                  {preset.label}
                                </button>
                              )
                            })}
                          </div>

                          <div className="stg-field-grid">
                            <Field label="Base URL">
                              <input
                                className="field stg-mono-field"
                                placeholder="https://api.openai.com/v1"
                                value={chained.ttsBaseUrl}
                                onChange={(e) => patchChained({ ttsBaseUrl: e.target.value })}
                              />
                            </Field>
                            <Field label="API key">
                              <div className="stg-input-row">
                                <input
                                  className="field stg-mono-field"
                                  type="password"
                                  placeholder={
                                    chained.ttsEncryptedApiKey
                                      ? '•••••••••••••••• stored'
                                      : ttsKeyInherited
                                        ? 'Inherited from AI tab (override…)'
                                        : ttsIsLocal
                                          ? 'Optional for local server'
                                          : 'sk-…'
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value
                                    if (value) {
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-tts', apiKey: value })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  }}
                                />
                                {chained.ttsEncryptedApiKey && (
                                  <button
                                    type="button"
                                    className="stg-refresh-btn"
                                    onClick={() =>
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-tts', apiKey: '' })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </Field>
                          </div>

                          <div className="stg-field-grid">
                            <Field label="TTS Model">
                              <div className="stg-input-row">
                                <SmartDropdown
                                  value={chained.ttsModel}
                                  placeholder="Select or type model ID…"
                                  ariaLabel="External TTS Model"
                                  options={externalTtsModelOptions}
                                  searchable
                                  searchPlaceholder="Search or type model ID…"
                                  allowCustom
                                  loading={ttsModelsLoading}
                                  error={ttsModelsError}
                                  emptyMessage="Press Refresh to fetch models, or Enter to use typed ID."
                                  countLabel={
                                    fetchedTtsModels.length > 0
                                      ? `${fetchedTtsModels.length} models (audio first)`
                                      : `${externalTtsModelOptions.length} starter models (press Refresh)`
                                  }
                                  onChange={(ttsModel) => patchChained({ ttsModel })}
                                />
                                <button
                                  type="button"
                                  className="stg-refresh-btn"
                                  disabled={ttsModelsLoading}
                                  onClick={() => void refreshTtsModels()}
                                  title="Refresh models from TTS provider"
                                >
                                  <RefreshCw
                                    size={12.5}
                                    strokeWidth={2}
                                    className={ttsModelsLoading ? 'stg-spin' : ''}
                                    aria-hidden
                                  />
                                  <span>{ttsModelsLoading ? '…' : 'Refresh'}</span>
                                </button>
                              </div>
                            </Field>

                            <Field label="Voice">
                              <SmartDropdown
                                value={chained.ttsVoice}
                                placeholder="Select or type voice…"
                                ariaLabel="External TTS Voice"
                                options={externalTtsVoiceOptions}
                                searchable
                                searchPlaceholder="Search or type voice ID…"
                                allowCustom
                                countLabel={`${externalTtsVoiceOptions.length} voices`}
                                onChange={(ttsVoice) => patchChained({ ttsVoice })}
                              />
                            </Field>
                          </div>

                          <div className="stg-compact-slider">
                            <Slider
                              label="Speaking speed"
                              value={chained.ttsRate}
                              min={0.7}
                              max={1.6}
                              step={0.05}
                              format={(v) => `${v.toFixed(2)}×`}
                              onChange={(next) => patchChained({ ttsRate: next })}
                            />
                          </div>
                        </>
                      )}

                      {chained.ttsSource === 'elevenlabs' && (
                        <>
                          <div className="stg-field-grid">
                            <Field label="ElevenLabs API key">
                              <div className="stg-input-row">
                                <input
                                  className="field stg-mono-field"
                                  type="password"
                                  placeholder={
                                    chained.ttsEncryptedApiKey ? '•••••••••••••••• stored' : 'sk_…'
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value
                                    if (value) {
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-tts', apiKey: value })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  }}
                                />
                                {chained.ttsEncryptedApiKey && (
                                  <button
                                    type="button"
                                    className="stg-refresh-btn"
                                    onClick={() =>
                                      void window.pano.live
                                        .setApiKey({ scope: 'chained-tts', apiKey: '' })
                                        .then((updated) => useSettingsStore.setState({ settings: updated }))
                                    }
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </Field>

                            <Field label="TTS Model">
                              <div className="stg-input-row">
                                <SmartDropdown
                                  value={chained.ttsModel}
                                  placeholder="Select or type model ID…"
                                  ariaLabel="ElevenLabs Model"
                                  options={elevenModelOptions}
                                  searchable
                                  searchPlaceholder="Search or type model ID…"
                                  allowCustom
                                  loading={ttsModelsLoading}
                                  error={ttsModelsError}
                                  countLabel={`${elevenModelOptions.length} models`}
                                  onChange={(ttsModel) => patchChained({ ttsModel })}
                                />
                                <button
                                  type="button"
                                  className="stg-refresh-btn"
                                  disabled={ttsModelsLoading}
                                  onClick={() => void refreshTtsModels()}
                                  title="Refresh models from ElevenLabs"
                                >
                                  <RefreshCw
                                    size={12.5}
                                    strokeWidth={2}
                                    className={ttsModelsLoading ? 'stg-spin' : ''}
                                    aria-hidden
                                  />
                                  <span>{ttsModelsLoading ? '…' : 'Refresh'}</span>
                                </button>
                              </div>
                            </Field>
                          </div>

                          <Field
                            label="Voice"
                            help={ttsVoicesError || 'Click Refresh to load voices from your ElevenLabs account.'}
                          >
                            <div className="stg-input-row">
                              <SmartDropdown
                                value={chained.ttsVoice}
                                ariaLabel="ElevenLabs Voice"
                                options={elevenVoiceOptions}
                                searchable
                                searchPlaceholder="Search ElevenLabs voices…"
                                allowCustom
                                loading={ttsVoicesLoading}
                                error={ttsVoicesError}
                                countLabel={`${elevenVoiceOptions.length} voices`}
                                onChange={(ttsVoice) => patchChained({ ttsVoice })}
                              />
                              <button
                                type="button"
                                className="stg-refresh-btn"
                                disabled={ttsVoicesLoading}
                                onClick={() => void refreshElevenVoices()}
                              >
                                <RefreshCw
                                  size={12.5}
                                  strokeWidth={2}
                                  className={ttsVoicesLoading ? 'stg-spin' : ''}
                                  aria-hidden
                                />
                                <span>{ttsVoicesLoading ? '…' : 'Refresh'}</span>
                              </button>
                            </div>
                          </Field>
                        </>
                      )}

                      <div className="stg-editor-foot">
                        <button
                          type="button"
                          className="stg-pill-btn"
                          disabled={ttsTesting || !ttsReady}
                          onClick={() => void testTts()}
                        >
                          <AudioWaveform size={13.5} strokeWidth={1.9} aria-hidden />
                          <span>{ttsTesting ? 'Testing…' : 'Test voice'}</span>
                        </button>
                        {ttsStatus && <span className="stg-test-readout">{ttsStatus}</span>}
                      </div>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Bottom Behaviour & Optional Instructions */}
          <div className="stg-surface-box stg-live-footer-box">
            <div className="stg-row">
              <div className="stg-row-text">
                <span className="stg-row-title">Barge-in interruption</span>
                <span className="stg-row-desc">
                  Pause Pano’s voice immediately the moment you start speaking.
                </span>
              </div>
              <Switch
                label="Enable barge-in interruption"
                checked={liveMode.bargeIn}
                onChange={(next) => patchLive({ bargeIn: next })}
              />
            </div>

            <div className="stg-live-divider" />

            <Field
              label="Extra voice instructions (optional)"
              help="Pano Live already receives your open terminals, browsers, workspaces, and AI tools automatically."
            >
              <textarea
                className="field stg-live-textarea"
                rows={2}
                placeholder="e.g. Keep answers ultra concise and confirm before closing panes."
                value={liveMode.customInstructions}
                onChange={(e) => patchLive({ customInstructions: e.target.value })}
              />
            </Field>
          </div>
        </div>
      )
    }
  ]
}
