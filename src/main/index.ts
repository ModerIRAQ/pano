/**
 * Application entry point.
 *
 * Chromium switches are set before `app.whenReady()` so they apply to the very
 * first frame. Everything the user sees is GPU-composited, so the switches we
 * enable are the ones that make animation cheap:
 *
 *   - `CalculateNativeWinOcclusion` off: a frameless window that thinks it is
 *     occluded stops animating when it is only partly behind another window;
 *   - `EnableThreadedScrolling` / threaded compositing on: the pane canvas and
 *     the AI capsule animate independently of the main thread's work;
 *   - overlay scrollbars so the flyouts do not flash a classic scrollbar and
 *     change width when they open.
 */
import { app, BrowserWindow, globalShortcut, nativeTheme, powerSaveBlocker, screen } from 'electron'
import { join } from 'node:path'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createChildWindow, createMainWindow, reclampWindow } from './window'
import { Host } from './host'
import { registerIpc } from './ipc'
import { arch, release, tmpdir, type as osType } from 'node:os'
import { Log, initLogging } from './util/log'
import { registerDashboardSchemes } from './browserDashboard'
import { initSecureStorage } from './util/secureStorage'
import { PushChannels, type StartTerminalPayload, type ToolOutcome } from '../shared/protocol'
import { PANE_DEFAULT_HEIGHT, PANE_DEFAULT_WIDTH, defaultAppSettings } from '../shared/types'
import { PtyRegistry } from './pty'
import { buildSshLaunch, buildWslLaunch, resolveSshExe, resolveWslExe, type RemoteLaunch } from './remote/sshArgs'
import { TrayIcon, trayIconPath } from './tray'
import { SpeechService } from './speech'
import { Notifier } from './notifications'
import { flashTaskbar, installJumpList, setTaskbarProgress } from './taskbar'
import { WindowStateStore } from './windowState'

const __dirname_ = __dirname

const DEV = !app.isPackaged
/** The window title for this channel: the OS needs dev and release to be tellable apart. */
const APP_TITLE = DEV ? 'Pano DEV' : 'Pano'
const RENDERER_URL = process.env.ELECTRON_RENDERER_URL ?? ''
const PRELOAD_PATH = join(__dirname_, '../preload/index.js')
const RENDERER_FILE = join(__dirname_, '../renderer/index.html')

// A frameless window that believes it is occluded stops animating as soon as any
// other window overlaps it, which for a fullscreen workspace shell means the
// whole UI freezes behind a notification. Occlusion is cheap to mispredict and
// expensive to get wrong here, so we turn it off.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('force-color-profile', 'srgb')
app.commandLine.appendSwitch('disable-lcd-text')
app.commandLine.appendSwitch('ignore-gpu-blocklist')
// Compositor-driven animation: panes and the agent capsule keep moving while the
// main thread is parsing a PTY chunk or streaming tokens.
app.commandLine.appendSwitch('enable-gpu-rasterization')
app.commandLine.appendSwitch('enable-threaded-animation')
// Overlay scrollbars: a classic scrollbar appearing in a flyout changes the
// content width, which makes the open animation visibly jump.
app.commandLine.appendSwitch('enable-features', 'OverlayScrollbar,FluentOverlayScrollbar')

/** The one global chord; see `AppSettings.globalShortcutEnabled` for why opt-in. */
const SUMMON_ACCELERATOR = 'Control+Shift+Space'
let summonRegistered = false

let mainWindow: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let helpWindow: BrowserWindow | null = null
let host: Host | null = null
let speech: SpeechService | null = null
let powerBlockerId: number | null = null
/** Set once the Host exists; producers are module-level and must tolerate "not yet". */
let notifier: Notifier | null = null

/*
 * One profile per channel, resolved before the single-instance lock.
 *
 * The lock is keyed on `userData`, so requesting it against the default path
 * made a running release build own it for every dev run too: the dev build (or
 * a capture run) launched while the installed Pano was open simply quit. A dev
 * launch now lands in its own `pano-dev` profile beside the real one, so the
 * two run side by side with separate locks, databases and settings — and a
 * process the agent restarts (title `Pano DEV`) can never be the release one.
 */
/** The throwaway directory to delete on exit, if one was created. */
let captureScratchDir: string | null = null
resolveUserData()
const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    focusMainWindow()
    runTaskArg(argv)
  })
}

/**
 * Resolve where this run keeps its data, before anything latches the path.
 *
 * Three cases, in order:
 *
 *  - `PANO_USER_DATA_DIR` — an explicit scratch profile (tests, demo instances,
 *    the capture harness's kept-state runs). Wins over everything.
 *  - a capture run without `PANO_CAPTURE_KEEP_STATE` — a throwaway directory.
 *    A capture spawns real panes and panes are persisted, so a run against the
 *    real userData appended its panes to the user's actual workspace: repeated
 *    runs accumulated 4, then 8, then 16 panes of debris, and every screenshot
 *    was taken on top of the previous run's leftovers. The throwaway directory
 *    makes the scene reproducible and unable to touch anything the user cares
 *    about.
 *  - everything else in dev — the `pano-dev` profile. See the note above the
 *    single-instance lock: dev and release are separate identities with
 *    separate locks, so the installed Pano keeps its session while the dev
 *    build is worked on. `PANO_CAPTURE_KEEP_STATE=1` without an explicit dir
 *    also lands here, which is how that case stops being able to reach the
 *    real profile at all.
 *
 * Packaged builds always keep the real profile.
 */
