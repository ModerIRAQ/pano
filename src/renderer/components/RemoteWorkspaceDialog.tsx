/**
 * The remote-workspace wizard: pick a server, edit its connection, browse its
 * filesystem, open a folder as a workspace.
 *
 * Three steps share one modal because they are one job — the user came here to
 * get a workspace open, not to administer servers. Editing exists only so a
 * server can be made to work *on the way through*: it is reachable from the
 * picker and hands back to the browser the moment it saves.
 *
 * Two security rules the whole file keeps:
 *  - `encryptedSecret` never leaves the store — the renderer only ever sends a
 *    *plaintext* secret the user just typed, and main re-encrypts it.
 *  - "Save" is gated on a successful test of the *current* draft, so a broken
 *    server can never be written by accident.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ArrowUp,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Home,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  Trash2,
  X
} from 'lucide-react'
import type {
  RemoteDirEntry,
  RemoteServer,
  RemoteTestResult,
  SshConfigHost
} from '@shared/types'
import { defaultRemoteServer } from '@shared/remote'
import { useStore, type RemoteDialogState } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'
import {
  addedToast,
  joinRemotePath,
  parentRemotePath,
  pathBreadcrumbs,
  serverSubtitle,
  touchesConnectionField,
  typeAheadMatch
} from '@renderer/util/remote'

/** Session-only test cache, so re-opening the picker does not re-probe every box. */
const testCache = new Map<string, 'testing' | 'ok' | 'fail'>()

const KNOWN_SHELLS = ['bash', 'zsh', 'fish']

type PickRow =
  | { kind: 'saved'; server: RemoteServer; key: string }
  | { kind: 'config'; host: SshConfigHost; key: string }
  | { kind: 'wsl'; distro: string; key: string }

