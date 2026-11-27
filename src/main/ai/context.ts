/**
 * Types shared between the agent loop and the host application. Keeping the
 * agent ignorant of Electron lets the whole loop be unit-tested.
 */
import type { AiToolCall, AppSettings } from '../../shared/types'
import type { OpenRouterService } from './openrouter'

export interface TerminalPaneInfo {
  uid: string
  nickname: string
  shellName: string
  foregroundProcessName: string
  isRunning: boolean
  isActive: boolean
}

export interface BrowserPaneInfo {
  uid: string
  nickname: string
  url: string
  isActive: boolean
}

export interface WorkspaceInfo {
  uid: string
  name: string
  path: string
}

export interface ToolInfo {
  name: string
  command: string
  shell: string
  workingDirectory: string
  launchDirectly: boolean
}

export interface AgentSnapshot {
  terminals: TerminalPaneInfo[]
  browsers: BrowserPaneInfo[]
  workspaces: WorkspaceInfo[]
  tools: ToolInfo[]
  activeWorkspace: WorkspaceInfo | null
}

export interface AgentContextProvider {
  /** Resolved provider service, or null when no key is configured. */
  service(): OpenRouterService | null
  snapshot(): AgentSnapshot
  activeWorkspaceUid(): string
  pluginTools(): { name: string; description: string; parameterSchemaJson: string }[]
  settings(): AppSettings
}

export type ToolExecutor = (call: AiToolCall, signal: AbortSignal) => Promise<string>
