/**
 * The browser pane's start page.
 *
 * Replaces `about:blank`, which looked broken. It is served over a registered `pano:`
 * scheme rather than a `file://` path so that:
 *
 *  - it is a real, stable origin, so the guest's session behaviour is predictable
 *    rather than `file:` peculiar;
 *  - the payload can be substituted per pane, so the page shows *this* pane and this
 *    workspace's recent pages rather than a generic new-tab screen.
 *
 * ## Why the pane id is the hostname
 *
 * `pano://<uid>/` rather than a query parameter or a header. A `Request` handed to
 * `protocol.handle` carries no sender, so anything identifying the pane has to ride
 * on the URL; putting it in the host makes it the origin's own identity, which means
 * a reload, a history entry or a restored session all resolve to the right pane
 * without a second lookup. A 32-hex uid is a valid hostname, so nothing is encoded.
 *
 * ## There is no command channel
 *
 * An earlier version let a tile ask main to run a tool, over a `pano-action:` scheme
 * that had to be intercepted in two places and whose pane identity was a claim the
 * receiver had to validate. All of it was removed: the page is a browser pane, so a
 * tool is not a subject it can answer, and running one opened a *terminal* pane — a
 * shortcut that changes what kind of pane you are in, from inside the other kind.
 * Every tile is now an ordinary http(s) link and the page can only navigate itself,
 * which needs no bridge, no preload and no interception.
 *
 * ## What the payload may contain
 *
 * Only the fields in `DashboardPayload`. In particular no API key and no token is ever
 * passed to a guest process; `sites` is built from the workspace's own browser panes
 * and nothing is read from the settings blob. See `tests/dashboard.test.ts`.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { protocol, session } from 'electron'
import { Log } from './util/log'

/** The scheme the start page is served from. */
export const DASHBOARD_SCHEME = 'pano'

const PAYLOAD_SENTINEL = '__PANO_PAYLOAD__'

export interface DashboardLink {
  title: string
  url: string
}

export interface DashboardPayload {
  /** This pane's uid. The host of its own page, so a reload still knows its pane. */
  uid: string
  nickname: string
  title: string
  sites: DashboardLink[]
  /** Frecency-ranked pages this machine actually visits, minus what `sites` shows. */
  recent: DashboardLink[]
  /** The app theme, so the start page wears the same room as the shell. */
  theme: string
  shortcuts: Array<[string, string]>
}

export const DEFAULT_SHORTCUTS: Array<[string, string]> = [
  ['Ctrl+L', 'Focus the address bar'],
  ['Ctrl+F', 'Find in page'],
  ['Ctrl+R', 'Reload'],
  ['Ctrl+W', 'Close this pane'],
  ['Ctrl+K', 'Spotlight']
]

let cachedTemplate: string | null = null

/**
 * Where the page lives.
 *
 * Two candidates, because the module runs from two places:
 *
 *  - built and packaged: `__dirname` is `…/app.asar/out/main`, so the sibling is
 *    `…/app.asar/out/dashboard/index.html`. The file is inside the asar and Electron
 *    patches `fs` to read through it, so there is no unpacked copy and no
 *    `resourcesPath` special case.
 *  - directly from source, which is what the test runner does: `src/main/…`, where the
 *    file is still at its authoring location in `resources/`.
 *
 * The first candidate that exists wins, and a missing file throws with both paths
 * named — a silently absent start page is much worse than a loud one.
 */
export function dashboardTemplateCandidates(): string[] {
  return [
    join(__dirname, '..', 'dashboard', 'index.html'),
    join(__dirname, '..', '..', 'resources', 'dashboard', 'index.html')
  ]
}

export function dashboardTemplatePath(): string {
  const candidates = dashboardTemplateCandidates()
  for (const path of candidates) {
    if (existsSync(path)) return path
  }
  throw new Error(`dashboard template not found; looked in:\n  ${candidates.join('\n  ')}`)
}

export function readDashboardTemplate(): string {
  if (cachedTemplate !== null) return cachedTemplate
  const html = readFileSync(dashboardTemplatePath(), 'utf8')
  if (!html.includes(PAYLOAD_SENTINEL)) {
    throw new Error('dashboard template is missing its payload placeholder')
  }
  cachedTemplate = html
  return html
}

/** Test seam: forget the parsed template. */
export function resetDashboardTemplateCache(): void {
  cachedTemplate = null
}

