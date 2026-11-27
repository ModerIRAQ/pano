/**
 * What's New Dialog.
 *
 * A compact card for the installed release only: version, tagline and up to
 * four highlights. Shown once after an update, and on demand from Spotlight
 * or Settings.
 */
import { useEffect, useMemo } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Sparkles, X, Bot, LayoutGrid, Terminal, RefreshCw, ShieldCheck } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import {
  getChangelogForVersion,
  getLatestChangelog,
  normalizeVersion,
  type ChangelogRelease
} from '@shared/changelog'
import { EASE } from '@renderer/motion/springs'

const STORAGE_KEY = 'pano.version.lastSeen'
const MAX_HIGHLIGHTS = 4

const ICON_MAP = {
  bot: Bot,
  layout: LayoutGrid,
  terminal: Terminal,
  sparkles: Sparkles,
  refresh: RefreshCw,
  shield: ShieldCheck
} as const

export function WhatsNewDialog(): JSX.Element {
  const ready = useStore((s) => s.ready)
  const appVersion = useStore((s) => s.appVersion)
  const isOpen = useStore((s) => s.whatsNewOpen)
  const targetVersion = useStore((s) => s.whatsNewVersion)
  const openWhatsNew = useStore((s) => s.openWhatsNew)
  const dismissWhatsNew = useStore((s) => s.dismissWhatsNew)

  // Automatic first-run post-update detection:
  useEffect(() => {
    if (!ready || !appVersion) return
    try {
      const lastSeen = window.localStorage.getItem(STORAGE_KEY)
      if (!lastSeen) {
        // Fresh install on this profile: record baseline so we don't collide with FirstRunTour
        window.localStorage.setItem(STORAGE_KEY, appVersion)
      } else if (normalizeVersion(lastSeen) !== normalizeVersion(appVersion)) {
        // Updated version detected on startup: show What's New once
        openWhatsNew({ version: appVersion })
        // Mark current version as seen so it only triggers once
        window.localStorage.setItem(STORAGE_KEY, appVersion)
      }
    } catch {
      // Storage unavailable in isolated test harness
    }
  }, [ready, appVersion, openWhatsNew])

  // Escape key handling
  useEffect(() => {
    if (!isOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismissWhatsNew()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isOpen, dismissWhatsNew])

  const release: ChangelogRelease = useMemo(
    () => getChangelogForVersion(targetVersion || appVersion || undefined) || getLatestChangelog(),
    [targetVersion, appVersion]
  )
  const highlights = release.highlights.slice(0, MAX_HIGHLIGHTS)

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="whats-new-scrim"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE.out }}
          onClick={(e) => {
            if (e.target === e.currentTarget) dismissWhatsNew()
          }}
          role="dialog"
          aria-modal="true"
          aria-label={`What's New in Pano v${release.version}`}
        >
          <motion.div
            className="whats-new-dialog glass"
            initial={{ opacity: 0, y: 16, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
          >
            <button
              className="pane-action whats-new-close"
              onClick={dismissWhatsNew}
              aria-label="Close"
              title="Close (Esc)"
            >
              <X size={14} strokeWidth={2} />
            </button>

            <header className="whats-new-hero">
              <div className="whats-new-icon-badge" aria-hidden>
                <Sparkles size={18} strokeWidth={2} />
              </div>
              <span className="whats-new-eyebrow">What&apos;s new</span>
              <h2 className="whats-new-title">Pano v{release.version}</h2>
              <p className="whats-new-tagline">{release.tagline}</p>
            </header>

            {highlights.length > 0 && (
              <ul className="whats-new-list">
                {highlights.map((h, idx) => {
                  const Icon = ICON_MAP[h.icon] || Sparkles
                  return (
                    <li key={idx} className="whats-new-row">
                      <span className="whats-new-row-icon" aria-hidden>
                        <Icon size={15} strokeWidth={2} />
                      </span>
                      <span className="whats-new-row-text">
                        <span className="whats-new-row-title">{h.title}</span>
                        {h.description && <span className="whats-new-row-desc">{h.description}</span>}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}

            <button className="btn btn-accent whats-new-dismiss-btn" onClick={dismissWhatsNew} autoFocus>
              Got it
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
