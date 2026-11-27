/**
 * Terminal sessions.
 *
 * Three layers, mirroring `Services/ConPtyTerminal.cs` + `Terminal/TerminalCore.cs`
 * collapsed onto node-pty:
 *
 *   1. `decodeAndRespond` runs on the PTY read callback: streaming UTF-8 decode,
 *      APC/SOS/PM stripping, and capability replies written straight back to the
 *      PTY. Answers deliberately do *not* wait for the renderer — TUIs benchmark
 *      this round trip at startup and demote us to a static renderer if it is
 *      slow (this is what makes pwsh reach its prompt in ~1s instead of ~4s).
 *   2. xterm.js in the renderer owns the grid and parsing. `restoreScrollback`
 *      replays the persisted buffer text.
 *   3. `CapResponder` tracks DECSET 2026, OSC 4/10/11/12 and DECRQM state.
 */
import type { TerminalThemeSpec } from '../shared/protocol'

/** 256-colour palette, indices 0-15 matching the renderer themes. */
const ANSI_16 = [
  '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'
]

function cubeLevel(i: number): number {
  return i === 0 ? 0 : i * 40 + 55
}

export function buildDefaultPalette(): string[] {
  const palette = [...ANSI_16]
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        const v = (n: number) => cubeLevel(n).toString(16).padStart(2, '0')
        palette.push(`#${v(r)}${v(g)}${v(b)}`)
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const v = (8 + i * 10).toString(16).padStart(2, '0')
    palette.push(`#${v}${v}${v}`)
  }
  return palette
}

/** `#RRGGBB` / `rgb:RR/GG/BB` / `rgb:R/G/B` -> `#rrggbb`, or null. */
export function parseColorSpec(spec: string): string | null {
  if (!spec) return null
  let m = /^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i.exec(spec)
  if (m) {
    const norm = (s: string) => {
      const v = parseInt(s, 16)
      const max = 16 ** s.length - 1
      return Math.round((v / max) * 255)
        .toString(16)
        .padStart(2, '0')
    }
    return `#${norm(m[1])}${norm(m[2])}${norm(m[3])}`
  }
  m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(spec.trim())
  if (m) {
    const h = m[1]
    if (h.length === 3) {
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toLowerCase()
    }
    return `#${h}`.toLowerCase()
  }
  return null
}

export function toXColorSpec(hex: string): string {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  return `rgb:${full.slice(0, 2).toLowerCase()}/${full.slice(2, 4).toLowerCase()}/${full
    .slice(4, 6)
    .toLowerCase()}`
}

/**
 * Answers device-status queries and tracks the modes xterm.js does not expose.
 *
 * A 96-character sliding tail is kept so a query split across two 4 KiB reads is
 * still recognised — the naive `text.includes` version silently drops answers at
 * chunk boundaries, which shows up as TUI apps stalling for a second at startup.
 */
export class CapResponder {
  private tail = ''
  private pendingCpr = 0
  private inStringSequence = false

  synchronizedUpdates = false
  /**
   * Whether the application has enabled bracketed paste (DECSET 2004). When it
   * has, a multi-line paste must be wrapped in `ESC[200~` / `ESC[201~` or the
   * shell executes each line as it arrives; when it has not, a literal write is
   * correct and wrapping would show the markers.
   */
  bracketedPasteSupported = false
  palette = buildDefaultPalette()
  defaultFg = '#D4D4D4'
  defaultBg = '#000000'
  defaultCursor = '#FFFFFF'
  private altBuffer = false

  private readonly modeState = new Map<number, boolean>()

