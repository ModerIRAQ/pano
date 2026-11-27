/**
 * Browser pane containment.
 *
 * The bug this file exists to prevent: browser panes were implemented with
 * Electron's `WebContentsView`, which is a **native view composited by the OS
 * above the renderer**. CSS cannot contain such a view, so the page painted over
 * the pane's own border and title bar, over sibling panes, and over the Spotlight
 * and confirm dialogs — and stayed over them, because `z-index` does not apply
 * across the native/renderer boundary.
 *
 * The fix was to use a `<webview>` element, which is the same out-of-process
 * Chromium view but *is* part of the DOM. These assertions pin the properties
 * that make that work.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeUrl } from '../src/main/browser'

const read = (relative: string): string =>
  readFileSync(join(__dirname, '..', relative), 'utf8')

/**
 * Strip comments before reading declarations out of CSS.
 *
 * These files *explain* the rules that matter, in prose, and the prose quotes the
 * very properties being asserted on — `.browser-frame` documents `display` at
 * length precisely so nobody adds it. Matching against the raw file would read
 * that warning as a violation of it.
 */
const declarations = (relative: string): string => read(relative).replace(/\/\*[\s\S]*?\*\//g, '')

/** Strip comments: the files *explain* why WebContentsView is wrong. */
const code = (relative: string): string =>
  read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('no native view is ever attached to the window', () => {
  const mainSources = ['src/main/browser.ts', 'src/main/host.ts', 'src/main/window.ts', 'src/main/ipc.ts']

  for (const file of mainSources) {
    it(`${file} never constructs a WebContentsView`, () => {
      const source = code(file)
      // The type may still be *named* in a comment explaining why not; what must
      // never appear is construction or attachment.
      expect(source).not.toMatch(/new\s+WebContentsView/)
      expect(source).not.toMatch(/contentView\.(add|remove)ChildView/)
    })
  }

  it('the renderer has no bounds channel for browser panes', () => {
    // A bounds channel is the mechanism by which the native view was kept in
    // sync. With the element form there is nothing to sync, so its absence is
    // part of the fix.
    const protocol = read('src/shared/protocol.ts')
    expect(protocol).not.toContain('browserBounds')
    expect(protocol).not.toContain('browser:bounds')
  })

  it('the layout hook no longer pushes browser bounds', () => {
    const layout = read('src/renderer/hooks/usePaneLayout.ts')
    expect(layout).not.toContain('browser.bounds')
  })
})

describe('the page is a DOM element', () => {
  const pane = read('src/renderer/components/BrowserPane.tsx')

  it('renders a <webview>', () => {
    expect(pane).toMatch(/<webview/)
  })

  it('hands its WebContents id to main so the agent can still script it', () => {
    // `webFrameMain.executeJavaScript` needs a WebContents, not an element —
    // this is what keeps `browser_script` working without a native view.
    expect(pane).toContain('getWebContentsId')
    expect(pane).toContain('window.pano.browser.attach')
  })

  it('gives each pane its own session partition', () => {
    expect(pane).toContain('persist:pano-browser-${pane.uid}')
  })

  it('hardens the webview', () => {
    expect(pane).toContain('contextIsolation=yes')
    expect(pane).toContain('nodeIntegration=no')
    expect(pane).toContain('sandbox=yes')
    // `allowpopups` is omitted on purpose: the default is already false, and
    // passing it as a boolean attribute triggers a React DOM warning.
    expect(pane).not.toMatch(/allowpopups=/)
    expect(pane).not.toMatch(/nodeIntegration=yes/)
  })

  it('never binds src to pane state, which would remount the guest per navigation', () => {
    // A webview torn down while its guest is alive renders Electron's
    // "out of context" page, so `src` must be captured once at mount.
    expect(pane).not.toMatch(/src=\{pane\.url/)
    expect(pane).toContain('initialSrc')
  })

  it('clips and rounds the page container', () => {
    const css = declarations('src/renderer/styles/components.css')
    const block = /\.browser-surface\s*\{[^}]*\}/s.exec(css)?.[0] ?? ''
    expect(block).toMatch(/overflow:\s*hidden/)
    expect(block).toMatch(/border-radius:/)
    // And the element itself fills that container.
    const frame = /\.browser-frame\s*\{[^}]*\}/s.exec(css)?.[0] ?? ''
    expect(frame).toMatch(/position:\s*absolute/)
    expect(frame).toMatch(/inset:\s*0/)
  })

  /*
   * The regression this whole file exists for, and the one that cost a day.
   *
   * `<webview>` is a custom element wrapping an `<iframe>` in shadow DOM, and
   * Electron sets `display: flex` on the host so that iframe is a stretching
   * flex item. Override `display` — `display: block` being the obvious thing to
   * write — and the iframe stops stretching: width still fills, height collapses
   * to the replaced-element default, and the page renders as a 150px strip.
   *
   * Everything else lies while that is true. The element measures correctly, the
   * guest reports the correct `innerWidth`, width resizes apply, and `position`,
   * height, ancestor clipping, load order and the containing block all look
   * innocent. Only `innerHeight` freezes at exactly 150.
   */
  it('never sets display on the webview, which silently breaks its height', () => {
    const css = declarations('src/renderer/styles/components.css')
    const frame = /\.browser-frame\s*\{[^}]*\}/s.exec(css)?.[0] ?? ''
    expect(frame).not.toMatch(/\bdisplay\s*:/)
  })
})

