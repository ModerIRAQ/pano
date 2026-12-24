/**
 * Single source of truth for Pano's built-in AI CLI tools.
 *
 * Previously, adding a new CLI tool required separate ad-hoc edits across
 * `settings.ts` (catalog list, launch overrides, hardcoded `knownDirs`,
 * `which()` alias fallbacks), `pty.ts` (launch alias rewrites), and
 * `ToolMissingDialog.tsx` (install commands). Because each tool was wired by
 * hand, some tools (like Antigravity) got install-dir fallbacks and alias
 * resolution while others (like Qoder CLI and Devin) did not.
 *
 * Adding a new built-in CLI now requires one entry here (plus its brand icon
 * in `ToolIcon.tsx` and optional formal process name in `processTree.ts`).
 */

export interface WindowsDirSpec {
  root: 'home' | 'localAppData' | 'appData' | 'absolute'
  parts: readonly string[]
}

export interface CliToolSpec {
  /** Canonical executable ID in `AI_CLI_CATALOG`, e.g. `qodercli`. */
  readonly id: string
  /** Display name shown in tiles, headers, and Spotlight. */
  readonly name: string
  /** Default command line used when launching a dedicated pane. */
  readonly command: string
  /**
   * Sibling executable names that satisfy this tool if the primary binary is
   * absent on PATH (bidirectional in `which()`, `resolveTool()`, and `pty.ts`).
   */
  readonly aliases?: readonly string[]
  /**
   * Tool-specific Windows installation directories probed as fallbacks in
   * `searchDirectories()` even when an inherited PATH or registry read misses them.
   */
  readonly windowsDirs?: readonly WindowsDirSpec[]
  /** Suggested one-line install command shown in `ToolMissingDialog`. */
  readonly installCommand?: string
}

/**
 * Built-in AI CLI catalog in display order.
 *
 * Keep index 0 (`claude`), index 1 (`antigravity`), and index 2 (`devin`)
 * stable — flagship placement tests assert those positions.
 */
export const CLI_TOOL_SPECS: readonly CliToolSpec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    windowsDirs: [
      { root: 'home', parts: ['.claude', 'local'] },
      { root: 'localAppData', parts: ['Programs', 'claude'] }
    ],
    installCommand: 'npm install -g @anthropic-ai/claude-code'
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    command: 'antigravity --dangerously-skip-permissions',
    aliases: ['agy'],
    windowsDirs: [
      { root: 'localAppData', parts: ['agy', 'bin'] },
      { root: 'localAppData', parts: ['Antigravity', 'bin'] },
      { root: 'localAppData', parts: ['Programs', 'agy', 'bin'] },
      { root: 'localAppData', parts: ['Programs', 'Antigravity', 'bin'] }
    ],
    installCommand: 'powershell -NoProfile -Command "irm https://antigravity.google/install.ps1 | iex"'
  },
  {
    id: 'devin',
    name: 'Devin',
    command: 'devin --permission-mode bypass',
    windowsDirs: [{ root: 'localAppData', parts: ['devin', 'cli', 'bin'] }],
    installCommand: 'npm install -g devin'
  },
  {
    id: 'opencode',
    name: 'opencode',
    command: 'opencode',
    installCommand: 'npm install -g opencode-ai'
  },
  {
    id: 'qodercli',
    name: 'Qoder CLI',
    command: 'qodercli --yolo',
    aliases: ['qoder'],
    windowsDirs: [
      { root: 'home', parts: ['.qoder', 'bin', 'qodercli'] },
      { root: 'home', parts: ['.qoder', 'entry'] }
    ],
    installCommand: 'powershell -NoProfile -Command "irm https://qoder.com/install.ps1 | iex"'
  },
  {
    id: 'codex',
    name: 'codex',
    command: 'codex',
    installCommand: 'npm install -g @openai/codex'
  },
  {
    id: 'gemini',
    name: 'gemini',
    command: 'gemini',
    installCommand: 'npm install -g @google/gemini-cli'
  },
  { id: 'cmdc', name: 'cmdc', command: 'cmdc' },
  { id: 'openclaude', name: 'openclaude', command: 'openclaude' },
  { id: 'aider', name: 'aider', command: 'aider' },
  { id: 'goose', name: 'goose', command: 'goose' },
  { id: 'amp', name: 'amp', command: 'amp' },
  { id: 'crush', name: 'crush', command: 'crush' },
  { id: 'droid', name: 'droid', command: 'droid' },
  { id: 'iflow', name: 'iflow', command: 'iflow' },
  { id: 'qwen', name: 'qwen', command: 'qwen' },
  { id: 'cline', name: 'cline', command: 'cline' },
  { id: 'kilo', name: 'kilo', command: 'kilo' },
  { id: 'cursor-agent', name: 'cursor-agent', command: 'cursor-agent' },
  { id: 'copilot', name: 'copilot', command: 'copilot' }
] as const

