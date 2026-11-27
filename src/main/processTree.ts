/**
 * Foreground-process discovery for a pane header.
 *
 * The name shown under a pane's nickname is the deepest thing running inside it —
 * the program the user is actually looking at, and what the agent reads as
 * `running-program`. It is not the shell the pane was spawned with.
 *
 * ## Why one native snapshot for the whole machine, not one per pane
 *
 * The process list comes from native Win32 `CreateToolhelp32Snapshot` via the
 * `win_sys` N-API addon (no PowerShell or WMI child process). Only when the
 * winning foreground process is an interpreter (`node`, `python`, `bun`, etc.)
 * do we lazily query its command line via `NtQueryInformationProcess`
 * (`ProcessCommandLineInformation`, `PROCESS_QUERY_LIMITED_INFORMATION`).
 * The snapshot runs once per refresh cycle and the traversal happens here, in
 * TypeScript, against a shared snapshot. Cost is independent of how many panes
 * are open, and zero LOLBins are spawned.
 *
 * ## Why the traversal is fussier than a plain BFS
 *
 * Three classes of process have to be handled differently:
 *
 *  - **Console helpers** (`conhost`, `openconsole`, `winpty-agent`) are the
 *    deepest descendant of nearly every ConPTY shell — that is what a pseudoconsole
 *    *is* — so reporting the deepest node verbatim meant most panes read
 *    "conhost". They are skipped entirely.
 *  - **Shells** (`pwsh`, `powershell`, `cmd`, `bash`, …) are traversed *through*
 *    but never *selected*: a shell is a container, not a program, and an idle
 *    pane should show nothing rather than its own interpreter. This also means a
 *    pane that has not been used yet gets a blank subtitle, which is honest.
 *  - At equal depth the **newest** process wins, because a sibling that started
 *    later is the one the user launched most recently.
 *
 * The result is cached briefly and failures degrade to '' rather than throwing: a
 * pane header must never be able to break a pane.
 */
import { basename } from 'node:path'
import { Log } from './util/log'
import { getWinSys } from './winSys'

/** Long enough to coalesce every pane in a tick, short enough to feel live. */
const CACHE_MS = 1500

/**
 * Processes that are part of the pseudoconsole plumbing rather than the user's
 * work. Reporting one of these is always wrong, and `conhost` in particular is the
 * deepest node under every shell on Windows.
 */
const IGNORED_NAMES = new Set([
  'conhost',
  'openconsole',
  'winpty-agent',
  'wslhost',
  'wslrelay',
  'wslservice',
  'wsl.exe'
])

/**
 * Shells: containers, never the answer. Traversed, not selected.
 *
 * `cmd` is here rather than in `IGNORED_NAMES` on purpose: `cmd /c some-tool.exe`
 * is how a `.cmd` shim launches its target, and the traversal has to walk through
 * the shell to reach that target.
 */
const SHELL_NAMES = new Set([
  'pwsh',
  'powershell',
  'powershell_ise',
  'cmd',
  'bash',
  'sh',
  'zsh',
  'fish',
  'nu',
  'elvish',
  'xonsh',
  'csh',
  'tcsh',
  'dash',
  'ksh',
  'busybox',
  'screen',
  'tmux'
])

export interface ProcNode {
  name: string
  parent: number
  pid: number
  /** Full command line. Needed because the image name alone is not enough. */
  cmd: string
}

/**
 * Interpreters whose image name says nothing about what is actually running.
 *
 * `opencode`, `claude`, `eslint`, `tsc` and every other Node CLI is a `node.exe`
 * running a script, so the image name collapses the whole npm ecosystem to one
 * label. The pane header and the agent's `running-program=` both report the image
 * name, so without this every Node tool in every workspace reads as `node` —
 * useless for telling two panes apart, which is the entire point of the subtitle.
 *
 * The script argument is what identifies the program, so it is read from the
 * command line instead of the image.
 */
const INTERPRETER_NAMES = new Set([
  'node',
  'nodejs',
  'bun',
  'deno',
  'python',
  'python3',
  'pythonw',
  'py',
  'java',
  'ruby',
  'php',
  'dotnet',
  'uv',
  'uvx',
  'perl',
  'lua',
  'rscript'
])

/**
 * Suffixes that belong to the harness rather than the program.
 *
 * `npm` is really `node npm-cli.js`; without this the pane would read `npm-cli`.
 */
const HARNESS_SUFFIX = /-(?:cli|cmd)$/i

/** Snapshot of the whole process table, shared by every caller in a cycle. */
let snapshot: { at: number; nodes: Map<number, ProcNode>; children: Map<number, ProcNode[]> } | null = null
let pendingSnapshot: Promise<{ nodes: Map<number, ProcNode>; children: Map<number, ProcNode[]> }> | null = null
/** Per-pid resolution results, so N panes in one cycle cost one query. */
const cache = new Map<number, { at: number; name: string }>()