describe('overlay surfaces are above the panes', () => {
  const css = declarations('src/renderer/styles/components.css')

  /*
   * With the page as a DOM child and no native views in the tree, `z-index`
   * alone decides the stacking, so the ordering is worth pinning: canvas (panes)
   * -> title bar -> capsule -> toasts -> modals.
   *
   * Comments are stripped first: these files explain the bands in prose, and a
   * `z-index: N` written in a comment is not a declaration.
   */
  const z = (selector: string): number => {
    const rules = (css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+\{[^{}]*\}/g) ?? [])
    const values = rules
      .filter((rule) => {
        const head = rule.slice(0, rule.indexOf('{'))
        return head.split(',').some((part) => part.trim().endsWith(selector))
      })
      .map((rule) => /z-index:\s*(\d+)/.exec(rule)?.[1])
      .filter((v): v is string => !!v)
      .map(Number)
    return values.length ? Math.max(...values) : 0
  }

  it('keeps the pane canvas below every overlay', () => {
    expect(z('.canvas-panes')).toBeLessThan(z('.agent-capsule-wrap'))
    expect(z('.agent-capsule-wrap')).toBeLessThan(z('.toast-stack'))
    expect(z('.toast-stack')).toBeLessThan(z('.spotlight-scrim'))
    expect(z('.spotlight-scrim')).toBeLessThan(z('.confirm-scrim'))
  })
})
describe('normalizeUrl', () => {
  it('adds a scheme to a bare host', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com')
    expect(normalizeUrl('example.com/path?q=1')).toBe('https://example.com/path?q=1')
  })

  it('gives loopback hosts http, since they are rarely served over TLS', () => {
    expect(normalizeUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeUrl('127.0.0.1:5173/x')).toBe('http://127.0.0.1:5173/x')
  })

  it('still upgrades a loopback host the user typed with https', () => {
    expect(normalizeUrl('https://localhost:8443')).toBe('https://localhost:8443')
  })

  it('passes through anything already schemed', () => {
    expect(normalizeUrl('http://example.com')).toBe('http://example.com')
    expect(normalizeUrl('about:blank')).toBe('about:blank')
    expect(normalizeUrl('file:///c:/tmp/x.html')).toBe('file:///c:/tmp/x.html')
  })

  it('does not mangle a Windows path', () => {
    expect(normalizeUrl('C:\\Users\\x')).toBe('https://C:\\Users\\x')
  })

  it('returns null for blank input', () => {
    expect(normalizeUrl('')).toBeNull()
    expect(normalizeUrl('   ')).toBeNull()
  })
})