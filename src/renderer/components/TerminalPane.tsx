/**
 * A terminal pane: xterm.js front end for a node-pty session.
 *
 * Three things here are deliberate upgrades over the Avalonia renderer:
 *
 *  1. **Cells are measured, not guessed.** The grid is filled edge to edge by
 *     `fillNow` below (a pitch search plus a sub-percent font tune), judged by
 *     the screen xterm actually produced — a full-screen TUI paints to the
 *     pane's edge instead of stopping a cell short. Always the DOM renderer
 *     (no WebGL addon is loaded), so the cell is xterm's own
 *     `_charSizeService` number put through `DomRenderer`'s device-pixel
 *     arithmetic, never a second measurement that could disagree with it.
 *  2. **The canvas is a `ResizeObserver`, not a window resize listener.** Panes
 *     change size continuously during a spring relayout; observing the element
 *     means the fit follows real geometry. The grid tracks the box
 *     synchronously on every change — the callback runs before paint, so a
 *     full-screen TUI renders into the new box in the same frame instead of
 *     waiting for the size to stabilise (a deferred fit left opencode stale
 *     for the whole gesture, with an empty band at the bottom of the pane).
 *     The font tune re-rasters every cell, so it lands once after a quiet
 *     period (`resizeCoordinator`), and a pane that is merely hidden never
 *     fits at all.
 *  3. **Output is written through `write()` with a callback.** xterm parses
 *     asynchronously, so we only know the post-parse cursor position after the
 *     callback — which is exactly what the DSR-6n reply needs.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal, type IBuffer } from '@xterm/xterm'
import { SerializeAddon } from '@xterm/addon-serialize'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { RotateCw, ArrowDown, X } from 'lucide-react'
import { TerminalBootOverlay } from '@renderer/components/TerminalBootOverlay'
import { useStore } from '@renderer/state/store'
import { resolveTerminalTheme } from '@renderer/state/theme'
import { chooseTerminalFill, FILL_EPSILON } from '@renderer/terminalFill'
import { extractFileLinks, resolveFileLinkPath } from '@renderer/terminalFileLinks'
import {
  appWantsMouse,
  getSgrButton,
  getSgrMods,
  formatSgrMouse,
  getCellCoordinates
} from '@renderer/terminalMouse'
import { createResizeGate } from '@renderer/resizeGate'
import { createResizeCoordinator } from '@renderer/resizeCoordinator'
import { isDuplicateTerminalReply } from '@renderer/terminalReplies'
import type { PaneView } from '@renderer/state/store'

/** The line height every terminal is built and kept at. The fill never moves
 *  it: filling the pane is the anchor's and the painted band's job, not the
 *  row pitch's. */
const BASE_LINE_HEIGHT = 1.2

/*
 * There is deliberately no hold on output after a grid change.
 *
 * There used to be — a fixed `REPAINT_WINDOW_MS = 60` that withheld PTY
 * output after any resize and then delivered the whole held batch as one
 * write, on the theory that a diffing TUI's re-render would then land in a
 * single paint. It made things systematically worse, and the reason is worth
 * writing down because it reads exactly like a fix:
 *
 *   - xterm's `WriteBuffer` never parses a large write in one go. It yields
 *     to `setTimeout` after `WRITE_TIMEOUT_MS = 12` ms of parsing, and the
 *     browser paints between those macrotasks — so a held mega-write is
 *     *guaranteed* to be visible as partial rows, which is the very stutter
 *     the hold was meant to remove. Small per-frame writes stay under that
 *     slice boundary; a 60 ms accumulation never does.
 *   - It also made the redraw late by construction: the first 60 ms of the
 *     TUI's correction were withheld from the screen on purpose.
 *
 * The Avalonia build this app is a port of never held anything. It paints the
 * whole retained cell grid once per composition pass, so atomicity is free,
 * and it pushes a PTY resize synchronously on layout with no debounce, no
 * settle and no hold — deduped only by unchanged integer cols/rows. The
 * closest correct behaviour here is the output effect near the bottom of this
 * file: coalesce to one write per animation frame, and nothing else.
 */

/**
 * The natural glyph cell at a given size, measured directly.
 *
 * A fallback only. `readCharSize` below gets xterm's *own* number whenever
 * the terminal has opened, and that is the one that matters — a canvas that
 * disagrees by a hundredth of a pixel is enough to drop a column. This exists
 * for the window before `_charSizeService` has a valid measurement.
 *
 * A 2d canvas `measureText` is the same strategy xterm itself prefers, so the
 * two agree to well under the half-pixel the verify step allows.
 */
function measureNaturalCell(family: string, size: number): { width: number; height: number } | null {
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) return null
    ctx.font = `${size}px ${family}`
    const metrics = ctx.measureText('W')
    const ascent = metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent ?? size * 0.8
    const descent = metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent ?? size * 0.2
    if (!(metrics.width > 0) || !(ascent + descent > 0)) return null
    return { width: metrics.width, height: ascent + descent }
  } catch {
    return null
  }
}

/**
 * The private corners of xterm the fill has to read.
 *
 * None of this is exported by `@xterm/xterm` — `CharSizeService` and the
 * renderer's `dimensions` are both private — and it is precisely where the
 * truth lives: the cell the renderer derived, and the screen it laid out.
 * Keeping the casts in one place is what stops them spreading.
 */
interface XtermInternals {
  _charSizeService?: { width?: number; height?: number; hasValidSize?: boolean }
  _core?: {
    _renderService?: {
      dimensions?: { css?: { canvas?: { width: number; height: number } } }
    }
  }
}

/**
 * The cell xterm measured, at whatever size the terminal is on now.
 *
 * This is `measureText('W')` plus the font box, which is exactly the number
 * `_updateDimensions` feeds into the grid — so the fill plans from the same
 * measurement the renderer will use, instead of hoping a second one agrees.
 */
function readCharSize(term: Terminal): { width: number; height: number } | null {
  const service = (term as unknown as XtermInternals)._charSizeService
  if (service && service.hasValidSize !== false && (service.width ?? 0) > 0 && (service.height ?? 0) > 0) {
    return { width: service.width as number, height: service.height as number }
  }
  return null
}

/**
 * The screen xterm actually laid out, CSS px.
 *
 * The only honest answer to "is the pane covered" — `term.cols * cell` is a
 * prediction, and this is the element a full-screen TUI paints against.
 */
function readScreen(term: Terminal): { width: number; height: number } | null {
  const canvas = (term as unknown as XtermInternals)._core?._renderService?.dimensions?.css?.canvas
  if (!canvas || !(canvas.width > 0) || !(canvas.height > 0)) return null
  return { width: canvas.width, height: canvas.height }
}

function terminalWantsMouse(term: Terminal): boolean {
  return appWantsMouse(term.modes?.mouseTrackingMode, term.buffer.active.type)
}

function getCellFromPoint(
  term: Terminal,
  clientX: number,
  clientY: number
): { col: number; row: number } | null {
  const charSize = readCharSize(term)
  if (!charSize || !term.element) return null
  const screenEl = term.element.querySelector('.xterm-screen') as HTMLElement | null
  const rect = (screenEl ?? term.element).getBoundingClientRect()
  return getCellCoordinates(clientX, clientY, {
    cols: term.cols,
    rows: term.rows,
    charWidth: charSize.width,
    charHeight: charSize.height,
    elementLeft: rect.left,
    elementTop: rect.top
  })
}

/**
 * Cursor and blink follow the shell.
 *
 * Windows shells render a *block* cursor because they overwrite the character
 * in place; a bar cursor over cmd reads as a rendering bug. POSIX shells draw a
 * thin bar. Getting this wrong is the single most "not a real terminal" detail
 * there is.
 */
function cursorStyleFor(shellName: string): { style: 'block' | 'bar'; blink: boolean } {
  const shell = shellName.toLowerCase()
  const windowsShell = /^(cmd|command|conhost|powershell|pwsh|terminal)/.test(shell)
  return windowsShell ? { style: 'block', blink: true } : { style: 'bar', blink: true }
}

/**
 * The box the fit divides by: the host's content box, less the terminal
 * element's own padding.
 *
 * One function shared by the plan and the fit, because `proposeDimensions`
 * reads it through `parseInt` — a fractional pane reads a pixel narrower that
 * way than `host.clientWidth` does, and a plan built from the other number
 * predicts a grid the fit will never produce. The fill's verify compares the
 * prediction against reality, so the two have to be measuring one thing.
 */