function resolveUserData(): string | null {
  if (app.isPackaged) return null
  const explicit = process.env.PANO_USER_DATA_DIR
  if (explicit) {
    app.setPath('userData', explicit)
    app.setPath('sessionData', join(explicit, 'session'))
    return null
  }
  if (!process.env.PANO_CAPTURE || process.env.PANO_CAPTURE_KEEP_STATE === '1') {
    const devData = join(app.getPath('appData'), 'pano-dev')
    app.setPath('userData', devData)
    app.setPath('sessionData', join(devData, 'session'))
    return null
  }

  /*
   * Sweep the previous runs first.
   *
   * Deleting this run's directory on the way out cannot be relied on: the capture
   * path calls `app.exit`, which runs neither Electron's `quit` nor Node's `exit`
   * handlers, and Electron is still flushing the session cache at that moment, so a
   * synchronous delete fails with `EBUSY` on the very files it is trying to remove.
   * Rather than fight that, each run clears whatever the *last* runs left behind —
   * anything older than an hour, so a concurrent capture is never touched. That
   * bounds the leftovers instead of growing them without limit.
   */
  const prefix = 'pano-capture-'
  try {
    const cutoff = Date.now() - 3_600_000
    for (const entry of readdirSync(tmpdir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
      const dir = join(tmpdir(), entry.name)
      try {
        if (statSync(dir).mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true })
      } catch {
        /* another run may be using it; leave it for the next sweep */
      }
    }
  } catch {
    /* the sweep is housekeeping and must never stop a run */
  }

  const scratch = join(tmpdir(), `${prefix}${process.pid}-${Date.now()}`)
  app.setPath('userData', scratch)
  app.setPath('sessionData', join(scratch, 'session'))
  captureScratchDir = scratch
  return scratch
}

/*
 * Window geometry lives beside the other Electron-only state files — not in the
 * portable settings blob, which the Avalonia build also reads. Created after the
 * resolution above so `userData` has settled.
 */
const windowStateStore = new WindowStateStore(join(app.getPath('userData'), 'window-state.json'))

/** The settings dialog remembers its own geometry, separately from the workspace window. */
const settingsWindowStore = new WindowStateStore(
  join(app.getPath('userData'), 'settings-window-state.json')
)

// Must be before `whenReady`: `registerSchemesAsPrivileged` is only legal there, and
// a browser pane that opens before this has no start page to load.
registerDashboardSchemes()

