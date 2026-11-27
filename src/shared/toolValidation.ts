/**
 * Tool-definition validation.
 *
 * A tool is a name, a command, and optionally a working directory and a shell.
 * Nothing in the type system stops a tool having an empty name, and an empty
 * command produced a pane that opened, ran nothing and closed again — while the
 * agent reported success for a command that never ran.
 *
 * This lives in `shared/` because both sides need the same answer and must not be
 * able to disagree: the Settings window disables its Run button from it, and main
 * refuses from it. If the two disagreed the user would either get a button that
 * errors or a button that silently does nothing.
 *
 * ## Why the filesystem check is injected
 *
 * `shared/` is bundled into the renderer, which has no `node:fs` — importing it
 * here fails the renderer build, not just the types. So the *existence* check is a
 * caller-supplied predicate: main passes `existsSync`, the renderer passes
 * nothing. The messages and the ordering live here either way, which is the part
 * that has to be identical.
 */
import type { ToolDefinition } from './types'

export type ToolLike = Partial<ToolDefinition>

/** `true` if the directory exists. Omitted in the renderer, which cannot know. */
export type DirectoryProbe = (dir: string) => boolean

/**
 * One user-facing reason a tool is unusable, or `null` when it is fine.
 *
 * Reports the *first* problem only, so the message tells the user what to fix
 * next rather than listing everything that is wrong.
 */
export function validateTool(tool: ToolLike, exists?: DirectoryProbe): string | null {
  const name = (tool.name ?? '').trim()
  if (!name) return 'Enter a tool name.'

  const command = (tool.command ?? '').trim()
  if (!command) return 'Enter a command.'

  /*
   * Only checked when explicitly set. An empty working directory means "the
   * workspace", which is the common case and not an error — and without a probe
   * the renderer cannot check a non-empty one either, so it reports the presence
   * of the field and main reports whether it resolves.
   */
  const dir = (tool.workingDirectory ?? '').trim()
  if (dir && exists && !exists(dir)) return 'The working directory does not exist.'

  return null
}

export function isValidTool(tool: ToolLike, exists?: DirectoryProbe): boolean {
  return validateTool(tool, exists) === null
}

/**
 * Names that would collide.
 *
 * Tool names are matched case-insensitively everywhere — Spotlight, the agent's
 * `run_tool`, the control API — so two tools differing only in case are one tool
 * with an unpredictable winner.
 */
export function duplicateToolNames(tools: ToolLike[]): string[] {
  const seen = new Set<string>()
  const dupes = new Set<string>()
  for (const tool of tools) {
    const name = (tool.name ?? '').trim().toLowerCase()
    if (!name) continue
    if (seen.has(name)) dupes.add(name)
    seen.add(name)
  }
  return [...dupes]
}