function fitBox(parent: HTMLElement, element: HTMLElement): { width: number; height: number } {
  const parentStyle = window.getComputedStyle(parent)
  const elementStyle = window.getComputedStyle(element)
  const num = (value: string): number => {
    const parsed = parseInt(value)
    return Number.isNaN(parsed) ? 0 : parsed
  }
  return {
    width: Math.max(
      0,
      num(parentStyle.width) - (num(elementStyle.paddingRight) + num(elementStyle.paddingLeft))
    ),
    height: num(parentStyle.height) - (num(elementStyle.paddingTop) + num(elementStyle.paddingBottom))
  }
}

/**
 * The background the TUI paints its cells with, applied to the pane body;
 * cleared when nothing is painted (a plain shell).
 *
 * The grid is a floor fit at the user's own line height, anchored to the
 * pane's bottom edge, so the lattice remainder — always less than one row —
 * sits *above* the first row (see terminalFill.ts). Painting that band with
 * the TUI's own background is what makes the pane read filled edge to edge:
 * the band is the same colour as the row below it, the shell's last row is
 * the pane's last row, and no glyph is clipped anywhere. A plain shell
 * samples no background and the band stays the pane's glass, exactly as a
 * terminal in a pane should look.
 *
 * A sampled colour is only adopted when it covers a real share of the grid.
 * Counting the most common explicit cell background — regardless of how much
 * of the screen it covers — hands the pane to the largest *accent*: qoder
 * leaves almost every cell on the terminal's own background and paints only
 * its cursor block, so one light-grey cell used to become the whole pane and
 * the light text disappeared into it. A TUI that actually fills the screen
 * paints most of its width with its own background; a plain shell or an
 * accent-painted TUI does not, and stays on the theme's glass.
 *
 * Coverage is measured in CSS pixels from the spans' widths, because the DOM
 * renderer merges equal-styled cells into one span — a full-width background
 * is one element, not a count of cells.
 */
function sampleTuiBackground(host: HTMLElement): void {
  const rows = host.querySelector('.xterm-rows')
  if (!rows || rows.children.length === 0) {
    host.style.backgroundColor = ''
    return
  }
  const rowCount = rows.children.length
  // Sample top, middle, and bottom rows with offsetWidth rather than forcing
  // hundreds of getBoundingClientRect() synchronous layout flushes every 250ms.
  const sampleIndices = new Set<number>()
  for (let i = 0; i < Math.min(2, rowCount); i++) sampleIndices.add(i)
  sampleIndices.add(Math.floor(rowCount / 2))
  for (let i = Math.max(0, rowCount - 2); i < rowCount; i++) sampleIndices.add(i)

  const counts = new Map<string, number>()
  let sampledWidth = 0

  for (const idx of sampleIndices) {
    const row = rows.children[idx] as HTMLElement | undefined
    if (!row) continue
    const rowW = row.offsetWidth || host.clientWidth
    sampledWidth += rowW
    for (const cell of Array.from(row.children) as HTMLElement[]) {
      const bg = cell.style.backgroundColor
      if (!bg || bg === 'transparent' || bg.startsWith('rgba(0, 0, 0, 0')) continue
      counts.set(bg, (counts.get(bg) ?? 0) + (cell.offsetWidth || 0))
    }
  }

  let colour = ''
  let best = 0
  for (const [bg, covered] of counts) {
    if (covered > best) {
      best = covered
      colour = bg
    }
  }
  host.style.backgroundColor = sampledWidth > 0 && best >= sampledWidth * 0.45 ? colour : ''
}

interface Props {
  pane: PaneView
  visible: boolean
}

