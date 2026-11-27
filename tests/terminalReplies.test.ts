/**
 * xterm.js auto-replies that Pano's PTY layer already sends.
 *
 * Forwarding both answers is what desyncs a TUI's input parser: it reads the
 * first reply and treats the second as keystrokes, leaving stale panels and
 * escape-sequence garbage behind. This filter decides which copies are
 * dropped; everything main does not answer must still reach the app.
 */
import { describe, expect, it } from 'vitest'
import { isDuplicateTerminalReply } from '../src/renderer/terminalReplies'

const main = (data: string): boolean => isDuplicateTerminalReply(data, false)
const alt = (data: string): boolean => isDuplicateTerminalReply(data, true)

describe('replies main already sent', () => {
  it('drops primary device attributes', () => {
    expect(main('\x1b[?1;2c')).toBe(true)
    expect(main('\x1b[?6c')).toBe(true)
  })

  it('drops the cursor position report (main answers after the parse)', () => {
    expect(main('\x1b[3;7R')).toBe(true)
  })

  it('drops DECRQM answers', () => {
    expect(main('\x1b[?2026;2$y')).toBe(true)
    expect(main('\x1b[?1000;1$y')).toBe(true)
  })

  it('drops the CSI 14t window report', () => {
    expect(main('\x1b[4;600;1000t')).toBe(true)
  })

  it('drops OSC 4 / 10 / 11 / 12 colour reports', () => {
    expect(main('\x1b]11;rgb:0b0b/0d0d/1515\x1b\\')).toBe(true)
    expect(main('\x1b]10;rgb:ffff/ffff/ffff\x1b\\')).toBe(true)
    expect(main('\x1b]12;rgb:7c7c/8c8c/ffff\x1b\\')).toBe(true)
    expect(main('\x1b]4;1;rgb:cdcd/3131/3131\x1b\\')).toBe(true)
  })
})

describe('replies main leaves alone', () => {
  it('keeps focus in and out', () => {
    expect(main('\x1b[I')).toBe(false)
    expect(main('\x1b[O')).toBe(false)
  })

  it('keeps DECRQSS answers', () => {
    expect(main('\x1bP1$r0m\x1b\\')).toBe(false)
  })

  it('keeps the DEC cursor report, which main does not handle', () => {
    expect(main('\x1b[?3;7R')).toBe(false)
  })

  it('keeps cell-size and character-size reports', () => {
    expect(main('\x1b[6;17;9t')).toBe(false)
    expect(main('\x1b[8;35;120t')).toBe(false)
  })

  it('keeps DA2 and DSR-5 on the main screen', () => {
    // Main deliberately stays silent there: answering the opencode/opentui
    // startup burst hangs it on a blank screen. xterm's reply is the only one.
    expect(main('\x1b[>0;276;0c')).toBe(false)
    expect(main('\x1b[0n')).toBe(false)
  })

  it('keeps ordinary typing and terminal escape sequences', () => {
    expect(main('ls\r')).toBe(false)
    expect(main('\x1b[A')).toBe(false)
    expect(main('\x1b[1;5C')).toBe(false)
    expect(main('\x1b[200~multi\r\nline\x1b[201~')).toBe(false)
  })
})

describe('alternate screen', () => {
  it('drops DA2 and DSR-5 because main answers them there', () => {
    expect(alt('\x1b[>0;276;0c')).toBe(true)
    expect(alt('\x1b[0n')).toBe(true)
  })

  it('still drops everything else main owns', () => {
    expect(alt('\x1b[?1;2c')).toBe(true)
    expect(alt('\x1b[12;40R')).toBe(true)
  })
})
