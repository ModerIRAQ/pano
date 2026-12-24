/**
 * Live SSH/WSL connections, built on `ssh2`.
 *
 * Two consumers share this class: the Settings dialog's Test button (one-shot
 * `test`) and the remote path browser (`listDir`/`mkdir`, served by a pooled
 * client per saved server). Host keys are verified against `~/.ssh/known_hosts`
 * exactly like OpenSSH: a first-seen key refuses the connection and is kept in
 * `pendingKeys` until the user explicitly trusts it.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server, type Socket, type AddressInfo } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { Client, utils, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import { newUid } from '../../shared/types'
import type {
  PortForward,
  RemoteErrorCode,
  RemoteListing,
  RemoteServer,
  RemoteTestResult
} from '../../shared/types'
import type { ToolOutcome } from '../../shared/protocol'
import { Log } from '../util/log'
import { unprotect } from '../util/secureStorage'
import { shQuote } from './posix'
import {
  appendKnownHost,
  checkHostKey,
  fingerprint,
  keyTypeOf,
  readKnownHosts
} from './knownHosts'
import { loadSshConfigHosts } from './sshConfig'
import { expandLocalTilde, resolveSshKeygenExe } from './sshArgs'
import { listWslDistros, wslListDir, wslMkdir } from './wsl'

const READY_TIMEOUT_MS = 12_000
const IDLE_CLOSE_MS = 5 * 60_000

interface PendingHostKey {
  host: string
  port: number
  keyType: string
  keyBase64: string
  fingerprint: string
  state: 'unknown' | 'mismatch'
}

interface RemoteError {
  code: RemoteErrorCode
  message: string
  hostKey?: { keyType: string; fingerprint: string }
}

interface Target {
  host: string
  port: number
  username: string
  identityFile: string
  proxyJump: string
}

/** A pooled browsing connection plus its one reusable SFTP channel. */
interface PoolEntry {
  client: Client
  timer: NodeJS.Timeout | null
  jump: Client | null
  /** Cached `client.sftp` open — one SFTP channel per pooled connection. */
  sftp: Promise<SFTPWrapper> | null
}

/** A live forward: the public record plus its listener and accepted sockets. */
interface ActiveForward {
  record: PortForward
  /** `null` for WSL — WSL2 forwards localhost without a userspace tunnel. */
  listener: Server | null
  sockets: Set<Socket>
}

function remoteError(code: RemoteErrorCode, message: string): RemoteError {
  return { code, message }
}

const REMOTE_ERROR_CODES: ReadonlySet<string> = new Set<RemoteErrorCode>([
  'dns',
  'refused',
  'timeout',
  'auth',
  'hostkey-unknown',
  'hostkey-mismatch',
  'no-ssh-client',
  'other'
])

function isRemoteError(err: unknown): err is RemoteError {
  /*
   * Duck-typing on `code` + `message` alone is too loose: a Node
   * ErrnoException carries both ('ECONNREFUSED' etc.) and would slip through
   * `mapConnectError` unmapped. Membership in the protocol's own code set is
   * the real discriminator.
   */
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; message?: unknown }
  return typeof e.message === 'string' && typeof e.code === 'string' && REMOTE_ERROR_CODES.has(e.code)
}

/** `[user@]host[:port]` — the single-hop ProxyJump shape we support. */
function parseJumpSpec(spec: string): { user: string; host: string; port: number } | null {
  const match = /^(?:([^@]+)@)?(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(spec.trim())
  if (!match) return null
  return {
    user: match[1] ?? '',
    host: match[2],
    port: match[3] ? Number.parseInt(match[3], 10) : 22
  }
}

/** Human one-liner for a failed connection, keyed on the error's shape. */
function mapConnectError(err: unknown, host: string, port: number): RemoteError {
  if (isRemoteError(err)) return err
  const e = err as NodeJS.ErrnoException & { level?: string }
  const message = e?.message ?? 'The connection failed.'
  if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN' || e?.code === 'EAI_NONAME') {
    return remoteError('dns', `Could not resolve host '${host}'.`)
  }
  if (e?.code === 'ECONNREFUSED') {
    return remoteError('refused', `Connection refused on port ${port}.`)
  }
  if (
    e?.code === 'ETIMEDOUT' ||
    e?.level === 'client-timeout' ||
    /timed out/i.test(message)
  ) {
    return remoteError('timeout', `The connection to '${host}' timed out.`)
  }
  if (e?.level === 'client-authentication' || /authentication methods failed/i.test(message)) {
    return remoteError('auth', 'The server rejected the credentials.')
  }
  return remoteError('other', message)
}

