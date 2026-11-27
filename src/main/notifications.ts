/**
 * Windows toast notifications.
 *
 * Three rules, and they are the whole design:
 *
 *  1. **Only when the user cannot see it.** A toast for something that happened
 *     in the window you are looking at is an interruption. The gate is "Pano is
 *     not focused or not visible", evaluated per event, never a queue of older
 *     toasts.
 *  2. **Every group has a switch.** One master setting plus agent / errors /
 *     update, so someone who wants silence from the agent but still wants to
 *     hear about a crashed shell can have exactly that.
 *  3. **Clicking acts.** A toast you cannot act on is noise; the click focuses
 *     the window and routes the UI to what the notice was about — the failing
 *     pane, or Settings.
 *
 * The decision logic is a pure function so the truth table is testable without
 * Electron; the toast itself is a thin wrapper that must degrade to a log line
 * rather than an exception (notifications are unavailable in some sessions).
 */
import { BrowserWindow, Notification } from 'electron'
import { Log } from './util/log'
import { PushChannels } from '../shared/protocol'
import type { AppSettings } from '../shared/types'

export type NotifyKey = 'agent' | 'errors' | 'update'

export interface NotifyRoute {
  kind: 'none' | 'pane' | 'settings'
  workspaceUid?: string
  paneUid?: string
}

export interface NotifyRequest {
  key: NotifyKey
  title: string
  body: string
  route?: NotifyRoute
}

/**
 * Whether a toast is warranted. Pure on purpose: the interesting cases are all
 * combinations of settings and window state, and those should be a test, not a
 * manual checklist.
 */
export function shouldNotify(
  key: NotifyKey,
  settings: Pick<
    AppSettings,
    'notificationsEnabled' | 'notifyOnAgentDone' | 'notifyOnErrors' | 'notifyOnUpdate'
  >,
  windowState: { focused: boolean; visible: boolean },
  supported: boolean
): boolean {
  if (!supported) return false
  if (!settings.notificationsEnabled) return false
  if (key === 'agent' && !settings.notifyOnAgentDone) return false
  if (key === 'errors' && !settings.notifyOnErrors) return false
  if (key === 'update' && !settings.notifyOnUpdate) return false
  return !windowState.focused || !windowState.visible
}

export interface NotifierDeps {
  getWindow(): BrowserWindow | null
  getSettings(): AppSettings
  openSettings(): void
  focusMain(): void
}

export class Notifier {
  constructor(private readonly deps: NotifierDeps) {}

  notify(request: NotifyRequest): void {
    const win = this.deps.getWindow()
    if (!win || win.isDestroyed()) return

    const wanted = shouldNotify(
      request.key,
      this.deps.getSettings(),
      { focused: win.isFocused(), visible: win.isVisible() },
      Notification.isSupported()
    )
    if (!wanted) return

    try {
      const toast = new Notification({ title: request.title, body: request.body })
      toast.on('click', () => this.route(request.route))
      toast.show()
    } catch (err) {
      // A toast is a courtesy; a session where it cannot be shown (no shell
      // integration, notifications disabled by policy) must not take anything
      // else down with it.
      Log.debug(`Notification: could not show a toast for ${request.key}`, err)
    }
  }

  private route(route: NotifyRoute | undefined): void {
    this.deps.focusMain()
    if (!route || route.kind === 'none') return
    if (route.kind === 'settings') {
      this.deps.openSettings()
      return
    }
    const win = this.deps.getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(PushChannels.command, {
      kind: 'notify-route',
      route: { kind: 'pane', workspaceUid: route.workspaceUid, paneUid: route.paneUid }
    })
  }
}
