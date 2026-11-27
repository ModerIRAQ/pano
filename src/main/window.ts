/**
 * The main window.
 *
 * Frameless and (by default) fullscreen, like the Avalonia build. The Electron
 * additions are all about the *feel* of that chrome:
 *
 *  - `backgroundMaterial` puts the Windows 11 Mica/Acrylic system backdrop
 *    behind the window, so `--shell-base` can stay translucent there and let
 *    that material show through instead of hiding it behind a flat colour
 *    (the panes themselves are tint, not blur — see the glass note in
 *    `renderer/styles/tokens.css`);
 *  - the window is deliberately opaque — no `transparent: true`: a transparent
 *    window loses its resize frame on Windows and with it every native
 *    behaviour, Aero Snap first. See the constructor comment;
 *  - `roundedCorners` keeps the window's own corners matching the rounded pane
 *    corners where the OS rounds windows at all;
 *  - `inactive` visuals are honoured so a click on a browser pane's `<webview>`
 *    does not steal the window's active look;
 *  - the window is excluded from Alt-Tab capture issues by keeping `title` set.
 */
import { BrowserWindow, app, nativeTheme, screen } from 'electron'
import { join } from 'node:path'
import { release } from 'node:os'
import { Log } from './util/log'
import { captureWindowState, clampToDisplays, fitChildSize, type WindowBounds, type WindowStateStore } from './windowState'
import type { AppSettings } from '../shared/types'

export interface WindowDeps {
  preloadPath: string
  rendererUrl: string
  rendererFile: string
  dev: boolean
  /** OS window title for this channel — `Pano DEV` in dev, so Alt-Tab and the taskbar say which is which. */
  title: string
  /** Windowed geometry persistence; Electron-only state, see windowState.ts. */
  windowState: WindowStateStore
}

/**
 * True when the OS will actually draw `titleBarOverlay` caption buttons.
 *
 * Windows 11 (build 22000) is the first build that renders them and offers Snap
 * Layouts. On Windows 10 the overlay is accepted and silently ignored — verified on
 * 22H2 build 19045, where `titleBarStyle: 'hidden'` hid the caption but drew no
 * buttons, leaving the window with no way to minimize, maximize or close from its
 * chrome. So the caption is only handed to the OS where the OS will honour it, and
 * `frame: false` plus our own buttons is kept everywhere else.
 */
export function supportsNativeCaption(): boolean {
  if (process.platform !== 'win32') return false
  const build = Number(/^(\d+)\.(\d+)\.(\d+)/.exec(release())?.[2] ?? 0)
  return build >= 22000
}

/**
 * Persist a window's geometry: remember the last genuinely-windowed rectangle,
 * save on a debounce, flush on close. Shared by the workspace window and the
 * settings dialog so both remember where the user put them.
 *
 * `captureWindowState` refuses to read a live rectangle from a maximized or
 * fullscreen window (see windowState.ts), so the last good one is remembered
 * here, from the only events that can change it. Debounced because resize/move
 * fire continuously during a drag and the write is a whole-file JSON replace.
 */
export function trackWindowState(win: BrowserWindow, store: WindowStateStore): void {
  let lastWindowedBounds: WindowBounds | null = null
  const rememberBounds = (): void => {
    if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) return
    const live = win.getBounds()
    if (live.width > 0 && live.height > 0) lastWindowedBounds = live
  }
  const persistState = (): void => {
    const state = captureWindowState(win, lastWindowedBounds)
    if (state) store.save(state)
  }
  let persistTimer: NodeJS.Timeout | null = null
  const schedulePersist = (): void => {
    rememberBounds()
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      persistState()
    }, 400)
  }
  win.on('resize', schedulePersist)
  win.on('move', schedulePersist)
  win.on('close', () => {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    persistState()
  })
}

