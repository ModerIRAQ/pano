/**
 * A *repainting* full-screen TUI stand-in for opencode: paints the grid the
 * way a real TUI does (alternate screen, home, one line per row, optional
 * trailing newline), and re-polls its size like bubbleteas on Windows do,
 * because node's stdout `resize` event is unreliable under conpty.
 *
 * Usage: node fill-tui.mjs [logfile] [newline=0|1]
 */
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const logPath = process.argv[2] ?? `${here}fill-tui.log`
const trailingNewline = process.argv[3] === '1'
appendFileSync(logPath, `${Date.now()} start pid ${process.pid} nl=${trailingNewline}\n`)

const GREEN = '\x1b[48;2;0;88;48m'
const FG = '\x1b[38;2;220;255;235m'
const DIM = '\x1b[38;2;120;200;160m'
const RESET = '\x1b[0m'

let lastGrid = ''

function paint() {
  const cols = process.stdout.columns || 80
  const rows = process.stdout.rows || 24
  const grid = `${cols}x${rows}`
  if (grid === lastGrid) return
  lastGrid = grid
  appendFileSync(logPath, `${Date.now()} grid ${grid}\n`)

  let out = '\x1b[?1049h\x1b[?25l' + GREEN + '\x1b[2J' + '\x1b[H'
  for (let r = 1; r <= rows; r++) {
    // Home per row, a full-width green run, a border fill on first/last row —
    // the shape a real TUI paints, line by line.
    out += '\x1b[' + r + ';1H'
    if (r === 1 || r === rows) {
      out += FG + '#'.repeat(cols)
    } else {
      const label = ` ${grid} · pano fill tui `
      const at = Math.max(1, Math.floor((cols - label.length) / 2))
      out += ' '.repeat(at) + label + DIM + ' '.repeat(Math.max(0, cols - at - label.length))
    }
    if (r < rows || trailingNewline) out += '\r\n'
  }
  process.stdout.write(out)
}

paint()
setInterval(paint, 120)
setInterval(() => undefined, 1 << 30)
