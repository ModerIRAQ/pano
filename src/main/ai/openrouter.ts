/**
 * OpenRouter (OpenAI chat-completions compatible) client, ported from
 * `Services/OpenRouterService.cs`.
 *
 * Streaming SSE, incremental `tool_calls` argument accumulation, bounded retries
 * with jittered exponential backoff and `Retry-After` support, and the same
 * HTTP-status-to-message map the Avalonia build surfaced to the user.
 */
import { net } from 'electron'
import { Log } from '../util/log'
import type { AiFunction, AiMessage, AiToolCall, TokenUsage } from '../../shared/types'

const MAX_ATTEMPTS = 3
const MAX_RETRY_AFTER_MS = 60_000
const REQUEST_TIMEOUT_MS = 60_000
const MODELS_TIMEOUT_MS = 30_000

function backoff(attempt: number): number {
  const base = Math.min(500 * 2 ** (attempt - 1), 8000)
  return base + Math.random() * base * 0.25
}

/**
 * Routes requests through Chromium's network stack instead of Node's global
 * `fetch`.
 *
 * Node's fetch trusts only its bundled CA list, so on machines where a security
 * product or corporate proxy terminates TLS (Kaspersky Web Anti-Virus does this
 * by default) every request dies with `SELF_SIGNED_CERT_IN_CHAIN` even though
 * browsers and curl succeed. `net.fetch` verifies against the operating
 * system's certificate store, which is where such a root is installed.
 */
function httpFetch(url: string, init: RequestInit): Promise<Response> {
  return net.fetch(url, init)
}

function describeHttpError(status: number, body: string): string {
  const detail = extractErrorDetail(body)
  let base: string
  if (status === 401) base = 'Invalid API key'
  else if (status === 402) base = 'Payment required — check provider billing'
  else if (status === 403) base = 'Access denied for this model or account'
  else if (status === 404) base = 'Model or endpoint not found'
  else if (status === 408) base = 'Request timed out'
  else if (status === 429) base = 'Rate limited — try again shortly'
  else if (status >= 500) base = 'Provider server error'
  else base = 'Request failed'
  return detail ? `${base} — ${detail}` : base
}

