/**
 * The shell's glass is a colour tint — there is no `backdrop-filter` in it.
 *
 * The frost build carried blur as material, and that cost a mechanism per
 * moving surface: a melt/condense helper, a destination plate, a clip-path
 * reveal, a JS-written paint fallback — all of it to dodge one constraint
 * (Chromium samples a backdrop a frame behind reality while the element is
 * transformed, so a blurred surface may never move). The tint reverses the
 * whole thing: the fill *is* the surface, so it travels with it and needs
 * nothing at all.
 *
 * Two halves are pinned here:
 *
 *   - what must be **gone** — every `backdrop-filter` in the shell, and every
 *     piece of frost machinery that existed only to dodge it;
 *   - what must be **there instead** — a coloured, legible tint, a fill on the
 *     card, and a specular layer that high contrast and flat mode can switch
 *     off.
 *
 * Plus the geometry block carried over from `paneFrost.test.ts`, which is
 * unrelated to glass and still load-bearing.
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

const source = (): string => code('src/renderer/components/PaneFrame.tsx')

const tokens = (): string => code('src/renderer/styles/tokens.css')

/**
 * The body of a rule that starts at a line boundary, so `.ws-rail {` never
 * matches `.ws-rail-scrim {` and `.pane-card {` never matches
 * `.pane-card.is-active {`. Comments are stripped first.
 */
function rule(selector: string): string {
  const css = code('src/renderer/styles/components.css')
  const at = css.indexOf(`\n${selector} {`)
  if (at < 0) return ''
  return css.slice(at, css.indexOf('}', at))
}

/** The body of the first rule whose head matches `head`, comments stripped. */
function block(css: string, head: string): string {
  const at = css.indexOf(head)
  if (at < 0) return ''
  const open = css.indexOf('{', at)
  if (open < 0) return ''
  return css.slice(at, css.indexOf('}', open))
}

/** Parse `#hex` / `rgb()` / `rgba()` (modern or legacy syntax) into channels. */
function colour(value: string): { r: number; g: number; b: number; a: number } | null {
  const text = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map((c) => c + c).join('') : hex[1]
    const n = parseInt(h, 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 }
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(text)
  if (!fn) return null
  const parts = fn[1].split(/[/,\s]+/).filter(Boolean)
  if (parts.length < 3) return null
  const channel = (raw: string): number =>
    raw.endsWith('%') ? parseFloat(raw) * 2.55 : parseFloat(raw)
  const alpha = (raw: string): number => (raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw))
  const parsed = {
    r: channel(parts[0]),
    g: channel(parts[1]),
    b: channel(parts[2]),
    a: parts.length > 3 ? alpha(parts[3]) : 1
  }
  return Object.values(parsed).every(Number.isFinite) ? parsed : null
}

/** `--glass-tint` (or `-strong`) as declared in `:root`, parsed. */
function tint(name: '--glass-tint' | '--glass-tint-strong'): {
  r: number
  g: number
  b: number
  a: number
} {
  const decl = new RegExp(`${name}:\\s*([^;]+);`).exec(tokens())
  expect(decl, `${name} must be declared in tokens.css`).not.toBeNull()
  const parsed = colour(decl![1])
  expect(parsed, `${name} must be a plain colour, got "${decl![1]}"`).not.toBeNull()
  return parsed!
}

