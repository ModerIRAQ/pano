/**
 * The agent list the workspace card and Spotlight render.
 *
 * `installed` is resolved in main against the same merged PATH a launch uses;
 * the renderer only decides whether to hide the undetected rows.
 */
export interface AgentEntry {
  /** Identity for React keys and the spawn button. */
  key: string
  name: string
  command: string
  /** Executable resolves on PATH, or the tool is a shell command. */
  installed: boolean
  /** Present in settings.tools; false for catalog-only entries. */
  configured: boolean
  launchDirectly: boolean
}

export function isAgentVisible(agent: AgentEntry, showAll: boolean): boolean {
  return showAll || agent.installed
}
