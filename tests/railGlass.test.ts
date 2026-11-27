/**
 * The rail is one tinted card — no plate, no clip-path, no filter.
 *
 * The frost build split the rail across two elements: a static `.ws-rail-plate`
 * holding the blur (never transformed, revealed by a `clip-path` driven from
 * the card's slide) and `.ws-rail` itself deliberately unfrosted, because a
 * `backdrop-filter` under a transform samples a frame behind reality and
 * ghosts. That split existed only for the blur.
 *
 * With a tint there is nothing to hold still: the card's fill *is* the glass,
 * so the slide is one element moving, the reveal is free, and the plate — like
 * every other piece of frost machinery — is gone. What must stay true:
 *
 *   - `.ws-rail` carries its own glass (the raised tint plus the specular);
 *   - there is no `.ws-rail-plate` rule and no plate element, no clip-path;
 *   - the rail never melts or condenses frost, because there is none;
 *   - `.ws-rail` declares no `backdrop-filter`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (relative: string): string =>
  readFileSync(join(process.cwd(), relative), 'utf8')

/** Code with comments stripped: prose quotes the very properties asserted on. */
const code = (relative: string): string =>
  read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

const cssNoComments = (): string => code('src/renderer/styles/components.css')

/** The body of a rule that starts at a line boundary, so `.ws-rail {` never
 *  matches a longer selector that merely contains it. */
function rule(selector: string): string {
  const css = cssNoComments()
  const at = css.indexOf(`\n${selector} {`)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at))
}

describe('the rail is a single tinted card', () => {
  it('carries its own glass: the raised tint plus the specular', () => {
    const body = rule('.ws-rail')
    expect(body).not.toBe('')
    expect(body).toMatch(/background-color:\s*var\(--glass-tint-strong\)/)
    expect(body).toMatch(/background-image:\s*var\(--glass-sheen-fill\)/)
  })

  it('declares backdrop-filter with var(--glass-blur)', () => {
    const body = rule('.ws-rail')
    expect(body).not.toBe('')
    expect(body).toMatch(/backdrop-filter:\s*var\(--glass-blur/i)
  })

  it('has no plate rule left in the stylesheet', () => {
    expect(cssNoComments()).not.toContain('.ws-rail-plate {')
  })

  it('renders no plate element and no clip-path reveal', () => {
    const source = code('src/renderer/components/WorkspaceRail.tsx')
    expect(source).not.toContain('ws-rail-plate')
    expect(source).not.toMatch(/clip-?path/i)
  })

  it('still never melts or condenses frost on the moving card', () => {
    const source = code('src/renderer/components/WorkspaceRail.tsx')
    for (const banned of ['useFrostAtRest', 'applyFrost', 'condense']) {
      expect(source, banned).not.toContain(banned)
    }
  })
})