export function buildChildrenIndex(nodes: Map<number, ProcNode>): Map<number, ProcNode[]> {
  const children = new Map<number, ProcNode[]>()
  for (const node of nodes.values()) {
    let list = children.get(node.parent)
    if (!list) {
      list = []
      children.set(node.parent, list)
    }
    list.push(node)
  }
  return children
}

async function loadSnapshot(): Promise<{ nodes: Map<number, ProcNode>; children: Map<number, ProcNode[]> }> {
  if (snapshot && Date.now() - snapshot.at < CACHE_MS) return snapshot
  if (pendingSnapshot) return pendingSnapshot

  pendingSnapshot = (async () => {
    const nodes = new Map<number, ProcNode>()
    const children = new Map<number, ProcNode[]>()
    if (process.platform === 'win32') {
      try {
        const entries = getWinSys()?.listProcesses() ?? []
        for (const e of entries) {
          if (!Number.isFinite(e.pid) || !Number.isFinite(e.parent)) continue
          const node: ProcNode = {
            pid: e.pid,
            parent: e.parent,
            name: shortProcessName(e.name),
            cmd: ''
          }
          nodes.set(e.pid, node)
          let list = children.get(e.parent)
          if (!list) {
            list = []
            children.set(e.parent, list)
          }
          list.push(node)
        }
      } catch (err) {
        Log.debug('ProcessTree: native process snapshot failed', err)
      }
    }
    snapshot = { at: Date.now(), nodes, children }
    return snapshot
  })().finally(() => {
    pendingSnapshot = null
  })

  return pendingSnapshot
}



/**
 * Pick the one descendant `ProcNode` of `rootPid` worth naming, or `null` for an idle shell.
 *
 * Breadth-first, shells and pseudoconsole helpers traversed *through* but never
 * reported. The **shallowest** real program wins, not the deepest; at equal
 * depth the newer `pid` wins as a stable tie-break between siblings.
 */
export function selectForegroundNode(
  nodes: Map<number, ProcNode>,
  rootPid: number,
  childrenIndex?: Map<number, ProcNode[]>
): ProcNode | null {
  if (!nodes.has(rootPid)) return null

  let bestNode: ProcNode | null = null
  let bestDepth = Number.MAX_SAFE_INTEGER
  let bestPid = -1

  const childrenMap = childrenIndex ?? buildChildrenIndex(nodes)

  // Breadth-first, so "shallowest" is well defined and the walk cannot loop.
  const queue: Array<{ node: ProcNode; depth: number }> = [{ node: nodes.get(rootPid) as ProcNode, depth: 0 }]
  const seen = new Set<number>([rootPid])

  while (queue.length > 0) {
    const { node, depth } = queue.shift() as { node: ProcNode; depth: number }

    const children = childrenMap.get(node.pid) ?? []
    for (const child of children) {
      if (seen.has(child.pid)) continue
      seen.add(child.pid)
      queue.push({ node: child, depth: depth + 1 })

      if (IGNORED_NAMES.has(child.name)) continue
      if (SHELL_NAMES.has(child.name)) continue

      const childDepth = depth + 1
      // At equal depth the newer pid wins, purely as a stable tie-break between
      // siblings.
      if (childDepth < bestDepth || (childDepth === bestDepth && child.pid > bestPid)) {
        bestNode = child
        bestDepth = childDepth
        bestPid = child.pid
      }
    }
  }
  return bestNode
}

function isInterpreterName(name: string): boolean {
  if (!name) return false
  const clean = stripProcessVersion(name.toLowerCase())
  return INTERPRETER_NAMES.has(name) || INTERPRETER_NAMES.has(clean)
}

/**
 * Pick the one descendant of `rootPid` worth naming, or `''` for an idle shell.
 *
 * Kept alongside `selectForegroundNode` so synthetic process-tree unit tests can
 * resolve directly from pre-populated `ProcNode.cmd` fields.
 */
export function selectForeground(
  nodes: Map<number, ProcNode>,
  rootPid: number,
  childrenIndex?: Map<number, ProcNode[]>
): string {
  const bestNode = selectForegroundNode(nodes, rootPid, childrenIndex)
  return bestNode ? displayName(bestNode.name, bestNode.cmd) : ''
}

/** @returns the reportable descendant of `pid`'s tree, or '' when there is none. */
export async function foregroundProcessName(pid: number): Promise<string> {
  if (!pid || pid <= 0) return ''
  const hit = cache.get(pid)
  const now = Date.now()
  if (hit && now - hit.at < CACHE_MS) return hit.name

  const snap = await loadSnapshot()
  const winner = selectForegroundNode(snap.nodes, pid, snap.children)
  if (!winner) {
    cache.set(pid, { at: now, name: '' })
    return ''
  }
  if (!winner.cmd && process.platform === 'win32' && isInterpreterName(winner.name)) {
    winner.cmd = getWinSys()?.getProcessCommandLine(winner.pid) ?? ''
  }
  const best = displayName(winner.name, winner.cmd)
  cache.set(pid, { at: now, name: best })
  return best
}

