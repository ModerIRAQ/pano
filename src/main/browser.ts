/**
 * Browser panes, built on `<webview>`.
 *
 * ## Why not `WebContentsView`
 *
 * The obvious choice for an embedded browser in Electron is `WebContentsView`,
 * and it is the wrong one. It is a **native view composited by the OS above the
 * renderer**, which means:
 *
 *   - `overflow: hidden` cannot clip it, so a pane's rounded corners do not
 *     contain the page;
 *   - `z-index` cannot demote it, so it paints over the Spotlight, the confirm
 *     dialog, the pane borders and the title bar — permanently;
 *   - its rectangle has to be kept in sync with the DOM by hand, and any drift
 *     shows the raw page floating over the UI.
 *
 * `<webview>` is also an out-of-process Chromium view — same site isolation,
 * same process model, same security boundary — but it is a **DOM element**, so
 * normal CSS clipping, rounding and stacking apply to it. That is also how the
 * Avalonia build worked: a WebView2 child HWND inside a panel with
 * `ClipToBounds="True"`.
 *
 * ## Keeping the agent's browser control
 *
 * `webFrameMain.executeJavaScript` needs a `WebContents`, not an element. A
 * webview exposes `getWebContentsId()`, and `webContents.fromId()` resolves it,
 * so `browser_script` and `read_browser` run in the page's own frame exactly as
 * they did with the native view — with no renderer round trip.
 */
import { BrowserWindow, app, dialog, session, webContents, type WebContents } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Log } from './util/log'
import { showGuestMenu } from './contextMenu'
import { PushChannels } from '../shared/protocol'
import {
  dashboardUrl,
  isDashboardUrl,
  serveDashboard,
  type DashboardPayload
} from './browserDashboard'

export interface BrowserEvents {
  nav(payload: { uid: string; url: string; title: string; loading: boolean }): void
  crashed(payload: { uid: string; reason: string }): void
  /** A page asked for a new window; the host turns it into a new pane. */
  popup(payload: { uid: string; url: string }): void
  findResult(payload: { uid: string; matches: number; active: number }): void
  /** The browser guest gained focus or was clicked by the user. */
  focus(payload: { uid: string }): void
}

export interface BrowserPane {
  uid: string
  contentsId: number
  navigate(url: string): void
  back(): void
  forward(): void
  reload(): void
  setZoom(factor: number): void
  nudgeZoom(delta: number): number
  getZoom(): number
  find(query: string, forward?: boolean): void
  stopFind(): void
  toggleDevTools(): void
  read(): Promise<string>
  script(source: string): Promise<string>
  get url(): string
  get title(): string
  dispose(): void
}

/**
 * Initial page for a pane opened with no URL.
 *
 * A dashboard rather than `about:blank`, which looked broken. See
 * `browserDashboard.ts` for how it is served and why it is not a `file://` path.
 */
function startPage(uid: string): string {
  return dashboardUrl(uid)
}

export function browserAssetsPath(): string {
  // Same expression in both cases; see `dashboardTemplatePath` for why the old
  // `app.isPackaged ? resourcesPath : …` branch was not needed.
  return join(__dirname, '..')
}

class Pane implements BrowserPane {
  readonly uid: string
  contentsId = 0

  private events: BrowserEvents
  private wc: WebContents | null = null
  private partition: string
  private bound = false
  private lastUrl = ''
  private lastTitle = ''
  private found: { matches: number; active: number } | null = null
  private disposed = false
  private startUrl: string | null
  private navigated = false

  constructor(uid: string, url: string | null, partition: string, events: BrowserEvents) {
    this.uid = uid
    this.partition = partition
    this.events = events
    this.startUrl = url && url.trim() ? url : null
  }

