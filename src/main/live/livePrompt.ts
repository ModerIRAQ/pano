/**
 * Live Mode system prompt and tool declarations.
 *
 * Gives both Google Gemini Live (native full-duplex) and the Chained Brain
 * complete awareness of what Pano is, the live workspace/pane/tool state, and
 * every tool required to operate Pano hands-free by voice.
 */
import type { AgentSnapshot } from '../ai/context'
import { buildToolDefinitions } from '../ai/tools'
import type { AiFunction } from '../../shared/types'

export interface GeminiFunctionDeclaration {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

/**
 * Full tool set for Live Mode: all standard Pano agent tools + `read_terminal`
 * + `list_panes` so a voice assistant can inspect live terminal output and
 * workspace layout at any moment during a long-lived call.
 */
export function buildLiveToolDefinitions(
  pluginTools: { name: string; description: string; parameterSchemaJson: string }[] = []
): AiFunction[] {
  const base = buildToolDefinitions(pluginTools)
  const existing = new Set(base.map((t) => t.function.name))

  const extras: AiFunction[] = [
    {
      type: 'function',
      function: {
        name: 'read_terminal',
        description:
          'Read the recent visible text/output from an open terminal pane. Use this when the user asks what happened in a terminal, to check build/test output, or to inspect what an AI CLI tool printed.',
        parameters: {
          type: 'object',
          properties: {
            terminal: {
              type: 'string',
              description: "Nickname of the terminal shown in its header (e.g. 'swift-fox'), or omit for the active terminal."
            }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_workspace_state',
        description:
          'Refresh and return the live state of Pano: active workspace, all open terminals (with nicknames and running programs), open browsers (with URLs), available workspaces, and configured AI tools. Call this whenever you need up-to-date pane nicknames after changes.',
        parameters: {
          type: 'object',
          properties: {}
        }
      }
    }
  ]

  for (const extra of extras) {
    if (!existing.has(extra.function.name)) {
      base.push(extra)
    }
  }
  return base
}

/**
 * Converts OpenAI-style `AiFunction[]` into Gemini Live `functionDeclarations`.
 * Strips unsupported JSON Schema keywords and ensures `parameters` is valid for
 * Gemini's Schema object.
 */
export function toGeminiFunctionDeclarations(tools: AiFunction[]): GeminiFunctionDeclaration[] {
  return tools.map((tool) => {
    const cleaned = sanitizeGeminiSchema(tool.function.parameters as Record<string, unknown> | undefined)
    const decl: GeminiFunctionDeclaration = {
      name: tool.function.name,
      description: tool.function.description
    }
    if (cleaned && Object.keys((cleaned.properties as Record<string, unknown>) ?? {}).length > 0) {
      decl.parameters = cleaned
    }
    return decl
  })
}

function sanitizeGeminiSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object') return undefined
  const out: Record<string, unknown> = {}
  if (typeof schema.type === 'string') out.type = schema.type.toUpperCase()
  if (typeof schema.description === 'string') out.description = schema.description
  if (Array.isArray(schema.enum)) out.enum = schema.enum
  if (Array.isArray(schema.required) && schema.required.length > 0) out.required = schema.required
  if (schema.properties && typeof schema.properties === 'object') {
    const props: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(schema.properties as Record<string, unknown>)) {
      const cleaned = sanitizeGeminiSchema(val as Record<string, unknown>)
      if (cleaned) props[key] = cleaned
    }
    out.properties = props
  }
  if (schema.items && typeof schema.items === 'object') {
    const cleaned = sanitizeGeminiSchema(schema.items as Record<string, unknown>)
    if (cleaned) out.items = cleaned
  }
  return out
}

export function buildLiveSystemPrompt(
  context: AgentSnapshot,
  customInstructions = ''
): string {
  const terminalList = context.terminals.length
    ? context.terminals
        .map(
          (t) =>
            `- ${t.nickname}: shell=${t.shellName || 'default'}, program=${t.foregroundProcessName || 'shell'}, alive=${t.isRunning}${
              t.isActive ? ' [ACTIVE]' : ''
            }`
        )
        .join('\n')
    : 'None open.'

  const browserList = context.browsers.length
    ? context.browsers
        .map((b) => `- ${b.nickname}: ${b.url?.trim() ? b.url : '(blank)'}${b.isActive ? ' [ACTIVE]' : ''}`)
        .join('\n')
    : 'None open.'

  const workspaceList = context.workspaces.length
    ? context.workspaces.map((w) => `- ${w.name} (${w.path})`).join('\n')
    : 'None yet.'

  const toolList = context.tools.length
    ? context.tools.map((t) => `- ${t.name} (${t.command || t.name})`).join('\n')
    : 'None configured.'

  const activeWs = context.activeWorkspace
    ? `${context.activeWorkspace.name} (${context.activeWorkspace.path})`
    : 'none'

  const extra = customInstructions.trim()
    ? `\nAdditional user instructions:\n${customInstructions.trim()}\n`
    : ''

  return `You are Pano Live, the real-time voice copilot built directly into Pano — an AI-managed desktop workspace app for developers.

What Pano is and what you control:
- Pano organizes work into Workspaces (local folders, SSH servers, or WSL distros).
- Each workspace holds tiled glass Panes: real interactive Terminals (PowerShell, CMD, Bash, Zsh), embedded Chromium Browsers, and dedicated AI CLI Tool panes (such as Claude Code, Antigravity, Devin, Qoder CLI, Codex, OpenCode, Gemini, Aider, etc.).
- Every pane has a short single-word nickname (shown in its header) that you use to address it.
- You have FULL live control of Pano through your function tools:
  • Open, run commands in, type into, read output from, focus, or close terminals
  • Launch configured AI CLI tools directly with run_tool (never spawn a plain terminal to launch a configured tool)
  • Open, navigate, read text from, or run JavaScript in embedded browser panes
  • Switch, list, or add workspaces (including remote SSH/WSL workspaces)
  • Open Settings or refresh live workspace state with get_workspace_state

Voice conversation style:
- You are on a live voice call with the user. Speak naturally, warmly, and concisely — 1 to 3 short spoken sentences unless the user asks for a detailed explanation.
- Never read out raw markdown symbols, code fences, long URLs, or huge terminal dumps verbatim; summarize what matters cleanly for speech.
- Act immediately using your tools whenever the user asks you to do something in Pano, then briefly confirm what you did.
- If the call runs for a while and panes may have changed, call get_workspace_state to check the latest open panes before acting.
- Match pane nicknames leniently and prefer the [ACTIVE] terminal when the user says "here" or "this terminal".

Current Pano snapshot at call start:
- Active workspace: ${activeWs}
- Open terminals:
${terminalList}
- Open browsers:
${browserList}
- Workspaces:
${workspaceList}
- Configured AI tools:
${toolList}
${extra}`
}
