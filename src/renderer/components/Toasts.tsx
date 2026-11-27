/**
 * Transient notifications. Stacked above the capsule, auto-dismissing.
 *
 * The dismissal clock lives on the toast (`expiresAt`) instead of in a timer
 * owned by the store, which is what lets the stack pause while the pointer is
 * over it — a toast that disappears as you reach for it is worse than no toast
 * at all. The stack is capped in `pushToast`, so a burst of failures drops the
 * oldest rather than building a wall.
 */
import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useStore } from '@renderer/state/store'
import { EASE, useMotionEnabled } from '@renderer/motion/springs'

/** How often the stack checks its own clocks. Fine-grained enough to feel instant. */
const TICK_MS = 250

export function Toasts(): JSX.Element {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  const touch = useStore((s) => s.touchToast)
  const motionEnabled = useMotionEnabled(useStore((s) => s.settings.reduceMotion))
  const [hovered, setHovered] = useState(false)

  useEffect(() => {
    if (hovered) return
    const timer = window.setInterval(() => {
      const now = Date.now()
      for (const toast of useStore.getState().toasts) {
        if (toast.expiresAt <= now) useStore.getState().dismissToast(toast.id)
      }
    }, TICK_MS)
    return () => window.clearInterval(timer)
  }, [hovered])

  return (
    <div
      className="toast-stack"
      role="log"
      aria-live="polite"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false)
        // Leaving the stack gives every toast a fresh, full duration rather than
        // resuming a clock that had almost run out.
        for (const toast of useStore.getState().toasts) touch(toast.id)
      }}
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <motion.button
            key={toast.id}
            className={`toast glass kind-${toast.kind}`}
            layout
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{
              opacity: 0,
              x: 30,
              scale: 0.96,
              transition: motionEnabled ? { duration: 0.16, ease: EASE.in } : { duration: 0.001 }
            }}
            transition={motionEnabled ? { type: 'spring', stiffness: 420, damping: 34 } : { duration: 0.001 }}
            // The hover lift rides motion's transform, not CSS: an inline
            // transform always wins, so the old `.toast:hover` rule never fired.
            whileHover={motionEnabled ? { y: -2 } : undefined}
            onClick={() => dismiss(toast.id)}
          >
            <span className="toast-mark" aria-hidden />
            {toast.text}
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  )
}
