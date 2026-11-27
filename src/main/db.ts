/**
 * SQLite persistence, a direct port of `Services/DatabaseService.cs`.
 *
 * Same file location (%APPDATA%/Pano/pano.db), same three tables, the same
 * `user_version` migration ladder and the same diff-save semantics: rows are
 * keyed by a stable 32-hex `Uid` so reordering and restarts never orphan panes,
 * and unknown-kind pane rows are retained rather than deleted so a newer or
 * plugin-provided pane kind survives a round trip.
 */
import Database from 'better-sqlite3'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Log } from './util/log'
import { NICKNAME_WORDS } from './util/nickname'
import type { PaneRecord, WorkspaceRecord } from '../shared/types'

const TerminalKind = 'Terminal'
const BrowserKind = 'Browser'

export const CURRENT_SCHEMA_VERSION = 7

const BOOTSTRAP_SQL = `
CREATE TABLE IF NOT EXISTS Settings (
    Id INTEGER PRIMARY KEY,
    Json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS Workspaces (
    Id INTEGER PRIMARY KEY,
    Name TEXT NOT NULL,
    Path TEXT NOT NULL,
    BackgroundImagePath TEXT NOT NULL DEFAULT '',
    BackgroundOpacity REAL NOT NULL DEFAULT 1.0,
    OrderIndex INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ToolWindows (
    Id INTEGER PRIMARY KEY,
    WorkspaceId INTEGER NOT NULL,
    Type TEXT NOT NULL,
    Title TEXT NOT NULL,
    X REAL NOT NULL,
    Y REAL NOT NULL,
    Width REAL NOT NULL,
    Height REAL NOT NULL,
    ShellName TEXT NOT NULL,
    Nickname TEXT NOT NULL,
    WorkingDirectory TEXT NOT NULL,
    Url TEXT NOT NULL DEFAULT '',
    OrderIndex INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (WorkspaceId) REFERENCES Workspaces(Id) ON DELETE CASCADE
);`