  /**
   * Called by the renderer once the `<webview>` has created its `WebContents`.
   * Everything else in this class needs that handle, so nothing works until the
   * element reports in.
   */
  attach(contentsId: number): void {
    if (this.disposed || this.contentsId === contentsId) return
    const resolved = webContents.fromId(contentsId)
    if (!resolved) {
      Log.warn(`Browser ${this.uid}: no WebContents for id ${contentsId}`)
      return
    }
    this.contentsId = contentsId
    this.wc = resolved

    if (!this.bound) {
      this.bound = true
      resolved.on('did-start-loading', () => this.emitNav(true))
      resolved.on('did-stop-loading', () => this.emitNav(false))
      resolved.on('did-navigate', () => this.emitNav(false))
      resolved.on('did-navigate-in-page', () => this.emitNav(false))
      resolved.on('page-title-updated', (_e, title) => {
        this.lastTitle = this.displayTitle(title)
        this.events.nav({ uid: this.uid, url: this.lastUrl, title: this.lastTitle, loading: false })
      })
      resolved.on('render-process-gone', (_e, details) =>
        this.events.crashed({ uid: this.uid, reason: details.reason })
      )
      resolved.on('found-in-page', (_e, result) => {
        this.found = { matches: result.matches, active: result.activeMatchOrdinal + 1 }
        this.events.findResult({ uid: this.uid, ...this.found })
      })
      // The right-click menu a `<webview>` guest does not get for free; the
      // builder and the action table live in contextMenu.ts.
      resolved.on('context-menu', (_event, params) => {
        this.events.focus({ uid: this.uid })
        showGuestMenu({
          params,
          wc: resolved,
          win: BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null,
          dev: !app.isPackaged,
          openInNewPane: (url) => this.events.popup({ uid: this.uid, url })
        })
      })
      resolved.on('focus', () => {
        this.events.focus({ uid: this.uid })
      })
      resolved.on('input-event', (_event, input: unknown) => {
        if ((input as { type?: string }).type === 'mouseDown') {
          this.events.focus({ uid: this.uid })
        }
      })
      /*
       * A page's `window.open` becomes a new pane.
       *
       * The handler used to fold the popup back into this pane by navigating it,
       * which replaced whatever the user was reading — a link in a thread could
       * take the thread away, and the new page had nothing to do with where the
       * user was. A new pane is also what "open in a new tab" means everywhere
       * else. Non-http(s) targets (about:blank, data:, blob:) are denied without
       * navigating: opening them in a pane would be no better, and steering the
       * opener's document at them just breaks it.
       *
       * The caveat is the classic one: a popup-based OAuth flow that expects
       * `window.opener` back does not get it across panes. It did not get it
       * across the fold-back either — that path destroyed the opener.
       */
      resolved.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) this.events.popup({ uid: this.uid, url })
        return { action: 'deny' }
      })
    }

    if (!this.navigated) {
      this.navigated = true
      /*
       * A pane with no stored URL gets the start page.
       *
       * It used to emit a nav event and stop, leaving the guest on whatever the
       * renderer's `<webview>` defaulted to — `about:blank` — so a fresh browser pane
       * was a blank rectangle with `about:blank` in its address bar. Main owns the
       * start page, so main is what navigates to it; the renderer not knowing the
       * URL cannot leave the pane somewhere meaningless.
       */
      if (this.startUrl) this.navigate(this.startUrl)
      else this.navigate('')
    }
  }


  private emitNav(loading: boolean): void {
    if (!this.wc) return
    this.lastUrl = this.wc.getURL()
    this.lastTitle = this.displayTitle(this.wc.getTitle())
    this.events.nav({ uid: this.uid, url: this.lastUrl, title: this.lastTitle, loading })
  }

  /**
   * The title a pane should show for the page it is currently on.
   *
   * Chromium reports the *URL* as the title for a document with no `<title>`, so
   * the moment the dashboard was left untitled the pane header started reading
   * `pano://da252c85333612759a9a0b581c0747ff` — internal per-pane plumbing shown to
   * the user as if it were the name of the site they were looking at.
   *
   * So the start page reports no title at all, and the header falls back to a plain
   * "Browser". A real page keeps its own title, which is what the user wants to see
   * once they have actually gone somewhere.
   */
  private displayTitle(raw: string): string {
    return isDashboardUrl(this.wc?.getURL() ?? this.lastUrl) ? '' : raw
  }

  get url(): string {
    return this.wc?.getURL() ?? this.lastUrl
  }

  get title(): string {
    return this.wc ? this.displayTitle(this.wc.getTitle()) : this.lastTitle
  }

  navigate(raw: string): void {
    const url = normalizeUrl(raw) ?? startPage(this.uid)
    this.lastUrl = url
    const wc = this.wc
    if (!wc || wc.isDestroyed()) return
    // `loadURL` returns a promise that rejects for anything it cannot load, and
    // nothing was awaiting it — so a failed load was invisible. A browser pane that
    // silently stays on `about:blank` is the exact symptom this replaces, so the
    // rejection is logged rather than swallowed.
    void wc.loadURL(url).catch((err: Error) => {
      Log.warn(`Browser ${this.uid}: failed to load ${url}`, err)
    })
  }

  back(): void {
    if (this.wc?.navigationHistory.canGoBack()) this.wc.navigationHistory.goBack()
  }

  forward(): void {
    if (this.wc?.navigationHistory.canGoForward()) this.wc.navigationHistory.goForward()
  }

  reload(): void {
    this.wc?.reload()
  }

  setZoom(factor: number): number {
    const wc = this.wc
    if (!wc || wc.isDestroyed()) return 1
    const clamped = Math.min(3, Math.max(0.25, factor))
    wc.setZoomFactor(clamped)
    return clamped
  }

  getZoom(): number {
    const wc = this.wc
    return wc && !wc.isDestroyed() ? wc.getZoomFactor() : 1
  }

  nudgeZoom(delta: number): number {
    return this.setZoom(this.getZoom() + delta)
  }

  find(query: string, forward = true): { matches: number; active: number } | null {
    const wc = this.wc
    if (!wc || wc.isDestroyed()) return null
    if (!query) {
      wc.stopFindInPage('clearSelection')
      this.found = null
      return null
    }
    wc.focus()
    wc.findInPage(query, { forward, findNext: forward })
    return this.found
  }

  stopFind(): void {
    this.found = null
    if (this.wc && !this.wc.isDestroyed()) this.wc.stopFindInPage('clearSelection')
  }

  toggleDevTools(): void {
    const wc = this.wc
    if (!wc || wc.isDestroyed()) return
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  }

  /** Title, URL and the visible text of the page. */
  async read(): Promise<string> {
    const wc = this.wc
    const header = `title: ${this.title}\nurl: ${this.url}`
    const frame = this.mainFrame()
    if (!wc || !frame) return `${header}\n\n(no frame available)`
    try {
      const text = await frame.executeJavaScript(
        `(function () {
           const body = document.body;
           if (!body) return '';
           const clone = body.cloneNode(true);
           clone.querySelectorAll('script,style,noscript,svg,template,iframe').forEach(n => n.remove());
           const text = (clone.innerText || clone.textContent || '').replace(/\\n{3,}/g, '\\n\\n').trim();
           return text;
         })()`,
        true
      )
      return `${header}\n\n${typeof text === 'string' ? text : ''}`.trim()
    } catch (err) {
      return `${header}\n\n(could not read the page: ${(err as Error).message})`
    }
  }

  /** Run JavaScript in the page's main frame and return the result. */
  async script(source: string): Promise<string> {
    const frame = this.mainFrame()
    if (!frame) return 'Error: the page has no frame to run in'
    try {
      const result = await frame.executeJavaScript(`(async () => { ${source} })()`, true)
      if (result === undefined) return 'undefined'
      return typeof result === 'string' ? result : JSON.stringify(result, null, 2)
    } catch (err) {
      return `Error: ${(err as Error).message}`
    }
  }

  private mainFrame(): Electron.WebFrameMain | null {
    const wc = this.wc
    if (!wc || wc.isDestroyed()) return null
    const frame = wc.mainFrame
    return frame && !frame.isDestroyed() ? frame : null
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const wc = this.wc
    this.wc = null
    this.contentsId = 0
    if (!wc || wc.isDestroyed()) return
    // Detach listeners so the renderer unmounting the element cannot resurrect
    // anything through a stale handler.
    wc.removeAllListeners()
    wc.close()
  }

  /** Exposed so the renderer can build the element's `partition` attribute. */
  get sessionPartition(): string {
    return this.partition
  }
}

