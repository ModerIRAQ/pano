/**
 * In-capsule Live Mode controller, trigger button, animated surface effects,
 * and morphing live-call stage.
 *
 * Everything happens directly inside Pano's single main AI Capsule — no second
 * floating bar. When Live Mode starts, the main capsule itself transforms its
 * border light, ambient wash, kinetic visualizer, transcript stream, and right-
 * side call controls across every state:
 *   connecting · connected · listening · working · talking
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Hand, Mic, MicOff, PhoneOff, Sparkles } from 'lucide-react'
import type { LiveSessionState, LiveStatusPayload, LiveTranscriptEvent } from '@shared/types'
import { useStore } from '@renderer/state/store'
import { LiveAudioCapture, LiveAudioPlayer } from '@renderer/live/audioEngine'

const STATE_LABEL: Record<LiveSessionState, string> = {
  idle: 'Live',
  connecting: 'Connecting',
  connected: 'Connected',
  listening: 'Listening',
  working: 'Working',
  talking: 'Talking',
  error: 'Error'
}

// Symmetric acoustic bar weights for 9-bar mic-reactive listening spectrum
const LISTEN_WEIGHTS = [0.34, 0.52, 0.72, 0.9, 1.0, 0.88, 0.7, 0.5, 0.34]
// Staggered delays (ms) for 11-bar liquid talking waveform
const TALK_BARS = [
  { delay: 0, min: 0.24, max: 0.62 },
  { delay: 90, min: 0.3, max: 0.82 },
  { delay: 180, min: 0.28, max: 0.95 },
  { delay: 60, min: 0.36, max: 1.0 },
  { delay: 220, min: 0.26, max: 0.88 },
  { delay: 120, min: 0.4, max: 1.0 },
  { delay: 260, min: 0.28, max: 0.92 },
  { delay: 80, min: 0.32, max: 0.96 },
  { delay: 190, min: 0.26, max: 0.8 },
  { delay: 140, min: 0.24, max: 0.68 },
  { delay: 40, min: 0.22, max: 0.54 }
]

export function useLiveCallController() {
  const settings = useStore((s) => s.settings)
  const pushToast = useStore((s) => s.pushToast)

  const [status, setStatus] = useState<LiveStatusPayload>({
    state: 'idle',
    mode: settings.liveMode?.mode ?? 'native'
  })
  const [muted, setMuted] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [transcript, setTranscript] = useState<LiveTranscriptEvent | null>(null)

  const captureRef = useRef<LiveAudioCapture | null>(null)
  const playerRef = useRef<LiveAudioPlayer | null>(null)
  const windowsSttActiveRef = useRef(false)
  const statusRef = useRef(status)
  statusRef.current = status

  const stopLocalAudio = useCallback(() => {
    captureRef.current?.stop()
    captureRef.current = null
    playerRef.current?.dispose()
    playerRef.current = null
    setMicLevel(0)
    setMuted(false)
    if (windowsSttActiveRef.current) {
      windowsSttActiveRef.current = false
      void window.pano.shell.toggleDictation()
    }
  }, [])

  useEffect(() => {
    const offState = window.pano.live.onState((next) => {
      setStatus(next)
      if (next.state === 'idle') {
        stopLocalAudio()
        setTranscript(null)
      } else if (next.state === 'error') {
        stopLocalAudio()
        if (next.error) pushToast('warn', next.error)
      }
    })

    const offAudio = window.pano.live.onAudioOut((payload) => {
      if (!playerRef.current) {
        playerRef.current = new LiveAudioPlayer(() => {
          window.pano.live.playbackEnded()
        })
      }
      if (payload.format === 'pcm24k') {
        playerRef.current.enqueuePcm24k(payload.audioBase64)
      } else {
        void playerRef.current.playEncoded(payload.audioBase64)
      }
    })

    const offTts = window.pano.live.onTtsSpeak((payload) => {
      if (!playerRef.current) {
        playerRef.current = new LiveAudioPlayer(() => {
          window.pano.live.playbackEnded()
        })
      }
      playerRef.current.speakBrowserTts(payload.text, payload.rate, payload.voiceName)
    })

    const offInterrupt = window.pano.live.onInterruptPlayback(() => {
      playerRef.current?.flush()
    })

    const offTranscript = window.pano.live.onTranscript((entry) => {
      setTranscript((prev) => {
        if (prev && !entry.isFinal && prev.role === entry.role && entry.timestamp - prev.timestamp < 5000) {
          return { ...entry, text: `${prev.text}${entry.text}`.slice(-180) }
        }
        return entry
      })
    })

    return () => {
      offState()
      offAudio()
      offTts()
      offInterrupt()
      offTranscript()
    }
  }, [pushToast, stopLocalAudio])

  useEffect(() => {
    return window.pano.shell.onSpeech((msg) => {
      if (!windowsSttActiveRef.current) return
      if (msg.kind === 'final' && msg.text?.trim()) {
        void window.pano.live.chainedTextTurn(msg.text.trim())
      }
    })
  }, [])

  useEffect(() => {
    return () => {
      if (statusRef.current.state !== 'idle') {
        void window.pano.live.stop()
      }
      stopLocalAudio()
    }
  }, [stopLocalAudio])

  const startCall = useCallback(async () => {
    const liveCfg = useStore.getState().settings.liveMode
    const voiceCfg = useStore.getState().settings.voice
    const mode = liveCfg?.mode ?? 'native'

    setTranscript(null)
    playerRef.current = new LiveAudioPlayer(() => {
      window.pano.live.playbackEnded()
    })

    const res = await window.pano.live.start()
    if (!res.ok) {
      stopLocalAudio()
      if (res.error) pushToast('warn', res.error)
      return
    }

    const chainedUsesWindows =
      mode === 'chained' &&
      (liveCfg.chained.sttSource === 'windows' ||
        (liveCfg.chained.sttSource === 'voice-setting' && voiceCfg.sttMode === 'windows'))

    if (chainedUsesWindows) {
      const speechRes = await window.pano.shell.toggleDictation()
      if (!speechRes.supported) {
        pushToast('warn', 'Windows Speech is unavailable; switch Live STT to External STT in Settings.')
      } else {
        windowsSttActiveRef.current = speechRes.isListening
      }
      return
    }

    const capture = new LiveAudioCapture({
      mode,
      vadSilenceMs: liveCfg?.chained?.vadSilenceMs ?? 950,
      onLevel: (lvl) => setMicLevel(lvl),
      onPcm16Chunk: (b64) => window.pano.live.sendAudio(b64),
      onSpeechStart: () => {
        if (liveCfg?.bargeIn && statusRef.current.state === 'talking') {
          void window.pano.live.interrupt()
        }
      },
      onUtteranceWav: (wavBase64) => {
        void window.pano.live.chainedAudioTurn(wavBase64)
      }
    })

    try {
      await capture.start()
      captureRef.current = capture
    } catch (err) {
      void window.pano.live.stop()
      stopLocalAudio()
      pushToast('warn', `Microphone access failed: ${(err as Error).message}`)
    }
  }, [pushToast, stopLocalAudio])

  const stopCall = useCallback(async () => {
    stopLocalAudio()
    await window.pano.live.stop()
    setStatus((s) => ({ ...s, state: 'idle', detail: undefined, toolName: undefined, error: undefined }))
    setTranscript(null)
  }, [stopLocalAudio])

  const toggleCall = useCallback(() => {
    const active = status.state !== 'idle' && status.state !== 'error'
    if (active) void stopCall()
    else void startCall()
  }, [startCall, status.state, stopCall])

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev
      captureRef.current?.setMuted(next)
      return next
    })
  }, [])

  const interrupt = useCallback(() => {
    playerRef.current?.flush()
    void window.pano.live.interrupt()
  }, [])

  return {
    status,
    muted,
    micLevel,
    transcript,
    isActive: status.state !== 'idle' && status.state !== 'error',
    toggleCall,
    stopCall,
    toggleMute,
    interrupt
  }
}

// ---------------------------------------------------------------------------
// Idle Live Mode Trigger Button (sits cleanly beside Mic & Send in idle capsule)
// ---------------------------------------------------------------------------

export function LiveCallButton({
  state,
  detail,
  onClick
}: {
  state: LiveSessionState
  detail?: string
  onClick: () => void
}): JSX.Element {
  const title = detail || 'Start Live Voice Call'
  return (
    <motion.button
      type="button"
      className={`live-call-btn is-${state}`}
      title={title}
      aria-label={title}
      whileHover={{ scale: 1.06 }}
      whileTap={{ scale: 0.92 }}
      onClick={onClick}
    >
      <span className="live-btn-halo" aria-hidden />
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        aria-hidden
      >
        <line x1="4" y1="10" x2="4" y2="14" />
        <line x1="8" y1="7" x2="8" y2="17" />
        <line x1="12" y1="4.5" x2="12" y2="19.5" />
        <line x1="16" y1="7" x2="16" y2="17" />
        <line x1="20" y1="10" x2="20" y2="14" />
      </svg>
    </motion.button>
  )
}

// ---------------------------------------------------------------------------
// Ambient Surface Effects Layer (mounts inside .agent-capsule while live)
// ---------------------------------------------------------------------------

export function LiveCapsuleEffects({
  state,
  micLevel
}: {
  state: LiveSessionState
  micLevel: number
}): JSX.Element {
  const boost = Math.min(1, micLevel)
  return (
    <motion.div
      className={`capsule-live-fx is-${state}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.28 }}
      aria-hidden
    >
      <span className="capsule-live-ring" />
      <span
        className="capsule-live-wash"
        style={
          state === 'listening'
            ? { opacity: (0.45 + boost * 0.55).toFixed(2) }
            : undefined
        }
      />
      {state === 'connected' && <span className="capsule-live-sweep" />}
      <span
        className="capsule-live-ribbon"
        style={
          state === 'listening'
            ? { transform: `scaleX(${(0.32 + boost * 0.68).toFixed(2)})` }
            : undefined
        }
      />
    </motion.div>
  )
}

// ---------------------------------------------------------------------------
// Kinetic Visualizer inside the Live Capsule
// ---------------------------------------------------------------------------

function LiveKineticVisualizer({
  state,
  micLevel,
  muted
}: {
  state: LiveSessionState
  micLevel: number
  muted: boolean
}): JSX.Element {
  const level = muted ? 0 : Math.min(1, micLevel)

  if (state === 'connecting') {
    return (
      <div className="live-viz is-connecting" aria-hidden>
        <span className="live-viz-orb is-connecting">
          <span className="live-sonar-ring" />
          <span className="live-sonar-ring is-delayed" />
          <svg viewBox="0 0 24 24" width="18" height="18" className="live-orbit-svg">
            <circle
              cx="12"
              cy="12"
              r="8.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="18 14"
              strokeLinecap="round"
            />
            <circle cx="12" cy="12" r="2.8" fill="currentColor" />
          </svg>
        </span>
      </div>
    )
  }

  if (state === 'connected') {
    return (
      <div className="live-viz is-connected" aria-hidden>
        <span className="live-viz-orb is-connected">
          <span className="live-bloom-ring" />
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 12.5 9.5 17 19 7.5" className="live-check-path" />
          </svg>
        </span>
      </div>
    )
  }

  if (state === 'working') {
    return (
      <div className="live-viz is-working" aria-hidden>
        <span className="live-viz-orb is-working">
          <span className="live-work-orbit" />
          <span className="live-work-orbit is-reverse" />
          <Sparkles size={14} strokeWidth={2.1} className="live-work-spark" />
        </span>
      </div>
    )
  }

  if (state === 'listening') {
    return (
      <div className={`live-viz is-listening${muted ? ' is-muted' : ''}`} aria-hidden>
        <span className="live-spectrum">
          {LISTEN_WEIGHTS.map((w, idx) => {
            const h = muted ? 0.16 : 0.2 + level * w * 0.8
            return (
              <span
                key={idx}
                className="live-spec-bar"
                style={{
                  transform: `scaleY(${h.toFixed(2)})`,
                  animationDelay: `${idx * 75}ms`
                }}
              />
            )
          })}
        </span>
      </div>
    )
  }

  // Talking — lush 11-bar harmonic wave
  return (
    <div className="live-viz is-talking" aria-hidden>
      <span className="live-spectrum is-talking">
        {TALK_BARS.map((bar, idx) => (
          <span
            key={idx}
            className="live-spec-bar is-talking"
            style={
              {
                animationDelay: `${bar.delay}ms`,
                '--bar-min': bar.min,
                '--bar-max': bar.max
              } as React.CSSProperties
            }
          />
        ))}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// In-Capsule Live Stage (replaces prompt input + right actions while active)
// ---------------------------------------------------------------------------

export function LiveCapsuleStage({
  status,
  muted,
  micLevel,
  transcript,
  onToggleMute,
  onInterrupt,
  onStop
}: {
  status: LiveStatusPayload
  muted: boolean
  micLevel: number
  transcript: LiveTranscriptEvent | null
  onToggleMute: () => void
  onInterrupt: () => void
  onStop: () => void
}): JSX.Element {
  const modeLabel = status.mode === 'native' ? 'Gemini Live' : 'Chained'
  const stateTitle = status.toolName ? `Working · ${status.toolName}` : STATE_LABEL[status.state]

  const tickerText = transcript?.text
    ? `${transcript.role === 'user' ? 'You: ' : transcript.role === 'tool' ? 'Tool: ' : ''}${transcript.text}`
    : status.detail ||
      (muted
        ? 'Microphone muted'
        : status.state === 'connecting'
          ? 'Opening real-time audio channel…'
          : status.state === 'connected'
            ? 'Live voice link established'
            : status.state === 'working'
              ? 'Operating Pano workspace…'
              : status.state === 'talking'
                ? 'Speaking…'
                : 'Speak naturally — Pano is listening')

  return (
    <motion.div
      className={`capsule-live-stage is-${status.state}`}
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
    >
      <LiveKineticVisualizer state={status.state} micLevel={micLevel} muted={muted} />

      <div className="capsule-live-copy">
        <div className="capsule-live-meta">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={stateTitle}
              className={`capsule-live-pill is-${status.state}`}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
            >
              <span className="capsule-live-pill-dot" aria-hidden />
              <span>{stateTitle}</span>
            </motion.span>
          </AnimatePresence>
          <span className="capsule-live-mode">{modeLabel}</span>
        </div>

        <div className="capsule-live-ticker" title={tickerText}>
          {tickerText}
        </div>
      </div>

      <div className="capsule-live-controls">
        <AnimatePresence initial={false}>
          {(status.state === 'talking' || status.state === 'working') && (
            <motion.button
              key="interrupt"
              type="button"
              className="capsule-live-ctrl"
              title="Interrupt Pano"
              aria-label="Interrupt response"
              initial={{ opacity: 0, scale: 0.72, width: 0 }}
              animate={{ opacity: 1, scale: 1, width: 34 }}
              exit={{ opacity: 0, scale: 0.72, width: 0 }}
              transition={{ type: 'spring', stiffness: 520, damping: 34 }}
              onClick={onInterrupt}
            >
              <Hand size={15} strokeWidth={1.9} />
            </motion.button>
          )}
        </AnimatePresence>

        <motion.button
          type="button"
          className={`capsule-live-ctrl${muted ? ' is-muted' : ''}`}
          title={muted ? 'Unmute microphone' : 'Mute microphone'}
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
          whileTap={{ scale: 0.9 }}
          onClick={onToggleMute}
        >
          {muted ? <MicOff size={15} strokeWidth={1.95} /> : <Mic size={15} strokeWidth={1.95} />}
        </motion.button>

        <motion.button
          type="button"
          className="capsule-live-ctrl is-hangup"
          title="End Live Call"
          aria-label="End Live Call"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          onClick={onStop}
        >
          <PhoneOff size={15} strokeWidth={2.1} />
        </motion.button>
      </div>
    </motion.div>
  )
}
