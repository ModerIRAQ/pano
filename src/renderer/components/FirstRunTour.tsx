/**
 * The first-run tour: three beats, then it never returns.
 *
 * A fresh install lands on the canvas with no explanation of the three things
 * that make the app: the pane grid, the agent capsule and Spotlight. This is
 * the whole onboarding — three cards over a scrim, each naming one surface and
 * the key that reaches it. It is stored in `localStorage`, not in the settings
 * blob: the blob mirrors the Avalonia build field for field and travels
 * between the two apps, and "has seen the tour" is a fact about this browser
 * profile, not a preference.
 */
import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Keyboard, LayoutGrid, MessageSquareText } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'

const STORAGE_KEY = 'pano.tour.seen'

const BEATS = [
  {
    glyph: LayoutGrid,
    title: 'A canvas of panes',
    body: 'Terminals and browsers live side by side as glass panes. Drag a header to reorder, double-click to focus one, Ctrl+Shift+arrows to move it.'
  },
  {
    glyph: MessageSquareText,
    title: 'The agent capsule',
    body: 'The bar at the bottom is the whole AI surface. Type — or just speak — and the agent works in your panes while its status streams in place.'
  },
  {
    glyph: Keyboard,
    title: 'Everything, by keyboard',
    body: 'Ctrl+K opens Spotlight: every command, pane, workspace and tool, a keystroke away. The help button in the title bar lists every binding.'
  }
]

export function FirstRunTour(): JSX.Element {
  const ready = useStore((s) => s.ready)
  const workspaces = useStore((s) => s.workspaces)
  const [step, setStep] = useState(0)
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1'
    } catch {
      // A profile that refuses storage gets the tour once per launch, at most.
      return false
    }
  })

  const landing = ready && workspaces.length === 0
  const show = ready && !landing && !dismissed

  const finish = (): void => {
    try {
      window.localStorage.setItem(STORAGE_KEY, '1')
    } catch {
      /* see above */
    }
    setDismissed(true)
  }

  const beat = BEATS[step]
  const Glyph = beat.glyph

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="tour-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: EASE.out }}
          role="dialog"
          aria-label="Welcome to Pano"
          aria-modal="true"
        >
          <motion.div
            className="tour-card glass"
            key={step}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.22, ease: EASE.out }}
          >
            <span className="tour-glyph" aria-hidden>
              <Glyph size={18} strokeWidth={1.75} />
            </span>
            <h2 className="tour-title">{beat.title}</h2>
            <p className="tour-body">{beat.body}</p>

            <div className="tour-foot">
              <span className="tour-dots" aria-label={`Step ${step + 1} of ${BEATS.length}`}>
                {BEATS.map((_, index) => (
                  <span key={index} className={`tour-dot${index === step ? ' is-on' : ''}`} aria-hidden />
                ))}
              </span>
              <span className="tour-actions">
                <button className="btn btn-ghost" onClick={finish}>
                  Skip
                </button>
                {step > 0 && (
                  <button className="btn btn-ghost" onClick={() => setStep((s) => s - 1)}>
                    Back
                  </button>
                )}
                <button className="btn" onClick={() => (step === BEATS.length - 1 ? finish() : setStep((s) => s + 1))}>
                  {step === BEATS.length - 1 ? 'Start working' : 'Next'}
                </button>
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
