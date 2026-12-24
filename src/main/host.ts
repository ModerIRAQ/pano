/**
 * The host: application state, the agent's tool dispatch, the IPC surface and
 * the local control API.
 *
 * State ownership is split deliberately:
 *   - main owns truth for workspaces, panes, terminals, browsers and settings,
 *     because those outlive the renderer and are reachable by the AI and by the
 *     control API without going through a web page;
 *   - the renderer owns layout geometry and pushes pane rects back to main,
 *     because that is the only place with a DOM to measure.
 */
import { BrowserWindow, app, utilityProcess } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { Agent, capScreenForAgent, parseToolArguments, trimScreen } from './ai/agent'
import type { AgentContextProvider, AgentSnapshot, ToolExecutor } from './ai/context'
import { OpenRouterService } from './ai/openrouter'
import { LiveService } from './live/liveService'
import { BrowserRegistry, normalizeUrl, type BrowserPane } from './browser'
import { endsWithShellPrompt } from './capabilities'
import { ControlServer } from './control/server'
import { Store } from './db'
import { computeLayout } from '../shared/layout'
import { evaluate, isDestructiveSubmission } from './policies/commandPolicy'
import { PluginHost } from './plugins/host'
import { PtyRegistry } from './pty'
import { RemoteConnections } from './remote/connection'
import { posixBasename } from './remote/posix'
import { findRemoteServer } from '../shared/remote'
import {
  SettingsService,
  agentEntries,
  firstToken,
  resolveTool,
  searchDirectories,
  which
} from './settings'
import { isAgentVisible, type AgentEntry } from '../shared/agents'
import {
  builtInCommands,
  electronCommands,
  paneCommands,
  rank,
  settingCommands,
  SpotlightRecents,
  toolCommands,
  toggleSpecFor,
  workspaceCommands,
  workspaceTargetUid,
  paneTargetNickname,
  toolTargetName,
  builtInSuggestionIds
} from './spotlight'
import { BrowserFrecency } from './browserFrecency'
import { KeymapStore } from './keymapStore'
import { formatCombo } from '@shared/keymap'
import { UpdateService } from './updates/updateService'
import { supportsNativeCaption, systemBackdropSupported } from './window'
import { buildDiagnostics } from './diagnostics'
import {
  DEFAULT_SHORTCUTS,
  type DashboardLink,
  type DashboardPayload,
} from './browserDashboard'
import { PushChannels, type BootstrapPayload } from '../shared/protocol'
import {
  PANE_DEFAULT_HEIGHT,
  PANE_DEFAULT_WIDTH,
  defaultAppSettings,
  newUid,
  type AgentLogEntry,
  type AgentStatus,
  type AiMessage,
  type AppSettings,
  type ConfirmRequest,
  type PaneRecord,
  type SpotlightCommand,
  type SpotlightRow,
  type TerminalRuntimeState,
  type TokenUsage,
  type ToolDefinition,
  type WorkspaceRecord
} from '../shared/types'
import { Log } from './util/log'
import type { NotifyRequest } from './notifications'
import { resolveNickname, generateNickname, releaseNickname, rememberNickname } from './util/nickname'
import { validateTool } from '../shared/toolValidation'

// Command-wait tuning, straight from MainViewModel.
const INITIAL_DELAY_MS = 300
const POLL_INTERVAL_MS = 200
const STABLE_POLLS = 3
const MIN_WAIT_MS = 800
const NO_PROMPT_QUIET_MS = 4000
const HARD_TIMEOUT_MS = 15_000
const AGENT_LOG_CAP = 500

export interface HostDeps {
  window: BrowserWindow
  preloadPath: string
  rendererFile: string
  rendererUrl: string
  dev: boolean
  /** OS toast for events the user did not watch happen; see notifications.ts. */
  notify(request: NotifyRequest): void
  /** The workspace graph just persisted; the taskbar jump list re-reads it. */
  onWorkspacesSaved?: () => void
}

interface ConfirmRequestInternal extends ConfirmRequest {
  resolve: (answer: boolean) => void
}

export class Host {
  readonly store: Store
  readonly settings: SettingsService
  readonly ptys = new PtyRegistry()
  readonly browsers: BrowserRegistry
  readonly plugins: PluginHost
  readonly control: ControlServer
  readonly updates: UpdateService
  readonly recents: SpotlightRecents
  readonly frecency: BrowserFrecency
  readonly keymap: KeymapStore
  readonly agent: Agent
  readonly live: LiveService

  workspaces: WorkspaceRecord[] = []
  panes: PaneRecord[] = []
  /** Browsing/test connections for saved remote servers (SFTP, WSL, host keys). */
  readonly remote: RemoteConnections
  selectedWorkspaceUid = ''
  activePaneUid = new Map<string, string>()
  focusedPaneUid = new Map<string, string>()

  /**
   * Send to the renderer, tolerating a window that is on its way out.
   *
   * Almost every debounced save, PTY exit and agent step lands on this path, and
   * several of them can fire after the window is gone — a destroyed
   * `WebContents` throws, and an uncaught throw in the main process takes the app
   * down on the way out.
   */
  private send(channel: string, payload?: unknown): void {
    const win = this.deps.window
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    try {
      win.webContents.send(channel, payload)
    } catch (err) {
      Log.debug(`Host: could not send ${channel}`, err)
    }
  }

  openWhatsNew(): void {
    this.send(PushChannels.command, { kind: 'open-whats-new' })
  }

