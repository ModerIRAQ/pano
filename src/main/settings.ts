/**
 * Settings service. Ported from `Services/SettingsService.cs` plus
 * `Services/AiCliCatalog.cs`: the whole `AppSettings` graph is one JSON blob in
 * the `Settings` table, writes are debounced, and the AI CLI catalog re-seeds
 * itself on every load (a tool the user deleted is never resurrected because
 * `seededTools` remembers it was offered once).
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { Store } from './db'
import { Log } from './util/log'
import { getWinSys } from './winSys'
import type { AgentEntry } from '../shared/agents'
import {
  CLI_TOOL_IDS,
  CLI_TOOL_SPECS,
  executableAliasesFor,
  resolveCliWindowsDirs
} from '../shared/cliCatalog'

const DEFAULT_FONT_STACK = 'Cascadia Code, Cascadia Mono, Consolas, monospace'
import { protect, unprotect } from './util/secureStorage'
import {
  defaultAppSettings,
  defaultExternalSttProviders,
  defaultLiveModeSettings,
  defaultVoiceSettings,
  newUid,
  type AiProvider,
  type AppSettings,
  type ExternalSttProvider,
  type LiveModeSettings,
  type LiveNativeProvider,
  type ToolDefinition,
  type VoiceSettings
} from '../shared/types'
import { normalizeRemoteServer } from '../shared/remote'

/** CLI agents Pano knows how to offer as a dedicated pane, in display order. */
export const AI_CLI_CATALOG = CLI_TOOL_IDS as readonly string[]

/**
 * Normalise a stored font stack.
 *
 * Every named family is kept only if it is actually installed, and a bare
 * family name is expanded to a stack. A stack that resolves to nothing on this
 * machine would otherwise render in whatever the OS picks and look broken, so
 * the last entry is always a generic `monospace`.
 */
function resolveFontStack(stored: string): string {
  const raw = (stored ?? '').trim()
  if (!raw) return DEFAULT_FONT_STACK

  const families = raw
    .split(',')
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)

  const resolved: string[] = []
  let sawGeneric = false
  for (const family of families) {
    if (GENERIC_FONTS.has(family.toLowerCase())) {
      sawGeneric = true
      resolved.push(family)
      continue
    }
    if (isFontInstalled(family)) resolved.push(family)
  }

  // Nothing resolved, or no fallback: append the stack we know works.
  if (resolved.length === 0 || !sawGeneric) {
    for (const family of DEFAULT_FONT_STACK.split(',').map((f) => f.trim())) {
      if (!resolved.includes(family)) resolved.push(family)
    }
  }
  return resolved.join(', ')
}

const GENERIC_FONTS = new Set(['monospace', 'serif', 'sans-serif', 'cursive', 'fantasy', 'system-ui'])

/** Windows exposes installed families through the font directory. */
function isFontInstalled(family: string): boolean {
  const stem = family.toLowerCase().replace(/\s+/g, '')
  for (const dir of ['C:\\Windows\\Fonts', join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts')]) {
    if (!dir) continue
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.toLowerCase().replace(/\.(ttf|otf|ttc)$/, '').replace(/[-_ ]/g, '') === stem) return true
      }
    } catch {
      /* the directory may not exist */
    }
  }
  return false
}
/**
 * The directories to search, in order, for an executable.
 *
 * This is the process PATH **merged with the machine and user PATH from the
 * registry**, which is what a shell a user actually launched would see.
 *
 * The merge matters: an app started from an elevated install, or by the
 * scheduler, or by `runas`, inherits a PATH that is missing the per-user entries
 * — `%LOCALAPPDATA%\Programs`, and crucially `%APPDATA%\npm`, where every `npm i
 * -g` lands. Without the merge, terminals come up with `node`, `git` and the AI
 * CLIs missing, and the user has no idea why. The Avalonia build did this merge
 * for the same reason; see `PathResolver.SearchDirectories`.
 *
 * Read directly via Win32 `RegGetValueW` in the native `win_sys` N-API addon
 * rather than spawning external binaries. The values are read once and cached:
 * they only change when the user edits their environment, and a failed read must
 * not make every `which()` slow.
 */
let mergedPathCache: string[] | null = null
let mergedPathCacheTime = 0
const PATH_CACHE_TTL_MS = 60_000

