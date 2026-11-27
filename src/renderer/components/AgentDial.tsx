/**
 * The Ctrl+Shift+A segmented agent wheel.
 *
 * A compact, theme-aware donut floating over the app: one wedge per agent,
 * colored rims from the agent brands, and a center hub that is neutral until
 * something is previewed. Hover only previews. A click (or Enter on the
 * previewed/keyboard-selected agent) launches one fresh terminal pane with a
 * short flare-and-ripple goodbye.
 *
 * Motion here follows Pano's own Reduce Motion setting rather than the OS
 * preference: the Windows reduce-motion flag was collapsing every spring and
 * stagger, which is why the dial felt static even though the in-app setting was
 * off. Turning on Settings → Appearance → Reduce Motion gives the short,
 * fade/scale-only variant.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { isAgentVisible, type AgentEntry } from '@shared/agents'
import { useStore } from '@renderer/state/store'
import { EASE } from '@renderer/motion/springs'
import { dialLayout } from '@renderer/util/agentDial'
import { ToolIcon, getToolBrand } from './ToolIcon'
import { paneFocusHandlers } from './TerminalPane'

/** Brand accents where a mark does not carry one, matching the wheel's rim. */
const FALLBACK_ACCENTS = [
  '#ff8a4c',
  '#ffc857',
  '#8ee36b',
  '#34d399',
  '#38bdf8',
  '#818cf8',
  '#c084fc',
  '#f472b6'
]

const LAUNCH_HOLD_MS = 210
const LAUNCH_FOCUS_MS = 300

const accentFor = (agent: AgentEntry | null, index: number): string => {
  if (agent) {
    const brand = getToolBrand(agent.name, agent.command)
    if (brand.accentColor) return brand.accentColor
  }
  const paletteIndex =
    ((index % FALLBACK_ACCENTS.length) + FALLBACK_ACCENTS.length) % FALLBACK_ACCENTS.length
  return FALLBACK_ACCENTS[paletteIndex]
}

function auraGradient(accents: string[]): string {
  const colors = accents.length ? accents : ['var(--accent)', 'var(--accent-2)', 'var(--accent)']
  const stops = colors.length >= 3 ? colors : [...colors, ...colors, ...colors].slice(0, 3)
  const list = stops
    .map((color, index) => `${color} ${Math.round((index / stops.length) * 100)}%`)
    .join(', ')
  return `conic-gradient(from 210deg, ${list}, ${stops[0]} 100%)`
}

/** Focus the newly spawned terminal once its pane has mounted and is visible. */
function focusPaneWhenReady(uid: string, remaining = 6): void {
  const state = useStore.getState()
  // A reopen while the focus retry is pending owns the keyboard again.
  if (state.agentDialOpen) return
  if (state.activePaneUid !== uid) return

  const focus = paneFocusHandlers.get(uid)
  if (focus) focus()

  if (remaining <= 0) return
  window.setTimeout(() => {
    const current = useStore.getState()
    if (current.agentDialOpen) return
    if (current.activePaneUid !== uid) return
    const active = document.activeElement
    if (active instanceof HTMLElement && active.classList.contains('xterm-helper-textarea')) return
    focusPaneWhenReady(uid, remaining - 1)
  }, 80)
}

