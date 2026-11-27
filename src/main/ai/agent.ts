/**
 * The agent loop, ported from `MainViewModel.RunAgentAsync`.
 *
 * Preserved behaviours that matter:
 *
 *  - The system prompt and the tool list are built **once per user turn**, not
 *    refreshed between steps, even though panes come and go mid-loop.
 *  - Tool results are appended as `role: "tool"` messages for the request but
 *    are never written to the persisted transcript, so secrets echoed by a
 *    command cannot end up on disk.
 *  - Multiple tool calls in one assistant turn run sequentially.
 *  - Cancellation surfaces as "Cancelled." and the AI error path as
 *    "AI error: ..."; both linger briefly so the user can read them, then clear.
 */
import { Log } from '../util/log'
import { buildSystemPrompt, buildToolDefinitions, describeToolCall } from './tools'
import type { AgentContextProvider, ToolExecutor } from './context'
import type { AiMessage, AiToolCall, TokenUsage } from '../../shared/types'

export const MAX_AGENT_STEPS = 10
export const CONVERSATION_HISTORY_CAP = 100
export const AGENT_LOG_CAP = 500

export interface AgentRunCallbacks {
  onStatus(text: string): void
  onBusy(busy: boolean): void
  onLog(kind: 'prompt' | 'reply' | 'call' | 'ok' | 'error' | 'info' | 'tokens', text: string): void
  onUsage(usage: TokenUsage): void
  onStep(step: { index: number; total: number; tool: string; result: string }): void
  /** Cumulative assistant text for the step that is currently streaming. */
  onStream?(text: string): void
}

export class Agent {
  private controller: AbortController | null = null
  private transcript = new Map<string, AiMessage[]>()

  constructor(
    private context: AgentContextProvider,
    private executeTool: ToolExecutor
  ) {}

  get isRunning(): boolean {
    return this.controller !== null
  }

  cancel(): void {
    this.controller?.abort()
  }

  /** Persisted per-workspace transcripts, reloaded at startup. */
  get conversations(): Record<string, AiMessage[]> {
    return Object.fromEntries(this.transcript)
  }

  loadConversations(state: Record<string, AiMessage[]>): void {
    this.transcript = new Map(Object.entries(state ?? {}))
  }

