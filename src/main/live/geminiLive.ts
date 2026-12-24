/**
 * Google Gemini Live (`BidiGenerateContent`) WebSocket client + live model discovery.
 *
 * Runs in the Electron main process so the Google API key stays encrypted in the OS
 * keystore and never reaches the renderer. Every error/log string is key-redacted.
 */
import { net } from 'electron'
import { Log } from '../util/log'
import type { GeminiFunctionDeclaration } from './livePrompt'

export const GEMINI_LIVE_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
export const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
export const GEMINI_DEFAULT_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025'
export const GEMINI_INPUT_MIME = 'audio/pcm;rate=16000'

export const GEMINI_LIVE_VOICES = [
  { value: 'Aoede', label: 'Aoede (Warm & clear)' },
  { value: 'Puck', label: 'Puck (Upbeat & lively)' },
  { value: 'Kore', label: 'Kore (Calm & firm)' },
  { value: 'Charon', label: 'Charon (Deep & informative)' },
  { value: 'Fenrir', label: 'Fenrir (Bold & expressive)' },
  { value: 'Leda', label: 'Leda (Youthful & bright)' },
  { value: 'Orus', label: 'Orus (Steady & grounded)' },
  { value: 'Zephyr', label: 'Zephyr (Light & breezy)' }
] as const

export interface GeminiLiveModelInfo {
  id: string
  displayName: string
}

export function normalizeGeminiModelPath(name: string): string {
  const trimmed = (name || '').trim().replace(/^\/+/, '')
  if (!trimmed) return GEMINI_DEFAULT_MODEL
  return trimmed.startsWith('models/') ? trimmed : `models/${trimmed}`
}

export function redactApiKey(text: string, apiKey: string): string {
  let out = text.replace(/([?&]key=)[^&#\s"'<>]+/gi, '$1[REDACTED]')
  if (apiKey) out = out.split(apiKey).join('[REDACTED]')
  return out
}

/**
 * Queries Google's Generative Language API for models that support
 * `bidiGenerateContent` (Gemini Live full-duplex audio).
 */
export async function fetchGeminiLiveModels(
  apiKey: string
): Promise<{ models: string[]; error: string | null }> {
  if (!apiKey.trim()) return { models: [], error: 'Enter your Google Gemini API key first.' }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await net.fetch(GEMINI_MODELS_URL, {
      headers: {
        'x-goog-api-key': apiKey.trim()
      },
      signal: controller.signal
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      let detail = body.slice(0, 220)
      try {
        const parsed = JSON.parse(body) as { error?: { message?: string } }
        if (parsed.error?.message) detail = parsed.error.message
      } catch {
        /* ignore */
      }
      return {
        models: [],
        error: redactApiKey(`Google API ${response.status}: ${detail || response.statusText}`, apiKey)
      }
    }
    const payload = (await response.json()) as {
      models?: Array<{
        name?: string
        supportedGenerationMethods?: string[]
      }>
    }
    const liveModels = (payload.models ?? [])
      .filter((m) =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.some((method) => method.toLowerCase() === 'bidigeneratecontent')
      )
      .map((m) => m.name ?? '')
      .filter((id) => id.length > 0)

    const unique = [...new Set(liveModels)].sort((a, b) => b.localeCompare(a))
    if (unique.length === 0) {
      return {
        models: [GEMINI_DEFAULT_MODEL],
        error: 'Key verified, but no bidiGenerateContent models were returned; using default.'
      }
    }
    return { models: unique, error: null }
  } catch (err) {
    const message =
      (err as Error).name === 'AbortError'
        ? 'Timed out while listing Google Live models.'
        : redactApiKey((err as Error).message || 'Could not reach Google API.', apiKey)
    return { models: [], error: message }
  } finally {
    clearTimeout(timer)
  }
}

export interface GeminiLiveToolCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface GeminiLiveCallbacks {
  onReady(): void
  onAudioOut(pcm24kBase64: string): void
  onInputTranscript(text: string): void
  onOutputTranscript(text: string): void
  onToolCalls(calls: GeminiLiveToolCall[]): void
  onInterrupted(): void
  onTurnComplete(): void
  onError(message: string): void
  onClose(reason: string): void
}

export interface GeminiLiveOptions {
  apiKey: string
  model: string
  voiceName: string
  systemPrompt: string
  tools: GeminiFunctionDeclaration[]
  bargeIn: boolean
}

export function buildGeminiSetupPayload(opts: GeminiLiveOptions): Record<string, unknown> {
  const setup: Record<string, unknown> = {
    model: normalizeGeminiModelPath(opts.model),
    systemInstruction: {
      parts: [{ text: opts.systemPrompt }]
    },
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: opts.voiceName || 'Aoede'
          }
        }
      }
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        prefixPaddingMs: 200,
        silenceDurationMs: 550
      },
      activityHandling: opts.bargeIn ? 'START_OF_ACTIVITY_INTERRUPTS' : 'NO_INTERRUPTION'
    },
    contextWindowCompression: {
      slidingWindow: {}
    },
    sessionResumption: {}
  }

  if (opts.tools.length > 0) {
    setup.tools = [{ functionDeclarations: opts.tools }]
  }

  return { setup }
}

export class GeminiLiveClient {
  private ws: WebSocket | null = null
  private ready = false
  private closed = false
  private connectTimer: NodeJS.Timeout | null = null

  constructor(
    private options: GeminiLiveOptions,
    private callbacks: GeminiLiveCallbacks
  ) {}

  get isReady(): boolean {
    return this.ready && !this.closed
  }

