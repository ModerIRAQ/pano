/**
 * SQLite persistence. A port of `Services/DatabaseService.cs`; the schema,
 * migration ladder and diff-save semantics all have to match so a database
 * written by either build is readable by the other.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SqliteDatabase from 'better-sqlite3'
import { CURRENT_SCHEMA_VERSION, Store } from '../src/main/db'
import type { PaneRecord, WorkspaceRecord } from '../src/shared/types'

let dir = ''
let store: Store

function workspace(overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: 0,
    uid: 'aa'.repeat(16),
    name: 'Home',
    path: 'C:\\Users\\dev',
    backgroundImagePath: '',
    backgroundOpacity: 1,
    orderIndex: 0,
    ...overrides
  }
}

function pane(overrides: Partial<PaneRecord> = {}): PaneRecord {
  return {
    id: 0,
    workspaceId: 0,
    // The uid is what the store resolves ownership through; `workspaceId` is a
    // rowid that only becomes valid once the workspace row exists.
    workspaceUid: 'aa'.repeat(16),
    uid: 'bb'.repeat(16),
    kind: 'Terminal',
    title: 'Terminal',
    x: 0,
    y: 0,
    width: 420,
    height: 300,
    shellName: '',
    nickname: 'witty-moose',
    workingDirectory: 'C:\\Users\\dev',
    url: '',
    startupCommand: '',
    commandCompleted: false,
    ...overrides
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pano-db-'))
  store = new Store(dir)
})

afterEach(() => {
  store.close()
  // WAL mode leaves -wal/-shm sidecars that hold a file lock on Windows, so
  // remove them explicitly before the directory.
  for (const suffix of ['-wal', '-shm']) {
    rmSync(join(dir, `pano.db${suffix}`), { force: true })
  }
  rmSync(dir, { recursive: true, force: true })
})

describe('schema', () => {
it('creates the three tables at the current version', () => {
    const snapshot = store.loadWorkspaces()
    expect(snapshot).toEqual({ workspaces: [], panes: [] })
    const version = store.loadSettingsJson()
    expect(version).toBeNull()
    /*
     * Deliberately a literal, not a self-comparison against
     * `CURRENT_SCHEMA_VERSION` (which the other assertions here already use).
     * Its job is to make a new migration fail this test, so bumping the constant
     * without adding the migration is caught. If this ever breaks, either the
     * ladder in `db.ts` is wrong or the test needs the new number — do not make
     * it `toBe(CURRENT_SCHEMA_VERSION)` to silence it.
     */
    expect(CURRENT_SCHEMA_VERSION).toBe(7)
  })

  it('round-trips the settings blob', () => {
    store.saveSettingsJson('{"alwaysOnTop":true}')
    expect(store.loadSettingsJson()).toBe('{"alwaysOnTop":true}')
  })

  it('overwrites the settings row rather than appending', () => {
    store.saveSettingsJson('a')
    store.saveSettingsJson('b')
    expect(store.loadSettingsJson()).toBe('b')
  })

  it('coerces a null settings payload to an empty string', () => {
    store.saveSettingsJson(null as unknown as string)
    expect(store.loadSettingsJson()).toBe('')
  })
})

