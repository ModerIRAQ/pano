/**
 * The "Forward port…" form for a remote workspace.
 *
 * Small on purpose: remote port is the only required field — the common case
 * is `localhost:3000` on the far side reaching `localhost:3000` here, and the
 * local port only differs when that seat is taken.
 */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, X } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

export function PortForwardDialog(): JSX.Element {
  const dialog = useStore((s) => s.portForwardDialog)
  const close = useStore((s) => s.closePortForwardDialog)

  const [remotePort, setRemotePort] = useState('')
  const [localPort, setLocalPort] = useState('')
  const [remoteHost, setRemoteHost] = useState('127.0.0.1')
  const [openBrowser, setOpenBrowser] = useState(true)
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A fresh open resets the form — leftover ports from another workspace are
  // always wrong.
  useEffect(() => {
    if (!dialog) return
    setRemotePort('')
    setLocalPort('')
    setRemoteHost('127.0.0.1')
    setOpenBrowser(true)
    setAdvanced(false)
    setError(null)
  }, [dialog])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!dialog || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      useStore.getState().closePortForwardDialog()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [dialog])

  const remote = Number.parseInt(remotePort, 10)
  const valid = Number.isInteger(remote) && remote >= 1 && remote <= 65535

  const submit = async (): Promise<void> => {
    if (!dialog || !valid) return
    setBusy(true)
    setError(null)
    try {
      const local = Number.parseInt(localPort, 10)
      const outcome = await window.pano.remote.forwardPort({
        workspaceUid: dialog.workspaceUid,
        remotePort: remote,
        localPort: Number.isInteger(local) && local > 0 ? local : undefined,
        remoteHost: remoteHost.trim() || undefined
      })
      if (!outcome.ok || !outcome.forward) {
        setError(outcome.error || 'Could not forward that port.')
        return
      }
      if (openBrowser) {
        const pane = await window.pano.panes.add({
          kind: 'Browser',
          url: `http://localhost:${outcome.forward.localPort}`
        })
        if (pane) useStore.getState().addPane(pane)
      }
      close()
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {dialog && (
        <motion.div
          className="rw-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EASE.out }}
        >
          <motion.div
            className="rw-dialog rw-forward glass"
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            role="dialog"
            aria-modal="true"
            aria-label="Forward a remote port"
          >
            <header className="rw-head">
              <span className="rw-title">Forward a port</span>
              <button className="icon-btn" onClick={close} aria-label="Close">
                <X size={13} strokeWidth={1.75} />
              </button>
            </header>
            <div className="rw-body rw-edit">
              <div className="rw-field-row">
                <label className="rw-field is-grow">
                  <span className="rw-label">Remote port</span>
                  <input
                    className={`rw-input${remotePort && !valid ? ' is-invalid' : ''}`}
                    autoFocus
                    value={remotePort}
                    placeholder="3000"
                    onChange={(e) => setRemotePort(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submit()
                    }}
                  />
                </label>
                <label className="rw-field is-grow">
                  <span className="rw-label">Local port (blank = same)</span>
                  <input
                    className="rw-input"
                    value={localPort}
                    placeholder={remotePort || '3000'}
                    onChange={(e) => setLocalPort(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void submit()
                    }}
                  />
                </label>
              </div>
              {remotePort && !valid && (
                <span className="rw-error">Remote port must be 1–65535.</span>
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
                <label className="rw-field">
                  <span className="rw-label">Remote host</span>
                  <input
                    className="rw-input"
                    value={remoteHost}
                    placeholder="127.0.0.1"
                    onChange={(e) => setRemoteHost(e.target.value)}
                  />
                </label>
              )}
              <label className="rw-field rw-check">
                <input
                  type="checkbox"
                  checked={openBrowser}
                  onChange={(e) => setOpenBrowser(e.target.checked)}
                />
                <span className="rw-label">Open in a browser pane</span>
              </label>
              {error && <span className="rw-error">{error}</span>}
              <footer className="rw-foot">
                <button className="btn btn-ghost" onClick={close}>
                  Cancel
                </button>
                <span className="rw-foot-spacer" />
                <button
                  className="btn btn-accent"
                  disabled={!valid || busy}
                  onClick={() => void submit()}
                >
                  Forward
                </button>
              </footer>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
