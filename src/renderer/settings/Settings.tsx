/**
 * The Settings window — command deck.
 *
 * One glass card: a nav rail of theme groups on the left, and on the right the
 * selected group as a page — never one continuous scroll of everything. The
 * search field flattens the whole registry into results and jumps to the page
 * that owns a block. Everything a setting can be is one entry in the registry
 * (`registry.tsx`), so a group page, a search result and a deep link can never
 * disagree about what exists.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { RotateCw, Search, X } from 'lucide-react'
import { useSettingsStore } from '@renderer/state/settingsStore'
import { useMotionEnabled } from '@renderer/motion/springs'
import { GroupCard, SubHeader } from './controls'
import { filterSettings } from './settingsSearch'
import { GROUPS, groupLabel, type GroupDef, type GroupId, type SettingsEntry } from './registry'
import { useAppearanceEntries } from './sections/appearance'
import { useWorkspaceEntries } from './sections/workspaces'
import { useTerminalEntries } from './sections/terminal'
import { useToolsEntries } from './sections/tools'
import { useAiEntries } from './sections/ai'
import { useKeyboardEntries } from './sections/keyboard'
import { useVoiceEntries } from './sections/voice'
import { useLiveEntries } from './sections/live'
import { useDesktopEntries } from './sections/desktop'
import { useNotificationEntries } from './sections/notifications'

export function Settings(): JSX.Element {
  const version = useSettingsStore((s) => s.version)
  const checkForUpdates = useSettingsStore((s) => s.checkForUpdates)
  const updateStatus = useSettingsStore((s) => s.updateStatus)
  const isChecking = updateStatus.startsWith('Checking')
  const motionEnabled = useMotionEnabled(useSettingsStore((s) => s.settings.reduceMotion))

  // Every section hook runs unconditionally, in a fixed order.
  const appearance = useAppearanceEntries()
  const workspaces = useWorkspaceEntries()
  const terminal = useTerminalEntries()
  const tools = useToolsEntries()
  const ai = useAiEntries()
  const keyboard = useKeyboardEntries()
  const voice = useVoiceEntries()
  const live = useLiveEntries()
  const desktop = useDesktopEntries()
  const notifications = useNotificationEntries()
  const entries: SettingsEntry[] = [
    ...appearance,
    ...workspaces,
    ...terminal,
    ...tools,
    ...ai,
    ...keyboard,
    ...voice,
    ...live,
    ...desktop,
    ...notifications
  ]

  const [query, setQuery] = useState('')
  const [page, setPage] = useState<GroupId>('appearance')
  const [pulseId, setPulseId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const searching = query.trim().length > 0
  const results = filterSettings(entries, query)
  const activeGroup = GROUPS.find((group) => group.id === page) ?? GROUPS[0]

  const showPage = useCallback((group: GroupId) => {
    setQuery('')
    setPage(group)
    scrollRef.current?.scrollTo({ top: 0 })
  }, [])

  const jumpToEntry = useCallback(
    (entry: SettingsEntry) => {
      showPage(entry.group)
      // After the page and its entrance frames are up, scroll and pulse the
      // block so the eye lands where the search said it would.
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const element = document.getElementById(entry.id)
          if (!element) return
          element.scrollIntoView({ behavior: 'smooth', block: 'start' })
          setPulseId(entry.id)
          window.setTimeout(() => setPulseId((current) => (current === entry.id ? null : current)), 1500)
        })
      })
    },
    [showPage]
  )

  // Ctrl+F and `/` focus the search field; `/` stays out of the way of typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      )
      const isFind = (event.ctrlKey && event.key.toLowerCase() === 'f') || (event.key === '/' && !typing)
      if (!isFind) return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /*
   * Deep link: `?window=settings&section=ai` opens on a group's page. The
   * capture harness uses it to photograph a specific section, and anything
   * that sends a user to a setting can use it too.
   */
  useEffect(() => {
    const section = new URLSearchParams(window.location.search).get('section')
    if (!section || !GROUPS.some((group) => group.id === section)) return
    setPage(section as GroupId)
  }, [])

  return (
    <div className="stg-shell">
      <div className="stg-card">
        <header className="stg-chrome">
          <span className="stg-wordmark">
            <span className="stg-wordmark-mark" aria-hidden />
            Settings
          </span>
          <button className="stg-close" aria-label="Close settings" onClick={() => window.close()}>
            <X size={11} strokeWidth={1.75} />
          </button>
        </header>

        <div className="stg-main">
          <nav className="stg-nav" aria-label="Settings sections">
            <ul className="stg-nav-list">
              {GROUPS.map((group) => {
                const active = !searching && page === group.id
                return (
                  <li key={group.id}>
                    <button
                      className={`stg-nav-item${active ? ' is-active' : ''}`}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => showPage(group.id)}
                    >
                      {/*
                        The pill and the accent bar are shared elements: they
                        slide between items as the active group changes, so the
                        nav reads as one object moving rather than a repaint.
                      */}
                      {active && (
                        <motion.span
                          layoutId="stg-nav-pill"
                          className="stg-nav-pill"
                          transition={motionEnabled ? { type: 'spring', stiffness: 480, damping: 40 } : { duration: 0.001 }}
                          aria-hidden
                        />
                      )}
                      {active && (
                        <motion.span
                          layoutId="stg-nav-bar"
                          className="stg-nav-bar"
                          transition={motionEnabled ? { type: 'spring', stiffness: 480, damping: 40 } : { duration: 0.001 }}
                          aria-hidden
                        />
                      )}
                      <span className="stg-nav-icon" aria-hidden>
                        {group.icon}
                      </span>
                      <span className="stg-nav-label">{group.label}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
            <div className="stg-nav-footer">
              <span className="stg-version">Pano v{version}</span>
              <button
                type="button"
                className={`stg-nav-check-btn${isChecking ? ' is-checking' : ''}${updateStatus.includes('available') ? ' is-available' : ''}`}
                onClick={() => void checkForUpdates()}
                disabled={isChecking}
                title={updateStatus || 'Check for updates'}
              >
                <RotateCw
                  size={10.5}
                  strokeWidth={2}
                  className={isChecking ? 'stg-spin' : ''}
                  aria-hidden
                />
                <span>
                  {isChecking
                    ? 'Checking…'
                    : updateStatus.includes('available')
                      ? 'Update ready'
                      : updateStatus.includes('latest')
                        ? 'Latest'
                        : 'Check'}
                </span>
              </button>
            </div>
          </nav>

          <div className="stg-content" ref={scrollRef}>
            <div className="stg-search-wrap">
              <span className={`stg-search${searching ? ' is-searching' : ''}`}>
                <Search size={13} strokeWidth={1.75} />
                <input
                  ref={searchRef}
                  className="stg-search-input"
                  value={query}
                  spellCheck={false}
                  placeholder="Search settings…"
                  aria-label="Search settings"
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setQuery('')
                    }
                  }}
                />
                {searching ? (
                  <button className="stg-search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
                    <X size={11} strokeWidth={1.75} />
                  </button>
                ) : (
                  <kbd className="stg-kbd">/</kbd>
                )}
              </span>
            </div>

            {searching ? (
              <div className="stg-results" role="list">
                {results.length === 0 ? (
                  <p className="stg-empty">Nothing matches “{query}”.</p>
                ) : (
                  <AnimatePresence initial={false}>
                    {results.map((entry) => (
                      <motion.div
                        key={entry.id}
                        layout
                        role="listitem"
                        className="stg-result"
                        initial={motionEnabled ? { opacity: 0, y: 8 } : false}
                        animate={{ opacity: 1, y: 0 }}
                        exit={
                          motionEnabled
                            ? { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }
                            : { transition: { duration: 0.001 } }
                        }
                        transition={motionEnabled ? { type: 'spring', stiffness: 460, damping: 38 } : { duration: 0.001 }}
                      >
                        <span className="stg-result-badge">{groupLabel(entry.group)}</span>
                        {entry.inline === false ? (
                          <button className="stg-result-jump" onClick={() => jumpToEntry(entry)}>
                            <span className="stg-row-title">{entry.title}</span>
                            {entry.description && <span className="stg-row-desc">{entry.description}</span>}
                            <span className="stg-result-go">Go to section →</span>
                          </button>
                        ) : (
                          <div className="stg-result-render">{entry.render()}</div>
                        )}
                      </motion.div>
                    ))}
                  </AnimatePresence>
                )}
              </div>
            ) : (
              /*
               * One page at a time. The key remounts the group when the page
               * changes, so the entrance stagger replays as a page transition;
               * the base index resets with it.
               */
              <GroupSection
                key={activeGroup.id}
                group={activeGroup}
                baseIndex={0}
                entries={entries.filter((entry) => entry.group === activeGroup.id)}
                pulseId={pulseId}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function GroupSection({
  group,
  entries,
  pulseId,
  baseIndex
}: {
  group: GroupDef
  entries: SettingsEntry[]
  pulseId: string | null
  /** Stagger slot for the entrance animation; blocks offset from here. */
  baseIndex: number
}): JSX.Element {
  const inline = entries.filter((entry) => entry.inline !== false)
  const blocks = entries.filter((entry) => entry.inline === false)

  let lastSub: string | undefined
  const rows: ReactNode[] = []
  for (const entry of inline) {
    if (entry.sub && entry.sub !== lastSub) {
      rows.push(<SubHeader key={`sub-${entry.id}`}>{entry.sub}</SubHeader>)
    }
    lastSub = entry.sub
    rows.push(
      <div className="stg-entry" key={entry.id}>
        {entry.render()}
      </div>
    )
  }

  return (
    <div className="stg-group" data-stg-group={group.id} id={`stg-group-${group.id}`}>
      {inline.length > 0 && (
        <GroupCard icon={group.icon} title={group.label} index={baseIndex}>
          {rows}
        </GroupCard>
      )}
      {blocks.map((block, blockIndex) => (
        <GroupCard
          key={block.id}
          blockId={block.id}
          title={block.title}
          pulse={pulseId === block.id}
          index={baseIndex + 1 + blockIndex}
        >
          {block.render()}
        </GroupCard>
      ))}
    </div>
  )
}
