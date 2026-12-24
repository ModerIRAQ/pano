/**
 * External Text-to-Speech (TTS) synthesis for Live Mode (Chained pipeline).
 *
 * Supports:
 *  - `openai-compat`: POST `{baseUrl}/audio/speech` (OpenAI, Kokoro, local servers)
 *  - `elevenlabs`: POST `https://api.elevenlabs.io/v1/text-to-speech/{voiceId}`
 *
 * Returns base64 audio + mimeType so the renderer can decode and play it via Web Audio
 * with instant barge-in cancellation. (`browser` TTS runs directly in the renderer via
 * `window.speechSynthesis` with zero API key needed.)
 */
import { net } from 'electron'
import type { LiveChainedConfig } from '../../shared/types'
import { redact } from '../util/redact'
import { isLocalHost, isOpenRouterHost, parseHttpBaseUrl } from './urlGuard'

const TTS_TIMEOUT_MS = 35_000

export interface TtsSynthesisResult {
  ok: boolean
  audioBase64?: string
  mimeType?: string
  error?: string
}

export interface TtsVoiceOption {
  id: string
  name: string
}

export async function fetchExternalTtsModels(
  config: LiveChainedConfig,
  apiKey: string
): Promise<{ models: string[]; error: string | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    if (config.ttsSource === 'elevenlabs') {
      if (!apiKey.trim()) return { models: [], error: 'Enter your ElevenLabs API key first.' }
      const parsed = parseHttpBaseUrl(config.ttsBaseUrl || 'https://api.elevenlabs.io/v1')
      if (!parsed.ok) return { models: [], error: parsed.error }
      const base = parsed.baseUrl
      const response = await net.fetch(`${base}/models`, {
        headers: { 'xi-api-key': apiKey.trim() },
        signal: controller.signal
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        return { models: [], error: redact(`ElevenLabs HTTP ${response.status}: ${body.slice(0, 180)}`) }
      }
      const payload = (await response.json()) as Array<{
        model_id?: string
        can_do_text_to_speech?: boolean
      }>
      const ids = (Array.isArray(payload) ? payload : [])
        .filter((m) => typeof m.model_id === 'string' && m.model_id.length > 0 && m.can_do_text_to_speech !== false)
        .map((m) => m.model_id!)
      return { models: [...new Set(ids)], error: null }
    }

    const parsed = parseHttpBaseUrl(config.ttsBaseUrl || 'https://api.openai.com/v1')
    if (!parsed.ok) return { models: [], error: parsed.error }
    const base = parsed.baseUrl
    const isOpenRouter = isOpenRouterHost(base)
    const isLocal = isLocalHost(base)
    if (!apiKey.trim() && !isOpenRouter && !isLocal) {
      return { models: [], error: 'Enter an API key first.' }
    }
    const headers: Record<string, string> = {
      'HTTP-Referer': 'https://pano.local',
      'X-Title': 'Pano'
    }
    if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
    const response = await net.fetch(`${base}/models`, { headers, signal: controller.signal })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { models: [], error: redact(`HTTP ${response.status}: ${body.slice(0, 180) || response.statusText}`) }
    }
    const payload = (await response.json()) as {
      data?: Array<{
        id?: string
        architecture?: { output_modalities?: string[] }
      }>
    }
    const all = (payload.data ?? [])
      .map((m) => ({
        id: typeof m.id === 'string' ? m.id : '',
        ttsCapable:
          m.architecture?.output_modalities?.includes('audio') ||
          /tts|speech|kokoro|playai|orpheus|audio-preview|voice/i.test(m.id ?? '')
      }))
      .filter((m) => m.id.length > 0)

    const unique = new Map<string, boolean>()
    for (const item of all) {
      if (!unique.has(item.id) || item.ttsCapable) unique.set(item.id, item.ttsCapable)
    }
    const sorted = [...unique.entries()]
      .sort((a, b) => {
        if (a[1] !== b[1]) return a[1] ? -1 : 1
        return a[0].localeCompare(b[0])
      })
      .map(([id]) => id)
    return { models: sorted, error: null }
  } catch (err) {
    return {
      models: [],
      error: (err as Error).name === 'AbortError' ? 'Timed out fetching TTS models.' : (err as Error).message
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchElevenLabsVoices(
  baseUrl: string,
  apiKey: string
): Promise<{ voices: TtsVoiceOption[]; error: string | null }> {
  if (!apiKey.trim()) return { voices: [], error: 'Enter your ElevenLabs API key first.' }
  const parsed = parseHttpBaseUrl(baseUrl || 'https://api.elevenlabs.io/v1')
  if (!parsed.ok) return { voices: [], error: parsed.error }
  const base = parsed.baseUrl
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await net.fetch(`${base}/voices`, {
      headers: { 'xi-api-key': apiKey.trim() },
      signal: controller.signal
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { voices: [], error: redact(`ElevenLabs HTTP ${response.status}: ${body.slice(0, 180)}`) }
    }
    const payload = (await response.json()) as {
      voices?: Array<{ voice_id?: string; name?: string; category?: string }>
    }
    const voices = (payload.voices ?? [])
      .filter((v) => typeof v.voice_id === 'string' && v.voice_id.length > 0)
      .map((v) => ({
        id: v.voice_id!,
        name: v.category ? `${v.name || v.voice_id} (${v.category})` : v.name || v.voice_id!
      }))
    return { voices, error: null }
  } catch (err) {
    return {
      voices: [],
      error: (err as Error).name === 'AbortError' ? 'Timed out fetching voices.' : (err as Error).message
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function synthesizeExternalTts(
  config: LiveChainedConfig,
  apiKey: string,
  text: string,
  signal?: AbortSignal
): Promise<TtsSynthesisResult> {
  const clean = text.trim().slice(0, 8_000)
  if (!clean) return { ok: false, error: 'Empty text.' }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TTS_TIMEOUT_MS)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })

  try {
    if (config.ttsSource === 'elevenlabs') {
      if (!apiKey.trim()) return { ok: false, error: 'ElevenLabs API key is not configured.' }
      const voiceId = config.ttsVoice.trim() || '21m00Tcm4TlvDq8ikWAM'
      const parsed = parseHttpBaseUrl(config.ttsBaseUrl || 'https://api.elevenlabs.io/v1')
      if (!parsed.ok) return { ok: false, error: parsed.error }
      const base = parsed.baseUrl
      const response = await net.fetch(`${base}/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': apiKey,
          Accept: 'audio/mpeg'
        },
        body: JSON.stringify({
          text: clean,
          model_id: config.ttsModel.trim() || 'eleven_flash_v2_5',
          voice_settings: { stability: 0.5, similarity_boost: 0.75 }
        }),
        signal: controller.signal
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        return { ok: false, error: redact(`ElevenLabs HTTP ${response.status}: ${body.slice(0, 200)}`) }
      }
      const buf = Buffer.from(await response.arrayBuffer())
      return { ok: true, audioBase64: buf.toString('base64'), mimeType: 'audio/mpeg' }
    }

    // OpenRouter audio-output chat completions (e.g. openai/gpt-4o-audio-preview)
    const parsed = parseHttpBaseUrl(config.ttsBaseUrl || 'https://api.openai.com/v1')
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const base = parsed.baseUrl
    if (isOpenRouterHost(base)) {
      if (!apiKey.trim()) return { ok: false, error: 'OpenRouter API key is not configured.' }
      const response = await net.fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
          'HTTP-Referer': 'https://pano.local',
          'X-Title': 'Pano'
        },
        body: JSON.stringify({
          model: config.ttsModel.trim() || 'openai/gpt-4o-audio-preview',
          modalities: ['text', 'audio'],
          audio: {
            voice: config.ttsVoice.trim() || 'nova',
            format: 'mp3'
          },
          messages: [
            {
              role: 'system',
              content: 'Read the user text aloud verbatim with natural speech intonation. Do not add extra words.'
            },
            { role: 'user', content: clean }
          ]
        }),
        signal: controller.signal
      })
      if (!response.ok) {
        const body = await response.text().catch(() => '')
        return { ok: false, error: redact(`OpenRouter TTS HTTP ${response.status}: ${body.slice(0, 200)}`) }
      }
      const payload = (await response.json()) as {
        choices?: Array<{ message?: { audio?: { data?: string } } }>
      }
      const audioData = payload.choices?.[0]?.message?.audio?.data
      if (!audioData) {
        return { ok: false, error: 'Selected OpenRouter model did not return audio data.' }
      }
      return { ok: true, audioBase64: audioData, mimeType: 'audio/mpeg' }
    }

    // OpenAI-compatible `/audio/speech` (OpenAI, Groq PlayAI, Kokoro, Speaches, custom)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    }
    if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey}`
    const response = await net.fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.ttsModel.trim() || 'tts-1',
        voice: config.ttsVoice.trim() || 'nova',
        input: clean,
        speed: config.ttsRate || 1.0,
        response_format: 'mp3'
      }),
      signal: controller.signal
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { ok: false, error: redact(`TTS HTTP ${response.status}: ${body.slice(0, 200)}`) }
    }
    const buf = Buffer.from(await response.arrayBuffer())
    return { ok: true, audioBase64: buf.toString('base64'), mimeType: 'audio/mpeg' }
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: 'Cancelled.' }
    return {
      ok: false,
      error: (err as Error).name === 'AbortError' ? 'TTS request timed out.' : (err as Error).message
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