const whichCache = new Map<string, { path: string | null; at: number }>()
const WHICH_CACHE_TTL_MS = 30_000

export function clearWhichCache(): void {
  whichCache.clear()
}

function registryPath(scope: 'HKLM' | 'HKCU'): string {
  if (process.platform !== 'win32') return ''
  const subKey =
    scope === 'HKLM'
      ? 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
      : 'Environment'
  return getWinSys()?.readRegistryString(scope, subKey, 'Path') ?? ''
}

export function searchDirectories(forceRefresh = false): string[] {
  const now = Date.now()
  if (forceRefresh) {
    clearWhichCache()
  } else if (mergedPathCache && now - mergedPathCacheTime < PATH_CACHE_TTL_MS) {
    return mergedPathCache
  }
  const seen = new Set<string>()
  const out: string[] = []
  const push = (value: string | undefined): void => {
    if (!value) return
    for (const dir of value.split(delimiter)) {
      if (!dir) continue
      const norm = dir
        .trim()
        .replace(/^"+|"+$/g, '')
        .replace(/\\+$/, '')
        .trim()
      if (!norm) continue
      // Case-insensitive: Windows paths are, and two spellings of one directory
      // would search it twice.
      const key = norm.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(norm)
    }
  }
  // Process first so an explicitly-configured environment still wins, then the
  // machine and user entries it may be missing.
  push(process.env.PATH)
  push(process.env.Path)
  push(expand(registryPath('HKLM')))
  push(expand(registryPath('HKCU')))

  // On Windows, explicitly include standard user CLI/TUI installation locations
  // (package managers + tool-specific dirs from `cliCatalog.ts`) so tools
  // installed by standalone installers or package managers are never lost even
  // if registry reads fail or an installer/scheduler launches Pano with a stale PATH.
  if (process.platform === 'win32') {
    const home = process.env.USERPROFILE || process.env.HOME || ''
    const localAppData = process.env.LOCALAPPDATA || (home ? join(home, 'AppData', 'Local') : '')
    const appData = process.env.APPDATA || (home ? join(home, 'AppData', 'Roaming') : '')
    const nvmSymlink = process.env.NVM_SYMLINK || 'C:\\nvm4w\\nodejs'
    const knownDirs = [
      join(home, '.bun', 'bin'),
      join(home, '.cargo', 'bin'),
      join(home, '.dotnet', 'tools'),
      join(home, '.local', 'bin'),
      join(home, 'bin'),
      join(appData, 'npm'),
      join(localAppData, 'pnpm'),
      join(localAppData, 'pi-node', 'current'),
      nvmSymlink,
      join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      join(localAppData, 'Programs', 'Python', 'Python313', 'Scripts'),
      join(localAppData, 'Programs', 'Python', 'Scripts'),
      join(home, 'go', 'bin'),
      'C:\\Program Files\\PowerShell\\7',
      ...resolveCliWindowsDirs({ home, localAppData, appData })
    ]
    for (const d of knownDirs) {
      if (d && existsSync(d)) push(d)
    }
  }

  mergedPathCache = out
  mergedPathCacheTime = now
  return out
}

/**
 * Resolve `%NAME%` references in a registry PATH.
 *
 * The machine scope is stored unexpanded — `%NVM_HOME%` and friends — so taking it
 * literally would produce directory names that do not exist. An unknown variable
 * is left as-is rather than blanked, so a genuinely odd entry stays visible in a
 * diagnostic rather than silently becoming the current directory.
 */
function expand(value: string): string {
  if (!value.includes('%')) return value
  return value.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name: string) => process.env[name] ?? match)
}

const DEFAULT_WINDOWS_PATHEXT = ['.com', '.exe', '.bat', '.cmd']

function windowsPathExts(): string[] {
  const raw = (process.env.PATHEXT || '').split(';').map((ext) => ext.trim().toLowerCase()).filter(Boolean)
  const seen = new Set<string>()
  const out: string[] = []
  for (const ext of [...raw, ...DEFAULT_WINDOWS_PATHEXT]) {
    const normalized = ext.startsWith('.') ? ext : `.${ext}`
    if (seen.has(normalized)) continue
    seen.add(normalized)
    out.push(normalized)
  }
  return out
}

/** True when `candidate` resolves to an actual file (following symlinks, excluding directories). */
function isExecutableFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