  /**
   * @param text decoded chunk from the PTY
   * @param rows  current grid height, for the `CSI 14 t` cell-size report
   * @param cols  current grid width
   * @returns bytes (as a string) to write back to the PTY
   */
  process(text: string, cols: number, rows: number): string {
    // The scan window is the unconsumed tail plus the new chunk. Retaining a tail
    // is what makes a query split across two 4 KiB reads answerable at all — but
    // it also means text we have already answered to is still in view, so every
    // match is filtered by whether it *completes* inside the new chunk. Without
    // that, a TUI that sends one query gets two replies.
    const scan = this.tail + text
    const newStart = this.tail.length
    this.tail = scan.length > 96 ? scan.slice(-96) : scan

    /** Ends of all matches of `re` that complete inside the new text. */
    const fresh = (re: RegExp): RegExpExecArray[] => {
      const out: RegExpExecArray[] = []
      const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
      let m: RegExpExecArray | null
      while ((m = rx.exec(scan))) {
        if (m.index + m[0].length > newStart) out.push(m)
        if (m.index === rx.lastIndex) rx.lastIndex++
      }
      return out
    }

    /** Number of matches of a literal that complete inside the new text. */
    const countOf = (needle: string): number => fresh(escapeRe(needle)).length

    let out = ''

    // ---- cursor position report -----------------------------------------
    // Queued here, answered after the renderer parses the chunk (see
    // `flushCpr`), because opentui's wide-character probe expects the position
    // the write actually landed on. `0`-padded forms (`CSI 06 n`) mean the
    // same thing; the renderer drops xterm's copy, so every spelling has to
    // be recognised here or the app waits forever.
    this.pendingCpr += fresh(/\x1b\[0*6n/).length

    // ---- primary device attributes ---------------------------------------
    // Advertising VT220 + colour is what unlocks colour in PSReadLine and shaves
    // seconds off the first prompt. One reply per query, so a chunk carrying
    // two queries gets two answers. `CSI 0 c` is the same query as `CSI c`.
    out += '\x1b[?62;4;6;9;15;22c'.repeat(fresh(/\x1b\[0*c/).length)

    // ---- XTVERSION / XTGETTCAP ------------------------------------------
    out += '\x1bP>|Pano\x1b\\'.repeat(countOf('\x1b]>0q') + countOf('\x1b[>0q'))
    out += '\x1bP+r\x1b\\'.repeat(countOf('\x1bP+q'))

    // ---- request mode (DECRQM) ------------------------------------------
    for (const m of fresh(/\x1b\[\?(\d{1,4})\$p/)) {
      const ps = Number(m[1])
      out += `\x1b[?${ps};${this.decrqm(ps)}$y`
    }

    // ---- window manipulation: report a cell size ------------------------
    // Silence is worse than a lie here: TUIs stall their responsive layout
    // until they learn the cell dimensions.
    out += `\x1b[4;${rows * 20};${cols * 10}t`.repeat(countOf('\x1b[14t'))

    // ---- private modes (DECSET / DECRST) --------------------------------
    for (const m of fresh(/\x1b\[\?([0-9;]+)([hl])/)) {
      const on = m[2] === 'h'
      const modes = m[1].split(';').map(Number)
      for (const ps of modes) {
        if (!Number.isInteger(ps)) continue
        this.modeState.set(ps, on)
        if (ps === 1049 || ps === 1047 || ps === 47) this.altBuffer = on
        if (ps === 2026) this.synchronizedUpdates = on
        if (ps === 2004) this.bracketedPasteSupported = on
      }
    }

    // ---- device status report (alt screen only) -------------------------
    // Answering the main-buffer burst makes opencode/opentui "hang on a blank
    // screen", so the main buffer deliberately stays silent here.
    if (this.altBuffer) {
      out += '\x1b[>0;276;0c'.repeat(fresh(/\x1b\[>0*c/).length)
      out += '\x1b[0n'.repeat(fresh(/\x1b\[0*5n/).length)
      // OSC 52 clipboard reads are answered; writes are ignored, because a page
      // must not be able to silently overwrite the user's clipboard.
      for (const m of fresh(/\x1b\]52;([^;]*);\?/)) {
        out += `\x1b]52;${m[1]};${this.clipboardBase64 ?? ''}\x1b\\`
      }
    }

    // ---- colour reports (all buffers) ------------------------------------
    // TUIs probe the palette to pick a theme, and they do it from the main
    // buffer too — qoder queries OSC 11 and DA1 as its settings panel closes.
    // xterm.js's own answer cannot be used: its theme background is
    // transparent so OSC 11 reports black on every Pano theme, and the
    // renderer drops that copy. These replies come from the palette the
    // renderer is actually painting (`setTheme` below).
    out += `\x1b]10;${toXColorSpec(this.defaultFg)}\x1b\\`.repeat(countOf('\x1b]10;?'))
    out += `\x1b]11;${toXColorSpec(this.defaultBg)}\x1b\\`.repeat(countOf('\x1b]11;?'))
    out += `\x1b]12;${toXColorSpec(this.defaultCursor)}\x1b\\`.repeat(countOf('\x1b]12;?'))
    // OSC 4 queries: `ESC]4;idx;?;idx;?…`, the same field shape as the setter.
    for (const m of fresh(/\x1b\]4;([0-9;?]+)/)) {
      const parts = m[1].split(';')
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const index = Number(parts[i])
        if (parts[i + 1] !== '?' || !Number.isInteger(index) || index < 0 || index > 255) continue
        out += `\x1b]4;${index};${toXColorSpec(this.palette[index])}\x1b\\`
      }
    }

    // ---- OSC colour state ------------------------------------------------
    this.applyOscColours(fresh)

    return out
  }

  /** Clipboard payload for OSC 52 reads. Empty means "unavailable". */
  clipboardBase64 = ''

  /** Send the queued DSR-6n replies now that the renderer has parsed the chunk. */
  flushCpr(cursorRow: number, cursorCol: number): string {
    if (this.pendingCpr <= 0) return ''
    const count = this.pendingCpr
    this.pendingCpr = 0
    return Array.from({ length: count }, () => `\x1b[${cursorRow};${cursorCol}R`).join('')
  }

  /**
   * Strip APC (`ESC _`), SOS (`ESC X`) and PM (`ESC ^`) string payloads.
   *
   * Some emulator parsers corrupt their print path on a stray string sequence —
   * kitty graphics queries use them, and everything printed afterwards is
   * silently dropped, leaving a blank screen. The cross-chunk latch is required:
   * a payload routinely straddles two reads.
   */
  stripStringSequences(chunk: string): string {
    if (!this.inStringSequence && !/[\x1b_^\x1bX]/.test(chunk)) return chunk

    let out = ''
    let i = 0
    while (i < chunk.length) {
      if (this.inStringSequence) {
        // BEL terminates, or ESC \ (ST).
        if (chunk[i] === '\x07') {
          this.inStringSequence = false
          i++
          continue
        }
        if (chunk[i] === '\x1b' && chunk[i + 1] === '\\') {
          this.inStringSequence = false
          i += 2
          continue
        }
        i++
        continue
      }
      if (chunk[i] === '\x1b' && (chunk[i + 1] === '_' || chunk[i + 1] === '^' || chunk[i + 1] === 'X')) {
        this.inStringSequence = true
        i += 2
        continue
      }
      out += chunk[i]
      i++
    }
    return out
  }

  /**
   * Adopt the palette the renderer is painting.
   *
   * Called with the session's initial theme and again whenever the user
   * switches theme or high contrast, so a query answered here matches the
   * cells on screen.
   */
  setTheme(theme: TerminalThemeSpec): void {
    const ansi = [
      theme.black, theme.red, theme.green, theme.yellow,
      theme.blue, theme.magenta, theme.cyan, theme.white,
      theme.brightBlack, theme.brightRed, theme.brightGreen, theme.brightYellow,
      theme.brightBlue, theme.brightMagenta, theme.brightCyan, theme.brightWhite
    ]
    for (let i = 0; i < ansi.length; i++) this.palette[i] = ansi[i]
    this.defaultFg = theme.foreground
    this.defaultBg = theme.background
    this.defaultCursor = theme.cursor
  }

  private applyOscColours(fresh: (re: RegExp) => RegExpExecArray[]): void {
    // OSC 4 is `ESC]4;idx;spec;idx;spec;…` — the index and the spec are
    // separate `;`-delimited fields, and the spec itself contains colons
    // (`rgb:RR/GG/BB`). Splitting on `:` mangles the index and the colour is
    // then written to `palette[NaN]`, which is invisible and wrong.
    for (const m of fresh(/\x1b\]4;([^\x07\x1b]*)/)) {
      const parts = m[1].split(';')
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const index = Number(parts[i])
        const colour = parseColorSpec(parts[i + 1])
        if (!colour || !Number.isInteger(index) || index < 0 || index > 255) continue
        this.palette[index] = colour
      }
    }
    for (const m of fresh(/\x1b\](10|11|12);(rgb:[^\x07\x1b]*)/)) {
      const colour = parseColorSpec(m[2])
      if (!colour) continue
      if (m[1] === '10') this.defaultFg = colour
      else if (m[1] === '11') this.defaultBg = colour
      else this.defaultCursor = colour
    }
  }