app.whenReady().then(() => {
  const appDataDir = app.getPath('userData')
  const stateDir = app.getPath('sessionData')
  for (const dir of [appDataDir, stateDir, join(appDataDir, 'logs'), join(appDataDir, 'plugins')]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
initLogging(join(appDataDir, 'logs'))
  initSecureStorage(appDataDir)

  /*
   * The startup banner.
   *
   * The Avalonia build logged version, OS and architecture on every launch, which
   * turned out to matter: half the "works on my machine" reports are answered by
   * the first line of the log. Without it the first thing anyone reads is a
   * migration message.
   */
  Log.info(
    `Pano ${app.getVersion()} starting (${osType()} ${release()}, ${arch()}, Electron ${process.versions.electron})`
  )
  Log.info(`Log directory: ${join(appDataDir, 'logs')} (level floor: ${process.env.PANO_LOG_LEVEL || 'info'})`)

  nativeTheme.themeSource = 'dark'

  /*
   * Required before any toast can be shown on Windows; it must match the
   * application id the installer registers the Start-menu shortcut under, or the
   * shell files the toast under a different identity. Dev gets its own id so its
   * taskbar button, toasts and notification settings never merge with the
   * installed build's.
   */
  app.setAppUserModelId(DEV ? 'top.pano.app.dev' : 'top.pano.app')
  installJumpList()

  if (!DEV) {
    powerBlockerId = powerSaveBlocker.start('prevent-display-sleep')
  }

  mainWindow = createMainWindow(
    {
      preloadPath: PRELOAD_PATH,
      rendererUrl: RENDERER_URL,
      rendererFile: RENDERER_FILE,
      dev: DEV,
      title: APP_TITLE,
      windowState: windowStateStore
    },
    hostBootstrapSettings()
  )

  /*
   * The notifier is created before the Host so the Host can report a browser
   * crash through it; its own settings lookup reaches the Host lazily.
   */
  notifier = new Notifier({
    getWindow: () => mainWindow,
    getSettings: () => host?.settings.Settings ?? hostBootstrapSettings(),
    openSettings,
    focusMain: () => focusMainWindow()
  })

  host = new Host(
    {
      window: mainWindow,
      preloadPath: PRELOAD_PATH,
      rendererFile: RENDERER_FILE,
      rendererUrl: RENDERER_URL,
      dev: DEV,
      notify: (request) => notifier?.notify(request),
      onWorkspacesSaved: () => installJumpList(host?.workspaces ?? [])
    },
    appDataDir,
    stateDir
  )
  // The JumpList's workspace category, populated before the first paint; it
  // refreshes itself from `saveNow` afterwards.
  installJumpList(host.workspaces)

// ---- dictation ----------------------------------------------------------
  // A long-lived PowerShell recogniser; see src/main/speech.ts for why it
  // cannot be a one-shot call.
  const send = (channel: string, payload: unknown): void => {
    const win = mainWindow
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(channel, payload)
  }
  speech = new SpeechService({
    partial: (text) => send(PushChannels.speechPartial, { text }),
    final: (text) => send(PushChannels.speechFinal, { text }),
    state: (state) => send(PushChannels.speechState, { state }),
    failed: (message) => {
      Log.warn(`Speech: ${message}`)
      send(PushChannels.speechState, { state: 'failed', message })
    }
  })

  registerIpc({
    host,
    speech,
    rendererFile: RENDERER_FILE,
    rendererUrl: RENDERER_URL,
    dev: DEV,
    openSettings,
    openHelp,
    focusMain: () => {
      focusMainWindow()
    },
    startPtySession,
    notify: (request) => notifier?.notify(request),
    agentDesktop: {
      started: () => setTaskbarProgress(mainWindow, 'indeterminate'),
      step: (index, total) =>
        setTaskbarProgress(mainWindow, total > 0 ? index / total : 'indeterminate'),
      finished: (info) => {
        setTaskbarProgress(mainWindow, -1)
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) flashTaskbar(mainWindow)
        notifier?.notify({
          key: 'agent',
          title: info.ok ? 'Pano — agent finished' : 'Pano — agent stopped',
          body: `${info.steps} step${info.steps === 1 ? '' : 's'}${
            info.ms >= 1000 ? ` in ${Math.round(info.ms / 1000)}s` : ''
          }.`,
          route: { kind: 'none' }
        })
      }
    }
  })

  // The renderer asks for the main window's content size on every frame of a
  // layout change; a single listener keeps the native views in step with the
  // animated DOM panes without polling.
  mainWindow.on('resize', () => Log.trace('Window: resized'))
  mainWindow.on('closed', () => {
    mainWindow = null
    tray?.hide()
  })

  // ---- tray ---------------------------------------------------------------
  const tray = new TrayIcon({
    show: () => focusMainWindow(),
    hide: () => mainWindow?.hide(),
    spawnTerminal: () => {
      focusMainWindow()
      if (host) host.createPaneForClient({ kind: 'Terminal' })
      else mainWindow?.webContents.send(PushChannels.command, { kind: 'spawn-terminal' })
    },
    spawnBrowser: () => {
      focusMainWindow()
      if (host) host.createPaneForClient({ kind: 'Browser' })
      else mainWindow?.webContents.send(PushChannels.command, { kind: 'spawn-browser' })
    },
    toggleAiBar: () =>
      mainWindow?.webContents.send(PushChannels.command, { kind: 'ai-bar', visible: !host?.settings.Settings.isAiBarVisible }),
    spotlight: () => {
      focusMainWindow()
      mainWindow?.webContents.send(PushChannels.command, 'open-spotlight')
    },
    settings: () => openSettings(),
    quit: () => {
      speech?.dispose()
      host?.dispose()
      app.exit(0)
    }
  })

  /*
   * Closing the main window quits Pano and cleans up all child process trees
   * (shells, bun/node CLIs, TUIs, and child dialogs) rather than leaving them
   * running in RAM in the background. Users who want to hide the window to the
   * tray can use the tray menu's "Hide to tray" action explicitly.
   */
  mainWindow.on('close', () => {
    speech?.dispose()
    host?.dispose()
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.destroy()
    if (helpWindow && !helpWindow.isDestroyed()) helpWindow.destroy()
  })

  const syncTray = (): void => {
    const wanted = host?.settings.Settings.showTrayIcon ?? false
    if (wanted) tray.show(trayIconPath())
    else tray.hide()
  }
  syncTray()

  /*
   * Keep the tray tooltip honest without a Host hook: a slow cadence is enough
   * for a hover target, and `unref` keeps the timer from holding the process
   * open.
   */
  const trayTooltipTimer = setInterval(() => {
    if (!tray.isVisible) return
    const panes = host?.panes.length ?? 0
    const busy = host?.getAgentStatus().isProcessing ?? false
    tray.updateToolTip(`${panes} pane${panes === 1 ? '' : 's'} · agent ${busy ? 'working' : 'idle'}`)
  }, 15_000)
  trayTooltipTimer.unref?.()

  host?.settings.onChange((next) => {
    syncTray()
    syncGlobalShortcut(next.globalShortcutEnabled)
    syncLoginItem(next.launchAtLogin)
  })

  // Apply the persisted desktop-integration settings at startup, not only when
  // they change.
  syncGlobalShortcut(host?.settings.Settings.globalShortcutEnabled ?? false)
  syncLoginItem(host?.settings.Settings.launchAtLogin ?? false)

  /*
   * A relaunch may carry a task (`--pano-task=…`). This is how the JumpList and
   * Start-menu shortcuts start a specific action against the instance that is
   * already running.
   */
  runTaskArg(process.argv)

  void runCaptureIfRequested(mainWindow, host)

  // Surface renderer console output in the log. Without this a blank window is
  // indistinguishable from a slow one; with it, the actual exception is the
  // first thing in the file.
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    const text = `renderer: ${message} (${sourceId}:${line})`
    if (level >= 3) Log.error(text)
    else if (level === 2) Log.warn(text)
    // App-level `console.log` is information, not trivia: it is how the renderer
    // reports a channel it received, and it is the only way to tell a blank
    // window from a slow one.
    else Log.info(text)
  })
  /*
   * A crashed renderer used to leave a dead window behind a log line.
   * Everything the UI shows is reconstructable from main's state, so the
   * recovery is a reload — rate-limited, because a renderer that dies during
   * load would otherwise reload in a loop.
   */
  let lastCrashReloadAt = 0
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    Log.error(`Renderer process gone: ${details.reason}`)
    if (details.reason === 'clean-exit') return
    if (Date.now() - lastCrashReloadAt < 60_000) return
    lastCrashReloadAt = Date.now()
    const crashed = mainWindow
    setTimeout(() => {
      if (crashed && !crashed.isDestroyed() && !crashed.webContents.isDestroyed()) crashed.reload()
    }, 400)
  })
  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) =>
    Log.error(`Preload failed (${preloadPath}): ${error.message}`)
  )
  // `flashFrame` is an attention request; attention arrived.
  mainWindow.on('focus', () => mainWindow?.flashFrame(false))
  mainWindow.on('blur', () => mainWindow?.flashFrame(false))
  mainWindow.webContents.on('did-fail-load', (_e, code, description, url) =>
    Log.error(`Renderer failed to load ${url}: ${description} (${code})`)
  )

  /*
   * A monitor that disappears must not take the window with it. Fullscreen is
   * left alone by `reclampWindow` — it already covers whatever display it is on.
   */
  screen.on('display-removed', () => {
    if (mainWindow) reclampWindow(mainWindow)
  })
  screen.on('display-metrics-changed', () => {
    if (mainWindow) reclampWindow(mainWindow)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow(
        {
          preloadPath: PRELOAD_PATH,
          rendererUrl: RENDERER_URL,
          rendererFile: RENDERER_FILE,
          dev: DEV,
          title: APP_TITLE,
          windowState: windowStateStore
        },
        host?.settings.Settings ?? hostBootstrapSettings()
      )
    }
  })
})