  /**
   * Send to every live window.
   *
   * Update status and availability belong to both the main shell (the capsule)
   * and Settings (the check state), and `send` only reaches the main window.
   * Sending to every window is also independent of which window happens to be
   * `getAllWindows()[0]` after Settings is opened.
   */
  broadcast(channel: string, payload?: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue
      try {
        win.webContents.send(channel, payload)
      } catch (err) {
        Log.debug(`Host: could not broadcast ${channel}`, err)
      }
    }
  }

  private agentLog: AgentLogEntry[] = []
  private agentLogSeq = 0
  private agentStatus: AgentStatus = { isProcessing: false, statusText: '' }
  private lastUsage: TokenUsage | null = null
  private screenCache = new Map<string, string>()
  private confirmSeq = 0
  private pendingConfirms: ConfirmRequestInternal[] = []
  private saveTimer: NodeJS.Timeout | null = null
  private agentStateTimer: NodeJS.Timeout | null = null
  private agentStatePath: string
  private scrollback: Record<string, string> = {}
  private disposed = false

  constructor(
    private deps: HostDeps,
    appDataDir: string,
    stateDir: string
  ) {
    this.store = new Store(appDataDir)
    this.settings = new SettingsService(this.store)
    this.remote = new RemoteConnections((id) =>
      this.settings.Settings.remoteServers?.find((s) => s.id === id)
    )
    this.remote.setForwardsListener(() =>
      this.send(PushChannels.remoteForwards, this.remote.forwards())
    )
    this.agentStatePath = join(stateDir, 'agent-state.json')
    this.recents = new SpotlightRecents(stateDir)
    this.frecency = new BrowserFrecency(stateDir)
    this.keymap = new KeymapStore(stateDir)

    /*
     * The browser registry takes no window: panes are DOM elements the renderer
     * owns, so there is no native view for main to position or paint over
     * anything.
     */
    /*
     * The dashboard payload, for the browser registry to serve per pane. The registry
     * owns the pane's session partition, which is what the protocol handler has to be
     * registered against, so this is passed in rather than served from here.
     */
    this.browsers = new BrowserRegistry(
      {
        nav: (p) => {
          // A committed navigation (not a load-start) is a visit worth remembering
          // for the start page's Recent grid.
          if (!p.loading) this.frecency.record(p.url, p.title)
          this.send(PushChannels.browserNav, p)
        },
        crashed: (p) => {
          this.send(PushChannels.toast, { kind: 'error', text: `${p.uid}: ${p.reason}` })
          const pane = this.paneByUid(p.uid)
          this.deps.notify({
            key: 'errors',
            title: 'Pano — a browser pane crashed',
            body: pane?.nickname
              ? `'${pane.nickname}' stopped responding (${p.reason}).`
              : `A browser page stopped responding (${p.reason}).`,
            route:
              pane && pane.workspaceUid
                ? { kind: 'pane', workspaceUid: pane.workspaceUid, paneUid: p.uid }
                : { kind: 'none' }
          })
        },
        findResult: (p) => this.send(PushChannels.browserFind, p),
        popup: (p) => this.handleBrowserPopup(p),
        focus: (p) => {
          this.setActivePane(p.uid)
          this.send(PushChannels.command, { kind: 'set-active-pane', uid: p.uid })
        }
      },
      { payload: (uid) => this.dashboardPayload(uid) }
    )

    // Each plugin runs in its own utilityProcess: a real child with its own V8
    // isolate. The runner is told which module to load via argv.
    this.plugins = new PluginHost(join(appDataDir, 'plugins'), (entryPath) =>
      utilityProcess.fork(join(__dirname, 'plugins/runner.cjs'), [entryPath], {
        serviceName: 'pano-plugin',
        stdio: 'pipe'
      })
    )

    this.control = new ControlServer(appDataDir)
    this.updates = new UpdateService({
      status: (text) => this.broadcast(PushChannels.updateStatus, text),
      phase: (phase) => this.broadcast(PushChannels.updatePhase, phase)
    })

    this.agent = new Agent(this.contextProvider(), this.toolExecutor())
    this.live = new LiveService({
      settings: this.settings,
      snapshot: () => this.contextProvider().snapshot(),
      pluginTools: () => this.plugins.getTools(),
      executeTool: (name, args, signal) =>
        this.toolExecutor()(
          {
            id: `live-${Date.now()}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args ?? {}) }
          },
          signal ?? new AbortController().signal
        ),
      logAgent: (kind, text) => this.logAgentPublic(kind, text),
      emitState: (payload) => this.broadcast(PushChannels.liveState, payload),
      emitAudioOut: (payload) => this.send(PushChannels.liveAudioOut, payload),
      emitTtsSpeak: (payload) => this.send(PushChannels.liveTtsSpeak, payload),
      emitInterruptPlayback: () => this.send(PushChannels.liveInterruptPlayback),
      emitTranscript: (entry) => this.send(PushChannels.liveTranscript, entry)
    })

    deps.window.webContents.on('destroyed', () => this.dispose())

    this.loadState()
    this.settings.onChange((s) => this.onSettingsChanged(s))

    /*
     * Serve the dashboard. Registered here rather than at startup because the
     * payload has to be per-pane and needs this Host. It must be after `loadState`,
     * or the first request would render an empty tool list.
     */
  }

  // -------------------------------------------------------------------------
  // state
  // -------------------------------------------------------------------------

  /** The browser pane's start page: this pane's nickname, the workspace's open
   *  pages, and the machine's own frecency — plus the app theme, so the page
   *  wears the same room as the shell around it. */
  private dashboardPayload(uid: string): DashboardPayload {
    const pane = this.panes.find((p) => p.uid === uid) ?? null
    const sites = this.browserLinks()
    const settings = this.settings.Settings
    const skip = new Set(sites.map((s) => s.url.replace(/\/$/, '')))
    if (pane?.url) skip.add(pane.url.replace(/\/$/, ''))
    return {
      uid,
      nickname: pane?.nickname ?? '',
      title: pane?.title ?? '',

      sites,
      recent: this.frecency.top(skip).map((e) => ({ title: e.title, url: e.url })),
      theme: settings.highContrast ? 'contrast' : settings.theme,
      // The two chords the app owns print live; the guest's three stay literal.
      shortcuts: DEFAULT_SHORTCUTS.map(
        ([key, label]): [string, string] =>
          label === 'Spotlight'
            ? [formatCombo(this.keymap.get().spotlight), label]
            : label === 'Find in page'
              ? [formatCombo(this.keymap.get().findInPane), label]
              : [key, label]
      )
    }
  }

  /**
   * Links for the dashboard.
   *
   * The most recent pages this workspace's browser panes actually visited, so the
   * page shows something the user has been to rather than a hardcoded set of
   * bookmarks they never asked for. Capped, de-duplicated by origin and URL, and
   * `pano:` itself is excluded — otherwise the dashboard links to itself.
   */
  private browserLinks(): DashboardLink[] {
    const seen = new Set<string>()
    const out: DashboardLink[] = []
    const selected = this.selectedWorkspaceUid
    for (const pane of this.panesIn(selected)) {
      if (pane.kind !== 'Browser') continue
      const live = this.browsers.get(pane.uid)
      const url = live?.url ?? pane.url
      if (!url || !/^https?:/i.test(url)) continue
      const key = url.replace(/\/$/, '')
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ title: live?.title ?? '', url })
      if (out.length >= 8) break
    }
    return out
  }

  private loadState(): void {
    const snapshot = this.store.loadWorkspaces()
    this.workspaces = snapshot.workspaces
    this.panes = snapshot.panes
    // Restore the in-memory workspace link for every pane that survived the load.
    for (const pane of this.panes) {
      pane.workspaceUid = this.workspaces.find((w) => w.id === pane.workspaceId)?.uid
      /*
       * Backfill a nickname the migration could not supply.
       *
       * Migration 5 NULLs a legacy multi-word nickname rather than inventing a
       * replacement in SQL, because the SQL has no way to avoid colliding with the
       * names it is keeping. The replacement happens here, where the in-memory set
       * of already-claimed names is authoritative, so a returning user gets single
       * words and two panes still never share one.
       */
      const nickname = (pane.nickname ?? '').trim()
      if (!nickname || !/^[a-z]+(\d+)?$/.test(nickname)) {
        const replacement = generateNickname()
        Log.info(
          `Pane ${pane.uid}: nickname ${nickname ? `"${nickname}"` : '(empty)'} replaced with "${replacement}"`
        )
        pane.nickname = replacement
      }
      rememberNickname(pane.nickname)
    }

    /*
     * A fresh install has no workspaces, and that is a state, not a defect.
     *
     * This used to mint a `Home` workspace over the user's profile folder on
     * every cold start, which meant a brand-new machine opened straight into a
     * grid of nothing instead of the landing page. The default workspace is
     * created lazily instead — `ensureDefaultWorkspace` runs wherever a pane
     * needs a home — so the landing page owns the first run and the app only
     * builds a workspace when the user (or a tool) actually opens a pane.
     */
    if (this.workspaces.length === 0) {
      this.selectedWorkspaceUid = ''
    } else {
      const index = Math.min(
        Math.max(0, this.settings.Settings.selectedWorkspaceIndex),
        this.workspaces.length - 1
      )
      this.selectedWorkspaceUid = this.workspaces[index]?.uid ?? ''
    }

    for (const ws of this.workspaces) {
      const last = this.panes.find((p) => this.panesIn(ws.uid).includes(p) && p.kind === 'Terminal')
      if (last) this.activePaneUid.set(ws.uid, last.uid)
      for (const pane of this.panes) {
        if (pane.kind === 'Terminal' && pane.nickname) rememberNickname(pane.nickname)
      }
    }

    // Rehydrate the agent's persisted conversation + terminal scrollback.
    try {
      if (existsSync(this.agentStatePath)) {
        const parsed = JSON.parse(readFileSync(this.agentStatePath, 'utf8')) as {
          conversations?: Record<string, AiMessage[]>
          scrollback?: Record<string, string>
        }
        this.agent.loadConversations(parsed.conversations ?? {})
        this.scrollback = this.settings.Settings.persistTerminalScrollback
          ? (parsed.scrollback ?? {})
          : {}
      }
    } catch (err) {
      Log.warn('Host: could not read the persisted agent state', err)
    }
  }

  scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.saveNow()
    }, 300)
  }

  saveNow(): void {
    if (this.disposed) return
    try {
      this.store.saveWorkspaces({ workspaces: this.workspaces, panes: this.panes })
    } catch (err) {
      Log.error('Host: could not save the workspace graph', err)
    }
    const index = Math.max(0, this.workspaces.findIndex((w) => w.uid === this.selectedWorkspaceUid))
    // Sync the index in place before flushing settings — calling `settings.patch`
    // here would re-emit `onSettingsChanged` on every save.
    if (this.settings.Settings.selectedWorkspaceIndex !== index) {
      this.settings.Settings.selectedWorkspaceIndex = index
    }
    this.settings.saveNow()
    this.writeAgentState()
    // The taskbar's right-click list names workspaces; every mutation of the
    // workspace graph lands here, so this is the one refresh point.
    this.deps.onWorkspacesSaved?.()
  }

  private writeAgentState(): void {
    try {
      mkdirSync(dirname(this.agentStatePath), { recursive: true })
      const payload = {
        conversations: this.agent.conversations,
        scrollback: this.settings.Settings.persistTerminalScrollback ? this.scrollback : null
      }
      writeFileSync(this.agentStatePath, JSON.stringify(payload), 'utf8')
    } catch (err) {
      Log.warn('Host: could not write the agent state file', err)
    }
  }

  private scheduleAgentStateSave(): void {
    if (this.disposed) return
    if (this.agentStateTimer) clearTimeout(this.agentStateTimer)
    this.agentStateTimer = setTimeout(() => {
      this.agentStateTimer = null
      this.writeAgentState()
    }, 2000)
    this.agentStateTimer.unref?.()
  }

  get selectedWorkspace(): WorkspaceRecord | null {
    return this.workspaces.find((w) => w.uid === this.selectedWorkspaceUid) ?? null
  }

  /*
   * Matched on `workspaceUid`, never on the numeric `workspaceId`.
   *
   * The rowid is only valid once the workspace row exists, so filtering on it
   * silently drops every pane created before the first save — the symptom being
   * "panes were created but nothing renders". `loadState` backfills the uid from
   * the rowid on the way in, and `saveWorkspaces` resolves the reverse.
   */
  panesIn(workspaceUid: string): PaneRecord[] {
    const byUid = this.panes.filter((p) => p.workspaceUid === workspaceUid)
    if (byUid.length > 0) return byUid
    // A pane can exist before its workspace has been saved, so `workspaceUid` is
    // not yet stamped. Fall back to the rowid for those, and for nothing else.
    const ws = this.workspaces.find((w) => w.uid === workspaceUid)
    if (!ws) return []
    return this.panes.filter((p) => !p.workspaceUid && p.workspaceId === ws.id)
  }

  allPanes(): PaneRecord[] {
    return this.panes
  }

  paneByUid(uid: string): PaneRecord | undefined {
    return this.panes.find((p) => p.uid === uid)
  }

  activeTerminalUid(): string | null {
    const panes = this.panesIn(this.selectedWorkspaceUid)
    const active = this.activePaneUid.get(this.selectedWorkspaceUid)
    if (active && panes.some((p) => p.uid === active && p.kind === 'Terminal')) return active
    return panes.find((p) => p.kind === 'Terminal')?.uid ?? null
  }

  activeBrowserUid(): string | null {
    const panes = this.panesIn(this.selectedWorkspaceUid)
    const active = this.activePaneUid.get(this.selectedWorkspaceUid)
    if (active && panes.some((p) => p.uid === active && p.kind === 'Browser')) return active
    return panes.find((p) => p.kind === 'Browser')?.uid ?? null
  }

  setActivePane(uid: string): void {
    const pane = this.paneByUid(uid)
    if (!pane) return
    const ws = this.workspaces.find((w) => w.id === pane.workspaceId)
    if (!ws) return
    if (this.activePaneUid.get(ws.uid) !== uid) {
      this.activePaneUid.set(ws.uid, uid)
      this.scheduleSave()
    }
  }

  /**
   * Mirror the renderer's focus mode for one workspace.
   *
   * Focus mode is a UI arrangement, but the agent and the control API act on
   * main's copy (`/layout`, `unfocus`, pane zoom). The renderer is the side
   * that knows the user expanded or dismissed a pane, so it reports the
   * resulting state — a toggle here would invert whenever the two sides
   * already agree.
   */
  setFocusedPane(workspaceUid: string, uid: string | null): void {
    if (!this.workspaces.some((w) => w.uid === workspaceUid)) return
    if (uid && !this.panesIn(workspaceUid).some((pane) => pane.uid === uid)) return
    const current = this.focusedPaneUid.get(workspaceUid) ?? null
    if (current === uid) return
    if (uid) this.focusedPaneUid.set(workspaceUid, uid)
    else this.focusedPaneUid.delete(workspaceUid)
    this.scheduleSave()
  }

  /**
   * Apply a focus change on main's side and tell the renderer the new state.
   *
   * Sending the uid itself (not "toggle") keeps repeated `focus_terminal`
   * calls idempotent: the UI is told to focus the pane, never to reverse it.
   */
  private applyFocus(uid: string | null): void {
    this.setFocusedPane(this.selectedWorkspaceUid, uid)
    this.send(PushChannels.command, { kind: 'set-focus', uid })
  }

  selectWorkspace(uid: string): void {
    if (uid === this.selectedWorkspaceUid) return
    if (!this.workspaces.some((w) => w.uid === uid)) return
    this.selectedWorkspaceUid = uid
    const index = this.workspaces.findIndex((w) => w.uid === uid)
    this.settings.patch({ selectedWorkspaceIndex: index })
    this.updatePtyActiveWorkspaces()
    this.scheduleSave()
  }

  updatePtyActiveWorkspaces(): void {
    const activeUid = this.selectedWorkspaceUid
    for (const pane of this.panes) {
      if (pane.kind !== 'Terminal') continue
      const session = this.ptys.get(pane.uid)
      if (session) {
        const isActive = pane.workspaceUid === activeUid
        session.isActiveWorkspace = isActive
        if (isActive) {
          void session.refreshForeground()
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // panes
  // -------------------------------------------------------------------------

  addPane(pane: PaneRecord): PaneRecord {
    /*
     * Link the pane by workspace *uid*, never by rowid.
     *
     * `workspaceId` is a SQLite rowid that is only meaningful once the workspace row
     * exists, and a brand-new workspace has `id === 0` — the same value an unsaved
     * in-memory `Home` also has. So resolving by rowid hands the pane to whichever
     * workspace happens to sit first in the array.
     *
     * That is exactly what the seeder hit: it asked for a workspace by rowid `0`,
     * got the old `Home`, and filed `opencode`/`codex`/`gemini` there, leaving the
     * newly selected workspace permanently empty.
     *
     * Falling back to the selected workspace keeps callers that did not name one
     * working, which is every existing path that opens into the current view.
     */
    this.ensureDefaultWorkspace()
    const ws =
      this.workspaces.find((w) => w.uid === pane.workspaceUid) ?? this.selectedWorkspace
    if (!ws) throw new Error('no workspace is selected')
    pane.id = 0
    pane.uid ||= newUid()
    pane.workspaceId = ws.id
    pane.workspaceUid = ws.uid
    if (pane.kind === 'Terminal') pane.nickname ||= generateNickname()
    this.panes.push(pane)
    this.setActivePane(pane.uid)
    this.scheduleSave()
    return pane
  }

  removePane(uid: string): void {
    const pane = this.paneByUid(uid)
    if (!pane) return
    this.ptys.dispose(uid)
    this.browsers.close(uid)
    // Hand the nickname back so the pool does not drain over a session.
    if (pane.nickname) releaseNickname(pane.nickname)
    this.screenCache.delete(uid)
    delete this.scrollback[uid]
    const index = this.panes.indexOf(pane)
    if (index >= 0) this.panes.splice(index, 1)
    const ws = this.workspaces.find((w) => w.id === pane.workspaceId)
    if (ws && this.activePaneUid.get(ws.uid) === uid) {
      const remaining = this.panesIn(ws.uid)
      const next = remaining.find((p) => p.kind === 'Terminal') ?? remaining[0]
      if (next) this.activePaneUid.set(ws.uid, next.uid)
      else this.activePaneUid.delete(ws.uid)
    }
    // Focus never outlives its pane; a stale uid would arrange the workspace
    // around a hole (the renderer clears its own copy on the same removal).
    if (ws && this.focusedPaneUid.get(ws.uid) === uid) {
      this.focusedPaneUid.delete(ws.uid)
    }
    this.scheduleSave()
  }

  closeAllPanes(): void {
    for (const pane of this.panesIn(this.selectedWorkspaceUid)) {
      this.removePane(pane.uid)
      this.send(PushChannels.command, { kind: 'close-pane', uid: pane.uid })
    }
  }

  /**
   * The default workspace, created only when something needs it.
   *
   * With the landing page owning the first run, no workspace exists until a
   * pane does — and every pane path funnels through `addPane`, so this is the
   * one hook that keeps shortcuts, Spotlight, the agent's tools, the control
   * API and the capture harness working on a machine that has none yet. The
   * safe creator (no workspace announcement) is used deliberately: the
   * workspace exists to receive the pane that asked for it, and the add-pane
   * push is what makes it visible.
   */
  ensureDefaultWorkspace(): void {
    if (this.workspaces.length > 0) return
    const ws = this.createWorkspaceSafe(homedir())
    this.selectWorkspace(ws.uid)
  }

  /**
   * Create a pane on behalf of the renderer (keyboard shortcuts, Spotlight,
   * the smoke harness). Main mints the uid *and* the nickname so they stay
   * unique across restarts, then notifies the renderer — the push is the single
   * mechanism by which a pane reaches the UI, whether it came from the keyboard,
   * Spotlight, or the agent.
   */
  createPaneForClient(payload: {
    kind: 'Terminal' | 'Browser'
    shellPreference?: string | null
    url?: string | null
    toolName?: string | null
    /**
     * A command to run at shell start, in shell-string form (`node foo.mjs`,
     * `opencode`). The capture harness uses it to put a real full-screen TUI
     * in a pane; nothing in the app's own UI does.
     */
    startupCommand?: string | null
  }): PaneRecord | null {
    if (payload.kind === 'Browser') {
      const pane = this.addPane({
        id: 0,
        workspaceId: 0,
        uid: newUid(),
        kind: 'Browser',
        title: 'Browser',
        x: 0,
        y: 0,
        width: PANE_DEFAULT_WIDTH,
        height: PANE_DEFAULT_HEIGHT,
        shellName: '',
        nickname: generateNickname(),
        workingDirectory: '',
        url: payload.url ?? '',
        startupCommand: '',
        commandCompleted: false
      })
      this.announcePane(pane.uid)
      return pane
    }

    const tool = payload.toolName
      ? resolveTool(this.settings.Settings, payload.toolName)
      : null

    /*
     * Validate before opening, and say so out loud.
     *
     * This path had no validation at all: it built a pane with
     * `startupCommand` set to whatever the tool said, so a tool that is not
     * installed produced a pane that opened a shell, ran nothing, and closed —
     * or worse, sat there looking broken. `openToolByName` had the checks but
     * only returned them as a string to whoever called it, so every button in
     * the UI got silence.
     *
     * Now both paths share `toolLaunchProblem`, and both push a `tool-missing`
     * command so the renderer can put a modal up rather than leaving the user
     * wondering why no pane appeared.
     */
    if (payload.toolName) {
      if (!tool) {
        this.notifyToolMissing(
          payload.toolName,
          '',
          `No configured or built-in tool is named '${payload.toolName}'.`
        )
        return null
      }
    }

    // The default workspace is created here rather than left to addPane: on a
    // fresh machine (no workspaces — the landing page owns that state), this
    // branch used to `return null` before addPane's own hook could create one,
    // so the landing's terminal/browser CTAs were silent dead buttons.
    this.ensureDefaultWorkspace()
    const ws = this.selectedWorkspace
    if (!ws) return null

    const remote = ws.kind === 'Ssh' || ws.kind === 'Wsl'
    if (tool && !remote) {
      const blocked = this.toolLaunchProblem(tool)
      if (blocked) {
        this.notifyToolMissing(tool.name, tool.command, blocked)
        return null
      }
    }

    const command = tool?.command ?? payload.startupCommand ?? ''
    const pane = this.addPane({
      id: 0,
      workspaceId: ws.id,
      uid: newUid(),
      kind: 'Terminal',
      title: tool?.name ?? 'Terminal',
      x: 0,
      y: 0,
      width: PANE_DEFAULT_WIDTH,
      height: PANE_DEFAULT_HEIGHT,
      shellName: tool ? tool.shell : (payload.shellPreference ?? ''),
      nickname: '',
      // A remote workspace's path is the remote cwd; a tool's workingDirectory
      // is a local path and would be meaningless on the far side.
      workingDirectory: remote ? ws.path : tool?.workingDirectory?.trim() || ws.path,
      url: '',
      startupCommand: command,
      commandCompleted: false
    })
    this.announcePane(pane.uid)
    return pane
  }

  /**
   * A page asked for a new window; give it a new pane in the same workspace.
   *
   * Placing it where the triggering pane lives — rather than in whatever
   * workspace happens to be selected — is what keeps a popup from a background
   * workspace from teleporting the user.
   */
  private handleBrowserPopup(payload: { uid: string; url: string }): void {
    const source = this.paneByUid(payload.uid)
    const pane = this.addPane({
      id: 0,
      workspaceId: 0,
      uid: newUid(),
      kind: 'Browser',
      title: 'Browser',
      x: 0,
      y: 0,
      width: PANE_DEFAULT_WIDTH,
      height: PANE_DEFAULT_HEIGHT,
      shellName: '',
      nickname: generateNickname(),
      workingDirectory: '',
      url: payload.url,
      startupCommand: '',
      commandCompleted: false,
      workspaceUid: source?.workspaceUid ?? this.selectedWorkspaceUid
    })
    this.announcePane(pane.uid)
  }

  /** Tell the renderer a pane exists. `addPane` in the store is idempotent by
   *  uid, so a client that also adds it locally causes no duplicate. */
  announcePane(uid: string): void {
    /*
     * Flush the save *before* announcing, not after.
     *
     * The renderer reacts to `add-pane` by calling `workspaces.load()` and picking
     * the record out of the database. `addPane` only schedules a 300 ms debounced
     * save, so the push used to arrive while the row was still unwritten and
     * `load()` returned nothing — the pane silently vanished from the canvas.
     *
     * One pane at a time hid it, because the renderer's round trip usually lost the
     * race. The workspace seeder creates three back to back, so all three pushes
     * beat the timer and a "new" workspace rendered permanently empty with the log
     * cheerfully claiming it had opened three panes.
     *
     * The debounce still exists for the high-frequency paths (geometry drags, focus
     * changes); this is the one point where the renderer is about to read the row
     * back, so the write has to be done.
     */
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    this.saveNow()
    const pane = this.panes.find((p) => p.uid === uid)
    this.send(PushChannels.command, { kind: 'add-pane', uid, pane, workspaces: this.workspaces })
  }

  /**
   * Why a tool cannot be opened right now, or null if it can.
   *
   * "Not installed" is the case that matters: a tool whose executable is not on
   * PATH would otherwise open a pane that runs nothing.
   */
  private toolLaunchProblem(tool: ToolDefinition): string | null {
    const problem = validateTool(tool, existsSync)
    if (problem) return `Tool '${tool.name}' is not runnable: ${problem}`
    if (tool.launchDirectly) {
      const exe = firstToken(tool.command)
      // Retry once with a fresh PATH/registry scan on cache miss so a newly
      // installed tool or stale cache never blocks a click.
      if (!which(exe) && !which(exe, true)) {
        return `'${exe}' is not installed, or is not on PATH.`
      }
    }
    return null
  }

  /**
   * Push a "this tool cannot run" event for the renderer to show as a modal.
   *
   * One slot rather than a queue: the renderer keeps a single `toolMissing`, so a
   * burst of attempts replaces the message instead of stacking dialogs.
   */
  private notifyToolMissing(name: string, command: string, reason: string): void {
    Log.info(`Tool unavailable: ${reason} (searched ${searchDirectories().length} PATH dirs)`)
    this.send(PushChannels.command, { kind: 'tool-missing', name, command, reason })
  }

  /** Terminal runtime state for the pane header and the system prompt. */
  terminalState(): TerminalRuntimeState[] {
    return this.ptys.list().map((session) => ({
      uid: session.uid,
      pid: session.pid,
      isRunning: session.isRunning,
      exitCode: session.exit,
      foregroundProcessName: session.foreground,
      cols: session.size.cols,
      rows: session.size.rows
    }))
  }

  // -------------------------------------------------------------------------
  // agent plumbing
  // -------------------------------------------------------------------------

  private contextProvider(): AgentContextProvider {
    const host = this
    return {
      service(): OpenRouterService | null {
        const settings = host.settings.Settings
        const provider =
          settings.aiProviders.find((p) => p.isEnabled) ?? settings.aiProviders[0] ?? null
        if (!provider) return null
        const key = host.settings.apiKeyFor(provider)
        if (!key) return null
        return new OpenRouterService(provider.baseUrl, key, provider.model)
      },
      snapshot(): AgentSnapshot {
        return {
          terminals: host.panesIn(host.selectedWorkspaceUid)
            .filter((p) => p.kind === 'Terminal')
            .map((p) => {
              const session = host.ptys.get(p.uid)
              const wsUid = host.workspaces.find((w) => w.id === p.workspaceId)?.uid ?? ''
              return {
                uid: p.uid,
                nickname: p.nickname,
                shellName: p.shellName,
                foregroundProcessName: session?.foreground || '',
                isRunning: session ? session.isRunning : false,
                isActive: host.activePaneUid.get(wsUid) === p.uid
              }
            }),
          browsers: host.panesIn(host.selectedWorkspaceUid)
            .filter((p) => p.kind === 'Browser')
            .map((p) => ({
              uid: p.uid,
              nickname: p.nickname,
              url: host.browsers.get(p.uid)?.url ?? p.url,
              isActive:
                host.activePaneUid.get(
                  host.workspaces.find((w) => w.id === p.workspaceId)?.uid ?? ''
                ) === p.uid
            })),
          workspaces: host.workspaces.map((w) => ({ uid: w.uid, name: w.name, path: w.path })),
          tools: host.settings.Settings.tools.map((t) => ({
            name: t.name,
            command: t.command,
            shell: t.shell,
            workingDirectory: t.workingDirectory,
            launchDirectly: t.launchDirectly
          })),
          activeWorkspace: host.selectedWorkspace
            ? { uid: host.selectedWorkspace.uid, name: host.selectedWorkspace.name, path: host.selectedWorkspace.path }
            : null
        }
      },
      activeWorkspaceUid: () => host.selectedWorkspaceUid,
      pluginTools: () => host.plugins.getTools(),
      settings: () => host.settings.Settings
    }
  }

  private logAgent(kind: AgentLogEntry['kind'], text: string): void {
    const now = new Date()
    this.agentLog.push({
      id: ++this.agentLogSeq,
      time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(
        now.getSeconds()
      ).padStart(2, '0')}`,
      kind,
      text
    })
    if (this.agentLog.length > AGENT_LOG_CAP) this.agentLog.splice(0, this.agentLog.length - AGENT_LOG_CAP)
    this.send(PushChannels.agentLog, this.agentLog)
  }

  getAgentLog(): AgentLogEntry[] {
    return this.agentLog
  }

  /** Append an activity-log line and broadcast it. */
  logAgentPublic(kind: AgentLogEntry['kind'], text: string): void {
    this.logAgent(kind, text)
  }

  setLastUsage(usage: TokenUsage): void {
    this.lastUsage = usage
  }

  /** Screen text for a terminal, as most recently snapshotted by the renderer. */
  screenFor(uid: string): string {
    return this.screenCache.get(uid) ?? ''
  }

  /**
   * The renderer owns the grid, so it is the only place that can produce a
   * screen dump. It pushes a throttled snapshot here; the agent polls this cache.
   */
  setScreenSnapshot(uid: string, text: string): void {
    this.screenCache.set(uid, text)
    if (text.length > 64_000) this.screenCache.set(uid, text.slice(-64_000))
    this.scrollback[uid] = text.split('\n').slice(-2000).join('\n')
    this.scheduleAgentStateSave()
  }

  scrollbackSnapshot(): Record<string, string> {
    return this.settings.Settings.persistTerminalScrollback ? { ...this.scrollback } : {}
  }

  setScrollback(map: Record<string, string>): void {
    this.scrollback = this.settings.Settings.persistTerminalScrollback ? { ...(map ?? {}) } : {}
    this.writeAgentState()
  }

  /** Run one tool by name. Used by Spotlight and the local control API. */
  async invokeToolPublic(name: string, args: Record<string, unknown>): Promise<string> {
    const executor = this.toolExecutor()
    return executor(
      {
        id: `local-${Date.now()}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args ?? {}) }
      },
      new AbortController().signal
    )
  }

  getAgentStatus(): AgentStatus {
    return this.agentStatus
  }

  getLastUsage(): TokenUsage | null {
    return this.lastUsage
  }

  setStatusText(text: string): void {
    this.agentStatus = { ...this.agentStatus, statusText: text }
    this.send(PushChannels.agentStatus, this.agentStatus)
  }

  setStreamText(text: string): void {
    this.agentStatus = { ...this.agentStatus, streamText: text }
    this.send(PushChannels.agentStatus, this.agentStatus)
  }

  setBusy(busy: boolean): void {
    this.agentStatus = {
      ...this.agentStatus,
      isProcessing: busy,
      // A run starts with an empty stream and ends with the final statusText as
      // the authoritative answer; neither state should inherit old tokens.
      streamText: ''
    }
    this.send(PushChannels.agentStatus, this.agentStatus)
  }

  /** Ask the user to approve something the agent wants to do. */
  confirm(kind: ConfirmRequest['kind'], title: string, body: string): Promise<boolean> {
    const id = ++this.confirmSeq
    return new Promise<boolean>((resolve) => {
      const request: ConfirmRequestInternal = { id, kind, title, body, resolve }
      this.pendingConfirms.push(request)
      this.send(PushChannels.confirmRequest, {
        id,
        kind,
        title,
        body
      } satisfies ConfirmRequest)
    })
  }

  answerConfirm(id: number, answer: boolean): void {
    const index = this.pendingConfirms.findIndex((c) => c.id === id)
    if (index < 0) return
    const [request] = this.pendingConfirms.splice(index, 1)
    request?.resolve(answer)
  }

  // -------------------------------------------------------------------------
  // tool dispatch
  // -------------------------------------------------------------------------

  private toolExecutor(): ToolExecutor {
    const host = this
    return async (call, signal) => {
      const args = parseToolArguments(call.function.arguments)
      switch (call.function.name) {
        case 'spawn_terminal':
          return host.toolSpawnTerminal(args)
        case 'run_command':
          return host.toolRunCommand(args, signal)
        case 'type_in_terminal':
          return host.toolTypeInTerminal(args)
        case 'close_pane':
          return host.toolClosePane(args)
        case 'close_all_tools':
          host.closeAllPanes()
          return 'All tools closed.'
        case 'focus_terminal':
          return host.toolFocusTerminal(args)
        case 'unfocus':
          host.applyFocus(null)
          return 'Focus mode cleared; the grid layout is restored.'
        case 'open_settings':
          this.send(PushChannels.command, { kind: 'open-settings' })
          return 'Settings window opened.'
        case 'add_workspace':
          return host.toolAddWorkspace(args)
        case 'set_workspace':
          return host.toolSetWorkspace(args)
        case 'list_workspaces':
          return host.toolListWorkspaces()
        case 'run_tool':
          return host.toolRunTool(args)
        case 'open_browser':
          return host.toolOpenBrowser(args)
        case 'navigate_browser':
          return host.toolNavigateBrowser(args)
        case 'read_browser':
          return host.toolReadBrowser(args)
        case 'browser_script':
          return host.toolBrowserScript(args)
        case 'read_terminal':
          return host.toolReadTerminal(args)
        case 'get_workspace_state':
          return host.toolGetWorkspaceState()
        default:
          return host.executePluginTool(call.function.name, call.function.arguments)
      }
    }
  }

  private toolReadTerminal(args: Record<string, unknown>): string {
    const target = typeof args.terminal === 'string' ? args.terminal : null
    const pane = this.findTerminal(target)
    if (!pane) {
      const open = this.panesIn(this.selectedWorkspaceUid)
        .filter((p) => p.kind === 'Terminal')
        .map((p) => p.nickname)
      return target
        ? `Terminal '${target}' not found. Open terminals: ${open.join(', ') || '(none)'}.`
        : 'No terminal is open.'
    }
    const screen = trimScreen(this.screenFor(pane.uid))
    if (!screen) return `Terminal '${pane.nickname}' has no visible output yet.`
    return `Terminal '${pane.nickname}':\n${capScreenForAgent(screen, 4000)}`
  }

  private toolGetWorkspaceState(): string {
    const snap = this.contextProvider().snapshot()
    const ws = snap.activeWorkspace ? `${snap.activeWorkspace.name} (${snap.activeWorkspace.path})` : 'none'
    const terms = snap.terminals.length
      ? snap.terminals
          .map(
            (t) =>
              `- ${t.nickname} (${t.foregroundProcessName || t.shellName || 'shell'}, alive=${t.isRunning}${t.isActive ? ', ACTIVE' : ''})`
          )
          .join('\n')
      : '(none)'
    const browsers = snap.browsers.length
      ? snap.browsers.map((b) => `- ${b.nickname}: ${b.url || '(blank)'}${b.isActive ? ' [ACTIVE]' : ''}`).join('\n')
      : '(none)'
    const workspaces = snap.workspaces.map((w) => `- ${w.name}: ${w.path}`).join('\n') || '(none)'
    return `Active workspace: ${ws}\nOpen terminals:\n${terms}\nOpen browsers:\n${browsers}\nWorkspaces:\n${workspaces}`
  }

  private findTerminal(needle: string | null | undefined): PaneRecord | null {
    const terminals = this.panesIn(this.selectedWorkspaceUid).filter((p) => p.kind === 'Terminal')
    if (!terminals.length) return null
    if (!needle || needle.toLowerCase() === 'active') {
      const uid = this.activeTerminalUid()
      return terminals.find((p) => p.uid === uid) ?? terminals[terminals.length - 1]
    }
    const exact = terminals.find((p) => p.nickname.toLowerCase() === needle.toLowerCase())
    if (exact) return exact
    const nicknameMatches = resolveNickname(needle, terminals.map((p) => p.nickname))
    if (nicknameMatches.length === 1) {
      return terminals.find((p) => p.nickname === nicknameMatches[0]) ?? null
    }
    if (nicknameMatches.length > 1) {
      Log.warn(`Agent: nickname '${needle}' is ambiguous: ${nicknameMatches.join(', ')}`)
      return null
    }
    /*
     * Fall back to what the pane actually is: a tool's title ("opencode") or
     * the program running inside it ("qodercli"). That is how users name panes,
     * and the old fallback only looked at the active terminal's program before
     * returning null unconditionally.
     */
    const matches = terminals.filter((pane) => this.paneHintMatches(pane, needle))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      Log.warn(
        `Agent: terminal '${needle}' is ambiguous: ${matches.map((p) => p.nickname).join(', ')}`
      )
    }
    return null
  }

  /** Every label a user might use for a pane in a sentence. */
  private paneLabels(pane: PaneRecord): string[] {
    const labels = new Set<string>()
    const add = (value: string | null | undefined): void => {
      const text = value?.trim()
      if (text) labels.add(text)
    }
    add(pane.title)
    if (pane.kind === 'Browser') {
      add('browser')
      return [...labels]
    }
    add(this.ptys.get(pane.uid)?.foreground?.replace(/\.exe$/i, ''))
    add(firstToken(pane.startupCommand ?? ''))
    return [...labels]
  }

  private paneHintMatches(pane: PaneRecord, hint: string): boolean {
    const needle = hint.trim()
    if (!needle) return false
    const flatNeedle = needle.toLowerCase().replace(/[\s._-]+/g, '')
    return this.paneLabels(pane).some((label) => {
      if (label.toLowerCase() === needle.toLowerCase()) return true
      // Short fragments would match half the toolbox ("er" in "terminal").
      if (flatNeedle.length < 3) return false
      const flatLabel = label.toLowerCase().replace(/[\s._-]+/g, '')
      if (flatLabel.length < 3) return false
      return flatLabel.includes(flatNeedle) || flatNeedle.includes(flatLabel)
    })
  }

  private paneLabel(pane: PaneRecord): string {
    const extra =
      pane.kind === 'Browser'
        ? pane.url?.trim()
        : this.ptys.get(pane.uid)?.foreground?.trim()
    const parts = [pane.title, extra].filter((value): value is string => Boolean(value))
    return [...new Set(parts)].join(' / ') || pane.nickname || 'pane'
  }

  private findBrowser(needle: string | null | undefined): BrowserPane | null {
    const panes = this.panesIn(this.selectedWorkspaceUid).filter((p) => p.kind === 'Browser')
    if (!panes.length) return null
    if (!needle || needle.toLowerCase() === 'active') {
      const uid = this.activeBrowserUid()
      return (uid ? this.browsers.get(uid) : undefined) ?? this.browsers.get(panes[panes.length - 1].uid) ?? null
    }
    const exact = panes.find((p) => p.nickname.toLowerCase() === needle.toLowerCase())
    if (exact) return this.browsers.get(exact.uid) ?? null
    const matches = resolveNickname(needle, panes.map((p) => p.nickname))
    return matches.length === 1 ? (this.browsers.get(matches[0]) ?? null) : null
  }

  /** The browser pane a bare `POST /navigate` should target. */
  findBrowserPane(needle: string): BrowserPane | null {
    return this.findBrowser(needle)
  }

  focusedBrowserPane(): BrowserPane | null {
    return this.findBrowser(null)
  }

  /**
   * Drive one browser pane to a URL, normalising it the same way the address bar
   * does — so the API and the UI cannot resolve `example.com` differently.
   */
  async browserNavigate(uid: string, url: string): Promise<string> {
    const pane = this.browsers.get(uid)
    if (!pane) return 'Browser pane not found.'
    await pane.navigate(url)
    return `Navigated ${pane.title || 'pane'} to ${url}.`
  }

  private toolSpawnTerminal(args: Record<string, unknown>): string {
    const shell = typeof args.shell === 'string' ? args.shell : null
    this.ensureDefaultWorkspace()
    const ws = this.selectedWorkspace
    if (!ws) return 'Could not open a terminal.'
    const pane = this.addPane({
      id: 0,
      workspaceId: ws.id,
      uid: newUid(),
      kind: 'Terminal',
      title: 'Terminal',
      x: 0,
      y: 0,
      width: PANE_DEFAULT_WIDTH,
      height: PANE_DEFAULT_HEIGHT,
      shellName: shell ?? '',
      nickname: '',
      workingDirectory: ws.path,
      url: '',
      startupCommand: '',
      commandCompleted: false
    })
    this.announcePane(pane.uid)
    return `Spawned terminal '${pane.nickname}' (${pane.shellName || 'default shell'}).`
  }

  private async toolRunCommand(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const command = typeof args.command === 'string' ? args.command.trim() : ''
    if (!command) return 'No command provided.'

    const terminalName = typeof args.terminal === 'string' ? args.terminal : null
    let terminal = this.findTerminal(terminalName)
    if (!terminal) {
      const open = this.panesIn(this.selectedWorkspaceUid)
        .filter((p) => p.kind === 'Terminal')
        .map((p) => p.nickname)
      if (terminalName) {
        return `Terminal '${terminalName}' not found. Open terminals: ${open.join(', ') || '(none)'}.`
      }
      // No terminal named and none active: open one, matching the original.
      this.ensureDefaultWorkspace()
      const ws = this.selectedWorkspace
      if (!ws) return 'Could not open a terminal.'
      terminal = this.addPane({
        id: 0,
        workspaceId: ws.id,
        uid: newUid(),
        kind: 'Terminal',
        title: 'Terminal',
        x: 0,
        y: 0,
        width: PANE_DEFAULT_WIDTH,
        height: PANE_DEFAULT_HEIGHT,
        shellName: '',
        nickname: '',
        workingDirectory: ws.path,
        url: '',
        startupCommand: '',
        commandCompleted: false
      })
      this.announcePane(terminal.uid)
    }

    const verdict = evaluate(command)
    if (verdict.isDenied) {
      Log.warn(`Agent: CommandPolicy refused a command (${verdict.reason}).`)
      return `Command refused by policy (${verdict.reason}): ${command}`
    }
    if (this.settings.Settings.confirmDestructiveCommands && verdict.requiresConfirmation) {
      const approved = await this.confirm(
        'destructiveCommand',
        'The AI wants to run a potentially destructive command:',
        command
      )
      if (!approved) return `Command blocked by the user: ${command}`
    }

    const session = this.ptys.get(terminal.uid)
    if (!session) return `Terminal '${terminal.nickname}' is not running.`
    session.sendCommand(command)

    let screen: string
    try {
      screen = await this.waitForCommandOutput(terminal.uid, signal)
    } catch (err) {
      if (signal.aborted) {
        screen = `${capScreenForAgent(trimScreen(this.screenCache.get(terminal.uid) ?? ''))}\n[cancelled]`
      } else {
        throw err
      }
    }

    if (!screen.trim()) return `Command sent to '${terminal.nickname}' (no output yet).`
    return capScreenForAgent(screen)
  }

  /**
   * Poll the pane's screen until it stops changing and either lands on a shell
   * prompt or goes quiet. The timing ladder is unchanged from the Avalonia build
   * because TUI apps rely on it: a fast command returns in ~800 ms, a slow build
   * still returns at 15 s with a "[command may still be running]" marker rather
   * than blocking the agent forever.
   */
  private async waitForCommandOutput(uid: string, signal: AbortSignal): Promise<string> {
    const started = Date.now()
    await delay(INITIAL_DELAY_MS, signal)
    let last = trimScreen(this.screenCache.get(uid) ?? '')
    let stable = 0

    while (Date.now() - started < HARD_TIMEOUT_MS) {
      await delay(POLL_INTERVAL_MS, signal)
      const current = trimScreen(this.screenCache.get(uid) ?? '')
      stable = current === last ? stable + 1 : 0
      last = current
      const elapsed = Date.now() - started
      if (stable >= STABLE_POLLS && elapsed >= MIN_WAIT_MS) {
        if (endsWithShellPrompt(current) || elapsed >= NO_PROMPT_QUIET_MS) return last
      }
    }
    Log.warn('Agent: command wait timed out')
    return `${last}\n[command may still be running]`
  }

  private async toolTypeInTerminal(args: Record<string, unknown>): Promise<string> {
    const text = typeof args.text === 'string' ? args.text : ''
    if (!text.trim()) return 'No text provided.'

    const terminalName = typeof args.terminal === 'string' ? args.terminal : null
    const terminal = this.findTerminal(terminalName)
    if (!terminal) {
      const open = this.panesIn(this.selectedWorkspaceUid)
        .filter((p) => p.kind === 'Terminal')
        .map((p) => p.nickname)
      return terminalName
        ? `Terminal '${terminalName}' not found. Open terminals: ${open.join(', ') || '(none)'}.`
        : `No active terminal. Open terminals: ${open.join(', ') || '(none)'}.`
    }

    if (this.settings.Settings.confirmDestructiveCommands && isDestructiveSubmission(text)) {
      const approved = await this.confirm(
        'destructiveCommand',
        'The AI wants to type input containing a potentially destructive command:',
        text.length > 300 ? `${text.slice(0, 300)}…` : text
      )
      if (!approved) return 'Input blocked by the user.'
    }

    const session = this.ptys.get(terminal.uid)
    if (!session) return `Terminal '${terminal.nickname}' is not running.`
    session.write(text)
    return `Typed into '${terminal.nickname}'.`
  }

  private toolFocusTerminal(args: Record<string, unknown>): string {
    const terminalName = typeof args.terminal === 'string' ? args.terminal : ''
    if (!terminalName.trim()) return 'No terminal nickname provided.'
    const terminal = this.findTerminal(terminalName)
    if (!terminal) return `Terminal '${terminalName}' not found.`
    this.applyFocus(terminal.uid)
    return `'${terminal.nickname}' now fills the left 65% of the workspace.`
  }

  /**
   * Close exactly one pane. Terminals are matched by nickname, tool title, or
   * the program actually running in them; browsers by nickname or "browser".
   * Ambiguity is reported instead of guessing, so one named pane can never take
   * unrelated sessions with it.
   */
  private toolClosePane(args: Record<string, unknown>): string {
    const hint = typeof args.pane === 'string' ? args.pane.trim() : ''
    if (!hint) return 'Which pane should I close? Give its nickname or the program running in it.'
    const panes = this.panesIn(this.selectedWorkspaceUid)
    if (!panes.length) return 'No panes are open in this workspace.'
    const describePanes = (): string =>
      panes.map((p) => `${p.nickname} (${this.paneLabel(p)})`).join(', ')

    let pane: PaneRecord | null = null
    if (hint.toLowerCase() === 'active') {
      const uid = this.activePaneUid.get(this.selectedWorkspaceUid)
      pane = panes.find((p) => p.uid === uid) ?? null
    } else {
      const exact = panes.find((p) => p.nickname.toLowerCase() === hint.toLowerCase())
      if (exact) {
        pane = exact
      } else {
        const nicknameMatches = resolveNickname(
          hint,
          panes.map((p) => p.nickname)
        )
        if (nicknameMatches.length > 1) {
          return `'${hint}' matches more than one nickname: ${nicknameMatches.join(', ')}. Be more specific.`
        }
        if (nicknameMatches.length === 1) {
          pane = panes.find((p) => p.nickname === nicknameMatches[0]) ?? null
        } else {
          const matches = panes.filter((p) => this.paneHintMatches(p, hint))
          if (matches.length > 1) {
            return `'${hint}' matches more than one pane: ${matches
              .map((p) => `${p.nickname} (${this.paneLabel(p)})`)
              .join(', ')}. Tell me which nickname to close.`
          }
          pane = matches[0] ?? null
        }
      }
    }

    if (!pane) return `No pane matched '${hint}'. Open panes: ${describePanes()}.`
    const label = this.paneLabel(pane)
    this.removePane(pane.uid)
    this.send(PushChannels.command, { kind: 'close-pane', uid: pane.uid })
    return `Closed ${pane.nickname} (${label}).`
  }

  private toolAddWorkspace(args: Record<string, unknown>): string {
    const path = typeof args.path === 'string' ? args.path.trim() : ''
    const serverQuery = typeof args.server === 'string' ? args.server.trim() : ''
    if (serverQuery) {
      const servers = this.settings.Settings.remoteServers ?? []
      const server = findRemoteServer(servers, serverQuery)
      if (!server) {
        const known = servers.map((s) => s.name || s.host || s.distro).filter(Boolean)
        return `No remote server matches '${serverQuery}'. Saved servers: ${known.join(', ') || '(none)'}.`
      }
      const remotePath = path || server.defaultPath || '~'
      const ws = this.createRemoteWorkspace(server.id, remotePath)
      if (!ws) return 'Could not create the remote workspace.'
      return `Added remote workspace '${ws.name}' on ${server.name || server.host} at ${ws.path}.`
    }
    if (!path) return 'No path provided.'
    const resolved = path.replace(/^~(?=$|[\\/])/, homedir())
    if (!existsSync(resolved)) return `Path does not exist: ${resolved}`
    if (this.workspaces.some((w) => w.path.toLowerCase() === resolved.toLowerCase())) {
      return `That folder is already a workspace: ${resolved}`
    }
    const ws = this.createWorkspace(resolved)
    return `Added workspace '${ws.name}' at ${ws.path}.`
  }

  createWorkspace(path: string): WorkspaceRecord {
    const ws: WorkspaceRecord = {
      id: 0,
      uid: newUid(),
      name: basename(path) || path,
      path,
      backgroundImagePath: this.settings.Settings.backgroundImagePath,
      backgroundOpacity: this.settings.Settings.backgroundOpacity,
      orderIndex: this.workspaces.length
    }
    this.workspaces.push(ws)
    this.scheduleSave()
    /*
     * A new workspace is intentionally empty: the renderer shows the
     * Initialize Workspace card, and the user chooses what to spawn. Seeding
     * tools here used to open the first few automatically, which meant the card
     * was never reachable on a brand-new workspace.
     *
     * Selecting and announcing it here — rather than at each call site — keeps
     * the rail's folder picker, the landing page, the agent's add_workspace and
     * the control API on one path. Without the push the renderer still has the
     * old workspace list and the new one never becomes visible.
     */
    this.selectWorkspace(ws.uid)
    this.send(PushChannels.command, { kind: 'workspace-added', uid: ws.uid })
    return ws
  }

  /**
   * A workspace bound to a saved remote server.
   *
   * `path` is a *remote* path — POSIX, possibly `~/…` — so none of the local
   * checks `createWorkspace` implies apply. The record carries `kind`/`serverId`
   * so terminal panes in it launch `ssh.exe`/`wsl.exe` instead of a local shell.
   */
  createRemoteWorkspace(serverId: string, path: string): WorkspaceRecord | null {
    const server = (this.settings.Settings.remoteServers ?? []).find((s) => s.id === serverId)
    if (!server) return null
    const remotePath = (path ?? '').trim() || server.defaultPath || '~'
    const ws: WorkspaceRecord = {
      id: 0,
      uid: newUid(),
      name: `${posixBasename(remotePath) || '/'} · ${server.name || server.host || server.distro || 'Remote'}`,
      path: remotePath,
      backgroundImagePath: this.settings.Settings.backgroundImagePath,
      backgroundOpacity: this.settings.Settings.backgroundOpacity,
      orderIndex: this.workspaces.length,
      kind: server.kind,
      serverId: server.id
    }
    this.workspaces.push(ws)
    this.scheduleSave()

    // The remote path picker keeps an MRU so revisiting a directory is one tap.
    const recent = [remotePath, ...server.recentPaths.filter((p) => p !== remotePath)].slice(0, 10)
    this.settings.patch({
      remoteServers: (this.settings.Settings.remoteServers ?? []).map((s) =>
        s.id === server.id ? { ...s, recentPaths: recent } : s
      )
    })

    this.selectWorkspace(ws.uid)
    this.send(PushChannels.command, { kind: 'workspace-added', uid: ws.uid })
    return ws
  }

  /** Create a workspace without selecting or announcing it (default/capture paths). */
  createWorkspaceSafe(path: string): WorkspaceRecord {
    const target = path && existsSync(path) ? path : homedir()
    const ws: WorkspaceRecord = {
      id: 0,
      uid: newUid(),
      name: basename(target) || 'Home',
      path: target,
      backgroundImagePath: this.settings.Settings.backgroundImagePath,
      backgroundOpacity: this.settings.Settings.backgroundOpacity,
      orderIndex: 0
    }
    this.workspaces.push(ws)
    this.scheduleSave()
    return ws
  }

  private toolSetWorkspace(args: Record<string, unknown>): string {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    if (!name) return 'No workspace name provided.'
    const exact = this.workspaces.find((w) => w.name.toLowerCase() === name.toLowerCase())
    const match = exact ?? this.workspaces.find((w) => resolveNickname(name, [w.name]).length === 1)
    if (!match) {
      return `Workspace '${name}' not found. Available: ${this.workspaces.map((w) => w.name).join(', ')}.`
    }
    this.selectWorkspace(match.uid)
    this.send(PushChannels.command, { kind: 'switch-workspace', uid: match.uid })
    return `Switched to workspace '${match.name}'.`
  }

  private toolListWorkspaces(): string {
    const active = this.selectedWorkspace
    return this.workspaces
      .map((w) => `- ${w.name}: ${w.path}${w.uid === active?.uid ? '  <-- ACTIVE' : ''}`)
      .join('\n')
  }

  private toolRunTool(args: Record<string, unknown>): string {
    const name = typeof args.name === 'string' ? args.name.trim() : ''
    if (!name) return 'No tool name provided.'
    return this.openToolByName(name)
  }

  /**
   * Resolve a tool by name and open it in a dedicated pane.
   *
   * One function so every caller agrees. The agent's `run_tool`, the Settings
   * window's Run button, a dashboard tile and the workspace seeder all land here, and
   * all get the same "no tool named X" message, the same validation and the same
   * not-on-PATH check — none of which can be forgotten at a call site.
   *
   * @param ws the workspace to open the pane in. Defaults to the selected one, which
   *   is right for anything the user asked for; the seeder passes a workspace it has
   *   only just created, which is not selected yet.
   * @returns a message for the user, or `''` on success.
   */
  private openToolByName(name: string, ws?: WorkspaceRecord): string {
    const tool = resolveTool(this.settings.Settings, name)
    if (!tool) {
      const names = this.settings.Settings.tools.map((t) => t.name).join(', ')
      return `No configured or built-in tool named '${name}'. Configured tools: ${names || '(none)'}.`
    }
    const target = ws ?? this.selectedWorkspace
    if (!target) return 'Could not open the tool.'
    const remote = target.kind === 'Ssh' || target.kind === 'Wsl'
    /*
     * Re-validate rather than trust the stored definition. A tool written before
     * validation existed, or hand-edited in `settings.json`, can still be broken,
     * and an empty command used to open a pane that ran nothing and closed again
     * while the agent reported success.
     *
     * Skipped for a remote workspace: the check is a local PATH probe, and the
     * tool will run on the far side where local PATH says nothing.
     */
    const blocked = remote ? null : this.toolLaunchProblem(tool)
    if (blocked) {
      /*
       * The message still goes back to the caller — the agent needs to be told the
       * tool did not open — and is also pushed to the renderer so a human clicking
       * a button finds out why nothing happened.
       */
      this.notifyToolMissing(tool.name, tool.command, blocked)
      return blocked
    }

    const cwd = remote
      ? target.path
      : tool.workingDirectory?.trim()
        ? tool.workingDirectory
        : existsSync(target.path)
          ? target.path
          : homedir()

    const pane = this.addPane({
      id: 0,
      workspaceId: target.id,
      workspaceUid: target.uid,
      uid: newUid(),
      kind: 'Terminal',
      title: tool.name,
      x: 0,
      y: 0,
      width: PANE_DEFAULT_WIDTH,
      height: PANE_DEFAULT_HEIGHT,
      shellName: tool.shell,
      nickname: '',
      workingDirectory: cwd,
      url: '',
      startupCommand: tool.command,
      commandCompleted: false
    })
    this.announcePane(pane.uid)
    return `Opened '${tool.name}' in its own pane.`
  }

  private toolOpenBrowser(args: Record<string, unknown>): string {
    const url = typeof args.url === 'string' ? args.url : null
    this.ensureDefaultWorkspace()
    const ws = this.selectedWorkspace
    if (!ws) return 'Could not open a browser.'
    const pane = this.addPane({
      id: 0,
      workspaceId: ws.id,
      uid: newUid(),
      kind: 'Browser',
      title: 'Browser',
      x: 0,
      y: 0,
      width: PANE_DEFAULT_WIDTH,
      height: PANE_DEFAULT_HEIGHT,
      shellName: '',
      nickname: '',
      workingDirectory: '',
      url: url ?? '',
      startupCommand: '',
      commandCompleted: false
    })
    this.announcePane(pane.uid)
    return `Spawned browser '${pane.nickname}'${url ? ` at ${normalizeUrl(url)}` : ''}.`
  }

  private toolNavigateBrowser(args: Record<string, unknown>): string {
    const url = typeof args.url === 'string' ? args.url.trim() : ''
    if (!url) return 'No URL provided.'
    const browserName = typeof args.browser === 'string' ? args.browser : null
    const browser = this.findBrowser(browserName)
    if (!browser) {
      const open = this.panesIn(this.selectedWorkspaceUid)
        .filter((p) => p.kind === 'Browser')
        .map((p) => p.nickname)
      return browserName
        ? `Browser '${browserName}' not found. Open browsers: ${open.join(', ') || '(none)'}.`
        : 'No browser is open.'
    }
    browser.navigate(url)
    return `Navigated '${browser.uid}' to ${normalizeUrl(url)}.`
  }

  private async toolReadBrowser(args: Record<string, unknown>): Promise<string> {
    const browserName = typeof args.browser === 'string' ? args.browser : null
    const browser = this.findBrowser(browserName)
    if (!browser) return 'No browser is open.'
    return capScreenForAgent(await browser.read(), 8000)
  }

  private async toolBrowserScript(args: Record<string, unknown>): Promise<string> {
    if (!this.settings.Settings.allowBrowserScripts) {
      return 'Browser scripts are disabled. Enable "Allow AI to run JavaScript in browsers" in Settings.'
    }
    const script = typeof args.script === 'string' ? args.script : ''
    if (!script.trim()) return 'No script provided.'
    const browserName = typeof args.browser === 'string' ? args.browser : null
    const browser = this.findBrowser(browserName)
    if (!browser) return 'No browser is open.'
    return capScreenForAgent(await browser.script(script), 8000)
  }

  private async executePluginTool(name: string, argumentsJson: string): Promise<string> {
    if (!this.plugins.hasTool(name)) return `Unknown tool: ${name}`
    const result = await this.plugins.invoke(name, parseToolArguments(argumentsJson))
    if (result.success) return result.output ?? 'Done.'
    return `Error: ${result.error ?? `plugin tool '${name}' failed`}`
  }

  // -------------------------------------------------------------------------
  // spotlight
  // -------------------------------------------------------------------------

  agentsForUi(): AgentEntry[] {
    return agentEntries(this.settings.Settings)
  }

  private visibleToolDefinitions(): ToolDefinition[] {
    const settings = this.settings.Settings
    return agentEntries(settings)
      .filter((agent) => isAgentVisible(agent, settings.showUndetectedAgents))
      .map((agent) => ({
        name: agent.name,
        command: agent.command,
        workingDirectory: '',
        shell: '',
        launchDirectly: agent.launchDirectly
      }))
  }

  spotlightCommands(): SpotlightCommand[] {
    const s = this.settings.Settings
    return [
      ...builtInCommands(),
      ...electronCommands(),
      ...workspaceCommands(this.workspaces),
      ...paneCommands(
        this.panesIn(this.selectedWorkspaceUid).map((p) => ({
          uid: p.uid,
          nickname: p.nickname,
          kind: p.kind
        }))
      ),
      ...settingCommands(s),
      ...toolCommands(this.visibleToolDefinitions())
    ]
  }

  rankSpotlight(query: string): SpotlightRow[] {
    const suggestionIds = [
      ...builtInSuggestionIds(),
      ...this.visibleToolDefinitions()
        .filter((t) => t.name.trim())
        .map((t) => `pano.tool.run:${t.name}`)
    ]
    return rank(
      query,
      this.spotlightCommands(),
      this.recents.recentIds(5),
      suggestionIds,
      (id) => this.recents.boost(id)
    )
  }

  invokeSpotlight(id: string): { ok: boolean; message: string } {
    const toggle = toggleSpecFor(id)
    if (toggle) {
      const key = toggle.key
      const next = !this.settings.Settings[key]
      this.settings.patch({ [key]: next } as Partial<AppSettings>)
      this.settings.saveNow()
      return { ok: true, message: `${toggle.title}: ${next ? 'on' : 'off'}` }
    }
    const toolName = toolTargetName(id)
    if (toolName) return { ok: true, message: this.toolRunTool({ name: toolName }) }
    const paneTarget = paneTargetNickname(id)
    if (paneTarget) {
      const pane = this.panesIn(this.selectedWorkspaceUid).find(
        (p) => p.nickname.toLowerCase() === paneTarget.nickname.toLowerCase()
      )
      if (!pane) return { ok: false, message: `Pane '${paneTarget.nickname}' not found.` }
      if (paneTarget.action === 'focus') {
        this.setActivePane(pane.uid)
        this.send(PushChannels.command, { kind: 'set-active-pane', uid: pane.uid })
        return { ok: true, message: `Focused ${pane.nickname}.` }
      }
      if (paneTarget.action === 'zoom') {
        const isCurrent = this.focusedPaneUid.get(this.selectedWorkspaceUid) === pane.uid
        this.applyFocus(isCurrent ? null : pane.uid)
        return { ok: true, message: isCurrent ? 'Restored the grid.' : `Expanded ${pane.nickname}.` }
      }
      this.removePane(pane.uid)
      this.send(PushChannels.command, { kind: 'close-pane', uid: pane.uid })
      return { ok: true, message: `Closed ${pane.nickname}.` }
    }
    const workspaceUid = workspaceTargetUid(id, this.workspaces)
    if (workspaceUid) {
      this.selectWorkspace(workspaceUid)
      this.send(PushChannels.command, { kind: 'switch-workspace', uid: workspaceUid })
      return { ok: true, message: 'Switched workspace.' }
    }

    switch (id) {
      case 'pano.terminal.new': {
        const pane = this.createPaneForClient({ kind: 'Terminal' })
        return pane ? { ok: true, message: 'Terminal spawned.' } : { ok: false, message: 'Could not spawn terminal.' }
      }
      case 'pano.browser.new': {
        const pane = this.createPaneForClient({ kind: 'Browser' })
        return pane ? { ok: true, message: 'Browser spawned.' } : { ok: false, message: 'Could not spawn browser.' }
      }
      case 'pano.ai.toggle': {
        const next = !this.settings.Settings.isAiBarVisible
        this.settings.patch({ isAiBarVisible: next })
        this.send(PushChannels.command, {
          kind: 'ai-bar',
          visible: next
        })
        return { ok: true, message: `AI bar ${next ? 'shown' : 'hidden'}.` }
      }
      case 'pano.whatsNew.open':
        this.send(PushChannels.command, { kind: 'open-whats-new' })
        return { ok: true, message: "What's New opened." }
      case 'pano.workspace.rail':
        this.send(PushChannels.command, { kind: 'toggle-workspace-rail' })
        return { ok: true, message: 'Workspace rail toggled.' }
      case 'pano.settings.open':
        this.send(PushChannels.command, { kind: 'open-settings' })
        return { ok: true, message: 'Settings opened.' }
      case 'pano.tools.closeAll':
        this.closeAllPanes()
        return { ok: true, message: 'All tools closed.' }
      case 'pano.workspace.next': {
        const index = this.workspaces.findIndex((w) => w.uid === this.selectedWorkspaceUid)
        const next = this.workspaces[(index + 1) % this.workspaces.length]
        this.selectWorkspace(next.uid)
        this.send(PushChannels.command, { kind: 'switch-workspace', uid: next.uid })
        return { ok: true, message: `Switched to ${next.name}.` }
      }
      case 'pano.workspace.previous': {
        const index = this.workspaces.findIndex((w) => w.uid === this.selectedWorkspaceUid)
        const prev = this.workspaces[(index - 1 + this.workspaces.length) % this.workspaces.length]
        this.selectWorkspace(prev.uid)
        this.send(PushChannels.command, { kind: 'switch-workspace', uid: prev.uid })
        return { ok: true, message: `Switched to ${prev.name}.` }
      }
      case 'pano.workspace.add':
        this.send(PushChannels.command, { kind: 'add-workspace' })
        return { ok: true, message: 'Pick a folder to add as a workspace.' }
      case 'pano.workspace.addRemote':
        this.send(PushChannels.command, { kind: 'add-remote-workspace' })
        return { ok: true, message: 'Pick a server to add a remote workspace.' }
      case 'pano.remote.forwardPort': {
        const ws = this.selectedWorkspace
        if (!ws || (ws.kind !== 'Ssh' && ws.kind !== 'Wsl')) {
          return { ok: false, message: 'The current workspace is not remote.' }
        }
        this.send(PushChannels.command, { kind: 'forward-port' })
        return { ok: true, message: 'Forward a remote port.' }
      }
      default:
        return { ok: false, message: `Unknown command: ${id}` }
    }
  }

  // -------------------------------------------------------------------------
  // settings side effects
  // -------------------------------------------------------------------------

  private onSettingsChanged(settings: AppSettings): void {
    const win = this.deps.window
    // A debounced save can land after the window has gone; sending to a
    // destroyed WebContents throws and takes the shutdown path with it.
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      this.send(PushChannels.settings, settings)
    }
    if (!win.isDestroyed()) win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver')
    for (const child of BrowserWindow.getAllWindows()) {
      if (child === win || child.isDestroyed()) continue
      // Settings and Help are separate windows with their own stores; without
      // this broadcast, a toggle flipped in the workspace card would not be
      // reflected in an already-open Settings window (or vice versa).
      if (!child.webContents.isDestroyed()) child.webContents.send(PushChannels.settings, settings)
      child.setAlwaysOnTop(settings.alwaysOnTop)
    }
    // SettingsService already schedules its own debounced SQLite persist;
    // do not call `this.scheduleSave()` here (which saves workspaces/JumpList
    // and previously fed back into `onSettingsChanged` every 300ms).
  }

  // -------------------------------------------------------------------------
  // bootstrap
  // -------------------------------------------------------------------------

  async bootstrap(): Promise<BootstrapPayload> {
    await this.plugins.loadAll()
    this.registerControlRoutes()
    this.control.start()

    const settings = this.settings.Settings
    const ws = this.selectedWorkspace
    return {
      settings,
      workspaces: this.workspaces,
      panes: this.panes,
      terminals: this.terminalState(),
      appInfo: {
        version: app.getVersion(),
        platform: process.platform,
        isPackaged: app.isPackaged,
        userDataPath: app.getPath('userData'),
        statePath: this.agentStatePath,
        dbPath: this.store.dbPath,
        dev: this.deps.dev,
        // Windows 10 accepts `titleBarOverlay` and draws nothing, so the renderer
        // needs to know whether to draw its own window buttons. See
        // `supportsNativeCaption`.
        nativeCaption: supportsNativeCaption()
      },
      control: {
        running: this.control.status().running,
        port: this.control.port,
        baseUrl: `http://127.0.0.1:${this.control.port}`
      },
      systemBackdrop: systemBackdropSupported(),
      plugins: { tools: this.plugins.getTools(), plugins: this.plugins.names },
      terminalThemes: TERMINAL_THEMES,
      fonts: TERMINAL_FONTS,
      backgroundDataUrl: await readBackgroundDataUrl(
        ws?.backgroundImagePath || settings.backgroundImagePath
      )
    }
  }

  private registerControlRoutes(): void {
    const host = this

    /*
     * The pane list, not just a count.
     *
     * Counts alone make the API useless for its actual purpose: an external agent
     * cannot learn a pane's nickname, so it cannot address one, and cannot tell
     * which pane is running or focused. The Avalonia build returned
     * `{nickname, kind, running, focused}` and this returned `panes: 3`. The list
     * is the whole point of the endpoint; the counts stay for callers that only
     * want a liveness ping.
     */
    this.control.route('GET', '/status', async () => {
      const selected = host.selectedWorkspaceUid
      const active = host.activePaneUid.get(selected) ?? null
      return {
        ok: true,
        app: 'pano',
        version: app.getVersion(),
        workspaces: host.workspaces.length,
        panes: host.panes.length,
        terminals: host.ptys.list().length,
        browsers: host.browsers.list().length,
        agentBusy: host.agent.isRunning,
        selectedWorkspace: host.selectedWorkspace?.name ?? null,
        paneList: host.panes.map((p) => {
          const session = p.kind === 'Terminal' ? host.ptys.get(p.uid) : null
          return {
            uid: p.uid,
            nickname: p.nickname,
            kind: p.kind,
            title: p.title,
            workspace: host.workspaces.find((w) => w.uid === p.workspaceUid)?.name ?? null,
            running: p.kind === 'Terminal' ? session?.isRunning === true : true,
            // The subtitle the user sees, so an agent can tell "the claude pane"
            // from an idle one without reading the screen.
            program: p.kind === 'Terminal' ? (session?.foreground ?? '') : p.url,
            focused: p.uid === active
          }
        })
      }
    })

    /*
     * `shell` and `cwd` are honoured.
     *
     * They were accepted and silently dropped, so an agent could ask for a
     * PowerShell in a project's directory and got a cmd.exe in the previous
     * workspace instead — with a success message. Pass-through now, with the same
     * resolution the tool path uses, so the API and the UI cannot disagree.
     */
    this.control.route('POST', '/spawn', async ({ body }) => {
      const type = String(body.type ?? body.kind ?? 'terminal').toLowerCase()
      if (type === 'terminal') {
        const shell = typeof body.shell === 'string' ? body.shell : undefined
        const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
        return { ok: true, result: host.toolSpawnTerminal({ shell, cwd }) }
      }
      if (type === 'browser') {
        const url = typeof body.url === 'string' ? body.url : undefined
        return { ok: true, result: host.toolOpenBrowser({ url }) }
      }
      return null
    })

    /*
     * `POST /navigate` — drive a browser pane.
     *
     * `BrowserRegistry.navigate` already existed but was only reachable from the
     * agent tool and the UI, so an external caller could open a browser pane and
     * then had no way to put anything in it.
     */
    this.control.route('POST', '/navigate', async ({ body }) => {
      const url = String(body.url ?? '')
      if (!url) return { ok: false, error: 'url is required' }
      const needle = typeof body.pane === 'string' ? body.pane : null
      const pane = needle ? host.findBrowserPane(needle) : host.focusedBrowserPane()
      if (!pane) return { ok: false, error: 'browser pane not found' }
      const target = normalizeUrl(url)
      if (!target) return { ok: false, error: `could not understand ${url}` }
      return { ok: true, result: await host.browserNavigate(pane.uid, target) }
    })

    /*
     * `POST /screenshot` — a PNG of the main window.
     *
     * `capturePage` existed but only behind the dev-only `PANO_CAPTURE` harness,
     * which is disabled in a packaged build, so there was no way to see the app's
     * current state from outside. Base64 so the response stays JSON, matching the
     * rest of the API rather than introducing a content-type negotiation.
     */
    this.control.route('POST', '/screenshot', async () => {
      const target = this.deps.window
      if (!target || target.isDestroyed()) return { ok: false, error: 'no window' }
      try {
        const image = await target.webContents.capturePage()
        return { ok: true, png: image.toPNG().toString('base64') }
      } catch (err) {
        return { ok: false, error: (err as Error).message }
      }
    })

    /*
     * `GET /diagnostics` — the same report the app can write to disk, so a
     * support harness can collect it without asking the user to find a file.
     * Redacted by construction; see `diagnostics.ts`.
     */
    this.control.route('GET', '/diagnostics', async () => ({
      ok: true,
      report: buildDiagnostics([
        {
          name: 'Runtime',
          body: [
            `Workspaces     ${host.workspaces.length}`,
            `Panes          ${host.panes.length}`,
            `Terminals      ${host.ptys.list().length}`,
            `Browsers       ${host.browsers.list().length}`,
            `Agent busy     ${host.agent.isRunning}`
          ].join('\n')
        }
      ])
    }))

    this.control.route('POST', '/type', async ({ body }) => {
      const text = String(body.text ?? '')
      const terminal = typeof body.terminal === 'string' ? body.terminal : null
      if (!text) return { ok: false, error: 'text is required' }
      const result = await host.toolTypeInTerminal({ text, terminal })
      return { ok: true, result }
    })

    this.control.route('GET', '/screen', async ({ query }) => {
      const uid = query.get('uid') ?? host.activeTerminalUid() ?? ''
      const session = host.ptys.get(uid)
      if (!session) return { ok: false, error: 'terminal not found' }
      return {
        ok: true,
        uid,
        prompt: session.foreground,
        text: trimScreen(host.screenCache.get(uid) ?? '')
      }
    })

    this.control.route('POST', '/prompt', async ({ body }) => {
      const prompt = String(body.prompt ?? '').trim()
      if (!prompt) return { ok: false, error: 'prompt is required' }
      void host.agent.run(prompt, {
        onStatus: (t) => host.setStatusText(t),
        onBusy: (b) => host.setBusy(b),
        onLog: (kind, text) => host.logAgent(kind, text),
        onStream: (text) => host.setStreamText(text),
        onUsage: (u) => {
          host.lastUsage = u
          this.send(PushChannels.agentUsage, u)
        },
        onStep: () => undefined
      })
      return { ok: true, accepted: true }
    })

    this.control.route('POST', '/cancel', async () => {
      host.agent.cancel()
      return { ok: true, cancelled: true }
    })

    this.control.route('GET', '/workspaces', async () => ({
      ok: true,
      workspaces: host.workspaces.map((w) => ({ uid: w.uid, name: w.name, path: w.path }))
    }))

    this.control.route('POST', '/workspace', async ({ body }) => {
      const serverQuery = typeof body.server === 'string' ? body.server.trim() : ''
      if (serverQuery) {
        const server = findRemoteServer(this.settings.Settings.remoteServers ?? [], serverQuery)
        if (!server) return { ok: false, error: `no remote server matches '${serverQuery}'` }
        const remotePath = typeof body.path === 'string' && body.path.trim() ? body.path.trim() : server.defaultPath || '~'
        const remote = host.createRemoteWorkspace(server.id, remotePath)
        return remote ? { ok: true, uid: remote.uid } : { ok: false, error: 'could not create the remote workspace' }
      }
      const name = String(body.name ?? body.path ?? '')
      const result = name && existsSync(name) && !this.workspaces.some((w) => w.path === name)
        ? host.createWorkspace(name)
        : null
      if (result) return { ok: true, uid: result.uid }
      const match = host.workspaces.find((w) => w.name.toLowerCase() === name.toLowerCase())
      if (!match) return { ok: false, error: 'workspace not found' }
      host.selectWorkspace(match.uid)
      this.send(PushChannels.command, { kind: 'switch-workspace', uid: match.uid })
      return { ok: true, uid: match.uid }
    })

    this.control.route('GET', '/layout', async ({ query }) => {
      const uid = query.get('workspace') ?? host.selectedWorkspaceUid
      const panes = host.panesIn(uid)
      const settings = host.settings.Settings
      const rects = computeLayout({
        width: host.deps.window.getContentBounds().width,
        height: host.deps.window.getContentBounds().height,
        paneCount: panes.length,
        focusedUid: host.focusedPaneUid.get(uid) ?? null,
        gridPadding: settings.gridPadding,
        gridGap: settings.gridGap,
        // The renderer's reservation rule, re-derived: the strip exists while
        // the bar is persistently shown, and auto-hide — in every window mode
        // — makes it transient. A hover reveal floats over the panes and is
        // deliberately not modelled here.
        titleBarVisible: !settings.autoHideTitleBar,
        aiBarVisible: settings.isAiBarVisible
      })
      return { ok: true, panes: panes.map((p, i) => ({ uid: p.uid, ...rects[i] })) }
    })

    this.control.route('GET', '/token', async () => ({
      ok: true,
      token: host.control.bearerToken,
      warning: 'Possession of this token is equivalent to local code execution.'
    }))

    this.control.route('POST', '/reload', async () => {
      host.deps.window.webContents.reload()
      return { ok: true }
    })

    this.control.route('POST', '/eval', async ({ body }) => {
      const code = String(body.code ?? '')
      const result = await host.deps.window.webContents.executeJavaScript(code)
      return { ok: true, result }
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveNow()
    this.live.dispose()
    this.ptys.disposeAll()
    this.browsers.closeAll()
    this.remote.dispose()
    this.control.stop()
    this.settings.dispose()
    void this.plugins.dispose()
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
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

export const TERMINAL_THEMES = [
  { id: 'Pano', name: 'Pano' },
  { id: 'One Dark', name: 'One Dark' },
  { id: 'Solarized Dark', name: 'Solarized Dark' },
  { id: 'Nord', name: 'Nord' }
]

export const TERMINAL_FONTS = [
  'Cascadia Mono, Consolas, monospace',
  'Consolas, monospace',
  'Cascadia Code, Consolas, monospace',
  'JetBrains Mono, Consolas, monospace',
  'Lucida Console, monospace',
  'Courier New, monospace'
]

async function readBackgroundDataUrl(path: string): Promise<string | null> {
  if (!path || !existsSync(path)) return null
  try {
    const { readFile } = await import('node:fs/promises')
    const { extname } = await import('node:path')
    const mime: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.bmp': 'image/bmp',
      '.gif': 'image/gif',
      '.webp': 'image/webp'
    }
    const buffer = await readFile(path)
    const type = mime[extname(path).toLowerCase()] ?? 'image/png'
    return `data:${type};base64,${buffer.toString('base64')}`
  } catch {
    return null
  }
}

export { defaultAppSettings }