  private decrqm(ps: number): number {
    if (ps === 1016) return 0
    if (ps === 2026) return this.synchronizedUpdates ? 1 : 2
    if (this.altBuffer) {
      switch (ps) {
        case 1:
        case 25:
          return this.modeState.has(ps) ? (this.modeState.get(ps) ? 1 : 2) : 1
        case 47:
        case 1047:
        case 1049:
        case 1000:
        case 1002:
        case 1003:
        case 1006:
        case 1004:
        case 2004:
        case 91:
          return this.modeState.get(ps) ? 1 : 2
        default:
          return 0
      }
    }
    return this.modeState.get(ps) ? 1 : 2
  }

  setMode(ps: number, on: boolean): void {
    this.modeState.set(ps, on)
    if (ps === 1049 || ps === 1047 || ps === 47) this.altBuffer = on
    if (ps === 2026) this.synchronizedUpdates = on
    if (ps === 2004) this.bracketedPasteSupported = on
  }

  /** True when the app has enabled 2004; used to decide how to write a paste. */
  get bracketedPaste(): boolean {
    return this.bracketedPasteSupported
  }
}

function escapeRe(literal: string): RegExp {
  return new RegExp(literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

/**
 * Matches the last non-empty line against a shell prompt shape. Powershell,
 * cmd, bash, zsh and a bare `$`/`#` are all covered.
 */
const SHELL_PROMPT_RE =
  /^(PS .*[>»]|[A-Za-z]:\\.*[>»]|\S+@\S+.*[$#]|(bash|zsh|sh)[^$#]*[$#%]|[$#%])\s*$/

export function endsWithShellPrompt(screen: string): boolean {
  const lines = screen.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines[i].trimEnd()
    if (!candidate.trim()) continue
    return SHELL_PROMPT_RE.test(candidate)
  }
  return false
}