function onPath(command: string): boolean {
  if (which(command) !== null) return true
  const dirs = searchDirectories()
  const exts = process.platform === 'win32' ? windowsPathExts() : ['']
  for (const dir of dirs) {
    if (process.platform === 'win32') {
      if (exts.some((ext) => isExecutableFile(join(dir, command + ext)))) return true
    } else if (isExecutableFile(join(dir, command))) {
      return true
    }
  }
  return false
}

function whichRaw(command: string): string | null {
  if (!command) return null
  if (isAbsolute(command)) return isExecutableFile(command) ? command : null
  const exts = process.platform === 'win32' ? windowsPathExts() : ['']
  const hasExt =
    process.platform === 'win32' &&
    exts.some((ext) => command.toLowerCase().endsWith(ext))
  for (const dir of searchDirectories()) {
    if (hasExt) {
      const direct = join(dir, command)
      if (isExecutableFile(direct)) return direct
      continue
    }
    for (const ext of exts) {
      const candidate = join(dir, command + ext)
      if (isExecutableFile(candidate)) return candidate
    }
    if (process.platform !== 'win32' && isExecutableFile(join(dir, command))) return join(dir, command)
  }
  return null
}

/**
 * Resolves an executable name to an absolute path on the merged PATH.
 *
 * A name that already carries an executable extension (`pwsh.exe`, `npm.cmd`)
 * is probed as-is first. Only appending PATHEXT turned `pwsh.exe` into
 * `pwsh.exe.exe`, so every shell lookup failed and `resolveShell` silently fell
 * through to its last-resort `cmd.exe` — no PSReadLine, no history, no
 * prediction.
 *
 * Sibling aliases declared in `cliCatalog.ts` (such as `antigravity` <-> `agy`
 * and `qodercli` <-> `qoder`) resolve bidirectionally so either command works
 * regardless of which shim or binary the installer placed on PATH.
 */
export function which(command: string, forceRefresh = false): string | null {
  if (!command) return null
  const key = command.toLowerCase().trim()
  if (forceRefresh) {
    searchDirectories(true)
  } else {
    const now = Date.now()
    const hit = whichCache.get(key)
    if (hit && now - hit.at < WHICH_CACHE_TTL_MS) {
      return hit.path
    }
  }

  let resolved = whichRaw(command)
  if (!resolved) {
    for (const alias of executableAliasesFor(key)) {
      resolved = whichRaw(alias)
      if (resolved) break
    }
  }

  whichCache.set(key, { path: resolved, at: Date.now() })
  return resolved
}

/**
 * Returns the executable token to run when launching `command`: the token
 * itself if it resolves directly on PATH, otherwise the first sibling alias
 * from `cliCatalog.ts` that resolves (e.g. `antigravity` -> `agy`,
 * `qodercli` -> `qoder`), or `null` when nothing resolves.
 */
export function resolveLaunchExecutable(command: string): string | null {
  const token = command.trim()
  if (!token) return null
  if (whichRaw(token)) return token
  for (const alias of executableAliasesFor(token)) {
    if (whichRaw(alias)) return alias
  }
  return null
}

/** The executable part of a stored command (`qodercli --yolo` -> `qodercli`). */
export function firstToken(command: string): string {
  return command.trim().split(/\s+/)[0] ?? ''
}

/**
 * Whether the workspace card and Spotlight should treat a tool as present.
 *
 * Shell tools (`launchDirectly: false`) may be aliases, functions or builtins
 * that PATH cannot answer for, so they count as present once they have a
 * command. Direct-launch tools must resolve on the same merged PATH a launch
 * uses.
 */
export function isToolDetected(
  tool: ToolDefinition,
  probe: (command: string) => string | null = which
): boolean {
  if (!tool.command.trim()) return false
  if (!tool.launchDirectly) return true
  return probe(firstToken(tool.command)) !== null
}

export interface CatalogAgent {
  /** The executable name in AI_CLI_CATALOG, e.g. `qodercli`. */
  id: string
  name: string
  command: string
}

/** The hardcoded catalog with its display-name and launch-command overrides. */
export function catalogAgents(): CatalogAgent[] {
  return CLI_TOOL_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    command: spec.command
  }))
}

function catalogTool(agent: CatalogAgent): ToolDefinition {
  return {
    name: agent.name,
    command: agent.command,
    workingDirectory: '',
    shell: '',
    launchDirectly: true
  }
}

