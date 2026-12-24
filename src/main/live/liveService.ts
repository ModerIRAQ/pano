/**
 * Unified Live Mode coordinator.
 *
 * Orchestrates both:
 *  1. **Native Live** — Google Gemini Live full-duplex WebSocket (16kHz PCM in,
 *     24kHz PCM out, native barge-in, direct tool calls into Pano's core).
 *  2. **Chained Realtime** — STT -> Brain (OpenRouter / OpenAI-compat with full
 *     Pano tool loop) -> TTS (Browser Web Speech, OpenAI-compat, or ElevenLabs).
 *
 * State machine:
 *   idle -> connecting -> connected -> listening <-> working <-> talking -> idle
 */
import { Log } from '../util/log'
import { OpenRouterService } from '../ai/openrouter'
import { describeToolCall } from '../ai/tools'
import type { AgentSnapshot } from '../ai/context'
import type { SettingsService } from '../settings'
import type {
  AiMessage,
  AiToolCall,
  ExternalSttProvider,
  LiveSessionState,
  LiveStatusPayload,
  LiveTranscriptEvent
} from '../../shared/types'
import {
  buildLiveSystemPrompt,
  buildLiveToolDefinitions,
  toGeminiFunctionDeclarations
} from './livePrompt'
import { GeminiLiveClient, type GeminiLiveToolCall } from './geminiLive'
import { transcribeWithExternalStt } from './stt'
import { synthesizeExternalTts } from './tts'
import {
  isGoogleAiHost,
  isOpenRouterHost,
  MAX_LIVE_TEXT_CHARS,
  MAX_PCM_CHUNK_BASE64_BYTES,
  MAX_WAV_BASE64_BYTES,
  parseHttpBaseUrl
} from './urlGuard'

const MAX_CHAINED_TOOL_STEPS = 8
const CHAINED_HISTORY_CAP = 32

export interface LiveServiceDeps {
  settings: SettingsService
  snapshot(): AgentSnapshot
  pluginTools(): { name: string; description: string; parameterSchemaJson: string }[]
  executeTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string>
  logAgent(kind: 'prompt' | 'reply' | 'call' | 'ok' | 'error' | 'info' | 'tokens', text: string): void
  emitState(payload: LiveStatusPayload): void
  emitAudioOut(payload: { format: 'pcm24k' | 'encoded'; audioBase64: string; mimeType?: string }): void
  emitTtsSpeak(payload: { text: string; rate: number; voiceName?: string }): void
  emitInterruptPlayback(): void
  emitTranscript(entry: LiveTranscriptEvent): void
}

export class LiveService {
  private state: LiveSessionState = 'idle'
  private mode: 'native' | 'chained' = 'native'
  private gemini: GeminiLiveClient | null = null
  private connectedTimer: NodeJS.Timeout | null = null
  private chainedAbort: AbortController | null = null
  private chainedHistory: AiMessage[] = []
  private activeToolCount = 0

  constructor(private deps: LiveServiceDeps) {}

  get status(): LiveStatusPayload {
    return { state: this.state, mode: this.mode }
  }

  get isActive(): boolean {
    return this.state !== 'idle' && this.state !== 'error'
  }

  async start(): Promise<{ ok: boolean; mode: 'native' | 'chained'; error?: string }> {
    if (this.isActive) {
      return { ok: true, mode: this.mode }
    }

    const cfg = this.deps.settings.Settings.liveMode
    this.mode = cfg.mode
    this.clearConnectedTimer()

    if (cfg.mode === 'native') {
      return this.startNative()
    }
    return this.startChained()
  }

  stop(): void {
    this.clearConnectedTimer()
    this.activeToolCount = 0
    if (this.gemini) {
      this.gemini.close()
      this.gemini = null
    }
    if (this.chainedAbort) {
      this.chainedAbort.abort()
      this.chainedAbort = null
    }
    this.deps.emitInterruptPlayback()
    this.setState('idle')
  }

  sendAudioChunk(pcm16Base64: string): void {
    if (
      this.mode === 'native' &&
      this.gemini?.isReady &&
      typeof pcm16Base64 === 'string' &&
      pcm16Base64.length > 0 &&
      pcm16Base64.length <= MAX_PCM_CHUNK_BASE64_BYTES
    ) {
      this.gemini.sendAudio(pcm16Base64)
    }
  }

