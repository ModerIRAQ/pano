/**
 * Confirmation dialog for AI-requested actions.
 *
 * Shown when the agent wants to run a destructive command or paste multi-line
 * text. It is deliberately not dismissible by clicking the backdrop: the agent
 * is blocked until a human answers, and a stray click must not count as approval.
 * Escape means "no".
 */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { TriangleAlert } from 'lucide-react'
import type { ConfirmRequest } from '@shared/types'
import { EASE } from '@renderer/motion/springs'

export function ConfirmDialog(): JSX.Element {
  const [request, setRequest] = useState<ConfirmRequest | null>(null)

  useEffect(() => {
    return window.pano.confirm.onRequest((req) => setRequest(req))
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!request) return
      if (event.key === 'Escape') {
        // Capture + consume: a modal opened over a focused terminal must be
        // cancellable, and xterm cancels (and stops) every key it consumes
        // before any bubble listener runs — the ESC must belong to the dialog,
        // not also reach the shell underneath it.
        event.preventDefault()
        event.stopPropagation()
        window.pano.confirm.answer(request.id, false)
        setRequest(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request])

  const answer = (value: boolean): void => {
    if (!request) return
    window.pano.confirm.answer(request.id, value)
    setRequest(null)
  }

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          className="confirm-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14, ease: EASE.out }}
        >
          <motion.div
            className="confirm glass"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            role="alertdialog"
            aria-modal="true"
            aria-label={request.title}
          >
            <div className="confirm-icon" aria-hidden>
              <TriangleAlert size={22} strokeWidth={1.75} color="var(--accent)" />
            </div>
            <h2 className="confirm-title">{request.title}</h2>
            <pre className="confirm-body" tabIndex={0}>
              {request.body}
            </pre>
            <div className="confirm-actions">
              <button className="btn btn-ghost" onClick={() => answer(false)} autoFocus>
                Block
              </button>
              <button className="btn btn-danger" onClick={() => answer(true)}>
                Run it
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
