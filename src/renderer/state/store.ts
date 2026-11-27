/**
 * The renderer's single source of truth.
 *
 * Mirrors the main process's workspace/pane graph, plus the UI state the main
 * process does not care about: which flyout is open, the drag in progress, the
 * spotlight query and the pinned panes.
 *
 * Layout lives here, not in main, because only the renderer can measure. Rects
 * are pushed back to main so the native `WebContentsView` browser panes track
 * the animated DOM panes frame by frame.
 */
import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import type { AppSettings, PaneRecord, PortForward, RemoteServer, WorkspaceRecord } from '@shared/types'
import { defaultAppSettings } from '@shared/types'
import { defaultKeymap } from '@shared/keymap'
import { parkRect } from '@renderer/util/parking'

export interface PaneView extends PaneRecord {
  /** Live placement; `null` until the first layout pass. */
  rect: { x: number; y: number; width: number; height: number } | null
  isPlacing: boolean
  isDragging: boolean
  /** Set for the browser pane while its native view is attached. */
  browserReady: boolean
  url: string
  title: string
  loading: boolean
  /** Main-frame load failure message for a browser pane; cleared when a load starts. */
  error?: string | null
  /** Terminal header state. */
  isRunning: boolean
  exitCode: number | null
  foregroundProcessName: string
  pid: number
}

export interface Canvas {
  width: number
  height: number
  titleBarVisible: boolean
  aiBarVisible: boolean
  aiBarHeight: number
}

type Flyout = 'agent-log' | 'workspace' | null

/** The remote-workspace wizard's three steps, plus whatever the user has picked. */
export interface RemoteDialogState {
  step: 'pick' | 'edit' | 'browse'
  /** The saved server the browse step (or an edit re-entry) belongs to. */
  serverId?: string
  /** The in-flight server being edited; absent while only picking/browsing. */
  draft?: RemoteServer
  /** "WSL folder…" opens the same picker but pre-selects the distro section. */
  focus?: 'wsl'
}

export interface Toast {
  id: number
  kind: 'info' | 'warn' | 'error' | 'success'
  text: string
  /** How long the toast lives, in ms — restarted by `touchToast`. */
  duration: number
  /** Absolute dismissal time; the stack pauses while hovered. */
  expiresAt: number
}