  sendText(text: string): void {
    const clean = (typeof text === 'string' ? text : '').trim().slice(0, MAX_LIVE_TEXT_CHARS)
    if (!clean || !this.isActive) return
    if (this.mode === 'native' && this.gemini?.isReady) {
      this.deps.emitTranscript({ role: 'user', text: clean, isFinal: true, timestamp: Date.now() })
      this.gemini.sendText(clean)
    } else if (this.mode === 'chained') {
      void this.handleChainedTextTurn(clean)
    }
  }

  interrupt(): void {
    this.deps.emitInterruptPlayback()
    if (this.mode === 'chained' && this.chainedAbort) {
      this.chainedAbort.abort()
      this.chainedAbort = null
    }
    if (this.isActive) {
      this.setState('listening')
    }
  }

  notifyPlaybackEnded(): void {
    if (!this.isActive) return
    if (this.state === 'talking' && this.activeToolCount === 0) {
      this.setState('listening')
    }
  }

  // -------------------------------------------------------------------------
  // Native Google Gemini Live
  // -------------------------------------------------------------------------

  private startNative(): { ok: boolean; mode: 'native'; error?: string } {
    const settings = this.deps.settings.Settings
    const cfg = settings.liveMode
    const provider =
      cfg.nativeProviders.find((p) => p.id === cfg.activeNativeProviderId) ?? cfg.nativeProviders[0]

    if (!provider) {
      const msg = 'No Live provider configured. Open Settings -> Live Mode.'
      this.setState('error', { error: msg })
      return { ok: false, mode: 'native', error: msg }
    }

    const apiKey = this.deps.settings.decryptSecret(provider.encryptedApiKey)
    if (!apiKey) {
      const msg = `Add your ${provider.name} API key in Settings -> Live Mode.`
      this.setState('error', { error: msg })
      return { ok: false, mode: 'native', error: msg }
    }

    this.setState('connecting', { detail: `Connecting to ${provider.name}…` })
    this.deps.logAgent('info', `Live Mode: connecting to ${provider.name} (${provider.model})`)

    const tools = toGeminiFunctionDeclarations(buildLiveToolDefinitions(this.deps.pluginTools()))
    const systemPrompt = buildLiveSystemPrompt(this.deps.snapshot(), cfg.customInstructions)

    this.gemini = new GeminiLiveClient(
      {
        apiKey,
        model: provider.model,
        voiceName: provider.voiceName || 'Aoede',
        systemPrompt,
        tools,
        bargeIn: cfg.bargeIn
      },
      {
        onReady: () => {
          this.setState('connected', { detail: `Connected · ${provider.name}` })
          this.deps.logAgent('info', `Live Mode: connected to ${provider.name}`)
          this.connectedTimer = setTimeout(() => {
            if (this.state === 'connected') this.setState('listening')
          }, 750)
        },
        onAudioOut: (pcm24kBase64) => {
          if (this.state !== 'talking') this.setState('talking')
          this.deps.emitAudioOut({ format: 'pcm24k', audioBase64: pcm24kBase64 })
        },
        onInputTranscript: (text) => {
          if (!text.trim()) return
          this.deps.emitTranscript({ role: 'user', text, isFinal: false, timestamp: Date.now() })
        },
        onOutputTranscript: (text) => {
          if (!text.trim()) return
          this.deps.emitTranscript({ role: 'assistant', text, isFinal: false, timestamp: Date.now() })
        },
        onToolCalls: (calls) => {
          void this.handleGeminiToolCalls(calls)
        },
        onInterrupted: () => {
          this.deps.emitInterruptPlayback()
          if (this.activeToolCount === 0) this.setState('listening')
        },
        onTurnComplete: () => {
          if (this.activeToolCount === 0 && this.state !== 'talking') {
            this.setState('listening')
          }
        },
        onError: (message) => {
          Log.warn(`LiveService: ${message}`)
          this.deps.logAgent('error', `Live Mode: ${message}`)
          this.setState('error', { error: message })
        },
        onClose: (reason) => {
          this.gemini = null
          if (this.state !== 'idle' && this.state !== 'error') {
            this.deps.logAgent('info', `Live Mode: disconnected (${reason})`)
            this.setState('idle')
          }
        }
      }
    )

    this.gemini.connect()
    return { ok: true, mode: 'native' }
  }