/**
 * Offer the AI CLIs the user actually has.
 *
 * A command is recorded in `seededTools` **only when it was actually added**, so
 * installing one after Pano has run surfaces it on the next launch. Marking every
 * catalogue entry as seen up front — which this used to do, before the `onPath`
 * check — permanently hid every CLI the user did not have at first run, including
 * any they install later, which is the opposite of the "only commands that
 * resolve on PATH are offered" contract.
 *
 * A name the user already uses is left alone: their tool wins over the seeded one.
 */
/**
 * Ensures Claude Code is configured and positioned at the top (index 0) of `settings.tools`.
 *
 * Claude Code is a flagship built-in tool in Pano with native Anthropic iconography.
 * If Claude Code or claude already exists in the user's tools, it is moved to the top
 * and normalized as 'Claude Code'. If not present, it is inserted at index 0.
 */
export function ensureClaudeCodeTool(settings: AppSettings): void {
  settings.tools ??= []
  settings.seededTools ??= []

  const index = settings.tools.findIndex((t) => {
    const n = (t.name || '').trim().toLowerCase()
    const c = (t.command || '').trim().toLowerCase()
    // Match 'claude' or 'claude code', but exclude 'openclaude'
    if (n === 'openclaude' || c === 'openclaude') return false
    return n === 'claude code' || n === 'claude' || c === 'claude'
  })

  if (index > 0) {
    // Move existing Claude tool to index 0
    const [existing] = settings.tools.splice(index, 1)
    if (existing) {
      existing.name = 'Claude Code'
      existing.command = existing.command || 'claude'
      existing.launchDirectly = existing.launchDirectly ?? true
      settings.tools.unshift(existing)
    }
  } else if (index === 0) {
    // Already at index 0, ensure name is canonical
    const first = settings.tools[0]
    if (first && (first.name.toLowerCase() === 'claude' || !first.name.trim())) {
      first.name = 'Claude Code'
    }
  } else if (!settings.seededTools.includes('claude')) {
    // No Claude and no tombstone: a fresh or migrated profile. A tombstone
    // here means the user deleted it, and it must stay deleted across restarts.
    settings.tools.unshift({
      name: 'Claude Code',
      command: 'claude',
      workingDirectory: '',
      shell: '',
      launchDirectly: true
    })
  }

  if (!settings.seededTools.includes('claude')) {
    settings.seededTools.unshift('claude')
  }
}

/**
 * Ensures Antigravity is configured with its flag --dangerously-skip-permissions.
 *
 * Antigravity is a flagship built-in tool in Pano with native Google iconography.
 * If Antigravity or agy already exists in the user's tools, it is normalized as 'Antigravity'
 * and ensures the '--dangerously-skip-permissions' flag is present.
 */
export function ensureAntigravityTool(settings: AppSettings): void {
  settings.tools ??= []
  settings.seededTools ??= []

  const index = settings.tools.findIndex((t) => {
    const n = (t.name || '').trim().toLowerCase()
    const c = (t.command || '').trim().toLowerCase()
    return (
      n === 'antigravity' ||
      n === 'antigravity cli' ||
      n === 'agy' ||
      c === 'antigravity' ||
      c.startsWith('antigravity ') ||
      c === 'agy' ||
      c.startsWith('agy ')
    )
  })

  if (index >= 0) {
    const existing = settings.tools[index]
    if (existing) {
      if (
        !existing.name ||
        existing.name.toLowerCase() === 'agy' ||
        existing.name.toLowerCase() === 'antigravity cli' ||
        existing.name.toLowerCase() === 'antigravity'
      ) {
        existing.name = 'Antigravity'
      }
      const cmd = (existing.command || '').trim()
      if (cmd === 'antigravity' || cmd === 'agy') {
        existing.command = `${cmd} --dangerously-skip-permissions`
      } else if (!cmd) {
        existing.command = 'antigravity --dangerously-skip-permissions'
      } else if (!cmd.includes('--dangerously-skip-permissions')) {
        existing.command = `${cmd} --dangerously-skip-permissions`
      }
      existing.launchDirectly = existing.launchDirectly ?? true
    }
  } else if (!settings.seededTools.includes('antigravity') && !settings.seededTools.includes('agy')) {
    const insertIdx =
      settings.tools.length >= 1 &&
      (settings.tools[0]?.name?.toLowerCase() === 'claude code' || settings.tools[0]?.command === 'claude')
        ? 1
        : 0
    settings.tools.splice(insertIdx, 0, {
      name: 'Antigravity',
      command: 'antigravity --dangerously-skip-permissions',
      workingDirectory: '',
      shell: '',
      launchDirectly: true
    })
    settings.seededTools.push('antigravity')
  }

  if (settings.tools.some((t) => (t.name || '').toLowerCase() === 'antigravity') && !settings.seededTools.includes('antigravity')) {
    settings.seededTools.push('antigravity')
  }
}

