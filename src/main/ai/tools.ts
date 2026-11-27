/**
 * The agent tools and the system prompt, ported from
 * `ViewModels/MainViewModel.cs` (`GetToolDefinitions` / `BuildSystemPrompt`).
 *
 * Schemas, descriptions and declaration order are preserved: models are
 * sensitive to both, and the order determines the order in which the agent sees
 * the toolbox. `close_pane` is the Pano addition: the original set could only
 * close every tool window at once, so "close the opencode pane" had no safe
 * action.
 */
import type { AiFunction, AiToolCall } from '../../shared/types'
import type { TerminalPaneInfo, BrowserPaneInfo, WorkspaceInfo, ToolInfo } from './context'

type Schema = Record<string, unknown>

const object = (properties: Schema, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {})
})

const str = (description?: string): Schema => (description ? { type: 'string', description } : { type: 'string' })

export function buildToolDefinitions(pluginTools: { name: string; description: string; parameterSchemaJson: string }[] = []): AiFunction[] {
  const fn = (name: string, description: string, parameters: Schema): AiFunction => ({
    type: 'function',
    function: { name, description, parameters }
  })

  const tools: AiFunction[] = [
    fn(
      'spawn_terminal',
      'Open a new plain terminal tool window. Each terminal gets a random nickname. Use run_command or type_in_terminal to interact by nickname. Do NOT use this to open a configured tool; use run_tool for that.',
      object({ shell: str('Optional shell: powershell, cmd, bash, zsh') })
    ),
    fn(
      'run_command',
      "Run a command in a terminal. Use 'terminal' (nickname) to target a specific one, or omit to use the most recently spawned terminal. Do NOT use this to launch a configured tool; use run_tool for that.",
      object(
        { command: str(), terminal: str("Nickname of the terminal shown in its header, e.g. 'swift-fox'") },
        ['command']
      )
    ),
    fn(
      'type_in_terminal',
      "Type raw text into a terminal without pressing Enter. Use the 'terminal' parameter with a nickname to target a specific one, or omit to use the most recently spawned terminal.",
      object(
        { text: str(), terminal: str("Nickname of the terminal shown in its header, e.g. 'swift-fox'") },
        ['text']
      )
    ),
    fn(
      'close_pane',
      "Close one open pane in the active workspace, identified by its nickname or the program/tool running in it (e.g. 'opencode', 'anvil'). Terminals and browsers are supported. Use close_all_tools only when the user wants every pane closed.",
      object({ pane: str("Nickname shown in the pane header, or the program/tool running in it (e.g. 'opencode')") }, [
        'pane'
      ])
    ),
    fn(
      'close_all_tools',
      'Close every open tool window in the active workspace. Use close_pane when the user named one specific pane.',
      object({})
    ),
    fn(
      'focus_terminal',
      "Put a terminal into focus mode. The focused terminal fills the left 65% of the workspace; the remaining terminals stack vertically on the right side. Requires the terminal's nickname.",
      object({ terminal: str("Nickname of the terminal shown in its header, e.g. 'swift-fox'") }, ['terminal'])
    ),
    fn('unfocus', 'Clear terminal focus mode and restore the normal grid layout.', object({})),
    fn('open_settings', 'Open the settings window.', object({})),
    fn(
      'add_workspace',
      'Add a workspace folder to the workspace list. Optionally pass "server" (a saved SSH/WSL remote name, host, alias, or distro) to create a remote workspace rooted at a path on that server.',
      object({ path: str(), server: str('Optional saved remote server to bind the workspace to') }, ['path'])
    ),
    fn('set_workspace', 'Switch the active workspace by name.', object({ name: str() }, ['name'])),
    fn('list_workspaces', 'List the available workspaces.', object({})),
    fn(
      'run_tool',
      'Open a saved Settings tool by name in its own pane. Dedicated tools execute their PowerShell command with arguments/scripts at startup; success closes the pane and errors remain visible. Other tools run in an interactive shell. Always use this instead of spawn_terminal/run_command for configured tools.',
      object({ name: str("Name of the configured tool, e.g. 'antigravity', 'claude', 'opencode'") }, ['name'])
    ),
    fn(
      'open_browser',
      'Open a new embedded web browser tool window. Optionally navigate to a URL right away. Each browser gets a random nickname. Use read_browser afterwards to see the page content.',
      object({ url: str("Optional URL to open, e.g. 'https://example.com'") })
    ),
    fn(
      'navigate_browser',
      "Navigate an open browser to a URL. Use 'browser' (nickname) to target a specific one, or omit to use the most recently opened browser.",
      object({ url: str('The URL to navigate to'), browser: str('Nickname of the browser shown in its header') }, [
        'url'
      ])
    ),
    fn(
      'read_browser',
      'Read the visible text of the page currently loaded in a browser. Returns the page title, URL, and text. Use this to see what is on a page. Use \'browser\' (nickname) to target a specific one, or omit to use the most recent.',
      object({ browser: str('Nickname of the browser shown in its header') })
    ),
    fn(
      'browser_script',
      "Run JavaScript in the page loaded in a browser and return the result. Use this to click buttons, fill forms, or extract data. Use 'browser' (nickname) to target a specific one, or omit to use the most recent.",
      object({ script: str('JavaScript to execute in the page'), browser: str('Nickname of the browser shown in its header') }, [
        'script'
      ])
    )
  ]

  // Plugin tools merge last; a built-in name always wins.
  const taken = new Set(tools.map((t) => t.function.name))
  for (const pluginTool of pluginTools) {
    if (!pluginTool.name?.trim() || taken.has(pluginTool.name)) continue
    taken.add(pluginTool.name)
    tools.push(fn(pluginTool.name, pluginTool.description, parseToolSchema(pluginTool.parameterSchemaJson)))
  }
  return tools
}