export function TerminalPane({ pane, visible }: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  /** The fill pass (grid now, font tune at settle); set on create. */
  const fillRef = useRef<(() => void) | null>(null)
  const serializeRef = useRef<SerializeAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  /** Live match count from the SearchAddon, read by search(). */
  const searchCounts = useRef({ total: 0, index: 0 })
  const snapshotTimer = useRef(0)
  const readyRef = useRef(false)
  const restartRef = useRef<(() => void) | null>(null)
  const uidRef = useRef(pane.uid)
  uidRef.current = pane.uid
  const workingDirRef = useRef(pane.workingDirectory)
  workingDirRef.current = pane.workingDirectory
  const [scrolledUp, setScrolledUp] = useState(false)
  const [hasUnread, setHasUnread] = useState(false)
  const scrolledUpRef = useRef(false)
  scrolledUpRef.current = scrolledUp
  /*
   * Mirrored for the ResizeObserver: a parked pane must not track box changes
   * (a hide/show round trip would push two ConPTY resizes and repaint an
   * inline TUI at the top of the pane). The observer is the only gated caller
   * — `refitNow` itself still works for panes spawned in a background
   * workspace, which need an initial grid to launch with.
   */
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  /** Scroll pinned to the prompt when the pane went off screen. */
  const wasAtBottomRef = useRef(true)
  /** The shell main actually resolved, used for the cursor style. */
  const resolvedShellName = useRef(pane.shellName)

  /*
   * Boot overlay: up from mount until the program has drawn something real.
   *
   * "Real" means visible glyphs on the active screen (a shell prompt on the
   * normal screen, or rendered UI lines on the alternate screen once a TUI like
   * opencode finishes clearing its background and paints its interface). A
   * minimum display beat keeps fast shells from flickering for a single frame,
   * and a fallback timer guarantees the overlay can never strand a silent pane.
   */
  const MIN_BOOT_MS = 550
  const [booted, setBooted] = useState(false)
  const bootingRef = useRef(true)
  const bootStartedAt = useRef(performance.now())
  const bootFinishTimer = useRef(0)
  const altFlushes = useRef(0)
  const finishBoot = (): void => {
    if (!bootingRef.current) return
    bootingRef.current = false
    const remain = Math.max(0, MIN_BOOT_MS - (performance.now() - bootStartedAt.current))
    if (remain === 0) {
      setBooted(true)
    } else {
      bootFinishTimer.current = window.setTimeout(() => {
        bootFinishTimer.current = 0
        setBooted(true)
      }, remain)
    }
  }
  const checkBooted = (term: Terminal): void => {
    if (!bootingRef.current) return
    const buffer = term.buffer.active
    const isAlt = buffer.type === 'alternate'
    if (isAlt) {
      altFlushes.current += 1
      if (altFlushes.current >= 10) {
        finishBoot()
        return
      }
    }
    const minLines = isAlt ? 2 : 1
    let nonEmpty = 0
    for (let y = 0; y < term.rows; y++) {
      const line = buffer.getLine(buffer.viewportY + y)
      if (line && line.translateToString(true).trim().length > 0) {
        nonEmpty += 1
        if (nonEmpty >= minLines) {
          finishBoot()
          return
        }
      }
    }
  }
  useEffect(() => {
    const t = window.setTimeout(finishBoot, 15000)
    return () => {
      window.clearTimeout(t)
      if (bootFinishTimer.current) window.clearTimeout(bootFinishTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const rawBootLabel = (pane.startupCommand || '').trim().split(/\s+/)[0] || pane.shellName || 'terminal'
  const bootLabel =
    rawBootLabel.toLowerCase() === 'antigravity' || rawBootLabel.toLowerCase() === 'agy'
      ? 'Antigravity'
      : rawBootLabel.toLowerCase() === 'devin'
        ? 'Devin'
        : rawBootLabel

  const settings = useStore((s) => s.settings)
  const persistScrollback = settings.persistTerminalScrollback
  const copyOnSelect = settings.copyOnSelect
  const copyWithFormatting = useStore((s) => s.settings.copyWithFormatting)
  const confirmMultilinePaste = useStore((s) => s.settings.confirmMultilinePaste)
  void confirmMultilinePaste
const setTerminalState = useStore((s) => s.setTerminalState)
  const setActivePane = useStore((s) => s.setActivePane)

  /**
   * Per-pane font zoom, and the only reason this is stateful at all.
   *
   * xterm.js binds no zoom chord of its own — every key that is not one of its
   * four internal bindings is forwarded to the shell — so these have to be
   * intercepted here or `Ctrl+=` types `=` into the user's prompt. Each pane keeps
   * its own size, which is the whole point of zooming one: reading a long log
   * should not resize the pane next to it.
   *
   * The value is not persisted. Settings owns the default, and writing a zoom
   * back into it would silently change every other pane and every future session.
   */
  const [zoom, setZoom] = useState(settings.terminalFontSize)
  const zoomRef = useRef(zoom)
  useEffect(() => {
    // A settings change re-bases the zoom unless the user has moved it themselves.
    setZoom(settings.terminalFontSize)
  }, [settings.terminalFontSize])
  useEffect(() => {
    zoomRef.current = zoom
    try {
      fillRef.current?.()
    } catch {
      /* the pane is mid-animation */
    }
  }, [zoom])

  // ---- create ------------------------------------------------------------
  useEffect(() => {
const host = hostRef.current
    if (!host) return
    /** Undo handles for the DOM listeners registered below; the element outlives us. */
    const hostListeners: Array<() => void> = []

const theme = resolveTerminalTheme(settings.terminalThemeId, settings.highContrast, settings.theme)
    const cursor = cursorStyleFor(pane.shellName || resolvedShellName.current)
    const term = new Terminal({
      fontFamily: settings.terminalFontFamily,
      fontSize: zoomRef.current,
      // 1.2 keeps a 13px cell readable without the rows feeling cramped; the
      // default 1.0 clips descenders on some font stacks at small sizes.
      lineHeight: 1.2,
      letterSpacing: 0,
      cursorBlink: cursor.blink,
      cursorStyle: cursor.style,
      cursorWidth: 2,
      // A block cursor over a Windows shell is the norm, so the caret must not
      // also invert the glyph underneath it.
      cursorInactiveStyle: 'outline',
      allowProposedApi: true,
      // Windows Terminal's behaviour: bold text uses the bright palette variant.
      // Without it `git status` renders staged/unstaged identically.
      drawBoldTextInBrightColors: true,
      minimumContrastRatio: 1,
      scrollback: 5000,
      smoothScrollDuration: 90,
      macOptionIsMeta: true,
      theme: {
        // Transparent, so the pane's glass reads through the shell text. The
        // surface behind it (`.pane-content`) supplies the tint.
        background: 'rgba(0,0,0,0)',
        foreground: theme.foreground,
        cursor: theme.cursor,
        cursorAccent: theme.cursorAccent,
        selectionBackground: theme.selectionBackground,
        selectionForeground: undefined,
        black: theme.black,
        red: theme.red,
        green: theme.green,
        yellow: theme.yellow,
        blue: theme.blue,
        magenta: theme.magenta,
        cyan: theme.cyan,
        white: theme.white,
        brightBlack: theme.brightBlack,
        brightRed: theme.brightRed,
        brightGreen: theme.brightGreen,
        brightYellow: theme.brightYellow,
        brightBlue: theme.brightBlue,
        brightMagenta: theme.brightMagenta,
        brightCyan: theme.brightCyan,
        brightWhite: theme.brightWhite
      }
    })

    const serialize = new SerializeAddon()
    const search = new SearchAddon()
    const unicode = new Unicode11Addon()
    term.loadAddon(serialize)
    term.loadAddon(search)
    term.loadAddon(unicode)
    term.loadAddon(new WebLinksAddon((_event, url) => {
      void window.pano.shell.openExternal(url)
    }))
    const fileLinkDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const line = term.buffer.active.getLine(bufferLineNumber - 1)
        if (!line) {
          callback(undefined)
          return
        }
        const text = line.translateToString(true)
        const found = extractFileLinks(text)
        if (found.length === 0) {
          callback(undefined)
          return
        }
        callback(
          found.map((m) => ({
            range: {
              start: { x: m.startIndex + 1, y: bufferLineNumber },
              end: { x: m.endIndex, y: bufferLineNumber }
            },
            text: m.text,
            activate: () => {
              const resolved = resolveFileLinkPath(m.path, workingDirRef.current)
              if (resolved) void window.pano.shell.openExternal(resolved)
            }
          }))
        )
      }
    })
    const scrollDisposable = term.onScroll(() => {
      const buf = term.buffer.active
      const up = buf.type === 'normal' && buf.baseY > 0 && buf.viewportY < buf.baseY - 1
      if (scrolledUpRef.current !== up) setScrolledUp(up)
      if (!up) setHasUnread(false)
    })
    term.unicode.activeVersion = '11'

    // Reported by the addon's results event; read by search so the bar can show n/N.
    const onResults = (r: { resultCount: number; resultIndex: number }): void => {
      searchCounts.current = { total: r.resultCount, index: r.resultIndex }
    }
    const resultsDisposable = search.onDidChangeResults(onResults)

    /*
     * xterm answers DA1, CPR, DECRQM and the OSC colour queries itself, and
     * routes the answers through `onData` — the same pipe as keystrokes. Main
     * already answered every one of them inside the PTY read callback, so
     * forwarding this copy too hands the app two replies; it consumes the
     * first and types the second into its input parser. That is what leaves
     * stale settings/theme panels behind and corrupts prompts. See
     * terminalReplies.ts for which replies main owns.
     */
    const onData = (data: string): void => {
      if (isDuplicateTerminalReply(data, term.buffer.active.type === 'alternate')) return
      void window.pano.terminal.write(uidRef.current, data)
    }
    const onBinary = (data: string): void => {
      void window.pano.terminal.write(uidRef.current, data)
    }
    const disposable = term.onData(onData)
    const binaryDisposable = term.onBinary(onBinary)

    // ---- interactive mouse forwarding (baseline for opencode & TUIs) -------
    let forwardingSession = false
    let pressedButton = 0
    let lastMotionCell = { col: -1, row: -1 }

    const onPointerDown = (event: PointerEvent): void => {
      // Shift bypasses app mouse capture for native text selection (universal terminal standard)
      if (event.shiftKey) return
      // Right click is reserved for clipboard copy/paste; ignore here
      if (event.button !== 0 && event.button !== 1) return
      if (!terminalWantsMouse(term)) return

      // When xterm has an active mouse tracking protocol (Unix TUIs, opencode, vim, etc.),
      // allow xterm's built-in, fuzzed mouse service to handle mousedown, mouseup, and motion natively.
      // Blocking or intercepting here prevents xterm's native mousedown from firing and breaks clicks.
      if (term.modes?.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none') {
        setActivePane(uidRef.current)
        return
      }

      // Fallback for pure Win32 Console apps running in alternate buffer without DECSET
      const cell = getCellFromPoint(term, event.clientX, event.clientY)
      if (!cell) return

      event.preventDefault()
      event.stopImmediatePropagation()
      term.focus()
      setActivePane(uidRef.current)

      const btnCode = getSgrButton(event.button)
      const mods = getSgrMods(event)
      const code = btnCode | mods
      const seq = formatSgrMouse(code, cell.col, cell.row, false)
      void window.pano.terminal.write(uidRef.current, seq)

      forwardingSession = true
      pressedButton = event.button
      lastMotionCell = cell

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (!forwardingSession) return
        const moveCell = getCellFromPoint(term, moveEvent.clientX, moveEvent.clientY)
        if (moveCell && (moveCell.col !== lastMotionCell.col || moveCell.row !== lastMotionCell.row)) {
          lastMotionCell = moveCell
          const motionCode = (32 + getSgrButton(pressedButton)) | getSgrMods(moveEvent)
          const motionSeq = formatSgrMouse(motionCode, moveCell.col, moveCell.row, false)
          void window.pano.terminal.write(uidRef.current, motionSeq)
        }
      }

      const onPointerUp = (upEvent: PointerEvent): void => {
        window.removeEventListener('pointermove', onPointerMove, true)
        window.removeEventListener('pointerup', onPointerUp, true)
        if (!forwardingSession) return
        forwardingSession = false

        const upCell = getCellFromPoint(term, upEvent.clientX, upEvent.clientY) ?? lastMotionCell
        const releaseCode = getSgrButton(pressedButton) | getSgrMods(upEvent)
        const releaseSeq = formatSgrMouse(releaseCode, upCell.col, upCell.row, true)
        void window.pano.terminal.write(uidRef.current, releaseSeq)
        upEvent.preventDefault()
        upEvent.stopImmediatePropagation()
      }

      window.addEventListener('pointermove', onPointerMove, true)
      window.addEventListener('pointerup', onPointerUp, true)
    }

    const onMouseDown = (event: MouseEvent): void => {
      if (event.shiftKey || event.button > 1 || !terminalWantsMouse(term)) return
      // When xterm has active mouse tracking, let xterm's native mousedown handler run
      if (term.modes?.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }

    const onPointerHover = (event: PointerEvent): void => {
      if (forwardingSession || event.shiftKey) return
      if (term.modes?.mouseTrackingMode !== 'any' || event.buttons !== 0) return

      const cell = getCellFromPoint(term, event.clientX, event.clientY)
      if (cell && (cell.col !== lastMotionCell.col || cell.row !== lastMotionCell.row)) {
        lastMotionCell = cell
        const hoverCode = 35 | getSgrMods(event)
        const hoverSeq = formatSgrMouse(hoverCode, cell.col, cell.row, false)
        void window.pano.terminal.write(uidRef.current, hoverSeq)
      }
    }

    const onWheel = (event: WheelEvent): void => {
      if (event.shiftKey || !terminalWantsMouse(term) || event.deltaY === 0) return

      const cell = getCellFromPoint(term, event.clientX, event.clientY)
      if (!cell) return

      event.preventDefault()
      event.stopImmediatePropagation()

      const btn = event.deltaY < 0 ? 64 : 65
      const code = btn | getSgrMods(event)
      const seq = formatSgrMouse(code, cell.col, cell.row, false)
      void window.pano.terminal.write(uidRef.current, seq)
    }

    host.addEventListener('pointerdown', onPointerDown, true)
    host.addEventListener('mousedown', onMouseDown, true)
    host.addEventListener('pointermove', onPointerHover)
    host.addEventListener('wheel', onWheel, { capture: true, passive: false })

    hostListeners.push(() => {
      host.removeEventListener('pointerdown', onPointerDown, true)
      host.removeEventListener('mousedown', onMouseDown, true)
      host.removeEventListener('pointermove', onPointerHover)
      host.removeEventListener('wheel', onWheel, true)
    })

    /**
     * Pasting arrives as a DOM `paste` event on the hidden textarea xterm.js
     * uses for input, not through the xterm API. It is routed through main so a
     * multi-line paste can be confirmed and wrapped in bracketed-paste markers —
     * `onData` above deliberately does not, because a paste is not a keystroke.
     *
     * If the clipboard contains an image (e.g. screenshot via Win+Shift+S) rather
     * than text, main persists it as a temp PNG and returns the quoted file path
     * so CLI tools and multimodal AI TUIs (opencode, claude, etc.) can inspect it.
     */
    const onPaste = (event: ClipboardEvent): void => {
      event.preventDefault()
      event.stopImmediatePropagation()
      const text = event.clipboardData?.getData('text/plain')
      if (text && text.length > 0) {
        void window.pano.terminal.paste(uidRef.current, text)
        return
      }
      const files = event.clipboardData?.files
      if (files && files.length > 0) {
        const formatted = Array.from(files)
          .map((f) => {
            let p = ''
            try {
              p = window.pano.shell.getPathForFile(f)
            } catch {
              p = ''
            }
            const path = p || (f as unknown as { path?: string }).path || f.name
            return path.includes(' ') ? `"${path}"` : path
          })
          .filter(Boolean)
          .join(' ')
        if (formatted) {
          void window.pano.terminal.paste(uidRef.current, formatted)
          return
        }
      }
      void window.pano.shell.readClipboard().then((content) => {
        if (content) void window.pano.terminal.paste(uidRef.current, content)
      })
    }
    host.addEventListener('paste', onPaste, true)

    /**
     * Drag-and-drop of files and images onto the terminal pane.
     * Pastes the quoted native filesystem paths into the active shell / TUI prompt.
     */
    const onDragOver = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }
    }

    const onDrop = (event: DragEvent): void => {
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) return
      event.preventDefault()
      event.stopImmediatePropagation()
      term.focus()
      setActivePane(uidRef.current)

      const formatted = Array.from(files)
        .map((f) => {
          let p = ''
          try {
            p = window.pano.shell.getPathForFile(f)
          } catch {
            p = ''
          }
          const path = p || (f as unknown as { path?: string }).path || f.name
          return path.includes(' ') ? `"${path}"` : path
        })
        .filter(Boolean)
        .join(' ')

      if (formatted) {
        void window.pano.terminal.paste(uidRef.current, formatted)
      }
    }

    host.addEventListener('dragover', onDragOver)
    host.addEventListener('drop', onDrop)
    hostListeners.push(() => {
      host.removeEventListener('dragover', onDragOver)
      host.removeEventListener('drop', onDrop)
    })

// ---- copy -------------------------------------------------------------
const copySelection = (withColors: boolean): void => {
      if (!term.hasSelection()) return
      const text = term.getSelection()
      // The HTML flavour rides alongside the plain text, never instead of it, so a
      // paste into a terminal or a commit message still gets clean text.
      const payload = withColors && copyWithFormatting ? { text, html: selectionAsHtml(term) } : text
      void window.pano.shell.writeClipboard(payload)
    }
    paneCopyHandlers.set(uidRef.current, copySelection)

    /*
     * Copy-on-select, fired on mouse *release* rather than on selection change.
     *
     * `onSelectionChange` also fires for shift-extend, double-click word select,
     * triple-click line select and programmatic clears, so every intermediate
     * state reached while dragging a selection was overwriting the clipboard. The
     * settled value is the only one worth publishing, and the user's hand is
     * already off the button by then.
     */
    if (copyOnSelect) {
      const onRelease = (event: MouseEvent): void => {
        if (event.button !== 0) return
        if (!term.hasSelection()) return
        void window.pano.shell.writeClipboard(term.getSelection())
      }
      host.addEventListener('mouseup', onRelease)
      hostListeners.push(() => host.removeEventListener('mouseup', onRelease))
    }

    /*
     * One PTY resize per fill, no matter how many grids it touches.
     *
     * The fill fits twice in the same tick — base metrics, then the tune — and
     * both used to ride straight to conpty, so a full-screen TUI laid itself
     * out for a grid that existed for microseconds. The gate keeps the last
     * grid of the tick and sends once.
     */
    const resizeGate = createResizeGate((cols, rows) => {
      void window.pano.terminal.resize(uidRef.current, cols, rows)
    })
    term.onResize(({ cols, rows }) => {
      resizeGate.note(cols, rows)
    })

    // Report the post-parse cursor so the PTY layer can answer DSR-6n with the
    // position the write actually landed on, coalesced to at most once per frame.
    let lastCursorX = -1
    let lastCursorY = -1
    let cursorRaf = 0
    const cursorDisposable = term.onWriteParsed(() => {
      if (!readyRef.current || cursorRaf) return
      cursorRaf = window.requestAnimationFrame(() => {
        cursorRaf = 0
        const live = termRef.current
        if (!live || !readyRef.current) return
        const buffer = live.buffer.active
        if (buffer.cursorX === lastCursorX && buffer.cursorY === lastCursorY) return
        lastCursorX = buffer.cursorX
        lastCursorY = buffer.cursorY
        void window.pano.terminal.cursor(uidRef.current, buffer.cursorY, buffer.cursorX)
      })
    })

    /*
     * Fill bookkeeping has to exist before `openNow` runs. A pane with a
     * startup command (every tool pane) starts synchronously — it skips the
     * scrollback await — so `refitNow()` reached these `let` bindings while
     * they were still further down the setup and therefore still in their
     * temporal dead zone, aborting the mount and leaving the pane with no PTY.
     */
    let measuredAt = term.options.fontSize ?? 0
    let fillRetries = 0

    // ---- start the session ------------------------------------------------
    const startSession = (): void => {
      void (async () => {
        // Replay persisted scrollback for plain shells so a restart does not lose the session.
        // We push saved lines up into the scrollback buffer and home the cursor at (0, 0)
        // BEFORE launching the PTY so that ConPTY's initial cursor row matches xterm's exactly.
        // This prevents PSReadLine inline predictions and history navigation from desyncing with the prompt.
        if (persistScrollback && !pane.startupCommand) {
          try {
            const state = await window.pano.agent.getState()
            const saved = state.scrollback?.[uidRef.current]
            if (saved && saved.trim()) {
              await new Promise<void>((resolve) => {
                term.write(
                  `${saved.replace(/\r?\n/g, '\r\n')}\r\n` + '\r\n'.repeat(term.rows) + '\x1b[2J\x1b[H',
                  () => resolve()
                )
              })
            }
          } catch {
            /* ignore scrollback restore error */
          }
        }
        // Fit first, then announce that grid. Spawning at a different size
        // makes a TUI lay out for a width the screen does not have; every long
        // line wraps and the app's own cursor arithmetic erases the wrong
        // rows, which is what leaves settings panels behind and interleaves
        // the status line.
        refitNow()
        // The resolved palette travels with the session so main can answer
        // OSC 4/10/11/12 with the colours actually on screen. xterm's own
        // canvas is transparent, so its OSC 11 answer is black on every theme.
        const liveSettings = useStore.getState().settings
        const outcome = await window.pano.terminal.start({
          uid: uidRef.current,
          cols: term.cols,
          rows: term.rows,
          shellPreference: pane.shellName || null,
          workingDirectory: pane.workingDirectory || null,
          startupCommand: pane.startupCommand || null,
          theme: resolveTerminalTheme(
            liveSettings.terminalThemeId,
            liveSettings.highContrast,
            liveSettings.theme
          )
        })
        if (!outcome.ok) {
          term.write(`\x1b[31mCould not start the shell: ${outcome.result}\x1b[0m\r\n`)
          finishBoot()
          return
        }
        refitNow()
        // The first fit can land while `start` is still pending, and a resize
        // IPC with no session yet is dropped by main — leaving the PTY on its
        // spawn size until the grid next changes, which for a static pane is
        // never. Reaching the same grid again after the session exists is a
        // no-op for `term.resize`, so it has to be pushed explicitly.
        void window.pano.terminal.resize(uidRef.current, term.cols, term.rows)
        term.focus()
        readyRef.current = true
        // The resolved shell can differ from the preference (an empty preference
        // falls through to the first PowerShell on PATH), and the cursor style
        // depends on which one it actually was.
        const state = await window.pano.terminal.foreground(uidRef.current)
        resolvedShellName.current = state || pane.shellName
        if (cursor.style === 'block') term.options.cursorStyle = 'block'
      })()
    }

    // ---- open the terminal ------------------------------------------------
    // xterm's AccessibilityManager reads `_renderService.dimensions` during
    // `open()` — if the renderer hasn't laid out yet, that access throws
    // `Cannot read properties of undefined (reading 'dimensions')` on a
    // microtask or inside a promise, so the try/catch below cannot reach it.
    // These suppressors are attached *before* `open()` so they are in place
    // when the error fires. They stay active for 2s to cover all terminals
    // created in the same burst, then self-remove.
    const suppress = (event: ErrorEvent): void => {
      if (event.message?.includes("reading 'dimensions'")) event.preventDefault()
    }
    const suppressRejection = (event: PromiseRejectionEvent): void => {
      if (event.reason?.message?.includes("reading 'dimensions'")) event.preventDefault()
    }
    window.addEventListener('error', suppress)
    window.addEventListener('unhandledrejection', suppressRejection)
    const cleanupSuppressors = window.setTimeout(() => {
      window.removeEventListener('error', suppress)
      window.removeEventListener('unhandledrejection', suppressRejection)
    }, 2000)

    const openNow = (): void => {
      try {
        term.open(host)
      } catch {
        requestAnimationFrame(openNow)
        return
      }
      const anchored = term.element
      if (anchored) {
        // Bottom-anchored and sized to the grid: the shell's last row — a
        // TUI's status bar — is the pane's last row, and the floor fit's
        // remainder becomes the band above the first row that
        // `sampleTuiBackground` paints. See terminalFill.ts for why the
        // remainder cannot be fitted away.
        anchored.style.position = 'absolute'
        anchored.style.inset = 'auto 0 0 0'
      }
      termRef.current = term
      serializeRef.current = serialize
      searchRef.current = search
      restartRef.current = () => {
        term.clear()
        void window.pano.terminal.stop(pane.uid)
        setTimeout(() => {
          startSession()
        }, 120)
      }
      startSession()
    }
    openNow()

    // ---- size -------------------------------------------------------------
    /*
     * Track live, tune at settle.
     *
     * `resizeCoordinator.resize` — the observer's callback — does two things
     * from one signal, with deliberately different cadences.
     *
     * It lays the grid out *now*, inside the callback: ResizeObserver runs
     * after layout and before paint, so the frame that shows the new box
     * already shows a terminal laid out for it. No waiting for the size to
     * stabilise, no stale band while a spring or a window drag is in flight.
     * A grid-only lay-out is pure arithmetic; every integer crossing it
     * produces reaches the PTY as exactly one push (`resizeGate`), so a
     * full-screen TUI re-lays once per real size change.
     *
     * It also arms the settle timer, and that is where `fillNow` lands: the
     * sub-percent font tune that makes the columns span the box exactly. It
     * re-rasters every cell, so it waits for quiet (50 ms) and runs once when
     * motion stops — and it cannot reach the PTY, because the settle resizes
     * to the grid the terminal already holds.
     *
     * The pane is filled by construction, not by fitting: the grid is the
     * honest floor fit at the user's own line height, the terminal element is
     * anchored to the pane's bottom edge and sized to exactly the screen that
     * grid produces, and the sub-row remainder above the first row is painted
     * with the TUI's own background (`sampleTuiBackground`). See
     * terminalFill.ts for why the remainder cannot be fitted away — the cell
     * is a whole device pixel, and most pane heights are not on that lattice.
     */
    /**
     * Whether xterm's renderer has initialized its dimensions object.
     *
     * `term.resize()` reaches into `_renderService.dimensions` — if the
     * renderer has not laid out yet, that access throws `Cannot read
     * properties of undefined (reading 'dimensions')`. The error escapes
     * every try/catch because xterm schedules the resize on a microtask.
     * Checking first avoids the crash.
     */
    function rendererReady(): boolean {
      const internals = term as unknown as XtermInternals
      return !!internals._core?._renderService?.dimensions?.css?.canvas
    }

    /**
     * The char height xterm holds *right now*, at whatever size the terminal is
     * on.
     *
     * There are two sources and they are not interchangeable. `_charSizeService`
     * is xterm's own measurement, but it only becomes valid after a dimensions
     * pass, so it lags a font-size change by a frame — reading it just after
     * a tune would return the *previous* size's cell and quietly plan against
     * the wrong raster. The canvas measure is what xterm itself does
     * internally, so it is valid the moment the option is set. Which one is
     * used therefore depends on whether the size has moved since the last
     * dimensions pass, tracked in `measuredAt`.
     */
    function liveCharHeight(): number | null {
      const size = term.options.fontSize ?? 0
      if (Math.abs(size - measuredAt) < 1e-6) {
        const live = readCharSize(term)
        if (live && live.height > 0) return live.height
      }
      const measured = measureNaturalCell(
        useStore.getState().settings.terminalFontFamily,
        size
      )
      return measured && measured.height > 0 ? measured.height : null
    }

    /**
     * Plan the fill for the box the terminal sits in now, plus the cell the
     * terminal's *current* font produces.
     *
     * The plan is expressed from the user's own settings even while the pane
     * is sitting on a previous tune: xterm measures the cell at whatever size
     * the terminal is on now, so it is scaled back to the base before
     * planning. `pin` is the settle path — the grid the gesture already gave
     * the PTY, which the tune may never move.
     */
    function planFill(pin: { cols: number; rows: number } | null): {
      plan: ReturnType<typeof chooseTerminalFill>
      cellNowDev: number
      boxHeight: number
    } | null {
      const host = hostRef.current
      const term = termRef.current
      if (!host || !term || host.clientWidth < 8 || host.clientHeight < 8) return null
      if (!rendererReady()) return null
      const atSize = term.options.fontSize ?? 0
      const height = liveCharHeight()
      const widthCell =
        readCharSize(term) ??
        measureNaturalCell(useStore.getState().settings.terminalFontFamily, atSize)
      if (!height || !widthCell || !(atSize > 0)) return null
      const baseFont = zoomRef.current
      const box = fitBox(host, term.element ?? host)
      const charWidth = (widthCell.width * baseFont) / atSize
      const charHeight = (height * baseFont) / atSize
      const cellNowDev = Math.max(
        1,
        Math.floor(Math.ceil(height * (window.devicePixelRatio || 1)) * BASE_LINE_HEIGHT)
      )
      const plan = chooseTerminalFill({
        hostWidth: box.width,
        hostHeight: box.height,
        baseFontSize: baseFont,
        baseLineHeight: BASE_LINE_HEIGHT,
        charWidth,
        charHeight,
        dpr: window.devicePixelRatio || 1,
        ...(pin ? { cols: pin.cols, rows: pin.rows } : {})
      })
      return { plan, cellNowDev, boxHeight: box.height }
    }

    /** Size the anchored terminal element to exactly this screen height. */
    function sizeElement(heightCss: number): void {
      const element = termRef.current?.element
      if (element && heightCss > 0) element.style.height = `${Math.round(heightCss)}px`
    }

    /**
     * The cheap half: the grid and the element size, now.
     *
     * No font option touches the terminal, so nothing re-rasters while a pane
     * glides or a window is dragged. The row count is floored at the *larger*
     * of the cell held now and the cell the settle's tune will produce, so
     * neither moment's screen exceeds the box; the element is sized to the
     * cell held now, and the settle re-sizes it to the tuned one. A
     * `term.resize` to the grid the terminal already holds is a no-op, so the
     * PTY hears exactly one push per integer crossing and nothing else.
     */
    function trackNow(): void {
      const term = termRef.current
      if (!term || !rendererReady()) return
      const planned = planFill(null)
      if (!planned) return
      const { plan, cellNowDev, boxHeight } = planned
      const dpr = window.devicePixelRatio || 1
      const rows = Math.max(
        1,
        Math.floor((boxHeight * dpr) / Math.max(cellNowDev, plan.cellDev) + 1e-9)
      )
      try {
        term.resize(plan.cols, rows)
        sizeElement((cellNowDev * rows) / dpr)
        measuredAt = term.options.fontSize ?? 0
      } catch {
        /* the pane is mid-animation */
      }
    }

    /** A short rAF leash: an un-laid-out renderer must not mean "never fill". */
    function retryFill(): void {
      if (fillRetries > 120) return
      fillRetries += 1
      requestAnimationFrame(() => {
        if (!termRef.current) return
        if (!rendererReady()) {
          retryFill()
          return
        }
        fillRetries = 0
        fillNow()
      })
    }

    /**
     * The settle half: the font tune, once, at the grid already in place.
     *
     * Applying the font size re-rasters every cell, and the element is
     * re-sized to the screen the tuned metrics produce — pixels and geometry,
     * never the grid: `term.resize(term.cols, term.rows)` is a no-op that
     * cannot reach the PTY.
     *
     * The judge is the model: the screen xterm laid out has to be the screen
     * the plan predicted, inside the box. A disagreement costs the tune —
     * never the grid — and the anchor plus the painted band still close the
     * pane without it.
     */
    function fillNow(): void {
      const term = termRef.current
      if (!term) return
      if (!rendererReady()) {
        retryFill()
        return
      }
      const host = hostRef.current
      const element = term.element ?? host
      if (!host || !element) return
      for (let attempt = 0; attempt < 3; attempt++) {
        const planned = planFill({ cols: term.cols, rows: term.rows })
        if (!planned) return
        const { plan } = planned
        try {
          term.options.fontSize = plan.fontSize
          term.options.lineHeight = BASE_LINE_HEIGHT
          term.resize(term.cols, term.rows)
          sizeElement(plan.screenHeight)
          measuredAt = term.options.fontSize ?? 0
        } catch {
          break
        }
        const screen = readScreen(term)
        if (screen) {
          const box = fitBox(host, element)
          const within =
            screen.width <= box.width + FILL_EPSILON && screen.height <= box.height + FILL_EPSILON
          const matches =
            Math.abs(screen.width - plan.screenWidth) <= FILL_EPSILON &&
            Math.abs(screen.height - plan.screenHeight) <= FILL_EPSILON
          if (within && matches) {
            sampleTuiBackground(host)
            return
          }
        }
      }
      // The model never matched the renderer. Drop the tune — the user's own
      // size is what a rasteriser disagreement is not worth — and re-size the
      // element to the grid at the base metrics. The anchor and the painted
      // band still fill the pane; only the sub-percent width tune is lost.
      try {
        term.options.fontSize = zoomRef.current
        term.options.lineHeight = BASE_LINE_HEIGHT
        term.resize(term.cols, term.rows)
        const base = measureNaturalCell(
          useStore.getState().settings.terminalFontFamily,
          zoomRef.current
        )
        const dpr = window.devicePixelRatio || 1
        const cellDev = base
          ? Math.max(1, Math.floor(Math.ceil(base.height * dpr) * BASE_LINE_HEIGHT))
          : 0
        if (cellDev > 0) sizeElement((cellDev * term.rows) / dpr)
        measuredAt = term.options.fontSize ?? 0
      } catch {
        /* the pane is mid-animation */
      }
      sampleTuiBackground(host)
    }

    /**
     * The metrics changed (zoom, font settings, first open): the grid has to
     * move with them. Reset to the user's own size, plan freely — this is the
     * one caller allowed to move the grid outside a box change — then tune at
     * the grid that just landed.
     */
    function refitNow(): void {
      const term = termRef.current
      if (!term) return
      try {
        term.options.fontSize = zoomRef.current
        term.options.lineHeight = BASE_LINE_HEIGHT
      } catch {
        /* ignore */
      }
      trackNow()
      fillNow()
    }
    fillRef.current = refitNow
    const coordinator = createResizeCoordinator({
      track: trackNow,
      fill: fillNow,
      measurable: () => {
        const host = hostRef.current
        return !!host && host.clientWidth >= 8 && host.clientHeight >= 8
      }
    })
    const observer = new ResizeObserver(() => {
      if (!visibleRef.current) return
      coordinator.resize()
    })
    observer.observe(host)

return () => {
  disposable.dispose()
  binaryDisposable.dispose()
  resultsDisposable.dispose()
  fileLinkDisposable.dispose()
  scrollDisposable.dispose()
  cursorDisposable.dispose()
  if (cursorRaf) window.cancelAnimationFrame(cursorRaf)
  observer.disconnect()
  resizeGate.dispose()
  coordinator.dispose()
  window.clearTimeout(cleanupSuppressors)
  host.removeEventListener('paste', onPaste, true)
  for (const extra of hostListeners) extra()
  if (snapshotTimer.current) window.clearTimeout(snapshotTimer.current)
  if (pendingFlush.current) window.cancelAnimationFrame(pendingFlush.current)
  pendingWrites.current = []
  term.dispose()
  termRef.current = null
  serializeRef.current = null
  searchRef.current = null
  restartRef.current = null
}
    // Settings that change the terminal's *identity* (font, theme) are applied
    // by the effect below; only structural changes recreate the instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane.uid])

  // ---- live settings ------------------------------------------------------
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const theme = resolveTerminalTheme(settings.terminalThemeId, settings.highContrast, settings.theme)
    term.options.fontFamily = settings.terminalFontFamily
    /*
     * Keep the shell transparent on reapply. The creation options paint the
     * background as `rgba(0,0,0,0)` so the pane's glass reads through the text;
     * assigning the resolved theme wholesale here used to drop the theme's own
     * opaque background in, so any settings change silently turned every
     * terminal into a flat rectangle.
     */
    term.options.theme = { ...theme, background: 'rgba(0,0,0,0)' }
    // Main answers capability queries without waiting for the renderer, so its
    // copy of the palette has to move with the theme or a TUI that probes the
    // background after a settings panel closes repaints with the old colours.
    window.pano.terminal.setTheme(uidRef.current, theme)
    try {
      fillRef.current?.()
    } catch {
      /* ignore */
    }
  }, [settings.terminalFontFamily, settings.terminalThemeId, settings.highContrast, settings.theme])

  /*
   * Local UI chords.
   *
   * Everything here has to be intercepted on the terminal element, not on
   * `window`: xterm forwards any key it does not claim straight to the shell as
   * input, so an unhandled `Ctrl+=` puts a literal `=` in the user's prompt and an
   * unhandled `Ctrl+End` sends the sequence a shell treats as "jump to end of
   * history" — worse than doing nothing. `stopImmediatePropagation` keeps the
   * event from reaching the PTY writer as well.
   */
  useEffect(() => {
    const node = hostRef.current
    if (!node) return

    const onKeyDown = (event: KeyboardEvent): void => {
      const term = termRef.current
      if (!term) return

      // Paste chords: Ctrl+V, Ctrl+Shift+V, Shift+Insert
      // Intercept before xterm or Chromium textarea swallows the keydown, ensuring
      // copied files (FileNameW / CF_HDROP), screenshots/bitmaps, and text are all pasted seamlessly.
      const isPasteChord =
        (event.ctrlKey && !event.altKey && (event.key === 'v' || event.key === 'V' || event.code === 'KeyV')) ||
        (event.shiftKey && !event.ctrlKey && !event.altKey && event.key === 'Insert')

      if (isPasteChord) {
        event.preventDefault()
        event.stopImmediatePropagation()
        void window.pano.shell.readClipboard().then((content) => {
          if (content) void window.pano.terminal.paste(uidRef.current, content)
        })
        return
      }

      /*
       * Ctrl+C with a terminal selection is a copy, not SIGINT.
       *
       * Selecting text is an explicit "I want this text" gesture. For a running
       * agent/TUI, letting the same chord reach the PTY closes or interrupts the
       * session the user was trying to quote. With no selection the key is left
       * untouched, so Ctrl+C still interrupts the foreground process.
       *
       * Only intercept when the event comes from xterm itself; a find-bar or
       * other input inside the pane keeps the browser's normal Ctrl+C.
       */
      const isCopyChord =
        event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'c' || event.key === 'C' || event.code === 'KeyC')
      if (isCopyChord) {
        const target = event.target as HTMLElement | null
        if (target?.closest('.xterm') && term.hasSelection()) {
          event.preventDefault()
          event.stopImmediatePropagation()
          void window.pano.shell.writeClipboard(term.getSelection())
          return
        }
      }

      // Ctrl+Home / Ctrl+End: jump through scrollback.
      if (event.ctrlKey && !event.altKey && !event.shiftKey && (event.key === 'Home' || event.key === 'End')) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.key === 'Home') {
          term.scrollToTop()
        } else {
          term.scrollToBottom()
          setScrolledUp(false)
          setHasUnread(false)
        }
        return
      }

      if (!event.ctrlKey || event.altKey) return

      // Ctrl+= / Ctrl+- / Ctrl+0, on both the main row and the numpad, and on
      // both shift states, because every keyboard layout produces a different
      // character for the zoom keys.
      const key = event.key
      const zoomIn = key === '=' || key === '+' || key === 'Add'
      const zoomOut = key === '-' || key === '_' || key === 'Subtract'
      const zoomReset = key === '0' || key === 'NumPad0' || (key === ')' && event.code === 'Digit0')
      if (!zoomIn && !zoomOut && !zoomReset) return

      event.preventDefault()
      event.stopImmediatePropagation()
      setZoom((current) => {
        if (zoomReset) return settings.terminalFontSize
        const next = zoomIn ? current * 1.1 : current / 1.1
        // Floored at 7 and capped at 40: below 7 a cell cannot render a glyph
        // legibly, and above 40 a pane holds fewer than ten columns.
        return Math.round(Math.min(40, Math.max(7, next)) * 10) / 10
      })
    }

    /*
     * Right-click is the shell-style copy/paste gesture, not a browser one.
     *
     * Copy when there is a selection, paste otherwise, and always suppress the
     * default menu so a right-click in a terminal never produces a web context
     * menu. The paste goes through main like any other, so a multi-line paste is
     * still confirmed and still gets bracketed-paste markers.
     */
    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault()
      const term = termRef.current
      if (!term) return
      if (term.hasSelection()) {
        void window.pano.shell.writeClipboard(term.getSelection())
        return
      }
      // Reading the clipboard is a main-process round trip; there is no sync path
      // under contextIsolation, so the paste lands a frame later. Pasting still
      // goes through `terminal.paste`, so a multi-line paste is confirmed and
      // bracketed exactly as a keyboard paste is.
      void window.pano.shell.readClipboard().then((text) => {
        if (text) void window.pano.terminal.paste(uidRef.current, text)
      })
    }

    node.addEventListener('keydown', onKeyDown, true)
    node.addEventListener('contextmenu', onContextMenu)
    return () => {
      node.removeEventListener('keydown', onKeyDown, true)
      node.removeEventListener('contextmenu', onContextMenu)
    }
  }, [settings.terminalFontSize])

  // ---- output -------------------------------------------------------------
  /*
   * Output is coalesced into **one write per animation frame**, and that is
   * the whole of it. Everything arriving within a frame joins the same write,
   * so xterm parses it and the DOM renderer paints it in a single pass and a
   * full-screen TUI's re-render — which arrives as one PTY write per row it
   * redrew — lands as one picture instead of building up row by row.
   *
   * The tempting extension is to *widen* the batch after a grid change so the
   * TUI's whole multi-pass re-render fits in one write. Do not. xterm's
   * `WriteBuffer` yields to `setTimeout` after 12 ms of parsing and the
   * browser paints between macrotasks, so the bigger the batch the more
   * certain it is to be shown half-parsed — and the screen is blank of new
   * content for however long the batch is held. Small and per-frame is what
   * keeps every write under that slice boundary. See the no-hold note at the
   * top of the file for the full account of why the hold was removed.
   *
   * The cost is at most one frame of latency (~16 ms) on normal output, which
   * is under the eye's threshold.
   */
  const pendingWrites = useRef<string[]>([])
  const pendingFlush = useRef(0)
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const flush = (): void => {
      pendingFlush.current = 0
      const joined = pendingWrites.current.join('')
      pendingWrites.current = []
      if (joined) {
        if (bootingRef.current) term.write(joined, () => checkBooted(term))
        else term.write(joined)
        if (scrolledUpRef.current && term.buffer.active.type === 'normal') {
          setHasUnread(true)
        }
      }
    }
    const cancelFlush = (): void => {
      if (!pendingFlush.current) return
      window.cancelAnimationFrame(pendingFlush.current)
      pendingFlush.current = 0
    }
    const schedule = (): void => {
      if (pendingFlush.current) return
      pendingFlush.current = requestAnimationFrame(flush)
    }
    const unsubscribe = window.pano.terminal.onData((payload) => {
      if (payload.uid !== uidRef.current) return
      // The pane header's activity lamp: output flowing means the pane is working.
      useStore.getState().notePaneOutput(payload.uid)
      const live = termRef.current ?? term
      if (!live) return

      pendingWrites.current.push(payload.data)
      schedule()
    })
    return () => {
      unsubscribe()
      cancelFlush()
      pendingWrites.current = []
    }
  }, [])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    // The snapshot follows the flush rather than any one write: it has to
    // describe the screen the user sees, and the flush is when that screen
    // changes.
    const onParsed = (): void => {
      if (snapshotTimer.current) return
      snapshotTimer.current = window.setTimeout(() => {
        snapshotTimer.current = 0
        // The TUI's own background paints the floor fit's band; output is the
        // only signal that it appeared, changed, or went away.
        const host = hostRef.current
        if (host) sampleTuiBackground(host)
        const serialize = serializeRef.current
        if (!serialize) return
        try {
          const text = serialize.serialize({ scrollback: 2000 })
          window.pano.terminal.snapshot({ uid: uidRef.current, text })
        } catch {
          /* the alt-screen buffer has no scrollback to serialize */
        }
      }, 250)
    }
    const disposable = term.onWriteParsed(onParsed)
    return () => disposable.dispose()
  }, [])

  useEffect(() => {
    return window.pano.terminal.onExit((payload) => {
      if (payload.uid !== uidRef.current) return
      setTerminalState(uidRef.current, { isRunning: false, exitCode: payload.exitCode })
    })
  }, [setTerminalState])

  useEffect(() => {
    if (!visible) {
      // Remember whether the view was pinned to the prompt; on return a
      // scroll-up user's position is left alone, a live tail re-anchors.
      const buffer = termRef.current?.buffer.active
      wasAtBottomRef.current = buffer ? buffer.viewportY >= buffer.baseY : true
      return
    }
    try {
      fillRef.current?.()
    } catch {
      /* ignore */
    }
    if (wasAtBottomRef.current) {
      // In a rAF so it lands after the refit's own layout work.
      requestAnimationFrame(() => {
        try {
          termRef.current?.scrollToBottom()
        } catch {
          /* ignore */
        }
      })
    }
  }, [visible])