/**
 * Substitute the payload into the template.
 *
 * The JSON is HTML-escaped before insertion, and it lands inside an inert JSON block
 * that the page reads with `textContent`. A pane nickname is user data — it gets
 * typed, pasted and renamed — and `</script>` inside one would close the block early
 * and turn the rest of the name into markup.
 *
 * Only `<`, `>` and `&` are escaped. Slashes do not need escaping in a JSON block read
 * as text, and escaping them would corrupt the JSON.
 *
 * `replaceAll`, not `replace`: the placeholder is a bare token, and a single `replace`
 * substitutes only the first occurrence. A comment that mentions the token — the
 * natural thing to write when explaining a template — then swallows the substitution
 * and leaves the real placeholder in the page, where `JSON.parse` throws on it.
 * `tests/dashboard.test.ts` pins both halves of that.
 */
export function renderDashboard(payload: DashboardPayload): string {
  const json = JSON.stringify({
    uid: payload.uid ?? '',
    nickname: payload.nickname ?? '',
    title: payload.title ?? '',
    sites: (payload.sites ?? []).map((s) => ({ title: s.title, url: s.url })),
    recent: (payload.recent ?? []).map((s) => ({ title: s.title, url: s.url })),
    theme: typeof payload.theme === 'string' && payload.theme ? payload.theme : 'obsidian',
    shortcuts: payload.shortcuts ?? []
  })
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  return readDashboardTemplate().replaceAll(PAYLOAD_SENTINEL, json)
}

/**
 * The URL a pane opens with.
 *
 * @param uid the pane's uid, which becomes the host so the request identifies itself.
 *   An empty uid still produces a loadable page — it just gets the default payload —
 *   so a pane opened before its record exists is not a dead pane.
 */
export function dashboardUrl(uid = ''): string {
  return `${DASHBOARD_SCHEME}://${uid}/`
}

/** The pane uid a dashboard URL names, or `''`. */
export function paneUidFromDashboardUrl(url: string): string {
  if (!url.startsWith(`${DASHBOARD_SCHEME}://`)) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** True when a URL is a dashboard page, i.e. the pane's current start page. */
export function isDashboardUrl(url: string): boolean {
  return url.startsWith(`${DASHBOARD_SCHEME}://`)
}

/**
 * Register the scheme. Must be called before `app.whenReady()` — Chromium's privileges
 * are only settable there — or a browser pane opens with no start page.
 *
 * `standard: true` makes the guest treat `pano://` as a normal web origin rather than an
 * opaque one, so relative URLs and `document.location` behave normally.
 */
export function registerDashboardSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: DASHBOARD_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true }
    }
  ])
}

/**
 * Serve `pano://<uid>/` on one session.
 *
 * `partition` is not optional in practice: `protocol.handle` is per-session, and every
 * browser pane gets its own `persist:pano-browser-<uid>` partition so cookies and logins
 * are separate. A handler on the default session is never consulted by a pane's guest,
 * and the start page failed to load with a bare `ERR_FAILED` — no page and nothing in
 * the log unless you went looking for the rejected `loadURL` promise.
 *
 * `payloadFor` is injected rather than imported so this module does not depend on Host,
 * which would be a cycle — Host owns the browser registry, which needs a start page. It
 * runs per request, so the page always reflects current state.
 */
export function serveDashboard(
  payloadFor: (uid: string) => DashboardPayload,
  partition?: string
): void {
  const target = partition ? session.fromPartition(partition) : session.defaultSession

  // `protocol.handle` throws if the scheme is already registered on this
  // session. Each browser pane calls `serveDashboard` with its own partition,
  // but the default session is shared — guard against double registration.
  try {
    target.protocol.handle(DASHBOARD_SCHEME, async (request): Promise<Response> => {
    try {
      const uid = paneUidFromDashboardUrl(request.url)
      return new Response(renderDashboard(payloadFor(uid)), {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          // Never cached: the payload is per-pane and changes as pages are visited, and
          // a cached page would show one pane's links in another.
          'cache-control': 'no-store'
        }
      })
    } catch (err) {
      // A broken dashboard must not present as a blank pane with no explanation.
      Log.error('Dashboard: failed to render', err)
      return new Response('<!doctype html><p>Dashboard failed to load. See the log.</p>', {
        status: 500,
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
    }
  })
  } catch {
    // Already registered — fine, the handler is already in place.
  }
}
