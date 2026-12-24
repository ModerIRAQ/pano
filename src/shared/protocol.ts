/**
 * The typed IPC contract. One channel name per operation, one payload shape per
 * channel. The preload bridge exposes these as a single `window.pano` object;
 * nothing else crosses the context bridge.
 */
import type { AgentEntry } from './agents'
import type {
  AgentLogEntry,
  AgentStatus,
  AiMessage,
  AiProvider,
  AppSettings,
  ConfirmRequest,
  ConfirmResponse,
  PaneRecord,
  PluginInvocationResult,
  PluginTool,
  PortForward,
  RemoteListing,
  RemoteServer,
  RemoteTestResult,
  SpotlightCommand,
  SpotlightRow,
  SshConfigHost,
  TerminalRuntimeState,
  TokenUsage,
  ToolDefinition,
  UpdateManifest,
  UpdatePhase,
  UpdateResult,
  WorkspaceRecord
} from './types'

export interface StartTerminalPayload {
  uid: string
  shellPreference?: string | null
  workingDirectory?: string | null
  startupCommand?: string | null
  closeOnExit?: boolean
  /**
   * The renderer's measured grid. The PTY has to spawn at this size: a TUI
   * that lays out for a different width wraps every long line, and its own
   * cursor arithmetic then erases the wrong rows (leftover settings panels,
   * interleaved text). Optional for callers that have no renderer attached.
   */
  cols?: number
  rows?: number
  /**
   * The palette the renderer is painting. Main answers OSC 4/10/11/12 from
   * this rather than from xterm's colours, whose background is transparent.
   */
  theme?: TerminalThemeSpec | null
}

/** What `run_command`/`type_in_terminal` need from the pane registry. */
export interface PaneHandle {
  kind: 'Terminal' | 'Browser' | 'Pane'
  nickname: string
  uid: string
  workspaceUid: string
  url?: string
  shellName?: string
  foregroundProcessName?: string
  isRunning?: boolean
  isActive?: boolean
}

export interface ToolOutcome {
  ok: boolean
  result: string
}

export interface ConfirmAnswer {
  requestId: number
  answer: ConfirmResponse
}

export interface AgentStateSnapshot {
  conversations: Record<string, AiMessage[]>
  scrollback: Record<string, string>
}

