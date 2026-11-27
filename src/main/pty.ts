/**
 * PTY session registry. Wraps node-pty (which drives ConPTY on Windows) with the
 * environment handling, shell resolution and exit bookkeeping from
 * `Services/ConPtyTerminal.cs` and `ViewModels/TerminalToolViewModel.cs`.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { IPty } from 'node-pty'
import type { TerminalThemeSpec } from '../shared/protocol'
import { Log } from './util/log'
import { searchDirectories, which } from './settings'
import { CapResponder } from './capabilities'
import { clearProcessCache, foregroundProcessName, shortProcessName } from './processTree'
import { getWinSys } from './winSys'

/**
 * Terminate one or more root PTY PIDs *and* their entire descendant process tree
 * (`bun.exe`, `opencode`, `claude`, `node.exe` MCP servers, `OpenConsole.exe`, etc.).
 *
 * On Windows this uses the native `win_sys` addon (`CreateToolhelp32Snapshot` +
 * `TerminateProcess` in post-order) directly in-process in <1 ms instead of
 * spawning external killer binaries.
 */
function killProcessTrees(pids: number[], _sync: boolean): void {
  const valid = [...new Set(pids.filter((pid) => Number.isFinite(pid) && pid > 0))]
  if (valid.length === 0) return

  if (process.platform === 'win32') {
    try {
      getWinSys()?.killProcessTree(valid)
    } catch {
      /* best effort on exit */
    }
    return
  }

  for (const pid of valid) {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      /* not a process-group leader */
    }
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already exited */
    }
  }
}

export interface ResolvedShell {
  file: string
  args: string[]
  label: string
}

/**
 * `ResolveShell` from the Avalonia build: named aliases first, then a direct
 * program if the preference is neither blank nor a known shell, then the first
 * PowerShell/cmd on PATH.
 */
export function resolveShell(preference: string | null | undefined): ResolvedShell {
  const pref = (preference ?? '').trim()
  const normalized = pref.toLowerCase().replace(/\.exe$/, '')

  switch (normalized) {
    case 'pwsh':
    case 'powershell': {
      const pwsh = which('pwsh.exe')
      if (pwsh) return { file: pwsh, args: ['-NoLogo'], label: 'pwsh' }
      return { file: 'powershell.exe', args: ['-NoLogo'], label: 'powershell' }
    }
    case 'windowspowershell':
      return { file: 'powershell.exe', args: ['-NoLogo'], label: 'powershell' }
    case 'cmd':
      return { file: 'cmd.exe', args: [], label: 'cmd' }
    case 'bash': {
      const found = which('bash.exe')
      if (found) return { file: found, args: ['--login', '-i'], label: 'bash' }
      break
    }
    case 'zsh': {
      const found = which('zsh.exe')
      if (found) return { file: found, args: ['-i'], label: 'zsh' }
      break
    }
    default:
      break
  }

  if (pref && !['terminal', ''].includes(normalized)) {
    // Not a shell alias — treat the preference as a program to launch directly.
    const direct = resolveDirectProgram(pref)
    if (direct) return direct
  }

  for (const candidate of ['pwsh.exe', 'powershell.exe', 'cmd.exe']) {
    const found = which(candidate)
    if (found) {
      return candidate === 'cmd.exe'
        ? { file: 'cmd.exe', args: [], label: 'cmd' }
        : { file: found, args: ['-NoLogo'], label: candidate.replace('.exe', '') }
    }
  }
  return { file: 'cmd.exe', args: [], label: 'cmd' }
}

/**
 * Launch a program without a shell prompt. `.cmd`/`.bat` have no executable
 * bit on Windows, so they are wrapped in `cmd.exe /c`.
 */
export function resolveDirectProgram(command: string): ResolvedShell | null {
  const cmd = command.trim()
  if (!cmd) return null
  if (/\.(cmd|bat)$/i.test(cmd)) {
    const full = isAbsolute(cmd) ? cmd : which(cmd)
    if (!full) return null
    return { file: 'cmd.exe', args: ['/c', `"${full}"`], label: shortProcessName(full) }
  }
  const full = isAbsolute(cmd) ? (existsSync(cmd) ? cmd : null) : which(cmd)
  if (!full) return null
  const [file, ...args] = tokenize(full)
  return { file, args, label: shortProcessName(full) }
}

/** Split a command line on whitespace, honouring single and double quotes. */
export function tokenize(command: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(command))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