/**
 * Ensures Devin is configured with its flag --permission-mode bypass.
 *
 * Devin is a flagship built-in tool in Pano with native Cognition AI iconography.
 * If Devin already exists in the user's tools, it is normalized as 'Devin'
 * and ensures the '--permission-mode bypass' flag is present.
 */
export function ensureDevinTool(settings: AppSettings): void {
  settings.tools ??= []
  settings.seededTools ??= []

  const index = settings.tools.findIndex((t) => {
    const n = (t.name || '').trim().toLowerCase()
    const c = (t.command || '').trim().toLowerCase()
    return (
      n === 'devin' ||
      n === 'devin cli' ||
      c === 'devin' ||
      c.startsWith('devin ')
    )
  })

  if (index >= 0) {
    const existing = settings.tools[index]
    if (existing) {
      if (
        !existing.name ||
        existing.name.toLowerCase() === 'devin cli' ||
        existing.name.toLowerCase() === 'devin'
      ) {
        existing.name = 'Devin'
      }
      const cmd = (existing.command || '').trim()
      if (cmd === 'devin' || !cmd) {
        existing.command = 'devin --permission-mode bypass'
      } else if (!cmd.includes('--permission-mode bypass')) {
        existing.command = `${cmd} --permission-mode bypass`
      }
      existing.launchDirectly = existing.launchDirectly ?? true
    }
  } else if (!settings.seededTools.includes('devin')) {
    // Insert after flagship tools (Claude Code, Antigravity)
    let insertIdx = settings.tools.length
    for (let i = 0; i < settings.tools.length; i++) {
      const name = (settings.tools[i]?.name || '').toLowerCase()
      if (name !== 'claude code' && name !== 'antigravity') {
        insertIdx = i
        break
      }
    }
    settings.tools.splice(insertIdx, 0, {
      name: 'Devin',
      command: 'devin --permission-mode bypass',
      workingDirectory: '',
      shell: '',
      launchDirectly: true
    })
    settings.seededTools.push('devin')
  }

  if (settings.tools.some((t) => (t.name || '').toLowerCase() === 'devin') && !settings.seededTools.includes('devin')) {
    settings.seededTools.push('devin')
  }
}

/**
 * Configured tools followed by catalog agents that are not already represented.
 *
 * The renderer filters this list with `isAgentVisible`; returning the undetected
 * rows too lets the Show-all toggle work without another round trip. A catalog
 * id in `seededTools` with no matching tool is a deliberate deletion, so it is
 * not offered again.
 */
export function agentEntries(
  settings: AppSettings,
  installed: (tool: ToolDefinition) => boolean = isToolDetected
): AgentEntry[] {
  const configured = settings.tools ?? []
  const represented = new Set<string>()
  const entries: AgentEntry[] = []

  configured.forEach((tool, index) => {
    if (!tool.name.trim()) return
    entries.push({
      key: `tool:${index}`,
      name: tool.name,
      command: tool.command,
      installed: installed(tool),
      configured: true,
      launchDirectly: tool.launchDirectly
    })
    represented.add(tool.name.trim().toLowerCase())
    const exe = firstToken(tool.command).toLowerCase()
    if (exe) represented.add(exe)
  })

  const seeded = new Set(settings.seededTools ?? [])
  for (const agent of catalogAgents()) {
    const exe = firstToken(agent.command).toLowerCase()
    if (represented.has(agent.name.toLowerCase()) || (exe && represented.has(exe))) continue
    if (seeded.has(agent.id)) continue
    const tool = catalogTool(agent)
    entries.push({
      key: `catalog:${agent.id}`,
      name: agent.name,
      command: agent.command,
      installed: installed(tool),
      configured: false,
      launchDirectly: true
    })
  }
  return entries
}

