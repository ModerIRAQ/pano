import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildSshLaunch,
  buildWslLaunch,
  expandLocalTilde,
  quoteRemotePath
} from '../src/main/remote/sshArgs'
import { defaultRemoteServer } from '../src/shared/remote'
import type { RemoteServer } from '../src/shared/types'

function server(overrides: Partial<RemoteServer> = {}): RemoteServer {
  return {
    ...defaultRemoteServer('Ssh'),
    host: 'box.example.com',
    username: 'alice',
    ...overrides
  }
}

const OPTS = { sshExe: 'ssh.exe' }

describe('quoteRemotePath', () => {
  it('maps ~ and ~/ to "$HOME"', () => {
    expect(quoteRemotePath('~')).toBe('"$HOME"')
    expect(quoteRemotePath('~/')).toBe('"$HOME"')
    expect(quoteRemotePath('')).toBe('"$HOME"')
  })

  it('maps ~/sub to "$HOME"/quoted-sub', () => {
    expect(quoteRemotePath('~/src/app')).toBe(`"$HOME"/'src/app'`)
    expect(quoteRemotePath('~/my dir')).toBe(`"$HOME"/'my dir'`)
  })

  it('single-quotes absolute paths', () => {
    expect(quoteRemotePath('/srv/app')).toBe(`'/srv/app'`)
  })
})

describe('expandLocalTilde', () => {
  it('expands ~ to the local home directory', () => {
    expect(expandLocalTilde('~')).toBe(homedir())
    expect(expandLocalTilde('~/keys/id_ed25519')).toBe(join(homedir(), 'keys/id_ed25519'))
    expect(expandLocalTilde('C:\\keys\\id')).toBe('C:\\keys\\id')
  })
})

describe('buildSshLaunch — explicit host', () => {
  it('builds user@host with port and a login-shell tail', () => {
    const launch = buildSshLaunch(server({ name: 'My Box' }), '/srv/app', OPTS)
    expect(launch.file).toBe('ssh.exe')
    expect(launch.label).toBe('ssh My Box')
    expect(launch.args).toEqual([
      '-t',
      '-p', '22',
      '-o', 'ServerAliveInterval=30',
      'alice@box.example.com',
      `cd '/srv/app' 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`
    ])
  })

  it('adds -i for key auth and expands a leading ~', () => {
    const launch = buildSshLaunch(
      server({ authMethod: 'key', keyPath: '~/.ssh/id_ed25519' }),
      '~',
      OPTS
    )
    const i = launch.args.indexOf('-i')
    expect(i).toBeGreaterThan(-1)
    expect(launch.args[i + 1]).toBe(join(homedir(), '.ssh/id_ed25519'))
    expect(launch.args.at(-1)).toBe(
      `cd "$HOME" 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`
    )
  })

  it('omits -i for agent/password auth even when a keyPath is stored', () => {
    const launch = buildSshLaunch(server({ authMethod: 'password', keyPath: '~/.ssh/x' }), '~', OPTS)
    expect(launch.args).not.toContain('-i')
  })

  it('adds -J, -A and ServerAliveInterval when configured', () => {
    const launch = buildSshLaunch(
      server({ jumpHost: 'bob@bastion:2222', forwardAgent: true, keepAliveSeconds: 15 }),
      '~',
      OPTS
    )
    expect(launch.args).toContain('-J')
    expect(launch.args[launch.args.indexOf('-J') + 1]).toBe('bob@bastion:2222')
    expect(launch.args).toContain('-A')
    const o = launch.args.indexOf('-o')
    expect(launch.args[o + 1]).toBe('ServerAliveInterval=15')
  })

  it('omits ServerAliveInterval when keepalive is 0', () => {
    const launch = buildSshLaunch(server({ keepAliveSeconds: 0 }), '~', OPTS)
    expect(launch.args).not.toContain('-o')
  })

  it('honours a non-default port', () => {
    const launch = buildSshLaunch(server({ port: 2222 }), '~', OPTS)
    expect(launch.args[launch.args.indexOf('-p') + 1]).toBe('2222')
  })
})

describe('buildSshLaunch — ssh-config alias', () => {
  it('invokes the alias alone, never re-passing config-owned flags', () => {
    const launch = buildSshLaunch(
      server({
        sshConfigAlias: 'mybox',
        host: 'ignored.example.com',
        port: 2200,
        authMethod: 'key',
        keyPath: '~/.ssh/id',
        jumpHost: 'bastion',
        keepAliveSeconds: 0,
        forwardAgent: false
      }),
      '/srv/app',
      OPTS
    )
    expect(launch.args).toEqual([
      '-t',
      'mybox',
      `cd '/srv/app' 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`
    ])
  })

  it('still passes -A and ServerAliveInterval for an alias', () => {
    const launch = buildSshLaunch(
      server({ sshConfigAlias: 'mybox', forwardAgent: true, keepAliveSeconds: 20 }),
      '~',
      OPTS
    )
    expect(launch.args.slice(0, -2)).toEqual(['-t', '-A', '-o', 'ServerAliveInterval=20'])
    expect(launch.args.at(-2)).toBe('mybox')
  })
})