export function parseToolSchema(schemaJson: string | null | undefined): Schema {
  if (!schemaJson || !schemaJson.trim()) return object({})
  try {
    const parsed = JSON.parse(schemaJson) as unknown
    if (parsed && typeof parsed === 'object') return parsed as Schema
    return object({})
  } catch {
    return object({})
  }
}

export function buildSystemPrompt(context: {
  terminals: TerminalPaneInfo[]
  browsers: BrowserPaneInfo[]
  workspaces: WorkspaceInfo[]
  tools: ToolInfo[]
  activeWorkspace: WorkspaceInfo | null
}): string {
  const terminalList = context.terminals.length
    ? context.terminals
        .map(
          (t) =>
            `- ${t.nickname}: shell=${t.shellName}, running-program=${t.foregroundProcessName}, alive=${t.isRunning}${
              t.isActive ? '  <-- ACTIVE (user is working here)' : ''
            }`
        )
        .join('\n')
    : 'No terminals are open.'

  const browserList = context.browsers.length
    ? context.browsers.map((b) => `- ${b.nickname} at ${b.url?.trim() ? b.url : '(blank)'}`).join('\n')
    : 'No browsers are open.'

  const workspaceList = context.workspaces.length
    ? context.workspaces.map((w) => `- ${w.name}: ${w.path}`).join('\n')
    : 'No workspaces.'

  const toolList = context.tools.length
    ? context.tools
        .map((t) =>
          t.launchDirectly
            ? `- ${t.name}: launches natively as its own pane (program='${t.command?.trim() ? t.command : t.name}')`
            : `- ${t.name}: command='${t.command}' shell='${t.shell}'`
        )
        .join('\n')
    : 'No configured tools.'

  const activeWorkspace = context.activeWorkspace
    ? `${context.activeWorkspace.name} (${context.activeWorkspace.path})`
    : 'none'

  return `You are Pano, an AI that manages a desktop workspace for the user.
The user speaks to you through the bottom input bar. You do not run commands yourself.
Instead, use the provided tools to act on the user's behalf.

Current context:
- Active workspace: ${activeWorkspace}
- Open terminals (address them by the nickname in parentheses with run_command/type_in_terminal):
${terminalList}
- Open browsers (address them by the nickname with navigate_browser/read_browser/browser_script):
${browserList}
- Workspaces:
${workspaceList}
- Configured tools (use run_tool with the exact name to open and run them):
${toolList}

Available tools:
- spawn_terminal: open a new terminal tool window. Optionally specify "shell" (powershell, cmd, bash, zsh). Each terminal gets a random nickname. Do NOT use this tool to run a command; use run_command for that.
- run_command: run a command in a terminal. Use the "terminal" parameter with a nickname to target a specific terminal, or omit it to use the most recently spawned terminal. If the terminal is not found, ask the user to clarify.
- type_in_terminal: type raw text into a terminal without pressing Enter. Use the "terminal" parameter with a nickname to target a specific terminal.
- run_tool: open a configured tool by name in its own pane. Dedicated tools execute the saved PowerShell command at startup, including arguments and scripts, with no typed command or shell prompt; successful exit closes the pane and failures remain visible. Other tools use an interactive shell. Requires "name"; never use run_command to launch a configured tool.
- open_browser: open a new embedded web browser window. Optionally specify "url" to navigate right away. Each browser gets a random nickname.
- navigate_browser: navigate an open browser to a URL. Use the "browser" parameter with a nickname to target a specific browser, or omit it to use the most recently opened browser.
- read_browser: read the visible text of the current page in a browser (title, URL, and text). Use this to see what is on a page.
- browser_script: run JavaScript in a browser's page and return the result. Use this to click buttons, fill forms, or extract data.
- close_pane: close one pane by nickname or by the program/tool running in it (e.g. "opencode"). Works for terminals and browsers.
- close_all_tools: close every open tool window in the active workspace. Use it only when the user wants everything closed.
- focus_terminal: put a terminal into focus mode. The focused terminal fills the left 65% of the workspace; the rest stack on the right. Requires "terminal" nickname.
- unfocus: clear focus mode and restore the normal grid layout.
- open_settings: open the settings window.
- add_workspace: add a workspace folder. Requires "path". Optionally pass "server" (a saved SSH/WSL remote by name, host, alias, or distro) to create a remote workspace on that server.
- set_workspace: switch the active workspace by "name".
- list_workspaces: list the available workspaces.

Rules:
- The ACTIVE terminal is the pane the user is currently working in. When the user says "here", "this terminal", "the current one", or names no terminal, target the active one (omit the "terminal" parameter or pass "active").
- Nicknames are shown in bold at the start of each pane header, followed by the program running inside it. Match nicknames leniently: "fox" matches "swift-fox". If nothing close matches, list the open terminals and ask.
- Before using run_command or type_in_terminal, check the current open terminals list. If the user refers to a terminal by its running program (e.g. "the claude pane"), pick the terminal whose running-program matches.
- If the user asks to open a website, browse the web, or look something up online, use open_browser (optionally with a url), then read_browser to see the page content.
- Before using navigate_browser, read_browser, or browser_script, check the open browsers list and use the exact nickname.
- If the user asks to open, run, or launch a configured tool (e.g. "open antigravity", "open claude", "open devin" or "run codex"), you MUST use run_tool with the exact tool name. Do NOT spawn a plain terminal and type the command manually, and do NOT use run_command for this.
- To close a specific pane (e.g. "close antigravity", "close devin" or "close opencode"), use close_pane with its nickname or the program/tool running in it. Use close_all_tools only when the user asks to close everything; never close other panes to satisfy a request about one.
- If the user asks to focus a terminal or wants a specific terminal to take up most of the workspace, use focus_terminal.
- To end focus mode, use unfocus.
- If the user asks to type/prompt in a terminal (e.g. "ask antigravity", "ask claude", "ask devin" or "type X in terminal Y"), use type_in_terminal, not run_command, unless they explicitly want to execute.
- Do not run a command in the same turn as opening a terminal unless the user asked for it; wait for the terminal result first.
- If the user just wants to chat, answer directly.
- When you use a tool, wait for its result before deciding on the next step.`
}

/** `run_command (swift-fox)` — used by the activity log. */
export function describeToolCall(call: AiToolCall): string {
  try {
    const args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
    const target =
      (typeof args.terminal === 'string' && args.terminal) ||
      (typeof args.browser === 'string' && args.browser) ||
      (typeof args.pane === 'string' && args.pane) ||
      (typeof args.name === 'string' && args.name) ||
      (typeof args.url === 'string' && args.url) ||
      null
    return target ? `${call.function.name} (${target})` : call.function.name
  } catch {
    return call.function.name
  }
}