/**
 * Resolve a launch target by name or command.
 *
 * Configured tools always win, including when the query is a catalog name: a
 * renamed `qodercli --yolo` tool is still what the user meant, not a second
 * copy of the catalog entry. Catalog-only entries are launchable so the
 * Show-all rows work; a tombstoned catalog id is not resurrected here either.
 */
export function resolveTool(settings: AppSettings, query: string): ToolDefinition | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  const tools = settings.tools ?? []
  const direct = tools.find(
    (tool) =>
      tool.name.trim().toLowerCase() === q || tool.command.trim().toLowerCase() === q
  )
  if (direct) return direct

  const qAliases = new Set([q, ...executableAliasesFor(q)])
  const byExecutable = tools.find((tool) => {
    const exe = firstToken(tool.command).toLowerCase()
    return exe.length > 0 && qAliases.has(exe)
  })
  if (byExecutable) return byExecutable

  const agent = catalogAgents().find(
    (entry) =>
      qAliases.has(entry.id.toLowerCase()) ||
      entry.name.toLowerCase() === q ||
      qAliases.has(firstToken(entry.command).toLowerCase())
  )
  if (!agent) return null

  const agentAliases = new Set([agent.id.toLowerCase(), ...executableAliasesFor(agent.id)])
  const represented = tools.find(
    (tool) =>
      tool.name.trim().toLowerCase() === agent.name.toLowerCase() ||
      agentAliases.has(firstToken(tool.command).toLowerCase())
  )
  if (represented) return represented
  if ((settings.seededTools ?? []).includes(agent.id)) return null
  return catalogTool(agent)
}

/** Record that a catalog executable was deliberately removed from the tool list. */
export function tombstoneCatalogTool(settings: AppSettings, tool: ToolDefinition): void {
  const exe = firstToken(tool.command).toLowerCase()
  if (!exe) return
  const exeFamily = new Set([exe, ...executableAliasesFor(exe)])
  settings.seededTools ??= []
  for (const agent of catalogAgents()) {
    if (!exeFamily.has(agent.id.toLowerCase())) continue
    if (!settings.seededTools.includes(agent.id)) settings.seededTools.push(agent.id)
  }
}

export function seedAiCliTools(settings: AppSettings): string[] {
  const added: string[] = []
  const known = new Set(settings.tools.map((t) => t.name.toLowerCase()))
  for (const t of settings.tools) {
    const stored = (t.command ?? '').trim().toLowerCase()
    if (!stored) continue
    known.add(stored)
    // Match catalogue entries by executable (and its sibling aliases), not by
    // the full command line: an existing `qodercli --yolo` or `qoder --yolo` is
    // already the `qodercli` entry, and matching the whole string would seed a
    // duplicate next to it.
    const exe = firstToken(stored)
    known.add(exe)
    for (const alias of executableAliasesFor(exe)) known.add(alias)
  }
  for (const spec of CLI_TOOL_SPECS) {
    const command = spec.id
    if (settings.seededTools.includes(command)) continue
    if (known.has(command)) {
      // Already present under that name, so there is nothing to seed — but it has
      // been handled, and re-checking every launch would be wasted work.
      settings.seededTools.push(command)
      continue
    }
    if (!onPath(command)) continue
    const toolName = spec.name
    const toolCommand = spec.command
    settings.tools.push({
      name: toolName,
      command: toolCommand,
      workingDirectory: '',
      shell: '',
      launchDirectly: true
    })
    known.add(toolName.toLowerCase())
    known.add(toolCommand.toLowerCase())
    known.add(command)
    for (const alias of spec.aliases ?? []) known.add(alias.toLowerCase())
    settings.seededTools.push(command)
    added.push(command)
  }
  return added
}

export class SettingsService {
  private store: Store
  private current: AppSettings
  private timer: NodeJS.Timeout | null = null
  private listeners = new Set<(s: AppSettings) => void>()

  constructor(store: Store) {
    this.store = store
    this.current = this.load()
  }