export class RemoteConnections {
  /**
   * Keys the user has not trusted yet, keyed `host:port`. Recorded by the
   * host verifier during a refused handshake; consumed by `trustHostKey`.
   */
  private pendingKeys = new Map<string, PendingHostKey>()
  private pool = new Map<string, PoolEntry>()
  /** In-flight connects per server id so concurrent listDir/mkdir share one handshake. */
  private pendingPool = new Map<string, Promise<PoolEntry>>()
  private activeForwards = new Map<string, ActiveForward>()
  /** The host pushes the renderer the new list whenever forwards change. */
  private forwardsListener: (() => void) | null = null

  constructor(private resolveServer: (id: string) => RemoteServer | undefined) {}

  /** The effective target, folding a `~/.ssh/config` alias into its resolved values. */
  private target(server: RemoteServer): Target {
    const base: Target = {
      host: server.host,
      port: server.port || 22,
      username: server.username || userInfo().username,
      identityFile: server.keyPath,
      proxyJump: server.jumpHost
    }
    if (!server.sshConfigAlias) return base
    const entry = loadSshConfigHosts().find((h) => h.alias === server.sshConfigAlias)
    return {
      host: entry?.hostName || server.sshConfigAlias,
      port: entry?.port || base.port,
      username: entry?.user || base.username,
      identityFile: entry?.identityFile || base.identityFile,
      proxyJump: entry?.proxyJump || ''
    }
  }

  /**
   * The verifier ssh2 calls once per hop. A matching known_hosts entry passes;
   * anything else is recorded so the next failure surfaces as
   * `hostkey-unknown`/`hostkey-mismatch` with a fingerprint the user can trust.
   */
  private hostVerifierFor(host: string, port: number): (key: Buffer) => boolean {
    const known = readKnownHosts()
    return (key: Buffer) => {
      const keyType = keyTypeOf(key)
      const keyBase64 = key.toString('base64')
      const verdict = checkHostKey(host, port, keyType, keyBase64, known)
      if (verdict === 'match') return true
      this.pendingKeys.set(`${host}:${port}`, {
        host,
        port,
        keyType,
        keyBase64,
        fingerprint: fingerprint(key),
        state: verdict
      })
      return false
    }
  }

  /**
   * ssh.exe offers the default `~/.ssh/id_*` identities alongside the agent;
   * do the same so an "agent" server still works with a key on disk and no
   * running agent. Only unencrypted keys qualify — `parseKey` returning an
   * Error covers both unparsable and passphrase-protected files.
   */
  private defaultKeyBuffer(): Buffer | null {
    for (const name of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
      const path = join(homedir(), '.ssh', name)
      if (!existsSync(path)) continue
      try {
        const buffer = readFileSync(path)
        if (utils.parseKey(buffer) instanceof Error) continue
        return buffer
      } catch {
        continue
      }
    }
    return null
  }

  /** Authentication fields shared by direct and jump connections. */
  private authFields(
    server: RemoteServer,
    secret: string | undefined,
    target: Target
  ): Partial<ConnectConfig> {
    const value = secret ?? unprotect(server.encryptedSecret) ?? undefined
    switch (server.authMethod) {
      case 'agent': {
        const fields: Partial<ConnectConfig> = {}
        const agentPath =
          process.platform === 'win32'
            ? '\\\\.\\pipe\\openssh-ssh-agent'
            : process.env.SSH_AUTH_SOCK
        // On Windows a missing pipe means no agent is running at all.
        if (agentPath && (process.platform !== 'win32' || existsSync(agentPath))) {
          fields.agent = agentPath
        }
        const key = this.defaultKeyBuffer()
        if (key) fields.privateKey = key
        if (!fields.agent && !fields.privateKey) {
          throw remoteError(
            'auth',
            'No SSH agent is running and no default key was found.'
          )
        }
        return fields
      }
      case 'key': {
        // An alias server with no keyPath inherits the config's IdentityFile.
        const raw =
          server.keyPath.trim() ||
          (server.sshConfigAlias ? target.identityFile : '')
        const keyPath = expandLocalTilde(raw)
        if (!keyPath || !existsSync(keyPath)) {
          throw remoteError('auth', `The private key '${server.keyPath}' could not be read.`)
        }
        return { privateKey: readFileSync(keyPath), passphrase: value }
      }
      case 'password':
        return { password: value ?? '', tryKeyboard: true }
    }
  }