describe('buildSshLaunch — remote command tails', () => {
  it('runs a dedicated command through -lic (rc files keep CLIs on PATH)', () => {
    const launch = buildSshLaunch(server(), '~', { ...OPTS, command: 'claude', dedicated: true })
    expect(launch.args.at(-1)).toBe(
      `cd "$HOME" 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -lic 'claude'`
    )
  })

  it('runs a non-dedicated command then execs a login shell', () => {
    const launch = buildSshLaunch(server(), '~', { ...OPTS, command: 'devin' })
    expect(launch.args.at(-1)).toBe(
      `cd "$HOME" 2>/dev/null || cd; "\${SHELL:-/bin/sh}" -lic 'devin'; exec "\${SHELL:-/bin/sh}" -l`
    )
  })

  it('uses a custom shell when the server sets one', () => {
    const launch = buildSshLaunch(server({ shell: 'zsh' }), '~', OPTS)
    expect(launch.args.at(-1)).toBe(
      `cd "$HOME" 2>/dev/null || cd; exec 'zsh' -l`
    )
  })

  it('prepends the startup command before the tail', () => {
    const launch = buildSshLaunch(
      server({ startupCommand: 'source venv/bin/activate' }),
      '~',
      { ...OPTS, command: 'claude', dedicated: true }
    )
    expect(launch.args.at(-1)).toBe(
      `cd "$HOME" 2>/dev/null || cd; source venv/bin/activate; exec "\${SHELL:-/bin/sh}" -lic 'claude'`
    )
  })

  it('quotes paths containing spaces and single quotes', () => {
    const launch = buildSshLaunch(server(), "/srv/it's here", OPTS)
    expect(launch.args.at(-1)).toBe(
      `cd '/srv/it'\\''s here' 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`
    )
  })

  it('exports only valid KEY=VAL env lines', () => {
    const launch = buildSshLaunch(
      server({ env: 'GOOD=value with spaces\n2BAD=x\nNO-EQ\nALSO_GOOD=y' }),
      '~',
      OPTS
    )
    expect(launch.args.at(-1)).toBe(
      `export GOOD='value with spaces'; export ALSO_GOOD='y'; ` +
        `cd "$HOME" 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`
    )
  })
})

describe('buildWslLaunch', () => {
  const wsl = (overrides: Partial<RemoteServer> = {}) =>
    server({ kind: 'Wsl', distro: 'Ubuntu-24.04', ...overrides })

  it('passes distro and working directory with no command tail', () => {
    const launch = buildWslLaunch(wsl(), '~/src', { wslExe: 'wsl.exe' })
    expect(launch.file).toBe('wsl.exe')
    expect(launch.label).toBe('wsl Ubuntu-24.04')
    expect(launch.args).toEqual(['-d', 'Ubuntu-24.04', '--cd', '~/src'])
  })

  it('defaults to ~ when no path is given', () => {
    const launch = buildWslLaunch(wsl(), '', { wslExe: 'wsl.exe' })
    expect(launch.args).toEqual(['-d', 'Ubuntu-24.04', '--cd', '~'])
  })

  it('runs a dedicated command through -lic with no trailing shell', () => {
    const launch = buildWslLaunch(wsl(), '~', { command: 'claude', dedicated: true, wslExe: 'wsl.exe' })
    expect(launch.args).toEqual(['-d', 'Ubuntu-24.04', '--cd', '~', '--', 'bash', '-lic', 'claude'])
    // Dedicated means the command IS the session — no exec-tail keeps it alive.
    expect(launch.args.at(-1)).not.toContain('exec')
  })

  it('appends an exec-tail so a non-dedicated session stays alive', () => {
    const launch = buildWslLaunch(wsl(), '~', { command: 'devin', wslExe: 'wsl.exe' })
    expect(launch.args).toEqual([
      '-d', 'Ubuntu-24.04', '--cd', '~',
      '--', 'bash', '-lic', `devin; exec 'bash' -l`
    ])
  })

  it('uses the configured shell and prepends startup/env', () => {
    const launch = buildWslLaunch(
      wsl({ shell: 'zsh', startupCommand: 'nvm use 20', env: 'FOO=bar' }),
      '~',
      { command: 'claude', dedicated: true, wslExe: 'wsl.exe' }
    )
    expect(launch.args).toEqual([
      '-d', 'Ubuntu-24.04', '--cd', '~',
      '--', 'zsh', '-lic', `export FOO='bar'; nvm use 20; claude`
    ])
  })

  it('still runs env/startup before handing over a login shell', () => {
    const launch = buildWslLaunch(wsl({ startupCommand: 'echo hi' }), '~', { wslExe: 'wsl.exe' })
    expect(launch.args).toEqual([
      '-d', 'Ubuntu-24.04', '--cd', '~',
      '--', 'bash', '-lic', `echo hi; exec 'bash' -l`
    ])
  })
})