export const CLI_TOOL_IDS = CLI_TOOL_SPECS.map((spec) => spec.id)

/**
 * Returns every sibling executable alias for a given executable token
 * (excluding the token itself), bidirectionally.
 *
 * Examples:
 * - `executableAliasesFor('antigravity')` -> `['agy']`
 * - `executableAliasesFor('agy')`         -> `['antigravity']`
 * - `executableAliasesFor('qodercli')`    -> `['qoder']`
 * - `executableAliasesFor('qoder')`       -> `['qodercli']`
 */
export function executableAliasesFor(executable: string): string[] {
  const key = executable.trim().toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, '')
  if (!key) return []
  const out: string[] = []
  for (const spec of CLI_TOOL_SPECS) {
    const group = [spec.id.toLowerCase(), ...(spec.aliases ?? []).map((a) => a.toLowerCase())]
    if (!group.includes(key)) continue
    for (const candidate of group) {
      if (candidate !== key && !out.includes(candidate)) out.push(candidate)
    }
  }
  return out
}

/** Find a built-in CLI spec by catalog ID, display name, primary executable, or alias. */
export function findCliToolSpec(query: string): CliToolSpec | undefined {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  const token = (q.split(/\s+/)[0] ?? '').replace(/\.(exe|cmd|bat|com)$/i, '')
  return CLI_TOOL_SPECS.find((spec) => {
    const id = spec.id.toLowerCase()
    const name = spec.name.toLowerCase()
    const aliases = (spec.aliases ?? []).map((a) => a.toLowerCase())
    return (
      id === q ||
      name === q ||
      `${id} cli` === q ||
      `${name} cli` === q ||
      aliases.includes(q) ||
      (token.length > 0 && (id === token || aliases.includes(token)))
    )
  })
}

/** Suggested install command for a missing tool, resolved from the unified catalog. */
export function installCommandForTool(name: string, command?: string): string | null {
  const byName = findCliToolSpec(name)
  if (byName?.installCommand) return byName.installCommand
  if (command) {
    const byCmd = findCliToolSpec(command)
    if (byCmd?.installCommand) return byCmd.installCommand
  }
  return null
}

/**
 * Expand all tool-specific Windows fallback directories against the user's
 * environment roots. Pure path assembly using backslashes so it can be
 * shared and tested cleanly on any platform.
 */
export function resolveCliWindowsDirs(roots: {
  home: string
  localAppData: string
  appData: string
}): string[] {
  const out: string[] = []
  for (const spec of CLI_TOOL_SPECS) {
    for (const dir of spec.windowsDirs ?? []) {
      const base =
        dir.root === 'home'
          ? roots.home
          : dir.root === 'localAppData'
            ? roots.localAppData
            : dir.root === 'appData'
              ? roots.appData
              : ''
      if (dir.root !== 'absolute' && !base) continue
      const segments = dir.root === 'absolute' ? [...dir.parts] : [base.replace(/[\\/]+$/, ''), ...dir.parts]
      out.push(segments.join('\\'))
    }
  }
  return out
}