  /**
   * Open one authenticated connection to `server`, honouring the configured
   * single jump host. Rejects with a `RemoteError` describing the failure.
   */
  private connect(
    server: RemoteServer,
    secret?: string
  ): Promise<{ client: Client; jump: Client | null }> {
    return new Promise((resolve, reject) => {
      let target: Target
      try {
        target = this.target(server)
      } catch (err) {
        return reject(err)
      }
      let auth: Partial<ConnectConfig>
      try {
        auth = this.authFields(server, secret, target)
      } catch (err) {
        return reject(err)
      }

      const jumpSpec = target.proxyJump.trim()
      if (jumpSpec.includes(',')) {
        return reject(
          remoteError('other', 'Only one jump host is supported for browsing.')
        )
      }
      const jumpParsed = jumpSpec ? parseJumpSpec(jumpSpec) : null

      /*
       * Drop stale pending keys for both hops before the handshake: a key
       * recorded by an earlier refused attempt must not relabel an unrelated
       * failure (e.g. a refused port) that happens on this connection.
       */
      this.pendingKeys.delete(`${target.host}:${target.port}`)
      if (jumpParsed) this.pendingKeys.delete(`${jumpParsed.host}:${jumpParsed.port}`)

      const password = auth.password ?? ''
      const client = new Client()
      let settled = false
      let jump: Client | null = null

      const fail = (err: unknown, host: string, port: number): void => {
        if (settled) return
        settled = true
        try {
          client.end()
        } catch {
          /* already gone */
        }
        try {
          jump?.end()
        } catch {
          /* already gone */
        }
        const pending = this.pendingKeys.get(`${host}:${port}`)
        if (pending) {
          return reject({
            code: pending.state === 'mismatch' ? 'hostkey-mismatch' : 'hostkey-unknown',
            message:
              pending.state === 'mismatch'
                ? `The host key for '${host}' does not match the one in known_hosts.`
                : `The host key for '${host}' is not trusted yet.`,
            hostKey: { keyType: pending.keyType, fingerprint: pending.fingerprint }
          } satisfies RemoteError)
        }
        reject(mapConnectError(err, host, port))
      }

      const config: ConnectConfig = {
        host: target.host,
        port: target.port,
        username: target.username,
        readyTimeout: READY_TIMEOUT_MS,
        keepaliveInterval: server.keepAliveSeconds > 0 ? server.keepAliveSeconds * 1000 : 0,
        hostVerifier: this.hostVerifierFor(target.host, target.port),
        ...auth
      }

      client.once('ready', () => {
        if (settled) return
        settled = true
        resolve({ client, jump })
      })
      client.once('error', (err) => fail(err, target.host, target.port))
      client.once('close', () =>
        fail(new Error('Connection closed before SSH handshake completed.'), target.host, target.port)
      )
      if (config.tryKeyboard) {
        client.on('keyboard-interactive', (_name, _instr, _lang, prompts, finish) => {
          finish(prompts.map(() => password))
        })
      }

      if (!jumpParsed) {
        client.connect(config)
        return
      }

      /*
       * One ProxyJump hop: open a second client to the bastion with the same
       * credentials and host-key policy, then tunnel the target connection
       * through a forwarded channel.
       */
      jump = new Client()
      let jumpReady = false
      jump.once('ready', () => {
        jumpReady = true
        jump!.forwardOut(
          '127.0.0.1',
          0,
          target.host,
          target.port,
          (err, stream) => {
            if (err) return fail(err, target.host, target.port)
            client.connect({ ...config, sock: stream })
          }
        )
      })
      jump.once('error', (err) => {
        // An error after a successful jump means the tunnel died, not the bastion.
        fail(err, jumpReady ? target.host : jumpParsed.host, jumpReady ? target.port : jumpParsed.port)
      })
      jump.once('close', () => {
        if (!settled) {
          fail(
            new Error('Jump host connection closed before SSH handshake completed.'),
            jumpReady ? target.host : jumpParsed.host,
            jumpReady ? target.port : jumpParsed.port
          )
        }
      })
      jump.connect({
        host: jumpParsed.host,
        port: jumpParsed.port,
        username: jumpParsed.user || target.username,
        readyTimeout: READY_TIMEOUT_MS,
        keepaliveInterval: server.keepAliveSeconds > 0 ? server.keepAliveSeconds * 1000 : 0,
        hostVerifier: this.hostVerifierFor(jumpParsed.host, jumpParsed.port),
        ...auth
      })
    })
  }

