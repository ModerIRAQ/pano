/**
 * Compact update capsule.
 *
 * Sits in the bottom-right corner inside the same vertical band as the AI
 * capsule so it never overlaps or covers the bottom-right pane. While an
 * update is downloading, the user can either hide the capsule (letting the
 * download continue in the background) or cancel the update outright.
 */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownToLine, X } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

export function UpdateToast(): JSX.Element {
  const update = useStore((s) => s.update)
  const setUpdate = useStore((s) => s.setUpdate)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    const offAvailable = window.pano.update.onAvailable((manifest) => {
      setDismissed(false)
      setUpdate({
        manifest: manifest as never,
        installing: false,
        indeterminate: false,
        progress: 0,
        phase: ''
      })
    })
    const offStatus = window.pano.update.onStatus((status) => setUpdate({ status }))
    const offPhase = window.pano.update.onPhase((phase) => {
      if (phase === 'Cancelled') {
        setUpdate({
          phase,
          installing: false,
          indeterminate: false,
          progress: 0
        })
        setDismissed(true)
        return
      }
      setUpdate({
        phase,
        installing: phase === 'Downloading' || phase === 'Verifying' || phase === 'Launching',
        indeterminate: phase === 'Verifying' || phase === 'Launching',
        progress: phase === 'Downloading' ? 0 : undefined
      } as never)
    })
    const offProgress = window.pano.update.onProgress((fraction) => {
      if (fraction < 0) {
        setUpdate({ indeterminate: true })
        return
      }
      setUpdate({ indeterminate: false, progress: fraction * 100 })
    })
    return () => {
      offAvailable()
      offStatus()
      offPhase()
      offProgress()
    }
  }, [setUpdate])

  const manifest = update.manifest
  const visible = !!manifest && !dismissed

  const handleInstall = (): void => {
    setUpdate({ installing: true, indeterminate: true, progress: 0, phase: 'Downloading' })
    void window.pano.update.install().then((result) => {
      if (result === 'Cancelled') {
        setUpdate({ installing: false, indeterminate: false, progress: 0, phase: 'Cancelled' })
        setDismissed(true)
      } else if (result !== 'Success') {
        setUpdate({ installing: false, indeterminate: false })
      }
    })
  }

  const handleCancel = (): void => {
    void window.pano.update.cancel()
    setUpdate({
      installing: false,
      indeterminate: false,
      progress: 0,
      phase: 'Cancelled',
      status: 'Update cancelled.'
    })
    setDismissed(true)
  }

  const pct = Math.max(0, Math.min(100, Math.round(update.progress || 0)))
  const titleText = update.installing
    ? update.phase === 'Verifying'
      ? 'Verifying…'
      : update.phase === 'Launching'
        ? 'Restarting…'
        : !update.indeterminate && pct > 0
          ? `Updating · ${pct}%`
          : 'Updating…'
    : `v${manifest?.latestVersion} ready`

  return (
    <AnimatePresence>
      {visible && (
        <motion.aside
          className={`update-toast glass${update.installing ? ' is-installing' : ''}`}
          initial={{ opacity: 0, y: 14, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 14, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 460, damping: 34 }}
          role="status"
          aria-live="polite"
          title={update.status || manifest?.releaseNotes || undefined}
        >
          <span className={`update-icon-badge${update.installing ? ' is-installing' : ''}`} aria-hidden="true">
            <ArrowDownToLine size={13} strokeWidth={2} />
          </span>

          <div className="update-body">
            <div className="update-head">
              <span className="update-title">{titleText}</span>
            </div>

            {update.installing && (
              <div
                className="update-progress"
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <motion.span
                  className="update-progress-fill"
                  initial={false}
                  animate={{ width: update.indeterminate ? '38%' : `${pct}%` }}
                  transition={
                    update.indeterminate
                      ? { duration: 1.0, ease: 'easeInOut', repeat: Infinity, repeatType: 'mirror' }
                      : { duration: 0.18, ease: EASE.out }
                  }
                />
              </div>
            )}
          </div>

          <div className="update-actions">
            {!update.installing ? (
              <>
                <button className="btn btn-accent update-btn" onClick={handleInstall}>
                  Update
                </button>
                <button
                  className="pane-action update-hide-btn"
                  aria-label="Hide"
                  title="Hide"
                  onClick={() => setDismissed(true)}
                >
                  <X size={13} strokeWidth={1.85} />
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn btn-ghost update-btn update-hide"
                  title="Hide update box while downloading"
                  onClick={() => setDismissed(true)}
                >
                  Hide
                </button>
                <button
                  className="btn btn-ghost update-btn update-cancel"
                  title="Cancel update"
                  onClick={handleCancel}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  )
}