/**
 * Hosts that are essentially never served over TLS. Without this, `localhost:3000`
 * parses as the scheme `localhost:` and is handed to Chromium unresolvable.
 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i

export function normalizeUrl(raw: string): string | null {
  const text = (raw ?? '').trim()
  if (!text) return null

  if (LOCAL_HOST.test(text)) {
    return text.startsWith('http') ? text : `http://${text}`
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
  if (/^(about|chrome|edge|devtools|data|blob|file):/i.test(text)) return text
  // A bare Windows path (`C:\x`) must not be read as the scheme `C:`.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z]:[\\/]/i.test(text)) return text
  return `https://${text}`
}

/** What the Host provides so a pane can serve its dashboard. */
export interface BrowserDashboardHooks {
  /** Render the start page for a pane. */
  payload(uid: string): DashboardPayload
}

export class BrowserRegistry {
  private panes = new Map<string, Pane>()
  /**
   * Partitions whose session-level handlers are installed.
   *
   * A partition is reused for its uid's lifetime, so installing twice would stack
   * handlers — a second `will-download` listener asking for a second save dialog,
   * for example. The set makes `open` idempotent at the session level.
   */
  private configured = new Set<string>()

  /**
   * @param dashboard optional so a registry built in a test needs no protocol
   *   registration; without it a new pane has no start page, which is visible but not
   *   fatal.
   */
  constructor(
    private emitter: BrowserEvents,
    private dashboard?: BrowserDashboardHooks
  ) {}

