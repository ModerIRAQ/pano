/**
 * Domain model shared by the main process, the preload bridge and the renderer.
 *
 * Field names and defaults mirror the Avalonia `Models/AppSettings.cs`,
 * `Models/AiProvider.cs`, `Models/ToolDefinition.cs` and the SQLite schema in
 * `Services/DatabaseService.cs` one-for-one, so persisted data is portable
 * between the two implementations.
 */

export type AiProviderType = 'openrouter'

export interface AiProvider {
  id: string
  name: string
  providerType: AiProviderType
  baseUrl: string
  model: string
  isEnabled: boolean
  /** Base64 DPAPI ciphertext. Never send the plaintext across IPC. */
  encryptedApiKey: string
  /** Runtime only — never persisted. */
  models?: string[]
}

// ---------------------------------------------------------------------------
// Voice & External STT
// ---------------------------------------------------------------------------

export type ExternalSttPreset = 'openrouter' | 'openai' | 'groq' | 'google' | 'custom'
export type ExternalSttTransport = 'chat-audio' | 'transcriptions'

export interface ExternalSttProvider {
  id: string
  name: string
  preset: ExternalSttPreset
  baseUrl: string
  model: string
  /** `chat-audio` uses `/chat/completions` with `input_audio` (OpenRouter); `transcriptions` uses `/audio/transcriptions` (OpenAI/Groq). */
  transport: ExternalSttTransport
  /** Base64 DPAPI ciphertext. Never send the plaintext across IPC. */
  encryptedApiKey: string
  /** Runtime only — never persisted. */
  models?: string[]
}

export interface VoiceSettings {
  sttMode: 'windows' | 'external'
  activeExternalSttProviderId: string
  externalSttProviders: ExternalSttProvider[]
}

// ---------------------------------------------------------------------------
// Live Mode (Native full-duplex + Chained STT -> Brain -> TTS)
// ---------------------------------------------------------------------------

export type LiveNativeProviderType = 'google'

export interface LiveNativeProvider {
  id: string
  name: string
  providerType: LiveNativeProviderType
  model: string
  voiceName: string
  /** Base64 DPAPI ciphertext. Never send the plaintext across IPC. */
  encryptedApiKey: string
  /** Runtime only — never persisted. */
  models?: string[]
}

export type LiveChainedSttSource = 'voice-setting' | 'windows' | 'external'
export type LiveChainedBrainSource = 'active-ai' | 'custom'
export type LiveChainedTtsSource = 'browser' | 'openai-compat' | 'elevenlabs'

export interface LiveChainedConfig {
  sttSource: LiveChainedSttSource
  /** External STT provider id when `sttSource === 'external'`. */
  sttProviderId: string
  /** Milliseconds of silence after speech before ending a turn in Chained mode. */
  vadSilenceMs: number
  brainSource: LiveChainedBrainSource
  /** Specific provider id from `settings.aiProviders` when `brainSource === 'active-ai'`. */
  brainProviderId?: string
  /** Optional faster model override when reusing a Text AI provider. */
  brainModelOverride?: string
  brainBaseUrl: string
  brainModel: string
  brainEncryptedApiKey: string
  /** Runtime only — never persisted. */
  brainModels?: string[]
  ttsSource: LiveChainedTtsSource
  /** Selected `SpeechSynthesisVoice.name` when `ttsSource === 'browser'`. */
  ttsBrowserVoice?: string
  ttsBaseUrl: string
  ttsModel: string
  ttsVoice: string
  ttsEncryptedApiKey: string
  ttsRate: number
}

export interface LiveModeSettings {
  mode: 'native' | 'chained'
  activeNativeProviderId: string
  nativeProviders: LiveNativeProvider[]
  chained: LiveChainedConfig
  bargeIn: boolean
  customInstructions: string
}

export type LiveSessionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'listening'
  | 'working'
  | 'talking'
  | 'error'

export interface LiveStatusPayload {
  state: LiveSessionState
  mode: 'native' | 'chained'
  detail?: string
  toolName?: string
  error?: string
}

export interface LiveTranscriptEvent {
  role: 'user' | 'assistant' | 'tool'
  text: string
  isFinal: boolean
  timestamp: number
}