export function createMainWindow(deps: WindowDeps, settings: AppSettings): BrowserWindow {
  /*
   * Restore the windowed session, or fall back to a fresh fullscreen one.
   *
   * A saved fullscreen session starts fullscreen again — the mode is remembered,
   * not just the rectangle. `PANO_START_WINDOWED=1` still wins for development,
   * and a rectangle that no longer overlaps a connected display is discarded
   * entirely rather than restored into the void.
   */
  const restored = (() => {
    const saved = deps.windowState.load()
    if (!saved) return null
    const displays = screen.getAllDisplays().map((display) => ({ workArea: display.workArea }))
    return clampToDisplays(saved, displays)
  })()
  const forceWindowed = process.env.PANO_START_WINDOWED === '1'
  const startFullScreen = forceWindowed ? false : (restored?.fullScreen ?? false)
  const startMaximized = !forceWindowed && !startFullScreen && (restored?.maximized ?? false)
  const bounds = restored
    ? { x: restored.x, y: restored.y, width: restored.width, height: restored.height }
    : defaultBounds()
  const nativeCaption = supportsNativeCaption()
  /*
   * Whether the OS will paint a material behind the window at all. Only then is
   * a transparent background colour wanted — everywhere else the window is
   * opaque, which is also the state that keeps it snap-eligible (see the
   * constructor below).
   */
  const wantsMaterial = false

  const win = new BrowserWindow({
    ...bounds,
    show: false,
    /*
     * `titleBarStyle: 'hidden'` keeps the native frame underneath and hands the
     * caption strip to us.
     *
     * The frame is what carries every native behaviour Windows hangs off a
     * window: the caption drag that Aero Snap rides on, the system menu on
     * right-click, Snap Layouts where the OS has them, and the built-in
     * minimize/maximize animations. `titleBarOverlay` additionally lets Windows
     * draw the three window buttons — but only where the OS honours it (Windows
     * 11). On Windows 10 the overlay is ignored, so the renderer draws the
     * buttons instead (`nativeCaption` false), and the frame still does the rest.
     *
     * This replaces the old Windows 10 `frame: false` branch, which produced a
     * window with no WS_SYSMENU — and, together with the old transparent window,
     * no WS_THICKFRAME either. A frameless window that keeps no frame styles is
     * a window that Windows will not snap.
     */
    titleBarStyle: 'hidden' as const,
    ...(nativeCaption
      ? { titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: 40 } }
      : {}),
    /*
     * `thickFrame` and the absence of `transparent` are load-bearing together.
     *
     * A `transparent: true` window is created without `WS_THICKFRAME` on
     * Windows, and the OS only offers Aero Snap — plus its snap preview, the
     * native edge-resize borders and the maximize animation — to a window with a
     * resizable frame. That is exactly how dragging Pano to the top of the
     * screen ended up doing nothing: the title bar already engaged the native
     * caption drag (`HTCAPTION`), but the frame the OS needs was gone.
     *
     * The immersive look never came from window-level transparency anyway: the
     * shell base in CSS paints the window, and on Windows 11
     * `setBackgroundMaterial` supplies the system tint behind it. `thickFrame` is
     * stated explicitly rather than left to its default so the requirement is
     * visible, and it is pinned by tests/windowNative.test.ts.
     *
     * On corner radius: `roundedCorners` is honoured by Windows 11 and ignored
     * by Windows 10, and that is accepted rather than faked. The only way to
     * get round corners on 10 is a `transparent` window — which deletes
     * `WS_THICKFRAME` and with it Aero Snap — or clipping the shell in CSS,
     * which paints notches of the window background colour into the corners
     * against the desktop. Square corners on 10 are the OS being honest; both
     * "fixes" trade a working window manager for a silhouette.
     */
    thickFrame: true,
    backgroundColor: wantsMaterial ? '#00000000' : '#09090d',
    hasShadow: !nativeCaption,
    roundedCorners: true,
    resizable: true,
    maximizable: true,
    fullscreenable: true,
    minWidth: 720,
    minHeight: 480,
    title: deps.title,
    icon: join(__dirname, '../../build/icon.ico'),
    webPreferences: {
      preload: deps.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      /*
       * Browser panes are `<webview>` elements.
       *
       * The alternative — a `WebContentsView` — is a native view composited by
       * the OS *above* the renderer. Nothing in CSS can contain it: it ignores
       * `overflow`, it ignores `border-radius`, and it cannot be sent behind a
       * modal, so the page paints over the pane's own chrome, the Spotlight and
       * every sibling pane. A `<webview>` is the same out-of-process Chromium
       * view but as a DOM child, so ordinary CSS clips, rounds and stacks it.
       *
       * Only `BrowserPane` ever creates one; no remote content is loaded into
       * this document, and every webview is created with `nodeIntegration: no`,
       * `contextIsolation: yes` and its own persistent session partition.
       */
      webviewTag: true,
      // The pane canvas animates continuously while the AI streams; letting the
      // compositor go idle mid-animation is what makes a frameless app stutter.
      backgroundThrottling: false
    }
  })

  win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver')

  applyBackdrop(win, settings)

  // Painting only after the first frame avoids the classic white flash on a
  // frameless window.
  const showWindow = (): void => {
    if (win.isDestroyed() || win.isVisible()) return
    win.show()
    if (startFullScreen) {
      win.setFullScreen(true)
    } else if (startMaximized) {
      win.maximize()
    } else if (!restored) {
      win.center()
    }
    win.focus()
  }

  win.once('ready-to-show', showWindow)
  // Fallback in case ready-to-show is delayed or missed
  setTimeout(showWindow, 1500)

  trackWindowState(win, deps.windowState)

  if (deps.dev && deps.rendererUrl) {
    void win.loadURL(deps.rendererUrl)
  } else {
    void win.loadFile(deps.rendererFile)
  }

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  /*
   * Defence in depth for the one tag that can spin up another `WebContents`.
   *
   * `BrowserPane` builds every webview with the right preferences, but the
   * renderer is a web page: this is the process boundary enforcing it. A webview
   * whose partition is not the pane scheme is refused outright — attaching it
   * would silently join it to whatever session that name resolves to.
   */
  win.webContents.on('will-attach-webview', (event, webPreferences) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    const partition = String(webPreferences.partition ?? '')
    if (!/^persist:pano-browser-/.test(partition)) {
      Log.warn(`Browser: refused a webview with an unexpected partition ('${partition}')`)
      event.preventDefault()
    }
  })

  win.on('maximize', () => win.webContents.send('win:state', { maximized: true, fullScreen: win.isFullScreen() }))
  win.on('unmaximize', () =>
    win.webContents.send('win:state', { maximized: false, fullScreen: win.isFullScreen() })
  )
  win.on('enter-full-screen', () =>
    win.webContents.send('win:state', { maximized: win.isMaximized(), fullScreen: true })
  )
  win.on('leave-full-screen', () =>
    win.webContents.send('win:state', { maximized: win.isMaximized(), fullScreen: false })
  )
  win.on('blur', () => {
    if (nativeTheme.shouldUseDarkColors) return
    win.webContents.send('win:state', { maximized: win.isMaximized(), fullScreen: win.isFullScreen() })
  })

  return win
}