interface AppState {
  ready: boolean
  settings: AppSettings
  workspaces: WorkspaceRecord[]
  panes: Record<string, PaneView>
  paneOrder: string[]
  selectedWorkspaceUid: string
  /**
   * A workspace switch is animated, so the change is applied at the midpoint of
   * the slide rather than immediately. Until then the canvas keeps showing the
   * outgoing workspace.
   */
pendingWorkspaceUid: string | null
activePaneUid: string | null
/**
 * Which pane was last active, per workspace.
 *
 * `activePaneUid` is a single value and has to be replaced on every switch, so it
 * cannot carry history by itself — which is why coming back to a workspace used to
 * fall back to its first pane. This is the memory that makes it come back to
 * *your* pane.
 *
 * Keyed by `workspaceUid`, never by rowid: see AGENTS.md. Entries are validated on
 * read rather than eagerly cleaned, because a remembered pane may have been closed
 * while the workspace was in the background, and the close cannot reach into a
 * workspace that is not selected.
 */
activePaneByWorkspace: Record<string, string>
  focusedPaneUid: string | null
  canvas: Canvas
  flyout: Flyout
  /**
   * Index into `workspaces` while the Ctrl+Tab carousel is being held, or null
   * when it is closed.
   *
   * This is deliberately *not* `selectedWorkspaceUid`: the carousel is a preview,
   * so the highlighted workspace must be able to differ from the live one until the
   * user lets go of the key.
   */
  workspacePeek: number | null
  /** A tool that could not be opened, waiting to be shown as a modal. */
  toolMissing: { name: string; command: string; reason: string } | null
  whatsNewOpen: boolean
  whatsNewVersion: string | null
  whatsNewNotes: string | null
  splitRatios: Record<string, number>
  spotlightOpen: boolean
  /** The radial Ctrl+Shift+A agent spawner. Session-only. */
  agentDialOpen: boolean
  /** The remote workspace wizard (SSH + WSL). Session-only. */
  remoteDialog: RemoteDialogState | null
  /** The port-forward form for a remote workspace; keyed by workspace uid. */
  portForwardDialog: { workspaceUid: string } | null
  /** Live local→remote port forwards, pushed by main. */
  forwards: PortForward[]
  /**
   * The live chord table: factory defaults with the user's overrides from
   * `keymap.json` laid over them (main owns the file; every window gets pushes
   * on change). `useKeyboard` matches presses against this, never against
   * literals, so a rebinding takes effect without a reload.
   */
  keymap: Record<string, string>
  spotlightQuery: string
  titleBarHovered: boolean
  titleBarForced: boolean
  maximized: boolean
  fullScreen: boolean
  promptText: string
  isProcessing: boolean
  agentLog: { id: number; time: string; kind: string; text: string }[]
  agentStep: { index: number; total: number; tool: string; result: string } | null
  tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number } | null
  backgroundDataUrl: string | null
  /** False on Windows 10 and earlier, where Mica renders nothing. */
  systemBackdrop: boolean
  /**
   * True when the OS draws `titleBarOverlay` caption buttons. False on Windows 10,
   * where the overlay is silently ignored, so the title bar draws its own minimize,
   * maximize and close buttons instead.
   */
  nativeCaption: boolean
  /** Dev channel: shows the DEV badge in the title bar. */
  isDev: boolean
  control: { running: boolean; port: number; baseUrl: string }
  plugins: { tools: { name: string; description: string }[]; plugins: string[] }
  appVersion: string
  update: {
    manifest: { latestVersion: string; releaseNotes: string } | null
    phase: string
    status: string
    progress: number
    indeterminate: boolean
    installing: boolean
  }
  toasts: Toast[]
  /** Slot a dragged pane would land in, or null. Drives the drop indicator. */
  dropTargetIndex: number | null
  /**
   * Width reserved by a docked workspace rail, measured by the rail itself.
   * 0 while the rail floats or is closed.
   */
  railInset: number
  /**
   * A pinned rail hidden on purpose (the capsule chip's toggle).
   *
   * The *pin* is a saved preference; this is only its current on-screen state.
   * Hiding keeps the preference, so showing it again restores the docked rail
   * rather than dropping back to the floating switcher.
   */
  railHidden: boolean
  /**
   * Panes that are producing something right now (terminal output streaming).
   * Drives the header activity lamp; browser loading lives on the pane itself.
   */
  paneBusy: Record<string, boolean>

  // actions
  bootstrap(): Promise<void>
  setSettings(patch: Partial<AppSettings>): void
  replaceSettings(settings: AppSettings): void
  setWorkspaces(workspaces: WorkspaceRecord[]): void
  reorderWorkspaces(from: number, to: number): void
  setDropTargetIndex(index: number | null): void
  setCanvas(canvas: Partial<Canvas>): void
  setPaneRect(uid: string, rect: PaneView['rect']): void
  setPaneRects(rects: Record<string, PaneView['rect']>): void
  addPane(pane: PaneRecord): void
  removePane(uid: string): void
  reorderPanes(from: number, to: number): void
  patchPane(uid: string, patch: Partial<PaneView>): void
  setBrowserState(
    uid: string,
    patch: { url?: string; title?: string; loading?: boolean; browserReady?: boolean; error?: string | null }
  ): void
  /**
   * Record that a pane produced output. Cheap, throttled, and idempotent —
   * PTY chunks arrive far faster than anything needs to re-render.
   */
  notePaneOutput(uid: string): void
  setTerminalState(
    uid: string,
    patch: {
      isRunning?: boolean
      exitCode?: number | null
      foregroundProcessName?: string
      pid?: number
    }
  ): void
  selectWorkspace(uid: string): void
  commitWorkspace(): void
  setActivePane(uid: string | null): void
  /**
   * Set the active pane *and* remember it for its workspace.
   *
   * The single writer for both fields. Everything that changes which pane is
   * active goes through here, so `activePaneByWorkspace` cannot fall behind
   * `activePaneUid` — which is exactly how the user's place in a workspace got
   * lost on every switch.
   */
  activate(uid: string | null): void
  /** Set focus mode (or clear it with null) and mirror the result to main. */
  setFocusedPane(uid: string | null): void
  toggleFocus(uid: string): void
  setFlyout(flyout: Flyout): void
  openWorkspacePeek(delta: number): void
  stepWorkspacePeek(delta: number): void
  commitWorkspacePeek(index?: number): void
  cancelWorkspacePeek(): void
  showToolMissing(missing: { name: string; command: string; reason: string }): void
  dismissToolMissing(): void
  openWhatsNew(payload?: { version?: string; notes?: string }): void
  dismissWhatsNew(): void
  setSpotlight(open: boolean, query?: string): void
  setAgentDial(open: boolean): void
  /** Open the remote wizard; `init` defaults to the pick step. */
  openRemoteDialog(init?: Partial<RemoteDialogState>): void
  closeRemoteDialog(): void
  /** The dialog's own step transitions go through here. */
  setRemoteDialog(next: RemoteDialogState | null): void
  openPortForwardDialog(workspaceUid: string): void
  closePortForwardDialog(): void
  setForwards(list: PortForward[]): void
  setKeymap(map: Record<string, string>): void
  setSpotlightQuery(query: string): void
  setTitleBarHovered(hovered: boolean): void
  setWindowState(state: { maximized: boolean; fullScreen: boolean }): void
  setPromptText(text: string): void
  setProcessing(processing: boolean): void
  setAgentLog(entries: AppState['agentLog']): void
  setAgentStep(step: AppState['agentStep']): void
  setTokenUsage(usage: AppState['tokenUsage']): void
  setBackground(dataUrl: string | null): void
  setUpdate(patch: Partial<AppState['update']>): void
  pushToast(kind: Toast['kind'], text: string): void
  /** Restart a toast's dismissal clock — e.g. when the pointer leaves the stack. */
  touchToast(id: number): void
  /** Width reserved by a docked rail; measured by the rail, consumed by layout. */
  setRailInset(inset: number): void
  /** Hide or show the pinned rail; the pin preference is untouched. */
  setRailHidden(hidden: boolean): void
  /**
   * Toggle the left workspace rail through both of its modes:
   * - when `railPinned` is true, toggles `railHidden` without altering the pin preference;
   * - when unpinned, toggles the floating `'workspace'` flyout.
   */
  toggleWorkspaceRail(): void
  setSplitRatio(workspaceUid: string, ratio: number): void
  dismissToast(id: number): void
}