describe('shell glass surfaces use controlled backdrop blur', () => {
  for (const selector of ['.pane-card', '.ws-rail', '.agent-capsule', '.ws-carousel']) {
    it(`${selector} declares backdrop-filter with var(--glass-blur)`, () => {
      const body = rule(selector)
      expect(body, `${selector} must exist`).not.toBe('')
      expect(body).toMatch(/backdrop-filter:\s*var\(--glass-blur/i)
    })
  }

  it('tokens.css controls backdrop blur via --glass-blur and allows clean disable', () => {
    expect(tokens()).toMatch(/--glass-blur\s*:\s*var\(--glass-blur-val\)/)
    expect(tokens()).toMatch(/--glass-blur:\s*none\s*!important/)
  })
})

describe('no frost machinery survives', () => {
  it('PaneFrame is free of the hold/plate/melt vocabulary', () => {
    const text = source()
    for (const banned of [
      'holdFrost',
      'releaseFrost',
      'pane-plate',
      'useFrostAtRest',
      'plateOn',
      'melt(',
      'condense('
    ]) {
      expect(text, banned).not.toContain(banned)
    }
  })

  it('springs.ts exports neither the frost hook nor its blur constant', () => {
    const text = code('src/renderer/motion/springs.ts')
    expect(text).not.toMatch(/\b(useFrostAtRest|FROST_BLUR)\b/)
  })

  it('no destination plate rule is left in the stylesheet', () => {
    // The plates were the whole point of the frost build: a static sheet of
    // glass parked at the resting rect while the card glided dry toward it.
    const css = code('src/renderer/styles/components.css')
    for (const plate of ['.pane-plate', '.ws-rail-plate', '.agent-capsule-plate']) {
      expect(css, plate).not.toContain(`${plate} {`)
    }
  })
})

describe('the tint is coloured, not black', () => {
  it('--glass-tint holds the legibility alpha floor', () => {
    // Over a *white* wallpaper the tint is the only thing between the picture
    // and white text: the tokens comment claims 0.68 lands near 5.2:1 in that
    // worst case, so the alpha is a floor, not a taste setting.
    expect(tint('--glass-tint').a).toBeGreaterThanOrEqual(0.6)
  })

  it('--glass-tint is chromatic: blue meaningfully exceeds red', () => {
    // A neutral overlay reads as a dimmed screenshot; the indigo reads as
    // light through cold glass, which is the whole "aurora glass" idea. A
    // near-black or achromatic value must fail here.
    const c = tint('--glass-tint')
    expect(c.b - c.r, 'blue must meaningfully exceed red').toBeGreaterThanOrEqual(20)
    expect(Math.max(c.r, c.g, c.b), 'a near-black tint is a dimmed screenshot').toBeGreaterThanOrEqual(
      40
    )
  })

  it('--glass-tint-strong is the same material, raised', () => {
    // The two-step ramp *is* the depth model: the active pane, the floating
    // rail, the capsule and the carousel all sit one step above the grid.
    const c = tint('--glass-tint-strong')
    expect(c.a).toBeGreaterThanOrEqual(0.6)
    expect(c.b - c.r).toBeGreaterThanOrEqual(20)
    expect(Math.max(c.r, c.g, c.b)).toBeGreaterThanOrEqual(40)
  })
})

describe('the card paints a fill', () => {
  it('.pane-card paints the resting tint', () => {
    const body = rule('.pane-card')
    expect(body).not.toBe('')
    expect(body).toMatch(/background-color:\s*var\(--glass-tint\)/)
  })

  it('.pane-card.is-active paints the raised tint', () => {
    const body = rule('.pane-card.is-active')
    expect(body).not.toBe('')
    expect(body).toMatch(/background-color:\s*var\(--glass-tint-strong\)/)
  })
})

describe('the specular layer exists and is switchable', () => {
  it('tokens.css defines --glass-sheen-fill', () => {
    expect(tokens()).toMatch(/--glass-sheen-fill\s*:/)
  })

  it('the card wears it', () => {
    // Longhands rather than the `background` shorthand, precisely so the layer
    // can be switched to `none` — a `none` layer is not valid inside a
    // comma-separated shorthand.
    const body = rule('.pane-card')
    expect(body).toMatch(/background-image:\s*var\(--glass-sheen-fill\)/)
  })

  it('high contrast paints no specular', () => {
    const body = block(tokens(), ":root[data-theme='contrast']")
    expect(body).not.toBe('')
    expect(body).toMatch(/--glass-sheen-fill:\s*none\s*;/)
  })

  it('flat mode paints no specular', () => {
    const body = block(tokens(), "body[data-glass='false']")
    expect(body).not.toBe('')
    expect(body).toMatch(/--glass-sheen-fill:\s*none\s*;/)
  })
})

describe('pane geometry reaches the element', () => {
  it('writes left/top/width/height imperatively, never through motion style', () => {
    // The silent launch failure: motion values bound through `style` did not
    // land on these elements — the card mounts in the commit that first
    // carries a rect, the jump ran before motion's own binding subscribed, and
    // the element stayed at left/top/width/height 0: a zero-size card at the
    // origin, i.e. no pane at all. A later rect change happened to animate
    // through, which is why toggling the pinned rail "fixed" a stuck launch.
    // The binding must be the imperative one the frost already uses.
    const text = source()
    for (const [value, prop] of [
      ['glideX', 'left'],
      ['glideY', 'top'],
      ['glideW', 'width'],
      ['glideH', 'height']
    ] as const) {
      expect(text, prop).toContain(`bind(${value}, '${prop}')`)
    }
    // …and the broken path must not come back alongside it.
    for (const value of ['glideX', 'glideY', 'glideW', 'glideH']) {
      expect(text, value).not.toMatch(new RegExp(`(left|top|width|height):\\s*${value}`))
    }
  })
})