export function RemoteWorkspaceDialog(): JSX.Element {
  const dialog = useStore((s) => s.remoteDialog)
  const servers = useStore((s) => s.settings.remoteServers)
  const setRemoteDialog = useStore((s) => s.setRemoteDialog)
  const closeRemoteDialog = useStore((s) => s.closeRemoteDialog)

  /*
   * Escape: step back through the wizard; on the first step it closes. The
   * listener is capture-phase so the keystroke cannot reach an xterm or any
   * other element that would otherwise eat it first.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!dialog || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (dialog.step === 'pick') useStore.getState().closeRemoteDialog()
      else setRemoteDialog({ step: 'pick' })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [dialog, setRemoteDialog])

  return (
    <AnimatePresence>
      {dialog && (
        <motion.div
          className="rw-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE.out }}
        >
          <motion.div
            className="rw-dialog glass"
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            role="dialog"
            aria-modal="true"
            aria-label="Add remote workspace"
          >
            <header className="rw-head">
              <span className="rw-title">
                {dialog.step === 'pick' && 'Add remote workspace'}
                {dialog.step === 'edit' && (dialog.draft?.name ? `Edit ${dialog.draft.name}` : 'New server')}
                {dialog.step === 'browse' && (servers.find((s) => s.id === dialog.serverId)?.name || 'Browse server')}
              </span>
              <button className="icon-btn" onClick={closeRemoteDialog} aria-label="Close">
                <X size={13} strokeWidth={1.75} />
              </button>
            </header>
            {dialog.step === 'pick' && <PickStep servers={servers} focus={dialog.focus} />}
            {dialog.step === 'edit' && dialog.draft && <EditStep dialog={dialog} />}
            {dialog.step === 'browse' && <BrowseStep dialog={dialog} />}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

// ---------------------------------------------------------------------------
// step 1 — pick
// ---------------------------------------------------------------------------

function PickStep({ servers, focus }: { servers: RemoteServer[]; focus?: 'wsl' }): JSX.Element {
  const setRemoteDialog = useStore((s) => s.setRemoteDialog)
  const [configHosts, setConfigHosts] = useState<SshConfigHost[] | null>(null)
  const [distros, setDistros] = useState<string[] | null>(null)
  const [sel, setSel] = useState(0)
  const [removing, setRemoving] = useState<string | null>(null)
  const [, forceRender] = useState(0)

  /*
   * Load ~/.ssh/config hosts and WSL distros once when the picker mounts so
   * unrelated settings pushes never re-spawn `wsl.exe -l`.
   */
  useEffect(() => {
    let alive = true
    void window.pano.remote.sshConfigHosts().then((hosts) => alive && setConfigHosts(hosts))
    void window.pano.remote.wslDistros().then((list) => alive && setDistros(list))
    return () => {
      alive = false
    }
  }, [])

  /*
   * Probe every saved SSH server once per session, in the background. WSL is
   * excluded — distros are local and instant, and a pointless `wsl -l` per row
   * is the slowest thing on the list. Always settle `testCache` even if the
   * picker unmounts mid-probe so a row is never stranded in 'testing'.
   */
  const sshServerIds = useMemo(
    () => servers.filter((s) => s.kind === 'Ssh').map((s) => s.id).join(','),
    [servers]
  )
  useEffect(() => {
    let alive = true
    const currentServers = useStore.getState().settings.remoteServers
    for (const server of currentServers) {
      if (server.kind !== 'Ssh' || testCache.has(server.id)) continue
      testCache.set(server.id, 'testing')
      void window.pano.remote.test(server).then(
        (result) => {
          testCache.set(server.id, result.ok ? 'ok' : 'fail')
          if (alive) forceRender((n) => n + 1)
        },
        () => {
          testCache.set(server.id, 'fail')
          if (alive) forceRender((n) => n + 1)
        }
      )
    }
    return () => {
      alive = false
    }
  }, [sshServerIds])

  const savedAliases = useMemo(
    () => new Set(servers.map((s) => s.sshConfigAlias.toLowerCase()).filter(Boolean)),
    [servers]
  )
  const savedDistros = useMemo(
    () => new Set(servers.filter((s) => s.kind === 'Wsl').map((s) => s.distro.toLowerCase())),
    [servers]
  )

  const rows = useMemo<PickRow[]>(() => {
    const out: PickRow[] = []
    for (const server of servers) out.push({ kind: 'saved', server, key: `saved:${server.id}` })
    for (const host of configHosts ?? []) {
      if (savedAliases.has(host.alias.toLowerCase())) continue
      out.push({ kind: 'config', host, key: `config:${host.alias}` })
    }
    for (const distro of distros ?? []) {
      if (savedDistros.has(distro.toLowerCase())) continue
      out.push({ kind: 'wsl', distro, key: `wsl:${distro}` })
    }
    return out
  }, [servers, configHosts, distros, savedAliases, savedDistros])

  const selected = rows[Math.min(sel, rows.length - 1)] ?? null

  // "WSL folder…" pre-selects the first distro row once the lists resolve.
  const focused = useRef(false)
  useEffect(() => {
    if (focus !== 'wsl' || focused.current) return
    const idx = rows.findIndex((r) => r.kind === 'wsl')
    if (idx >= 0) {
      focused.current = true
      setSel(idx)
    }
  }, [focus, rows])

  const next = useCallback(
    (row: PickRow | null): void => {
      if (!row) return
      if (row.kind === 'saved') {
        setRemoteDialog({ step: 'browse', serverId: row.server.id })
      } else if (row.kind === 'config') {
        const h = row.host
        const draft: RemoteServer = {
          ...defaultRemoteServer('Ssh'),
          name: h.alias,
          sshConfigAlias: h.alias,
          host: h.hostName || h.alias,
          username: h.user,
          port: h.port || 22,
          keyPath: h.identityFile,
          authMethod: h.identityFile ? 'key' : 'agent',
          jumpHost: h.proxyJump
        }
        setRemoteDialog({ step: 'edit', draft })
      } else {
        // A WSL distro needs no connection editing — save it and browse.
        const draft: RemoteServer = {
          ...defaultRemoteServer('Wsl'),
          name: row.distro,
          distro: row.distro,
          defaultPath: '~'
        }
        void window.pano.remote.saveServer(draft).then((settings) => {
          useStore.getState().replaceSettings(settings)
          setRemoteDialog({ step: 'browse', serverId: draft.id })
        })
      }
    },
    [setRemoteDialog]
  )

  // Row selection follows the arrow keys; Enter commits, like a list control.
  const onListKey = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSel((i) => Math.min(i + 1, rows.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSel((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      next(selected)
    }
  }

  const removeServer = async (id: string): Promise<void> => {
    const settings = await window.pano.remote.deleteServer(id)
    useStore.getState().replaceSettings(settings)
    setRemoving(null)
  }

  const selectedSaved =
    selected?.kind === 'saved' ? selected.server : null

  return (
    <div className="rw-body" onKeyDown={onListKey}>
      <div className="rw-pick-scroll">
        <span className="rw-section">Saved servers</span>
        {servers.length === 0 && <span className="rw-empty">No saved servers yet.</span>}
        {servers.map((server, i) => {
          const status = testCache.get(server.id) ?? 'untested'
          return (
            <div
              key={server.id}
              className={`rw-row${selected?.key === `saved:${server.id}` ? ' is-selected' : ''}`}
              onClick={() => setSel(i)}
              onDoubleClick={() => next({ kind: 'saved', server, key: '' })}
              role="option"
              aria-selected={selected?.key === `saved:${server.id}`}
              tabIndex={0}
            >
              <span className="rw-row-icon" aria-hidden>
                {server.kind === 'Wsl' ? <Box size={14} strokeWidth={1.75} /> : <Server size={14} strokeWidth={1.75} />}
              </span>
              <span className="rw-row-text">
                <span className="rw-row-name">{server.name || server.host || server.distro}</span>
                <span className="rw-row-sub">{serverSubtitle(server)}</span>
              </span>
              <span
                className={`rw-status${status === 'ok' ? ' is-ok' : ''}${status === 'fail' ? ' is-fail' : ''}${status === 'testing' ? ' is-testing' : ''}`}
                title={status === 'testing' ? 'Testing…' : status === 'ok' ? 'Reachable' : status === 'fail' ? 'Unreachable' : 'Not tested'}
                aria-hidden
              />
            </div>
          )
        })}

        {configHosts && configHosts.some((h) => !savedAliases.has(h.alias.toLowerCase())) && (
          <>
            <span className="rw-section">From ~/.ssh/config</span>
            {configHosts
              .filter((h) => !savedAliases.has(h.alias.toLowerCase()))
              .map((host, i) => {
                const key = `config:${host.alias}`
                const index = servers.length + i
                return (
                  <div
                    key={key}
                    className={`rw-row${selected?.key === key ? ' is-selected' : ''}`}
                    onClick={() => setSel(index)}
                    onDoubleClick={() => next({ kind: 'config', host, key })}
                    role="option"
                    aria-selected={selected?.key === key}
                    tabIndex={0}
                  >
                    <span className="rw-row-icon" aria-hidden>
                      <FileText size={14} strokeWidth={1.75} />
                    </span>
                    <span className="rw-row-text">
                      <span className="rw-row-name">{host.alias}</span>
                      <span className="rw-row-sub">
                        {host.user ? `${host.user}@` : ''}
                        {host.hostName || host.alias}
                        {host.port && host.port !== 22 ? `:${host.port}` : ''}
                      </span>
                    </span>
                  </div>
                )
              })}
          </>
        )}

        {distros && distros.some((d) => !savedDistros.has(d.toLowerCase())) && (
          <>
            <span className="rw-section">WSL distributions</span>
            {distros
              .filter((d) => !savedDistros.has(d.toLowerCase()))
              .map((distro, i) => {
                const key = `wsl:${distro}`
                const index =
                  servers.length +
                  (configHosts?.filter((h) => !savedAliases.has(h.alias.toLowerCase())).length ?? 0) +
                  i
                return (
                  <div
                    key={key}
                    className={`rw-row${selected?.key === key ? ' is-selected' : ''}`}
                    onClick={() => setSel(index)}
                    onDoubleClick={() => next({ kind: 'wsl', distro, key })}
                    role="option"
                    aria-selected={selected?.key === key}
                    tabIndex={0}
                  >
                    <span className="rw-row-icon" aria-hidden>
                      <Box size={14} strokeWidth={1.75} />
                    </span>
                    <span className="rw-row-text">
                      <span className="rw-row-name">{distro}</span>
                      <span className="rw-row-sub">WSL distribution</span>
                    </span>
                  </div>
                )
              })}
          </>
        )}
      </div>

      <footer className="rw-foot">
        <button
          className="btn btn-ghost"
          onClick={() =>
            setRemoteDialog({ step: 'edit', draft: defaultRemoteServer('Ssh') })
          }
        >
          <Plus size={13} strokeWidth={2} /> Add server
        </button>
        <span className="rw-foot-spacer" />
        {selectedSaved && (
          <>
            {selectedSaved.kind === 'Ssh' && (
              <button
                className="btn btn-ghost"
                onClick={() =>
                  setRemoteDialog({ step: 'edit', draft: { ...selectedSaved }, serverId: selectedSaved.id })
                }
              >
                <Pencil size={12} strokeWidth={1.75} /> Edit
              </button>
            )}
            {removing === selectedSaved.id ? (
              <button
                className="btn btn-danger"
                onClick={() => void removeServer(selectedSaved.id)}
              >
                Remove {selectedSaved.name || selectedSaved.host}?
              </button>
            ) : (
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setRemoving(selectedSaved.id)
                  window.setTimeout(() => setRemoving((r) => (r === selectedSaved.id ? null : r)), 4000)
                }}
              >
                <Trash2 size={12} strokeWidth={1.75} /> Remove
              </button>
            )}
          </>
        )}
        <button className="btn btn-accent" disabled={!selected} onClick={() => next(selected)}>
          Next <ChevronRight size={13} strokeWidth={2} />
        </button>
      </footer>
    </div>
  )
}

