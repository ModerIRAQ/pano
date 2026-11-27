/**
 * Pure builders that turn a `RemoteServer` into the exact `ssh.exe`/`wsl.exe`
 * argv a terminal pane spawns. Everything here is string manipulation so the
 * argument contract is unit-tested without a network or a PTY.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { RemoteServer } from '../../shared/types'
import { shQuote } from './posix'
import { which } from '../settings'

export interface RemoteLaunch {
  file: string
  args: string[]
  /** The pane's foreground-program label (e.g. `ssh mybox`). */
  label: string
}

export interface LaunchOptions {
  /** A tool/agent command to run on the remote before the interactive shell. */
  command?: string
  /** Dedicated pane: the command is the session; nothing follows it. */
  dedicated?: boolean
  sshExe: string
}

/**
 * `~` at the start of a key path means the local home directory — ssh.exe does
 * not expand it for `-i` because it never sees a shell.
 */
export function expandLocalTilde(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) {
    return join(homedir(), path.slice(2))
  }
  return path
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * `export K='V'; ` for each valid `KEY=VAL` line in `server.env`.
 * Lines without a shell-safe name are dropped rather than quoted into
 * something the remote shell would misparse.
 */
function envExports(env: string): string {
  let out = ''
  for (const line of env.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (!ENV_KEY.test(key)) continue
    out += `export ${key}=${shQuote(value)}; `
  }
  return out
}

/**
 * Quote a remote path for `cd`.
 *
 * A leading `~` must stay *unquoted* or the remote shell never expands it —
 * `'~'` is a literal directory name. The `"$HOME"` form is used instead of
 * `~/'x'` because it works under every POSIX shell, not just ones that treat
 * tilde after `=` or `/` specially.
 */
export function quoteRemotePath(path: string): string {
  if (!path || path === '~' || path === '~/') return '"$HOME"'
  if (path.startsWith('~/')) return `"$HOME"/${shQuote(path.slice(2))}`
  return shQuote(path)
}

/**
 * The single string the remote *login* shell receives.
 *
 * `cd` failure falls back to the login directory rather than aborting — a
 * stale `defaultPath` should still produce a shell, not a dead pane.
 */
function remoteCommand(
  server: RemoteServer,
  remotePath: string,
  command: string | undefined,
  dedicated: boolean
): string {
  const shellExpr = server.shell.trim() ? shQuote(server.shell.trim()) : '"${SHELL:-/bin/sh}"'
  const startup = server.startupCommand.trim()
  const cmd = command?.trim()

  let tail: string
  /*
   * `-lic` everywhere a command runs: `-i` sources the rc files so nvm,
   * pyenv, npm-global and friends are on PATH — the same reason agent CLIs
   * work when typed by hand but failed under `-lc`.
   */
  if (cmd && dedicated) tail = `exec ${shellExpr} -lic ${shQuote(cmd)}`
  else if (cmd) tail = `${shellExpr} -lic ${shQuote(cmd)}; exec ${shellExpr} -l`
  else tail = `exec ${shellExpr} -l`

  return (
    `${envExports(server.env)}cd ${quoteRemotePath(remotePath)} 2>/dev/null || cd; ` +
    `${startup ? `${startup}; ` : ''}${tail}`
  )
}

/**
 * The `ssh.exe` argv for one pane.
 *
 * When the server came from `~/.ssh/config`, the alias is the whole target:
 * passing `-p`/`-i`/`-J`/`user@` again would override the config file the user
 * maintains, which is exactly what the alias exists to avoid.
 */
export function buildSshLaunch(
  server: RemoteServer,
  remotePath: string,
  opts: LaunchOptions
): RemoteLaunch {
  const remoteCmd = remoteCommand(server, remotePath, opts.command, opts.dedicated === true)
  const args: string[] = ['-t']

  if (server.sshConfigAlias) {
    if (server.forwardAgent) args.push('-A')
    if (server.keepAliveSeconds > 0) {
      args.push('-o', `ServerAliveInterval=${server.keepAliveSeconds}`)
    }
    args.push(server.sshConfigAlias, remoteCmd)
  } else {
    args.push('-p', String(server.port || 22))
    if (server.authMethod === 'key' && server.keyPath.trim()) {
      args.push('-i', expandLocalTilde(server.keyPath.trim()))
    }
    if (server.jumpHost.trim()) args.push('-J', server.jumpHost.trim())
    if (server.forwardAgent) args.push('-A')
    if (server.keepAliveSeconds > 0) {
      args.push('-o', `ServerAliveInterval=${server.keepAliveSeconds}`)
    }
    args.push(`${server.username}@${server.host}`, remoteCmd)
  }

  return { file: opts.sshExe, args, label: `ssh ${server.name || server.host || server.sshConfigAlias}` }
}

/**
 * The `wsl.exe` argv for one pane.
 *
 * With nothing to run, WSL drops straight into the distro's default shell.
 * When there is env/startup/command work, a `--` tail runs it through the
 * server shell: `-lc` for a dedicated pane, `-lic` when the session should
 * stay interactive afterwards.
 */
export function buildWslLaunch(
  server: RemoteServer,
  remotePath: string,
  opts: { command?: string; dedicated?: boolean; wslExe: string }
): RemoteLaunch {
  const args: string[] = ['-d', server.distro, '--cd', remotePath || '~']
  const shell = server.shell.trim() || 'bash'
  const cmd = opts.command?.trim()
  const body =
    envExports(server.env) + (server.startupCommand.trim() ? `${server.startupCommand.trim()}; ` : '')

  if (cmd && opts.dedicated) {
    // The command is the whole session; `-i` keeps rc-sourced PATH visible.
    args.push('--', shell, '-lic', body + cmd)
  } else if (cmd) {
    // Run the command interactively, then hand the pane a login shell so it
    // stays open when the command exits.
    args.push('--', shell, '-lic', `${body}${cmd}; exec ${shQuote(shell)} -l`)
  } else if (body) {
    // No command, but env/startup work still needs to run before the shell.
    args.push('--', shell, '-lic', `${body}exec ${shQuote(shell)} -l`)
  }

  return { file: opts.wslExe, args, label: `wsl ${server.distro}` }
}

/**
 * `ssh.exe`, preferring PATH over the Windows Optional Feature's well-known
 * location so a deliberately installed client (Git's, MSYS's) wins.
 */
export function resolveSshExe(): string | null {
  const found = which('ssh.exe')
  if (found) return found
  const system = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
  return existsSync(system) ? system : null
}

/** `ssh-keygen.exe`, resolved the same way `ssh.exe` is. */
export function resolveSshKeygenExe(): string | null {
  const found = which('ssh-keygen.exe')
  if (found) return found
  const system = 'C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe'
  return existsSync(system) ? system : null
}

export function resolveWslExe(): string | null {
  const found = which('wsl.exe')
  if (found) return found
  const system = 'C:\\Windows\\System32\\wsl.exe'
  return existsSync(system) ? system : null
}