interface Migration {
  version: number
  description: string
  apply: (db: Database.Database) => void
  isApplied: (db: Database.Database) => boolean
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  return db
    .prepare(`SELECT name FROM pragma_table_info(?)`)
    .all(table)
    .some((r: unknown) => (r as { name: string }).name === column)
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: 'add ToolWindows.Url',
    apply: (db) => db.exec(`ALTER TABLE ToolWindows ADD COLUMN Url TEXT NOT NULL DEFAULT '';`),
    isApplied: (db) => columnExists(db, 'ToolWindows', 'Url')
  },
  {
    version: 2,
    description: 'add stable Uid columns',
    apply: (db) => {
      db.exec(`ALTER TABLE Workspaces ADD COLUMN Uid TEXT;`)
      db.exec(`ALTER TABLE ToolWindows ADD COLUMN Uid TEXT;`)
      db.exec(`UPDATE Workspaces SET Uid = lower(hex(randomblob(16))) WHERE Uid IS NULL OR Uid = '';`)
      db.exec(`UPDATE ToolWindows SET Uid = lower(hex(randomblob(16))) WHERE Uid IS NULL OR Uid = '';`)
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS IX_Workspaces_Uid ON Workspaces(Uid);`)
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS IX_ToolWindows_Uid ON ToolWindows(Uid);`)
    },
    isApplied: (db) => columnExists(db, 'Workspaces', 'Uid')
  },
  {
    version: 3,
    description: 'add ToolWindows.StartupCommand',
    apply: (db) =>
      db.exec(`ALTER TABLE ToolWindows ADD COLUMN StartupCommand TEXT NOT NULL DEFAULT '';`),
    isApplied: (db) => columnExists(db, 'ToolWindows', 'StartupCommand')
  },
  {
    version: 4,
    description: 'add ToolWindows.CommandCompleted',
    apply: (db) =>
      db.exec(`ALTER TABLE ToolWindows ADD COLUMN CommandCompleted INTEGER NOT NULL DEFAULT 0;`),
    isApplied: (db) => columnExists(db, 'ToolWindows', 'CommandCompleted')
  },
  {
    version: 5,
    description: 'rewrite multi-word pane nicknames as single words',
    /*
     * Earlier builds generated hyphenated names (`willow-brook`, `slate-ridge`)
     * and persisted them, so a returning user kept multi-word nicknames forever
     * after the generator changed. That matters because the nickname is an
     * identifier, not a label: the agent writes it into `run_tool`,
     * `type_in_terminal` and the control API's `/type`, and a hyphen has to
     * survive JSON, shell quoting and the fuzzy resolver on all three paths.
     *
     * `Nickname` is `NOT NULL`, so a name that cannot be salvaged is set to the
     * empty string rather than NULL — writing NULL raises and aborts the entire
     * migration. `Host.loadState` already treats an empty nickname as "mint one",
     * and it mints from the authoritative in-memory set of claimed names, which
     * SQL has no access to.
     */
    apply: (db) => {
      const words = NICKNAME_WORDS
      if (!words.length) return
      const rows = db
        .prepare(`SELECT Id, Nickname FROM ToolWindows ORDER BY Id`)
        .all() as { Id: number; Nickname: string | null }[]
      const update = db.prepare(`UPDATE ToolWindows SET Nickname = ? WHERE Id = ?`)
      const claimed = new Set<string>()

      for (const row of rows) {
        const current = (row.Nickname ?? '').trim().toLowerCase()
        const flat = current.replace(/[^a-z0-9]/g, '')

        let replacement = ''
        if (words.includes(current) && !claimed.has(current)) {
          // Already a single word nobody else holds: keep it, so the user's
          // existing nicknames survive the upgrade untouched.
          replacement = current
        } else if (words.includes(flat) && !claimed.has(flat)) {
          // `slate-ridge` -> `ridge`: a real word that can be taken safely.
          replacement = flat
        }
        // Anything else — an unknown word, a duplicate, a word already claimed by
        // an earlier row — is cleared. Inventing a name here would either not be a
        // word or would collide, and a colliding nickname makes `run_tool`
        // ambiguous between two panes.
        if (replacement) claimed.add(replacement)
        if (replacement !== (row.Nickname ?? '')) update.run(replacement, row.Id)
      }
    },
    /*
     * Applied only when every row already holds a *distinct* single word.
     *
     * Uniqueness is part of the check rather than an afterthought: a database with
     * two panes both called `quill` satisfies a shape test while still needing the
     * migration, and skipping it there would leave the ambiguity in place forever.
     */
    isApplied: (db) => {
      const rows = db.prepare(`SELECT Nickname FROM ToolWindows`).all() as {
        Nickname: string | null
      }[]
      const names = rows.map((r) => (r.Nickname ?? '').trim().toLowerCase())
      const allSingleWords = names.every((n) => /^[a-z]+(\d+)?$/.test(n))
      const allDistinct = new Set(names).size === names.length
      return allSingleWords && allDistinct
    }
  },
  {
    version: 6,
    description: 'add ToolWindows.OrderIndex',
    /*
     * The pane canvas order joins the database.
     *
     * Every row starts at 0 and loads sort by `OrderIndex, Id`, so an existing
     * database keeps its creation order the moment it upgrades — no renumbering
     * can invent a "you had it in the wrong slot" state. The next save renumbers
     * per workspace from the snapshot's order, which is the renderer's canvas
     * order, and a drag or a keyboard move survives the restart from then on.
     */
    apply: (db) =>
      db.exec(`ALTER TABLE ToolWindows ADD COLUMN OrderIndex INTEGER NOT NULL DEFAULT 0;`),
    isApplied: (db) => columnExists(db, 'ToolWindows', 'OrderIndex')
  },
  {
    version: 7,
    description: 'add Workspaces.Kind and ServerId',
    /*
     * Remote workspaces: `Kind` distinguishes 'Local' (default) from 'Ssh'/'Wsl',
     * and `ServerId` points at the AppSettings.remoteServers entry the workspace
     * connects through. Existing rows default to local, so the migration is a
     * pure widening — nothing a user already had can change meaning.
     */
    apply: (db) => {
      db.exec(`ALTER TABLE Workspaces ADD COLUMN Kind TEXT NOT NULL DEFAULT 'Local';`)
      db.exec(`ALTER TABLE Workspaces ADD COLUMN ServerId TEXT NOT NULL DEFAULT '';`)
    },
    isApplied: (db) => columnExists(db, 'Workspaces', 'Kind')
  }
]

