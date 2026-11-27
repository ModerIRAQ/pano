/**
 * Terminal capability replies.
 *
 * These are the behaviours that decide whether a TUI app works in Pano at all:
 * PowerShell reaching its prompt in ~1s instead of ~4s, and opentui/opencode not
 * stalling for a second at startup waiting on a device-status reply.
 */
import { describe, expect, it } from 'vitest'
import {
  buildDefaultPalette,
  CapResponder,
  endsWithShellPrompt,
  parseColorSpec,
  toXColorSpec
} from '../src/main/capabilities'
import type { TerminalThemeSpec } from '../src/shared/protocol'

function responder(): CapResponder {
  return new CapResponder()
}

describe('device queries', () => {
  it('advertises VT220 + colour when asked for primary attributes', () => {
    expect(responder().process('\x1b[c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c')
  })

  it('answers DA2 and DSR only once the alternate screen is active', () => {
    const r = responder()
    expect(r.process('\x1b[>c', 80, 24)).toBe('')
    expect(r.process('\x1b[5n', 80, 24)).toBe('')
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b[>c', 80, 24)).toBe('\x1b[>0;276;0c')
    expect(r.process('\x1b[5n', 80, 24)).toBe('\x1b[0n')
  })

  it('stops answering DA2 when the alternate screen is left', () => {
    const r = responder()
    r.process('\x1b[?1049h', 80, 24)
    r.process('\x1b[?1049l', 80, 24)
    expect(r.process('\x1b[>c', 80, 24)).toBe('')
  })

  it('reports a cell size for the window-manipulation query', () => {
    expect(responder().process('\x1b[14t', 100, 30)).toBe('\x1b[4;600;1000t')
  })

  it('answers the zero-padded spellings the renderer suppresses', () => {
    // xterm replies to these too; its copy is dropped, so main must recognise
    // every spelling or the app is left waiting.
    const r = responder()
    expect(r.process('\x1b[0c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c')
    r.process('\x1b[06n', 80, 24)
    expect(r.flushCpr(2, 3)).toBe('\x1b[2;3R')
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b[>0c\x1b[05n', 80, 24)).toBe('\x1b[>0;276;0c\x1b[0n')
  })

it('identifies itself for XTVERSION and refuses XTGETTCAP', () => {
    const r = responder()
    expect(r.process('\x1b]>0q', 80, 24)).toBe('\x1bP>|Pano\x1b\\')
    expect(r.process('\x1bP+q', 80, 24)).toBe('\x1bP+r\x1b\\')
  })

  it('reports synchronized-output support through DECRQM', () => {
    const r = responder()
    expect(r.process('\x1b[?2026$p', 80, 24)).toBe('\x1b[?2026;2$y')
    r.process('\x1b[?2026h', 80, 24)
    expect(r.synchronizedUpdates).toBe(true)
    expect(r.process('\x1b[?2026$p', 80, 24)).toBe('\x1b[?2026;1$y')
    r.process('\x1b[?2026l', 80, 24)
    expect(r.process('\x1b[?2026$p', 80, 24)).toBe('\x1b[?2026;2$y')
  })

  it('reports an unsupported private mode as reset on the main buffer', () => {
    // xterm semantics: 1 = set, 2 = reset, 0 = not recognised. The main buffer
    // reports 2 for everything except 2026, which is the one mode it supports.
    expect(responder().process('\x1b[?4242$p', 80, 24)).toBe('\x1b[?4242;2$y')
  })

  it('tracks mouse modes and reports them through DECRQM, refusing SGR-Pixels (1016)', () => {
    const r = responder()
    // 1016 is not supported and should return 0 (not recognised)
    expect(r.process('\x1b[?1016$p', 80, 24)).toBe('\x1b[?1016;0$y')

    // In alt buffer:
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b[?1016$p', 80, 24)).toBe('\x1b[?1016;0$y')
    expect(r.process('\x1b[?1000$p', 80, 24)).toBe('\x1b[?1000;2$y')
    expect(r.process('\x1b[?1006$p', 80, 24)).toBe('\x1b[?1006;2$y')

    // App enables mouse tracking (VT200 + SGR encoding)
    r.process('\x1b[?1000;1006h', 80, 24)
    expect(r.process('\x1b[?1000$p', 80, 24)).toBe('\x1b[?1000;1$y')
    expect(r.process('\x1b[?1006$p', 80, 24)).toBe('\x1b[?1006;1$y')

    // App resets mouse tracking
    r.process('\x1b[?1000l', 80, 24)
    expect(r.process('\x1b[?1000$p', 80, 24)).toBe('\x1b[?1000;2$y')
  })

  it('never answers kitty keyboard flags', () => {
    // Correlated with mid-session stalls in real TUI apps.
    expect(responder().process('\x1b[?u', 80, 24)).toBe('')
  })
})

describe('cursor position reports', () => {
  it('queues one reply per DSR-6n and flushes them at the parsed position', () => {
    const r = responder()
    r.process('hello\x1b[6n', 80, 24)
    expect(r.flushCpr(3, 7)).toBe('\x1b[3;7R')
    // The queue is drained.
    expect(r.flushCpr(1, 1)).toBe('')
  })

  it('queues several reports when a chunk contains several queries', () => {
    const r = responder()
    r.process('\x1b[6n\x1b[6n\x1b[6n', 80, 24)
    expect(r.flushCpr(5, 2)).toBe('\x1b[5;2R\x1b[5;2R\x1b[5;2R')
  })

it('finds a query split across two reads', () => {
    // The reason for the 96-character sliding tail: without it the ESC in one
    // read and the `[c` in the next are never seen as one sequence.
    const r = responder()
    expect(r.process('partial text \x1b', 80, 24)).toBe('')
    expect(r.process('[c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c')
  })

  it('does not answer the same query twice across reads', () => {
    // The sliding tail puts already-answered text back in view; a match that
    // completes before the new chunk must be ignored or a TUI gets two replies.
    const r = responder()
    expect(r.process('\x1b[c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c')
    expect(r.process('more output', 80, 24)).toBe('')
    expect(r.process('and more', 80, 24)).toBe('')
  })

  it('answers a repeated query once per occurrence', () => {
    const r = responder()
    expect(r.process('\x1b[c\x1b[c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c\x1b[?62;4;6;9;15;22c')
    expect(r.process('\x1b[c', 80, 24)).toBe('\x1b[?62;4;6;9;15;22c')
  })
})

describe('string-sequence stripping', () => {
  it('removes an APC payload terminated by ST', () => {
    const r = responder()
    expect(r.stripStringSequences('before\x1b_Gi=1\x1b\\after')).toBe('beforeafter')
  })

it('leaves OSC alone — it is a real sequence the terminal parses', () => {
    const r = responder()
    // Only APC/SOS/PM are stripped. An OSC title must survive so xterm.js can
    // use it to name the pane.
    const osc = 'a\x1b]0;window title\x07b'
    expect(r.stripStringSequences(osc)).toBe(osc)
  })

  it('removes SOS and PM payloads', () => {
    const r = responder()
    expect(r.stripStringSequences('x\x1bXsos\x1b\\y')).toBe('xy')
    expect(r.stripStringSequences('x\x1b^pm\x1b\\y')).toBe('xy')
  })

  it('does not swallow the text that follows a split payload', () => {
    // The regression the Avalonia build's APC handling existed for: everything
    // printed after an unterminated string sequence went missing.
    const r = responder()
    expect(r.stripStringSequences('one\x1b_Ga=1\x1b\\two')).toBe('onetwo')
    expect(r.stripStringSequences('one\x1b_Ga=1')).toBe('one')
    expect(r.stripStringSequences('\x1b\\two')).toBe('two')
  })

  it('passes ordinary escape sequences through untouched', () => {
    const r = responder()
    const input = '\x1b[2J\x1b[H\x1b[1;32mgreen\x1b[0m'
    expect(r.stripStringSequences(input)).toBe(input)
  })

  it('handles several payloads in one chunk', () => {
    const r = responder()
    expect(r.stripStringSequences('\x1b_G1\x1b\\\x1b_G2\x1b\\text')).toBe('text')
  })
})

describe('colour parsing', () => {
  it('parses the xterm rgb: forms', () => {
    expect(parseColorSpec('rgb:ff/00/7f')).toBe('#ff007f')
    expect(parseColorSpec('rgb:f/0/7')).toBe('#ff0077')
  })

it('parses hex with a leading hash', () => {
    expect(parseColorSpec('#abc')).toBe('#aabbcc')
    expect(parseColorSpec('#AABBCC')).toBe('#aabbcc')
    // Without the hash it is indistinguishable from other bare hex syntax, so
    // it is rejected rather than guessed at.
    expect(parseColorSpec('AABBCC')).toBeNull()
  })

  it('returns null for anything it does not understand', () => {
    expect(parseColorSpec('not-a-colour')).toBeNull()
    expect(parseColorSpec('')).toBeNull()
  })

  it('round-trips through toXColorSpec', () => {
    expect(toXColorSpec('#FF4D6D')).toBe('rgb:ff/4d/6d')
    expect(parseColorSpec(toXColorSpec('#123456'))).toBe('#123456')
  })

  it('builds a 256-entry palette with the standard anchors', () => {
    const palette = buildDefaultPalette()
    expect(palette).toHaveLength(256)
    expect(palette[0]).toBe('#000000')
    expect(palette[15]).toBe('#ffffff')
    expect(palette[16]).toBe('#000000')
    expect(palette[231]).toBe('#ffffff')
    expect(palette[232]).toBe('#080808')
    expect(palette[255]).toBe('#eeeeee')
  })
})

describe('OSC colour state', () => {
  it('records OSC 10 and OSC 11', () => {
    const r = responder()
    r.process('\x1b]10;rgb:ff/00/00\x1b\\', 80, 24)
    r.process('\x1b]11;rgb:00/00/ff\x1b\\', 80, 24)
    expect(r.defaultFg).toBe('#ff0000')
    expect(r.defaultBg).toBe('#0000ff')
  })

  it('records OSC 4 palette entries', () => {
    const r = responder()
    r.process('\x1b]4;1;rgb:11/22/33\x1b\\', 80, 24)
    expect(r.palette[1]).toBe('#112233')
  })

  it('ignores a colour query rather than treating it as a value', () => {
    const r = responder()
    const before = r.defaultFg
    r.process('\x1b]10;?\x1b\\', 80, 24)
    expect(r.defaultFg).toBe(before)
  })

  it('reports the live colours back on the main buffer', () => {
    // qoder probes OSC 11 while its settings panel closes, and it runs on the
    // main screen. Staying silent there left only xterm's answer, which is
    // black because Pano's terminal background is transparent.
    const r = responder()
    r.defaultBg = '#101018'
    expect(r.process('\x1b]11;?', 80, 24)).toBe('\x1b]11;rgb:10/10/18\x1b\\')
  })

  it('keeps reporting them on the alternate screen', () => {
    const r = responder()
    r.defaultBg = '#101018'
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b]11;?', 80, 24)).toBe('\x1b]11;rgb:10/10/18\x1b\\')
  })
})

const THEME: TerminalThemeSpec = {
  background: '#0b0d15',
  foreground: '#e8e8f0',
  cursor: '#7c8cff',
  cursorAccent: '#0b0d15',
  selectionBackground: '#2b3357',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#ffffff'
}

describe('theme colour reports', () => {
  it('answers OSC 10/11/12 from the palette the renderer is painting', () => {
    const r = responder()
    r.setTheme(THEME)
    expect(r.process('\x1b]11;?', 80, 24)).toBe('\x1b]11;rgb:0b/0d/15\x1b\\')
    expect(r.process('\x1b]10;?', 80, 24)).toBe('\x1b]10;rgb:e8/e8/f0\x1b\\')
    expect(r.process('\x1b]12;?', 80, 24)).toBe('\x1b]12;rgb:7c/8c/ff\x1b\\')
  })

  it('answers OSC 4 queries from the themed ANSI palette', () => {
    const r = responder()
    r.setTheme(THEME)
    expect(r.process('\x1b]4;1;?', 80, 24)).toBe('\x1b]4;1;rgb:cd/31/31\x1b\\')
    // A single OSC 4 can query several entries; each gets its own reply.
    expect(r.process('\x1b]4;9;?;12;?', 80, 24)).toBe(
      '\x1b]4;9;rgb:f1/4c/4c\x1b\\\x1b]4;12;rgb:3b/8e/ea\x1b\\'
    )
  })

  it('answers several colour queries in one chunk', () => {
    const r = responder()
    r.setTheme({ ...THEME, background: '#101018', foreground: '#eeeeee' })
    // Replies are grouped by colour rather than by query order; consumers
    // match on the OSC number, not on the position in the reply burst.
    expect(r.process('\x1b]11;?\x1b]10;?', 80, 24)).toBe(
      '\x1b]10;rgb:ee/ee/ee\x1b\\\x1b]11;rgb:10/10/18\x1b\\'
    )
  })

  it('tracks an OSC 12 set so the next query reports it', () => {
    const r = responder()
    r.process('\x1b]12;rgb:11/22/33\x1b\\', 80, 24)
    expect(r.defaultCursor).toBe('#112233')
    expect(r.process('\x1b]12;?', 80, 24)).toBe('\x1b]12;rgb:11/22/33\x1b\\')
  })

  it('leaves palette entries above 15 alone', () => {
    const r = responder()
    r.setTheme(THEME)
    expect(r.palette[16]).toBe('#000000')
    expect(r.palette[231]).toBe('#ffffff')
  })
})

describe('OSC 52 clipboard', () => {
  it('answers a read with the supplied payload', () => {
    const r = responder()
    r.clipboardBase64 = Buffer.from('hello', 'utf8').toString('base64')
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b]52;c;?', 80, 24)).toBe(`\x1b]52;c;aGVsbG8=\x1b\\`)
  })

  it('answers with an empty payload when no clipboard is offered', () => {
    const r = responder()
    r.process('\x1b[?1049h', 80, 24)
    expect(r.process('\x1b]52;c;?', 80, 24)).toBe('\x1b]52;c;\x1b\\')
  })

  it('never treats a clipboard write as a read', () => {
    const r = responder()
    r.process('\x1b[?1049h', 80, 24)
    // A page must not be able to silently replace the user's clipboard.
    expect(r.process('\x1b]52;c;c3Rvb2Vkbg==\x1b\\', 80, 24)).toBe('')
  })
})

describe('shell prompt detection', () => {
  const PROMPTS = [
    'PS C:\\Users\\dev>',
    'C:\\Users\\dev>',
    'dev@host:~$',
    'bash-5.2$',
    'zsh %',
    '$',
    '#'
  ]
  for (const prompt of PROMPTS) {
    it(`recognises ${JSON.stringify(prompt)}`, () => {
      expect(endsWithShellPrompt(`output\n${prompt}`)).toBe(true)
    })
    it(`recognises ${JSON.stringify(prompt)} with trailing blanks`, () => {
      expect(endsWithShellPrompt(`output\n${prompt}   `)).toBe(true)
    })
  }

  const NOT_PROMPTS = ['', '   ', 'still building...', 'Downloading 45%', 'error: not found']
  for (const text of NOT_PROMPTS) {
    it(`does not treat ${JSON.stringify(text)} as a prompt`, () => {
      expect(endsWithShellPrompt(text)).toBe(false)
    })
  }

  it('skips trailing blank lines before deciding', () => {
    expect(endsWithShellPrompt('done\nPS C:\\>')).toBe(true)
  })

  it('looks at the last non-empty line, not the first', () => {
    expect(endsWithShellPrompt('PS C:\\>\nbuilding...\nPS C:\\>')).toBe(true)
  })
})