/**
 * node-pty inherits the parent environment. The Avalonia build replaced `PATH`
 * with a merge of the process, machine and user PATH because an app launched
 * from an elevated install otherwise loses `%APPDATA%\npm`, where the AI CLIs
 * live. We do the same.
 *
 * On Windows, we sanitize any casing variations of `PATH` (such as `Path`)
 * from the inherited environment so that `CreateProcessW` doesn't pick up
 * an unmerged parent `Path` before our complete merged `PATH`.
 */
export function buildEnvironment(sessionUid?: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^PATH$/i.test(key)) {
      env[key] = value
    }
  }
  const mergedDirs = searchDirectories(true)
  const pathValue = mergedDirs.join(';')
  env.PATH = pathValue
  if (process.platform === 'win32') {
    env.Path = pathValue
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Pano'
  env.TERM_PROGRAM_VERSION = process.env.npm_package_version || '0.1.0'
  if (process.platform === 'win32' && !env.WT_SESSION) {
    env.WT_SESSION = sessionUid || randomUUID()
  }
  // The Electron GUI has no console; a shell that tries to open one inherits a
  // detached window on some paths.
  env.ELECTRON_NO_ATTACH_CONSOLE = '1'
  return env
}

export interface PtyEvents {
  data: (payload: { uid: string; data: string }) => void
  exit: (payload: { uid: string; exitCode: number }) => void
}

export interface PtyStartOptions {
  cols: number
  rows: number
  shellPreference?: string | null
  workingDirectory?: string | null
  startupCommand?: string | null
  closeOnExit?: boolean
  /**
   * Spawn this exact program/argv instead of resolving a local shell — the
   * remote-workspace path (`ssh.exe …`, `wsl.exe …`), where shell selection,
   * PATH checks and a local cwd do not apply.
   */
  launch?: { file: string; args: string[]; label: string } | null
  /** The renderer's palette, so colour queries answer with what is on screen. */
  theme?: TerminalThemeSpec | null
}

export class PtySession extends EventEmitter {
  readonly uid: string
  readonly responder = new CapResponder()

  private pty: IPty | null = null
  private disposed = false
  private exitCode: number | null = null
  private cols: number
  private rows: number
  private startupCommand: string
  private closeOnExit: boolean
  private launch: { file: string; args: string[]; label: string } | null
  private commandCompleted = false
  private fgName = ''
  /** When the PTY was spawned; `redraw` leaves a session this young alone. */
  private readonly spawnedAt = Date.now()

  constructor(
    uid: string,
    opts: PtyStartOptions,
    /** Ask the user to approve a multi-line paste. */
    private confirm: (request: {
      kind: 'destructiveCommand' | 'multilinePaste'
      title: string
      body: string
    }) => Promise<boolean>
  ) {
    super()
    this.uid = uid
    this.cols = Math.max(2, opts.cols)
    this.rows = Math.max(1, opts.rows)
    this.startupCommand = (opts.startupCommand ?? '').trim()
    this.closeOnExit = !!opts.closeOnExit
    this.launch = opts.launch ?? null
    // Before the spawn: the first chunk a TUI writes often carries its colour
    // probes, and the answer must already describe the renderer's theme.
    if (opts.theme) this.responder.setTheme(opts.theme)
    this.spawn(opts.shellPreference ?? null, opts.workingDirectory ?? null)
  }

  get isRunning(): boolean {
    return !!this.pty && this.exitCode === null
  }

  get pid(): number {
    return this.pty?.pid ?? 0
  }

  get exit(): number | null {
    return this.exitCode
  }