app.on('window-all-closed', () => {
  speech?.dispose()
  host?.dispose()
  if (powerBlockerId !== null) powerSaveBlocker.stop(powerBlockerId)
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  speech?.dispose()
  host?.dispose()
})

app.on('will-quit', () => {
  speech?.dispose()
  host?.dispose()
  globalShortcut.unregisterAll()
})

process.on('exit', () => {
  speech?.dispose()
  host?.dispose()
})

process.on('uncaughtException', (err) => {
  Log.error('Uncaught exception in the main process', err)
})
process.on('unhandledRejection', (reason) => {
  Log.error('Unhandled rejection in the main process', reason as Error)
})

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/**
 * Settings are needed to build the window (always-on-top, backdrop) but the Host
 * owns them. The window is created first so the Host has something to send to;
 * a short-lived default is fine because `onSettingsChanged` re-applies the real
 * values as soon as the Host exists.
 */
function hostBootstrapSettings() {
  return defaultAppSettings()
}

/**
 * Bring the main window forward — shared by `second-instance`, the tray and the
 * renderer's `focus-main` command.
 */
function focusMainWindow(): void {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * Register or drop the global summon shortcut.
 *
 * `globalShortcut.register` returns false when another process owns the chord,
 * and that is a routine outcome, not an error: the feature reports it, flips its
 * own setting off, and leaves every other key on the machine alone. The patch
 * re-enters this function through `onChange` with `enabled: false`, which is the
 * no-op branch — there is no loop to guard.
 */
function syncGlobalShortcut(enabled: boolean): void {
  if (enabled && !summonRegistered) {
    let ok = false
    try {
      ok = globalShortcut.register(SUMMON_ACCELERATOR, () => focusMainWindow())
    } catch (err) {
      Log.warn('Global shortcut: registration failed', err)
    }
    if (ok) {
      summonRegistered = true
      Log.info(`Global shortcut registered: ${SUMMON_ACCELERATOR}`)
      return
    }
    Log.warn(`Global shortcut ${SUMMON_ACCELERATOR} is claimed by another application.`)
    mainWindow?.webContents.send(PushChannels.toast, {
      kind: 'warn',
      text: `${SUMMON_ACCELERATOR} is already taken by another app, so the summon shortcut stays off.`
    })
    host?.settings.patch({ globalShortcutEnabled: false })
    return
  }
  if (!enabled && summonRegistered) {
    globalShortcut.unregister(SUMMON_ACCELERATOR)
    summonRegistered = false
  }
}

/**
 * Keep the OS startup registration in step with the setting.
 *
 * `openAtLogin` only describes *this* build's registration — a packaged install
 * and a dev run register separately, which is exactly what a per-build toggle
 * should mean.
 */
function syncLoginItem(enabled: boolean): void {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled })
  } catch (err) {
    Log.warn('Login item: could not update the startup registration', err)
  }
}