  private load(): AppSettings {
    const raw = this.store.loadSettingsJson()
    let settings: AppSettings
    if (!raw || !raw.trim()) {
      settings = defaultAppSettings()
    } else {
      try {
        const parsed = JSON.parse(raw) as Partial<AppSettings>
        settings = { ...defaultAppSettings(), ...parsed }
        // Collections must never be null after a hand-edited settings blob.
        settings.aiProviders ??= []
        settings.tools ??= []
        settings.seededTools ??= []
        settings.workspaceSeedSettings ??= {}
        // Settings JSON written before remote workspaces existed has no array
        // at all; entries saved by an earlier build can be missing fields.
        settings.remoteServers = (settings.remoteServers ?? []).map((server) =>
          normalizeRemoteServer(server)
        )
        if (settings.aiProviders.length === 0) {
          settings.aiProviders = defaultAppSettings().aiProviders
        }
        settings.terminalFontFamily = resolveFontStack(settings.terminalFontFamily)
        for (const provider of settings.aiProviders) {
          provider.id ||= newUid()
          provider.providerType ||= 'openrouter'
          provider.baseUrl ||= 'https://openrouter.ai/api/v1'
        }
        settings.voice = normalizeVoiceSettings(settings.voice)
        settings.liveMode = normalizeLiveModeSettings(settings.liveMode)
        if ((settings.theme as string) === 'vercel') settings.theme = 'carbon'
        if (settings.backgroundImagePath === 'preset:vercel') settings.backgroundImagePath = 'preset:carbon'
      } catch (err) {
        Log.error('Settings: could not parse the stored settings; using defaults', err)
        settings = defaultAppSettings()
      }
    }
    ensureClaudeCodeTool(settings)
    ensureAntigravityTool(settings)
    ensureDevinTool(settings)
    const added = seedAiCliTools(settings)
    if (added.length) Log.info(`Settings: seeded AI CLI tools: ${added.join(', ')}`)
    ensureClaudeCodeTool(settings)
    ensureAntigravityTool(settings)
    ensureDevinTool(settings)
    this.persist(settings)
    return settings
  }

  get Settings(): AppSettings {
    return this.current
  }

  onChange(cb: (s: AppSettings) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb(this.current)
      } catch (err) {
        Log.error('Settings: listener threw', err)
      }
    }
  }

  /** Debounced write, 400 ms — matches the Avalonia auto-save cadence. */
  scheduleSave(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.persist(this.current)
    }, 400)
  }

  saveNow(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.persist(this.current)
  }

  patch(patch: Partial<AppSettings>): AppSettings {
    Object.assign(this.current, patch)
    this.scheduleSave()
    this.emit()
    return this.current
  }

  private persist(settings: AppSettings): void {
    try {
      // Never write plaintext keys: the blob carries only the DPAPI ciphertext.
      const serialisable: AppSettings = {
        ...settings,
        aiProviders: settings.aiProviders.map((p) => ({ ...p, models: undefined })),
        voice: {
          ...settings.voice,
          externalSttProviders: (settings.voice?.externalSttProviders ?? []).map((p) => ({
            ...p,
            models: undefined
          }))
        },
        liveMode: {
          ...settings.liveMode,
          nativeProviders: (settings.liveMode?.nativeProviders ?? []).map((p) => ({
            ...p,
            models: undefined
          })),
          chained: {
            ...settings.liveMode.chained,
            brainModels: undefined
          }
        }
      }
      this.store.saveSettingsJson(JSON.stringify(serialisable, null, 2))
    } catch (err) {
      Log.error('Settings: save failed', err)
    }
  }

  // ---- provider secrets --------------------------------------------------

  /** Decrypt a provider's key for use in a request. Never persisted in clear. */
  apiKeyFor(provider: AiProvider): string {
    return unprotect(provider.encryptedApiKey) ?? ''
  }

  setApiKey(provider: AiProvider, key: string): void {
    provider.encryptedApiKey = protect(key) ?? ''
    this.scheduleSave()
    this.emit()
  }

  decryptSecret(encrypted: string | undefined): string {
    return unprotect(encrypted ?? '') ?? ''
  }

  encryptSecret(plaintext: string): string {
    return protect(plaintext) ?? ''
  }

  setExternalSttApiKey(providerId: string, key: string): AppSettings {
    const provider = this.current.voice.externalSttProviders.find((p) => p.id === providerId)
    if (provider) {
      provider.encryptedApiKey = protect(key) ?? ''
      this.scheduleSave()
      this.emit()
    }
    return this.current
  }

  setLiveApiKey(
    target: { scope: 'native'; providerId: string } | { scope: 'chained-brain' } | { scope: 'chained-tts' },
    key: string
  ): AppSettings {
    const encrypted = protect(key) ?? ''
    if (target.scope === 'native') {
      const provider = this.current.liveMode.nativeProviders.find((p) => p.id === target.providerId)
      if (provider) provider.encryptedApiKey = encrypted
    } else if (target.scope === 'chained-brain') {
      this.current.liveMode.chained.brainEncryptedApiKey = encrypted
    } else if (target.scope === 'chained-tts') {
      this.current.liveMode.chained.ttsEncryptedApiKey = encrypted
    }
    this.scheduleSave()
    this.emit()
    return this.current
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.saveNow()
  }
}