export function AgentDial(): JSX.Element {
  const open = useStore((s) => s.agentDialOpen)
  const setAgentDial = useStore((s) => s.setAgentDial)
  const tools = useStore((s) => s.settings.tools)
  const showUndetectedAgents = useStore((s) => s.settings.showUndetectedAgents)
  const reduceMotion = useStore((s) => s.settings.reduceMotion)
  const premiumMotion = !reduceMotion

  const [agents, setAgents] = useState<AgentEntry[]>(() =>
    tools
      .filter((tool) => tool.name.trim().length > 0)
      .map((tool, index) => ({
        key: `tool:${index}`,
        name: tool.name,
        command: tool.command,
        installed: true,
        configured: true,
        launchDirectly: tool.launchDirectly
      }))
  )
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState(-1)
  /** Hover preview only. It never spawns anything. */
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [launchingKey, setLaunchingKey] = useState<string | null>(null)
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight
  }))

  const stageRef = useRef<HTMLDivElement | null>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const spawnedRef = useRef(false)
  const launchTimer = useRef<number | null>(null)
  const requestSeq = useRef(0)

  const visibleAgents = useMemo(
    () => agents.filter((agent) => isAgentVisible(agent, showUndetectedAgents)),
    [agents, showUndetectedAgents]
  )
  const layout = useMemo(
    () => dialLayout(visibleAgents.length, viewport.width, viewport.height),
    [visibleAgents.length, viewport.width, viewport.height]
  )
  const aura = useMemo(
    () => auraGradient(visibleAgents.map((agent, index) => accentFor(agent, index))),
    [visibleAgents]
  )

  const safeSelected =
    selected >= 0 && selected < visibleAgents.length ? selected : -1
  const previewIndex = previewKey
    ? visibleAgents.findIndex((agent) => agent.key === previewKey)
    : -1
  const launchingIndex = launchingKey
    ? visibleAgents.findIndex((agent) => agent.key === launchingKey)
    : -1
  const previewAgent = previewIndex >= 0 ? (visibleAgents[previewIndex] ?? null) : null
  const launchingAgent = launchingIndex >= 0 ? (visibleAgents[launchingIndex] ?? null) : null
  const selectedAgent = safeSelected >= 0 ? (visibleAgents[safeSelected] ?? null) : null
  const active = launchingAgent ?? previewAgent ?? selectedAgent
  const activeIndex = launchingIndex >= 0 ? launchingIndex : previewIndex >= 0 ? previewIndex : safeSelected
  const activeAccent = active ? accentFor(active, activeIndex) : 'var(--accent)'
  const launchingAccent = launchingAgent ? accentFor(launchingAgent, launchingIndex) : null
  const compact = visibleAgents.length > 12

  const clearLaunchTimer = useCallback((): void => {
    if (launchTimer.current !== null) {
      window.clearTimeout(launchTimer.current)
      launchTimer.current = null
    }
  }, [])

  const launch = useCallback(
    (agent: AgentEntry, index: number): void => {
      if (spawnedRef.current) return
      spawnedRef.current = true
      const clickedAt = Date.now()
      setPreviewKey(agent.key)
      setSelected(index)
      setLaunchingKey(agent.key)

      // Spawn immediately; the wheel stays up just long enough for the flare
      // and ripple, then closes into the new pane.
      void window.pano.panes.add({ kind: 'Terminal', toolName: agent.name })
        .then((pane) => {
          if (!pane) return
          const store = useStore.getState()
          if (!store.selectedWorkspaceUid && pane.workspaceUid) {
            store.selectWorkspace(pane.workspaceUid)
            store.commitWorkspace()
          }
          store.addPane(pane)
          const wait = Math.max(0, LAUNCH_FOCUS_MS - (Date.now() - clickedAt))
          window.setTimeout(() => focusPaneWhenReady(pane.uid), wait)
        })
        .catch((err: Error) => {
          useStore.getState().pushToast('error', err.message)
        })

      clearLaunchTimer()
      launchTimer.current = window.setTimeout(() => {
        launchTimer.current = null
        setAgentDial(false)
      }, LAUNCH_HOLD_MS)
    },
    [clearLaunchTimer, setAgentDial]
  )

  const loadAgents = useCallback((): void => {
    const seq = ++requestSeq.current
    setLoading(true)
    void window.pano.settings
      .agents()
      .then((next) => {
        if (seq === requestSeq.current) setAgents(next)
      })
      .catch((err: Error) => {
        console.error('Agent dial: could not load agents', err)
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false)
      })
  }, [])

  const enableShowAll = useCallback((): void => {
    useStore.getState().setSettings({ showUndetectedAgents: true })
    void window.pano.settings.patch({ showUndetectedAgents: true })
  }, [])

  const openSettings = useCallback((): void => {
    setAgentDial(false)
    window.pano.app.command('open-settings')
  }, [setAgentDial])

  useEffect(() => {
    if (!open) return
    loadAgents()
  }, [open, loadAgents, tools])

  useEffect(() => {
    if (visibleAgents.length === 0) {
      setSelected(-1)
      setPreviewKey(null)
      return
    }
    setSelected((current) => (current >= visibleAgents.length ? -1 : current))
  }, [visibleAgents.length])

  // Open/close: reset to the neutral state, save focus, restore unless a
  // launch has handed focus to the new terminal.
  useEffect(() => {
    if (!open) return
    spawnedRef.current = false
    clearLaunchTimer()
    setSelected(-1)
    setPreviewKey(null)
    setLaunchingKey(null)
    setViewport({ width: window.innerWidth, height: window.innerHeight })
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const frame = window.requestAnimationFrame(() => stageRef.current?.focus())
    return () => {
      window.cancelAnimationFrame(frame)
      clearLaunchTimer()
      if (!spawnedRef.current) previousFocus.current?.focus()
      previousFocus.current = null
    }
  }, [open, clearLaunchTimer])

  useEffect(() => {
    if (!open) return
    const onResize = (): void =>
      setViewport({ width: window.innerWidth, height: window.innerHeight })
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  // Keyboard ownership while open. useKeyboard's modal gate returns without
  // consuming, so this listener handles arrows/Enter and swallows the rest.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (!useStore.getState().agentDialOpen) return
      if (event.defaultPrevented || event.key === 'Escape') return
      const count = visibleAgents.length

      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        if (count > 0) {
          setSelected((current) =>
            current < 0 ? 0 : (current + 1) % count
          )
          setPreviewKey(null)
        }
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        if (count > 0) {
          setSelected((current) =>
            current < 0 ? count - 1 : (current - 1 + count) % count
          )
          setPreviewKey(null)
        }
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        const target = previewAgent ?? selectedAgent
        if (target) {
          const index = visibleAgents.findIndex((agent) => agent.key === target.key)
          if (index >= 0) launch(target, index)
        }
        return
      }

      // The dial is modal: no keystroke may reach the terminal behind it.
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, visibleAgents, previewAgent, selectedAgent, launch])

  const showCommand =
    !!active &&
    active.command.trim().length > 0 &&
    active.command.trim().toLowerCase() !== active.name.trim().toLowerCase()

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="agent-dial-catcher"
          initial={premiumMotion ? { opacity: 0, scale: 0.88, rotate: -4 } : { opacity: 0 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          exit={
            premiumMotion
              ? {
                  opacity: 0,
                  scale: 0.9,
                  rotate: 3,
                  transition: { duration: 0.2, ease: EASE.in }
                }
              : { opacity: 0, transition: { duration: 0.1 } }
          }
          transition={
            premiumMotion
              ? { type: 'spring', stiffness: 380, damping: 30, mass: 0.8 }
              : { duration: 0.12, ease: EASE.out }
          }
          style={{ transformOrigin: '50% 50%' }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setAgentDial(false)
          }}
          onPointerMove={(event) => {
            const target = event.target as Element
            if (!target.closest('.agent-dial-segment')) setPreviewKey(null)
          }}
          onPointerLeave={() => setPreviewKey(null)}
        >
          <div
            ref={stageRef}
            className={`agent-dial-wrap${compact ? ' is-compact' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-label="Agent dial"
            tabIndex={-1}
          >
            {visibleAgents.length === 0 ? (
              <div className="agent-dial-empty">
                <div className="agent-dial-empty-kicker">Agent Dial</div>
                <div className="agent-dial-empty-title">
                  {loading ? 'Detecting agents…' : 'No agents detected'}
                </div>
                {!loading && (
                  <div className="agent-dial-empty-actions">
                    {!showUndetectedAgents && (
                      <button
                        type="button"
                        className="agent-dial-empty-action"
                        onClick={enableShowAll}
                      >
                        Show all agents
                      </button>
                    )}
                    <button
                      type="button"
                      className="agent-dial-empty-action"
                      onClick={openSettings}
                    >
                      Open Settings
                    </button>
                  </div>
                )}
                <div className="agent-dial-empty-hint">Esc to close</div>
              </div>
            ) : (
              <div
                className="agent-dial-shell"
                style={
                  {
                    width: layout.size,
                    height: layout.size,
                    ['--dial-aura' as string]: aura,
                    ['--dial-hub-size' as string]: `${layout.hubSize}px`
                  } as CSSProperties
                }
              >
                {premiumMotion && (
                  <motion.div
                    className="agent-dial-aura"
                    initial={{ opacity: 0, scale: 0.82 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.55, ease: EASE.out }}
                    aria-hidden
                  >
                    <span className="agent-dial-aura-spin" />
                  </motion.div>
                )}
                <div className="agent-dial-halo" aria-hidden />

                <svg
                  className="agent-dial-wheel"
                  viewBox={`0 0 ${layout.size} ${layout.size}`}
                  aria-label="Agents"
                >
                  {layout.segments.map((segment, index) => {
                    const agent = visibleAgents[index]
                    if (!agent) return null
                    const missing = agent.launchDirectly && !agent.installed
                    const isSelected = index === safeSelected
                    const isPreviewed = agent.key === previewKey
                    const isLaunching = agent.key === launchingKey
                    return (
                      <motion.path
                        key={agent.key}
                        d={segment.sectorPath}
                        fillRule="evenodd"
                        className={`agent-dial-segment${isSelected ? ' is-selected' : ''}${
                          isPreviewed ? ' is-hovered' : ''
                        }${isLaunching ? ' is-launching' : ''}${
                          missing ? ' is-undetected' : ''
                        }`}
                        style={
                          {
                            ['--dial-accent' as string]: accentFor(agent, index)
                          } as CSSProperties
                        }
                        role="button"
                        aria-label={
                          missing
                            ? `${agent.name} — not installed`
                            : `Launch ${agent.name}`
                        }
                        initial={premiumMotion ? { opacity: 0 } : false}
                        animate={{ opacity: 1 }}
                        transition={{
                          duration: premiumMotion ? 0.26 : 0.001,
                          delay: premiumMotion ? index * 0.018 : 0,
                          ease: EASE.out
                        }}
                        onPointerEnter={() => setPreviewKey(agent.key)}
                        onPointerLeave={() =>
                          setPreviewKey((current) => (current === agent.key ? null : current))
                        }
                        onClick={() => launch(agent, index)}
                      >
                        <title>{`${agent.name} — ${agent.command}`}</title>
                      </motion.path>
                    )
                  })}
                </svg>

                {layout.segments.map((segment, index) => {
                  const agent = visibleAgents[index]
                  if (!agent) return null
                  const missing = agent.launchDirectly && !agent.installed
                  const isSelected = index === safeSelected
                  const isPreviewed = agent.key === previewKey
                  const isLaunching = agent.key === launchingKey
                  return (
                    <div
                      key={agent.key}
                      className={`agent-dial-segment-content${
                        isSelected ? ' is-selected' : ''
                      }${isPreviewed ? ' is-hovered' : ''}${
                        isLaunching ? ' is-launching' : ''
                      }${missing ? ' is-undetected' : ''}`}
                      style={
                        {
                          left: segment.content.x,
                          top: segment.content.y,
                          width: segment.content.width,
                          ['--dial-accent' as string]: accentFor(agent, index)
                        } as CSSProperties
                      }
                    >
                      <motion.div
                        className="agent-dial-segment-content-inner"
                        initial={premiumMotion ? { opacity: 0, y: 6 } : false}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                          duration: premiumMotion ? 0.24 : 0.001,
                          delay: premiumMotion ? index * 0.018 + 0.05 : 0,
                          ease: EASE.out
                        }}
                      >
                        <span className="agent-dial-segment-icon">
                          <ToolIcon
                            name={agent.name}
                            command={agent.command}
                            size={compact ? 18 : 22}
                          />
                        </span>
                        <span className="agent-dial-segment-label">{agent.name}</span>
                        {missing && <span className="agent-dial-undetected-dot" aria-hidden />}
                      </motion.div>
                    </div>
                  )
                })}

                <div
                  className={`agent-dial-hub${active ? '' : ' is-neutral'}`}
                  style={
                    {
                      width: layout.hubSize,
                      height: layout.hubSize,
                      ['--dial-accent' as string]: activeAccent
                    } as CSSProperties
                  }
                >
                  <motion.div
                    key={active ? active.key : launchingKey ? 'launching' : 'neutral'}
                    className="agent-dial-hub-inner"
                    initial={premiumMotion ? { opacity: 0, scale: 0.94 } : false}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{
                      duration: premiumMotion ? 0.3 : 0.001,
                      ease: EASE.out,
                      delay: premiumMotion ? 0.12 : 0
                    }}
                  >
                    {active ? (
                      <>
                        <span className="agent-dial-hub-kicker">
                          {launchingKey ? 'Launching' : 'Agent Dial'}
                        </span>
                        <span className="agent-dial-hub-name">{active.name}</span>
                        {showCommand && (
                          <span className="agent-dial-hub-command">{active.command}</span>
                        )}
                        {active.launchDirectly && !active.installed ? (
                          <span className="agent-dial-hub-status">Not installed</span>
                        ) : (
                          <span className="agent-dial-hub-hint">
                            {launchingKey ? 'Opening…' : 'Click to launch'}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="agent-dial-hub-mark" aria-hidden>
                          <i />
                          <i />
                          <i />
                          <i />
                        </span>
                        <span className="agent-dial-hub-kicker">Agent Dial</span>
                        <span className="agent-dial-hub-name is-neutral">Choose an agent</span>
                        <span className="agent-dial-hub-hint">
                          Hover to preview · Click to launch
                        </span>
                      </>
                    )}
                  </motion.div>
                </div>

                {launchingAccent && (
                  <motion.span
                    key={launchingKey}
                    className="agent-dial-launch-ripple"
                    style={{ ['--dial-accent' as string]: launchingAccent } as CSSProperties}
                    initial={{ opacity: 0.7, scale: 0.7 }}
                    animate={{ opacity: 0, scale: 2.2 }}
                    transition={{ duration: premiumMotion ? 0.55 : 0.18, ease: EASE.out }}
                    aria-hidden
                  />
                )}
              </div>
            )}

            <div className="agent-dial-hint">
              Hover to preview · Click to launch · Esc to close
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