// ---------------------------------------------------------------------------
// step 2 — edit
// ---------------------------------------------------------------------------

function EditStep({ dialog }: { dialog: RemoteDialogState }): JSX.Element {
  const setRemoteDialog = useStore((s) => s.setRemoteDialog)
  const servers = useStore((s) => s.settings.remoteServers)
  const pushToast = useStore((s) => s.pushToast)

  const [draft, setDraft] = useState<RemoteServer>(dialog.draft!)
  const [secret, setSecret] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  const [result, setResult] = useState<RemoteTestResult | null>(null)
  const [installing, setInstalling] = useState(false)
  const [customShell, setCustomShell] = useState(
    draft.shell && !KNOWN_SHELLS.includes(draft.shell)
  )

  /*
   * The step stays mounted while the store hands it a different server (rail
   * "Edit server…" with the dialog already open, a test re-run after trusting
   * a key) — identity, not id, is the signal: a new object is a new draft,
   * user edits to the same object are not.
   */
  const lastDraft = useRef(dialog.draft)
  useEffect(() => {
    if (!dialog.draft || dialog.draft === lastDraft.current) return
    lastDraft.current = dialog.draft
    setDraft(dialog.draft)
    setSecret('')
    setTested(false)
    setResult(null)
    setCustomShell(!!dialog.draft.shell && !KNOWN_SHELLS.includes(dialog.draft.shell))
  }, [dialog.draft])

  const stored = servers.find((s) => s.id === draft.id)
  const isNew = !stored
  const isAlias = !!draft.sshConfigAlias
  const hasStoredSecret = !!stored?.encryptedSecret
  const isWsl = draft.kind === 'Wsl'

  const update = (patch: Partial<RemoteServer>): void => {
    setDraft((d) => ({ ...d, ...patch }))
    if (touchesConnectionField(patch)) {
      setTested(false)
      setResult(null)
    }
  }

  const portValid = Number.isInteger(draft.port) && draft.port >= 1 && draft.port <= 65535
  const hostValid = isWsl ? !!draft.distro.trim() : isAlias || !!draft.host.trim()
  const userValid = isWsl || !!draft.username.trim()
  const valid = portValid && hostValid && userValid

  const runTest = async (): Promise<RemoteTestResult> => {
    setTesting(true)
    try {
      const outcome = await window.pano.remote.test(draft, secret || undefined)
      setResult(outcome)
      setTested(outcome.ok)
      return outcome
    } finally {
      setTesting(false)
    }
  }

  const trustAndRetest = async (): Promise<void> => {
    await window.pano.remote.trustHostKey(draft)
    await runTest()
  }

  const save = async (): Promise<void> => {
    /*
     * secret semantics: a typed value replaces; empty on a stored server keeps
     * (undefined); empty on a brand-new password/key server writes '' so no
     * stale ciphertext can linger.
     */
    const secretForSave = secret ? secret : isNew ? '' : undefined
    const settings = await window.pano.remote.saveServer(draft, secretForSave)
    useStore.getState().replaceSettings(settings)
    setRemoteDialog({ step: 'browse', serverId: draft.id })
  }

  const installKey = async (): Promise<void> => {
    setInstalling(true)
    try {
      const outcome = await window.pano.remote.installKey(draft, secret)
      if (!outcome.ok) {
        pushToast('error', outcome.result)
        return
      }
      const next: RemoteServer = {
        ...draft,
        authMethod: 'key',
        keyPath: outcome.keyPath ?? draft.keyPath
      }
      setDraft(next)
      setSecret('')
      const settings = await window.pano.remote.saveServer(next, '')
      useStore.getState().replaceSettings(settings)
      pushToast('success', 'Key installed — password no longer needed')
      setTesting(true)
      const outcome2 = await window.pano.remote.test(next)
      setResult(outcome2)
      setTested(outcome2.ok)
      setTesting(false)
    } finally {
      setInstalling(false)
    }
  }

  const secretPlaceholder = hasStoredSecret ? 'Saved — leave blank to keep' : ''

  return (
    <div className="rw-body rw-edit">
      <div className="rw-pick-scroll">
        <label className="rw-field">
          <span className="rw-label">Display name</span>
          <input
            className="rw-input"
            value={draft.name}
            placeholder={isWsl ? draft.distro : draft.host || 'My server'}
            onChange={(e) => update({ name: e.target.value })}
          />
        </label>

        {isWsl ? (
          <label className="rw-field">
            <span className="rw-label">Distribution</span>
            <input
              className="rw-input"
              value={draft.distro}
              onChange={(e) => update({ distro: e.target.value })}
            />
          </label>
        ) : (
          <>
            <div className="rw-field-row">
              <label className="rw-field is-grow">
                <span className="rw-label">Host</span>
                <input
                  className={`rw-input${!hostValid ? ' is-invalid' : ''}`}
                  value={draft.host}
                  readOnly={isAlias}
                  title={isAlias ? 'Managed by ~/.ssh/config' : undefined}
                  onChange={(e) => update({ host: e.target.value })}
                />
              </label>
              <label className="rw-field" style={{ width: 90 }}>
                <span className="rw-label">Port</span>
                <input
                  className={`rw-input${!portValid ? ' is-invalid' : ''}`}
                  value={draft.port}
                  readOnly={isAlias}
                  title={isAlias ? 'Managed by ~/.ssh/config' : undefined}
                  onChange={(e) => update({ port: Number.parseInt(e.target.value, 10) || 0 })}
                />
              </label>
            </div>
            {isAlias && <span className="rw-hint">Managed by ~/.ssh/config</span>}
            {!isAlias && !hostValid && <span className="rw-error">Host is required.</span>}
            {!portValid && <span className="rw-error">Port must be 1–65535.</span>}

            <label className="rw-field">
              <span className="rw-label">Username</span>
              <input
                className={`rw-input${!userValid ? ' is-invalid' : ''}`}
                value={draft.username}
                readOnly={isAlias}
                title={isAlias ? 'Managed by ~/.ssh/config' : undefined}
                onChange={(e) => update({ username: e.target.value })}
              />
            </label>
            {!userValid && <span className="rw-error">Username is required.</span>}

            <span className="rw-label">Authentication</span>
            <div className="rw-segmented" role="radiogroup" aria-label="Authentication method">
              {(['agent', 'key', 'password'] as const).map((method) => (
                <button
                  key={method}
                  role="radio"
                  aria-checked={draft.authMethod === method}
                  className={`rw-segment${draft.authMethod === method ? ' is-active' : ''}`}
                  onClick={() => update({ authMethod: method })}
                >
                  {method === 'agent' ? 'Agent' : method === 'key' ? 'Key file' : 'Password'}
                </button>
              ))}
            </div>

            {draft.authMethod === 'key' && (
              <>
                <label className="rw-field">
                  <span className="rw-label">Private key</span>
                  <span className="rw-input-row">
                    <input
                      className="rw-input"
                      value={draft.keyPath}
                      readOnly={isAlias}
                      title={isAlias ? 'Managed by ~/.ssh/config' : undefined}
                      placeholder="~/.ssh/id_ed25519"
                      onChange={(e) => update({ keyPath: e.target.value })}
                    />
                    {!isAlias && (
                      <button
                        className="btn btn-ghost"
                        onClick={() => {
                          void window.pano.remote.pickKeyFile().then((path) => {
                            if (path) update({ keyPath: path })
                          })
                        }}
                      >
                        Browse…
                      </button>
                    )}
                  </span>
                </label>
                <label className="rw-field">
                  <span className="rw-label">Key passphrase</span>
                  <input
                    className="rw-input"
                    type="password"
                    value={secret}
                    placeholder={secretPlaceholder}
                    onChange={(e) => {
                      setSecret(e.target.value)
                      setTested(false)
                    }}
                  />
                </label>
              </>
            )}

            {draft.authMethod === 'password' && (
              <label className="rw-field">
                <span className="rw-label">Password</span>
                <input
                  className="rw-input"
                  type="password"
                  value={secret}
                  placeholder={secretPlaceholder}
                  onChange={(e) => {
                    setSecret(e.target.value)
                    setTested(false)
                  }}
                />
              </label>
            )}
          </>
        )}

        <button className="rw-advanced-toggle" onClick={() => setAdvanced((a) => !a)}>
          <ChevronDown
            size={12}
            strokeWidth={2}
            style={{ transform: advanced ? 'rotate(180deg)' : undefined }}
          />
          Advanced
        </button>
        {advanced && (
          <div className="rw-advanced">
            {!isWsl && (
              <label className="rw-field">
                <span className="rw-label">Jump host</span>
                <input
                  className="rw-input"
                  value={draft.jumpHost}
                  readOnly={isAlias}
                  title={isAlias ? 'Managed by ~/.ssh/config' : undefined}
                  placeholder="user@bastion:22"
                  onChange={(e) => update({ jumpHost: e.target.value })}
                />
              </label>
            )}
            <label className="rw-field">
              <span className="rw-label">Remote shell</span>
              <span className="rw-input-row">
                <select
                  className="rw-input"
                  value={customShell ? '__other' : draft.shell || ''}
                  onChange={(e) => {
                    if (e.target.value === '__other') {
                      setCustomShell(true)
                      update({ shell: '' })
                    } else {
                      setCustomShell(false)
                      update({ shell: e.target.value })
                    }
                  }}
                >
                  <option value="">Auto ($SHELL)</option>
                  {KNOWN_SHELLS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                  <option value="__other">Other…</option>
                </select>
                {customShell && (
                  <input
                    className="rw-input"
                    value={draft.shell}
                    placeholder="nushell"
                    onChange={(e) => update({ shell: e.target.value })}
                  />
                )}
              </span>
            </label>
            <label className="rw-field">
              <span className="rw-label">Startup command</span>
              <input
                className="rw-input"
                value={draft.startupCommand}
                placeholder="source venv/bin/activate"
                onChange={(e) => update({ startupCommand: e.target.value })}
              />
            </label>
            <div className="rw-field-row">
              <label className="rw-field is-grow">
                <span className="rw-label">Keep-alive (seconds, 0 = off)</span>
                <input
                  className="rw-input"
                  value={draft.keepAliveSeconds}
                  onChange={(e) =>
                    update({ keepAliveSeconds: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })
                  }
                />
              </label>
              {!isWsl && (
                <label className="rw-field rw-check">
                  <input
                    type="checkbox"
                    checked={draft.forwardAgent}
                    onChange={(e) => update({ forwardAgent: e.target.checked })}
                  />
                  <span className="rw-label">Forward agent</span>
                </label>
              )}
            </div>
            <label className="rw-field">
              <span className="rw-label">Default folder</span>
              <input
                className="rw-input"
                value={draft.defaultPath}
                placeholder="~"
                onChange={(e) => update({ defaultPath: e.target.value })}
              />
            </label>
            <label className="rw-field">
              <span className="rw-label">Environment (KEY=VALUE per line)</span>
              <textarea
                className="rw-input rw-textarea"
                value={draft.env}
                rows={3}
                onChange={(e) => update({ env: e.target.value })}
              />
            </label>
          </div>
        )}

        {result && !result.ok && result.error?.code === 'hostkey-unknown' && result.hostKey && (
          <div className="rw-test-card is-warn">
            <span className="rw-test-line">
              <ShieldAlert size={13} strokeWidth={1.9} /> First connection to{' '}
              {draft.host || draft.sshConfigAlias}. Verify the fingerprint:
            </span>
            <code className="rw-fingerprint">
              {result.hostKey.keyType} {result.hostKey.fingerprint}
            </code>
            <button className="btn btn-accent btn-xs" onClick={() => void trustAndRetest()}>
              <KeyRound size={12} strokeWidth={1.9} /> Trust and continue
            </button>
          </div>
        )}
        {result && !result.ok && result.error?.code === 'hostkey-mismatch' && (
          <div className="rw-test-card is-bad">
            <span className="rw-test-line">
              <ShieldAlert size={13} strokeWidth={1.9} /> The host key changed. If the server was
              reinstalled, remove its old line from ~/.ssh/known_hosts.
            </span>
            {result.hostKey && (
              <code className="rw-fingerprint">
                {result.hostKey.keyType} {result.hostKey.fingerprint}
              </code>
            )}
          </div>
        )}
        {result && result.ok && result.info && (
          <div className="rw-test-card is-ok">
            <span className="rw-test-line">
              <Check size={13} strokeWidth={2} /> Connected · {result.info.os}
              {result.info.shell ? ` · ${result.info.shell}` : ''}
              {result.info.home ? ` · home ${result.info.home}` : ''}
            </span>
          </div>
        )}
        {result && !result.ok && result.error && !result.error.code.startsWith('hostkey') && (
          <div className="rw-test-card is-bad">
            <span className="rw-test-line">{result.error.message}</span>
          </div>
        )}

        {draft.authMethod === 'password' && tested && !isWsl && (
          <button className="btn btn-ghost" disabled={installing} onClick={() => void installKey()}>
            {installing ? <Loader2 size={12} className="rw-spin" /> : <KeyRound size={12} strokeWidth={1.9} />}
            Install my public key on this server
          </button>
        )}
      </div>

      <footer className="rw-foot">
        <button className="btn btn-ghost" onClick={() => setRemoteDialog({ step: 'pick' })}>
          Back
        </button>
        <button className="btn btn-ghost" disabled={testing || !valid} onClick={() => void runTest()}>
          {testing ? <Loader2 size={12} className="rw-spin" /> : null}
          Test connection
        </button>
        <span className="rw-foot-spacer" />
        <button
          className="btn btn-accent"
          disabled={!valid || !tested}
          title={!tested ? 'Test the connection first' : undefined}
          onClick={() => void save()}
        >
          Save
        </button>
      </footer>
    </div>
  )
}

// ---------------------------------------------------------------------------
// step 3 — browse
// ---------------------------------------------------------------------------

function BrowseStep({ dialog }: { dialog: RemoteDialogState }): JSX.Element {
  const setRemoteDialog = useStore((s) => s.setRemoteDialog)
  const closeRemoteDialog = useStore((s) => s.closeRemoteDialog)
  const server = useStore((s) =>
    s.settings.remoteServers.find((srv) => srv.id === dialog.serverId)
  )
  const serverId = server?.id ?? null
  const defaultPathRef = useRef(server?.defaultPath || '~')
  defaultPathRef.current = server?.defaultPath || '~'
  const pushToast = useStore((s) => s.pushToast)

  const [path, setPath] = useState('')
  const [inputPath, setInputPath] = useState('')
  const [entries, setEntries] = useState<RemoteDirEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showFiles, setShowFiles] = useState(false)
  const [sel, setSel] = useState(0)
  const [mkdirName, setMkdirName] = useState<string | null>(null)
  const typeAhead = useRef({ text: '', at: 0 })
  const reqSeqRef = useRef(0)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  /*
   * Keyed on `serverId` rather than the `server` object reference: any
   * `settings:changed` push replaces the `remoteServers` array with fresh
   * objects, which must never re-fetch or reset the folder the user navigated to.
   */
  const navigate = useCallback(
    async (to: string): Promise<void> => {
      if (!serverId) return
      const seq = ++reqSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const listing = await window.pano.remote.listDir(serverId, to)
        if (!aliveRef.current || reqSeqRef.current !== seq) return
        if (!listing.ok) {
          setError(listing.error || 'Could not list that folder.')
          setEntries([])
        } else {
          setPath(listing.path)
          setInputPath(listing.path)
          setEntries(listing.entries)
          setSel(0)
        }
      } catch (err) {
        if (!aliveRef.current || reqSeqRef.current !== seq) return
        setError(err instanceof Error ? err.message : 'Could not list that folder.')
        setEntries([])
      } finally {
        if (aliveRef.current && reqSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [serverId]
  )

  useEffect(() => {
    if (serverId) void navigate(defaultPathRef.current)
  }, [serverId, navigate])

  const visible = useMemo(
    () => entries.filter((e) => e.isDir || showFiles),
    [entries, showFiles]
  )
  const selected = visible[Math.min(sel, visible.length - 1)] ?? null

  const open = (entry: RemoteDirEntry | null): void => {
    if (!entry || !entry.isDir) return
    void navigate(joinRemotePath(path, entry.name))
  }

  const onListKey = (event: React.KeyboardEvent): void => {
    if (mkdirName !== null) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSel((i) => Math.min(i + 1, visible.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setSel((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      open(selected)
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      void navigate(parentRemotePath(path))
    } else if (event.key.length === 1 && /[\w.-]/.test(event.key)) {
      // Type-ahead: letters accumulate for a beat, then reset.
      const now = Date.now()
      if (now - typeAhead.current.at > 900) typeAhead.current.text = ''
      typeAhead.current.at = now
      typeAhead.current.text += event.key
      const hit = visible.findIndex((e) => typeAheadMatch(e.name, typeAhead.current.text))
      if (hit >= 0) setSel(hit)
    }
  }

  const mkdir = async (): Promise<void> => {
    const name = (mkdirName ?? '').trim()
    setMkdirName(null)
    if (!name || !server) return
    const outcome = await window.pano.remote.mkdir(server.id, joinRemotePath(path, name))
    if (!outcome.ok) {
      pushToast('error', outcome.result)
      return
    }
    await navigate(path)
    const index = visible.findIndex((e) => e.name === name && e.isDir)
    if (index >= 0) setSel(index)
  }

  const [opening, setOpening] = useState(false)
  const openWorkspace = async (): Promise<void> => {
    if (!server || opening) return
    setOpening(true)
    try {
      await window.pano.workspaces.addRemote({ serverId: server.id, path })
      const { workspaces } = await window.pano.workspaces.load()
      useStore.setState({ workspaces })
      pushToast('success', addedToast(server, path))
      closeRemoteDialog()
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not add the workspace.')
      setOpening(false)
    }
  }

  if (!server) {
    return (
      <div className="rw-body">
        <div className="rw-error">The server for this workspace was removed.</div>
        <footer className="rw-foot">
          <button className="btn btn-ghost" onClick={() => setRemoteDialog({ step: 'pick' })}>
            Back
          </button>
        </footer>
      </div>
    )
  }

  const crumbs = pathBreadcrumbs(path)

  return (
    <div className="rw-body" onKeyDown={onListKey} tabIndex={-1}>
      <div className="rw-pathbar">
        <span className="rw-crumbs">
          {crumbs.map((crumb) => (
            <span key={crumb.path} className="rw-crumb-wrap">
              {crumb.sepBefore && <span className="rw-crumb-sep">/</span>}
              <button className="rw-crumb" onClick={() => void navigate(crumb.path)}>
                {crumb.label}
              </button>
            </span>
          ))}
        </span>
        <input
          className="rw-input rw-path-input"
          value={inputPath}
          onChange={(e) => setInputPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              void navigate(inputPath)
            }
          }}
          aria-label="Remote path"
        />
        <button className="icon-btn" title="Up" onClick={() => void navigate(parentRemotePath(path))}>
          <ArrowUp size={13} strokeWidth={1.75} />
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => void navigate(path)}>
          <RefreshCw size={13} strokeWidth={1.75} />
        </button>
        <button
          className={`icon-btn${showFiles ? ' is-on' : ''}`}
          title="Show files"
          aria-pressed={showFiles}
          onClick={() => setShowFiles((v) => !v)}
        >
          <FileText size={13} strokeWidth={1.75} />
        </button>
        <button
          className="icon-btn"
          title="New folder"
          onClick={() => setMkdirName(mkdirName === null ? '' : null)}
        >
          <FolderPlus size={13} strokeWidth={1.75} />
        </button>
      </div>

      {mkdirName !== null && (
        <div className="rw-mkdir">
          <FolderPlus size={12} strokeWidth={1.75} />
          <input
            className="rw-input"
            autoFocus
            value={mkdirName}
            placeholder="New folder name"
            onChange={(e) => setMkdirName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') void mkdir()
              if (e.key === 'Escape') setMkdirName(null)
            }}
          />
          <button className="btn btn-accent btn-xs" onClick={() => void mkdir()}>
            Create
          </button>
        </div>
      )}

      <div className="rw-browse">
        <div className="rw-side">
          <button className="rw-side-item" onClick={() => void navigate('~')}>
            <Home size={12} strokeWidth={1.75} /> Home
          </button>
          <button className="rw-side-item" onClick={() => void navigate('/')}>
            <HardDrive size={12} strokeWidth={1.75} /> Root
          </button>
          {server.recentPaths.length > 0 && (
            <>
              <span className="rw-section">
                <Clock size={10} strokeWidth={1.75} /> Recent
              </span>
              {server.recentPaths.slice(0, 8).map((recent) => (
                <button
                  key={recent}
                  className="rw-side-item"
                  title={recent}
                  onClick={() => void navigate(recent)}
                >
                  {recent}
                </button>
              ))}
            </>
          )}
        </div>

        <div className="rw-list" role="listbox" aria-label="Remote folders" tabIndex={0}>
          {loading && (
            <div className="rw-list-note">
              <Loader2 size={14} className="rw-spin" /> Loading…
            </div>
          )}
          {!loading && error && (
            <div className="rw-list-note is-error">
              <span>{error}</span>
              <span className="rw-list-note-actions">
                <button className="btn btn-ghost btn-xs" onClick={() => void navigate(path || '~')}>
                  Retry
                </button>
                {server.kind === 'Ssh' && /auth|key|credential/i.test(error) && (
                  <button
                    className="btn btn-ghost btn-xs"
                    onClick={() => setRemoteDialog({ step: 'edit', draft: { ...server }, serverId: server.id })}
                  >
                    Edit server
                  </button>
                )}
              </span>
            </div>
          )}
          {!loading && !error && visible.length === 0 && (
            <div className="rw-list-note">This folder is empty.</div>
          )}
          {!loading &&
            !error &&
            visible.map((entry, i) => (
              <div
                key={entry.name}
                className={`rw-row rw-entry${i === sel ? ' is-selected' : ''}${entry.isDir ? '' : ' is-file'}`}
                role="option"
                aria-selected={i === sel}
                onClick={() => setSel(i)}
                onDoubleClick={() => open(entry)}
              >
                <span className="rw-row-icon" aria-hidden>
                  {entry.isDir ? <Folder size={13} strokeWidth={1.75} /> : <FileText size={13} strokeWidth={1.75} />}
                </span>
                <span className="rw-row-name">{entry.name}</span>
              </div>
            ))}
        </div>
      </div>

      <footer className="rw-foot">
        <button className="btn btn-ghost" onClick={closeRemoteDialog}>
          Cancel
        </button>
        <span className="rw-foot-spacer" />
        <button
          className="btn btn-accent"
          disabled={loading || !!error || !path || opening}
          onClick={() => void openWorkspace()}
        >
          {opening ? <Loader2 size={12} className="rw-spin" /> : null}
          Open as workspace
        </button>
      </footer>
    </div>
  )
}