export interface ToolDefinition {
  name: string
  command: string
  workingDirectory: string
  shell: string
  /** Dedicated pane: run the command with no shell prompt, close on success. */
  launchDirectly: boolean
}

// ---------------------------------------------------------------------------
// Remote workspaces (SSH + WSL)
// ---------------------------------------------------------------------------

export type WorkspaceKind = 'Local' | 'Ssh' | 'Wsl'

export type RemoteAuthMethod = 'agent' | 'key' | 'password'

export interface RemoteServer {
  id: string
  kind: 'Ssh' | 'Wsl'
  /** Display name shown in the UI. */
  name: string
  /** Hostname/IP — or the ssh-config alias when `sshConfigAlias` is set. */
  host: string
  port: number
  username: string
  authMethod: RemoteAuthMethod
  /** Private key path; may start with `~`. */
  keyPath: string
  /**
   * DPAPI ciphertext (base64) of the password or key passphrase; `''` when
   * none. Never holds plaintext.
   */
  encryptedSecret: string
  /**
   * Non-empty => this server came from `~/.ssh/config`; `ssh.exe` is invoked
   * with just the alias and the config file owns host/user/port/key/jump.
   */
  sshConfigAlias: string
  /** ProxyJump spec, e.g. `user@bastion:22`; `''` = none. */
  jumpHost: string
  /** `''` = auto (`$SHELL -l`); else `bash`/`zsh`/`fish`/any remote shell path. */
  shell: string
  /** Run before the shell/tool, e.g. `source venv/bin/activate`. */
  startupCommand: string
  /** ServerAliveInterval; 0 = off. */
  keepAliveSeconds: number
  forwardAgent: boolean
  defaultPath: string
  /** `KEY=VAL` per line. */
  env: string
  /** Most-recently-used remote paths, most recent first, max 10. */
  recentPaths: string[]
  /** WSL only: the distribution name from `wsl.exe -l -q`. */
  distro: string
}

/** One literal `Host` entry from `~/.ssh/config`. */
export interface SshConfigHost {
  alias: string
  hostName: string
  user: string
  port: number
  identityFile: string
  proxyJump: string
}

export type RemoteErrorCode =
  | 'dns'
  | 'refused'
  | 'timeout'
  | 'auth'
  | 'hostkey-unknown'
  | 'hostkey-mismatch'
  | 'no-ssh-client'
  | 'other'

export interface RemoteTestResult {
  ok: boolean
  error?: { code: RemoteErrorCode; message: string }
  /** Present for `hostkey-unknown` / `hostkey-mismatch`. */
  hostKey?: { keyType: string; fingerprint: string }
  info?: { os: string; shell: string; home: string }
}

export interface RemoteDirEntry {
  name: string
  isDir: boolean
}

export interface RemoteListing {
  ok: boolean
  /** Absolute, resolved remote path. */
  path: string
  entries: RemoteDirEntry[]
  error?: string
}

/**
 * One live local→remote port forward owned by a workspace. For Wsl there is no
 * listener at all (WSL2 forwards localhost itself); the record just marks the
 * mapping so the UI can open and stop it.
 */
export interface PortForward {
  id: string
  workspaceUid: string
  serverId: string
  remoteHost: string
  remotePort: number
  localPort: number
}

export interface WorkspaceSeedSetting {
  /** Panes the empty-workspace card opens per tool launch in this workspace. */
  seedToolCount: number
}

export interface AppSettings {
  alwaysOnTop: boolean
  autoHideTitleBar: boolean
  backgroundOpacity: number
  toolOpacity: number
  toolCornerRadius: number
  gridPadding: number
  gridGap: number
  backgroundImagePath: string
  aiProviders: AiProvider[]
  tools: ToolDefinition[]
  seededTools: string[]
  /**
   * Show every agent in the workspace card and Spotlight, including ones that
   * are not installed or not on PATH. Settings always lists configured tools.
   */
  showUndetectedAgents: boolean
  toolCommandDefaultsMigrated: boolean
  confirmDestructiveCommands: boolean
  allowBrowserScripts: boolean
  copyWithFormatting: boolean
  copyOnSelect: boolean
  confirmMultilinePaste: boolean
  persistTerminalScrollback: boolean
  autoCheckUpdates: boolean
  /**
   * Panes opened per tool launch from the empty-workspace card. New workspaces
   * start empty; this is a click-time count, not an auto-open list.
   */
  seedWorkspaceToolCount: number
  /** Per-workspace overrides for the card's panes-per-tool-launch count. */
  workspaceSeedSettings?: Record<string, WorkspaceSeedSetting>
  highContrast: boolean
  terminalFontFamily: string
  terminalFontSize: number
  terminalThemeId: string
  isAiBarVisible: boolean
  selectedWorkspaceIndex: number

