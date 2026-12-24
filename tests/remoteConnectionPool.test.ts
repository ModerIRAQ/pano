import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Client, SFTPWrapper } from 'ssh2'
import type { RemoteServer } from '../src/shared/types'
import { defaultRemoteServer } from '../src/shared/remote'

vi.mock('../src/main/util/secureStorage', () => ({
  protect: () => null,
  unprotect: () => null
}))
vi.mock('../src/main/util/log', () => ({
  Log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { RemoteConnections } from '../src/main/remote/connection'

const SERVER: RemoteServer = {
  ...defaultRemoteServer('Ssh', 'dev'),
  id: 'srv-test',
  name: 'test',
  host: '192.0.2.1',
  port: 22,
  authMethod: 'password'
}

type SftpCallback = (err: Error | null, ...rest: unknown[]) => void

class FakeSftp extends EventEmitter {
  open = true
  failReaddir: Error | null = null
  realpath(p: string, cb: SftpCallback): void {
    cb(null, p === '.' || p === '~' ? '/home/dev' : p)
  }
  readdir(p: string, cb: SftpCallback): void {
    if (this.failReaddir) return cb(this.failReaddir)
    cb(null, [
      { filename: 'src', attrs: { isDirectory: () => true } },
      { filename: 'notes.txt', attrs: { isDirectory: () => false } }
    ])
  }
  mkdir(p: string, cb: SftpCallback): void {
    cb(null)
  }
  end(): void {
    this.open = false
    this.emit('close')
  }
}

class FakeClient extends EventEmitter {
  sftpCalls = 0
  ended = false
  /** Fail every open once this many sessions are already open (MaxSessions). */
  maxSessions = Infinity
  openSessions = 0
  lastSftp: FakeSftp | null = null
  sftp(cb: (err: Error | null, sftp?: SFTPWrapper) => void): void {
    this.sftpCalls += 1
    if (this.openSessions >= this.maxSessions) {
      return cb(new Error('(SSH) Channel open failure: open failed'))
    }
    this.openSessions += 1
    this.lastSftp = new FakeSftp()
    cb(null, this.lastSftp as unknown as SFTPWrapper)
  }
  end(): void {
    this.ended = true
    this.emit('close')
  }
}

function makeConns(client: FakeClient, connect?: ReturnType<typeof vi.fn>): RemoteConnections {
  const conns = new RemoteConnections((id) => (id === SERVER.id ? SERVER : undefined))
  ;(conns as unknown as { connect: unknown }).connect =
    connect ??
    vi.fn(async () => ({ client: client as unknown as Client, jump: null }))
  return conns
}

describe('RemoteConnections SFTP pooling', () => {
  it('reuses one SFTP channel across many listDir calls', async () => {
    const client = new FakeClient()
    const conns = makeConns(client)
    for (let i = 0; i < 30; i += 1) {
      const out = await conns.listDir(SERVER.id, i % 2 ? '/' : '~')
      expect(out.ok).toBe(true)
    }
    expect(client.sftpCalls).toBe(1)
    expect(client.openSessions).toBe(1)
  })

  it('reopens the channel when the cached wrapper closes', async () => {
    const client = new FakeClient()
    const conns = makeConns(client)
    const first = await conns.listDir(SERVER.id, '~')
    expect(first.ok).toBe(true)
    client.lastSftp?.emit('close')
    const second = await conns.listDir(SERVER.id, '~')
    expect(second.ok).toBe(true)
    expect(client.sftpCalls).toBe(2)
  })

  it('evicts a broken client and retries once on a fresh connection', async () => {
    const broken = new FakeClient()
    broken.maxSessions = 0 // every sftp open fails like MaxSessions exhaustion
    const healthy = new FakeClient()
    const conns = new RemoteConnections((id) => (id === SERVER.id ? SERVER : undefined))
    const connect = vi
      .fn()
      .mockResolvedValueOnce({ client: broken as unknown as Client, jump: null })
      .mockResolvedValue({ client: healthy as unknown as Client, jump: null })
    ;(conns as unknown as { connect: unknown }).connect = connect

    const out = await conns.listDir(SERVER.id, '~')
    expect(out.ok).toBe(true)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(broken.ended).toBe(true)
    expect(healthy.sftpCalls).toBe(1)
  })

  it('does not reconnect for SFTP status errors like a missing path', async () => {
    const client = new FakeClient()
    const connect = vi.fn(async () => ({ client: client as unknown as Client, jump: null }))
    const conns = makeConns(client, connect)
    const listed = await conns.listDir(SERVER.id, '/nope')
    expect(listed.ok).toBe(true) // sanity: baseline works
    ;(client.lastSftp as FakeSftp).failReaddir = Object.assign(new Error('No such file'), {
      code: 2
    })
    const miss = await conns.listDir(SERVER.id, '/nope')
    expect(miss.ok).toBe(false)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('mkdir reuses the same cached SFTP channel as listDir', async () => {
    const client = new FakeClient()
    const conns = makeConns(client)
    const listed = await conns.listDir(SERVER.id, '~')
    expect(listed.ok).toBe(true)
    const made = await conns.mkdir(SERVER.id, '~/newdir')
    expect(made.ok).toBe(true)
    expect(client.sftpCalls).toBe(1)
  })

  it('coalesces concurrent listDir calls into a single SSH connect', async () => {
    const client = new FakeClient()
    let resolveConnect!: (pair: { client: Client; jump: Client | null }) => void
    const connect = vi.fn(
      () =>
        new Promise<{ client: Client; jump: Client | null }>((resolve) => {
          resolveConnect = resolve
        })
    )
    const conns = makeConns(client, connect)

    const p1 = conns.listDir(SERVER.id, '~')
    const p2 = conns.listDir(SERVER.id, '/')
    const p3 = conns.listDir(SERVER.id, '/tmp')
    expect(connect).toHaveBeenCalledTimes(1)

    resolveConnect({ client: client as unknown as Client, jump: null })
    const results = await Promise.all([p1, p2, p3])
    expect(results.every((r) => r.ok)).toBe(true)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(client.sftpCalls).toBe(1)
  })

  it('disconnect evicts the pooled client so the next listDir reconnects', async () => {
    const first = new FakeClient()
    const second = new FakeClient()
    const conns = new RemoteConnections((id) => (id === SERVER.id ? SERVER : undefined))
    const connect = vi
      .fn()
      .mockResolvedValueOnce({ client: first as unknown as Client, jump: null })
      .mockResolvedValue({ client: second as unknown as Client, jump: null })
    ;(conns as unknown as { connect: unknown }).connect = connect

    expect((await conns.listDir(SERVER.id, '~')).ok).toBe(true)
    conns.disconnect(SERVER.id)
    expect(first.ended).toBe(true)

    expect((await conns.listDir(SERVER.id, '~')).ok).toBe(true)
    expect(connect).toHaveBeenCalledTimes(2)
  })
})