let toastSeq = 0

/** How many toasts exist at once; a burst drops the oldest rather than stacking. */
const TOAST_CAP = 4
const TOAST_DURATION_MS = 4000
const TOAST_ERROR_DURATION_MS = 8000

/*
 * Pane activity tracking for the header lamp.
 *
 * PTY output arrives in bursts — dozens of chunks a second on a build — so the
 * notes are throttled, and a pane stays "busy" for a short tail after its last
 * chunk. Module-level maps rather than store fields: they are bookkeeping, not
 * UI state, and none of them should trigger a render.
 */
const paneBusyTimers = new Map<string, ReturnType<typeof setTimeout>>()
const paneLastOutput = new Map<string, number>()
/** A pane stays lit for this long after its last chunk. */
const PANE_BUSY_TAIL_MS = 1200
/** Notes closer together than this are folded into the previous one. */
const PANE_NOTE_THROTTLE_MS = 200

/**
 * Where a pane parks while its workspace is not on screen.
 *
 * It has to be a real rectangle: a pane is only unmounted when its rect is
 * null, so a hidden pane parked at 0x0 would have its terminal torn down and
 * its PTY killed. Off-canvas keeps the DOM node, the xterm instance and the
 * native browser view all alive and measurable. `parkRect` carries the same
 * defaults as the layout hook's parking pass.
 */
const OFFSCREEN_RECT = parkRect(null)

const initialCanvas: Canvas = {
  width: 0,
  height: 0,
  titleBarVisible: true,
  aiBarVisible: true,
  aiBarHeight: 56
}

/**
 * The in-flight (and then completed) bootstrap.
 *
 * `bootstrap()` must be single-flight: React StrictMode invokes mount effects
 * twice in dev, so `App` kicks it off twice at launch. A second run's `set()`
 * lands after the canvas has been measured and the first layout pass has
 * placed the panes, rebuilding every pane with `rect: null` and resetting the
 * canvas to 0x0 — and nothing re-measures without a real resize, so the panes
 * never render again.
 */
let bootstrapPromise: Promise<void> | null = null