  /** End-to-end probe used by the Settings "Test connection" button. */
  async test(server: RemoteServer, secret?: string): Promise<RemoteTestResult> {
    if (server.kind === 'Wsl') {
      const distros = await listWslDistros()
      if (distros.some((d) => d.toLowerCase() === server.distro.trim().toLowerCase())) {
        return { ok: true, info: { os: `WSL ${server.distro}`, shell: '', home: '' } }
      }
      return {
        ok: false,
        error: {
          code: 'other',
          message: distros.length
            ? `The WSL distribution '${server.distro}' is not installed.`
            : 'WSL is not installed.'
        }
      }
    }

    let pair: { client: Client; jump: Client | null }
    try {
      pair = await this.connect(server, secret)
    } catch (err) {
      const mapped = isRemoteError(err) ? err : mapConnectError(err, server.host, server.port)
      const result: RemoteTestResult = { ok: false, error: { code: mapped.code, message: mapped.message } }
      if (mapped.hostKey) result.hostKey = mapped.hostKey
      return result
    }
    const { client, jump } = pair
    try {
      const output = await new Promise<string>((resolve, reject) => {
        client.exec('uname -sm; echo "$SHELL"; echo "$HOME"', (err, stream) => {
          if (err) return reject(err)
          let data = ''
          stream.on('data', (chunk: Buffer | string) => (data += chunk))
          stream.once('close', () => resolve(data))
          stream.once('error', reject)
        })
      })
      const [os = '', shell = '', home = ''] = output.split('\n').map((l) => l.trim())
      return { ok: true, info: { os, shell, home } }
    } catch (err) {
      const mapped = mapConnectError(err, server.host, server.port)
      return { ok: false, error: { code: mapped.code, message: mapped.message } }
    } finally {
      try {
        client.end()
      } catch {
        /* already gone */
      }
      try {
        jump?.end()
      } catch {
        /* already gone */
      }
    }
  }

  /**
   * Accept the pending host key for this server's target and write it to
   * `known_hosts`. Returns false when there is nothing pending to trust.
   */
  trustHostKey(server: RemoteServer): boolean {
    if (server.kind === 'Wsl') return false
    const target = this.target(server)
    const key = `${target.host}:${target.port}`
    const pending = this.pendingKeys.get(key)
    if (!pending) return false
    try {
      appendKnownHost(pending.host, pending.port, pending.keyType, pending.keyBase64)
      this.pendingKeys.delete(key)
      Log.info(`Remote: trusted ${pending.keyType} host key for ${key}`)
      return true
    } catch (err) {
      Log.warn('Remote: could not append to known_hosts', err)
      return false
    }
  }