describe('workspaces and panes', () => {
  it('assigns row ids on first save and reuses them afterwards', () => {
    const ws = workspace()
    store.saveWorkspaces({ workspaces: [ws], panes: [pane({ workspaceId: ws.id })] })
    expect(ws.id).toBeGreaterThan(0)

    const again = workspace({ id: ws.id, name: 'Renamed' })
    store.saveWorkspaces({ workspaces: [again], panes: [pane({ workspaceId: again.id })] })

    const loaded = store.loadWorkspaces()
    expect(loaded.workspaces).toHaveLength(1)
    expect(loaded.workspaces[0].name).toBe('Renamed')
    expect(loaded.workspaces[0].id).toBe(ws.id)
  })

  it('persists every pane field', () => {
    const ws = workspace()
    const p = pane({
      workspaceId: 0,
      kind: 'Browser',
      nickname: 'royal-indri',
      url: 'https://example.com',
      shellName: 'pwsh',
      workingDirectory: 'C:\\work',
      x: 10,
      y: 20,
      width: 800,
      height: 600
    })
    store.saveWorkspaces({ workspaces: [ws], panes: [p] })

    const loaded = store.loadWorkspaces()
    expect(loaded.panes).toHaveLength(1)
    const back = loaded.panes[0]
    expect(back.uid).toBe(p.uid)
    expect(back.kind).toBe('Browser')
    expect(back.nickname).toBe('royal-indri')
    expect(back.url).toBe('https://example.com')
    expect(back.shellName).toBe('pwsh')
    expect(back.x).toBe(10)
    expect(back.width).toBe(800)
  })

  it('stores 0 for CommandCompleted on an ordinary terminal', () => {
    const ws = workspace()
    const p = pane({ workspaceId: 0, startupCommand: '', commandCompleted: true })
    store.saveWorkspaces({ workspaces: [ws], panes: [p] })
    expect(store.loadWorkspaces().panes[0].commandCompleted).toBe(false)
  })

  it('stores CommandCompleted for a dedicated tool pane', () => {
    const ws = workspace()
    const p = pane({ workspaceId: 0, startupCommand: 'opencode', commandCompleted: true })
    store.saveWorkspaces({ workspaces: [ws], panes: [p] })
    expect(store.loadWorkspaces().panes[0].commandCompleted).toBe(true)
  })

it('reorders workspaces without orphaning their panes', () => {
    const a = workspace({ uid: '11'.repeat(16), name: 'A' })
    const b = workspace({ uid: '22'.repeat(16), name: 'B' })
    store.saveWorkspaces({
      workspaces: [a, b],
      panes: [
        pane({ workspaceId: 0, workspaceUid: a.uid, uid: '01'.repeat(16) }),
        pane({ workspaceId: 0, workspaceUid: b.uid, uid: '02'.repeat(16) })
      ]
    })
    const before = store.loadWorkspaces()
    expect(before.panes).toHaveLength(2)
    const paneOfA = before.panes.find((p) => p.uid === '01'.repeat(16))!
    const paneOfB = before.panes.find((p) => p.uid === '02'.repeat(16))!

    const a2 = workspace({ id: a.id, uid: a.uid, name: 'A' })
    const b2 = workspace({ id: b.id, uid: b.uid, name: 'B' })
    store.saveWorkspaces({ workspaces: [b2, a2], panes: [paneOfB, paneOfA] })

    const loaded = store.loadWorkspaces()
    expect(loaded.workspaces.map((w) => w.name)).toEqual(['B', 'A'])
    // Each pane still belongs to its original workspace.
    const reloadedA = loaded.workspaces.find((w) => w.uid === a.uid)!
    const reloadedB = loaded.workspaces.find((w) => w.uid === b.uid)!
    expect(loaded.panes.find((p) => p.uid === paneOfA.uid)!.workspaceId).toBe(reloadedA.id)
    expect(loaded.panes.find((p) => p.uid === paneOfB.uid)!.workspaceId).toBe(reloadedB.id)
  })

  it('round-trips a reorder: a canvas order reloads as the canvas order', () => {
    const ws = workspace()
    const a = pane({ workspaceId: 0, workspaceUid: ws.uid, uid: '30'.repeat(16) })
    const b = pane({ workspaceId: 0, workspaceUid: ws.uid, uid: '40'.repeat(16) })
    // First save writes both rows; row ids follow creation order.
    store.saveWorkspaces({ workspaces: [ws], panes: [a, b] })
    const first = store.loadWorkspaces()
    expect(first.panes.map((p) => p.uid)).toEqual([a.uid, b.uid])

    // The renderer then reorders the canvas (dict order untouched) — a drag
    // with other panes in the list — and saves the snapshot in canvas order.
    const rela = first.panes.find((p) => p.uid === a.uid)!
    const relb = first.panes.find((p) => p.uid === b.uid)!
    store.saveWorkspaces({ workspaces: [ws], panes: [relb, rela] })

    const loaded = store.loadWorkspaces()
    expect(loaded.panes.map((p) => p.uid)).toEqual([b.uid, a.uid])
  })

  it('deletes a pane that disappeared from the snapshot', () => {
    const ws = workspace()
    const keep = pane({ uid: '01'.repeat(16) })
    const drop = pane({ uid: '02'.repeat(16) })
    store.saveWorkspaces({ workspaces: [ws], panes: [keep, drop] })
    expect(store.loadWorkspaces().panes).toHaveLength(2)

    store.saveWorkspaces({ workspaces: [ws], panes: [keep] })
    expect(store.loadWorkspaces().panes).toHaveLength(1)
  })

  it('cascades pane deletion when a workspace goes away', () => {
    const ws = workspace()
    store.saveWorkspaces({ workspaces: [ws], panes: [pane()] })
    expect(store.loadWorkspaces().panes).toHaveLength(1)
    store.saveWorkspaces({ workspaces: [], panes: [] })
    expect(store.loadWorkspaces()).toEqual({ workspaces: [], panes: [] })
  })

  it('resolves a pane\'s workspace through its uid, not a stale rowid', () => {
    // A pane created before its workspace has ever been written carries rowid 0.
    const ws = workspace()
    const p = pane({ workspaceId: 0, workspaceUid: ws.uid })
    store.saveWorkspaces({ workspaces: [ws], panes: [p] })
    expect(p.workspaceId).toBe(ws.id)
    expect(store.loadWorkspaces().panes[0].workspaceId).toBe(ws.id)
  })

it('skips an orphan pane instead of losing every other pane', () => {
    // A pane whose workspace does not exist must not abort the transaction:
    // that would discard every other pane's geometry, which is a far worse
    // failure than the orphan itself.
    const ws = workspace()
    const keep = pane({ uid: '01'.repeat(16) })
    store.saveWorkspaces({ workspaces: [ws], panes: [keep] })
    const orphan = pane({ uid: '02'.repeat(16), workspaceId: 99999, workspaceUid: '99'.repeat(16) })

    expect(() => store.saveWorkspaces({ workspaces: [ws], panes: [orphan, keep] })).not.toThrow()
    const loaded = store.loadWorkspaces()
    expect(loaded.panes.map((p) => p.uid)).toEqual([keep.uid])
  })

  it('keeps a pane whose workspace is only known by uid', () => {
    const ws = workspace()
    const p = pane({ workspaceId: 0, workspaceUid: ws.uid })
    store.saveWorkspaces({ workspaces: [ws], panes: [p] })
    expect(store.loadWorkspaces().panes[0].workspaceId).toBe(ws.id)
  })

it('retains a pane row whose kind this build does not understand', () => {
    const ws = workspace()
    store.saveWorkspaces({ workspaces: [ws], panes: [pane({ uid: '01'.repeat(16) })] })
    // Simulate a row written by a newer build with a pane kind we have no UI for.
    const raw = (store as unknown as { db: SqliteDatabase.Database }).db
    raw.prepare(
      `INSERT INTO ToolWindows (WorkspaceId, Uid, Type, Title, X, Y, Width, Height, ShellName, Nickname, WorkingDirectory, Url, StartupCommand, CommandCompleted)
       VALUES (@workspaceId, @uid, 'Hologram', 'Alien', 0, 0, 1, 1, '', 'alien', '', '', '', 0)`
    ).run({ workspaceId: ws.id, uid: '99'.repeat(16) })

    // It is not materialised…
    expect(store.loadWorkspaces().panes.map((p) => p.kind)).toEqual(['Terminal'])
    // …and it survives a save round trip.
    const snapshot = store.loadWorkspaces()
    store.saveWorkspaces(snapshot)
    const row = raw.prepare(`SELECT Type FROM ToolWindows WHERE Uid = ?`).get('99'.repeat(16)) as
      | { Type: string }
      | undefined
    expect(row?.Type).toBe('Hologram')
  })
})