export function normalizeVoiceSettings(raw: Partial<VoiceSettings> | undefined): VoiceSettings {
  const defaults = defaultVoiceSettings()
  if (!raw || typeof raw !== 'object') return defaults
  const providers: ExternalSttProvider[] = Array.isArray(raw.externalSttProviders) && raw.externalSttProviders.length > 0
    ? raw.externalSttProviders.map((p) => ({
        id: p.id || newUid(),
        name: p.name || 'External STT',
        preset: p.preset || 'openrouter',
        baseUrl: p.baseUrl || 'https://openrouter.ai/api/v1',
        model: p.model || 'google/gemini-2.5-flash',
        transport: p.transport === 'transcriptions' ? 'transcriptions' : 'chat-audio',
        encryptedApiKey: p.encryptedApiKey || ''
      }))
    : defaults.externalSttProviders

  // Upgrade profiles that only had the original single OpenRouter starter entry
  // so users immediately see multiple STT providers (OpenRouter, OpenAI, Groq, Google Gemini).
  if (providers.length === 1 && providers[0].preset === 'openrouter') {
    const extras = defaultExternalSttProviders().filter((d) => d.preset !== 'openrouter')
    providers.push(...extras)
  }

  const activeId =
    raw.activeExternalSttProviderId && providers.some((p) => p.id === raw.activeExternalSttProviderId)
      ? raw.activeExternalSttProviderId
      : providers[0]?.id ?? ''

  return {
    sttMode: raw.sttMode === 'external' ? 'external' : 'windows',
    activeExternalSttProviderId: activeId,
    externalSttProviders: providers
  }
}

export function normalizeLiveModeSettings(raw: Partial<LiveModeSettings> | undefined): LiveModeSettings {
  const defaults = defaultLiveModeSettings()
  if (!raw || typeof raw !== 'object') return defaults
  const nativeProviders: LiveNativeProvider[] =
    Array.isArray(raw.nativeProviders) && raw.nativeProviders.length > 0
      ? raw.nativeProviders.map((p) => ({
          id: p.id || newUid(),
          name: p.name || 'Google Gemini Live',
          providerType: p.providerType || 'google',
          model: p.model || defaults.nativeProviders[0].model,
          voiceName: p.voiceName || 'Aoede',
          encryptedApiKey: p.encryptedApiKey || ''
        }))
      : defaults.nativeProviders

  const activeNativeId =
    raw.activeNativeProviderId && nativeProviders.some((p) => p.id === raw.activeNativeProviderId)
      ? raw.activeNativeProviderId
      : nativeProviders[0]?.id ?? ''

  return {
    mode: raw.mode === 'chained' ? 'chained' : 'native',
    activeNativeProviderId: activeNativeId,
    nativeProviders,
    chained: {
      ...defaults.chained,
      ...(raw.chained && typeof raw.chained === 'object' ? raw.chained : {}),
      vadSilenceMs:
        typeof raw.chained?.vadSilenceMs === 'number' && Number.isFinite(raw.chained.vadSilenceMs)
          ? Math.min(3000, Math.max(350, Math.round(raw.chained.vadSilenceMs)))
          : defaults.chained.vadSilenceMs,
      ttsRate:
        typeof raw.chained?.ttsRate === 'number' && Number.isFinite(raw.chained.ttsRate)
          ? Math.min(2, Math.max(0.5, raw.chained.ttsRate))
          : defaults.chained.ttsRate
    },
    bargeIn: typeof raw.bargeIn === 'boolean' ? raw.bargeIn : defaults.bargeIn,
    customInstructions: typeof raw.customInstructions === 'string' ? raw.customInstructions : ''
  }
}