function getUserVersion(db: Database.Database): number {
  const row = db.pragma('user_version', { simple: true }) as number
  return typeof row === 'number' ? row : Number(row ?? 0)
}

function setUserVersion(db: Database.Database, version: number): void {
  db.pragma(`user_version = ${Math.trunc(version)}`)
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
    .get(name)
}

function migrate(db: Database.Database, fromVersion: number, upToVersion: number): void {
  for (const migration of MIGRATIONS) {
    if (migration.version <= fromVersion || migration.version > upToVersion) continue
    if (migration.isApplied(db)) {
      Log.info(`Database: migration ${migration.version} (${migration.description}) already applied`)
      continue
    }
    Log.info(`Database: applying migration ${migration.version} (${migration.description})`)
    migration.apply(db)
    Log.info(`Database: migration ${migration.version} done`)
  }
}

function bootstrap(db: Database.Database): number {
  const missing =
    !tableExists(db, 'Settings') || !tableExists(db, 'Workspaces') || !tableExists(db, 'ToolWindows')
  if (missing) {
    db.exec(BOOTSTRAP_SQL)
    return 1
  }
  // Pre-versioning database: stamp v1 rather than re-running a failing ALTER.
  migrate(db, 0, 1)
  return 1
}

export interface StoreSnapshot {
  workspaces: WorkspaceRecord[]
  panes: PaneRecord[]
}

export class Store {
  private readonly db: Database.Database
  private readonly retainedPaneUids = new Set<string>()
  private readonly stmtCache = new Map<string, Database.Statement>()

  constructor(appDataDir: string) {
    if (!existsSync(appDataDir)) mkdirSync(appDataDir, { recursive: true })
    const dbPath = join(appDataDir, 'pano.db')
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.dbPath = dbPath
    this.initialize()
  }

