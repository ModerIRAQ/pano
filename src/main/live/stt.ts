/**
 * External Speech-to-Text (STT) client.
 *
 * Supports two wire transports over `net.fetch` (Chromium's OS-trusting stack):
 *  1. `chat-audio` — OpenRouter / OpenAI-compatible `/chat/completions` with
 *     an `input_audio` WAV payload (works with `google/gemini-2.5-flash`,
 *     `openai/gpt-4o-audio-preview`, `mistralai/voxtral-*`, etc.).
 *  2. `transcriptions` — OpenAI / Groq Whisper-compatible `/audio/transcriptions`
 *     multipart upload (`whisper-1`, `whisper-large-v3-turbo`, `gpt-4o-transcribe`).
 */
import { net } from 'electron'
import type { ExternalSttProvider } from '../../shared/types'
import { redact } from '../util/redact'
import {
  isGoogleAiHost,
  isLocalHost,
  isOpenRouterHost,
  MAX_WAV_BASE64_BYTES,
  parseHttpBaseUrl
} from './urlGuard'

const STT_TIMEOUT_MS = 45_000
const MODELS_TIMEOUT_MS = 25_000

export interface SttTranscribeResult {
  ok: boolean
  text: string
  error?: string
}

export async function fetchExternalSttModels(
  baseUrl: string,
  apiKey: string
): Promise<{ models: string[]; error: string | null }> {
  const parsed = parseHttpBaseUrl(baseUrl)
  if (!parsed.ok) return { models: [], error: parsed.error }
  const cleanBase = parsed.baseUrl
  const isOpenRouter = isOpenRouterHost(cleanBase)
  const isLocal = isLocalHost(cleanBase)
  if (!apiKey.trim() && !isOpenRouter && !isLocal) {
    return { models: [], error: 'Enter an API key first.' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      'HTTP-Referer': 'https://pano.local',
      'X-Title': 'Pano'
    }
    if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
    const response = await net.fetch(`${cleanBase}/models`, {
      headers,
      signal: controller.signal
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return {
        models: [],
        error: redact(`HTTP ${response.status}: ${body.slice(0, 200) || response.statusText}`)
      }
    }
    const payload = (await response.json()) as {
      data?: Array<{
        id?: string
        architecture?: { input_modalities?: string[]; modality?: string }
      }>
    }
    const isGoogleCompat = isGoogleAiHost(cleanBase)
    const all = (payload.data ?? [])
      .map((m) => {
        const rawId = typeof m.id === 'string' ? m.id : ''
        const id = isGoogleCompat ? rawId.replace(/^models\//, '') : rawId
        return {
          id,
          audioCapable:
            m.architecture?.input_modalities?.includes('audio') ||
            /audio|whisper|voxtral|gemini-2\.5|gemini-2\.0|gemini-3|transcribe/i.test(id)
        }
      })
      .filter((m) => m.id.length > 0)

    // Sort audio-capable models to the top so users immediately see STT-ready models,
    // while keeping the full catalogue searchable.
    const unique = new Map<string, boolean>()
    for (const item of all) {
      if (!unique.has(item.id) || item.audioCapable) unique.set(item.id, item.audioCapable)
    }
    const sorted = [...unique.entries()]
      .sort((a, b) => {
        if (a[1] !== b[1]) return a[1] ? -1 : 1
        return a[0].localeCompare(b[0])
      })
      .map(([id]) => id)
    return { models: sorted, error: null }
  } catch (err) {
    const message =
      (err as Error).name === 'AbortError'
        ? 'The model list request timed out.'
        : (err as Error).message || 'Could not load models.'
    return { models: [], error: message }
  } finally {
    clearTimeout(timer)
  }
}

export async function transcribeWithExternalStt(
  provider: ExternalSttProvider,
  apiKey: string,
  wavBase64: string,
  signal?: AbortSignal
): Promise<SttTranscribeResult> {
  if (!apiKey.trim()) {
    return { ok: false, text: '', error: `No API key configured for ${provider.name}.` }
  }
  if (!wavBase64) {
    return { ok: false, text: '', error: 'No audio recorded.' }
  }
  if (wavBase64.length > MAX_WAV_BASE64_BYTES) {
    return { ok: false, text: '', error: 'Audio recording exceeds the 25 MB limit.' }
  }

  const parsedBase = parseHttpBaseUrl(provider.baseUrl)
  if (!parsedBase.ok) {
    return { ok: false, text: '', error: parsedBase.error }
  }
  const baseUrl = parsedBase.baseUrl
  const model = provider.model.trim()
  if (!model) {
    return { ok: false, text: '', error: `No model selected for ${provider.name}.` }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    if (provider.transport === 'transcriptions') {
      return await transcribeMultipart(baseUrl, apiKey, model, wavBase64, controller.signal)
    }
    return await transcribeChatAudio(baseUrl, apiKey, model, wavBase64, controller.signal)
  } catch (err) {
    if (signal?.aborted) return { ok: false, text: '', error: 'Cancelled.' }
    const message =
      (err as Error).name === 'AbortError'
        ? 'Transcription timed out.'
        : (err as Error).message || 'Transcription failed.'
    return { ok: false, text: '', error: message }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function transcribeChatAudio(
  baseUrl: string,
  apiKey: string,
  model: string,
  wavBase64: string,
  signal: AbortSignal
): Promise<SttTranscribeResult> {
  const response = await net.fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://pano.local',
      'X-Title': 'Pano'
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 1024,
      messages: [
        {
          role: 'system',
          content:
            'You are a verbatim speech-to-text transcriber. Output ONLY the exact spoken words from the audio with clean punctuation. If the audio is silent or unintelligible, output an empty string. Never add commentary, quotes, or prefixes.'
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe this audio verbatim.' },
            {
              type: 'input_audio',
              input_audio: {
                data: wavBase64,
                format: 'wav'
              }
            }
          ]
        }
      ]
    }),
    signal
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    return { ok: false, text: '', error: extractApiError(response.status, body) }
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>
  }
  const raw = payload.choices?.[0]?.message?.content
  const text =
    typeof raw === 'string'
      ? raw.trim()
      : Array.isArray(raw)
        ? raw.map((part) => part.text ?? '').join('').trim()
        : ''
  return { ok: true, text }
}

async function transcribeMultipart(
  baseUrl: string,
  apiKey: string,
  model: string,
  wavBase64: string,
  signal: AbortSignal
): Promise<SttTranscribeResult> {
  const bytes = Buffer.from(wavBase64, 'base64')
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: 'audio/wav' }), 'speech.wav')
  form.append('model', model)
  form.append('response_format', 'json')

  const response = await net.fetch(`${baseUrl}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: form,
    signal
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    return { ok: false, text: '', error: extractApiError(response.status, body) }
  }

  const payload = (await response.json()) as { text?: string }
  return { ok: true, text: (payload.text ?? '').trim() }
}

function extractApiError(status: number, body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string }
    const msg = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message
    if (msg) return redact(`HTTP ${status}: ${msg.slice(0, 260)}`)
  } catch {
    /* ignore */
  }
  return redact(`HTTP ${status}: ${body.replace(/\s+/g, ' ').trim().slice(0, 200) || 'Request failed'}`)
}