  /**
   * @returns true when the run completed normally, false when it was cancelled
   *          or aborted by an error.
   */
  async run(prompt: string, callbacks: AgentRunCallbacks): Promise<boolean> {
    const workspaceUid = this.context.activeWorkspaceUid()
    const transcript = this.transcript.get(workspaceUid) ?? []

    const service = this.context.service()
    if (!service) {
      callbacks.onStatus(
        'I received: ' + prompt + '\n\nAdd an OpenRouter API key in Settings to get AI responses.'
      )
      callbacks.onBusy(false)
      return true
    }

    const tools = buildToolDefinitions(this.context.pluginTools())
    const system = buildSystemPrompt(this.context.snapshot())

    const messages: AiMessage[] = [
      { role: 'system', content: system },
      ...transcript,
      { role: 'user', content: prompt }
    ]
    transcript.push(messages[messages.length - 1])

    this.controller = new AbortController()
    const signal = this.controller.signal

    callbacks.onBusy(true)
    callbacks.onStatus(`> ${prompt}`)
    callbacks.onLog('prompt', truncate(prompt, 160))

    try {
      for (let i = 0; i < MAX_AGENT_STEPS; i++) {
        throwIfAborted(signal)
        callbacks.onStatus('Thinking…')
        /*
         * Each step is a fresh assistant message. Resetting the cumulative
         * stream keeps a tool step from appending its answer to the previous
         * one in the capsule.
         */
        let streamed = ''
        callbacks.onStream?.('')

        let response: AiMessage
        try {
          const stream = await service.streamChat({
            messages,
            tools,
            signal,
            onToken: (delta) => {
              streamed += delta
              callbacks.onStream?.(streamed)
            }
          })
          response = stream.message
          if (stream.usage && stream.usage.totalTokens > 0) {
            callbacks.onUsage(stream.usage)
            callbacks.onLog(
              'tokens',
              `${stream.usage.promptTokens}+${stream.usage.completionTokens}=${stream.usage.totalTokens}`
            )
          }
        } catch (err) {
          if (signal.aborted) throw err
          const message = (err as Error).message
          callbacks.onStatus(`AI error: ${message}`)
          callbacks.onLog('error', message)
          Log.error('Agent: AI service call failed', err)
          await linger(2000)
          return false
        }

        messages.push(response)
        transcript.push(response)

        if (response.content?.trim()) {
          callbacks.onStatus(response.content)
          callbacks.onLog('reply', truncate(response.content, 160))
        }

        const calls = response.tool_calls ?? []
        if (calls.length === 0) {
          callbacks.onLog('info', 'loop completed (no further tool calls)')
          return true
        }

        for (const call of calls) {
          throwIfAborted(signal)
          callbacks.onStatus(`[${i + 1}/${MAX_AGENT_STEPS}] ${call.function.name}…`)
          callbacks.onLog('call', describeToolCall(call))

          const result = await this.safeExecute(call, signal)
          callbacks.onStatus(
            `[${i + 1}/${MAX_AGENT_STEPS}] ${call.function.name}: ${truncate(result, 120)}`
          )
          callbacks.onLog('ok', `${call.function.name}: ${truncate(trimForLog(result), 200)}`)
          callbacks.onStep({
            index: i + 1,
            total: MAX_AGENT_STEPS,
            tool: call.function.name,
            result
          })

          // Deliberately *not* appended to `transcript`: tool output can contain
          // credentials, and this map is persisted to disk.
          messages.push({ role: 'tool', tool_call_id: call.id, content: result })
        }

        if (i === MAX_AGENT_STEPS - 1) {
          callbacks.onStatus(
            'Reached the step limit — stopping here. Ask me to continue if needed.'
          )
          Log.warn('Agent: reached step limit; aborting to avoid a runaway loop')
          await linger(2500)
        }
      }
      return true
    } catch (err) {
      // An aborted signal means the *user* cancelled, whatever shape the
      // transport's teardown error happened to take. Only classify it as a
      // failure when nobody asked us to stop.
      if (signal.aborted || isAbort(err)) {
        callbacks.onStatus('Cancelled.')
        callbacks.onLog('info', 'cancelled by user')
        await linger(1200)
      } else {
        const message = (err as Error).message
        callbacks.onStatus(`Agent error: ${message}`)
        callbacks.onLog('error', message)
        Log.error('Agent: loop failed', err)
      }
      return false
    } finally {
      this.transcript.set(workspaceUid, boundHistory(transcript))
      this.controller = null
      callbacks.onBusy(false)
      callbacks.onStatus('')
    }
  }

  private async safeExecute(call: AiToolCall, signal: AbortSignal): Promise<string> {
    try {
      return await this.executeTool(call, signal)
    } catch (err) {
      if (isAbort(err)) throw err
      Log.error(`Agent: tool '${call.function.name}' failed`, err)
      return `Error: ${(err as Error).message}`
    }
  }
}

// ---------------------------------------------------------------------------
// helpers (ported from the static helpers in MainViewModel)
// ---------------------------------------------------------------------------

export function truncate(text: string, max: number): string {
  if (!text) return ''
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/** Multi-line results collapse to `(N lines) <last line>` in the activity log. */
export function trimForLog(text: string): string {
  const flat = (text ?? '').replace(/\r/g, '').replace(/\n+$/, '')
  const lines = flat.split('\n')
  return lines.length > 1 ? `(${lines.length} lines) ${lines[lines.length - 1]}` : flat
}

export function boundHistory(messages: AiMessage[]): AiMessage[] {
  return messages.length <= CONVERSATION_HISTORY_CAP
    ? messages
    : messages.slice(messages.length - CONVERSATION_HISTORY_CAP)
}

/**
 * Agent-facing screen cap. A full 5000-line buffer would blow the context
 * window and bury the answer, so keep the tail and say how much was dropped.
 */
export function capScreenForAgent(screen: string, maxChars = 12_000): string {
  if (screen.length <= maxChars) return screen
  const dropped = screen.length - maxChars
  return `[… ${dropped} earlier characters omitted …]\n${screen.slice(-maxChars)}`
}

export function trimScreen(screen: string): string {
  return (screen ?? '').replace(/\s+$/, '')
}

/** Parse a tool-call argument blob into a case-insensitive-friendly record. */
export function parseToolArguments(argumentsJson: string): Record<string, unknown> {
  if (!argumentsJson || !argumentsJson.trim()) return {}
  try {
    const parsed = JSON.parse(argumentsJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.message === 'Aborted')
}

/** Show a message, then let it clear. Uses `setTimeout` so a cancel wins. */
function linger(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
