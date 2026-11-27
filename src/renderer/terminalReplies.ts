/**
 * Which capability replies xterm.js must not forward.
 *
 * The PTY layer (main/capabilities.ts) answers every device query inside the
 * read callback, before the chunk is forwarded to the renderer. That is what
 * keeps startup fast: a TUI benchmarks the round trip and demotes a slow
 * terminal to a static renderer.
 *
 * xterm.js also answers the same queries on its own, and `term.onData` carries
 * those replies into Pano's PTY writer. The TUI then receives two answers.
 * Its input parser consumes the first and treats the second as keystrokes —
 * visible as escape-sequence garbage at a prompt and as corrupted screen
 * state (stale settings/theme panels) in full-screen apps.
 *
 * Only replies main actually owns are dropped. Focus reports, DECRQSS and
 * the main-screen DA2/DSR-5 answers (where main deliberately stays silent)
 * keep their single xterm reply.
 */
export function isDuplicateTerminalReply(data: string, alternateBuffer: boolean): boolean {
  // Primary device attributes. Main advertises VT220 + colour.
  if (/^\x1b\[\?[0-9;]*c$/.test(data)) return true

  // DSR-6n. Main queues this until the renderer reports the post-parse cursor
  // position, so its answer describes the row the write actually landed on.
  // The DEC form (`CSI ? 6 n`) is not answered by main and keeps xterm's reply.
  if (/^\x1b\[[0-9]+;[0-9]+R$/.test(data)) return true

  // DECRQM: main tracks the modes itself, including 2026 and the mouse modes.
  if (/^\x1b\[\?[0-9;]+\$y$/.test(data)) return true

  // CSI 14t window-size report. Main answers from the tracked grid size.
  if (/^\x1b\[4;[0-9]+;[0-9]+t$/.test(data)) return true

  // OSC 4 / 10 / 11 / 12 colour reports. xterm reports its own theme, whose
  // background is transparent (so OSC 11 comes back black); main reports the
  // palette the renderer is actually painting.
  if (/^\x1b\](?:4;[0-9]+|1[0-2]);(?:rgb:|#)[0-9a-f/]*(?:\x1b\\|\x07)$/i.test(data)) return true

  // DA2 and DSR-5 are answered by main only on the alternate screen. On the
  // main screen main intentionally stays quiet — answering the opencode/opentui
  // startup burst there hangs it on a blank screen — so xterm's reply is the
  // only one and must reach the app.
  if (alternateBuffer && /^\x1b\[>[0-9;]*c$/.test(data)) return true
  if (alternateBuffer && data === '\x1b[0n') return true

  return false
}