  private stmt(sql: string): Database.Statement {
    let statement = this.stmtCache.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.stmtCache.set(sql, statement)
    }
    return statement
  }

  readonly dbPath: string

  private initialize(): void {
    // The schema migrates as one unit: either every step lands or none does.
    const run = this.db.transaction(() => {
      let version = getUserVersion(this.db)
      if (version === 0) version = bootstrap(this.db)
      if (version < CURRENT_SCHEMA_VERSION) {
        migrate(this.db, version, CURRENT_SCHEMA_VERSION)
        setUserVersion(this.db, CURRENT_SCHEMA_VERSION)
        Log.info(`Database: schema is now at version ${CURRENT_SCHEMA_VERSION}`)
      } else if (version > CURRENT_SCHEMA_VERSION) {
        Log.warn(
          `Database: schema version ${version} is newer than the supported version ${CURRENT_SCHEMA_VERSION}; opening without migrating`
        )
      } else {
        Log.info(`Database: schema up to date at version ${version}`)
      }
    })
    run()
  }

  // ---- settings ----------------------------------------------------------

  loadSettingsJson(): string | null {
    const row = this.stmt(`SELECT Json FROM Settings WHERE Id = 1`).get() as
      | { Json: string }
      | undefined
    return row ? row.Json : null
  }

  saveSettingsJson(json: string): void {
    this.stmt(
      `INSERT INTO Settings (Id, Json) VALUES (1, @json)
       ON CONFLICT(Id) DO UPDATE SET Json = excluded.Json`
    ).run({ json: json ?? '' })
  }

  // ---- workspaces & panes ------------------------------------------------

  loadWorkspaces(): StoreSnapshot {
    // Every column is aliased. SQLite hands back the raw column names
    // (`BackgroundImagePath`, `Type`) and the rest of the app reads camelCase.
    // Without the aliases a loaded workspace is `{ Id, Name, Path }`, which
    // silently fails every `uid` lookup and filters every pane out by kind.
    const workspaces = this.stmt(
      `SELECT Id AS id, Uid AS uid, Name AS name, Path AS path,
              BackgroundImagePath AS backgroundImagePath,
              BackgroundOpacity AS backgroundOpacity,
              OrderIndex AS orderIndex,
              Kind AS kind, ServerId AS serverId
       FROM Workspaces ORDER BY OrderIndex`
    ).all() as WorkspaceRecord[]

    const paneRows = this.stmt(
      `SELECT Id AS id, WorkspaceId AS workspaceId, Uid AS uid, Type AS kind, Title AS title,
              X AS x, Y AS y, Width AS width, Height AS height,
              ShellName AS shellName, Nickname AS nickname,
              WorkingDirectory AS workingDirectory, Url AS url,
              StartupCommand AS startupCommand, CommandCompleted AS commandCompleted,
              OrderIndex AS orderIndex
       FROM ToolWindows WHERE WorkspaceId = ? ORDER BY OrderIndex, Id`
    )

    const panes: PaneRecord[] = []
    for (const ws of workspaces) {
      for (const row of paneRows.all(ws.id) as PaneRecord[]) {
        const kind = String(row.kind ?? 'Pane')
        if (kind !== TerminalKind && kind !== BrowserKind) {
          // Retain, never materialise, and never delete. A pane kind this build
          // does not understand must survive a save/load cycle intact.
          if (row.uid) this.retainedPaneUids.add(row.uid)
          Log.warn(`Database: retained unrecognised pane kind '${kind}' (uid ${row.uid})`)
          continue
        }
        panes.push({
          ...row,
          kind: kind as PaneRecord['kind'],
          // SQLite has no boolean type, so `commandCompleted` arrives as 0/1.
          commandCompleted: !!row.commandCompleted,
          // Stamp the owning workspace's uid: the rowid is only meaningful while
          // this workspace row exists, and a pane re-saved after a reload would
          // otherwise carry no resolvable owner.
          workspaceUid: ws.uid
        })
      }
    }
    return { workspaces, panes }
  }

  saveWorkspaces(snapshot: StoreSnapshot): void {
    const { workspaces, panes } = snapshot
    const save = this.db.transaction(() => {
      const wsIndex = new Map<string, number>()
      for (const r of this.stmt(`SELECT Id, Uid FROM Workspaces`).all() as {
        Id: number
        Uid: string
      }[]) {
        wsIndex.set(r.Uid, r.Id)
      }
      const paneIndex = new Map<string, number>()
      for (const r of this.stmt(`SELECT Id, Uid FROM ToolWindows`).all() as {
        Id: number
        Uid: string
      }[]) {
        paneIndex.set(r.Uid, r.Id)
      }

      const seenWorkspaces = new Set<number>()
      const seenPanes = new Set<number>()

      const insertWorkspace = this.stmt(
        `INSERT INTO Workspaces (Uid, Name, Path, BackgroundImagePath, BackgroundOpacity, OrderIndex, Kind, ServerId)
         VALUES (@uid, @name, @path, @bgPath, @bgOpacity, @orderIndex, @kind, @serverId)`
      )
      const lastRowId = this.stmt(`SELECT last_insert_rowid() AS id`)

      workspaces.forEach((ws, index) => {
        let id = ws.id && wsIndex.get(ws.uid) === ws.id ? ws.id : (wsIndex.get(ws.uid) ?? 0)
        const inserted = !id
        if (inserted) {
          insertWorkspace.run({
            uid: ws.uid,
            name: ws.name,
            path: ws.path,
            bgPath: ws.backgroundImagePath ?? '',
            bgOpacity: ws.backgroundOpacity ?? 1,
            orderIndex: index,
            kind: ws.kind ?? 'Local',
            serverId: ws.serverId ?? ''
          })
          id = (lastRowId.get() as { id: number }).id
          wsIndex.set(ws.uid, id)
        } else {
          this.stmt(
            `UPDATE Workspaces SET Name = @name, Path = @path,
                    BackgroundImagePath = @bgPath, BackgroundOpacity = @bgOpacity,
                    OrderIndex = @orderIndex, Kind = @kind, ServerId = @serverId
             WHERE Id = @id`
          ).run({
            id,
            name: ws.name,
            path: ws.path,
            bgPath: ws.backgroundImagePath ?? '',
            bgOpacity: ws.backgroundOpacity ?? 1,
            orderIndex: index,
            kind: ws.kind ?? 'Local',
            serverId: ws.serverId ?? ''
          })
        }
        ws.id = id
        seenWorkspaces.add(id)
      })

      const insertPane = this.stmt(
        `INSERT INTO ToolWindows
           (WorkspaceId, Uid, Type, Title, X, Y, Width, Height, ShellName, Nickname,
            WorkingDirectory, Url, StartupCommand, CommandCompleted, OrderIndex)
         VALUES
           (@workspaceId, @uid, @kind, @title, @x, @y, @width, @height, @shellName, @nickname,
            @workingDirectory, @url, @startupCommand, @commandCompleted, @orderIndex)`
      )
      const updatePane = this.stmt(
        `UPDATE ToolWindows SET WorkspaceId = @workspaceId, Uid = @uid, Type = @kind,
            Title = @title, X = @x, Y = @y, Width = @width, Height = @height,
            ShellName = @shellName, Nickname = @nickname, WorkingDirectory = @workingDirectory,
            Url = @url, StartupCommand = @startupCommand, CommandCompleted = @commandCompleted,
            OrderIndex = @orderIndex
         WHERE Id = @id`
      )

      /*
       * OrderIndex is the canvas order, renumbered from the snapshot on every
       * save: the position inside *its own workspace* in snapshot order, which
       * is the order the renderer keeps `paneOrder` in. A load then replays the
       * user's arrangement (`ORDER BY OrderIndex, Id`), so a drag or a keyboard
       * move survives the restart.
       */
      const orderCounters = new Map<string, number>()

      for (const pane of panes) {
        // Resolve the owning workspace through its uid, never through the pane's
        // cached `workspaceId`: a workspace that has not been written yet has
        // rowid 0, and inserting against it trips the foreign key.
        const workspaceUid = pane.workspaceUid
        const resolvedWorkspaceId = workspaceUid ? (wsIndex.get(workspaceUid) ?? 0) : pane.workspaceId
        if (!resolvedWorkspaceId || !seenWorkspaces.has(resolvedWorkspaceId)) {
          // Skip an orphan rather than letting the FK abort the transaction,
          // which would discard *every* other pane's geometry. One bad row must
          // not cost the user their whole layout.
          Log.warn(
            `Database: skipped pane ${pane.uid} — its workspace ${workspaceUid ?? pane.workspaceId} does not exist`
          )
          continue
        }
        pane.workspaceId = resolvedWorkspaceId
        // The position inside its own workspace, in snapshot order.
        const slot = orderCounters.get(pane.workspaceUid ?? '') ?? 0
        orderCounters.set(pane.workspaceUid ?? '', slot + 1)

        const params = {
          workspaceId: resolvedWorkspaceId,
          uid: pane.uid,
          kind: pane.kind,
          title: pane.title ?? '',
          x: pane.x ?? 0,
          y: pane.y ?? 0,
          width: pane.width ?? 420,
          height: pane.height ?? 300,
          shellName: pane.shellName ?? '',
          nickname: pane.nickname ?? '',
          workingDirectory: pane.workingDirectory ?? '',
          url: pane.url ?? '',
          startupCommand: pane.startupCommand ?? '',
          // An ordinary terminal always stores 0 even when it completed.
          commandCompleted: pane.startupCommand ? (pane.commandCompleted ? 1 : 0) : 0,
          orderIndex: slot
        }
        let id = pane.id && paneIndex.get(pane.uid) === pane.id ? pane.id : (paneIndex.get(pane.uid) ?? 0)
        if (!id) {
          insertPane.run(params)
          id = (lastRowId.get() as { id: number }).id
          paneIndex.set(pane.uid, id)
        } else {
          updatePane.run({ ...params, id })
        }
        pane.id = id
        seenPanes.add(id)
      }

      for (const [uid, id] of paneIndex) {
        if (seenPanes.has(id)) continue
        if (this.retainedPaneUids.has(uid)) continue
        this.stmt(`DELETE FROM ToolWindows WHERE Id = ?`).run(id)
      }
      for (const [, id] of wsIndex) {
        if (seenWorkspaces.has(id)) continue
        this.stmt(`DELETE FROM Workspaces WHERE Id = ?`).run(id)
      }
    })

    try {
      save()
    } catch (err) {
      Log.error('Database: saving workspaces failed; no changes were committed', err)
      throw err
    }
  }

  close(): void {
    try {
      this.stmtCache.clear()
      this.db.close()
    } catch {
      /* already closed */
    }
  }
}