/** Strip the directory and extension: `C:\...\pwsh.exe` -> `pwsh`. */
export function shortProcessName(full: string): string {
  if (!full) return ''
  const base = basename(full.replace(/\\/g, '/'))
  return base.replace(/\.(exe|cmd|bat|com)$/i, '').toLowerCase()
}

/**
 * Split a Windows command line into arguments.
 *
 * A real tokenizer, not `split(' ')`, because every Node CLI on Windows is
 * installed with a path containing a space — `C:\Users\First Last\AppData\...` —
 * and splitting on spaces turns `node C:\Users\First Last\...\opencode.js` into
 * three arguments and yields `last` as the program name.
 *
 * Handles the three quoting forms `CommandLineToArgvW` produces: double quotes,
 * backslash-escaped quotes, and backslash-escaped backslashes before a quote.
 */
export function splitCommandLine(cmd: string): string[] {
  const out: string[] = []
  let current = ''
  let quoted = false
  let started = false

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (ch === '\\') {
      // A run of backslashes: an even count before a quote is literal, an odd
      // count escapes the quote.
      let slashes = 0
      while (cmd[i] === '\\') {
        slashes++
        i++
      }
      if (cmd[i] === '"') {
        current += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 1) {
          current += '"'
          i++
        } else {
          quoted = !quoted
        }
      } else {
        current += '\\'.repeat(slashes)
      }
      i-- // the loop's own increment resumes after the consumed run
      started = true
      continue
    }
    if (ch === '"') {
      quoted = !quoted
      started = true
      continue
    }
    if (!quoted && /\s/.test(ch)) {
      if (started) {
        out.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += ch
    started = true
  }
  if (started) out.push(current)
  return out
}

/**
 * Flags whose value is an inline program rather than a script path.
 *
 * `node -e "require('x')"` has no script at all, and treating the code as one
 * would name the pane `require('x')`. Skipping the value alongside the flag is what
 * makes the fallback to `node` reachable for the case it exists for.
 */
const INLINE_PROGRAM_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '--require', '-r'])

/**
 * Strips version suffixes like `-1.1.83`, `-v2.0`, `@1.0.0` from executable and script names.
 */
export function stripProcessVersion(name: string): string {
  if (!name) return ''
  return name
    .replace(/\.(exe|cmd|bat|com)$/i, '')
    .replace(/[-_@.](?:v)?\d+(?:\.\d+)*(?:-[a-z0-9.]+)?$/i, '')
    .trim()
}

/**
 * The name to show for a process, preferring the program over its interpreter.
 *
 * `node C:\...\opencode\bin\opencode.js --model x` reads as `opencode`, not
 * `node`. Anything that is not an interpreter is already its own best name and is
 * returned untouched, so this only ever *adds* information.
 *
 * Falls back to the image name whenever the command line is unavailable or names no
 * script — `node -e`, a stripped process line, an interpreter REPL. A wrong guess
 * would be worse than the plain image name, which at least is honest.
 *
 * Extensionless scripts are accepted: a `.bun` or `pnpm` shim points at
 * `bin/opencode` with no extension at all, and that is a common enough shape that
 * requiring a dot would leave the most common case unnamed.
 */
export function displayName(imageName: string, cmd: string): string {
  if (!imageName) return ''
  const cleanImage = stripProcessVersion(imageName.toLowerCase())
  if (cleanImage === 'agy' || cleanImage === 'antigravity') return 'Antigravity'
  if (cleanImage === 'devin') return 'Devin'
  if (cleanImage === 'qodercli' || cleanImage === 'qoder') return 'Qoder CLI'
  if (!INTERPRETER_NAMES.has(imageName) && !INTERPRETER_NAMES.has(cleanImage)) {
    return cleanImage || imageName
  }
  if (!cmd) return cleanImage || imageName

  const args = splitCommandLine(cmd)
  // Drop argv[0] — the interpreter itself, which may be a full quoted path.
  for (let i = 1; i < args.length; i++) {
    const arg = args[i].replace(/^["']|["']$/g, '')
    if (arg === '--') continue
    if (INLINE_PROGRAM_FLAGS.has(arg)) {
      // The next argument is the program itself, not a path to one.
      i++
      continue
    }
    if (arg.startsWith('-')) continue

    const base = basename(arg.replace(/\\/g, '/'))
    if (!base || base === '.' || base === '/') continue
    const stemRaw = base.replace(/\.[^.]+$/, '').replace(HARNESS_SUFFIX, '').toLowerCase()
    const stem = stripProcessVersion(stemRaw)
    if (stem === 'agy' || stem === 'antigravity') return 'Antigravity'
    if (stem === 'devin') return 'Devin'
    if (stem === 'qodercli' || stem === 'qoder') return 'Qoder CLI'
    return stem || imageName
  }
  return cleanImage || imageName
}

/**
 * Drop the snapshot and the per-pid cache.
 *
 * Called when a pane's process exits, so a reopened pane does not show the name
 * of whatever the dead process was.
 */
export function clearProcessCache(pid?: number): void {
  if (pid === undefined) {
    cache.clear()
    snapshot = null
    pendingSnapshot = null
    return
  }
  cache.delete(pid)
}