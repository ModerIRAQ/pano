/**
 * The IPC surface. Every renderer-visible operation is registered here and
 * nowhere else, so this file is the complete attack surface of the preload
 * bridge.
 */
import { BrowserWindow, app, clipboard, dialog, ipcMain, powerMonitor, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import type { Host } from './host'
import {
  InvokeChannels,
  PushChannels,
  type StartTerminalPayload,
  type TerminalThemeSpec,
  type ToolOutcome
} from '../shared/protocol'
import { newUid, PANE_DEFAULT_HEIGHT, PANE_DEFAULT_WIDTH, type RemoteServer, type ToolDefinition, type UpdateManifest } from '../shared/types'
import { normalizeRemoteServer } from '../shared/remote'
import { Log } from './util/log'
import { readClipboardContent } from './util/clipboardImage'
import { PtyRegistry } from './pty'
import { SpeechService } from './speech'
import type { NotifyRequest } from './notifications'
import { tombstoneCatalogTool } from './settings'
import { OpenRouterService } from './ai/openrouter'
import { protect } from './util/secureStorage'
import { loadSshConfigHosts } from './remote/sshConfig'
import { listWslDistros } from './remote/wsl'

export interface IpcDeps {
  host: Host
  rendererFile: string
  rendererUrl: string
  dev: boolean
  openSettings(): void
  openHelp(): void
  /** Bring the main window forward — used when Settings is opened indirectly. */
  focusMain(): void
  speech: SpeechService
  startPtySession(payload: StartTerminalPayload): Promise<ToolOutcome>
  /** Windows toasts; the notifier itself gates on focus and settings. */
  notify(request: NotifyRequest): void
  /** Taskbar progress and the attention flash for the agent lifecycle. */
  agentDesktop: {
    started(): void
    step(index: number, total: number): void
    finished(info: { ok: boolean; steps: number; ms: number }): void
  }
}

export function registerIpc(deps: IpcDeps): void {
  const { host } = deps
  const win = (): BrowserWindow => BrowserWindow.getAllWindows()[0]

  const on = (channel: string, handler: (...args: never[]) => unknown): void => {
    ipcMain.handle(channel, async (_event, ...args) => handler(...(args as never[])))
  }
  const fire = (channel: string, handler: (...args: never[]) => void): void => {
    ipcMain.on(channel, (_event, ...args) => handler(...(args as never[])))
  }

  // ---- app ---------------------------------------------------------------
  on(InvokeChannels.bootstrap, () => host.bootstrap())
  fire(InvokeChannels.rendererCommand, (payload: unknown) => {
    // The renderer's only outbound channel. Kept distinct from the push channels
    // (which travel main -> renderer) so the two directions are never confused.
    switch (payload) {
      case 'open-whats-new':
        deps.focusMain?.()
        host.openWhatsNew()
        break
      case 'open-settings':
        deps.openSettings()
        break
      case 'open-help':
        deps.openHelp()
        break
      case 'focus-main':
        deps.focusMain()
        break
      default:
        break
    }
  })

  // ---- keymap --------------------------------------------------------------
  /*
   * The chord table lives in main (keymap.json beside the other Electron-only
   * state) and is pushed to every window on change, so the handler in the main
   * window, the recorder in Settings and the list in Help can never show three
   * different keyboards.
   */
  const broadcastKeymap = (map: Record<string, string>): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(PushChannels.keymap, map)
      }
    }
  }
  on(InvokeChannels.keymapGet, () => host.keymap.get())
  on(InvokeChannels.keymapSet, ({ id, combo }: { id: string; combo: string | null }) => {
    const map = host.keymap.set(id, combo)
    broadcastKeymap(map)
    return map
  })
  on(InvokeChannels.keymapReset, () => {
    const map = host.keymap.resetAll()
    broadcastKeymap(map)
    return map
  })

  on(InvokeChannels.appInfo, () => ({
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    statePath: join(app.getPath('userData'), 'agent-state.json'),
    dbPath: host.store.dbPath,
    dev: deps.dev
  }))

  // ---- settings ----------------------------------------------------------
  on(InvokeChannels.settingsGet, () => host.settings.Settings)
  on(InvokeChannels.settingsPatch, (patch: Record<string, unknown>) => host.settings.patch(patch))
  on(InvokeChannels.settingsSetProviders, (providers: never) => {
    host.settings.Settings.aiProviders = providers
    host.settings.scheduleSave()
    return host.settings.Settings
  })
  on(InvokeChannels.settingsAddProvider, () => {
    const settings = host.settings.Settings
    const provider = {
      id: newUid(),
      name: `OpenRouter ${settings.aiProviders.length + 1}`,
      providerType: 'openrouter' as const,
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'openai/gpt-4o-mini',
      isEnabled: true,
      encryptedApiKey: ''
    }
    settings.aiProviders.push(provider)
    host.settings.scheduleSave()
    return { settings, provider }
  })
  on(InvokeChannels.settingsDeleteProvider, (id: string) => {
    const settings = host.settings.Settings
    settings.aiProviders = settings.aiProviders.filter((p) => p.id !== id)
    if (!settings.aiProviders.length) {
      settings.aiProviders = host.settings.Settings.aiProviders.slice(0, 0)
    }
    host.settings.scheduleSave()
    return settings
  })
  on(InvokeChannels.settingsSetTools, (tools: ToolDefinition[]) =>
    host.settings.patch({ tools })
  )
  on(InvokeChannels.settingsAddTool, () => {
    const settings = host.settings.Settings
    const tools: ToolDefinition[] = [
      ...settings.tools,
      {
        name: `Tool ${settings.tools.length + 1}`,
        command: '',
        workingDirectory: '',
        shell: '',
        launchDirectly: true
      }
    ]
    return host.settings.patch({ tools })
  })
  on(InvokeChannels.settingsDeleteTool, (index: number) => {
    const settings = host.settings.Settings
    const removed = settings.tools[index]
    if (!removed) return settings
    const tools = settings.tools.filter((_, i) => i !== index)
    const seededTools = [...(settings.seededTools ?? [])]
    tombstoneCatalogTool({ ...settings, seededTools }, removed)
    return host.settings.patch({ tools, seededTools })
  })
  on(InvokeChannels.settingsAgents, () => host.agentsForUi())
  on(InvokeChannels.settingsPickImage, async () => {
    const result = await dialog.showOpenDialog(win(), {
      title: 'Choose background image',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp'] }]
    })
    const path = result.canceled ? null : (result.filePaths[0] ?? null)
    if (!path) return null
    // The preview needs pixels, and the renderer cannot read a local file, so
    // main inlines it. Only the chosen image is ever read.
    return { path, dataUrl: readImageDataUrl(path) }
  })
  on(InvokeChannels.settingsPickImageDataUrl, (path: string) => readImageDataUrl(path))
  on(InvokeChannels.settingsPickFolder, async () => {
    const result = await dialog.showOpenDialog(win(), {
      title: 'Add workspace folder',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  on(InvokeChannels.modelsFetch, async (providerId: string) => {
    const provider = host.settings.Settings.aiProviders.find((p) => p.id === providerId)
    if (!provider) return { models: [], error: 'Provider not found.' }
    const key = host.settings.apiKeyFor(provider)
    if (!key) return { models: [], error: 'No API key is stored for this provider.' }
    try {
      const models = await new OpenRouterService(provider.baseUrl, key, provider.model).fetchModels()
      provider.models = models
      return { models, error: null }
    } catch (err) {
      /*
       * The renderer needs the reason: an empty list with no explanation is
       * indistinguishable from "refresh did nothing", which is exactly how a
       * blocked TLS connection looked before.
       */
      const error = err as Error & { cause?: { message?: string } }
      const message =
        error.name === 'AbortError'
          ? 'The model list request timed out.'
          : [error.message, error.cause?.message].filter(Boolean).join(' — ') || 'Request failed.'
      Log.warn('Settings: could not fetch the model list', err)
      return { models: [], error: message }
    }
  })
  on(InvokeChannels.setApiKey, (payload: { providerId: string; apiKey: string }) => {
    const provider = host.settings.Settings.aiProviders.find((p) => p.id === payload.providerId)
    if (!provider) return host.settings.Settings
    host.settings.setApiKey(provider, payload.apiKey ?? '')
    return host.settings.Settings
  })
  on(InvokeChannels.settingsStatus, () => host.updates.status)

  // ---- workspaces --------------------------------------------------------
  on(InvokeChannels.workspacesLoad, () => ({ workspaces: host.workspaces, panes: host.panes }))
  on(InvokeChannels.workspacesSave, (payload: { workspaces: never[]; panes: never[] }) => {
    host.workspaces = payload.workspaces
    host.panes = payload.panes
    host.scheduleSave()
  })
  on(InvokeChannels.workspaceAdd, (path: string) => {
    const ws = host.createWorkspace(path)
    return ws
  })
  on(InvokeChannels.workspaceAddRemote, (payload: { serverId: string; path: string }) =>
    host.createRemoteWorkspace(payload.serverId, payload.path)
  )
  on(InvokeChannels.workspaceRemove, (uid: string) => {
    const index = host.workspaces.findIndex((w) => w.uid === uid)
    if (index < 0) return
    for (const pane of host.panesIn(uid)) host.removePane(pane.uid)
    host.workspaces.splice(index, 1)
    // Any tunnels owned by the workspace die with it.
    void host.remote.stopForwardsForWorkspace(uid)
    // Removing the last workspace returns to the landing page — the empty
    // selection is a state the renderer renders, not one to paper over with a
    // fresh Home folder the user never asked for.
    if (host.selectedWorkspaceUid === uid) {
      host.selectedWorkspaceUid = host.workspaces.length
        ? host.workspaces[Math.min(index, host.workspaces.length - 1)].uid
        : ''
    }
    host.scheduleSave()
  })
  on(InvokeChannels.workspaceSetSelected, (uid: string) => {
    // The renderer switched (rail, carousel, the landing's first commit).
    // selectWorkspace validates membership and patches the saved index.
    if (uid) host.selectWorkspace(uid)
  })

  // ---- panes -------------------------------------------------------------
  on(InvokeChannels.paneAdd, (payload: { kind: 'Terminal' | 'Browser'; shellPreference?: string | null; url?: string | null; toolName?: string | null }) =>
    host.createPaneForClient(payload)
  )
  on(InvokeChannels.paneRemove, (uid: string) => {
    host.removePane(uid)
  })
  fire(InvokeChannels.paneSetActive, (uid: string) => host.setActivePane(uid))
  fire(InvokeChannels.paneSetFocus, (workspaceUid: string, uid: string | null) => {
    host.setFocusedPane(workspaceUid, uid)
  })

  // ---- terminal ----------------------------------------------------------
  on(InvokeChannels.terminalStart, (payload: StartTerminalPayload) => deps.startPtySession(payload))
  on(InvokeChannels.terminalWrite, (uid: string, data: string) => {
    host.ptys.get(uid)?.write(data)
  })
  on(InvokeChannels.terminalPaste, async (uid: string, text: string) => {
    const session = host.ptys.get(uid)
    if (!session) return false
    return session.paste(text)
  })
  on(InvokeChannels.terminalResize, (uid: string, cols: number, rows: number) => {
    host.ptys.get(uid)?.resize(cols, rows)
  })
  on(InvokeChannels.terminalStop, (uid: string) => {
    host.ptys.scheduleDispose(uid, 150)
  })
  on(InvokeChannels.terminalScreen, (uid: string) => host.screenFor(uid))
  fire(InvokeChannels.terminalSnapshot, (payload: { uid: string; text: string }) => {
    host.setScreenSnapshot(payload.uid, payload.text)
  })
  fire(InvokeChannels.terminalCursor, (payload: { uid: string; row: number; col: number }) => {
    // The renderer parsed the chunk; now the queued DSR-6n replies can be sent
    // with a cursor position that reflects what was actually drawn.
    host.ptys.get(payload.uid)?.reportCursor(payload.row, payload.col)
  })
  on(InvokeChannels.terminalClear, (uid: string) => {
    // Clear the scrollback and the screen, then home the cursor.
    host.ptys.get(uid)?.write('\x1b[3J\x1b[2J\x1b[H')
  })
  on(InvokeChannels.terminalForegroundProcess, async (uid: string) =>
    (await host.ptys.get(uid)?.refreshForeground()) ?? ''
  )
  fire(InvokeChannels.terminalTheme, (uid: string, theme: TerminalThemeSpec) => {
    host.ptys.get(uid)?.setTheme(theme)
  })

  // ---- browser -----------------------------------------------------------
  on(InvokeChannels.browserOpen, (payload: { uid: string; url?: string | null }) => {
    host.browsers.open(payload.uid, payload.url ?? null)
    return { ok: true, result: 'opened' }
  })
  on(InvokeChannels.browserAttach, (uid: string, contentsId: number) => {
    host.browsers.attach(uid, contentsId)
  })
  on(InvokeChannels.browserNavigate, (uid: string, url: string) => {
    host.browsers.get(uid)?.navigate(url)
  })
  on(InvokeChannels.browserRead, (uid: string) => host.browsers.get(uid)?.read() ?? 'No browser is open.')
  on(InvokeChannels.browserScript, (uid: string, script: string) =>
    host.browsers.get(uid)?.script(script) ?? 'No browser is open.'
  )
  on(InvokeChannels.browserClose, (uid: string) => host.browsers.close(uid))
  on(InvokeChannels.browserDevtools, (uid: string, open: boolean) => {
    const pane = host.browsers.get(uid)
    if (!pane) return
    if (open) pane.toggleDevTools()
  })
  on(InvokeChannels.browserReload, (uid: string) => host.browsers.get(uid)?.reload())
  on(InvokeChannels.browserBack, (uid: string) => host.browsers.get(uid)?.back())
  on(InvokeChannels.browserForward, (uid: string) => host.browsers.get(uid)?.forward())
  on(InvokeChannels.browserZoom, (uid: string, delta: number) =>
    host.browsers.get(uid)?.nudgeZoom(delta) ?? 1
  )
  on(InvokeChannels.browserFind, (uid: string, query: string, forward: boolean) =>
    host.browsers.get(uid)?.find(query, forward) ?? null
  )

  // ---- agent -------------------------------------------------------------
  on(InvokeChannels.agentSubmit, async (prompt: string) => {
    if (host.agent.isRunning) return { ok: false, result: 'The agent is already working.' }
    const startedAt = Date.now()
    let steps = 0
    deps.agentDesktop.started()
    void host.agent
      .run(prompt, {
        onStatus: (text) => host.setStatusText(text),
        onBusy: (busy) => host.setBusy(busy),
        onLog: (kind, text) => host.logAgentPublic(kind, text),
        onStream: (text) => host.setStreamText(text),
        onUsage: (usage) => {
          host.setLastUsage(usage)
          win().webContents.send('agent:usage', usage)
        },
        onStep: (step) => {
          steps = step.index
          deps.agentDesktop.step(step.index, step.total)
          win().webContents.send('agent:step', step)
        }
      })
      .then((ok) => deps.agentDesktop.finished({ ok, steps, ms: Date.now() - startedAt }))
      .catch((err) => {
        Log.warn('Agent: the run failed', err)
        deps.agentDesktop.finished({ ok: false, steps, ms: Date.now() - startedAt })
      })
    return { ok: true, result: 'submitted' }
  })
  on(InvokeChannels.agentCancel, () => host.agent.cancel())
  on(InvokeChannels.agentInvokeTool, (name: string, args: Record<string, unknown>) =>
    host.invokeToolPublic(name, args)
  )
  on(InvokeChannels.agentStateGet, () => ({
    conversations: host.agent.conversations,
    scrollback: host.scrollbackSnapshot()
  }))
  on(InvokeChannels.agentStateSet, (state: { conversations: never; scrollback: never }) => {
    host.agent.loadConversations(state.conversations)
    host.setScrollback(state.scrollback)
  })

  // ---- dialogs -----------------------------------------------------------
  fire(InvokeChannels.confirmAnswer, (payload: { requestId: number; answer: boolean }) => {
    host.answerConfirm(payload.requestId, payload.answer)
  })
  on(InvokeChannels.dialogMessage, async (payload: { title: string; body: string; kind?: string }) => {
    await dialog.showMessageBox(win(), {
      type: payload.kind === 'error' ? 'error' : payload.kind === 'warn' ? 'warning' : 'info',
      title: payload.title,
      message: payload.title,
      detail: payload.body,
      buttons: ['OK']
    })
  })

  // ---- shell / clipboard / speech ---------------------------------------
  on(InvokeChannels.openExternal, async (url: string) => {
    if (!url) return
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url)
      return
    }
    if (existsSync(url)) {
      await shell.openPath(url)
      return
    }
    if (/^file:\/\//i.test(url)) {
      try {
        const { fileURLToPath } = await import('node:url')
        const filePath = fileURLToPath(url)
        if (existsSync(filePath)) {
          await shell.openPath(filePath)
          return
        }
      } catch {
        /* Fall back to shell.openExternal */
      }
      await shell.openExternal(url)
    }
  })
  on(InvokeChannels.clipboardWrite, (payload: string | { text: string; html?: string }) => {
    // A bare string is the common case; only the coloured-copy path sends a flavour.
    if (typeof payload === 'string') clipboard.writeText(payload)
    else if (payload.html) clipboard.write({ text: payload.text, html: payload.html })
    else clipboard.writeText(payload.text)
  })
  on(InvokeChannels.clipboardRead, () => readClipboardContent())
  on(InvokeChannels.speechToggle, () => deps.speech.toggle())

  // ---- updates -----------------------------------------------------------
  let pendingUpdate: {
    latestVersion: string
    releaseNotes: string
    downloadUrl: string
    sha256: string
    isMandatory: boolean
  } | null = null
  let inFlight: Promise<UpdateManifest | null> | null = null

  /*
   * The background check.
   *
   * `settings.autoCheckUpdates` existed and was editable in Settings, but nothing
   * ever read it — the only caller was the manual button — so the setting was a
   * no-op and a user who left it on never heard about an update unless they went
   * looking.
   *
   * First check is delayed rather than run at startup: an update check is a
   * network round trip to a third party, and doing it before the window is usable
   * makes launch feel slower for every user to benefit a few of them. 30 s in, the
   * app has settled. `setInterval` rather than a self-rescheduling timeout so a
   * failed check retries on the normal cadence instead of stopping forever, and
   * the timer is `unref`'d so it cannot hold the process open.
   *
   * A check already in flight is shared, not dropped: the manual button awaits
   * the background check and receives its manifest instead of being told
   * "latest" while the real answer is still in flight.
   */
  let lastCheckTime = 0
  const runCheck = (): Promise<UpdateManifest | null> => {
    if (inFlight) return inFlight

    const task = (async (): Promise<UpdateManifest | null> => {
      try {
        const manifest = await host.updates.check(app.getVersion())
        lastCheckTime = Date.now()
        if (!manifest) return null
        pendingUpdate = manifest
        /*
         * Broadcast rather than target win(): while Settings is open it is
         * getAllWindows()[0], and the update capsule lives in the main window.
         * The Settings check also needs the manifest, which is the return value.
         */
        host.broadcast('update:available', manifest)
        deps.notify({
          key: 'update',
          title: `Pano ${manifest.latestVersion} is ready`,
          body: 'Open Pano to review and install the update.',
          route: { kind: 'none' }
        })
        return manifest
      } catch {
        // A failed check is not worth surfacing on a timer; the manual button
        // reports the update service's final status after awaiting the check.
        return null
      }
    })()

    inFlight = task
    void task.finally(() => {
      if (inFlight === task) inFlight = null
    })
    return task
  }
  on(InvokeChannels.updateCheck, runCheck)
  on(InvokeChannels.updateInstall, () => {
    if (!pendingUpdate) return Promise.resolve('NotNeeded' as const)
    return host.updates.install(
      pendingUpdate,
      (fraction) => host.broadcast('update:progress', fraction),
      app.getVersion()
    )
  })
  on(InvokeChannels.updateCancel, () => host.updates.cancel())

  // Check periodically every 2 hours in the background (was 24 hours)
  const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000
  const firstCheck = setTimeout(() => {
    if (host.settings.Settings.autoCheckUpdates) void runCheck()
  }, deps.dev ? 2000 : 30_000)
  firstCheck.unref?.()

  const updateTimer = setInterval(() => {
    if (host.settings.Settings.autoCheckUpdates) void runCheck()
  }, UPDATE_CHECK_INTERVAL_MS)
  updateTimer.unref?.()

  // When waking from system sleep, check for updates after network re-establishes
  try {
    powerMonitor?.addListener('resume', () => {
      if (!host.settings.Settings.autoCheckUpdates) return
      // Cooldown of 15 minutes to avoid duplicate checks on brief sleeps
      if (Date.now() - lastCheckTime < 15 * 60 * 1000) return
      const wakeTimer = setTimeout(() => {
        if (host.settings.Settings.autoCheckUpdates) void runCheck()
      }, 10_000)
      wakeTimer.unref?.()
    })
  } catch {
    // powerMonitor may be omitted in isolated tests
  }

  // The setting is a live toggle: switching it *on* should start the cadence
  // rather than wait for the next tick. Only the off→on edge counts —
  // `onChange` fires on every settings write, and a font-size tweak is no reason
  // to hit the network.
  let wasChecking = host.settings.Settings.autoCheckUpdates
  host.settings.onChange((settings) => {
    const now = settings.autoCheckUpdates
    if (now && !wasChecking) void runCheck()
    wasChecking = now
  })

  // ---- window ------------------------------------------------------------
  fire(InvokeChannels.windowMinimize, () => win().minimize())
  /*
   * Maximize/restore and fullscreen are separate actions and get separate
   * channels.
   *
   * They used to share one handler that fell through to `maximize()` when the
   * window was neither fullscreen nor maximized, which meant F11 could only ever
   * maximize — fullscreen was unreachable from the keyboard.
   */
  fire(InvokeChannels.windowToggleMaximize, () => {
    const target = win()
    if (target.isMaximized()) target.unmaximize()
    else target.maximize()
  })
  fire(InvokeChannels.windowToggleFullscreen, () => {
    win().setFullScreen(!win().isFullScreen())
  })
  fire(InvokeChannels.windowClose, () => win().close())
  on(InvokeChannels.windowState, async () => ({
    maximized: win().isMaximized(),
    fullScreen: win().isFullScreen()
  }))

  // ---- spotlight ---------------------------------------------------------
  on(InvokeChannels.spotlightCommands, () => host.spotlightCommands())
  on(InvokeChannels.spotlightRank, (query: string) => host.rankSpotlight(query))
  fire(InvokeChannels.spotlightRecord, (id: string) => host.recents.record(id))
  on(InvokeChannels.spotlightInvoke, (id: string) => host.invokeSpotlight(id))

  // ---- plugins -----------------------------------------------------------
  on(InvokeChannels.pluginsList, () => ({ tools: host.plugins.getTools(), plugins: host.plugins.names }))
  on(InvokeChannels.pluginsInvoke, (name: string, args: Record<string, unknown>) =>
    host.plugins.invoke(name, args)
  )

  // ---- remote workspaces ---------------------------------------------------
  on(InvokeChannels.remoteSshConfigHosts, () => loadSshConfigHosts())
  on(InvokeChannels.remoteWslDistros, () => listWslDistros())
  on(InvokeChannels.remoteSaveServer, (server: RemoteServer, secret?: string) => {
    const settings = host.settings.Settings
    const incoming = normalizeRemoteServer(server)
    const existing = (settings.remoteServers ?? []).find((s) => s.id === incoming.id)
    /*
     * The ciphertext never round-trips through the renderer: `secret` undefined
     * keeps the stored blob, `''` clears it, anything else is re-encrypted here.
     * Whatever arrived in `incoming.encryptedSecret` is untrusted and replaced.
     */
    incoming.encryptedSecret = secret === undefined ? (existing?.encryptedSecret ?? '') : (protect(secret) ?? '')
    // An empty MRU from a stale renderer copy must not erase the real history.
    if (!incoming.recentPaths.length && existing?.recentPaths.length) {
      incoming.recentPaths = existing.recentPaths
    }
    const remoteServers = existing
      ? settings.remoteServers.map((s) => (s.id === incoming.id ? incoming : s))
      : [...(settings.remoteServers ?? []), incoming]
    return host.settings.patch({ remoteServers })
  })
  on(InvokeChannels.remoteDeleteServer, (id: string) => {
    const remoteServers = (host.settings.Settings.remoteServers ?? []).filter((s) => s.id !== id)
    return host.settings.patch({ remoteServers })
  })
  on(InvokeChannels.remoteTest, (server: RemoteServer, secret?: string) =>
    host.remote.test(normalizeRemoteServer(server), secret)
  )
  on(InvokeChannels.remoteTrustHostKey, (server: RemoteServer) =>
    host.remote.trustHostKey(normalizeRemoteServer(server))
  )
  on(InvokeChannels.remoteListDir, (serverId: string, path: string) =>
    host.remote.listDir(serverId, path)
  )
  on(InvokeChannels.remoteMkdir, (serverId: string, path: string) =>
    host.remote.mkdir(serverId, path)
  )
  on(InvokeChannels.remoteInstallKey, (server: RemoteServer, secret: string) =>
    host.remote.installKey(normalizeRemoteServer(server), secret)
  )
  on(InvokeChannels.remoteForwardPort, async (payload: {
    workspaceUid: string
    remotePort: number
    localPort?: number
    remoteHost?: string
  }) => {
    const ws = host.workspaces.find((w) => w.uid === payload.workspaceUid)
    if (!ws || (ws.kind !== 'Ssh' && ws.kind !== 'Wsl')) {
      return { ok: false, error: 'The current workspace is not remote.' }
    }
    const server = (host.settings.Settings.remoteServers ?? []).find((s) => s.id === ws.serverId)
    if (!server) return { ok: false, error: 'The server for this workspace was removed.' }
    return host.remote.forwardPort(server, ws.uid, payload)
  })
  on(InvokeChannels.remoteStopForward, (id: string) => host.remote.stopForward(id))
  on(InvokeChannels.remoteForwards, () => host.remote.forwards())
  on(InvokeChannels.remotePickKeyFile, async () => {
    const result = await dialog.showOpenDialog(win(), {
      title: 'Choose private key file',
      defaultPath: join(homedir(), '.ssh'),
      properties: ['openFile']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  // ---- control -----------------------------------------------------------
  on(InvokeChannels.controlStatus, () => {
    const status = host.control.status()
    // The bearer token is shown only to the renderer, which already runs with
    // full app privileges, and never leaves this process except via /token.
    return status
  })
}

// ---------------------------------------------------------------------------
// helpers used by the Host that need no state of their own
// ---------------------------------------------------------------------------

export function imageMimeType(path: string): string {
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.bmp': 'image/bmp',
    '.gif': 'image/gif',
    '.webp': 'image/webp'
  }
  return map[extname(path).toLowerCase()] ?? 'image/png'
}

export function readImageDataUrl(path: string): string | null {
  if (!path || !existsSync(path)) return null
  try {
    return `data:${imageMimeType(path)};base64,${readFileSync(path).toString('base64')}`
  } catch {
    return null
  }
}

export { PANE_DEFAULT_HEIGHT, PANE_DEFAULT_WIDTH, PtyRegistry }