  // ---- Electron-era additions -------------------------------------------
  /** UI theme: carbon (Carbon Dark), obsidian (Smoked Obsidian), crystal, prismatic, or light. */
  theme: 'carbon' | 'obsidian' | 'crystal' | 'prismatic' | 'light'
  /** Real-time optical backdrop blur on glass surfaces. */
  blurEffect: boolean
  /** Windows 11 Mica/Acrylic backdrop behind the glass chrome. */
  systemBackdrop: 'none' | 'mica' | 'acrylic' | 'tabs'
  /** Translucent tint over the wallpaper; off paints the same colour opaque. */
  glassPanes: boolean
  /** Soft drop-shadows under panes, rails, and floating surfaces. Off renders crisp flat borders. */
  shadows: boolean
  /** Honour the OS reduce-motion preference for all non-essential animation. */
  reduceMotion: boolean
  /** Free-form pane scale multiplier, 0.8 – 1.4. */
  uiScale: number
  /** Animate pane layout changes with springs instead of fixed durations. */
  springLayout: boolean
  /** Enable the OS-level tray icon. */
  showTrayIcon: boolean

  // ---- desktop integration ------------------------------------------------
  /** Register Pano with the OS to start when the user signs in. */
  launchAtLogin: boolean
  /**
   * Register `Ctrl+Shift+Space` as a system-wide summon shortcut.
   *
   * Opt-in rather than on by default: a global chord is taken from every other
   * app on the machine, and if something already owns it, registration fails —
   * so the feature announces itself in Settings instead of grabbing a key.
   */
  globalShortcutEnabled: boolean
  /** Master switch for Windows toast notifications. */
  notificationsEnabled: boolean
  /** Toast when an agent run finishes while Pano is not focused. */
  notifyOnAgentDone: boolean
  /** Toast when a shell exits with an error, or a browser pane crashes. */
  notifyOnErrors: boolean
  /** Toast when an update is ready to install. */
  notifyOnUpdate: boolean
  /** Keep the workspace rail docked open, reserving a band on the canvas. */
  railPinned: boolean

  // ---- remote workspaces ---------------------------------------------------
  /** Saved SSH/WSL targets a workspace can point at. */
  remoteServers: RemoteServer[]

  // ---- voice & live mode ---------------------------------------------------
  voice: VoiceSettings
  liveMode: LiveModeSettings
}

export function defaultExternalSttProviders(): ExternalSttProvider[] {
  return [
    {
      id: newUid(),
      name: 'OpenRouter',
      preset: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'google/gemini-2.5-flash',
      transport: 'chat-audio',
      encryptedApiKey: ''
    },
    {
      id: newUid(),
      name: 'OpenAI',
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-transcribe',
      transport: 'transcriptions',
      encryptedApiKey: ''
    },
    {
      id: newUid(),
      name: 'Groq',
      preset: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      transport: 'transcriptions',
      encryptedApiKey: ''
    },
    {
      id: newUid(),
      name: 'Google Gemini',
      preset: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.5-flash',
      transport: 'chat-audio',
      encryptedApiKey: ''
    }
  ]
}

export function defaultVoiceSettings(): VoiceSettings {
  const providers = defaultExternalSttProviders()
  return {
    sttMode: 'windows',
    activeExternalSttProviderId: providers[0].id,
    externalSttProviders: providers
  }
}