  private async handleGeminiToolCalls(calls: GeminiLiveToolCall[]): Promise<void> {
    this.activeToolCount += calls.length
    const responses: Array<{ id: string; name: string; response: Record<string, unknown> }> = []

    for (const call of calls) {
      this.setState('working', { detail: `Running ${call.name}…`, toolName: call.name })
      this.deps.emitTranscript({ role: 'tool', text: `${call.name}`, isFinal: true, timestamp: Date.now() })
      this.deps.logAgent('call', `Live -> ${call.name}`)
      try {
        const result = await this.deps.executeTool(call.name, call.args)
        this.deps.logAgent('ok', `Live -> ${call.name}: ${result.slice(0, 160)}`)
        responses.push({
          id: call.id,
          name: call.name,
          response: { result }
        })
      } catch (err) {
        const msg = (err as Error).message || 'Tool execution failed.'
        this.deps.logAgent('error', `Live -> ${call.name}: ${msg}`)
        responses.push({
          id: call.id,
          name: call.name,
          response: { error: msg }
        })
      } finally {
        this.activeToolCount = Math.max(0, this.activeToolCount - 1)
      }
    }

    this.gemini?.sendToolResponses(responses)
  }

  // -------------------------------------------------------------------------
  // Chained Realtime (STT -> Brain -> TTS)
  // -------------------------------------------------------------------------

  private startChained(): { ok: boolean; mode: 'chained'; error?: string } {
    const brain = this.resolveBrainService()
    if (!brain.service) {
      const msg = brain.error || 'Configure a Brain model in Settings -> Live Mode or AI.'
      this.setState('error', { error: msg })
      return { ok: false, mode: 'chained', error: msg }
    }

    const cfg = this.deps.settings.Settings.liveMode.chained
    if (cfg.sttSource === 'external' || (cfg.sttSource === 'voice-setting' && this.deps.settings.Settings.voice.sttMode === 'external')) {
      const stt = this.resolveChainedSttProvider()
      if (!stt.provider || !stt.apiKey) {
        const msg = stt.error || 'Configure an External STT provider & API key in Settings -> Voice AI.'
        this.setState('error', { error: msg })
        return { ok: false, mode: 'chained', error: msg }
      }
    }

    this.chainedHistory = []
    this.setState('connecting', { detail: 'Starting Chained Live pipeline…' })
    this.deps.logAgent('info', 'Live Mode (Chained): pipeline ready')

    // Brief tactile connection beat before transitioning to connected -> listening.
    this.connectedTimer = setTimeout(() => {
      if (this.state !== 'connecting') return
      this.setState('connected', { detail: 'Connected · Chained Pipeline' })
      this.connectedTimer = setTimeout(() => {
        if (this.state === 'connected') this.setState('listening')
      }, 650)
    }, 280)

    return { ok: true, mode: 'chained' }
  }

  async handleChainedAudioTurn(wavBase64: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.isActive || this.mode !== 'chained') return { ok: false, error: 'Chained Live is not active.' }
    if (typeof wavBase64 !== 'string' || wavBase64.length > MAX_WAV_BASE64_BYTES) {
      return { ok: false, error: 'Audio payload exceeds size limit.' }
    }

    // Cancel any previous in-flight turn on barge-in.
    if (this.chainedAbort) {
      this.chainedAbort.abort()
      this.deps.emitInterruptPlayback()
    }
    const controller = new AbortController()
    this.chainedAbort = controller

    const stt = this.resolveChainedSttProvider()
    if (!stt.provider || !stt.apiKey) {
      const msg = stt.error || 'External STT is not configured.'
      this.setState('error', { error: msg })
      return { ok: false, error: msg }
    }

    this.setState('working', { detail: `Transcribing (${stt.provider.name})…` })
    const transcribed = await transcribeWithExternalStt(stt.provider, stt.apiKey, wavBase64, controller.signal)
    if (controller.signal.aborted) return { ok: false, error: 'Interrupted.' }

    if (!transcribed.ok) {
      this.deps.logAgent('error', `Live STT: ${transcribed.error}`)
      this.setState('listening')
      return { ok: false, error: transcribed.error }
    }

    const spokenText = transcribed.text.trim()
    if (!spokenText) {
      this.setState('listening')
      return { ok: true }
    }

