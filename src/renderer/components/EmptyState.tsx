/**
 * The app's one empty-state voice.
 *
 * Every "nothing here yet" surface — the agent log, the start page, any future
 * list — speaks through this component: a glyph tile in the accent wash, a
 * title, one line that says what *will* appear, and an optional action. Empty
 * states are among the most-seen surfaces in a young workspace and were the
 * least designed; one component keeps them from drifting into four different
 * grey sentences.
 */
import type { ReactNode } from 'react'

interface Props {
  glyph: ReactNode
  title: string
  body: string
  children?: ReactNode
  className?: string
}

export function EmptyState({ glyph, title, body, children, className }: Props): JSX.Element {
  return (
    <div className={`empty-state${className ? ` ${className}` : ''}`}>
      <span className="empty-state-glyph" aria-hidden>
        {glyph}
      </span>
      <span className="empty-state-title">{title}</span>
      <span className="empty-state-body">{body}</span>
      {children}
    </div>
  )
}