export const useStore = create<AppState>()(
  subscribeWithSelector((set, get) => ({
    ready: false,
    settings: defaultAppSettings(),
    workspaces: [],
    panes: {},
    paneOrder: [],
    selectedWorkspaceUid: '',
    pendingWorkspaceUid: null,
    activePaneUid: null,
    activePaneByWorkspace: {},
    focusedPaneUid: null,
    canvas: initialCanvas,
    flyout: null,
  workspacePeek: null,
  toolMissing: null,
    whatsNewOpen: false,
    whatsNewVersion: null,
    whatsNewNotes: null,
    spotlightOpen: false,
    agentDialOpen: false,
    remoteDialog: null,
    portForwardDialog: null,
    forwards: [],
    spotlightQuery: '',
    keymap: defaultKeymap(),
    titleBarHovered: false,
    titleBarForced: false,
    maximized: false,
    fullScreen: true,
    promptText: '',
    isProcessing: false,
    agentLog: [],
    agentStep: null,
    tokenUsage: null,
    backgroundDataUrl: null,
    systemBackdrop: false,
    nativeCaption: false,
    isDev: false,
    control: { running: false, port: 0, baseUrl: '' },
    plugins: { tools: [], plugins: [] },
    appVersion: '0.0.1',
    update: {
      manifest: null,
      phase: '',
      status: '',
      progress: 0,
      indeterminate: false,
      installing: false
    },
    toasts: [],
    dropTargetIndex: null,
    railInset: 0,
    railHidden: false,
    paneBusy: {},
    splitRatios: {},

    /**
     * Make `uid` the active pane *and* remember it for the current workspace.
     *
     * The single writer for both fields. `activePaneUid` and
     * `activePaneByWorkspace` describe the same fact at two timescales, and every
     * action that changed the first without the second lost the user's place —
     * a new pane became active but a later switch away and back did not restore
     * it. Routing all of them through here is what keeps them in step.
     */
    activate(uid: string | null) {
      const state = get()
      if (!uid) {
        set({ activePaneUid: null })
        return
      }
      const workspaceUid = state.panes[uid]?.workspaceUid ?? state.selectedWorkspaceUid
      if (!workspaceUid) {
        set({ activePaneUid: uid })
        return
      }
      set({
        activePaneUid: uid,
        activePaneByWorkspace: { ...state.activePaneByWorkspace, [workspaceUid]: uid }
      })
    },

    async bootstrap() {
      if (bootstrapPromise) return bootstrapPromise
      bootstrapPromise = runBootstrap()
      return bootstrapPromise

      async function runBootstrap(): Promise<void> {
        const data = await window.pano.app.bootstrap()
        const panes: Record<string, PaneView> = {}
        const order: string[] = []
        for (const record of data.panes) {
          panes[record.uid] = {
            ...record,
            rect: null,
            isPlacing: true,
            isDragging: false,
            browserReady: false,
            url: record.url ?? '',
            title: record.title,
            loading: false,
            isRunning: false,
            exitCode: null,
            foregroundProcessName: '',
            pid: 0
          }
          order.push(record.uid)
        }
        for (const terminal of data.terminals) {
          if (panes[terminal.uid]) Object.assign(panes[terminal.uid], terminal)
        }
        // The main process already resolved the persisted workspace index.
        const selectedId =
          data.workspaces[Math.min(data.settings.selectedWorkspaceIndex, data.workspaces.length - 1)]
            ?.uid ?? data.workspaces[0]?.uid ?? ''

        set({
          ready: true,
          settings: data.settings,
          workspaces: data.workspaces,
          panes,
          paneOrder: order,
          selectedWorkspaceUid: selectedId,
          pendingWorkspaceUid: null,
          activePaneUid: null,
          /*
           * Seed the memory with the first pane of the workspace being opened.
           *
           * The user's per-workspace history is session state, not persisted state,
           * so on a cold start there is nothing to restore and every workspace falls
           * through to tier 2 of `commitWorkspace`. Seeding it here just means the
           * first switch away and back does not have to re-derive that.
           *
           * Only the selected workspace is seeded. Choosing a pane in a workspace the
           * user has not opened would be a guess, and it would then be restored as
           * though they had chosen it.
           */
          activePaneByWorkspace: {
            ...(order.find((uid) => panes[uid]?.workspaceUid === selectedId)
              ? {
                  [selectedId]: order.find((uid) => panes[uid]?.workspaceUid === selectedId) as string
                }
              : {})
          },
          backgroundDataUrl: data.backgroundDataUrl,
          systemBackdrop: data.systemBackdrop,
          nativeCaption: data.appInfo.nativeCaption,
          isDev: data.appInfo.dev,
          control: data.control,
          plugins: data.plugins,
          appVersion: data.appInfo.version,
          // Merge, never reset: a re-entry must not un-measure the live canvas.
          canvas: { ...get().canvas, aiBarVisible: data.settings.isAiBarVisible }
        })
      }
    },

    setSettings(patch) {
      set({ settings: { ...get().settings, ...patch } })
    },

    replaceSettings(settings) {
      set({ settings, canvas: { ...get().canvas, aiBarVisible: settings.isAiBarVisible } })
    },

    setWorkspaces(workspaces) {
      set({ workspaces })
    },

    reorderWorkspaces(from, to) {
      if (from === to) return
      const list = [...get().workspaces]
      const [moved] = list.splice(from, 1)
      if (moved === undefined) return
      list.splice(to, 0, moved)
      set({ workspaces: list })
    },

    setDropTargetIndex(dropTargetIndex) {
      if (get().dropTargetIndex === dropTargetIndex) return
      set({ dropTargetIndex })
    },

    setCanvas(canvas) {
      const current = get().canvas
      // Guard against a no-op write: the capsule measures itself after every
      // streamed token, and a fresh object here would re-render the whole tree
      // dozens of times a second for a value that never changes.
      let changed = false
      for (const [key, value] of Object.entries(canvas) as [keyof Canvas, never][]) {
        if (current[key] !== value) {
          changed = true
          break
        }
      }
      if (!changed) return
      set({ canvas: { ...current, ...canvas } })
    },

    setPaneRect(uid, rect) {
      const pane = get().panes[uid]
      if (!pane || pane.rect === rect) return
      set({ panes: { ...get().panes, [uid]: { ...pane, rect } } })
    },

    setPaneRects(rects) {
      const panes = { ...get().panes }
      let changed = false
      for (const [uid, rect] of Object.entries(rects)) {
        const pane = panes[uid]
        if (!pane || !rect) continue
        const cur = pane.rect
        if (
          cur &&
          Math.abs(cur.x - rect.x) < 0.5 &&
          Math.abs(cur.y - rect.y) < 0.5 &&
          Math.abs(cur.width - rect.width) < 0.5 &&
          Math.abs(cur.height - rect.height) < 0.5
        ) {
          continue
        }
        panes[uid] = { ...pane, rect }
        changed = true
      }
      if (changed) set({ panes })
    },

    /**
     * Idempotent by uid: a pane may reach the renderer both as the return value
     * of `panes.add` and as an `add-pane` push from the main process, and a
     * duplicate must never produce two PTY sessions.
     */
    addPane(pane) {
      const existing = get().panes[pane.uid]
      if (existing) {
        set({ panes: { ...get().panes, [pane.uid]: { ...existing, ...pane } } })
        return
      }
      const panes = {
        ...get().panes,
        [pane.uid]: {
          ...pane,
          rect: OFFSCREEN_RECT,
          isPlacing: true,
          isDragging: false,
          browserReady: false,
          url: pane.url ?? '',
          title: pane.title,
          loading: false,
          isRunning: false,
          exitCode: null,
          foregroundProcessName: '',
          pid: 0
        }
      }
      set({ panes, paneOrder: [...get().paneOrder, pane.uid] })
      // A new pane is the active one, and must be remembered as such.
      get().activate(pane.uid)
    },

    removePane(uid) {
      // The activity lamp's bookkeeping dies with the pane.
      const busyTimer = paneBusyTimers.get(uid)
      if (busyTimer) clearTimeout(busyTimer)
      paneBusyTimers.delete(uid)
      paneLastOutput.delete(uid)
      if (get().paneBusy[uid]) {
        const nextBusy = { ...get().paneBusy }
        delete nextBusy[uid]
        set({ paneBusy: nextBusy })
      }
      const panes = { ...get().panes }
      delete panes[uid]
      const paneOrder = get().paneOrder.filter((id) => id !== uid)

      /*
       * Forget the pane everywhere it is remembered, including in workspaces that
       * are not selected. A background workspace's memory cannot be repaired on
       * read — its stale entry would win over the fallback every time — so it is
       * dropped at close, where the pane still knows its own workspace.
       */
      const remembered = { ...get().activePaneByWorkspace }
      for (const [workspaceUid, paneUid] of Object.entries(remembered)) {
        if (paneUid === uid) delete remembered[workspaceUid]
      }
      // Focus never outlives its pane either: a stale focused uid would leave
      // the grid arranged around a hole on the next layout pass.
      const focusedCleared = get().focusedPaneUid === uid ? { focusedPaneUid: null } : {}
      set({ panes, paneOrder, activePaneByWorkspace: remembered, ...focusedCleared })

      if (get().activePaneUid === uid) {
        /*
         * Not `paneOrder[0]`: that is a pane in some other workspace. And a
         * Terminal is preferred over whatever comes next in layout order, matching
         * `Host.removePane` — otherwise the accent border could land on a browser
         * pane while the agent, which types into `activeTerminalUid`, is pointed
         * somewhere else. The two must choose the same pane.
         */
        const wsUid = get().selectedWorkspaceUid
        const remaining = get().paneOrder.filter((p) => panes[p]?.workspaceUid === wsUid)
        const next = remaining.find((p) => panes[p].kind === 'Terminal') ?? remaining[0] ?? null
        get().activate(next)
      }
    },

    reorderPanes(from, to) {
      const order = [...get().paneOrder]
      if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return
      const [moved] = order.splice(from, 1)
      order.splice(to, 0, moved)
      set({ paneOrder: order })
    },

    patchPane(uid, patch) {
      const pane = get().panes[uid]
      if (!pane) return
      set({ panes: { ...get().panes, [uid]: { ...pane, ...patch } } })
    },

    notePaneOutput(uid) {
      if (!get().panes[uid]) return
      const now = Date.now()
      // Fold fast bursts: only the transition and the tail timer matter.
      if (now - (paneLastOutput.get(uid) ?? 0) < PANE_NOTE_THROTTLE_MS) return
      paneLastOutput.set(uid, now)
      if (!get().paneBusy[uid]) set({ paneBusy: { ...get().paneBusy, [uid]: true } })
      const existing = paneBusyTimers.get(uid)
      if (existing) clearTimeout(existing)
      paneBusyTimers.set(
        uid,
        setTimeout(() => {
          paneBusyTimers.delete(uid)
          paneLastOutput.delete(uid)
          const state = get()
          if (!state.paneBusy[uid]) return
          const next = { ...state.paneBusy }
          delete next[uid]
          set({ paneBusy: next })
        }, PANE_BUSY_TAIL_MS)
      )
    },

    setBrowserState(uid, patch) {
      const pane = get().panes[uid]
      if (!pane || pane.kind !== 'Browser') return
      set({ panes: { ...get().panes, [uid]: { ...pane, ...patch } } })
    },

    setTerminalState(uid, patch) {
      const pane = get().panes[uid]
      if (!pane || pane.kind !== 'Terminal') return
      set({ panes: { ...get().panes, [uid]: { ...pane, ...patch } } })
    },

    /**
     * Request a workspace switch. The canvas commits it mid-slide; calling
     * `commitWorkspace` directly skips the animation, which is what a cold
     * start or a restore-from-disk wants.
     */
    selectWorkspace(uid) {
      const state = get()
      if (uid === state.selectedWorkspaceUid) return
      if (!state.workspaces.some((w) => w.uid === uid)) return
      set({ pendingWorkspaceUid: uid })
    },

    commitWorkspace() {
      const state = get()
      const uid = state.pendingWorkspaceUid
      if (!uid || uid === state.selectedWorkspaceUid) return
      const previousUid = state.selectedWorkspaceUid
      set({
        selectedWorkspaceUid: uid,
        pendingWorkspaceUid: null,
        focusedPaneUid: null,
        flyout: null
      })
      // Main owns `/spawn`, the agent's tools and `/layout` — they all answer
      // for *its* selection, so the switch is duplicated here, validated on
      // main's side by membership. Nothing main-side re-pushes, so no loop.
      void window.pano.workspaces.setSelected(uid)
      /*
       * Focus mode does not survive a switch — the workspace being entered
       * appears as a grid. Main stores focus per workspace, so both sides of
       * the switch are cleared: leaving a stale uid behind would make the
       * agent's zoom/unfocus answer for an arrangement the user is not in.
       */
      if (previousUid) window.pano.panes.setFocus(previousUid, null)
      window.pano.panes.setFocus(uid, null)

      /*
       * Restore *this* workspace's own pane.
       *
       * Three tiers, and the order matters:
       *
       *  1. the pane the user last had active here — validated on read, because it
       *     may have been closed while this workspace sat in the background;
       *  2. its first pane, which is what a workspace nobody has clicked in yet
       *     should show;
       *  3. nothing, for a genuinely empty workspace.
       *
       * `activePaneUid` is written directly rather than through `activate`, because
       * it is a *restore*, not a new selection: recording it again would make the
       * fallback in tier 2 permanent, so the user's next click elsewhere would be
       * overwritten by a choice they never made.
       */
      const remembered = state.activePaneByWorkspace[uid]
      const rememberedIsHere = remembered && state.panes[remembered]?.workspaceUid === uid
      const target = rememberedIsHere
        ? remembered
        : (state.paneOrder.find((paneUid) => state.panes[paneUid]?.workspaceUid === uid) ?? null)
      set({ activePaneUid: target })
    },

    setActivePane(uid) {
      if (get().activePaneUid === uid) return
      get().activate(uid)
    },

    setFocusedPane(uid) {
      const state = get()
      if (state.focusedPaneUid === uid) return
      set({ focusedPaneUid: uid })
      /*
       * Main answers the agent and the control API from its own copy of focus,
       * so a UI toggle it never saw made `unfocus` a no-op and a repeated
       * `focus_terminal` collapse the pane again. Report the result, never a
       * toggle: main can apply the same state painlessly when it already has it.
       */
      if (state.selectedWorkspaceUid) {
        window.pano.panes.setFocus(state.selectedWorkspaceUid, uid)
      }
    },

    toggleFocus(uid) {
      get().setFocusedPane(get().focusedPaneUid === uid ? null : uid)
    },

    setFlyout(flyout) {
      set({ flyout })
    },

    /*
     * The Ctrl+Tab carousel.
     *
     * Holding the shortcut opens it and the first press already advances, which is
     * what Windows does with Alt+Tab: the point of a switcher is to be one key away
     * from the *next* thing, not to make the user press once just to see it.
     *
     * Nothing here touches `selectedWorkspaceUid` until `commitWorkspacePeek`, so
     * cancelling with Escape really does leave the canvas alone.
     */
    openWorkspacePeek(delta) {
      const { workspaces, selectedWorkspaceUid, workspacePeek } = get()
      if (workspaces.length < 2) return
      if (workspacePeek !== null) {
        get().stepWorkspacePeek(delta)
        return
      }
      const live = workspaces.findIndex((w) => w.uid === selectedWorkspaceUid)
      const from = live < 0 ? 0 : live
      set({ workspacePeek: wrapIndex(from + delta, workspaces.length) })
    },

    stepWorkspacePeek(delta) {
      const { workspaces, workspacePeek } = get()
      if (workspacePeek === null || workspaces.length === 0) return
      set({ workspacePeek: wrapIndex(workspacePeek + delta, workspaces.length) })
    },

    commitWorkspacePeek(index) {
      const { workspaces, workspacePeek } = get()
      /*
       * The highlighted index unless the caller names one: clicking a card commits
       * that card, which is not necessarily the one the held Tab highlighted.
       */
      const at = index ?? workspacePeek
      if (at === null) return
      set({ workspacePeek: null })
      const target = workspaces[at]
      /*
       * The same workspace, or one that vanished between the preview and the
       * commit: do nothing rather than replay a switch that goes nowhere. The
       * workspace list is loaded from the main process, so it can change under
       * a held key.
       */
      if (target && target.uid !== get().selectedWorkspaceUid) get().selectWorkspace(target.uid)
    },

    cancelWorkspacePeek() {
      if (get().workspacePeek === null) return
      set({ workspacePeek: null })
    },

    /*
     * One slot, not a queue: a burst of failed attempts replaces the message
     * rather than stacking a modal per click.
     */
    showToolMissing(missing) {
      set({ toolMissing: missing })
    },

    dismissToolMissing() {
      if (get().toolMissing === null) return
      set({ toolMissing: null })
    },

    openWhatsNew(payload) {
      set({
        whatsNewOpen: true,
        whatsNewVersion: payload?.version ?? get().appVersion ?? null,
        whatsNewNotes: payload?.notes ?? null
      })
    },

    dismissWhatsNew() {
      if (!get().whatsNewOpen) return
      set({ whatsNewOpen: false })
    },

    setSpotlight(open, query = '') {
      set({ spotlightOpen: open, spotlightQuery: query })
    },

    setAgentDial(open) {
      set({ agentDialOpen: open })
    },

    openRemoteDialog(init) {
      set({ remoteDialog: { step: 'pick', ...init } })
    },

    closeRemoteDialog() {
      set({ remoteDialog: null })
    },

    setRemoteDialog(next) {
      set({ remoteDialog: next })
    },

    openPortForwardDialog(workspaceUid) {
      set({ portForwardDialog: { workspaceUid } })
    },

    closePortForwardDialog() {
      set({ portForwardDialog: null })
    },

    setForwards(list) {
      set({ forwards: list })
    },

    setKeymap(map) {
      set({ keymap: map })
    },

    setSpotlightQuery(query) {
      set({ spotlightQuery: query })
    },

    setTitleBarHovered(hovered) {
      if (get().titleBarHovered === hovered) return
      set({ titleBarHovered: hovered })
    },

    setWindowState({ maximized, fullScreen }) {
      set({ maximized, fullScreen })
    },

    setPromptText(text) {
      set({ promptText: text })
    },

    setProcessing(isProcessing) {
      set({ isProcessing })
    },

    setAgentLog(agentLog) {
      set({ agentLog })
    },

    setAgentStep(agentStep) {
      set({ agentStep })
    },

    setTokenUsage(tokenUsage) {
      set({ tokenUsage })
    },

    setBackground(backgroundDataUrl) {
      set({ backgroundDataUrl })
    },

    setUpdate(patch) {
      set({ update: { ...get().update, ...patch } })
    },

    pushToast(kind, text) {
      const id = ++toastSeq
      const duration = kind === 'error' ? TOAST_ERROR_DURATION_MS : TOAST_DURATION_MS
      /*
       * Dismissal is a timestamp, not a timer owned by this action.
       *
       * The stack pauses while the pointer is over it, and a `setTimeout` that
       * has already been scheduled cannot be paused — it can only race the
       * hover. `expiresAt` is the clock the component consults, so pausing is
       * simply not consulting it.
       */
      const toasts = [
        ...get().toasts,
        { id, kind, text, duration, expiresAt: Date.now() + duration }
      ]
      set({ toasts: toasts.slice(-TOAST_CAP) })
    },

    touchToast(id) {
      set({
        toasts: get().toasts.map((toast) =>
          toast.id === id ? { ...toast, expiresAt: Date.now() + toast.duration } : toast
        )
      })
    },

    setRailInset(inset) {
      // Measured by the rail; a sub-pixel flip would relayout the whole canvas.
      const next = Math.max(0, Math.round(inset))
      if (get().railInset === next) return
      set({ railInset: next })
    },

    setRailHidden(hidden) {
      if (get().railHidden === hidden) return
      set({ railHidden: hidden })
    },

    toggleWorkspaceRail() {
      const state = get()
      if (state.workspaces.length === 0) return
      if (state.settings.railPinned) {
        set({
          railHidden: !state.railHidden,
          flyout: state.flyout === 'workspace' ? null : state.flyout
        })
        return
      }
      set({ flyout: state.flyout === 'workspace' ? null : 'workspace' })
    },

    setSplitRatio(workspaceUid, ratio) {
      set({ splitRatios: { ...get().splitRatios, [workspaceUid]: Math.max(0.2, Math.min(0.85, ratio)) } })
    },

    dismissToast(id) {
      set({ toasts: get().toasts.filter((t) => t.id !== id) })
    }
  }))
)

