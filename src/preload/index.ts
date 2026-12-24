/**
 * The context bridge.
 *
 * This is the entire surface the renderer gets. Nothing from Node or Electron
 * leaks through: every capability is a named function with a fixed shape, and
 * the AI provider's plaintext API key is deliberately absent (only main can
 * decrypt it).
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { InvokeChannels, PushChannels } from '../shared/protocol'
import type {
  AgentLogEntry,
  AgentStatus,
  AppSettings,
  ConfirmRequest,
  LiveStatusPayload,
  LiveTranscriptEvent,
  PortForward,
  TerminalRuntimeState,
  TokenUsage,
  UpdatePhase,
  UpdateManifest
} from '../shared/types'
import type { TerminalThemeSpec } from '../shared/protocol'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  app: {
    bootstrap: () => ipcRenderer.invoke(InvokeChannels.bootstrap),
    info: () => ipcRenderer.invoke(InvokeChannels.appInfo),
    command: (name: string, payload?: unknown) =>
      ipcRenderer.send(InvokeChannels.rendererCommand, payload ?? name),
    /** Main-process notices the UI has no other channel for — e.g. a browser pane crashing. */
    onToast: (cb: (p: { kind: string; text: string }) => void) => subscribe(PushChannels.toast, cb)
  },
  settings: {
    get: () => ipcRenderer.invoke(InvokeChannels.settingsGet),
    patch: (patch: unknown) => ipcRenderer.invoke(InvokeChannels.settingsPatch, patch),
    setProviders: (providers: unknown) =>
      ipcRenderer.invoke(InvokeChannels.settingsSetProviders, providers),
    addProvider: () => ipcRenderer.invoke(InvokeChannels.settingsAddProvider),
    deleteProvider: (id: string) => ipcRenderer.invoke(InvokeChannels.settingsDeleteProvider, id),
    setTools: (tools: unknown) => ipcRenderer.invoke(InvokeChannels.settingsSetTools, tools),
    addTool: () => ipcRenderer.invoke(InvokeChannels.settingsAddTool),
    deleteTool: (index: number) => ipcRenderer.invoke(InvokeChannels.settingsDeleteTool, index),
    agents: () => ipcRenderer.invoke(InvokeChannels.settingsAgents),
    pickImage: () => ipcRenderer.invoke(InvokeChannels.settingsPickImage),
    pickImageDataUrl: (path: string) =>
      ipcRenderer.invoke(InvokeChannels.settingsPickImageDataUrl, path),
    pickFolder: () => ipcRenderer.invoke(InvokeChannels.settingsPickFolder),
    fetchModels: (providerId: string) => ipcRenderer.invoke(InvokeChannels.modelsFetch, providerId),
    setApiKey: (providerId: string, apiKey: string) =>
      ipcRenderer.invoke(InvokeChannels.setApiKey, { providerId, apiKey }),
    status: () => ipcRenderer.invoke(InvokeChannels.settingsStatus),
    onChange: (cb: (settings: AppSettings) => void) => subscribe(PushChannels.settings, cb)
  },
  keymap: {
    get: () => ipcRenderer.invoke(InvokeChannels.keymapGet) as Promise<Record<string, string>>,
    /** Set a chord, or null to drop back to the factory default. Returns the live map. */
    set: (id: string, combo: string | null) =>
      ipcRenderer.invoke(InvokeChannels.keymapSet, { id, combo }) as Promise<Record<string, string>>,
    reset: () => ipcRenderer.invoke(InvokeChannels.keymapReset) as Promise<Record<string, string>>,
    onChanged: (cb: (map: Record<string, string>) => void) => subscribe(PushChannels.keymap, cb)
  },
  workspaces: {
    load: () => ipcRenderer.invoke(InvokeChannels.workspacesLoad),
    save: (payload: unknown) => ipcRenderer.invoke(InvokeChannels.workspacesSave, payload),
    add: (path: string) => ipcRenderer.invoke(InvokeChannels.workspaceAdd, path),
    addRemote: (payload: { serverId: string; path: string }) =>
      ipcRenderer.invoke(InvokeChannels.workspaceAddRemote, payload),
    remove: (uid: string) => ipcRenderer.invoke(InvokeChannels.workspaceRemove, uid),
    // The renderer is where the user actually switches (rail, carousel,
    // spotlight); without this, main's own selection points at a stale uid
    // and every main-side spawn/layout API answers for the wrong room.
    setSelected: (uid: string) => ipcRenderer.invoke(InvokeChannels.workspaceSetSelected, uid)
  },
  panes: {
    add: (payload: unknown) => ipcRenderer.invoke(InvokeChannels.paneAdd, payload),
    remove: (uid: string) => ipcRenderer.invoke(InvokeChannels.paneRemove, uid),
    setActive: (uid: string) => ipcRenderer.send(InvokeChannels.paneSetActive, uid),
    setFocus: (workspaceUid: string, uid: string | null) =>
      ipcRenderer.send(InvokeChannels.paneSetFocus, workspaceUid, uid)
  },
  terminal: {
    start: (payload: unknown) => ipcRenderer.invoke(InvokeChannels.terminalStart, payload),
write: (uid: string, data: string) =>
      ipcRenderer.invoke(InvokeChannels.terminalWrite, uid, data),
    paste: (uid: string, text: string) =>
      ipcRenderer.invoke(InvokeChannels.terminalPaste, uid, text),
    resize: (uid: string, cols: number, rows: number) =>
      ipcRenderer.invoke(InvokeChannels.terminalResize, uid, cols, rows),
    stop: (uid: string) => ipcRenderer.invoke(InvokeChannels.terminalStop, uid),
    screen: (uid: string) => ipcRenderer.invoke(InvokeChannels.terminalScreen, uid),
    snapshot: (payload: { uid: string; text: string }) =>
      ipcRenderer.send(InvokeChannels.terminalSnapshot, payload),
    cursor: (uid: string, row: number, col: number) =>
      ipcRenderer.send(InvokeChannels.terminalCursor, { uid, row, col }),
    clear: (uid: string) => ipcRenderer.invoke(InvokeChannels.terminalClear, uid),
    foreground: (uid: string) => ipcRenderer.invoke(InvokeChannels.terminalForegroundProcess, uid),
    setTheme: (uid: string, theme: TerminalThemeSpec) =>
      ipcRenderer.send(InvokeChannels.terminalTheme, uid, theme),
    onData: (cb: (p: { uid: string; data: string }) => void) =>
      subscribe(PushChannels.terminalData, cb),
    onExit: (cb: (p: { uid: string; exitCode: number }) => void) =>
      subscribe(PushChannels.terminalExit, cb),
    onState: (cb: (p: TerminalRuntimeState) => void) => subscribe(PushChannels.terminalState, cb)
  },
  browser: {
    open: (payload: { uid: string; url?: string | null }) =>
      ipcRenderer.invoke(InvokeChannels.browserOpen, payload),
    attach: (uid: string, contentsId: number) =>
      ipcRenderer.invoke(InvokeChannels.browserAttach, uid, contentsId),
    navigate: (uid: string, url: string) =>
      ipcRenderer.invoke(InvokeChannels.browserNavigate, uid, url),
    read: (uid: string) => ipcRenderer.invoke(InvokeChannels.browserRead, uid),
    script: (uid: string, script: string) =>
      ipcRenderer.invoke(InvokeChannels.browserScript, uid, script),
    close: (uid: string) => ipcRenderer.invoke(InvokeChannels.browserClose, uid),
    devtools: (uid: string, open: boolean) =>
      ipcRenderer.invoke(InvokeChannels.browserDevtools, uid, open),
    reload: (uid: string) => ipcRenderer.invoke(InvokeChannels.browserReload, uid),
    back: (uid: string) => ipcRenderer.invoke(InvokeChannels.browserBack, uid),
    forward: (uid: string) => ipcRenderer.invoke(InvokeChannels.browserForward, uid),
    zoom: (uid: string, delta: number) => ipcRenderer.invoke(InvokeChannels.browserZoom, uid, delta),
    find: (uid: string, query: string, forward: boolean) =>
      ipcRenderer.invoke(InvokeChannels.browserFind, uid, query, forward),
    onNav: (cb: (p: { uid: string; url: string; title: string; loading: boolean }) => void) =>
      subscribe(PushChannels.browserNav, cb),
    onFindResult: (cb: (p: { uid: string; matches: number; active: number }) => void) =>
      subscribe(PushChannels.browserFind, cb)
  },
  agent: {
    submit: (prompt: string) => ipcRenderer.invoke(InvokeChannels.agentSubmit, prompt),
    cancel: () => ipcRenderer.invoke(InvokeChannels.agentCancel),
    invokeTool: (name: string, args: Record<string, unknown>) =>
      ipcRenderer.invoke(InvokeChannels.agentInvokeTool, name, args),
    getState: () => ipcRenderer.invoke(InvokeChannels.agentStateGet),
    setState: (state: unknown) => ipcRenderer.invoke(InvokeChannels.agentStateSet, state),
    onLog: (cb: (entries: AgentLogEntry[]) => void) => subscribe(PushChannels.agentLog, cb),
    onStatus: (cb: (status: AgentStatus) => void) => subscribe(PushChannels.agentStatus, cb),
    onUsage: (cb: (usage: TokenUsage) => void) => subscribe(PushChannels.agentUsage, cb),
    onStep: (cb: (step: { index: number; total: number; tool: string; result: string }) => void) =>
      subscribe(PushChannels.agentStep, cb)
  },
  confirm: {
    answer: (requestId: number, answer: boolean) =>
      ipcRenderer.send(InvokeChannels.confirmAnswer, { requestId, answer }),
    onRequest: (cb: (req: ConfirmRequest) => void) => subscribe(PushChannels.confirmRequest, cb),
    onResolved: (cb: (answer: { requestId: number; answer: boolean }) => void) =>
      subscribe(PushChannels.confirmResolved, cb),
    message: (payload: { title: string; body: string; kind?: 'info' | 'warn' | 'error' }) =>
      ipcRenderer.invoke(InvokeChannels.dialogMessage, payload)
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke(InvokeChannels.openExternal, url),
    writeClipboard: (payload: string | { text: string; html?: string }) =>
      ipcRenderer.invoke(InvokeChannels.clipboardWrite, payload),
    readClipboard: () => ipcRenderer.invoke(InvokeChannels.clipboardRead),
    getPathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    },
    toggleDictation: () => ipcRenderer.invoke(InvokeChannels.speechToggle),
    sttSetApiKey: (providerId: string, apiKey: string) =>
      ipcRenderer.invoke(InvokeChannels.sttSetApiKey, { providerId, apiKey }),
    sttFetchModels: (providerId: string) =>
      ipcRenderer.invoke(InvokeChannels.sttFetchModels, providerId),
    sttTranscribe: (wavBase64: string, providerId?: string) =>
      ipcRenderer.invoke(InvokeChannels.sttTranscribe, { wavBase64, providerId }),
    onSpeech: (
      cb: (p: { kind: 'partial' | 'final' | 'state'; text?: string; state?: string; message?: string }) => void
    ) => {
      const offs = [
        subscribe(PushChannels.speechPartial, (p: { text?: string }) => cb({ kind: 'partial', text: p.text })),
        subscribe(PushChannels.speechFinal, (p: { text?: string }) => cb({ kind: 'final', text: p.text })),
        subscribe(PushChannels.speechState, (p: { state?: string; message?: string }) =>
          cb({ kind: 'state', state: p.state, message: p.message })
        )
      ]
      return () => offs.forEach((off) => off())
    }
  },
  live: {
    setApiKey: (
      payload:
        | { scope: 'native'; providerId: string; apiKey: string }
        | { scope: 'chained-brain'; apiKey: string }
        | { scope: 'chained-tts'; apiKey: string }
    ) => ipcRenderer.invoke(InvokeChannels.liveSetApiKey, payload),
    fetchModels: (payload: { scope: 'native'; providerId: string } | { scope: 'chained-brain' }) =>
      ipcRenderer.invoke(InvokeChannels.liveFetchModels, payload),
    start: () => ipcRenderer.invoke(InvokeChannels.liveStart),
    stop: () => ipcRenderer.invoke(InvokeChannels.liveStop),
    sendAudio: (pcm16Base64: string) => ipcRenderer.send(InvokeChannels.liveSendAudio, pcm16Base64),
    sendText: (text: string) => ipcRenderer.invoke(InvokeChannels.liveSendText, text),
    interrupt: () => ipcRenderer.invoke(InvokeChannels.liveInterrupt),
    chainedAudioTurn: (wavBase64: string) =>
      ipcRenderer.invoke(InvokeChannels.liveChainedAudioTurn, wavBase64),
    chainedTextTurn: (text: string) =>
      ipcRenderer.invoke(InvokeChannels.liveChainedTextTurn, text),
    playbackEnded: () => ipcRenderer.send(InvokeChannels.livePlaybackEnded),
    status: () => ipcRenderer.invoke(InvokeChannels.liveStatus) as Promise<LiveStatusPayload>,
    testTts: (text?: string) => ipcRenderer.invoke(InvokeChannels.liveTestTts, text),
    testBrain: () => ipcRenderer.invoke(InvokeChannels.liveTestBrain),
    fetchTtsModels: () => ipcRenderer.invoke(InvokeChannels.liveFetchTtsModels),
    fetchTtsVoices: () => ipcRenderer.invoke(InvokeChannels.liveFetchTtsVoices),
    onState: (cb: (payload: LiveStatusPayload) => void) => subscribe(PushChannels.liveState, cb),
    onAudioOut: (
      cb: (payload: { format: 'pcm24k' | 'encoded'; audioBase64: string; mimeType?: string }) => void
    ) => subscribe(PushChannels.liveAudioOut, cb),
    onTtsSpeak: (cb: (payload: { text: string; rate: number; voiceName?: string }) => void) =>
      subscribe(PushChannels.liveTtsSpeak, cb),
    onInterruptPlayback: (cb: () => void) => subscribe(PushChannels.liveInterruptPlayback, cb),
    onTranscript: (cb: (entry: LiveTranscriptEvent) => void) =>
      subscribe(PushChannels.liveTranscript, cb)
  },
  update: {
    check: () => ipcRenderer.invoke(InvokeChannels.updateCheck),
    install: () => ipcRenderer.invoke(InvokeChannels.updateInstall),
    cancel: () => ipcRenderer.invoke(InvokeChannels.updateCancel),
    onStatus: (cb: (status: string) => void) => subscribe(PushChannels.updateStatus, cb),
    onPhase: (cb: (phase: UpdatePhase) => void) => subscribe(PushChannels.updatePhase, cb),
    onProgress: (cb: (fraction: number) => void) => subscribe('update:progress', cb),
    onAvailable: (cb: (manifest: UpdateManifest) => void) => subscribe('update:available', cb)
  },
  win: {
    minimize: () => ipcRenderer.send(InvokeChannels.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(InvokeChannels.windowToggleMaximize),
    toggleFullscreen: () => ipcRenderer.send(InvokeChannels.windowToggleFullscreen),
    close: () => ipcRenderer.send(InvokeChannels.windowClose),
    state: () => ipcRenderer.invoke(InvokeChannels.windowState),
    onState: (cb: (state: { maximized: boolean; fullScreen: boolean }) => void) =>
      subscribe(InvokeChannels.windowState, cb),
    /** Dev affordance: opens UI surfaces named by `PANO_CAPTURE_SHOW`. */
    onCaptureShow: (cb: (targets: string[]) => void) =>
      subscribe('capture:show', cb)
  },
  spotlight: {
    commands: () => ipcRenderer.invoke(InvokeChannels.spotlightCommands),
    rank: (query: string) => ipcRenderer.invoke(InvokeChannels.spotlightRank, query),
    record: (id: string) => ipcRenderer.send(InvokeChannels.spotlightRecord, id),
    invoke: (id: string) => ipcRenderer.invoke(InvokeChannels.spotlightInvoke, id),
    /*
     * `name`/`command`/`reason` carry the `tool-missing` payload; `route` carries
     * a notification-click route. Optional because one channel serves every
     * command and most of them do not need them; the renderer narrows with
     * defaults at the point of use.
     */
    onCommand: (cb: (payload: string | {
      kind: string
      uid?: string
      visible?: boolean
      name?: string
      command?: string
      reason?: string
      route?: { kind: string; workspaceUid?: string; paneUid?: string }
    }) => void) => subscribe(PushChannels.command, cb)
  },
  plugins: {
    list: () => ipcRenderer.invoke(InvokeChannels.pluginsList),
    invoke: (name: string, args: Record<string, unknown>) =>
      ipcRenderer.invoke(InvokeChannels.pluginsInvoke, name, args)
  },
  remote: {
    sshConfigHosts: () => ipcRenderer.invoke(InvokeChannels.remoteSshConfigHosts),
    wslDistros: () => ipcRenderer.invoke(InvokeChannels.remoteWslDistros),
    saveServer: (server: unknown, secret?: string) =>
      ipcRenderer.invoke(InvokeChannels.remoteSaveServer, server, secret),
    deleteServer: (id: string) => ipcRenderer.invoke(InvokeChannels.remoteDeleteServer, id),
    test: (server: unknown, secret?: string) =>
      ipcRenderer.invoke(InvokeChannels.remoteTest, server, secret),
    trustHostKey: (server: unknown) =>
      ipcRenderer.invoke(InvokeChannels.remoteTrustHostKey, server),
    listDir: (serverId: string, path: string) =>
      ipcRenderer.invoke(InvokeChannels.remoteListDir, serverId, path),
    mkdir: (serverId: string, path: string) =>
      ipcRenderer.invoke(InvokeChannels.remoteMkdir, serverId, path),
    installKey: (server: unknown, secret: string) =>
      ipcRenderer.invoke(InvokeChannels.remoteInstallKey, server, secret),
    forwardPort: (payload: unknown) =>
      ipcRenderer.invoke(InvokeChannels.remoteForwardPort, payload),
    stopForward: (id: string) => ipcRenderer.invoke(InvokeChannels.remoteStopForward, id),
    forwards: () => ipcRenderer.invoke(InvokeChannels.remoteForwards),
    pickKeyFile: () => ipcRenderer.invoke(InvokeChannels.remotePickKeyFile),
    onForwards: (cb: (list: PortForward[]) => void) => subscribe(PushChannels.remoteForwards, cb)
  },
  control: {
    status: () => ipcRenderer.invoke(InvokeChannels.controlStatus),
    onEvent: (cb: (payload: unknown) => void) => subscribe(PushChannels.control, cb)
  },
  os: {
    platform: process.platform
  }
}

contextBridge.exposeInMainWorld('pano', api)

export type PanoBridge = typeof api