  get completed(): boolean {
    return this.commandCompleted
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows }
  }

  get foreground(): string {
    return this.fgName
  }

  private spawn(shellPreference: string | null, workingDirectory: string | null): void {
    // node-pty must be required lazily: loading the native addon before the
    // Electron app is ready aborts the process on some builds.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pty = require('node-pty') as typeof import('node-pty')

    let resolved: ResolvedShell
    let args: string[]
    let cwd: string

    if (this.launch) {
      /*
       * A remote launch: the argv is already complete (ssh.exe/wsl.exe plus the
       * remote command string), so every local affordance — shell resolution,
       * the antigravity/agy rewrite, PSReadLine history, a local cwd check —
       * is skipped. The process still lands in the local home so a stray
       * relative-path lookup has somewhere sensible to start.
       */
      resolved = this.launch
      args = this.launch.args
      cwd = homedir()
    } else {
      cwd = workingDirectory && existsSync(workingDirectory) ? workingDirectory : process.cwd()
      const dedicated = this.startupCommand.length > 0 && this.closeOnExit

      let cmd = this.startupCommand
      const token = (cmd.trim().split(/\s+/)[0] || '').toLowerCase()
      if (token === 'antigravity' && !which('antigravity') && which('agy')) {
        cmd = cmd.replace(/^antigravity\b/i, 'agy')
      } else if (token === 'agy' && !which('agy') && which('antigravity')) {
        cmd = cmd.replace(/^agy\b/i, 'antigravity')
      }

      if (dedicated) {
        // Dedicated panes run the tool's command directly with no shell prompt.
        // PowerShell 7 unless Windows PowerShell was asked for by name.
        const shell = (shellPreference ?? '').trim().toLowerCase().replace(/\.exe$/, '')
        const useWinPs = shell === 'windowspowershell'
        const exe = useWinPs
          ? (which('powershell.exe') ?? 'powershell.exe')
          : (which('pwsh.exe') ?? which('powershell.exe') ?? 'powershell.exe')
        resolved = { file: exe, args: ['-NoLogo'], label: shortProcessName(exe) }
        args = ['-NoLogo', '-Command', cmd]
      } else if (this.startupCommand) {
        resolved = resolveShell(shellPreference)
        if (resolved.file.toLowerCase().includes('powershell') || resolved.file.toLowerCase().includes('pwsh')) {
          args = ['-NoLogo', '-NoExit', '-Command', cmd]
        } else if (resolved.file.toLowerCase().includes('cmd')) {
          args = ['/k', cmd]
        } else {
          args = [...resolved.args, '-Command', cmd]
        }
      } else {
        resolved = resolveShell(shellPreference)
        args = resolved.args
      }
    }

    const handle = pty.spawn(resolved.file, args, {
      name: 'xterm-256color',
      cols: this.cols,
      rows: this.rows,
      cwd,
      env: buildEnvironment(this.uid),
      useConpty: true,
      handleFlowControl: false
    })
    this.pty = handle
    this.fgName = resolved.label
    this.responder.clipboardBase64 = ''

    /*
     * Register an `error` listener on the PTY handle. This one line prevents the app
     * from dying on teardown.
     *
     * node-pty's own handler for the conout socket is, verbatim:
     *
     *   socket.on('error', (err) => {
     *     this._close()
     *     if (err.code.indexOf('errno 5') || err.code.indexOf('EIO')) return
     *     if (this.listeners('error').length < 2) throw err   // <- EPIPE lands here
     *   })
     *
     * So it swallows `EIO` and rethrows everything else, including `EPIPE` — which
     * is what the socket raises when the conout pipe closes underneath a session
     * that was just killed. Rethrown with no listener in the main process, it is an
     * uncaught exception and takes the whole app with it.
     *
     * `listeners('error').length < 2` is the upstream escape hatch: node-pty checks
     * whether the IPty has an error listener of its own, and rethrows only if it has
     * none. Registering one is therefore the *supported* way to keep `EPIPE` from
     * escaping, and it is public API — no reaching into `_socket` or `_agent` needed.
     *
     * It reproduced on every pane close: four panes, eight uncaught exceptions, the
     * process dying on its way out rather than anywhere the user would have blamed.
     *
     * Deliberately not a blanket `process.on('uncaughtException')`: swallowing every
     * uncaught error in main would hide real faults, which is worse than crashing.
     *
     * The cast is needed because node-pty's `IPty` typings omit `on`, though the
     * method exists at runtime and is what `onData`/`onExit` themselves are built
     * from (`terminal.js`). `listeners('error')` proxies to the same socket, so this
     * is the count node-pty's own guard consults.
     */
    const emitter = handle as unknown as {
      on(event: string, listener: (err: NodeJS.ErrnoException) => void): void
    }
    emitter.on('error', (err) => {
      // EPIPE and ECONNRESET are both just "the shell exited first", which is the
      // normal way a session ends. Anything else is a real fault worth a line.
      if (err?.code !== 'EPIPE' && err?.code !== 'ECONNRESET') {
        Log.debug(`Pty ${this.uid}: terminal error`, err)
      }
    })

    handle.onData((raw: string) => this.onPtyData(raw))
    handle.onExit(({ exitCode }: { exitCode: number }) => {
      if (this.disposed) return
      this.exitCode = exitCode
      this.fgName = ''
      Log.info(`Pty ${this.uid}: exited with code ${exitCode}`)
      this.emit('exit', { uid: this.uid, exitCode })
    })

    Log.info(
      `Pty ${this.uid}: started ${resolved.file} (pid ${handle.pid}, ${this.cols}x${this.rows}, cwd ${cwd})`
    )
    this.startForegroundPolling()
  }

  private onPtyData(raw: string): void {
    if (this.disposed) return

    // 1. node-pty yields decoded UTF-8 strings. Pass directly without redundant
    //    TextEncoder/TextDecoder re-encoding on the streaming hot path.
    let text = raw

    // 2. Answer device queries against the pre-strip text, then drop string
    //    payloads before the renderer sees them.
    const replies = this.responder.process(text, this.cols, this.rows)
    text = this.responder.stripStringSequences(text)

    if (replies) this.write(replies)
    if (text) this.emitData(text)
  }

  private emitData(text: string): void {
    this.emit('data', { uid: this.uid, data: text })
  }

  /**
   * Called by the renderer once it has parsed the chunk, so DSR-6n reports the
   * position the write actually landed on rather than a stale one.
   */
  reportCursor(row: number, col: number): void {
    const reply = this.responder.flushCpr(row + 1, col + 1)
    if (reply) this.write(reply)
  }

  /**
   * Paste text into the PTY.
   *
   * A multi-line paste is the one paste that can execute something the user did
   * not read: a block of shell with a destructive line buried in it submits on
   * the last newline. xterm.js asks first, and this hook is where that becomes a
   * real confirmation rather than a yes/no dialog with no context.
   */
  async paste(text: string): Promise<boolean> {
    if (!text) return false
    const multiline = /[\r\n]/.test(text)
    if (multiline) {
      const approved = await this.confirm({
        kind: 'multilinePaste',
        title: 'Paste multiple lines into the terminal?',
        // Show the tail: the dangerous line is almost never the first one, and
        // the first lines are usually the `cd` that gives it context.
        body:
          text.length > 1200
            ? `${text.slice(0, 400)}\n…\n${text.slice(-800)}`
            : text
      })
      if (!approved) return false
    }
    // Bracketed paste keeps the terminal from executing each line as it arrives;
    // without the app's DECSET 2004 support this falls back to a literal write.
    this.write(this.responder.bracketedPasteSupported ? `\x1b[200~${text}\x1b[201~` : text)
    return true
  }

  write(data: string): void {
    if (!this.pty || this.exitCode !== null || this.disposed) return
    try {
      this.pty.write(data)
    } catch (err) {
      Log.warn(`Pty ${this.uid}: write failed`, err)
    }
  }

  /** Type a command and press Enter. */
  sendCommand(command: string): void {
    if (!command || !command.trim()) return
    this.write(`${command}\r`)
  }

  resize(cols: number, rows: number): void {
    const nextCols = Math.max(2, Math.floor(cols))
    const nextRows = Math.max(1, Math.floor(rows))
    if (nextCols === this.cols && nextRows === this.rows) return
    this.cols = nextCols
    this.rows = nextRows
    if (!this.pty || this.disposed) return
    try {
      this.pty.resize(nextCols, nextRows)
    } catch (err) {
      Log.debug(`Pty ${this.uid}: resize failed`, err)
    }
  }

  /**
   * Force ConPTY to emit a full screen repaint (e.g. on client re-attach or reconnect).
   */
  redraw(): void {
    if (!this.pty || this.disposed || this.exitCode !== null) return
    // A session that just spawned has nothing to repaint, and a SIGWINCH in the
    // middle of a TUI's capability handshake can derail its first frame.
    if (Date.now() - this.spawnedAt < 1500) return
    try {
      this.pty.resize(Math.max(2, this.cols - 1), this.rows)
      setTimeout(() => {
        if (!this.pty || this.disposed || this.exitCode !== null) return
        try {
          // Read the size now, not when the toggle started: the renderer may
          // have resized in between, and restoring a stale grid desyncs it.
          this.pty.resize(this.cols, this.rows)
        } catch {
          /* ignore */
        }
      }, 30)
    } catch {
      /* ignore */
    }
  }

  /** Ask the renderer for clipboard content for an OSC 52 read. */
  setClipboardPayload(text: string): void {
    this.responder.clipboardBase64 = Buffer.from(text, 'utf8').toString('base64')
  }

  /** Keep the palette used for OSC 4/10/11/12 replies in step with the UI. */
  setTheme(theme: TerminalThemeSpec): void {
    this.responder.setTheme(theme)
  }

  markCommandCompleted(): void {
    this.commandCompleted = true
  }

  /*
 * How the pane's subtitle is kept current.
 *
 * `refreshForeground` used to be called exactly once, at spawn, which froze the
 * subtitle on the shell name for the life of the pane: the header still said
 * `pwsh` while the user was running `claude`, and the agent's `running-program=`
 * — which is how it knows what a pane is doing — never changed either.
 *
 * Polling is on a timer rather than on output because a program can take minutes
 * to print anything, and output-driven polling would leave the header wrong for
 * exactly the case the user cares about: a pane sitting at a prompt waiting for
 * input.
 *
 * 2 s is the cadence. The snapshot behind it is shared across panes and cached
 * for 1.5 s, so N panes cost one process enumeration per cycle regardless of N.
 * The timer is `unref`'d so it can never keep the process alive, and stopped in
 * `dispose`.
 */
  isActiveWorkspace = true
  private foregroundTimer: NodeJS.Timeout | null = null

  private static readonly FOREGROUND_POLL_MS = 2000

  async refreshForeground(): Promise<string> {
    if (!this.pty || !this.isActiveWorkspace) return this.fgName
    try {
      const raw = await foregroundProcessName(this.pty.pid)
      // `foregroundProcessName` already resolved the process display name;
      // an empty result means only a shell is running, and the correct subtitle
      // is then blank rather than a stale name from whatever was here before.
      const name = raw ? raw.replace(/\.(exe|cmd|bat|com)$/i, '').trim() : ''
      if (name !== this.fgName) {
        this.fgName = name
        this.onForegroundChanged?.(name)
      }
    } catch {
      /* keep the previous name */
    }
    return this.fgName
  }

  /** Set by the host; fired only when the subtitle actually changes. */
  onForegroundChanged: ((name: string) => void) | null = null

  private startForegroundPolling(): void {
    this.foregroundTimer = setInterval(() => {
      void this.refreshForeground()
    }, PtySession.FOREGROUND_POLL_MS)
    this.foregroundTimer.unref?.()
  }

  kill(skipTreeKill = false): void {
    if (!this.pty) return
    const pid = this.pty.pid
    try {
      this.pty.kill()
    } catch (err) {
      Log.debug(`Pty ${this.uid}: kill failed`, err)
    }
    if (!skipTreeKill && pid > 0) {
      killProcessTrees([pid], false)
    }
  }

  dispose(skipTreeKill = false): void {
    if (this.disposed) return
    this.disposed = true
    if (this.foregroundTimer) {
      clearInterval(this.foregroundTimer)
      this.foregroundTimer = null
    }
    // Drop this pid's cached name so a reopened pane does not inherit the dead
    // process's label.
    if (this.pty) clearProcessCache(this.pty.pid)
    this.kill(skipTreeKill)
    this.pty = null
    this.removeAllListeners()
  }
}