export interface TerminalThemeSpec {
  background: string
  foreground: string
  cursor: string
  cursorAccent: string
  selectionBackground: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

/** Channels the main process pushes to the renderer. */
export const PushChannels = {
  terminalData: 'pty:data',
  terminalExit: 'pty:exit',
  terminalState: 'pty:state',
  browserNav: 'browser:nav',
  browserFind: 'browser:findResult',
  agentStatus: 'agent:status',
  agentLog: 'agent:log',
  agentUsage: 'agent:usage',
  agentStep: 'agent:step',
  settings: 'settings:changed',
  keymap: 'keymap:changed',
  updateStatus: 'update:status',
  updatePhase: 'update:phase',
  confirmRequest: 'confirm:request',
  confirmResolved: 'confirm:resolved',
  control: 'control:event',
  command: 'app:command',
  toast: 'app:toast',
  speechPartial: 'speech:partial',
  speechFinal: 'speech:final',
  speechState: 'speech:state',
  remoteForwards: 'remote:forwards',
  liveState: 'live:state',
  liveAudioOut: 'live:audioOut',
  liveTtsSpeak: 'live:ttsSpeak',
  liveInterruptPlayback: 'live:interruptPlayback',
  liveTranscript: 'live:transcript'
} as const

/** Renderer -> main request channels. */
export const InvokeChannels = {
  bootstrap: 'app:bootstrap',
  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',
  keymapGet: 'keymap:get',
  keymapSet: 'keymap:set',
  keymapReset: 'keymap:reset',
  settingsSetProviders: 'settings:setProviders',
  settingsAddProvider: 'settings:addProvider',
  settingsDeleteProvider: 'settings:deleteProvider',
  settingsSetTools: 'settings:setTools',
  settingsAddTool: 'settings:addTool',
  settingsDeleteTool: 'settings:deleteTool',
  settingsAgents: 'settings:agents',
  settingsPickImage: 'settings:pickImage',
  settingsPickImageDataUrl: 'settings:pickImageDataUrl',
  settingsPickFolder: 'settings:pickFolder',
  settingsStatus: 'settings:status',
  modelsFetch: 'settings:fetchModels',
  setApiKey: 'settings:setApiKey',

  workspacesLoad: 'ws:load',
  workspacesSave: 'ws:save',
  workspaceAdd: 'ws:add',
  workspaceAddRemote: 'ws:addRemote',
  workspaceRemove: 'ws:remove',
  /** The renderer's own switch, so main's selected workspace answers truthfully. */
  workspaceSetSelected: 'ws:setSelected',
  paneAdd: 'pane:add',
  paneRemove: 'pane:remove',
  paneSetActive: 'pane:setActive',
  paneSetFocus: 'pane:setFocus',

  terminalStart: 'pty:start',
  terminalWrite: 'pty:write',
  terminalPaste: 'pty:paste',
  terminalResize: 'pty:resize',
  terminalStop: 'pty:stop',
  terminalScreen: 'pty:screen',
  terminalSnapshot: 'pty:snapshot',
terminalCursor: 'pty:cursor',
  terminalClear: 'pty:clear',
  terminalForegroundProcess: 'pty:foreground',
  terminalTheme: 'pty:theme',

  browserOpen: 'browser:open',
  browserAttach: 'browser:attach',
  browserNavigate: 'browser:navigate',
  browserRead: 'browser:read',
  browserScript: 'browser:script',
  browserClose: 'browser:close',
  browserDevtools: 'browser:devtools',
  browserReload: 'browser:reload',
  browserBack: 'browser:back',
  browserForward: 'browser:forward',
  browserZoom: 'browser:zoom',
  browserFind: 'browser:find',

  agentSubmit: 'agent:submit',
  agentCancel: 'agent:cancel',
  agentInvokeTool: 'agent:invokeTool',
  agentStateGet: 'agent:stateGet',
  agentStateSet: 'agent:stateSet',

  confirmAnswer: 'confirm:answer',
  dialogMessage: 'dialog:message',
  openExternal: 'shell:openExternal',
  clipboardWrite: 'clipboard:write',
  clipboardRead: 'clipboard:read',
  speechToggle: 'speech:toggle',
  sttFetchModels: 'stt:fetchModels',
  sttSetApiKey: 'stt:setApiKey',
  sttTranscribe: 'stt:transcribe',

  liveFetchModels: 'live:fetchModels',
  liveSetApiKey: 'live:setApiKey',
  liveStart: 'live:start',
  liveStop: 'live:stop',
  liveSendAudio: 'live:sendAudio',
  liveSendText: 'live:sendText',
  liveInterrupt: 'live:interrupt',
  liveChainedAudioTurn: 'live:chainedAudioTurn',
  liveChainedTextTurn: 'live:chainedTextTurn',
  livePlaybackEnded: 'live:playbackEnded',
  liveTestTts: 'live:testTts',
  liveTestBrain: 'live:testBrain',
  liveFetchTtsModels: 'live:fetchTtsModels',
  liveFetchTtsVoices: 'live:fetchTtsVoices',
  liveStatus: 'live:status',

  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateCancel: 'update:cancel',

  windowMinimize: 'win:minimize',
  windowToggleMaximize: 'win:toggleMaximize',
  windowToggleFullscreen: 'win:toggleFullscreen',
  windowClose: 'win:close',
  windowState: 'win:state',

  spotlightCommands: 'spotlight:commands',
  spotlightRank: 'spotlight:rank',
  spotlightRecord: 'spotlight:record',
  spotlightInvoke: 'spotlight:invoke',

  pluginsList: 'plugins:list',
  pluginsInvoke: 'plugins:invoke',

  remoteSshConfigHosts: 'remote:sshConfigHosts',
  remoteWslDistros: 'remote:wslDistros',
  remoteSaveServer: 'remote:saveServer',
  remoteDeleteServer: 'remote:deleteServer',
  remoteTest: 'remote:test',
  remoteTrustHostKey: 'remote:trustHostKey',
  remoteListDir: 'remote:listDir',
  remoteMkdir: 'remote:mkdir',
  remoteInstallKey: 'remote:installKey',
  remoteForwardPort: 'remote:forwardPort',
  remoteStopForward: 'remote:stopForward',
  /** The fetch channel must differ from PushChannels.remoteForwards — the two directions never share a name. */
  remoteForwards: 'remote:forwards:list',
  remotePickKeyFile: 'remote:pickKeyFile',

controlStatus: 'control:status',
  appInfo: 'app:info',
  /** Renderer -> main UI command. Distinct from `PushChannels.command`, which
   *  travels main -> renderer, so the two directions are never confused. */
  rendererCommand: 'app:rendererCommand'
} as const

export type PanoInvoke = {
  app: {
    bootstrap(): Promise<BootstrapPayload>
    info(): Promise<AppInfo>
    command(name: string, payload?: unknown): void
  }
  settings: {
    get(): Promise<AppSettings>
    patch(patch: Partial<AppSettings>): Promise<AppSettings>
    setProviders(providers: AiProvider[]): Promise<AppSettings>
    addProvider(): Promise<{ settings: AppSettings; provider: AiProvider | null }>
    deleteProvider(id: string): Promise<AppSettings>
    setTools(tools: ToolDefinition[]): Promise<AppSettings>
    addTool(): Promise<AppSettings>
    deleteTool(index: number): Promise<AppSettings>
    /** Configured tools plus the catalog, each with live PATH detection. */
    agents(): Promise<AgentEntry[]>
    pickImage(): Promise<{ path: string; dataUrl: string | null } | null>
    pickImageDataUrl(path: string): Promise<string | null>
    pickFolder(): Promise<string | null>
    /** The catalogue plus the reason it is empty, when it could not be loaded. */
    fetchModels(providerId: string): Promise<{ models: string[]; error: string | null }>
    /** The only path for the plaintext key; main encrypts it with the OS keystore. */
    setApiKey(providerId: string, apiKey: string): Promise<AppSettings>
    /** The updater's current human-readable status line. */
    status(): Promise<string>
  }
  workspaces: {
    load(): Promise<{ workspaces: WorkspaceRecord[]; panes: PaneRecord[] }>
    save(payload: { workspaces: WorkspaceRecord[]; panes: PaneRecord[] }): Promise<void>
    add(path: string): Promise<WorkspaceRecord | null>
    addRemote(payload: { serverId: string; path: string }): Promise<WorkspaceRecord | null>
    remove(uid: string): Promise<void>
  }
  remote: {
    sshConfigHosts(): Promise<SshConfigHost[]>
    wslDistros(): Promise<string[]>
    /**
     * Upsert by id.
     *
     * `secret`: `undefined` keeps the stored secret, `''` clears it, a string
     * replaces it. The renderer never sends `encryptedSecret` back — main owns
     * the ciphertext.
     */
    saveServer(server: RemoteServer, secret?: string): Promise<AppSettings>
    deleteServer(id: string): Promise<AppSettings>
    test(server: RemoteServer, secret?: string): Promise<RemoteTestResult>
    trustHostKey(server: RemoteServer): Promise<boolean>
    listDir(serverId: string, path: string): Promise<RemoteListing>
    mkdir(serverId: string, path: string): Promise<ToolOutcome>
    installKey(server: RemoteServer, secret: string): Promise<ToolOutcome & { keyPath?: string }>
    forwardPort(payload: {
      workspaceUid: string
      remotePort: number
      localPort?: number
      remoteHost?: string
    }): Promise<{ ok: boolean; forward?: PortForward; error?: string }>
    stopForward(id: string): Promise<void>
    forwards(): Promise<PortForward[]>
    /** File picker for a private key; default path ~/.ssh. null = cancelled. */
    pickKeyFile(): Promise<string | null>
    /** Subscribe to forward-list changes; returns the unsubscribe. */
    onForwards(cb: (list: PortForward[]) => void): () => void
  }
  panes: {
    add(payload: {
      kind: 'Terminal' | 'Browser'
      shellPreference?: string | null
      url?: string | null
      toolName?: string | null
    }): Promise<PaneRecord | null>
    remove(uid: string): Promise<void>
    setActive(uid: string): void
    /** Report the UI's resulting focus state, not a toggle. `null` restores the grid. */
    setFocus(workspaceUid: string, uid: string | null): void
  }
  terminal: {
    start(payload: StartTerminalPayload): Promise<ToolOutcome>
    write(uid: string, data: string): Promise<void>
    /** Paste; may ask the user to confirm when the text spans several lines. */
    paste(uid: string, text: string): Promise<boolean>
    resize(uid: string, cols: number, rows: number): Promise<void>
    stop(uid: string): Promise<void>
    screen(uid: string): Promise<string>
    snapshot(payload: { uid: string; text: string }): void
    cursor(uid: string, row: number, col: number): void
    clear(uid: string): Promise<void>
    foregroundProcess(uid: string): Promise<string>
    /** Keep main's capability replies in step with a live theme change. */
    setTheme(uid: string, theme: TerminalThemeSpec): void
  }
browser: {
    open(payload: { uid: string; url?: string | null }): Promise<ToolOutcome>
    /**
     * Hand main the `WebContents` id the renderer element created. Every
     * browser capability resolves through this handle, so nothing works until
     * the element reports in.
     */
    attach(uid: string, contentsId: number): Promise<void>
    navigate(uid: string, url: string): Promise<void>
    read(uid: string): Promise<string>
    script(uid: string, script: string): Promise<string>
    close(uid: string): Promise<void>
    zoom(uid: string, delta: number): Promise<number>
    find(uid: string, query: string, forward: boolean): Promise<{ matches: number; active: number } | null>
    devtools(uid: string, open: boolean): Promise<void>
    reload(uid: string): Promise<void>
    back(uid: string): Promise<void>
    forward(uid: string): Promise<void>
  }
  agent: {
    submit(prompt: string): Promise<ToolOutcome>
    cancel(): Promise<void>
    invokeTool(name: string, args: Record<string, unknown>): Promise<string>
    getState(): Promise<AgentStateSnapshot>
    setState(state: AgentStateSnapshot): Promise<void>
    onLog(cb: (entries: AgentLogEntry[]) => void): () => void
    onStatus(cb: (status: AgentStatus) => void): () => void
    onUsage(cb: (usage: TokenUsage) => void): () => void
    onStep(cb: (step: { index: number; total: number; tool: string; result: string }) => void): () => void
  }
  confirm: {
    answer(answer: ConfirmAnswer): void
    onRequest(cb: (req: ConfirmRequest) => void): () => void
    onResolved(cb: (answer: ConfirmAnswer) => void): () => void
    message(payload: { title: string; body: string; kind?: 'info' | 'warn' | 'error' }): Promise<void>
  }
  shell: {
    openExternal(url: string): Promise<void>
    /**
   * Writes plain text, and optionally a rich-text flavour alongside it.
   *
   * `html` is written as the real Windows `CF_HTML` clipboard flavour rather than
   * as markup in the text field: pasting a coloured terminal selection into an
   * editor should give coloured text, not the literal `<span style="...">`
   * source. The text flavour is always written too, so consumers that ignore
   * HTML — most terminals, `git commit` bodies — still get clean plain text.
   */
  writeClipboard(payload: string | { text: string; html?: string }): Promise<void>
    readClipboard(): Promise<string>
    toggleDictation(): Promise<{ isListening: boolean; supported: boolean }>
    onSpeech(cb: (p: { kind: 'partial' | 'final' | 'state'; text?: string; state?: string; message?: string }) => void): () => void
  }
  update: {
    check(): Promise<UpdateManifest | null>
    install(): Promise<UpdateResult>
    cancel(): void
    onStatus(cb: (status: string) => void): () => void
    onPhase(cb: (phase: UpdatePhase) => void): () => void
  }
  win: {
    minimize(): void
    toggleMaximize(): void
    toggleFullscreen(): void
    close(): void
    state(): Promise<{ maximized: boolean; fullScreen: boolean }>
    onState(cb: (state: { maximized: boolean; fullScreen: boolean }) => void): () => void
  }
  spotlight: {
    commands(): Promise<SpotlightCommand[]>
    rank(query: string): Promise<SpotlightRow[]>
    record(id: string): void
    invoke(id: string): Promise<{ ok: boolean; message: string }>
  }
  plugins: {
    list(): Promise<{ tools: PluginTool[]; plugins: string[] }>
    invoke(name: string, args: Record<string, unknown>): Promise<PluginInvocationResult>
  }
  control: {
    status(): Promise<{ running: boolean; port: number; token: string; baseUrl: string }>
    onEvent(cb: (payload: unknown) => void): () => void
  }
  terminalPush: {
    onData(cb: (p: { uid: string; data: string }) => void): () => void
    onExit(cb: (p: { uid: string; exitCode: number }) => void): () => void
    onState(cb: (p: TerminalRuntimeState) => void): () => void
  }
  browserPush: {
    onNav(cb: (p: { uid: string; url: string; title: string; loading: boolean }) => void): () => void
    onFindResult(cb: (p: { uid: string; matches: number; active: number }) => void): () => void
  }
}

export interface AppInfo {
  version: string
  platform: string
  isPackaged: boolean
  userDataPath: string
  statePath: string
  dbPath: string
  dev: boolean
  /**
   * True when the OS draws `titleBarOverlay` caption buttons (Windows 11+). False on
   * Windows 10, where the overlay is accepted and ignored, so the renderer draws its
   * own window buttons instead.
   */
  nativeCaption: boolean
}

export interface BootstrapPayload {
  settings: AppSettings
  workspaces: WorkspaceRecord[]
  panes: PaneRecord[]
  terminals: TerminalRuntimeState[]
  appInfo: AppInfo
  control: { running: boolean; port: number; baseUrl: string }
  plugins: { tools: PluginTool[]; plugins: string[] }
  terminalThemes: { id: string; name: string }[]
  fonts: string[]
  backgroundDataUrl: string | null
  /** True when the OS paints a real Windows 11 material behind the window. */
  systemBackdrop: boolean
}