  /**
   * Per-partition policy: spellcheck, permissions and downloads.
   *
   * Everything here is session-scoped because every pane has its own partition —
   * see `open` for why that is also where the dashboard handler must live.
   */
  private configureSession(partition: string): void {
    if (this.configured.has(partition)) return
    this.configured.add(partition)
    const ses = session.fromPartition(partition)

    /*
     * Spellchecking. The element asks for it (`spellcheck=yes`), but Electron
     * needs a language list or every field is silently unspellchecked — and with
     * no dictionary there are no suggestions for the context menu either.
     */
    try {
      ses.setSpellCheckerLanguages(['en-US'])
    } catch (err) {
      Log.debug('Browser: spellchecker languages are unavailable', err)
    }

    /*
     * Permissions: deny by default.
     *
     * Electron's behaviour with no handler is to grant what a page asks for, so
     * a workspace full of arbitrary sites auto-approves camera, microphone and
     * geolocation. The allowlist is the set that is genuinely part of browsing:
     * fullscreen video, a clipboard write the page itself initiated, and pointer
     * lock. Everything else is refused and logged rather than prompted — there is
     * no permission UI yet, and a silent deny is honest where a broken prompt
     * would not be.
     */
    const allowedPermission = (permission: string): boolean =>
      permission === 'fullscreen' ||
      permission === 'clipboard-sanitized-write' ||
      permission === 'pointerLock'
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      const allowed = allowedPermission(permission)
      if (!allowed) Log.info(`Browser: denied '${permission}' permission request`)
      callback(allowed)
    })
    ses.setPermissionCheckHandler((_wc, permission) => allowedPermission(permission))

    /*
     * Downloads go through a Save-as dialog; the toast at the end is the receipt.
     *
     * Without this handler a download went wherever Chromium's default says with
     * no UI of any kind — a click on a PDF link and nothing visibly happened.
     * `setSavePath` is only legal while the item is still progressing, so a tiny
     * file that finishes during the dialog is left to the default path instead of
     * throwing out of the promise.
     */
    ses.on('will-download', (_event, item) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
      const defaultPath = join(app.getPath('downloads'), item.getFilename())
      const dialogPromise = win
        ? dialog.showSaveDialog(win, { title: 'Save file', defaultPath })
        : dialog.showSaveDialog({ title: 'Save file', defaultPath })
      void dialogPromise
        .then((result) => {
          if (result.canceled || !result.filePath) {
            item.cancel()
            return
          }
          if (item.getState() === 'progressing') item.setSavePath(result.filePath)
        })
        .catch(() => item.cancel())
      item.once('done', (_e, state) => {
        if (state !== 'completed') return
        win?.webContents.send(PushChannels.toast, {
          kind: 'success',
          text: `Downloaded ${item.getFilename()}`
        })
      })
    })
  }

  /**
   * Create the pane record. The renderer owns the element, so this deliberately
   * takes no geometry: the DOM lays the webview out and CSS clips it.
   */
  open(uid: string, url: string | null): Pane {
    this.close(uid)
    const partition = `persist:pano-browser-${uid}`
    this.configureSession(partition)
    /*
     * Serve the dashboard on *this pane's* session.
     *
     * `protocol.handle` is per-session, and every pane gets its own partition so
     * cookies and logins are separate — which means a handler on the default session
     * is never consulted by the guest, and the start page fails to load with a bare
     * `ERR_FAILED`. Registering here, where the partition name is built, is the only
     * place both are known.
     */
    if (this.dashboard) {
      serveDashboard(this.dashboard.payload, partition)
    }
    const pane = new Pane(uid, url, partition, this.emitter)
    this.panes.set(uid, pane)
    return pane
  }

  attach(uid: string, contentsId: number): void {
    this.panes.get(uid)?.attach(contentsId)
  }

  get(uid: string): Pane | undefined {
    return this.panes.get(uid)
  }

  /** Wait briefly for the element to hand over its `WebContents`. */
  async waitForAttach(uid: string, timeoutMs = 4000): Promise<Pane | undefined> {
    const pane = this.panes.get(uid)
    if (!pane) return undefined
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (pane.contentsId) return pane
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return pane.contentsId ? pane : undefined
  }

  close(uid: string): void {
    const pane = this.panes.get(uid)
    if (!pane) return
    pane.dispose()
    this.panes.delete(uid)
  }

  closeAll(): void {
    for (const uid of [...this.panes.keys()]) this.close(uid)
  }

  list(): Pane[] {
    return [...this.panes.values()]
  }
}

void existsSync