describe('settings persistence', () => {
  it('survives a reopen', () => {
    store.saveSettingsJson('{"highContrast":true}')
    store.close()
    store = new Store(dir)
    expect(store.loadSettingsJson()).toContain('highContrast')
  })

  it('starts at the current schema version for a fresh database', () => {
    const db = (store as unknown as { db: { pragma: (s: string, o?: unknown) => unknown } }).db
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION)
  })

it('migrates a legacy database forward', () => {
    store.close()
    // A separate directory: the fresh store above already created the current
    // schema, and the point here is the *pre-versioning* shape.
    const legacyDir = mkdtempSync(join(tmpdir(), 'pano-legacy-'))
    const legacy = new SqliteDatabase(join(legacyDir, 'pano.db'))
    legacy.exec(`
      CREATE TABLE Settings (Id INTEGER PRIMARY KEY, Json TEXT NOT NULL);
      CREATE TABLE Workspaces (
        Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, Path TEXT NOT NULL,
        BackgroundImagePath TEXT NOT NULL DEFAULT '', BackgroundOpacity REAL NOT NULL DEFAULT 1.0,
        OrderIndex INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE ToolWindows (
        Id INTEGER PRIMARY KEY, WorkspaceId INTEGER NOT NULL, Type TEXT NOT NULL, Title TEXT NOT NULL,
        X REAL NOT NULL, Y REAL NOT NULL, Width REAL NOT NULL, Height REAL NOT NULL,
        ShellName TEXT NOT NULL, Nickname TEXT NOT NULL, WorkingDirectory TEXT NOT NULL,
        FOREIGN KEY (WorkspaceId) REFERENCES Workspaces(Id) ON DELETE CASCADE);
      INSERT INTO Workspaces (Name, Path) VALUES ('Legacy', 'C:\\legacy');
    `)
    legacy.close()

    store = new Store(legacyDir)
    const snapshot = store.loadWorkspaces()
    expect(snapshot.workspaces[0].name).toBe('Legacy')
    expect(snapshot.workspaces[0].uid).toMatch(/^[0-9a-f]{32}$/)
    const db = (store as unknown as { db: { pragma: (s: string, o?: unknown) => unknown } }).db
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION)
    // WAL leaves -wal/-shm behind; close first, then remove them explicitly so
    // the temp directory can be cleaned on Windows.
    store.close()
    rmSync(join(legacyDir, 'pano.db-wal'), { force: true })
    rmSync(join(legacyDir, 'pano.db-shm'), { force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  })
})

