/**
 * The boot screen a terminal pane shows while its shell or TUI comes up.
 *
 * A canvas of falling glyph columns in the theme accent, with a compact status
 * pill naming what is launching. It covers the gap between "PTY spawned" and
 * "the program drew its first real frame" — for a TUI like opencode or claude
 * that is a second or two of an otherwise blank pane, which reads as broken.
 *
 * The rain is drawn with `destination-out` fades rather than a solid backdrop,
 * so the trails dissolve into the pane's glass instead of painting a black box
 * over it. The loop pauses while the pane is off screen and stops entirely once
 * the overlay leaves, so a parked pane costs nothing.
 */
import { useEffect, useRef, useState } from 'react'

const GLYPHS =
  'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789ABCDEF<>{}[]/\\=+*#$%&'

const CELL = 14
/** Frame budget: the rain reads as motion at ~28 fps and costs half of 60. */
const FRAME_MS = 1000 / 28

interface Props {
  /** What is launching — the tool name, or the shell for a plain terminal. */
  label: string
  /** True once the program has drawn; starts the exit fade. */
  done: boolean
  /** False while the pane is parked off screen — pauses the loop. */
  visible: boolean
}

function readAccent(el: HTMLElement): string {
  const card = el.closest('.pane-card') as HTMLElement | null
  const paneAccent = (card ? getComputedStyle(card).getPropertyValue('--pane-accent') : '').trim()
  if (paneAccent && paneAccent !== 'var(--accent-terminal)') return paneAccent
  const raw = getComputedStyle(el).getPropertyValue('--accent').trim()
  return raw || '#39d08f'
}

export function TerminalBootOverlay({ label, done, visible }: Props): JSX.Element | null {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [mounted, setMounted] = useState(true)
  const [elapsed, setElapsed] = useState(0)

  // Unmount after the exit fade so the loop and observer are torn down;
  // re-mount if the user restarts an exited session.
  useEffect(() => {
    if (!done) {
      setMounted(true)
      setElapsed(0)
      return
    }
    const t = window.setTimeout(() => setMounted(false), 460)
    return () => window.clearTimeout(t)
  }, [done])

  useEffect(() => {
    if (done) return
    const started = performance.now()
    const t = window.setInterval(() => setElapsed((performance.now() - started) / 1000), 150)
    return () => window.clearInterval(t)
  }, [done])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !mounted || !visible) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const accent = readAccent(canvas)
    let width = 0
    let height = 0
    let drops: number[] = []
    let speeds: number[] = []
    let warmed = false

    const stepRain = (): void => {
      if (width <= 0 || height <= 0) return
      // Fade existing glyph trails toward transparent, preserving pane glass.
      ctx.globalCompositeOperation = 'destination-out'
      ctx.fillStyle = 'rgba(0, 0, 0, 0.13)'
      ctx.fillRect(0, 0, width, height)
      ctx.globalCompositeOperation = 'source-over'
      ctx.font = `${CELL - 2}px 'Cascadia Mono', Consolas, monospace`
      ctx.textBaseline = 'top'

      const maxRow = Math.max(8, height / CELL)
      for (let i = 0; i < drops.length; i++) {
        const row = drops[i]
        const y = row * CELL
        const x = i * CELL
        if (y > -CELL && y < height + CELL) {
          // Body glyph one cell above in pure accent
          if (y - CELL >= 0) {
            const trailGlyph = GLYPHS[(Math.random() * GLYPHS.length) | 0]
            ctx.fillStyle = accent
            ctx.globalAlpha = 0.62
            ctx.fillText(trailGlyph, x, y - CELL)
          }
          // Leading head glyph with crisp phosphor highlight
          const headGlyph = GLYPHS[(Math.random() * GLYPHS.length) | 0]
          const isBrightHead = Math.random() < 0.28
          ctx.fillStyle = isBrightHead ? '#ffffff' : accent
          ctx.globalAlpha = isBrightHead ? 0.92 : 0.78
          if (isBrightHead) {
            ctx.shadowColor = accent
            ctx.shadowBlur = 6
          }
          ctx.fillText(headGlyph, x, y)
          if (isBrightHead) {
            ctx.shadowBlur = 0
          }
          ctx.globalAlpha = 1
        }
        drops[i] += speeds[i]
        if (y > height && Math.random() > 0.955) {
          drops[i] = -Math.random() * 5
          speeds[i] = 0.55 + Math.random() * 0.85
        } else if (row > maxRow + 6) {
          drops[i] = -Math.random() * 4
        }
      }
    }

    const resize = (): void => {
      const dpr = window.devicePixelRatio || 1
      width = canvas.clientWidth
      height = canvas.clientHeight
      if (width <= 0 || height <= 0) return
      canvas.width = Math.max(1, Math.floor(width * dpr))
      canvas.height = Math.max(1, Math.floor(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const columns = Math.ceil(width / CELL)
      const rows = Math.max(10, height / CELL)
      drops = Array.from({ length: columns }, (_, i) =>
        drops[i] !== undefined ? drops[i] : (Math.random() * 0.85 - 0.35) * rows
      )
      speeds = Array.from({ length: columns }, (_, i) => speeds[i] ?? 0.55 + Math.random() * 0.85)
      // Pre-warm the digital rain on initial measure so frame 0 already shows cascading trails
      if (!warmed) {
        warmed = true
        for (let k = 0; k < 10; k++) stepRain()
      }
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    let raf = 0
    let last = 0
    const frame = (now: number): void => {
      raf = requestAnimationFrame(frame)
      if (now - last < FRAME_MS) return
      last = now
      stepRain()
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [mounted, visible])

  if (!mounted) return null

  const slow = elapsed > 8
  return (
    <div className={`term-boot${done ? ' is-leaving' : ''}`} aria-live="polite" aria-label={`Starting ${label}`}>
      <canvas ref={canvasRef} className="term-boot-rain" aria-hidden />
      <div className="term-boot-vignette" aria-hidden />
      <div className="term-boot-card">
        <span className="term-boot-pulse" aria-hidden />
        <div className="term-boot-text">
          <span className="term-boot-title">{label}</span>
          <span className="term-boot-sub">
            {slow ? 'still starting' : 'initializing'}
            <span className="term-boot-caret" aria-hidden>
              ▍
            </span>
          </span>
        </div>
        <span className="term-boot-time">{elapsed.toFixed(1)}s</span>
      </div>
    </div>
  )
}
