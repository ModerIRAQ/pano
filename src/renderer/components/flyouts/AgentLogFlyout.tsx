/**
 * Agent activity flyout.
 *
 * The only transcript of what the agent did. Each row is colour-coded by kind so
 * the eye can find the `✓` results without reading, and new rows animate in from
 * the bottom so an append is visible even when the list is scrolled to the end.
 */
import { useEffect, useRef } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ScrollText } from 'lucide-react'
import { useStore } from '@renderer/state/store'
import { POPOVER_ENTER, ROW, STAGGER } from '@renderer/motion/springs'
import { EmptyState } from '../EmptyState'

const KIND_GLYPH: Record<string, string> = {
  prompt: '›',
  reply: ' ',
  call: '→',
  ok: '✓',
  error: '✕',
  info: '·',
  tokens: '◈'
}

export function AgentLogFlyout(): JSX.Element {
  const entries = useStore((s) => s.agentLog)
  const isProcessing = useStore((s) => s.isProcessing)
  const setFlyout = useStore((s) => s.setFlyout)
  const tokenUsage = useStore((s) => s.tokenUsage)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  // Follow the tail, unless the user has scrolled up to read something.
  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight
    if (distance < 80) node.scrollTop = node.scrollHeight
  }, [entries])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFlyout(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setFlyout])

  return (
    <motion.div
      className="flyout glass agent-log-flyout"
      variants={POPOVER_ENTER}
      initial="initial"
      animate="animate"
      exit="exit"
      role="dialog"
      aria-label="Agent activity"
    >
      <header className="flyout-head">
        <span>Agent activity</span>
        {tokenUsage && tokenUsage.totalTokens > 0 && (
          <span className="flyout-head-meta">
            {tokenUsage.promptTokens}+{tokenUsage.completionTokens}={tokenUsage.totalTokens}
          </span>
        )}
      </header>

      <div className="flyout-scroll scroll-fade" ref={scrollRef}>
        {entries.length === 0 ? (
          <EmptyState
            className="flyout-empty-state"
            glyph={<ScrollText size={16} strokeWidth={1.75} />}
            title="No agent activity yet"
            body="Prompts, tool calls and their results stream here while the agent works."
          />
        ) : (
          <motion.ol className="agent-log" variants={STAGGER} initial="initial" animate="animate">
            <AnimatePresence initial={false}>
              {/*
            Every retained entry is rendered, not a window onto the last 120.
            The buffer holds 500 and the ring drops the oldest, so slicing here
            silently discarded up to 380 entries that main was still holding —
            the user could not scroll back to the step where a run went wrong,
            which is the only reason to keep a log at all. A 500-item list of
            one-line entries is cheap for the browser; virtualising it would be
            premature, and `scrollTop` is kept pinned to the bottom on new entries
            so it does not fight the user who has scrolled up to read something.
          */}
          {entries.map((entry) => (
                <motion.li
                  key={entry.id}
                  className={`agent-log-row kind-${entry.kind}`}
                  variants={ROW}
                  exit={{ opacity: 0, height: 0 }}
                >
                  <span className="agent-log-time">{entry.time}</span>
                  <span className="agent-log-glyph" aria-hidden>
                    {KIND_GLYPH[entry.kind] ?? '·'}
                  </span>
                  <span className="agent-log-text">{entry.text}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </motion.ol>
        )}
      </div>

      {!isProcessing && entries.length > 0 && (
        <footer className="flyout-foot">
          Tool calls and their results are recorded here. {entries.length} entr{entries.length === 1 ? 'y' : 'ies'}.
        </footer>
      )}
    </motion.div>
  )
}