/**
 * Windows 11 system backdrop. `mica` is the calm, desktop-derived tint;
 * `acrylic` adds a translucent blur layer *behind the whole window* — the OS's
 * own material, not anything the in-window panes do — for the "floating glass"
 * look Pano's chrome is built around.
 *
 * Refuses on Windows 10 and earlier, where `setBackgroundMaterial` is accepted
 * but renders nothing. Claiming success there would also leave a transparent
 * background colour on a window that must keep its frame — see the main-window
 * constructor for why that frame matters.
 */
export function applyBackdrop(_win: BrowserWindow, _settings: AppSettings): boolean {
  return false
}

/**
 * True when the OS will actually paint a system material behind the window:
 * Windows 11 build 22000 or newer. Used by the renderer to choose between a
 * translucent and an opaque shell base.
 */
export function systemBackdropSupported(): boolean {
  if (process.platform !== 'win32') return false
  const build = Number(process.getSystemVersion?.().split('.')[2] ?? 0)
  return build >= 22000
}

export function setAlwaysOnTop(win: BrowserWindow, on: boolean): void {
  // 'screen-saver' is the highest ordinary level: it keeps Pano above other
  // windows without being flagged as an overlay that steals input.
  win.setAlwaysOnTop(on, 'screen-saver')
}