    return this.runChainedBrainAndTts(spokenText, controller)
  }

  async handleChainedTextTurn(text: string): Promise<{ ok: boolean; error?: string }> {
    const clean = (typeof text === 'string' ? text : '').trim().slice(0, MAX_LIVE_TEXT_CHARS)
    if (!clean || !this.isActive || this.mode !== 'chained') return { ok: false }
    if (this.chainedAbort) {
      this.chainedAbort.abort()
      this.deps.emitInterruptPlayback()
    }
    const controller = new AbortController()
    this.chainedAbort = controller
    return this.runChainedBrainAndTts(clean, controller)
  }

  private async runChainedBrainAndTts(
    userText: string,
    controller: AbortController
  ): Promise<{ ok: boolean; error?: string }> {
    const signal = controller.signal
    this.deps.emitTranscript({ role: 'user', text: userText, isFinal: true, timestamp: Date.now() })
    this.deps.logAgent('prompt', `Live: ${userText.slice(0, 140)}`)

    const brain = this.resolveBrainService()
    if (!brain.service) {
      this.setState('error', { error: brain.error || 'Brain provider is not configured.' })
      return { ok: false, error: brain.error }
    }

    const tools = buildLiveToolDefinitions(this.deps.pluginTools())
    const systemPrompt = buildLiveSystemPrompt(
      this.deps.snapshot(),
      this.deps.settings.Settings.liveMode.customInstructions
    )

    const userMsg: AiMessage = { role: 'user', content: userText }
    const messages: AiMessage[] = [
      { role: 'system', content: systemPrompt },
      ...this.chainedHistory,
      userMsg
    ]
    this.chainedHistory.push(userMsg)

    let finalReply = ''

    try {
      for (let step = 0; step < MAX_CHAINED_TOOL_STEPS; step++) {
        if (signal.aborted) return { ok: false, error: 'Interrupted.' }
        this.setState('working', { detail: step === 0 ? 'Thinking…' : 'Reviewing result…' })

        const stream = await brain.service.streamChat({
          messages,
          tools,
          signal
        })

        const replyMsg = stream.message
        messages.push(replyMsg)
        this.chainedHistory.push(replyMsg)

        if (replyMsg.content?.trim()) {
          finalReply = replyMsg.content.trim()
        }

        const calls: AiToolCall[] = replyMsg.tool_calls ?? []
        if (calls.length === 0) break

        for (const call of calls) {
          if (signal.aborted) return { ok: false, error: 'Interrupted.' }
          const label = describeToolCall(call)
          this.setState('working', { detail: `Running ${label}…`, toolName: call.function.name })
          this.deps.emitTranscript({ role: 'tool', text: label, isFinal: true, timestamp: Date.now() })
          this.deps.logAgent('call', `Live -> ${label}`)

          let parsedArgs: Record<string, unknown> = {}
          try {
            parsedArgs = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
          } catch {
            parsedArgs = {}
          }

          let output: string
          try {
            output = await this.deps.executeTool(call.function.name, parsedArgs, signal)
            this.deps.logAgent('ok', `Live -> ${call.function.name}: ${output.slice(0, 160)}`)
          } catch (err) {
            output = `Error: ${(err as Error).message}`
            this.deps.logAgent('error', `Live -> ${call.function.name}: ${output}`)
          }

          messages.push({ role: 'tool', tool_call_id: call.id, content: output })
        }
      }

      if (this.chainedHistory.length > CHAINED_HISTORY_CAP) {
        this.chainedHistory = this.chainedHistory.slice(-CHAINED_HISTORY_CAP)
      }

      if (signal.aborted) return { ok: false, error: 'Interrupted.' }

      if (!finalReply) {
        this.setState('listening')
        return { ok: true }
      }

      this.deps.emitTranscript({ role: 'assistant', text: finalReply, isFinal: true, timestamp: Date.now() })
      this.deps.logAgent('reply', `Live: ${finalReply.slice(0, 160)}`)

      // Synthesize speech
      const chainedCfg = this.deps.settings.Settings.liveMode.chained
      this.setState('talking', { detail: 'Speaking…' })

      if (chainedCfg.ttsSource === 'browser') {
        this.deps.emitTtsSpeak({
          text: finalReply,
          rate: chainedCfg.ttsRate || 1.05,
          voiceName: chainedCfg.ttsBrowserVoice || undefined
        })
        return { ok: true }
      }

      let ttsKey = this.deps.settings.decryptSecret(chainedCfg.ttsEncryptedApiKey)
      if (!ttsKey && isOpenRouterHost(chainedCfg.ttsBaseUrl)) {
        const orProvider = this.deps.settings.Settings.aiProviders.find(
          (p) => p.encryptedApiKey && isOpenRouterHost(p.baseUrl)
        )
        if (orProvider) ttsKey = this.deps.settings.apiKeyFor(orProvider)
      }
      const ttsResult = await synthesizeExternalTts(chainedCfg, ttsKey, finalReply, signal)
      if (signal.aborted) return { ok: false, error: 'Interrupted.' }

      if (!ttsResult.ok || !ttsResult.audioBase64) {
        Log.warn(`Live TTS fallback to browser voice: ${ttsResult.error}`)
        this.deps.emitTtsSpeak({
          text: finalReply,
          rate: chainedCfg.ttsRate || 1.05,
          voiceName: chainedCfg.ttsBrowserVoice || undefined
        })
        return { ok: true }
      }

      this.deps.emitAudioOut({
        format: 'encoded',
        audioBase64: ttsResult.audioBase64,
        mimeType: ttsResult.mimeType
      })
      return { ok: true }
    } catch (err) {
      if (signal.aborted) return { ok: false, error: 'Interrupted.' }
      const msg = (err as Error).message || 'Live Brain request failed.'
      Log.warn('LiveService (Chained): turn failed', err)
      this.deps.logAgent('error', `Live Brain: ${msg}`)
      this.setState('listening')
      return { ok: false, error: msg }
    } finally {
      if (this.chainedAbort === controller) {
        this.chainedAbort = null
      }
    }
  }

  resolveBrainService(): { service: OpenRouterService | null; error?: string } {
    const settings = this.deps.settings.Settings
    const chained = settings.liveMode.chained
    if (chained.brainSource === 'custom') {
      const key = this.deps.settings.decryptSecret(chained.brainEncryptedApiKey)
      if (!key) return { service: null, error: 'Add a Brain API key in Settings -> Live Mode.' }
      const parsed = parseHttpBaseUrl(chained.brainBaseUrl || 'https://openrouter.ai/api/v1')
      if (!parsed.ok) return { service: null, error: parsed.error }
      return {
        service: new OpenRouterService(
          parsed.baseUrl,
          key,
          chained.brainModel || 'openai/gpt-4o-mini'
        )
      }
    }

    const picked = chained.brainProviderId
      ? settings.aiProviders.find((p) => p.id === chained.brainProviderId)
      : null
    const active =
      picked ??
      settings.aiProviders.find((p) => p.isEnabled && p.encryptedApiKey) ??
      settings.aiProviders.find((p) => p.encryptedApiKey)
    if (!active) {
      return { service: null, error: 'Add an AI provider API key in Settings -> AI (or choose Custom Brain in Live Mode).' }
    }
    const key = this.deps.settings.apiKeyFor(active)
    if (!key) return { service: null, error: `Selected AI provider (${active.name}) has no API key.` }
    const model = chained.brainModelOverride?.trim() || active.model
    return { service: new OpenRouterService(active.baseUrl, key, model) }
  }

  resolveChainedSttProvider(): { provider: ExternalSttProvider | null; apiKey: string; error?: string } {
    const settings = this.deps.settings.Settings
    const chained = settings.liveMode.chained
    const providers = settings.voice.externalSttProviders
    const targetId =
      chained.sttSource === 'external' && chained.sttProviderId
        ? chained.sttProviderId
        : settings.voice.activeExternalSttProviderId
    const provider = providers.find((p) => p.id === targetId) ?? providers[0] ?? null
    if (!provider) return { provider: null, apiKey: '', error: 'No External STT provider configured.' }
    let apiKey = this.deps.settings.decryptSecret(provider.encryptedApiKey)
    // Same-host convenience fallback: strict parsed HTTPS hostname match only.
    if (!apiKey && isOpenRouterHost(provider.baseUrl)) {
      const orProvider = settings.aiProviders.find(
        (p) => p.encryptedApiKey && isOpenRouterHost(p.baseUrl)
      )
      if (orProvider) apiKey = this.deps.settings.apiKeyFor(orProvider)
    } else if (!apiKey && isGoogleAiHost(provider.baseUrl)) {
      const googleLive = settings.liveMode.nativeProviders.find(
        (p) => p.providerType === 'google' && p.encryptedApiKey
      )
      if (googleLive) apiKey = this.deps.settings.decryptSecret(googleLive.encryptedApiKey)
    }
    if (!apiKey) return { provider, apiKey: '', error: `No API key configured for ${provider.name}.` }
    return { provider, apiKey }
  }

  private setState(
    next: LiveSessionState,
    extra?: { detail?: string; toolName?: string; error?: string }
  ): void {
    this.state = next
    this.deps.emitState({
      state: next,
      mode: this.mode,
      ...extra
    })
  }

  private clearConnectedTimer(): void {
    if (this.connectedTimer) {
      clearTimeout(this.connectedTimer)
      this.connectedTimer = null
    }
  }

  dispose(): void {
    this.stop()
  }
}