export function defaultLiveModeSettings(): LiveModeSettings {
  const googleId = newUid()
  return {
    mode: 'native',
    activeNativeProviderId: googleId,
    nativeProviders: [
      {
        id: googleId,
        name: 'Google Gemini Live',
        providerType: 'google',
        model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
        voiceName: 'Aoede',
        encryptedApiKey: ''
      }
    ],
    chained: {
      sttSource: 'external',
      sttProviderId: '',
      vadSilenceMs: 950,
      brainSource: 'active-ai',
      brainProviderId: '',
      brainModelOverride: '',
      brainBaseUrl: 'https://openrouter.ai/api/v1',
      brainModel: 'openai/gpt-4o-mini',
      brainEncryptedApiKey: '',
      ttsSource: 'browser',
      ttsBrowserVoice: '',
      ttsBaseUrl: 'https://api.openai.com/v1',
      ttsModel: 'tts-1',
      ttsVoice: 'nova',
      ttsEncryptedApiKey: '',
      ttsRate: 1.05
    },
    bargeIn: true,
    customInstructions: ''
  }
}

export function defaultAppSettings(): AppSettings {
  return {
    alwaysOnTop: false,
    autoHideTitleBar: false,
    backgroundOpacity: 0.85,
    toolOpacity: 0.9,
    toolCornerRadius: 16,
    gridPadding: 16,
    gridGap: 8,
    backgroundImagePath: '',
    aiProviders: [
      {
        id: newUid(),
        name: 'OpenRouter',
        providerType: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        isEnabled: true,
        encryptedApiKey: ''
      }
    ],
    tools: [
      {
        name: 'Claude Code',
        command: 'claude',
        workingDirectory: '',
        shell: '',
        launchDirectly: true
      },
      {
        name: 'Antigravity',
        command: 'antigravity --dangerously-skip-permissions',
        workingDirectory: '',
        shell: '',
        launchDirectly: true
      },
      {
        name: 'Devin',
        command: 'devin --permission-mode bypass',
        workingDirectory: '',
        shell: '',
        launchDirectly: true
      }
    ],
    seededTools: ['claude', 'antigravity', 'devin'],
    showUndetectedAgents: false,
    toolCommandDefaultsMigrated: false,
    confirmDestructiveCommands: true,
    allowBrowserScripts: true,
    copyWithFormatting: false,
    copyOnSelect: true,
    confirmMultilinePaste: true,
    persistTerminalScrollback: true,
    // The empty-workspace card's stepper. It only decides how many panes a
    // click opens; nothing is spawned until the user picks a tool.
    seedWorkspaceToolCount: 3,
    workspaceSeedSettings: {},
    autoCheckUpdates: true,
    highContrast: false,
    terminalFontFamily: 'Cascadia Code, Cascadia Mono, Consolas, monospace',
    terminalFontSize: 13,
    terminalThemeId: 'Pano',
    isAiBarVisible: true,
    selectedWorkspaceIndex: 0,

    theme: 'obsidian',
    blurEffect: true,
    systemBackdrop: 'none',
    glassPanes: true,
    shadows: true,
    reduceMotion: false,
    uiScale: 1,
    springLayout: true,
    showTrayIcon: true,

    launchAtLogin: false,
    globalShortcutEnabled: false,
    notificationsEnabled: true,
    notifyOnAgentDone: true,
    notifyOnErrors: true,
    notifyOnUpdate: true,
    railPinned: false,

    remoteServers: [],
    voice: defaultVoiceSettings(),
    liveMode: defaultLiveModeSettings()
  }
}

// ---------------------------------------------------------------------------
// Workspaces & panes
// ---------------------------------------------------------------------------

export type PaneKind = 'Terminal' | 'Browser' | 'Pane'

export interface WorkspaceRecord {
  id: number
  uid: string
  name: string
  path: string
  backgroundImagePath: string
  backgroundOpacity: number
  orderIndex: number
  /** Absent means `'Local'` — older rows and settings never set it. */
  kind?: WorkspaceKind
  /** The `RemoteServer.id` a remote workspace connects through; `''`/absent for local. */
  serverId?: string
}