  connect(): void {
    if (this.ws || this.closed) return
    const key = this.options.apiKey.trim()
    if (!key) {
      this.callbacks.onError('Google Gemini API key is not configured.')
      return
    }

    const url = `${GEMINI_LIVE_WS_URL}?key=${encodeURIComponent(key)}`
    try {
      const ws = new WebSocket(url)
      this.ws = ws

      this.connectTimer = setTimeout(() => {
        if (!this.ready && !this.closed) {
          this.callbacks.onError('Timed out connecting to Google Gemini Live.')
          this.close()
        }
      }, 15_000)

      ws.addEventListener('open', () => {
        if (this.closed) return
        this.sendJson(buildGeminiSetupPayload(this.options))
      })

      ws.addEventListener('message', (event) => {
        if (this.closed) return
        void this.handleMessage(event.data)
      })

      ws.addEventListener('error', () => {
        if (this.closed) return
        this.callbacks.onError('Google Gemini Live WebSocket error. Check your API key, model, and network.')
      })

      ws.addEventListener('close', (event) => {
        this.clearTimer()
        const wasClosed = this.closed
        this.closed = true
        this.ready = false
        this.ws = null
        if (!wasClosed) {
          const reason = redactApiKey(event.reason || `Closed (code ${event.code})`, key)
          this.callbacks.onClose(reason)
        }
      })
    } catch (err) {
      this.clearTimer()
      this.callbacks.onError(redactApiKey((err as Error).message || 'Could not open Live WebSocket.', key))
    }
  }

  sendAudio(pcm16Base64: string): void {
    if (!this.isReady || !pcm16Base64) return
    this.sendJson({
      realtimeInput: {
        audio: {
          mimeType: GEMINI_INPUT_MIME,
          data: pcm16Base64
        }
      }
    })
  }

  sendText(text: string): void {
    if (!this.isReady || !text.trim()) return
    this.sendJson({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
        turnComplete: true
      }
    })
  }

  sendToolResponses(responses: Array<{ id: string; name: string; response: Record<string, unknown> }>): void {
    if (!this.ws || this.closed || responses.length === 0) return
    this.sendJson({
      toolResponse: {
        functionResponses: responses
      }
    })
  }

  close(): void {
    this.clearTimer()
    this.closed = true
    this.ready = false
    const ws = this.ws
    this.ws = null
    if (ws) {
      try {
        ws.close(1000, 'client_stop')
      } catch {
        /* already closed */
      }
    }
  }

  private clearTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    try {
      this.ws.send(JSON.stringify(payload))
    } catch (err) {
      Log.warn('GeminiLive: send failed', redactApiKey(String(err), this.options.apiKey))
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
    let text = ''
    try {
      if (typeof raw === 'string') {
        text = raw
      } else if (raw instanceof Blob) {
        text = await raw.text()
      } else if (raw instanceof ArrayBuffer) {
        text = new TextDecoder('utf-8').decode(raw)
      } else if (ArrayBuffer.isView(raw)) {
        text = new TextDecoder('utf-8').decode(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength))
      } else {
        return
      }
    } catch {
      return
    }

    let frame: Record<string, unknown>
    try {
      frame = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }

    if (frame.error && typeof frame.error === 'object') {
      const errObj = frame.error as { code?: number; status?: string; message?: string }
      const msg = [errObj.code, errObj.status, errObj.message].filter(Boolean).join(' ')
      this.callbacks.onError(redactApiKey(`Gemini Live error: ${msg || 'unknown error'}`, this.options.apiKey))
      return
    }

    if (frame.setupComplete !== undefined) {
      this.clearTimer()
      if (!this.ready) {
        this.ready = true
        this.callbacks.onReady()
      }
      return
    }

    // Tool calls
    const toolCall = frame.toolCall as { functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> } | undefined
    if (toolCall?.functionCalls && toolCall.functionCalls.length > 0) {
      const calls: GeminiLiveToolCall[] = toolCall.functionCalls
        .filter((fc) => typeof fc.name === 'string' && fc.name.length > 0)
        .map((fc, idx) => ({
          id: fc.id || `call_${Date.now()}_${idx}`,
          name: fc.name!,
          args: fc.args && typeof fc.args === 'object' ? fc.args : {}
        }))
      if (calls.length > 0) {
        this.callbacks.onToolCalls(calls)
      }
    }

    // Server content (audio, transcripts, interruption, turn complete)
    const serverContent = frame.serverContent as {
      interrupted?: boolean
      turnComplete?: boolean
      inputTranscription?: { text?: string }
      outputTranscription?: { text?: string }
      modelTurn?: {
        parts?: Array<{
          text?: string
          inlineData?: { mimeType?: string; data?: string }
        }>
      }
    } | undefined

    if (!serverContent) return

    if (serverContent.interrupted) {
      this.callbacks.onInterrupted()
    }

    if (serverContent.inputTranscription?.text) {
      this.callbacks.onInputTranscript(serverContent.inputTranscription.text)
    }

    if (serverContent.outputTranscription?.text) {
      this.callbacks.onOutputTranscript(serverContent.outputTranscription.text)
    }

    const parts = serverContent.modelTurn?.parts ?? []
    for (const part of parts) {
      const mime = part.inlineData?.mimeType ?? ''
      if (mime.startsWith('audio/pcm') && part.inlineData?.data) {
        this.callbacks.onAudioOut(part.inlineData.data)
      }
    }

    if (serverContent.turnComplete) {
      this.callbacks.onTurnComplete()
    }
  }
}
