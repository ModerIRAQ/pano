/**
 * The wallpaper must be shown raw.
 *
 * The panes are required to leave it visible — no `backdrop-filter` over the
 * picture — so anything that softens the image itself is a pure loss. There was a
 * `filter: blur(1.5px)` here for a while, justified as preparation for a pane
 * backdrop blur that no longer exists, and the visible result was a wallpaper that
 * looked soft in the empty areas with nothing to show for it.
 *
 * Asserted on the rule rather than on a screenshot: a capture proves it for one
 * window size and one theme, and a stylesheet can be changed without ever running
 * the app.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(process.cwd(), 'src/renderer/styles/components.css'), 'utf8')

/** The body of one rule, with comments stripped so prose cannot trip the checks. */
function rule(selector: string): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const at = withoutComments.indexOf(`${selector} {`)
  if (at < 0) return ''
  return withoutComments.slice(at, withoutComments.indexOf('}', at))
}

describe('the wallpaper', () => {
  it('is not filtered', () => {
    // `filter: none` counts as fine; `blur()`, `saturate()`, `contrast()` do not.
    const body = rule('.canvas-backdrop img')
    expect(body).not.toBe('')
    const filter = /filter\s*:\s*([^;]+);/i.exec(body)?.[1]?.trim() ?? 'none'
    expect(filter === 'none' || filter === '').toBe(true)
  })

  it('does not use a backdrop-filter on the backdrop or its image', () => {
    // A `backdrop-filter` here would blur the desktop behind the image, which is
    // the thing the whole shell is arranged to avoid.
    for (const selector of ['.canvas-backdrop', '.canvas-backdrop img']) {
      expect(rule(selector)).not.toMatch(/backdrop-filter/i)
    }
  })

  it('still fills the canvas', () => {
    const body = rule('.canvas-backdrop img')
    expect(body).toMatch(/width\s*:\s*100%/)
    expect(body).toMatch(/height\s*:\s*100%/)
    expect(body).toMatch(/object-fit\s*:\s*cover/)
  })

  it('is overscanned so the entry animation cannot reveal an edge', () => {
    // `inset: -4%` is what makes the 1.04 -> 1 scale safe. Removing it would show a
    // border of the shell base for a frame.
    expect(rule('.canvas-backdrop')).toMatch(/inset\s*:\s*-4%/)
  })
})

describe('pane legibility over a sharp wallpaper', () => {
  it('keeps a scrim, since the panes no longer blur what is behind them', () => {
    // The scrim is what makes text legible over the picture. It is now the only
    // thing between a sharp wallpaper and the UI, so it must not be removed.
    expect(rule('.canvas-backdrop-scrim')).toMatch(/linear-gradient/)
  })

  it('controls pane backdrop blur through --glass-blur', () => {
    const cardBody = rule('.pane-card')
    expect(cardBody).toMatch(/backdrop-filter:\s*var\(--glass-blur/i)
    for (const selector of ['.pane-body', '.pane-header']) {
      const body = rule(selector)
      if (body === '') continue
      const declared = /backdrop-filter\s*:\s*([^;]+);/i.exec(body)?.[1]?.trim()
      expect(declared === undefined || declared === 'none', selector).toBe(true)
    }
  })
})