/**
 * Perform the task a relaunch asked for (`--pano-task=…`).
 *
 * Windows starts a second process for a JumpList entry or a Start-menu shortcut;
 * the single-instance lock hands that launch to the running instance, which runs
 * the task against the window it already owns. The delayed send waits for the
 * renderer's push subscriptions on a cold start; on a live instance the 300 ms
 * passes invisibly.
 */
function runTaskArg(argv: string[]): void {
  const arg = argv.find((entry) => entry.startsWith('--pano-task='))
  if (!arg) return
  const task = arg.slice('--pano-task='.length)
  const run = (): void => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    switch (task) {
      case 'terminal':
        if (host) host.createPaneForClient({ kind: 'Terminal' })
        else win.webContents.send(PushChannels.command, { kind: 'spawn-terminal' })
        break
      case 'browser':
        if (host) host.createPaneForClient({ kind: 'Browser' })
        else win.webContents.send(PushChannels.command, { kind: 'spawn-browser' })
        break
      case 'settings':
        openSettings()
        break
      default:
        // `workspace:<uid>` from the JumpList's workspace category. The user
        // chose a workspace by name from the taskbar; anything else would make
        // the list a lie. A uid that no longer exists is a no-op, not an error.
        if (task.startsWith('workspace:') && host) {
          const uid = task.slice('workspace:'.length)
          if (host.workspaces.some((w) => w.uid === uid)) {
            host.selectWorkspace(uid)
            win.webContents.send(PushChannels.command, { kind: 'switch-workspace', uid })
          }
        }
        break
    }
  }
  const contents = mainWindow?.webContents
  if (contents && contents.isLoading()) contents.once('did-finish-load', () => setTimeout(run, 300))
  else setTimeout(run, 300)
}

function openSettings(section?: string): void {
  if (!mainWindow) return
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus()
    settingsWindow.webContents.send(PushChannels.command, 'settings-focused')
    return
  }
  settingsWindow = createChildWindow({
    parent: mainWindow,
    preloadPath: PRELOAD_PATH,
    rendererFile: RENDERER_FILE,
    rendererUrl: RENDERER_URL,
    dev: DEV,
    settings: host?.settings.Settings ?? hostBootstrapSettings(),
    title: APP_TITLE,
    // The design size — the ceiling, not the promise. On a smaller app window
    // createChildWindow fits the dialog proportionally to its parent; see
    // fitChildSize.
    width: 1120,
    height: 780,
    windowState: settingsWindowStore,
    query: section ? `&section=${encodeURIComponent(section)}` : undefined
  })
  settingsWindow.on('closed', () => {
    settingsWindow = null
  })
}

/**
 * The keyboard help window: every chord the app answers to, live from the
 * keymap, plus the fixed ones it deliberately does not hand over. Same child
 * window machinery as Settings, its own renderer route.
 */
function openHelp(): void {
  if (!mainWindow) return
  if (helpWindow && !helpWindow.isDestroyed()) {
    helpWindow.focus()
    return
  }
  helpWindow = createChildWindow({
    parent: mainWindow,
    preloadPath: PRELOAD_PATH,
    rendererFile: RENDERER_FILE,
    rendererUrl: RENDERER_URL,
    dev: DEV,
    settings: host?.settings.Settings ?? hostBootstrapSettings(),
    title: APP_TITLE,
    width: 580,
    height: 680,
    route: 'help'
  })
  helpWindow.on('closed', () => {
    helpWindow = null
  })
}

