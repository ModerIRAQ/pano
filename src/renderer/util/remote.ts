/**
 * Pure helpers for the remote-workspace wizard. Kept renderer-side (no Node
 * APIs) so they are unit-testable without Electron, and shared by the pick,
 * edit and browse steps.
 */
import type { RemoteServer } from '@shared/types'

export interface PathBreadcrumb {
  /** The label shown for this segment. */
  label: string
  /** The absolute remote path this segment navigates to. */
  path: string
  /**
   * Whether a `/` separator renders before this crumb. The root crumb already
   * is a `/`, so the first real segment goes without one (`/home`, not `/ / home`).
   */
  sepBefore: boolean
}

/**
 * Split a resolved POSIX path into breadcrumb segments.
 *
 * `'/'` → `[{ label: '/', path: '/' }]`;
 * `'/home/alice/src'` → root, `home`, `alice`, `src` — each carrying the full
 * absolute path so a segment click can navigate directly.
 */
export function pathBreadcrumbs(path: string): PathBreadcrumb[] {
  const clean = path && path !== '/' ? path.replace(/\/+$/, '') : path
  if (!clean || clean === '/') return [{ label: '/', path: '/', sepBefore: false }]
  const crumbs: PathBreadcrumb[] = [{ label: '/', path: '/', sepBefore: false }]
  let current = ''
  for (const part of clean.split('/')) {
    if (!part) continue
    current += `/${part}`
    crumbs.push({ label: part, path: current, sepBefore: crumbs.length > 1 })
  }
  return crumbs
}

/** Join a child name onto a remote dir without doubling the separator. */
export function joinRemotePath(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`
  return `${dir.replace(/\/+$/, '')}/${name}`
}

/** `dir`'s parent; `'/'` and `''` have none (returns `'/'`). */
export function parentRemotePath(dir: string): string {
  if (!dir || dir === '/') return '/'
  const trimmed = dir.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

/**
 * Type-ahead matching for the browse list: an entry qualifies when its name
 * starts with the accumulated query, case-insensitive — the same rule Windows
 * Explorer applies.
 */
export function typeAheadMatch(name: string, query: string): boolean {
  if (!query) return false
  return name.toLowerCase().startsWith(query.toLowerCase())
}

/**
 * Fields that change what a test connection proves. Editing any of them must
 * reset the "tested" state — a successful test against the old host says
 * nothing about the new one.
 */
const CONNECTION_FIELDS = [
  'kind',
  'host',
  'port',
  'username',
  'authMethod',
  'keyPath',
  'sshConfigAlias',
  'jumpHost',
  'distro'
] as const

/** True when `patch` touches a field a connection test covers. */
export function touchesConnectionField(patch: Partial<RemoteServer>): boolean {
  return CONNECTION_FIELDS.some((field) => field in patch)
}

/** `user@host` for a server row's subtitle; `WSL · distro` for Wsl servers. */
export function serverSubtitle(server: RemoteServer): string {
  if (server.kind === 'Wsl') return `WSL · ${server.distro}`
  const user = server.username ? `${server.username}@` : ''
  const host = server.sshConfigAlias || server.host || 'server'
  return `${user}${host}${server.port && server.port !== 22 ? `:${server.port}` : ''}`
}

/** The toast text after a remote workspace is added. */
export function addedToast(server: RemoteServer, path: string): string {
  if (server.kind === 'Wsl') return `Added wsl:${server.distro}:${path}`
  const user = server.username ? `${server.username}@` : ''
  return `Added ${user}${server.host || server.sshConfigAlias}:${path}`
}