describe('remote workspaces (schema v7)', () => {
  it('round-trips a workspace bound to an SSH server', () => {
    const ws = workspace({ kind: 'Ssh', serverId: 'srv-1', path: '~/src/app' })
    store.saveWorkspaces({ workspaces: [ws], panes: [] })
    const loaded = store.loadWorkspaces()
    expect(loaded.workspaces[0].kind).toBe('Ssh')
    expect(loaded.workspaces[0].serverId).toBe('srv-1')
    expect(loaded.workspaces[0].path).toBe('~/src/app')
  })

  it('defaults kind and serverId for records that never set them', () => {
    store.saveWorkspaces({ workspaces: [workspace()], panes: [] })
    const loaded = store.loadWorkspaces()
    expect(loaded.workspaces[0].kind).toBe('Local')
    expect(loaded.workspaces[0].serverId).toBe('')
  })

  it('migrates a v6 database: existing workspaces become Local', () => {
    store.close()
    const legacyDir = mkdtempSync(join(tmpdir(), 'pano-v6-'))
    const legacy = new SqliteDatabase(join(legacyDir, 'pano.db'))
    // The schema as v6 left it: everything current except Workspaces.Kind/ServerId.
    legacy.exec(`
      CREATE TABLE Settings (Id INTEGER PRIMARY KEY, Json TEXT NOT NULL);
      CREATE TABLE Workspaces (
        Id INTEGER PRIMARY KEY, Name TEXT NOT NULL, Path TEXT NOT NULL,
        BackgroundImagePath TEXT NOT NULL DEFAULT '', BackgroundOpacity REAL NOT NULL DEFAULT 1.0,
        OrderIndex INTEGER NOT NULL DEFAULT 0, Uid TEXT);
      CREATE TABLE ToolWindows (
        Id INTEGER PRIMARY KEY, WorkspaceId INTEGER NOT NULL, Type TEXT NOT NULL, Title TEXT NOT NULL,
        X REAL NOT NULL, Y REAL NOT NULL, Width REAL NOT NULL, Height REAL NOT NULL,
        ShellName TEXT NOT NULL, Nickname TEXT NOT NULL, WorkingDirectory TEXT NOT NULL,
        Url TEXT NOT NULL DEFAULT '', OrderIndex INTEGER NOT NULL DEFAULT 0,
        Uid TEXT, StartupCommand TEXT NOT NULL DEFAULT '', CommandCompleted INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (WorkspaceId) REFERENCES Workspaces(Id) ON DELETE CASCADE);
      INSERT INTO Workspaces (Name, Path, Uid) VALUES ('Local6', 'C:\\legacy', 'cc');
      PRAGMA user_version = 6;
    `)
    legacy.close()

    store = new Store(legacyDir)
    const snapshot = store.loadWorkspaces()
    expect(snapshot.workspaces[0].kind).toBe('Local')
    expect(snapshot.workspaces[0].serverId).toBe('')
    const db = (store as unknown as { db: { pragma: (s: string, o?: unknown) => unknown } }).db
    expect(db.pragma('user_version', { simple: true })).toBe(CURRENT_SCHEMA_VERSION)

    store.close()
    rmSync(join(legacyDir, 'pano.db-wal'), { force: true })
    rmSync(join(legacyDir, 'pano.db-shm'), { force: true })
    rmSync(legacyDir, { recursive: true, force: true })
  })
})