async function startPtySession(payload: StartTerminalPayload): Promise<ToolOutcome> {
  const activeHost = host
  if (!activeHost) return { ok: false, result: 'the host is not ready' }
  try {
    const pane = activeHost.paneByUid(payload.uid)
    /*
     * The pane's own workspace decides where the session runs — not whichever
     * workspace happens to be selected, which would misfile a restored pane
     * belonging to a background workspace.
     */
    const paneWorkspace = pane?.workspaceUid
      ? activeHost.workspaces.find((w) => w.uid === pane.workspaceUid)
      : undefined
    const remote = paneWorkspace?.kind === 'Ssh' || paneWorkspace?.kind === 'Wsl'

    let launch: RemoteLaunch | null = null
    let cwd = ''
    if (remote && paneWorkspace) {
      const server = (activeHost.settings.Settings.remoteServers ?? []).find(
        (s) => s.id === paneWorkspace.serverId
      )
      if (!server) {
        return { ok: false, result: 'The server for this workspace was removed.' }
      }
      const remotePath = pane?.workingDirectory?.trim() || paneWorkspace.path
      const command = (payload.startupCommand ?? pane?.startupCommand ?? '').trim() || undefined
      const dedicated = payload.closeOnExit ?? !!pane?.startupCommand
      if (paneWorkspace.kind === 'Wsl') {
        const wslExe = resolveWslExe()
        if (!wslExe) {
          return { ok: false, result: 'WSL (wsl.exe) is not installed.' }
        }
        launch = buildWslLaunch(server, remotePath, { command, dedicated, wslExe })
      } else {
        const sshExe = resolveSshExe()
        if (!sshExe) {
          return {
            ok: false,
            result:
              'The OpenSSH client (ssh.exe) is not installed. Install "OpenSSH Client" from Windows Optional Features.'
          }
        }
        launch = buildSshLaunch(server, remotePath, { command, dedicated, sshExe })
      }
    } else {
      cwd =
        payload.workingDirectory ??
        (pane?.workingDirectory
          ? PtyRegistry.resolveStartupCwd(pane.workingDirectory, activeHost.selectedWorkspace?.path ?? '')
          : '')
    }

    activeHost.ptys.cancelPendingDispose(payload.uid)
    const existing = activeHost.ptys.get(payload.uid)
    if (existing && existing.isRunning) {
      existing.isActiveWorkspace = pane?.workspaceUid === activeHost.selectedWorkspaceUid
      if (payload.theme) existing.setTheme(payload.theme)
      Log.info(`Pty ${payload.uid}: already running (pid ${existing.pid}), re-attaching`)
      mainWindow?.webContents.send(PushChannels.terminalState, {
        uid: payload.uid,
        pid: existing.pid,
        isRunning: true,
        exitCode: null,
        foregroundProcessName: existing.foreground,
        cols: existing.size.cols,
        rows: existing.size.rows
      })
      setTimeout(() => existing.redraw(), 60)
      return { ok: true, result: `reconnected ${existing.size.cols}x${existing.size.rows}` }
    }

    const cols = payload.cols ?? 120
    const rows = payload.rows ?? 30
    const session = activeHost.ptys.create(
      payload.uid,
      {
        cols: Number.isFinite(cols) ? Math.max(2, Math.floor(cols)) : 120,
        rows: Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 30,
        shellPreference: payload.shellPreference ?? pane?.shellName ?? null,
        workingDirectory: cwd || null,
        /*
         * A remote launch already embeds the command in its argv; passing the
         * startupCommand as well would run it twice. `closeOnExit` still goes
         * through so the dedicated-pane close behaviour is unchanged.
         */
        startupCommand: launch ? null : (payload.startupCommand ?? pane?.startupCommand ?? null),
        closeOnExit: payload.closeOnExit ?? !!pane?.startupCommand,
        launch,
        theme: payload.theme ?? null
      },
      // A multi-line paste can hide a destructive line, so it asks first —
      // unless the user turned that off.
      async (request) => {
        if (request.kind !== 'multilinePaste') return false
        if (!activeHost.settings.Settings.confirmMultilinePaste) return true
        return activeHost.confirm(request.kind, request.title, request.body)
      }
    )
    session.isActiveWorkspace = pane?.workspaceUid === activeHost.selectedWorkspaceUid

    session.on('data', (p: { uid: string; data: string }) => {
      if (activeHost.ptys.get(p.uid) !== session) return
      mainWindow?.webContents.send(PushChannels.terminalData, p)
    })

    /*
     * Push the subtitle when the foreground program changes.
     *
     * The poll itself lives on the session; this is only the notification. It was
     * firing nowhere, which is why the pane header and the agent's
     * `running-program=` stayed frozen on the shell name: the value was being
     * recomputed in main and never left it.
     *
     * A partial payload rather than the whole `TerminalRuntimeState`, because a
     * subtitle change says nothing about the size, the exit code or the pid, and
     * the renderer's store merges patches.
     */
    session.onForegroundChanged = (name: string) => {
      if (activeHost.ptys.get(payload.uid) !== session) return
      const target = mainWindow
      if (!target || target.isDestroyed()) return
      target.webContents.send(PushChannels.terminalState, {
        uid: payload.uid,
        pid: session.pid,
        isRunning: session.isRunning,
        exitCode: session.exit,
        foregroundProcessName: name,
        cols: session.size.cols,
        rows: session.size.rows
      })
    }

    session.on('exit', (p: { uid: string; exitCode: number }) => {
      if (activeHost.ptys.get(p.uid) !== session) return
      mainWindow?.webContents.send(PushChannels.terminalExit, p)
      // A dedicated tool pane closes itself on success and stays open on error,
      // so the user can read the failure.
      if (pane?.startupCommand && p.exitCode === 0) {
        mainWindow?.webContents.send(PushChannels.command, { kind: 'close-pane', uid: p.uid })
      }
      /*
       * A non-zero exit is the one terminal event worth a toast: it is almost
       * always something the user did not watch happen, and the click lands on
       * the dead shell rather than on the app's front door.
       */
      if (p.exitCode !== 0) {
        notifier?.notify({
          key: 'errors',
          title: `Terminal exited (${p.exitCode})`,
          body: `${pane?.nickname ? `'${pane.nickname}'` : 'A shell'} stopped with an error.`,
          route:
            pane && pane.workspaceUid
              ? { kind: 'pane', workspaceUid: pane.workspaceUid, paneUid: p.uid }
              : { kind: 'none' }
        })
      }
      activeHost.ptys.dispose(p.uid)
    })

    if (pane?.startupCommand) session.markCommandCompleted()

    mainWindow?.webContents.send(PushChannels.terminalState, {
      uid: payload.uid,
      pid: session.pid,
      isRunning: true,
      exitCode: null,
      foregroundProcessName: session.foreground,
      cols: session.size.cols,
      rows: session.size.rows
    })

    return { ok: true, result: `started ${session.size.cols}x${session.size.rows}` }
  } catch (err) {
    Log.error(`Failed to start a terminal for pane ${payload.uid}`, err)
    return { ok: false, result: (err as Error).message }
  }
}

