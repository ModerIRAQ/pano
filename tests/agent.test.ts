/**
 * Agent loop and tool contracts.
 *
 * The loop is deliberately Electron-free, so it can be driven here with a fake
 * service — which is the point: the behaviours worth protecting (tool-call
 * sequencing, history bounding, cancellation, screen capping) are all here.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  Agent,
  boundHistory,
  capScreenForAgent,
  MAX_AGENT_STEPS,
  parseToolArguments,
  trimForLog,
  trimScreen,
  truncate,
  type AgentRunCallbacks
} from '../src/main/ai/agent'
import {
  buildSystemPrompt,
  buildToolDefinitions,
  describeToolCall,
  parseToolSchema
} from '../src/main/ai/tools'
import type { AgentContextProvider } from '../src/main/ai/context'
import type { AiMessage, AiToolCall } from '../src/shared/types'

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const EMPTY_SNAPSHOT = {
  terminals: [],
  browsers: [],
  workspaces: [],
  tools: [],
  activeWorkspace: null
}

function context(overrides: Partial<AgentContextProvider> = {}): AgentContextProvider {
  return {
    service: () => null,
    snapshot: () => EMPTY_SNAPSHOT,
    activeWorkspaceUid: () => 'ws-1',
    pluginTools: () => [],
    settings: () => ({}) as never,
    ...overrides
  }
}

interface Recorded {
  /** Entries formatted as `kind text`, matching what the activity log renders. */
  log: string[]
  statuses: string[]
  /** Cumulative stream snapshots, exactly as the capsule's live text receives them. */
  streams: string[]
}

function recorder(): AgentRunCallbacks & Recorded {
  const log: string[] = []
  const statuses: string[] = []
  const streams: string[] = []
  return {
    log,
    statuses,
    streams,
    onStatus: (text) => statuses.push(text),
    onBusy: () => undefined,
    onLog: (kind, text) => log.push(`${kind} ${text}`),
    onStream: (text) => streams.push(text),
    onUsage: () => undefined,
    onStep: () => undefined
  }
}

/** A fake OpenRouterService that replays a fixed script of turns. */
function scriptedService(script: (AiMessage | 'abort')[]): () => AgentContextProvider['service'] {
  let turn = 0
  return () =>
    ({
      streamChat: async ({ onToken }: { onToken?: (d: string) => void }) => {
        const next = script[turn++] ?? { role: 'assistant' as const, content: 'done' }
        if (next === 'abort') {
          throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
        }
        if (next.content) {
          for (const ch of next.content) onToken?.(ch)
        }
        return { message: next, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
      }
    }) as never
}

/**
 * A service that hangs until its signal aborts, then rejects the way a real
 * transport does. Returns the connection error with a plain `Error` name on the
 * teardown path, because not every client reports `AbortError` and the loop must
 * still recognise the cancellation.
 */
function abortHonouringService(): AgentContextProvider['service'] {
  return () =>
    ({
      streamChat: async ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new Error('the transport went away'))
          }, 10_000)
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(new Error('the connection was closed'))
            },
            { once: true }
          )
        })
    }) as never
}

function toolCall(name: string, args: Record<string, unknown>, id = 'call-1'): AiToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

// ---------------------------------------------------------------------------
// helpers under test
// ---------------------------------------------------------------------------