  /** The pooled browsing connection for a saved server; created lazily and coalesced. */
  private async pooledEntry(server: RemoteServer): Promise<PoolEntry> {
    const existing = this.pool.get(server.id)
    if (existing) {
      if (existing.timer) {
        clearTimeout(existing.timer)
        existing.timer = this.idleTimer(server.id)
      }
      return existing
    }
    const inFlight = this.pendingPool.get(server.id)
    if (inFlight) return inFlight

    let task!: Promise<PoolEntry>
    task = (async (): Promise<PoolEntry> => {
      const { client, jump } = await this.connect(server)
      // If `disconnect()` or `dispose()` ran while connecting, drop this stale client.
      if (this.pendingPool.get(server.id) !== task) {
        try {
          client.end()
        } catch {
          /* already gone */
        }
        try {
          jump?.end()
        } catch {
          /* already gone */
        }
        throw remoteError('other', 'Connection cancelled because server configuration changed.')
      }
      const entry: PoolEntry = { client, timer: this.idleTimer(server.id), jump, sftp: null }
      const drop = (): void => {
        if (this.pool.get(server.id) === entry) this.pool.delete(server.id)
        if (entry.timer) clearTimeout(entry.timer)
        try {
          entry.jump?.end()
        } catch {
          /* already gone */
        }
        // The tunnel is gone — every forward it carried dies with it.
        this.dropForwards((f) => f.record.serverId === server.id)
      }
      client.once('close', drop)
      client.once('error', drop)
      this.pool.set(server.id, entry)
      return entry
    })()

    this.pendingPool.set(server.id, task)
    try {
      return await task
    } finally {
      if (this.pendingPool.get(server.id) === task) {
        this.pendingPool.delete(server.id)
      }
    }
  }

  /** Drop any pooled connection for `serverId` (e.g. after editing or deleting a server). */
  disconnect(serverId: string): void {
    this.pendingPool.delete(serverId)
    this.evict(serverId)
  }

  private async pooled(server: RemoteServer): Promise<Client> {
    return (await this.pooledEntry(server)).client
  }

