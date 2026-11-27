/**
 * Remote-server helpers shared by main and the renderer: factory defaults, and
 * normalisation for settings blobs that predate fields or were hand-edited.
 */
import { newUid, type RemoteServer } from './types'

/**
 * A blank server of the given kind, with the same defaults a fresh settings
 * blob gets. `username` is resolved by the caller when the OS is reachable
 * (`os.userInfo().username`); it stays empty in shared code because the
 * renderer has no `os`.
 */
export function defaultRemoteServer(kind: 'Ssh' | 'Wsl', username = ''): RemoteServer {
  return {
    id: newUid(),
    kind,
    name: '',
    host: '',
    port: 22,
    username,
    authMethod: 'agent',
    keyPath: '',
    encryptedSecret: '',
    sshConfigAlias: '',
    jumpHost: '',
    shell: '',
    startupCommand: '',
    keepAliveSeconds: 30,
    forwardAgent: false,
    defaultPath: '~',
    env: '',
    recentPaths: [],
    distro: ''
  }
}

/**
 * Backfill a stored/partial server with defaults.
 *
 * Old settings JSON predates `remoteServers` entirely, and servers saved by an
 * earlier build may be missing fields added later — a missing scalar must not
 * arrive at the launch builder as `undefined`, where `undefined > 0` silently
 * drops a keepalive flag or an empty-string check misfires.
 */
export function normalizeRemoteServer(partial: Partial<RemoteServer> | null | undefined): RemoteServer {
  const src = partial ?? {}
  const base = defaultRemoteServer(src.kind === 'Wsl' ? 'Wsl' : 'Ssh')
  const out: RemoteServer = { ...base, ...src, kind: base.kind }
  out.id = typeof out.id === 'string' && out.id ? out.id : base.id
  out.name = typeof out.name === 'string' ? out.name : ''
  out.host = typeof out.host === 'string' ? out.host : ''
  out.port = Number.isFinite(out.port) && out.port > 0 ? Math.trunc(out.port) : 22
  out.username = typeof out.username === 'string' ? out.username : ''
  out.authMethod =
    out.authMethod === 'agent' || out.authMethod === 'key' || out.authMethod === 'password'
      ? out.authMethod
      : 'agent'
  out.keyPath = typeof out.keyPath === 'string' ? out.keyPath : ''
  out.encryptedSecret = typeof out.encryptedSecret === 'string' ? out.encryptedSecret : ''
  out.sshConfigAlias = typeof out.sshConfigAlias === 'string' ? out.sshConfigAlias : ''
  out.jumpHost = typeof out.jumpHost === 'string' ? out.jumpHost : ''
  out.shell = typeof out.shell === 'string' ? out.shell : ''
  out.startupCommand = typeof out.startupCommand === 'string' ? out.startupCommand : ''
  out.keepAliveSeconds =
    Number.isFinite(out.keepAliveSeconds) && out.keepAliveSeconds >= 0
      ? Math.trunc(out.keepAliveSeconds)
      : 30
  out.forwardAgent = out.forwardAgent === true
  out.defaultPath = typeof out.defaultPath === 'string' && out.defaultPath ? out.defaultPath : '~'
  out.env = typeof out.env === 'string' ? out.env : ''
  out.recentPaths = Array.isArray(out.recentPaths)
    ? out.recentPaths.filter((p): p is string => typeof p === 'string' && p.length > 0).slice(0, 10)
    : []
  out.distro = typeof out.distro === 'string' ? out.distro : ''
  return out
}

/**
 * Find a saved server by the name a user or the agent calls it: display name,
 * host, ssh-config alias, or WSL distro, all case-insensitive.
 */
export function findRemoteServer(
  servers: RemoteServer[],
  query: string
): RemoteServer | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  return (
    servers.find(
      (s) =>
        s.name.trim().toLowerCase() === q ||
        s.host.trim().toLowerCase() === q ||
        s.sshConfigAlias.trim().toLowerCase() === q ||
        s.distro.trim().toLowerCase() === q
    ) ?? null
  )
}