export class PtyRegistry {
  private sessions = new Map<string, PtySession>()
  private pendingDisposals = new Map<string, NodeJS.Timeout>()

  create(
    uid: string,
    opts: PtyStartOptions,
    confirm: (request: { kind: 'destructiveCommand' | 'multilinePaste'; title: string; body: string }) => Promise<boolean>
  ): PtySession {
    this.cancelPendingDispose(uid)
    this.dispose(uid)
    const session = new PtySession(uid, opts, confirm)
    this.sessions.set(uid, session)
    return session
  }

  get(uid: string): PtySession | undefined {
    return this.sessions.get(uid)
  }

  scheduleDispose(uid: string, delayMs = 150): void {
    this.cancelPendingDispose(uid)
    const timer = setTimeout(() => {
      this.pendingDisposals.delete(uid)
      this.dispose(uid)
    }, delayMs)
    this.pendingDisposals.set(uid, timer)
  }

  cancelPendingDispose(uid: string): boolean {
    const timer = this.pendingDisposals.get(uid)
    if (timer) {
      clearTimeout(timer)
      this.pendingDisposals.delete(uid)
      return true
    }
    return false
  }

  dispose(uid: string): void {
    this.cancelPendingDispose(uid)
    const session = this.sessions.get(uid)
    if (session) {
      session.dispose()
      this.sessions.delete(uid)
    }
  }

  disposeAll(): void {
    for (const timer of this.pendingDisposals.values()) clearTimeout(timer)
    this.pendingDisposals.clear()
    const pids: number[] = []
    for (const session of this.sessions.values()) {
      if (session.pid > 0) pids.push(session.pid)
      session.dispose(true)
    }
    this.sessions.clear()
    if (pids.length > 0) {
      killProcessTrees(pids, true)
    }
  }

  has(uid: string): boolean {
    return this.sessions.has(uid)
  }

  list(): PtySession[] {
    return [...this.sessions.values()]
  }


  /**
   * Where a pane should start when it is restored from the database.
   */
  static resolveStartupCwd(preferred: string, workspacePath: string): string {
    if (preferred && existsSync(preferred)) return preferred
    if (workspacePath && existsSync(workspacePath)) return workspacePath
    return join(process.env.HOME ?? process.env.USERPROFILE ?? process.cwd())
  }
}