/**
 * Dev affordance: `PANO_CAPTURE=<path.png> [PANO_CAPTURE_DELAY=ms]
 * [PANO_CAPTURE_PANES=n]` screenshots the window and exits, optionally after
 * spawning `n` real panes (alternating terminal and browser) through the same
 * host path the keyboard shortcut uses.
 *
 * This is how a UI change gets verified without a human in the loop: the panes
 * are genuine PTY sessions and genuine `WebContentsView`s, so a screenshot that
 * looks right means the whole stack is wired, not just the CSS.
 *
 * Only honoured when the app is not packaged, so a shipped build can never be
 * made to write a file or open a terminal by an environment variable.
 */
async function runCaptureIfRequested(window: BrowserWindow, activeHost: Host): Promise<void> {
  const target = process.env.PANO_CAPTURE
  if (!target || app.isPackaged) return

  // Wait for the renderer before doing anything, or the panes it is supposed to
  // render arrive before it is listening for them.
  if (window.webContents.isLoading()) {
    await new Promise<void>((resolve) => window.webContents.once('did-finish-load', () => resolve()))
  }
  // …and give it a frame to register its push-channel subscriptions.
  await new Promise((resolve) => setTimeout(resolve, 600))

const panes = Math.min(Number(process.env.PANO_CAPTURE_PANES ?? 0) || 0, 6)

  if (process.env.PANO_CAPTURE_SETTINGS === '1') {
    /*
     * PANO_CAPTURE_WINDOW=WxH resizes the app window before the dialog opens,
     * so the proportional fit can be photographed at a small size — which is
     * the case that motivated it. The dialog is its own window, so a screen
     * grab of the pair is the review artifact for the relationship; capturePage
     * only ever sees one window.
     */
    const sized = /^(\d+)x(\d+)$/.exec(process.env.PANO_CAPTURE_WINDOW ?? '')
    if (sized) {
      const bounds = window.getBounds()
      window.setBounds({ x: bounds.x, y: bounds.y, width: Number(sized[1]), height: Number(sized[2]) })
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    openSettings(process.env.PANO_CAPTURE_SETTINGS_SECTION)
    // The settings window is a separate WebContents; capture whichever is asked.
    const targetWindow =
      process.env.PANO_CAPTURE_TARGET === 'main'
        ? window
        : (BrowserWindow.getAllWindows().find((w) => w !== window) ?? window)
    await new Promise((resolve) => setTimeout(resolve, 2500))
    try {
      writeFileSync(target, (await targetWindow.webContents.capturePage()).toPNG())
      Log.info(`Capture: wrote ${target}`)
    } catch (err) {
      Log.error('Capture failed', err)
    }
    cleanCaptureScratch()
    app.exit(0)
    return
  }

if (panes > 0) {
    /*
     * `PANO_CAPTURE_PANES` is the number of panes the scene should have, not the
     * number to add.
     *
     * It used to be additive, which combined with a persistent database to mean
     * every run inherited the last run's panes: asking for 4 gave 4, then 8, then
     * 16. A screenshot of a 16-pane window is not a review of anything, and the
     * debris landed in the user's real workspace.
     *
     * Clearing first makes the variable idempotent and the scene reproducible. The
     * scratch userData directory means there is normally nothing to clear anyway —
     * this is the belt to that braces, and it covers `PANO_CAPTURE_KEEP_STATE=1`
     * runs, where there genuinely is prior state.
     */
    for (const existing of [...activeHost.panes]) activeHost.removePane(existing.uid)

    for (let i = 0; i < panes; i++) {
      // No URL for the browser panes, so a capture shows the real default — the
      // dashboard — rather than a hardcoded external page that hides it.
      //
      // `PANO_CAPTURE_URL` overrides that, which is the only way to review a browser
      // pane that has actually navigated: the dashboard is the one page whose title
      // is deliberately empty, so it can never show the pane-header behaviour that
      // matters once a real site is open.
      activeHost.createPaneForClient({
        kind: i % 2 === 0 ? 'Terminal' : 'Browser',
        url: process.env.PANO_CAPTURE_URL || null,
        // A command for the terminals to run — the only way to put a real
        // full-screen TUI (opencode) in a capture scene, since a bare shell
        // proves nothing about how a TUI fills the pane.
        startupCommand: process.env.PANO_CAPTURE_COMMAND || null
      })
      // Give each pane's PTY or page a moment to produce visible content.
      await new Promise((resolve) => setTimeout(resolve, 1600))
    }
    // Let the pane layout settle and the entrance springs finish.
    await new Promise((resolve) => setTimeout(resolve, 900))
  }

  /*
   * `PANO_CAPTURE_WORKSPACES` adds extra workspaces so multi-workspace surfaces can be
   * reviewed. The carousel refuses to open with fewer than two — there is nothing to
   * preview — so a capture of it against the default single-workspace profile shows
   * nothing at all, which reads as "the feature is broken" rather than "the scene was
   * wrong".
   *
   * The count is additional workspaces, and the *last* one becomes selected, because
   * the carousel highlights the live workspace first and steps to a neighbour.
   */
  const extraWorkspaces = Math.min(Number(process.env.PANO_CAPTURE_WORKSPACES ?? 0) || 0, 5)
  for (let i = 0; i < extraWorkspaces; i++) {
    activeHost.createWorkspaceSafe(join(tmpdir(), `pano-ws-${i + 1}`))
  }
  if (extraWorkspaces > 0) {
    const last = activeHost.workspaces[activeHost.workspaces.length - 1]
    if (last) {
      activeHost.selectWorkspace(last.uid)
      /*
       * Creating workspaces in main does not announce them to the renderer —
       * there is no push for "a workspace exists" the way there is for panes.
       * Without this, a capture of the rail shows the pre-existing workspaces
       * only, which reads as a bug in whatever surface was being photographed.
       */
      window.webContents.send(PushChannels.command, { kind: 'switch-workspace', uid: last.uid })
    }
    await new Promise((resolve) => setTimeout(resolve, 900))
  }

  /*
   * `PANO_CAPTURE_SHOW` opens specific surfaces before the shot, so a change to
   * Spotlight, the activity log, the workspace rail or the carousel can be reviewed
   * without driving the app by hand. Comma-separated, applied in order.
   *
   * Sent *after* the scene is built, deliberately. It used to fire before the panes
   * and workspaces existed, which is invisible for a surface that only needs the
   * window — and quietly wrong for one that needs state: `carousel` opens a
   * workspace preview, the carousel refuses to open below two workspaces, so the
   * screenshot came back with no carousel and read as a broken feature rather than
   * a scene that was not built yet.
   */
  const show = process.env.PANO_CAPTURE_SHOW ?? ''
  if (show) {
    window.webContents.send('capture:show', show.split(',').map((s) => s.trim()).filter(Boolean))
  }

  const delay = Number(process.env.PANO_CAPTURE_DELAY ?? 3500)
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))

  try {
    const image = await window.webContents.capturePage()
    writeFileSync(target, image.toPNG())
    Log.info(`Capture: wrote ${target}`)
  } catch (err) {
    Log.error('Capture failed', err)
  }
  cleanCaptureScratch()
  app.exit(0)
}

/**
 * Delete the capture scratch directory.
 *
 * Runs on `exit` rather than inline, because `app.exit` does not run `before-quit`,
 * and an aborted capture that left a database behind would be exactly the debris
 * this whole arrangement exists to prevent. Retries, because the WAL and
 * shared-memory files can still be open as the process goes down — the same
 * `EBUSY` that the capture run's own PTYs would otherwise leave behind.
 */
function cleanCaptureScratch(): void {
  if (!captureScratchDir) return
  const dir = captureScratchDir
  captureScratchDir = null
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  } catch (err) {
    Log.debug(`Capture: could not remove scratch ${dir}`, err)
  }
}

// Called explicitly before every pp.exit in the capture path, because
// pp.exit() runs neither quit nor Node's xit handlers reliably in the main
// process. These are only a backstop for a capture that dies before reaching them.
process.once('exit', cleanCaptureScratch)
app.on('quit', cleanCaptureScratch)

export { PANE_DEFAULT_HEIGHT, PANE_DEFAULT_WIDTH }