/**
 * Pull a windowed window back onto a display that exists.
 *
 * Called after a monitor is removed or its metrics change. A window that still
 * overlaps a display is left exactly where it is; one that does not (or barely)
 * is moved inside the nearest display, or re-centred when nothing qualifies.
 * Fullscreen windows are left alone — they already cover whatever display they
 * are on.
 */
export function reclampWindow(win: BrowserWindow): void {
  if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
  const bounds = win.getNormalBounds()
  const current = { ...bounds, maximized: win.isMaximized(), fullScreen: false }
  const displays = screen.getAllDisplays().map((display) => ({ workArea: display.workArea }))
  const target = clampToDisplays(current, displays) ?? defaultBounds()
  if (
    target.x === bounds.x &&
    target.y === bounds.y &&
    target.width === bounds.width &&
    target.height === bounds.height
  ) {
    return
  }
  win.setBounds({ x: target.x, y: target.y, width: target.width, height: target.height })
}

function defaultBounds(): Electron.BrowserWindowConstructorOptions {
  const display = screen.getPrimaryDisplay()
  const area = display.workArea
  return {
    x: Math.round(area.x + (area.width - 1200) / 2),
    y: Math.round(area.y + (area.height - 760) / 2),
    width: 1200,
    height: 760
  }
}

/** A second frameless window for Settings, sharing the main window's material. */
export function createChildWindow(options: {
  parent: BrowserWindow
  preloadPath: string
  rendererFile: string
  rendererUrl: string
  dev: boolean
  settings: AppSettings
  title: string
  width: number
  height: number
  /** When provided, the dialog remembers its geometry between opens. */
  windowState?: WindowStateStore
  /** Appended to the route query string, e.g. `&section=ai` for a deep link. */
  query?: string
  /** Which renderer tree the window hosts; defaults to the settings deck. */
  route?: 'settings' | 'help'
}): BrowserWindow {
  /*
   * Always open centred over the app window, and remember only the size.
   *
   * A dialog that restores its last coordinates reopens wherever it happened to
   * sit on a different window shape — half off the app after it was resized or
   * moved, or hugging a corner of a monitor that was never involved. Centring
   * every time is the boring, correct default; size is the part worth keeping,
   * fitted to the parent by fitChildSize so a small app window still keeps a
   * margin of itself around the dialog.
   */
  const saved = options.windowState?.load() ?? null
  const parentBounds = options.parent.getBounds()
  const { width, height } = fitChildSize(
    { width: parentBounds.width, height: parentBounds.height },
    { width: options.width, height: options.height },
    saved ? { width: saved.width, height: saved.height } : null
  )
  const x = Math.round(parentBounds.x + (parentBounds.width - width) / 2)
  const y = Math.round(parentBounds.y + (parentBounds.height - height) / 2)

  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    minWidth: Math.min(560, width),
    minHeight: Math.min(420, height),
    show: false,
    frame: false,
    /*
     * The dialog keeps window-level transparency for its floating-card look.
     * The main window must not — a transparent window loses WS_THICKFRAME and
     * with it Aero Snap (see the main-window constructor) — but a settings
     * dialog that does not participate in snap can afford it.
     */
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    roundedCorners: true,
    resizable: true,
    title: options.title,
    parent: options.parent,
    modal: false,
    // A topmost parent paints over non-topmost owned windows, which would make
    // Settings unreachable. Share the parent's z-band.
    alwaysOnTop: options.settings.alwaysOnTop,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.once('ready-to-show', () => win.show())
  if (options.windowState) trackWindowState(win, options.windowState)
  if (options.dev && options.rendererUrl) {
    void win.loadURL(`${options.rendererUrl}?window=${options.route ?? 'settings'}${options.query ?? ''}`)
  } else {
    void win.loadFile(options.rendererFile, { search: `window=${options.route ?? 'settings'}${options.query ?? ''}` })
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return win
}

export function appVersion(): string {
  return app.getVersion()
}
