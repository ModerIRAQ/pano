import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/main/db'
import { SettingsService } from '../src/main/settings'
import { defaultRemoteServer, findRemoteServer, normalizeRemoteServer } from '../src/shared/remote'

let dir = ''
let store: Store

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pano-remote-settings-'))
  store = new Store(dir)
})

afterEach(() => {
  store.close()
  rmSync(join(dir, 'pano.db-wal'), { force: true })
  rmSync(join(dir, 'pano.db-shm'), { force: true })
  rmSync(dir, { recursive: true, force: true })
})

describe('settings load — remoteServers', () => {
  it('back-fills [] for settings JSON written before remote workspaces', () => {
    store.saveSettingsJson('{"alwaysOnTop":true}')
    const settings = new SettingsService(store).Settings
    expect(settings.remoteServers).toEqual([])
  })

  it('back-fills missing fields on a stored server with defaults', () => {
    store.saveSettingsJson(
      JSON.stringify({
        remoteServers: [{ id: 'srv-1', kind: 'Ssh', host: 'box.example.com' }]
      })
    )
    const [server] = new SettingsService(store).Settings.remoteServers
    expect(server.id).toBe('srv-1')
    expect(server.host).toBe('box.example.com')
    expect(server.port).toBe(22)
    expect(server.authMethod).toBe('agent')
    expect(server.keepAliveSeconds).toBe(30)
    expect(server.defaultPath).toBe('~')
    expect(server.recentPaths).toEqual([])
    expect(server.encryptedSecret).toBe('')
  })

  it('preserves a stored encryptedSecret verbatim', () => {
    store.saveSettingsJson(
      JSON.stringify({
        remoteServers: [{ id: 's', kind: 'Ssh', host: 'h', encryptedSecret: 'Q0lQSEVS' }]
      })
    )
    expect(new SettingsService(store).Settings.remoteServers[0].encryptedSecret).toBe('Q0lQSEVS')
  })

  it('repairs nonsense values rather than passing them through', () => {
    store.saveSettingsJson(
      JSON.stringify({
        remoteServers: [
          {
            id: 's',
            kind: 'Ssh',
            port: 'not-a-number',
            authMethod: 'carrier-pigeon',
            keepAliveSeconds: -5,
            recentPaths: ['/ok', 42, '', '/ok2', ...Array(20).fill('/pad')]
          }
        ]
      })
    )
    const [server] = new SettingsService(store).Settings.remoteServers
    expect(server.port).toBe(22)
    expect(server.authMethod).toBe('agent')
    expect(server.keepAliveSeconds).toBe(30)
    expect(server.recentPaths.length).toBeLessThanOrEqual(10)
    expect(server.recentPaths[0]).toBe('/ok')
  })
})

describe('defaultRemoteServer / normalizeRemoteServer', () => {
  it('produces a blank server with the documented defaults', () => {
    const s = defaultRemoteServer('Ssh', 'alice')
    expect(s.kind).toBe('Ssh')
    expect(s.port).toBe(22)
    expect(s.username).toBe('alice')
    expect(s.authMethod).toBe('agent')
    expect(s.keepAliveSeconds).toBe(30)
    expect(s.defaultPath).toBe('~')
    expect(s.id).not.toBe('')
  })

  it('normalizes null/undefined to a valid blank server', () => {
    expect(normalizeRemoteServer(undefined).kind).toBe('Ssh')
    expect(normalizeRemoteServer(null).port).toBe(22)
  })

  it('keeps a Wsl kind and its distro', () => {
    const s = normalizeRemoteServer({ kind: 'Wsl', distro: 'Ubuntu-24.04' })
    expect(s.kind).toBe('Wsl')
    expect(s.distro).toBe('Ubuntu-24.04')
  })
})

describe('findRemoteServer', () => {
  const servers = [
    normalizeRemoteServer({ id: '1', kind: 'Ssh', name: 'Prod Box', host: 'prod.internal' }),
    normalizeRemoteServer({ id: '2', kind: 'Ssh', sshConfigAlias: 'bastion' }),
    normalizeRemoteServer({ id: '3', kind: 'Wsl', distro: 'Ubuntu-24.04', name: 'Local Ubuntu' })
  ]

  it('matches name, host, alias, and distro case-insensitively', () => {
    expect(findRemoteServer(servers, 'prod box')?.id).toBe('1')
    expect(findRemoteServer(servers, 'PROD.INTERNAL')?.id).toBe('1')
    expect(findRemoteServer(servers, 'Bastion')?.id).toBe('2')
    expect(findRemoteServer(servers, 'ubuntu-24.04')?.id).toBe('3')
  })

  it('returns null when nothing matches', () => {
    expect(findRemoteServer(servers, 'nope')).toBeNull()
    expect(findRemoteServer([], 'prod box')).toBeNull()
  })
})

describe('regression guards — remote browse refresh loop', () => {
  const stripComments = (src: string): string =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

  it('Host.saveNow and onSettingsChanged cannot form a settings-push feedback loop', () => {
    const hostSrc = readFileSync(join(process.cwd(), 'src/main/host.ts'), 'utf8')
    const saveNowMatch = /saveNow\(\): void \{[\s\S]*?\n  \}/.exec(hostSrc)
    expect(saveNowMatch).not.toBeNull()
    expect(stripComments(saveNowMatch![0])).not.toContain('this.settings.patch(')

    const onChangedMatch = /private onSettingsChanged\([\s\S]*?\n  \}/.exec(hostSrc)
    expect(onChangedMatch).not.toBeNull()
    expect(stripComments(onChangedMatch![0])).not.toContain('this.scheduleSave(')
  })

  it('BrowseStep keys initial navigation on serverId rather than the server object reference', () => {
    const dialogSrc = readFileSync(
      join(process.cwd(), 'src/renderer/components/RemoteWorkspaceDialog.tsx'),
      'utf8'
    )
    const browseSrc = dialogSrc.slice(dialogSrc.indexOf('function BrowseStep('))
    expect(browseSrc).toContain('[serverId]')
    expect(browseSrc).toContain('[serverId, navigate]')
    expect(browseSrc).not.toContain('[server, navigate]')
  })
})