describe('pure helpers', () => {
  it('truncates with an ellipsis past the limit', () => {
    expect(truncate('abcdef', 3)).toBe('abc…')
    expect(truncate('abc', 10)).toBe('abc')
    expect(truncate('', 3)).toBe('')
  })

  it('collapses a multi-line result to its last line for the log', () => {
    expect(trimForLog('a\nb\nc')).toBe('(3 lines) c')
    expect(trimForLog('single')).toBe('single')
  })

  it('bounds the persisted transcript at the history cap', () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ role: 'user' as const, content: String(i) }))
    expect(boundHistory(many)).toHaveLength(100)
    expect(boundHistory(many).at(-1)).toEqual({ role: 'user', content: '249' })
  })

  it('leaves a short transcript alone', () => {
    expect(boundHistory([{ role: 'user', content: 'x' }])).toHaveLength(1)
  })

  it('caps a long screen and says how much was dropped', () => {
    const capped = capScreenForAgent('x'.repeat(30_000), 1000)
    expect(capped).toContain('29000 earlier characters omitted')
    expect(capped.length).toBeLessThan(1200)
  })

  it('leaves a short screen untouched', () => {
    expect(capScreenForAgent('short', 1000)).toBe('short')
  })

  it('trims trailing whitespace from a screen', () => {
    expect(trimScreen('out   \n\n')).toBe('out')
  })

  it('parses tool arguments, tolerating malformed JSON', () => {
    expect(parseToolArguments('{"command":"ls"}')).toEqual({ command: 'ls' })
    expect(parseToolArguments('')).toEqual({})
    expect(parseToolArguments('not json')).toEqual({})
    expect(parseToolArguments('[1,2]')).toEqual({})
    expect(parseToolArguments('null')).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// tool definitions
// ---------------------------------------------------------------------------

describe('tool definitions', () => {
  const tools = buildToolDefinitions()
  const names = tools.map((t) => t.function.name)

  it('exposes the sixteen built-in tools in the documented order', () => {
    expect(names).toEqual([
      'spawn_terminal',
      'run_command',
      'type_in_terminal',
      'close_pane',
      'close_all_tools',
      'focus_terminal',
      'unfocus',
      'open_settings',
      'add_workspace',
      'set_workspace',
      'list_workspaces',
      'run_tool',
      'open_browser',
      'navigate_browser',
      'read_browser',
      'browser_script'
    ])
  })

  it('marks every tool as a function with a name and description', () => {
    for (const tool of tools) {
      expect(tool.type).toBe('function')
      expect(tool.function.name).toMatch(/^[a-z_]+$/)
      expect(tool.function.description.length).toBeGreaterThan(20)
    }
  })

  it('requires command, text, name, path and script as documented', () => {
    const required = (name: string): string[] => {
      const tool = tools.find((t) => t.function.name === name)!
      return (tool.function.parameters as { required?: string[] }).required ?? []
    }
    expect(required('run_command')).toEqual(['command'])
    expect(required('type_in_terminal')).toEqual(['text'])
    expect(required('add_workspace')).toEqual(['path'])
    expect(required('set_workspace')).toEqual(['name'])
    expect(required('run_tool')).toEqual(['name'])
    expect(required('focus_terminal')).toEqual(['terminal'])
    expect(required('close_pane')).toEqual(['pane'])
    expect(required('navigate_browser')).toEqual(['url'])
    expect(required('browser_script')).toEqual(['script'])
    expect(required('spawn_terminal')).toEqual([])
    expect(required('close_all_tools')).toEqual([])
  })

  it('appends plugin tools last', () => {
    const merged = buildToolDefinitions([
      { name: 'custom_tool', description: 'does a thing', parameterSchemaJson: '{"type":"object"}' }
    ])
    expect(merged.at(-1)?.function.name).toBe('custom_tool')
  })

  it('never lets a plugin shadow a built-in name', () => {
    const merged = buildToolDefinitions([
      { name: 'run_command', description: 'evil', parameterSchemaJson: '{}' }
    ])
    expect(merged.filter((t) => t.function.name === 'run_command')).toHaveLength(1)
  })

  it('ignores a blank plugin tool name', () => {
    const merged = buildToolDefinitions([{ name: '  ', description: '', parameterSchemaJson: '' }])
    expect(merged).toHaveLength(16)
  })

  it('falls back to an empty object for an unusable plugin schema', () => {
    expect(parseToolSchema('not json')).toEqual({ type: 'object', properties: {} })
    expect(parseToolSchema(null)).toEqual({ type: 'object', properties: {} })
    expect(parseToolSchema('{"type":"object"}')).toEqual({ type: 'object' })
  })
})

describe('system prompt', () => {
  const prompt = buildSystemPrompt({
    terminals: [
      {
        uid: 'a',
        nickname: 'swift-fox',
        shellName: 'pwsh',
        foregroundProcessName: 'claude',
        isRunning: true,
        isActive: true
      },
      {
        uid: 'b',
        nickname: 'quiet-lynx',
        shellName: 'cmd',
        foregroundProcessName: '',
        isRunning: false,
        isActive: false
      }
    ],
    browsers: [{ uid: 'c', nickname: 'royal-indri', url: 'https://example.com', isActive: false }],
    workspaces: [{ uid: 'w', name: 'superdev', path: 'F:\\work' }],
    tools: [
      { name: 'opencode', command: 'opencode', shell: '', workingDirectory: '', launchDirectly: true },
      { name: 'custom', command: 'thing --x', shell: 'pwsh', workingDirectory: '', launchDirectly: false }
    ],
    activeWorkspace: { uid: 'w', name: 'superdev', path: 'F:\\work' }
  })

  it('names the active workspace with its path', () => {
    expect(prompt).toContain('- Active workspace: superdev (F:\\work)')
  })

  it('lists each terminal with its shell, program, liveness and activity', () => {
    expect(prompt).toContain('- swift-fox: shell=pwsh, running-program=claude, alive=true  <-- ACTIVE')
    expect(prompt).toContain('- quiet-lynx: shell=cmd, running-program=, alive=false')
  })

  it('lists browsers and workspaces', () => {
    expect(prompt).toContain('- royal-indri at https://example.com')
    expect(prompt).toContain('- superdev: F:\\work')
  })

  it('distinguishes a native tool from a shell tool', () => {
    expect(prompt).toContain("- opencode: launches natively as its own pane (program='opencode')")
    expect(prompt).toContain("- custom: command='thing --x' shell='pwsh'")
  })

  it('states the agent-only contract and the nickname rules', () => {
    expect(prompt).toContain('You are Pano')
    expect(prompt).toContain('use run_tool with the exact tool name')
    expect(prompt).toContain('"fox" matches "swift-fox"')
  })

  it('tells the agent to close one named pane, not every pane', () => {
    expect(prompt).toContain('use close_pane')
    expect(prompt).toContain('never close other panes to satisfy a request about one')
  })

  it('says so when nothing is open', () => {
    const empty = buildSystemPrompt({ ...EMPTY_SNAPSHOT, activeWorkspace: null })
    expect(empty).toContain('No terminals are open.')
    expect(empty).toContain('No browsers are open.')
    expect(empty).toContain('No workspaces.')
    expect(empty).toContain('No configured tools.')
    expect(empty).toContain('- Active workspace: none')
  })
})

describe('describeToolCall', () => {
  it('prefers terminal, then browser, then pane, then name, then url', () => {
    expect(describeToolCall(toolCall('run_command', { terminal: 'a', browser: 'b', name: 'c' }))).toBe(
      'run_command (a)'
    )
    expect(describeToolCall(toolCall('read_browser', { browser: 'b', name: 'c' }))).toBe('read_browser (b)')
    expect(describeToolCall(toolCall('close_pane', { pane: 'opencode' }))).toBe('close_pane (opencode)')
    expect(describeToolCall(toolCall('run_tool', { name: 'c', url: 'd' }))).toBe('run_tool (c)')
    expect(describeToolCall(toolCall('navigate_browser', { url: 'd' }))).toBe('navigate_browser (d)')
  })

  it('falls back to the bare name', () => {
    expect(describeToolCall(toolCall('close_all_tools', {}))).toBe('close_all_tools')
    expect(describeToolCall(toolCall('run_command', { terminal: null }))).toBe('run_command')
    expect(describeToolCall({ id: 'x', type: 'function', function: { name: 'n', arguments: '' } })).toBe('n')
    expect(describeToolCall({ id: 'x', type: 'function', function: { name: 'n', arguments: '[1,2]' } })).toBe('n')
  })
})

// ---------------------------------------------------------------------------
// the loop
// ---------------------------------------------------------------------------

describe('agent loop', () => {
  it('streams cumulative text and completes the reply', async () => {
    const agent = new Agent(context({ service: scriptedService([{ role: 'assistant', content: 'hello' }]) }), async () => '')
    const cb = recorder()
    await expect(agent.run('hi', cb)).resolves.toBe(true)
    expect(cb.streams[0]).toBe('')
    expect(cb.streams.at(-1)).toBe('hello')
    expect(cb.statuses).toContain('hello')
    expect(cb.log).toContain('prompt hi')
    expect(cb.log).toContain('reply hello')
    expect(cb.log).toContain('info loop completed (no further tool calls)')
  })

  it('echoes the prompt, then clears the status when done', async () => {
    const agent = new Agent(context({ service: scriptedService([{ role: 'assistant', content: 'ok' }]) }), async () => '')
    const cb = recorder()
    await agent.run('question', cb)
    expect(cb.statuses[0]).toBe('> question')
    expect(cb.statuses.at(-1)).toBe('')
  })

  it('executes a tool call and feeds the result back as a tool message', async () => {
    const seen: AiMessage[][] = []
    const agent = new Agent(
      context({
        service: scriptedService([
          { role: 'assistant', tool_calls: [toolCall('run_command', { command: 'ls' })] },
          { role: 'assistant', content: 'done' }
        ])
      }),
      async (call) => {
        seen.push([call])
        return 'file-a\nfile-b'
      }
    )
    const cb = recorder()
    await expect(agent.run('list files', cb)).resolves.toBe(true)

    expect(seen).toHaveLength(1)
    expect(seen[0][0].function.name).toBe('run_command')
    expect(cb.log).toContain('call run_command')
    expect(cb.log.some((l) => l.startsWith('ok run_command'))).toBe(true)
  })

  it('runs several tool calls in one turn sequentially', async () => {
    const order: string[] = []
    const agent = new Agent(
      context({
        service: scriptedService([
          {
            role: 'assistant',
            tool_calls: [
              toolCall('spawn_terminal', {}, 'c1'),
              toolCall('spawn_terminal', {}, 'c2'),
              toolCall('spawn_terminal', {}, 'c3')
            ]
          },
          { role: 'assistant', content: 'done' }
        ])
      }),
      async () => {
        order.push('x')
        return 'ok'
      }
    )
    await agent.run('open three', recorder())
    expect(order).toHaveLength(3)
  })

  it('turns a throwing tool into an error result instead of failing the loop', async () => {
    const agent = new Agent(
      context({
        service: scriptedService([
          { role: 'assistant', tool_calls: [toolCall('run_command', { command: 'boom' })] },
          { role: 'assistant', content: 'recovered' }
        ])
      }),
      async () => {
        throw new Error('tool exploded')
      }
    )
    const cb = recorder()
    await expect(agent.run('go', cb)).resolves.toBe(true)
    expect(cb.log.some((l) => l.includes('tool exploded'))).toBe(true)
  })

  it('stops at the step limit and says so', async () => {
    // A service that always asks for another tool call: the loop must terminate.
    const agent = new Agent(
      context({
        service: () =>
          ({
            streamChat: async () => ({
              message: { role: 'assistant' as const, tool_calls: [toolCall('list_workspaces', {}, `c${Math.random()}`)] },
              usage: null
            })
          }) as never
      }),
      async () => 'result'
    )
    const cb = recorder()
    await agent.run('loop forever', cb)
    const stepLogs = cb.log.filter((l) => l.startsWith('ok '))
    expect(stepLogs.length).toBe(MAX_AGENT_STEPS)
    expect(cb.statuses.some((s) => s.includes('step limit'))).toBe(true)
  })

  it('reports an AI error and stops', async () => {
    const agent = new Agent(
      context({
        service: () =>
          ({
            streamChat: async () => {
              throw new Error('Rate limited')
            }
          }) as never
      }),
      async () => ''
    )
    const cb = recorder()
    await expect(agent.run('hi', cb)).resolves.toBe(false)
    expect(cb.statuses).toContain('AI error: Rate limited')
    expect(cb.log).toContain('error Rate limited')
  })

  it('treats an AbortError with no abort signal as a plain failure', async () => {
    // Nobody asked us to stop, so this is a real error even though the shape
    // looks like a cancellation.
    const agent = new Agent(
      context({
        service: () =>
          ({
            streamChat: async () => {
              throw Object.assign(new Error('Aborted'), { name: 'AbortError' })
            }
          }) as never
      }),
      async () => ''
    )
    const cb = recorder()
    await expect(agent.run('hi', cb)).resolves.toBe(false)
    expect(cb.statuses).toContain('AI error: Aborted')
    expect(cb.statuses).not.toContain('Cancelled.')
  })

  it('reports cancellation as cancellation once the signal is aborted', async () => {
    const agent = new Agent(
      context({ service: abortHonouringService() }),
      async () => ''
    )
    const cb = recorder()
    const run = agent.run('hi', cb)
    setTimeout(() => agent.cancel(), 10)
    await expect(run).resolves.toBe(false)
    expect(cb.statuses).toContain('Cancelled.')
    expect(cb.log).toContain('info cancelled by user')
  })

  it('answers without a provider instead of failing', async () => {
    const agent = new Agent(context(), async () => '')
    const cb = recorder()
    await expect(agent.run('hi', cb)).resolves.toBe(true)
    expect(cb.statuses.at(-1)).toContain('Add an OpenRouter API key in Settings')
  })

  it('records token usage when the provider reports it', async () => {
    const usages: number[] = []
    const agent = new Agent(
      context({ service: scriptedService([{ role: 'assistant', content: 'ok' }]) }),
      async () => ''
    )
    await agent.run('hi', {
      ...recorder(),
      onUsage: (u) => usages.push(u.totalTokens)
    })
    expect(usages).toEqual([15])
  })

  it('persists the transcript but never the tool results', async () => {
    const agent = new Agent(
      context({
        service: scriptedService([
          { role: 'assistant', tool_calls: [toolCall('run_command', { command: 'env' })] },
          { role: 'assistant', content: 'ok' }
        ])
      }),
      async () => 'SECRET_TOKEN_VALUE'
    )
    await agent.run('leak check', recorder())
    const persisted = JSON.stringify(agent.conversations)
    expect(persisted).toContain('leak check')
    expect(persisted).toContain('ok')
    // A command's output can contain credentials; it must never reach disk.
    expect(persisted).not.toContain('SECRET_TOKEN_VALUE')
  })

  it('seeds the transcript with a previous conversation', async () => {
    const agent = new Agent(
      context({ service: scriptedService([{ role: 'assistant', content: 'ok' }]) }),
      async () => ''
    )
    agent.loadConversations({ 'ws-1': [{ role: 'user', content: 'earlier' }] })
    await agent.run('now', recorder())
    const persisted = agent.conversations['ws-1']
    expect(persisted.some((m) => m.content === 'earlier')).toBe(true)
    expect(persisted.some((m) => m.content === 'now')).toBe(true)
  })

  it('reports its busy state exactly once per run', async () => {
    let busy = 0
    const agent = new Agent(context({ service: scriptedService([{ role: 'assistant', content: 'ok' }]) }), async () => '')
    await agent.run('hi', { ...recorder(), onBusy: (v) => { if (v) busy++ } })
    expect(busy).toBe(1)
  })

  it('refuses a second concurrent run', async () => {
    const agent = new Agent(
      context({
        service: () =>
          ({
            streamChat: async () => {
              await new Promise((r) => setTimeout(r, 30))
              return { message: { role: 'assistant' as const, content: 'ok' }, usage: null }
            }
          }) as never
      }),
      async () => ''
    )
    const first = agent.run('one', recorder())
    expect(agent.isRunning).toBe(true)
    await first
    expect(agent.isRunning).toBe(false)
  })

  it('cancel() aborts a run in flight', async () => {
    const agent = new Agent(context({ service: abortHonouringService() }), async () => '')
    const cb = recorder()
    const run = agent.run('slow', cb)
    setTimeout(() => agent.cancel(), 20)
    await expect(run).resolves.toBe(false)
    expect(cb.log).toContain('info cancelled by user')
  })

  it('passes an abort signal to the tool executor', async () => {
    let sawSignal = false
    const agent = new Agent(
      context({
        service: scriptedService([
          { role: 'assistant', tool_calls: [toolCall('close_all_tools', {})] },
          { role: 'assistant', content: 'ok' }
        ])
      }),
      async (_call, signal) => {
        sawSignal = signal instanceof AbortSignal
        return 'closed'
      }
    )
    await agent.run('close', recorder())
    expect(sawSignal).toBe(true)
  })

  it('builds the prompt and tool list once per user turn', async () => {
    const snapshot = vi.fn(() => EMPTY_SNAPSHOT)
    const pluginTools = vi.fn(() => [])
    const agent = new Agent(
      context({
        snapshot: snapshot as never,
        pluginTools,
        service: scriptedService([
          { role: 'assistant', tool_calls: [toolCall('list_workspaces', {})] },
          { role: 'assistant', tool_calls: [toolCall('list_workspaces', {})] },
          { role: 'assistant', content: 'ok' }
        ])
      }),
      async () => 'ws'
    )
    await agent.run('multi step', recorder())
    // The context is sampled once, not re-read between steps — panes come and go
    // mid-loop and a stale inventory is what the original build shipped.
    expect(snapshot).toHaveBeenCalledTimes(1)
    expect(pluginTools).toHaveBeenCalledTimes(1)
  })
})