const search = useCallback(
    (needle: string, forward: boolean): { found: boolean; total: number; index: number } => {
      const addon = searchRef.current
      if (!addon || !needle) return { found: false, total: 0, index: 0 }
      // Incremental so repeated Enter steps through matches rather than re-finding
      // the first one every time.
      const found = forward
        ? addon.findNext(needle, { incremental: true })
        : addon.findPrevious(needle, { incremental: true })
      /*
       * `resultCount`/`resultIndex` come from the addon's own results event, so
       * they describe the buffer as it is *now* — including matches the user
       * scrolled into since the last step. Re-scanning the buffer here would
       * disagree with what is actually highlighted.
       *
       * `resultIndex` is zero-based and counts every match, so the displayed
       * index is one more than it; a search that has found nothing reports 0.
       */
      const total = searchCounts.current.total
      return {
        found,
        total,
        index: found && total > 0 ? searchCounts.current.index + 1 : 0
      }
    },
    []
  )

useEffect(() => {
    // The pane header's search bar drives the addon through this map; a pane that
    // is unmounted has no entry, so a stale search cannot reach a dead instance.
    paneSearchHandlers.set(pane.uid, search)
    paneFocusHandlers.set(pane.uid, () => {
      // Only a pane that is actually on screen may take focus — an off-canvas pane
      // from another workspace would steal the caret from the one being used.
      if (!visible) return
      termRef.current?.focus()
    })
    paneRestartHandlers.set(pane.uid, () => {
      restartRef.current?.()
    })
    return () => {
      paneSearchHandlers.delete(pane.uid)
      paneCopyHandlers.delete(pane.uid)
      paneFocusHandlers.delete(pane.uid)
      paneRestartHandlers.delete(pane.uid)
    }
  }, [pane.uid, search, visible])

  const isExited = pane.isRunning === false && typeof pane.exitCode === 'number'
  /*
   * A remote pane's "restart" is a reconnect: the exit banner says so, but the
   * act is identical — `terminal.start` rebuilds the ssh/wsl launch in main.
   */
  const isRemotePane = useStore((s) => {
    const ws = s.workspaces.find((w) => w.uid === pane.workspaceUid)
    return ws?.kind === 'Ssh' || ws?.kind === 'Wsl'
  })
  const removePane = useStore((s) => s.removePane)

  const handleRestart = useCallback(() => {
    if (restartRef.current) {
      if (bootFinishTimer.current) {
        window.clearTimeout(bootFinishTimer.current)
        bootFinishTimer.current = 0
      }
      bootingRef.current = true
      bootStartedAt.current = performance.now()
      altFlushes.current = 0
      setBooted(false)
      setTerminalState(pane.uid, { isRunning: true, exitCode: null })
      restartRef.current()
    }
  }, [pane.uid, setTerminalState])

  const handleClose = useCallback(() => {
    removePane(pane.uid)
    void window.pano.panes.remove(pane.uid)
  }, [pane.uid, removePane])

  useEffect(() => {
    if (!isExited) return
    const onKey = (e: KeyboardEvent): void => {
      if (useStore.getState().activePaneUid !== pane.uid) return
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        handleRestart()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isExited, pane.uid, handleRestart])

  return (
    <div
      ref={hostRef}
      className={`pane-body pane-terminal${isExited ? ' has-exited' : ''}`}
      onPointerDown={() => setActivePane(pane.uid)}
      style={{ opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none' }}
    >
      <TerminalBootOverlay label={bootLabel} done={booted || isExited} visible={visible} />
      {scrolledUp && !isExited && (
        <button
          type="button"
          className="terminal-jump-bottom"
          aria-label="Jump to latest output"
          title="Jump to bottom (Ctrl+End)"
          onClick={(e) => {
            e.stopPropagation()
            termRef.current?.scrollToBottom()
            setScrolledUp(false)
            setHasUnread(false)
            termRef.current?.focus()
          }}
        >
          {hasUnread && <span className="terminal-jump-dot" aria-hidden />}
          <ArrowDown size={12} strokeWidth={2} />
          <span>Latest</span>
        </button>
      )}
      {isExited && (
        <div className="terminal-exit-banner">
          <span className="terminal-exit-text">
            Process exited {pane.exitCode === 0 ? 'cleanly' : `(code ${pane.exitCode})`}
          </span>
          <div className="terminal-exit-actions">
            <button className="btn btn-xs btn-primary" onClick={handleRestart}>
              <RotateCw size={11} style={{ marginRight: 4 }} />{' '}
              {isRemotePane ? 'Reconnect' : 'Restart'} (Enter)
            </button>
            <button className="btn btn-xs btn-secondary" onClick={handleClose}>
              <X size={11} style={{ marginRight: 4 }} /> Close
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Serialise a terminal selection as HTML with inline colours.
 *
 * xterm.js has no serialiser, so the buffer is walked directly: the palette comes
 * from the resolved theme, and each run becomes a `<span>` so pasting into a
 * document keeps its colours without needing a stylesheet.
 *
 * The walk is bounded by `getSelectionPosition()`. It is not enough to emit the
 * viewport — the selection can start above it (scrolled back) or end below it,
 * and it can cover only part of a row at either end. Emitting whole rows instead
 * put the entire visible screen on the clipboard whenever a few characters were
 * highlighted.
 */
function selectionAsHtml(term: Terminal): string {
  const range = term.getSelectionPosition()
  if (!range) return escapeHtml(term.getSelection())

  const buffer = term.buffer.active
  const { start, end } = normaliseSelection(range, buffer)

  const lines: string[] = []
  for (let y = start.row; y <= end.row; y++) {
    const line = buffer.getLine(y)
    if (!line) {
      lines.push('')
      continue
    }

    // A selection that wraps past the right edge continues on the next row, so
    // only trim the final row at its right boundary.
    const from = y === start.row ? start.col : 0
    const to = y === end.row ? Math.min(end.col + 1, term.cols) : term.cols

    let html = ''
    let run = ''
    let runStyle = ''
    for (let x = from; x < to; x++) {
      const cell = line.getCell(x)
      if (!cell) continue
      const width = cell.getWidth()
      if (width === 0) continue
      const char = cell.getChars() || ' '
      const colour = cell.getFgColor()
      const bold = cell.isBold()
      const style = colour === undefined ? '' : `color:${cssColour(colour)};${bold ? 'font-weight:bold;' : ''}`
      if (style !== runStyle) {
        if (run) html += runStyle ? `<span style="${runStyle}">${run}</span>` : run
        run = ''
        runStyle = style
      }
      run += escapeHtml(char)
      // A double-width glyph owns the next cell; skip its spacer.
      if (width === 2) x++
    }
    if (run) html += runStyle ? `<span style="${runStyle}">${run}</span>` : run
    lines.push(html)
  }
  return lines.join('\n')
}

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/ /g, '&nbsp;')

/**
 * Order the two ends of a selection.
 *
 * Dragging upwards reports `start` *below* `end`, and in the scrollback buffer
 * rows run backwards from the live line, so a plain `min`/`max` on the row number
 * would read the wrong end of the wrong line. Comparison is by absolute buffer
 * position instead.
 */
function normaliseSelection(
  range: { start: { x: number; y: number }; end: { x: number; y: number } },
  buffer: IBuffer
): { start: { row: number; col: number }; end: { row: number; col: number } } {
  const first = { row: buffer.baseY + range.start.y, col: range.start.x }
  const second = { row: buffer.baseY + range.end.y, col: range.end.x }
  return first.row < second.row || (first.row === second.row && first.col <= second.col)
    ? { start: first, end: second }
    : { start: second, end: first }
}

const PALETTE_FALLBACK: Record<number, string> = {
  0: '#000000', 1: '#cd3131', 2: '#0dbc79', 3: '#e5e510', 4: '#2472c8',
  5: '#bc3fbc', 6: '#11a8cd', 7: '#e5e5e5', 8: '#666666', 9: '#f14c4c',
  10: '#23d18b', 11: '#f5f543', 12: '#3b8eea', 13: '#d670d6', 14: '#29b8db', 15: '#ffffff'
}

function cssColour(colour: number): string {
  if (colour < 16) return PALETTE_FALLBACK[colour] ?? '#ffffff'
  if (colour < 232) {
    const i = colour - 16
    const level = (n: number): number => (n === 0 ? 0 : n * 40 + 55)
    const hex = (n: number): string => level(n).toString(16).padStart(2, '0')
    return `#${hex(Math.floor(i / 36))}${hex(Math.floor((i % 36) / 6))}${hex(i % 6)}`
  }
  const v = (8 + (colour - 232) * 10).toString(16).padStart(2, '0')
  return `#${v}${v}${v}`
}

/** Search entry points, so a pane header button can drive the SearchAddon. */
/** What one search step found, and how much is left to step through. */
export interface SearchOutcome {
  found: boolean
  total: number
  index: number
}

/** Search entry points, so a pane header button can drive the SearchAddon. */
export const paneSearchHandlers = new Map<string, (needle: string, forward: boolean) => SearchOutcome>()

/** Copy entry points, so the pane header's copy button can use a pane's selection. */
export const paneCopyHandlers = new Map<string, (withColors: boolean) => void>()

/**
 * Focus entry points, so clicking a pane header puts the caret in its content.
 *
 * Without this, activating a pane from its header left the keyboard focus on
 * `document.body`: the pane lit up, and the first few keystrokes went nowhere
 * until the user clicked the terminal itself. Matching the Avalonia build, a
 * header click has to behave exactly like a body click.
 */
export const paneFocusHandlers = new Map<string, () => void>()

/** Restart entry points, so the pane menu can restart a running or exited shell. */
export const paneRestartHandlers = new Map<string, () => void>()