export interface PaneRecord {
  id: number
  workspaceId: number
  /**
   * In-memory only, never persisted: the pane's owning workspace. `workspaceId`
   * is a SQLite rowid that is only valid once the workspace row exists, so the
   * uid is the authoritative link and `workspaceId` is resolved from it at save
   * time.
   */
  workspaceUid?: string
  /** The canvas slot inside its own workspace; written from `paneOrder`. */
  orderIndex?: number
  uid: string
  kind: PaneKind
  title: string
  x: number
  y: number
  width: number
  height: number
  shellName: string
  nickname: string
  workingDirectory: string
  url: string
  startupCommand: string
  commandCompleted: boolean
}

/** Live terminal state mirrored to the renderer for the pane header. */
export interface TerminalRuntimeState {
  uid: string
  pid: number
  isRunning: boolean
  exitCode: number | null
  foregroundProcessName: string
  cols: number
  rows: number
}

// ---------------------------------------------------------------------------
// AI wire format (OpenRouter / OpenAI chat-completions compatible)
// ---------------------------------------------------------------------------

export interface AiToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface AiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | null
  tool_calls?: AiToolCall[]
  tool_call_id?: string
}

export interface AiFunctionDefinition {
  name: string
  description: string
  parameters: unknown
}

export interface AiFunction {
  type: 'function'
  function: AiFunctionDefinition
}

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

// ---------------------------------------------------------------------------
// Updates
// ---------------------------------------------------------------------------

export type UpdatePhase = 'Checking' | 'Downloading' | 'Verifying' | 'Launching' | 'Failed' | 'Cancelled'
export type UpdateResult =
  | 'Success'
  | 'DownloadFailed'
  | 'InstallFailed'
  | 'Cancelled'
  | 'InvalidUpdate'
  | 'NotNeeded'

export interface UpdateManifest {
  latestVersion: string
  releaseNotes: string
  downloadUrl: string
  sha256: string
  isMandatory: boolean
}

// ---------------------------------------------------------------------------
// Spotlight
// ---------------------------------------------------------------------------

export type SpotlightGroup = 'Action' | 'Workspace' | 'Pane' | 'Settings' | 'Tool' | 'Recent' | 'Suggestion'

export interface SpotlightCommand {
  id: string
  title: string
  subtitle: string | null
  group: SpotlightGroup
  keywords: string | null
  searchableOnly: boolean
}

export interface TitleRun {
  text: string
  isMatch: boolean
}

export interface SpotlightRow {
  id: string
  name: string
  description: string | null
  group: SpotlightGroup
  sectionTitle: string | null
  isSectionStart: boolean
  titleRuns: TitleRun[]
}

// ---------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------

export interface PluginTool {
  name: string
  description: string
  parameterSchemaJson: string
}

export interface PluginInvocationResult {
  success: boolean
  output: string | null
  error: string | null
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  entry: string
  tools: PluginTool[]
}

// ---------------------------------------------------------------------------
// Agent log
// ---------------------------------------------------------------------------

export interface AgentLogEntry {
  id: number
  time: string
  kind: 'prompt' | 'reply' | 'call' | 'ok' | 'error' | 'info' | 'tokens'
  text: string
}

export interface AgentStatus {
  isProcessing: boolean
  /** Text shown inside the prompt capsule (streamed reply / step status). */
  statusText: string
  /** Cumulative assistant text for the step currently streaming. */
  streamText?: string
}

export type ConfirmKind = 'destructiveCommand' | 'multilinePaste'

export interface ConfirmRequest {
  id: number
  kind: ConfirmKind
  title: string
  body: string
}

export type ConfirmResponse = boolean

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

let uidCounter = 0

/** 32 lowercase hex chars, matching SQLite's `lower(hex(randomblob(16)))`. */
export function newUid(): string {
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

export function nextLocalId(): number {
  return ++uidCounter
}

/** Rect used for pane placement on the workspace canvas. */
export interface PaneRect {
  x: number
  y: number
  width: number
  height: number
}

export const PANE_DEFAULT_WIDTH = 420
export const PANE_DEFAULT_HEIGHT = 300
export const TITLE_BAR_HEIGHT = 40
/**
 * Pre-measure fallback for the capsule's reserved strip: its CSS bottom offset
 * (8) plus its rendered height (58). The renderer replaces this with a live
 * measurement on mount — this is only what the frame before measurement sees.
 */
export const AI_BAR_HEIGHT = 66
