/**
 * The browser pane's start page.
 *
 * The property that matters most is that the served HTML is *complete and
 * self-consistent*: the page reads its payload from a DOM element, so a template
 * ordering mistake produces a page that renders its CSS and then silently does
 * nothing — no clock, no tiles, no error. That is exactly what happened once, and it
 * is invisible to a screenshot review unless you know to look.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
const PAYLOAD_SENTINEL = '__PANO_PAYLOAD__'

/** Pull the JSON back out of the rendered page, as the page's own script does. */
function extractPayload(html: string): Record<string, unknown> {
  const block = /<script[^>]*id="pano-payload"[^>]*>([\s\S]*?)<\/script>/i.exec(html)
  if (!block) throw new Error('no payload block in the rendered page')
  return JSON.parse(block[1].trim()) as Record<string, unknown>
}

/** The template as authored, not as rendered. */
function readTemplate(): string {
  return readFileSync(join(process.cwd(), 'resources/dashboard/index.html'), 'utf8')
}

import {
  DASHBOARD_SCHEME,
  DEFAULT_SHORTCUTS,


  isDashboardUrl,
  paneUidFromDashboardUrl,

  renderDashboard,
  resetDashboardTemplateCache,
  dashboardUrl
} from '../src/main/browserDashboard'

const payload = {
  uid: 'birch-uid',
  nickname: 'birch',
  title: 'Pano',

  sites: [{ title: 'Example', url: 'https://example.com/' }],
  shortcuts: [['Ctrl+L', 'Focus the address bar']] as Array<[string, string]>
}

beforeEach(() => resetDashboardTemplateCache())

describe('the dashboard URL', () => {
  it('puts the pane id in the host, so a request identifies its own pane', () => {
    expect(dashboardUrl('abc123')).toBe(`${DASHBOARD_SCHEME}://abc123/`)
  })

  it('round-trips the pane id back out of the host', () => {
    expect(paneUidFromDashboardUrl(dashboardUrl('abc123'))).toBe('abc123')
  })

  it('yields an empty id for a foreign URL', () => {
    expect(paneUidFromDashboardUrl('https://example.com/')).toBe('')
  })

  it('recognises its own pages', () => {
    expect(isDashboardUrl(dashboardUrl('x'))).toBe(true)
    expect(isDashboardUrl('https://example.com/')).toBe(false)
  })
})

describe('browsing only', () => {
  /*
   * The dashboard used to carry the user's tools as tiles, which was wrong twice over:
   * a browser pane cannot answer a question about the terminal or the agent, and a
   * "run tool" tile opened a *terminal* pane — a shortcut that changes what kind of
   * pane you are in, from inside the other kind.
   *
   * These assertions exist so that stays true. The strongest one is the last: a tool
   * command in the payload would be a string like `opencode run "…"` sitting in a
   * guest process, which is exactly the thing that must not happen.
   */
  it('renders no tools section at all', () => {
    expect(readTemplate()).not.toMatch(/id="tools-section"/)
    expect(readTemplate()).not.toMatch(/id="tools"/)
  })

  it('has no command channel left to reach the host', () => {
    const html = readTemplate()
    expect(html).not.toMatch(/pano-action/i)
    expect(html).not.toMatch(/\brun\b.*\?tool=/i)
  })

  it('carries no tool names or commands into the page', () => {
    const html = renderDashboard({
      uid: 'u',
      nickname: 'birch',
      title: 'Dashboard',
      sites: [{ title: 'Example', url: 'https://example.com/' }],
      shortcuts: DEFAULT_SHORTCUTS
    })
    for (const tool of ['opencode', 'codex', 'gemini', 'cmdc', 'openclaude']) {
      expect(html, tool).not.toContain(tool)
    }
    expect(html).not.toMatch(/\bclaude\b|\bopencode\b|\bgemini\b/)
  })

  it('still links out with ordinary http(s) links only', () => {
    const html = readTemplate()
    const hrefs = [...html.matchAll(/['"](https?:\/\/[^'"]*)['"]/g)].map((m) => m[1])
    // Whatever the page links to must be a real origin, never one of our schemes.
    for (const href of hrefs) {
      expect(href.startsWith(`${DASHBOARD_SCHEME}://`), href).toBe(false)
    }
  })
})