/**
 * Panes of the active workspace, in canvas order.
 *
 * Matched on `workspaceUid`, never on the numeric `workspaceId`: that id is a
 * SQLite rowid, and the renderer's copy of the workspace list can predate the
 * first save (when every rowid is still 0), which would silently hide every pane.
 * The uid is stable for the life of the workspace.
 *
 * This list is what the *layout* is computed from.
 */
/** Wraps a carousel index into `[0, length)`, tolerating a negative step. */
function wrapIndex(index: number, length: number): number {
  return ((index % length) + length) % length
}

export function selectVisiblePanes(state: AppState): PaneView[] {  const workspace = state.workspaces.find((w) => w.uid === state.selectedWorkspaceUid)
  if (!workspace) return []
  return state.paneOrder
    .map((uid) => state.panes[uid])
    .filter((p): p is PaneView => !!p && (p.workspaceUid ?? '') === workspace.uid)
}

/**
 * Every pane in every workspace, in canvas order. This is what gets *rendered*.
 *
 * A pane belonging to another workspace must stay mounted: mounting a terminal
 * pane starts its PTY, so unmounting one would kill the shell the user left
 * running when they switched away — and take a long-running agent CLI with it.
 * The Avalonia build kept every pane alive in one flat `AllPanes` list for
 * exactly this reason, and so does this one: panes are hidden, not destroyed.
 */
export function selectAllPanes(state: AppState): PaneView[] {
  const uids = new Set(state.workspaces.map((w) => w.uid))
  return state.paneOrder
    .map((uid) => state.panes[uid])
    .filter((p): p is PaneView => !!p && uids.has(p.workspaceUid ?? ''))
}