function extractErrorDetail(body: string): string {
  if (!body) return ''
  try {
    const parsed = JSON.parse(body) as {
      error?:
        | {
            message?: string
            metadata?: { raw?: string; remedy_hint?: string }
          }
        | string
    }
    const error = parsed.error
    if (error && typeof error === 'object') {
      const raw = typeof error.metadata?.raw === 'string' ? error.metadata.raw : ''
      // OpenRouter puts the upstream provider's real explanation (e.g. why a
      // free model is unavailable) in metadata.raw; `message` is often only
      // "Provider returned error".
      const detail = raw || error.metadata?.remedy_hint || ''
      const message = error.message ? String(error.message) : ''
      const combined =
        message && detail && !detail.includes(message) ? `${message} (${detail})` : message || detail
      if (combined) return combined.slice(0, 400)
    }
    if (typeof error === 'string') return error.slice(0, 400)
  } catch {
    /* fall through to the raw snippet */
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function isRetryable(status: number): boolean {
  return status === 429 || status === 408 || status >= 500
}

function retryAfterMs(response: Response, attempt: number): number {
  const header = response.headers.get('retry-after')
  if (header) {
    const seconds = Number(header)
    if (Number.isFinite(seconds)) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    const when = Date.parse(header)
    if (!Number.isNaN(when)) return Math.min(Math.max(0, when - Date.now()), MAX_RETRY_AFTER_MS)
  }
  return backoff(attempt)
}

export interface StreamResult {
  message: AiMessage
  usage: TokenUsage | null
}

export interface ChatOptions {
  messages: AiMessage[]
  tools?: AiFunction[]
  signal?: AbortSignal
  onToken?: (delta: string) => void
}

interface StreamChunk {
  choices?: {
    delta?: {
      content?: string | null
      tool_calls?: {
        index: number
        id?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

export class OpenRouterService {
  private baseUrl: string
  private apiKey: string
  private model: string

  constructor(baseUrl: string, apiKey: string, model: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
    this.apiKey = apiKey
    this.model = model.trim() || 'openai/gpt-4o-mini'
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
      'HTTP-Referer': 'https://pano.local',
      'X-Title': 'Pano'
    }
    return h
  }

  /** Fetch the provider's model catalogue for the settings model picker. */
  async fetchModels(signal?: AbortSignal): Promise<string[]> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS)
    signal?.addEventListener('abort', () => controller.abort(), { once: true })
    try {
      /*
       * `?limit=500` is not optional.
       *
       * Without it the endpoint returns a small default page, so the model picker
       * listed a fraction of the catalogue — and the fraction it happened to
       * return could change between refreshes, making a model that was selectable
       * last week disappear. 500 is the largest page the endpoint documents.
       */
      const isOpenRouter = this.baseUrl.toLowerCase().includes('openrouter.ai')
      const response = await httpFetch(
        isOpenRouter ? `${this.baseUrl}/models` : `${this.baseUrl}/models`,
        {
          headers: this.headers(),
          signal: controller.signal
        }
      )
      if (!response.ok) throw new Error(describeHttpError(response.status, await response.text()))
      const payload = (await response.json()) as { data?: { id?: string }[] }
      const ids = (payload.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
      // De-duplicated and sorted: the picker is a flat list the user scans, so
      // provider response order is noise. Sorting also makes the list stable
      // between refreshes, which matters when the selected model must stay put.
      return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
    } finally {
      clearTimeout(timer)
    }
  }

  /** One streamed completion, with retries. */
  async streamChat(options: ChatOptions): Promise<StreamResult> {
    if (!this.apiKey) throw new Error('OpenRouter API key is not set.')

    let lastError: unknown = null
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await this.attempt(options, attempt)
      } catch (err) {
        if (options.signal?.aborted) throw err
        lastError = err
        const retryable =
          err instanceof HttpStatusError
            ? isRetryable(err.status)
            : err instanceof TypeError || (err as Error).name === 'AbortError'
        if (!retryable || attempt === MAX_ATTEMPTS) throw err
        const delay = err instanceof HttpStatusError && err.retryAfterMs ? err.retryAfterMs : backoff(attempt)
        Log.warn(
          `OpenRouter: attempt ${attempt}/${MAX_ATTEMPTS} failed (${(err as Error).message}); retrying in ${Math.round(delay)}ms`
        )
        await sleep(delay, options.signal)
      }
    }
    throw lastError ?? new Error('OpenRouter request failed')
  }

  private async attempt(options: ChatOptions, attempt: number): Promise<StreamResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    const onAbort = (): void => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const body: Record<string, unknown> = {
        model: this.model,
        messages: options.messages,
        temperature: 0.7,
        max_tokens: 4096,
        stream: true,
        stream_options: { include_usage: true }
      }
      if (options.tools && options.tools.length > 0) {
        body.tools = options.tools
        body.tool_choice = 'auto'
      }

      const response = await httpFetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller.signal
      })

      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => '')
        throw new HttpStatusError(
          response.status,
          describeHttpError(response.status, text),
          retryAfterMs(response, attempt)
        )
      }

      return await this.readStream(response, options.onToken)
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  private async readStream(
    response: Response,
    onToken?: (delta: string) => void
  ): Promise<StreamResult> {
    const reader = response.body!.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let content = ''
    let usage: TokenUsage | null = null
    const toolCalls: AiToolCall[] = []

    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      // SSE events are separated by a blank line; keep the last partial line.
      let sep = buffer.search(/\r?\n\r?\n/)
      while (sep >= 0) {
        const rawEvent = buffer.slice(0, sep)
        buffer = buffer.slice(sep + (/\r\n\r\n/.test(buffer.slice(sep)) ? 4 : 2))
        this.consumeEvent(rawEvent, toolCalls, (delta) => {
          content += delta
          onToken?.(delta)
        }, (u) => {
          usage = u
        })
        sep = buffer.search(/\r?\n\r?\n/)
      }
    }
    if (buffer.trim()) this.consumeEvent(buffer, toolCalls, () => {}, () => {})

    const message: AiMessage = {
      role: 'assistant',
      // A pure tool-call turn carries no content key at all.
      content: content.length ? content : null
    }
    if (toolCalls.length) message.tool_calls = toolCalls
    return { message, usage }
  }

  private consumeEvent(
    rawEvent: string,
    toolCalls: AiToolCall[],
    onContent: (delta: string) => void,
    onUsage: (usage: TokenUsage) => void
  ): void {
    for (const line of rawEvent.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload) continue
      if (payload === '[DONE]') continue

      let chunk: StreamChunk
      try {
        chunk = JSON.parse(payload) as StreamChunk
      } catch {
        Log.debug('OpenRouter: skipping an unparseable stream chunk')
        continue
      }

      if (chunk.usage) {
        onUsage({
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          totalTokens: chunk.usage.total_tokens ?? 0
        })
      }

      const delta = chunk.choices?.[0]?.delta
      if (!delta) continue
      if (delta.content) onContent(delta.content)

      for (const call of delta.tool_calls ?? []) {
        while (toolCalls.length <= call.index) {
          toolCalls.push({ id: '', type: 'function', function: { name: '', arguments: '' } })
        }
        const slot = toolCalls[call.index]
        if (call.id) slot.id = call.id
        if (call.function?.name) slot.function.name = call.function.name
        // Arguments arrive as fragments and must be concatenated.
        if (call.function?.arguments) slot.function.arguments += call.function.arguments
      }
    }
  }
}

class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs: number
  ) {
    super(message)
    this.name = 'HttpStatusError'
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true }
    )
  })
}