  /**
   * The pooled connection's single SFTP channel, opened once and reused for
   * every browse/mkdir. OpenSSH caps sessions per connection (MaxSessions=10),
   * so opening a fresh channel per call leaks them until the server refuses
   * the 11th. The cached promise is dropped when the wrapper closes/ends or
   * the open itself fails, so the next call reopens on demand.
   */
  private async pooledSftp(server: RemoteServer): Promise<SFTPWrapper> {
    const entry = await this.pooledEntry(server)
    if (!entry.sftp) {
      const promise = new Promise<SFTPWrapper>((resolve, reject) => {
        entry.client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)))
      })
      entry.sftp = promise
      const clear = (): void => {
        if (entry.sftp === promise) entry.sftp = null
      }
      promise.then(
        (sftp) => {
          sftp.once('close', clear)
          sftp.once('end', clear)
        },
        () => clear()
      )
    }
    return entry.sftp
  }

  /**
   * Throw the pooled connection away so the next `pooled` call reconnects.
   * Used when the transport itself is suspect — a client that failed a
   * channel open stays broken, and keeping it in the pool means every retry
   * re-arms its idle timer and never gets replaced.
   */
  private evict(serverId: string): void {
    const entry = this.pool.get(serverId)
    if (!entry) return
    this.pool.delete(serverId)
    if (entry.timer) clearTimeout(entry.timer)
    try {
      entry.client.end()
    } catch {
      /* already gone */
    }
    try {
      entry.jump?.end()
    } catch {
      /* already gone */
    }
    this.dropForwards((f) => f.record.serverId === serverId)
  }

  /**
   * Channel/transport failures are worth one reconnect; answers from the
   * server are not. Mapped auth/hostkey errors and SFTP status errors (which
   * carry a numeric `code` — ENOENT is 2, EACCES is 3) pass straight through.
   */
  private shouldRetrySftp(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false
    const e = err as { code?: unknown; message?: unknown }
    if (typeof e.code === 'number') return false
    // Mapped errors come from `connect` on a fresh connection — reconnecting
    // again would only double the wait (e.g. an unreachable host's timeout).
    if (isRemoteError(err)) return false
    const message = typeof e.message === 'string' ? e.message : ''
    return /channel open failure|not connected|no response|socket|ECONNRESET|ECONNREFUSED|EPIPE|connection lost|timed out/i.test(
      message
    )
  }

  /**
   * Run `work` against the pooled SFTP channel, retrying once on a fresh
   * connection when the failure looks like a dead transport rather than an
   * answer from the server.
   */
  private async withSftpRetry<T>(
    server: RemoteServer,
    work: (sftp: SFTPWrapper) => Promise<T>
  ): Promise<T> {
    try {
      return await work(await this.pooledSftp(server))
    } catch (err) {
      if (!this.shouldRetrySftp(err)) throw err
      this.evict(server.id)
      return await work(await this.pooledSftp(server))
    }
  }

  private idleTimer(serverId: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      const entry = this.pool.get(serverId)
      if (!entry) return
      /*
       * Active forwards need the tunnel: re-arm instead of closing. The next
       * firing rechecks, so a client freed by `stopForward` still goes away
       * one idle period later.
       */
      if (this.hasForwardsFor(serverId)) {
        entry.timer = this.idleTimer(serverId)
        return
      }
      this.pool.delete(serverId)
      try {
        entry.client.end()
      } catch {
        /* already gone */
      }
    }, IDLE_CLOSE_MS)
    timer.unref?.()
    return timer
  }

  private serverFor(serverId: string): RemoteServer | null {
    const server = this.resolveServer(serverId)
    return server ?? null
  }

  async listDir(serverId: string, path: string): Promise<RemoteListing> {
    const server = this.serverFor(serverId)
    if (!server) {
      return { ok: false, path, entries: [], error: 'The server for this workspace was removed.' }
    }
    if (server.kind === 'Wsl') {
      return wslListDir(server.distro, path)
    }
    try {
      return await this.withSftpRetry(server, async (sftp) => {
        const realpath = (p: string): Promise<string> =>
          new Promise((resolve, reject) => {
            sftp.realpath(p, (err, resolved) => (err ? reject(err) : resolve(resolved)))
          })
        const home = await realpath('.')
        let target = (path ?? '').trim() || '~'
        if (target === '~') target = home
        else if (target.startsWith('~/')) target = `${home}/${target.slice(2)}`
        const resolved = await realpath(target)
        const list = await new Promise<{ filename: string; attrs: { isDirectory(): boolean } }[]>(
          (resolve, reject) => {
            sftp.readdir(resolved, (err, entries) => (err ? reject(err) : resolve(entries)))
          }
        )
        const entries = list
          .map((e) => ({ name: e.filename, isDir: e.attrs.isDirectory() }))
          .sort((a, b) =>
            a.isDir === b.isDir
              ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
              : a.isDir
                ? -1
                : 1
          )
        return { ok: true, path: resolved, entries }
      })
    } catch (err) {
      const mapped = isRemoteError(err)
        ? err
        : mapConnectError(err, server.host, server.port || 22)
      return { ok: false, path, entries: [], error: mapped.message }
    }
  }

  async mkdir(serverId: string, path: string): Promise<ToolOutcome> {
    const server = this.serverFor(serverId)
    if (!server) {
      return { ok: false, result: 'The server for this workspace was removed.' }
    }
    if (server.kind === 'Wsl') {
      return wslMkdir(server.distro, path)
    }
    try {
      return await this.withSftpRetry(server, async (sftp) => {
        const home = await new Promise<string>((resolve, reject) => {
          sftp.realpath('.', (err, resolved) => (err ? reject(err) : resolve(resolved)))
        })
        let target = (path ?? '').trim() || '~'
        if (target === '~') target = home
        else if (target.startsWith('~/')) target = `${home}/${target.slice(2)}`
        await new Promise<void>((resolve, reject) => {
          sftp.mkdir(target, (err) => (err ? reject(err) : resolve()))
        })
        return { ok: true, result: `Created ${target}` }
      })
    } catch (err) {
      const mapped = isRemoteError(err)
        ? err
        : mapConnectError(err, server.host, server.port || 22)
      return { ok: false, result: mapped.message }
    }
  }

  /**
   * Push the user's local public key to the server's `authorized_keys` so a
   * password-authenticated server can be switched to key auth.
   *
   * The newest existing key wins; when the user has none, a fresh ed25519 pair
   * is generated with the system `ssh-keygen`.
   */
  async installKey(
    server: RemoteServer,
    secret: string
  ): Promise<ToolOutcome & { keyPath?: string }> {
    if (server.kind === 'Wsl') {
      return { ok: false, result: 'Key installation does not apply to WSL.' }
    }
    const sshDir = join(homedir(), '.ssh')
    let privateKeyPath = ''
    let publicKey = ''
    const candidates = ['id_ed25519', 'id_rsa', 'id_ecdsa']
    for (const name of candidates) {
      const pub = join(sshDir, `${name}.pub`)
      if (existsSync(pub)) {
        privateKeyPath = join(sshDir, name)
        publicKey = readFileSync(pub, 'utf8').trim()
        break
      }
    }
    if (!publicKey) {
      const keygen = resolveSshKeygenExe()
      if (!keygen) {
        return { ok: false, result: 'ssh-keygen.exe is not installed.' }
      }
      privateKeyPath = join(sshDir, 'id_ed25519')
      try {
        await new Promise<void>((resolve, reject) => {
          execFile(
            keygen,
            ['-t', 'ed25519', '-N', '', '-f', privateKeyPath, '-q'],
            { windowsHide: true, timeout: 30_000 },
            (err) => (err ? reject(err) : resolve())
          )
        })
      } catch (err) {
        return { ok: false, result: `ssh-keygen failed: ${(err as Error).message}` }
      }
      publicKey = readFileSync(`${privateKeyPath}.pub`, 'utf8').trim()
    }

    const connectServer: RemoteServer = { ...server, authMethod: 'password' }
    let pair: { client: Client; jump: Client | null }
    try {
      pair = await this.connect(connectServer, secret)
    } catch (err) {
      const mapped = isRemoteError(err) ? err : mapConnectError(err, server.host, server.port)
      return { ok: false, result: mapped.message }
    }
    try {
      const pub = shQuote(publicKey)
      const command =
        `umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && ` +
        `(grep -qxF ${pub} ~/.ssh/authorized_keys || printf '%s\\n' ${pub} >> ~/.ssh/authorized_keys)`
      await new Promise<void>((resolve, reject) => {
        pair.client.exec(command, (err, stream) => {
          if (err) return reject(err)
          let stderr = ''
          stream.stderr.on('data', (chunk: Buffer | string) => (stderr += chunk))
          stream.once('close', (code: number) =>
            code === 0 ? resolve() : reject(new Error(stderr.trim() || `exit ${code}`))
          )
          stream.once('error', reject)
        })
      })
      return { ok: true, result: `Installed ${privateKeyPath}.pub on the server.`, keyPath: privateKeyPath }
    } catch (err) {
      return { ok: false, result: `Could not install the key: ${(err as Error).message}` }
    } finally {
      try {
        pair.client.end()
      } catch {
        /* already gone */
      }
      try {
        pair.jump?.end()
      } catch {
        /* already gone */
      }
    }
  }

  /** Any key the last refused handshake left pending, for diagnostics/UI. */
  pendingHostKey(host: string, port: number): PendingHostKey | null {
    return this.pendingKeys.get(`${host}:${port}`) ?? null
  }

  /** The host sets this once; every list change pushes `remoteForwards`. */
  setForwardsListener(cb: (() => void) | null): void {
    this.forwardsListener = cb
  }

  private notifyForwards(): void {
    this.forwardsListener?.()
  }

  forwards(): PortForward[] {
    return [...this.activeForwards.values()].map((f) => f.record)
  }

  private hasForwardsFor(serverId: string): boolean {
    for (const f of this.activeForwards.values()) {
      if (f.record.serverId === serverId) return true
    }
    return false
  }

  /**
   * Local `127.0.0.1:localPort` → `remoteHost:remotePort` on the far side.
   *
   * Without an explicit `localPort` the remote port is preferred, but an
   * occupied one is not an error — the OS assigns a port and the actual number
   * comes back on the record. An explicit port that is taken IS an error,
   * because the user asked for exactly that one.
   */
  async forwardPort(
    server: RemoteServer,
    workspaceUid: string,
    payload: { remotePort: number; localPort?: number; remoteHost?: string }
  ): Promise<{ ok: boolean; forward?: PortForward; error?: string }> {
    const remotePort = payload.remotePort
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      return { ok: false, error: 'Enter a remote port between 1 and 65535.' }
    }
    const remoteHost = payload.remoteHost?.trim() || '127.0.0.1'

    if (server.kind === 'Wsl') {
      // WSL2 already binds the distro's localhost to Windows' — no tunnel.
      const record: PortForward = {
        id: newUid(),
        workspaceUid,
        serverId: server.id,
        remoteHost,
        remotePort,
        localPort: remotePort
      }
      this.activeForwards.set(record.id, { record, listener: null, sockets: new Set() })
      this.notifyForwards()
      return { ok: true, forward: record }
    }

    const explicit = typeof payload.localPort === 'number' && payload.localPort > 0
    const requested = explicit ? (payload.localPort as number) : remotePort

    let client: Client
    try {
      client = await this.pooled(server)
    } catch (err) {
      const mapped = isRemoteError(err) ? err : mapConnectError(err, server.host, server.port || 22)
      return { ok: false, error: mapped.message }
    }

    const forward: ActiveForward = {
      record: {
        id: newUid(),
        workspaceUid,
        serverId: server.id,
        remoteHost,
        remotePort,
        localPort: 0
      },
      listener: null,
      sockets: new Set()
    }

    const listen = (port: number): Promise<number> =>
      new Promise<number>((resolve, reject) => {
        const listener = createServer((socket) => {
          forward.sockets.add(socket)
          socket.once('close', () => forward.sockets.delete(socket))
          client.forwardOut(
            '127.0.0.1',
            socket.remotePort ?? 0,
            remoteHost,
            remotePort,
            (err, stream) => {
              if (err) {
                socket.destroy()
                return
              }
              socket.pipe(stream).pipe(socket)
            }
          )
        })
        listener.once('error', (err) => {
          // A failed bind keeps no handle, but close anyway so nothing lingers.
          listener.close()
          reject(err)
        })
        listener.listen(port, '127.0.0.1', () => {
          forward.listener = listener
          resolve((listener.address() as AddressInfo).port)
        })
      })

    try {
      forward.record.localPort = await listen(requested)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'EADDRINUSE' && !explicit) {
        try {
          forward.record.localPort = await listen(0)
        } catch (retry) {
          return { ok: false, error: `Could not open a local port: ${(retry as Error).message}` }
        }
      } else if (code === 'EADDRINUSE') {
        return { ok: false, error: `Local port ${requested} is already in use.` }
      } else {
        return { ok: false, error: `Could not listen on port ${requested}: ${(err as Error).message}` }
      }
    }

    this.activeForwards.set(forward.record.id, forward)
    this.notifyForwards()
    return { ok: true, forward: forward.record }
  }

  async stopForward(id: string): Promise<void> {
    const forward = this.activeForwards.get(id)
    if (!forward) return
    this.activeForwards.delete(id)
    for (const socket of forward.sockets) socket.destroy()
    forward.sockets.clear()
    if (forward.listener) {
      await new Promise<void>((resolve) => forward.listener!.close(() => resolve()))
    }
    this.notifyForwards()
  }

  /** Close every forward matching `match` (workspace removal, dead tunnel). */
  private dropForwards(match: (f: ActiveForward) => boolean): void {
    const doomed = [...this.activeForwards.values()].filter(match)
    if (!doomed.length) return
    for (const forward of doomed) {
      this.activeForwards.delete(forward.record.id)
      for (const socket of forward.sockets) socket.destroy()
      forward.listener?.close()
    }
    this.notifyForwards()
  }

  async stopForwardsForWorkspace(workspaceUid: string): Promise<void> {
    this.dropForwards((f) => f.record.workspaceUid === workspaceUid)
  }

  dispose(): void {
    this.pendingPool.clear()
    this.dropForwards(() => true)
    for (const [, entry] of this.pool) {
      if (entry.timer) clearTimeout(entry.timer)
      try {
        entry.client.end()
      } catch {
        /* already gone */
      }
    }
    this.pool.clear()
  }
}