describe('the rendered page', () => {
  it('substitutes the payload', () => {
    const html = renderDashboard(payload)
    expect(html).toContain('birch')
    expect(html).not.toContain('__PANO_PAYLOAD__')
  })

  it('is not truncated and every tag it opens, it closes', () => {
    // A partial page still *looks* fine in a screenshot — the CSS is at the top and
    // paints regardless. So assert on the tail, which is what actually goes missing.
    const html = renderDashboard(payload)
    expect(html.trimEnd().endsWith('</html>')).toBe(true)
    // Comments are stripped first: prose that names a tag is not an unclosed tag.
    const live = html.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    const opened = (live.match(/<(script|style)\b/gi) ?? []).length
    const closed = (live.match(/<\/(script|style)>/gi) ?? []).length
    expect(opened).toBe(closed)
  })

  it('substitutes every occurrence of the placeholder, not just the first', () => {
    // `String.replace` with a string pattern replaces one occurrence. A comment that
    // names the token — the natural thing to write when documenting a template — then
    // eats the substitution and the real placeholder survives into the page, where
    // `JSON.parse` throws on it. This is the failure that produced a page with
    // working CSS and no behaviour at all.
    const html = renderDashboard(payload)
    expect(html.split(PAYLOAD_SENTINEL).length - 1).toBe(0)
    expect(extractPayload(html).nickname).toBe('birch')
  })

  it('declares the payload element BEFORE the script that reads it', () => {
    /*
     * The bug this guards: an inline `<script>` runs at its position in the parse,
     * so a script placed above its payload element gets `null` from
     * `getElementById`, throws on the first line, and silently skips the entire page
     * — clock, tiles, shortcuts and all. Nothing throws on the page and the CSS
     * still renders, so it reads as "the design is broken", not "the code threw".
     */
    const html = renderDashboard(payload)
    const payloadAt = html.indexOf('id="pano-payload"')
    const readerAt = html.indexOf("getElementById('pano-payload')")
    expect(payloadAt).toBeGreaterThan(-1)
    expect(readerAt).toBeGreaterThan(-1)
    expect(payloadAt).toBeLessThan(readerAt)
  })

  it('keeps the payload inert: a JSON block, not executable script', () => {
    const html = renderDashboard(payload)
    expect(html).toMatch(/<script[^>]*id="pano-payload"[^>]*type="application\/json"/)
  })

  it('escapes a payload that would otherwise close the script block', () => {
    const html = renderDashboard({
      ...payload,
      sites: [{ title: '</script><img src=x onerror=alert(1)>', url: 'https://x.test' }]
    })
    // The raw `</script>` must not survive: it would end the JSON block and the rest
    // of the name would be parsed as markup.
    expect(html).not.toContain('</script><img')
    expect(html).toContain('&lt;/script&gt;')
  })

  it('never leaks a field it was not given', () => {
    const html = renderDashboard(payload)
    // The payload is rendered into a guest process. Only the documented fields are
    // copied, so there is no path by which a provider key reaches the page.
    expect(html).not.toMatch(/encryptedApiKey|apiKey|bearer|token/i)
  })

  it('tolerates missing fields rather than printing undefined', () => {
    const html = renderDashboard({ nickname: 'x' } as never)
    const parsed = extractPayload(html)

    expect(parsed.sites).toEqual([])
    expect(parsed.shortcuts).toEqual([])
    expect(parsed.title).toBe('')
    expect(parsed.uid).toBe('')
    expect(extractPayload(renderDashboard(payload)).uid).toBe('birch-uid')
    // Asserted on the payload, not on the document: the page legitimately contains
    // the word `undefined` in `toLocaleDateString(undefined, …)`.
    expect(JSON.stringify(parsed)).not.toContain('undefined')
  })
})

describe('the shipped template', () => {
  const template = readFileSync(
    join(process.cwd(), 'resources/dashboard/index.html'),
    'utf8'
  )

  it('is self-contained: no external stylesheet, script or font', () => {
    // A dashboard that has to fetch anything is a dashboard that can show nothing.
    expect(template).not.toMatch(/<link\b/i)
    expect(template).not.toMatch(/<script[^>]+src=/i)
    expect(template).not.toMatch(/@import/i)
    expect(template).not.toMatch(/https?:\/\/[^"'\s]*\.(?:css|js|woff2?)/i)
  })

  it('restricts itself by CSP', () => {
    expect(template).toMatch(/Content-Security-Policy/i)
    // No remote origins at all: the page can only ever be the page.
    expect(template).toMatch(/default-src 'none'/)
  })

  it('uses textContent for user data, never innerHTML', () => {
    expect(template).not.toMatch(/\.innerHTML\s*=/)
  })

  it('keeps its own backdrop-filter off', () => {
    // Same rule as the panes: nothing may blur the wallpaper behind it.
    const body = template.slice(template.indexOf('body {'), template.indexOf('}', template.indexOf('body {')))
    expect(body).not.toMatch(/backdrop-filter/i)
  })
})