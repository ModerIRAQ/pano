/**
 * The agent capsule: the single-line prompt bar at the bottom of the screen.
 *
 * It is the whole AI surface of the app — exactly as in the Avalonia build. What
 * is typed here is what the user asks for; what appears in the same field while
 * the agent works is its status: the streamed reply, the current step, or an
 * error.
 *
 * Motion notes:
 *  - the capsule's show/hide slide rides the pane glide's own spring, so the
 *    toggle reads as one motion: the panes resize in step with the bar
 *    travelling down and out, or up and in;
 *  - the activity dot and the progress strip are driven by the same busy flag,
 *    so there is exactly one thing to look at while the agent works;
 *  - the caret only animates while text is actively streaming.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, type Transition } from 'motion/react'
import { Copy, Folder, Mic, ScrollText, Send, X } from 'lucide-react'
import { formatCombo } from '@shared/keymap'
import { useStore } from '@renderer/state/store'
import { LAYOUT_SPRING, REDUCED_GLIDE, usePopoverTransition } from '@renderer/motion/springs'
import { ExternalSttRecorder } from '@renderer/live/audioEngine'
import { AgentLogFlyout } from './flyouts/AgentLogFlyout'
import {
  LiveCallButton,
  LiveCapsuleEffects,
  LiveCapsuleStage,
  useLiveCallController
} from './LiveCallButton'

export function AgentCapsule(): JSX.Element {
  const railPinned = useStore((s) => s.settings.railPinned)
  const isAiBarVisible = useStore((s) => s.settings.isAiBarVisible)
  const promptText = useStore((s) => s.promptText)
  const isProcessing = useStore((s) => s.isProcessing)
  const flyout = useStore((s) => s.flyout)
  const workspaces = useStore((s) => s.workspaces)
  const selectedWorkspaceUid = useStore((s) => s.selectedWorkspaceUid)
  const tokenUsage = useStore((s) => s.tokenUsage)
  const setPromptText = useStore((s) => s.setPromptText)
  const setProcessing = useStore((s) => s.setProcessing)
  const setFlyout = useStore((s) => s.setFlyout)
  const pushToast = useStore((s) => s.pushToast)
  const setCanvas = useStore((s) => s.setCanvas)

  const inputRef = useRef<HTMLInputElement | null>(null)
  const capsuleRef = useRef<HTMLDivElement | null>(null)
  const answerRef = useRef<HTMLDivElement | null>(null)
  const transition = usePopoverTransition()

  /*
   * The workspace chip toggles the rail through both of its lives.
   *
   * Unpinned it opens/closes the floating switcher (the flyout). Docked, it
   * hides/shows the rail without touching the pin preference: the pin is saved,
   * so the next toggle brings the rail back docked instead of silently
   * dropping to a floating popover.
   */
  const railHidden = useStore((s) => s.railHidden)
  const keymap = useStore((s) => s.keymap)
  const railOpen = flyout === 'workspace' || (railPinned && !railHidden)
  const railShortcut = formatCombo(keymap.toggleWorkspaceRail ?? 'ctrl+shift+e')
  const toggleWorkspaceRail = useCallback((): void => {
    useStore.getState().toggleWorkspaceRail()
  }, [])

  /*
   * Pinning always shows the rail — via the rail's own button, the settings
   * switch or the scene harness — so a stale hide can never keep it off-screen
   * after it was just docked.
   */
  useEffect(() => {
    if (railPinned) useStore.getState().setRailHidden(false)
  }, [railPinned])

  const selectedWorkspace = workspaces.find((w) => w.uid === selectedWorkspaceUid)

  // ---- show / hide --------------------------------------------------------
  /*
   * Retargeted explicitly through `animate()`, never `useSpring(number)`: a
   * plain-number source keeps its target from the first render, so hiding used
   * to drop the layout reservation while the capsule itself stayed on screen —
   * the panes grew underneath a capsule that was still there. Same trap as
   * PaneFrame's glide; see AGENTS.md.
   *
   * The slide rides the pane glide's own spring (`LAYOUT_SPRING`, or
   * `REDUCED_GLIDE` under reduced motion — exactly PaneFrame's pair). The
   * layout reservation flips at the same instant the toggle lands, so the
   * panes resize and the capsule travels on one shared curve and arrive
   * together: hiding, the panes expand *while* it slides down; showing, they
   * give way *while* it slides up. A separate spring here (the old
   * `POPOVER_SPRING`) landed at a different time than the panes and read as
   * two unrelated motions — the same desync the rail toggle once had.
   */
  const visible = isAiBarVisible
  const reduced = useReducedMotion()
  const y = useMotionValue(visible ? 0 : 96)
  const opacity = useMotionValue(visible ? 1 : 0)
  const scale = useMotionValue(visible ? 1 : 0.97)

  useEffect(() => {
    const slide: Transition = reduced ? REDUCED_GLIDE : LAYOUT_SPRING
    /*
     * The fade may never outrun the slide. Under reduced motion it used to be
     * a 0.001s tween: the capsule hit opacity 0 in the toggle's own frame —
     * invisible before it travelled a pixel — so hiding read as the bar
     * vanishing even though the slide spring (and the pane resize riding the
     * same spring) was still in flight. Reduced motion collapses springs to
     * short ones, it does not delete the motion (the vocabulary's rule 3 —
     * PaneFrame's REDUCED_GLIDE glide is the precedent), so the fade stays a
     * short *visible* tween on every motion preference — long enough to cover
     * the spring's visible travel (measured: REDUCED_GLIDE moves for ~250ms),
     * so the bar is still on screen while the panes are still resizing.
     */
    const fade = { duration: reduced ? 0.22 : 0.18 }
    const ySpring = animate(y, visible ? 0 : 96, slide)
    const fadeAnim = animate(opacity, visible ? 1 : 0, fade)
    const scaleSpring = animate(scale, visible ? 1 : 0.97, slide)
    return () => {
      for (const control of [ySpring, fadeAnim, scaleSpring]) control.stop()
    }
  }, [visible, reduced, y, opacity, scale])

  useEffect(() => {
    /*
     * Track the capsule's real height, not a hard-coded one. The wrap's CSS
     * `bottom` offset is folded in — read from the computed style, never
     * duplicated — so lowering the capsule in CSS moves the reserved strip
     * with it and the gap above the panes stays one grid gap.
     *
     * The bar is a fixed-height composer at every step; the observer also
     * catches font-scale and theme changes that would alter its rendered height
     * without a prompt re-render.
     */
    const node = capsuleRef.current
    if (!node) return
    const wrap = node.parentElement
    let frame = 0
    const publish = (): void => {
      frame = 0
      const offset = wrap ? Number.parseFloat(getComputedStyle(wrap).bottom) : 0
      setCanvas({ aiBarHeight: node.offsetHeight + (Number.isFinite(offset) ? offset : 0) })
    }
    const schedule = (): void => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(publish)
    }
    schedule()
    const observer = new ResizeObserver(schedule)
    observer.observe(node)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [setCanvas])

  useEffect(() => {
    if (visible) inputRef.current?.focus()
  }, [visible])

  useEffect(() => {
    if (!visible && flyout) setFlyout(null)
  }, [visible, flyout, setFlyout])

  const [agentResponse, setAgentResponse] = useState<string | null>(null)
  const [agentStatusLine, setAgentStatusLine] = useState<string>('')
  const [streamText, setStreamText] = useState('')

  // ---- push events -------------------------------------------------------
  useEffect(() => {
    const offStatus = window.pano.agent.onStatus((status) => {
      setProcessing(status.isProcessing)
      if (status.isProcessing) {
        // A run owns the input: the previous answer is done, and the field now
        // shows the answer as it is written.
        setAgentResponse(null)
        if (typeof status.streamText === 'string') setStreamText(status.streamText)
        if (status.statusText) setAgentStatusLine(status.statusText)
      } else {
        setAgentStatusLine('')
        setStreamText('')
        if (status.statusText && status.statusText.trim()) {
          setAgentResponse(status.statusText)
        }
      }
    })
    const offLog = window.pano.agent.onLog((entries) => {
      useStore.getState().setAgentLog(entries as never)
    })
    const offUsage = window.pano.agent.onUsage((usage) => {
      useStore.getState().setTokenUsage(usage)
    })
    const offStep = window.pano.agent.onStep((step) => {
      useStore.getState().setAgentStep(step as never)
      setAgentStatusLine(`[${step.index}/${step.total}] ${step.tool}`)
    })
    return () => {
      offStatus()
      offLog()
      offUsage()
      offStep()
    }
  }, [setProcessing])

  // A fixed-height bar cannot wrap an answer. While it streams, keep the newest
  // text in view; once it finishes, go back to the beginning so the ellipsis
  // tells the reader the rest is available through Copy.
  useEffect(() => {
    const node = answerRef.current
    if (!node) return
    node.scrollLeft = isProcessing ? node.scrollWidth : 0
  }, [streamText, agentStatusLine, isProcessing])

  // ---- submit ------------------------------------------------------------
  const submit = useCallback(async () => {
    const text = promptText.trim()
    if (!text || isProcessing) return
    setAgentResponse(null)
    setStreamText('')
    setPromptText('')
    const result = await window.pano.agent.submit(text)
    if (!result.ok) pushToast('warn', result.result)
  }, [isProcessing, promptText, pushToast, setPromptText])

  const dismissResponse = useCallback((): void => {
    setAgentResponse(null)
    setStreamText('')
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [])

  /*
   * Escape keeps its pre-streaming meaning while the capsule owns focus: it
   * cancels a live run, and dismisses a finished answer. Focus on a terminal or
   * a form control is left alone so their own Escape handling is never stolen.
   */
  useEffect(() => {
    if (!isProcessing && !agentResponse) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || flyout) return
      const active = document.activeElement
      if (active && active !== document.body) return
      event.preventDefault()
      if (isProcessing) void window.pano.agent.cancel()
      else dismissResponse()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isProcessing, agentResponse, flyout, dismissResponse])

  const showAnswer = isProcessing || agentResponse !== null
  const answerText = isProcessing ? streamText : (agentResponse ?? '')
  const streamHint =
    agentStatusLine && !agentStatusLine.startsWith('> ') ? agentStatusLine : 'Thinking…'

  const usageLabel = useMemo(() => {
    if (!tokenUsage || tokenUsage.totalTokens <= 0) return ''
    return `${tokenUsage.promptTokens}+${tokenUsage.completionTokens}=${tokenUsage.totalTokens} tokens`
  }, [tokenUsage])

  // ---- live call -------------------------------------------------------------
  const live = useLiveCallController()

  // ---- dictation (Windows Speech OR External STT) ---------------------------
  const sttMode = useStore((s) => s.settings.voice?.sttMode ?? 'windows')
  const [listening, setListening] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [partial, setPartial] = useState('')
  const extSttRef = useRef<ExternalSttRecorder | null>(null)

  useEffect(() => {
    // Interim text is shown greyed; a final phrase is appended to the prompt, so
    // dictation composes with typing instead of replacing it.
    return window.pano.shell.onSpeech((message) => {
      if (useStore.getState().settings.voice?.sttMode === 'external') return
      if (message.kind === 'state') {
        if (message.state === 'started') setListening(true)
        if (message.state === 'stopped') {
          setListening(false)
          setPartial('')
        }
        if (message.state === 'failed') {
          setListening(false)
          setPartial('')
          pushToast('warn', message.message ?? 'Dictation stopped.')
        }
        return
      }
      if (message.kind === 'partial') {
        setPartial(message.text ?? '')
        return
      }
      const phrase = (message.text ?? '').trim()
      if (!phrase) return
      setPartial('')
      const store = useStore.getState()
      store.setPromptText(store.promptText ? `${store.promptText.trimEnd()} ${phrase}` : phrase)
    })
  }, [pushToast])

  useEffect(() => {
    return () => {
      if (extSttRef.current?.isRecording) {
        extSttRef.current.stopAndEncodeWav()
      }
    }
  }, [])

  const toggleMic = useCallback(async () => {
    if (sttMode === 'external') {
      if (transcribing) return
      if (extSttRef.current?.isRecording) {
        const wavBase64 = extSttRef.current.stopAndEncodeWav()
        setListening(false)
        if (!wavBase64) return
        setTranscribing(true)
        setPartial('Transcribing…')
        try {
          const result = await window.pano.shell.sttTranscribe(wavBase64)
          if (!result.ok) {
            pushToast('warn', result.error || 'External STT transcription failed.')
          } else if (result.text.trim()) {
            const store = useStore.getState()
            const phrase = result.text.trim()
            store.setPromptText(store.promptText ? `${store.promptText.trimEnd()} ${phrase}` : phrase)
          }
        } finally {
          setTranscribing(false)
          setPartial('')
        }
        return
      }
      const recorder = new ExternalSttRecorder()
      try {
        await recorder.start()
        extSttRef.current = recorder
        setListening(true)
      } catch (err) {
        pushToast('warn', `Microphone error: ${(err as Error).message}`)
      }
      return
    }

    const result = await window.pano.shell.toggleDictation()
    setListening(result.isListening)
    if (!result.supported) {
      pushToast('info', 'Dictation needs Windows speech recognition, or enable External STT in Settings -> Voice AI.')
    }
  }, [pushToast, sttMode, transcribing])

  return (
    <>
      <motion.div
        className="agent-capsule-wrap"
        style={{ y, opacity, scale, pointerEvents: visible ? 'auto' : 'none' }}
        aria-hidden={!visible}
      >
      <AnimatePresence>
        {flyout === 'agent-log' && <AgentLogFlyout key="log" />}
      </AnimatePresence>

      {/*
        The bar carries its own glass — a colour tint, no filter. When Live Mode
        is active, THIS SAME CAPSULE morphs in place into the animated Live Call
        instrument (no second floating bar).
      */}
      <div
        ref={capsuleRef}
        className={`agent-capsule${live.isActive ? ` is-live is-live-${live.status.state}` : ''}`}
      >
        <AnimatePresence>
          {live.isActive && (
            <LiveCapsuleEffects
              key="live-fx"
              state={live.status.state}
              micLevel={live.micLevel}
            />
          )}
        </AnimatePresence>

        <button
          className={`icon-btn capsule-btn${flyout === 'agent-log' ? ' is-open' : ''}`}
          title="Agent activity"
          aria-label="Agent activity log"
          aria-expanded={flyout === 'agent-log'}
          onClick={() => setFlyout(flyout === 'agent-log' ? null : 'agent-log')}
        >
          <ScrollText size={16} strokeWidth={1.75} />
          {(isProcessing || live.status.state === 'working') && (
            <span className="activity-dot" aria-hidden />
          )}
        </button>

        <button
          className={`capsule-workspace${railOpen ? ' is-open' : ''}`}
          title={`${railOpen ? 'Hide the workspace rail' : 'Show the workspace rail'} (${railShortcut})`}
          aria-label="Workspace switcher"
          aria-expanded={railOpen}
          aria-haspopup="dialog"
          onClick={toggleWorkspaceRail}
        >
          <Folder size={17} strokeWidth={1.75} />
          <span className="capsule-workspace-name">{selectedWorkspace?.name ?? 'Workspace'}</span>
        </button>

        <span className="capsule-divider" aria-hidden />

        <AnimatePresence mode="wait" initial={false}>
          {live.isActive ? (
            <LiveCapsuleStage
              key="live-stage"
              status={live.status}
              muted={live.muted}
              micLevel={live.micLevel}
              transcript={live.transcript}
              onToggleMute={live.toggleMute}
              onInterrupt={live.interrupt}
              onStop={() => void live.stopCall()}
            />
          ) : (
            <motion.div
              key="text-stage"
              className="capsule-text-stage"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              {showAnswer ? (
                <div className="capsule-answer">
                  <div
                    ref={answerRef}
                    className={`capsule-answer-text${isProcessing ? ' is-streaming' : ''}`}
                    title={answerText || streamHint}
                    aria-live={isProcessing ? 'off' : 'polite'}
                  >
                    {answerText || <span className="capsule-answer-hint">{streamHint}</span>}
                    {isProcessing && <span className="capsule-answer-caret" aria-hidden />}
                  </div>
                </div>
              ) : (
                <input
                  ref={inputRef}
                  className="capsule-input"
                  value={promptText}
                  spellCheck={false}
                  placeholder={listening ? 'Listening…' : 'Ask the AI agent to do something…'}
                  aria-label="AI prompt"
                  onChange={(e) => setPromptText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void submit()
                    }
                  }}
                />
              )}

              {/* Interim recognition, shown greyed so it is obviously not committed. */}
              {(listening || transcribing) && partial && <span className="capsule-partial">{partial}</span>}

              {usageLabel && !isProcessing && <span className="capsule-usage">{usageLabel}</span>}

              {!showAnswer && (
                <button
                  className="icon-btn capsule-btn"
                  title={
                    sttMode === 'external'
                      ? listening
                        ? 'Stop recording and transcribe'
                        : 'Dictate with External STT'
                      : 'Speech to text'
                  }
                  aria-label="Speech to text"
                  onClick={() => void toggleMic()}
                >
                  <Mic
                    size={18}
                    strokeWidth={1.75}
                    stroke={listening || transcribing ? 'var(--accent)' : 'currentColor'}
                  />
                </button>
              )}

              <LiveCallButton
                state={live.status.state}
                detail={live.status.detail}
                onClick={live.toggleCall}
              />

              {agentResponse && !isProcessing && (
                <button
                  className="icon-btn capsule-btn"
                  title="Copy response"
                  aria-label="Copy response"
                  onClick={() => {
                    void window.pano.shell.writeClipboard(agentResponse)
                    pushToast('info', 'Copied to clipboard')
                  }}
                >
                  <Copy size={16} strokeWidth={1.75} />
                </button>
              )}

              <div className="capsule-send">
                <AnimatePresence mode="popLayout" initial={false}>
                  {isProcessing ? (
                    <motion.button
                      key="stop"
                      className="icon-btn is-stop"
                      title="Stop"
                      aria-label="Stop agent"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={transition}
                      onClick={() => void window.pano.agent.cancel()}
                    >
                      <StopGlyph />
                    </motion.button>
                  ) : agentResponse ? (
                    <motion.button
                      key="dismiss"
                      className="icon-btn"
                      title="Dismiss response and start a new prompt"
                      aria-label="Dismiss response"
                      initial={{ opacity: 0, scale: 0.8, rotate: 20 }}
                      animate={{ opacity: 1, scale: 1, rotate: 0 }}
                      exit={{ opacity: 0, scale: 0.8, rotate: -20 }}
                      transition={transition}
                      onClick={dismissResponse}
                    >
                      <X size={17} strokeWidth={1.75} />
                    </motion.button>
                  ) : (
                    <motion.button
                      key="send"
                      className="icon-btn"
                      title="Send"
                      aria-label="Send prompt"
                      initial={{ opacity: 0, scale: 0.8, rotate: -20 }}
                      animate={{ opacity: 1, scale: 1, rotate: 0 }}
                      exit={{ opacity: 0, scale: 0.8, rotate: 20 }}
                      transition={transition}
                      onClick={() => void submit()}
                    >
                      <Send size={17} strokeWidth={1.75} />
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Indeterminate strip: a shimmer, not a spinner. */}
        <AnimatePresence>
          {isProcessing && (
            <motion.span
              className="capsule-progress"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              aria-hidden
            >
              <span className="capsule-progress-shimmer" />
            </motion.span>
          )}
          </AnimatePresence>
      </div>
    </motion.div>
    </>
  )
}

// ---------------------------------------------------------------------------
// glyphs — lucide carries these; only the filled stop square is bespoke
// ---------------------------------------------------------------------------

function StopGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="var(--accent)" aria-hidden>
      <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" />
    </svg>
  )
}
