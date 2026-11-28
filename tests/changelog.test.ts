import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  getAllChangelogs,
  getChangelogForVersion,
  getLatestChangelog,
  normalizeVersion,
  resolveReleaseForDialog
} from '../src/shared/changelog'
import { builtInCommands, electronCommands } from '../src/main/spotlight'
import {
  buildChangelogEntry,
  categorizeCommits,
  generateMarkdownNotes
} from '../scripts/generate-release-notes.mjs'

describe('Changelog data and version utilities', () => {
  it('normalizes version strings with or without "v" prefix', () => {
    expect(normalizeVersion('v0.0.19')).toBe('0.0.19')
    expect(normalizeVersion('V1.2.3')).toBe('1.2.3')
    expect(normalizeVersion('  v0.0.1  ')).toBe('0.0.1')
    expect(normalizeVersion('0.0.18')).toBe('0.0.18')
  })

  it('accurately compares semver versions', () => {
    expect(compareVersions('0.0.19', '0.0.18')).toBeGreaterThan(0)
    expect(compareVersions('0.0.18', '0.0.19')).toBeLessThan(0)
    expect(compareVersions('0.0.19', '0.0.19')).toBe(0)
    expect(compareVersions('v0.0.19', '0.0.18')).toBeGreaterThan(0)
    expect(compareVersions('0.1.0', '0.0.99')).toBeGreaterThan(0)
  })

  it('retrieves changelog for specific versions and provides fallback', () => {
    const all = getAllChangelogs()
    // Latest is always the semver-max of merged curated+generated releases.
    const maxVer = all.reduce(
      (max, r) => (compareVersions(r.version, max) > 0 ? r.version : max),
      '0.0.0'
    )
    const latest = getLatestChangelog()
    expect(latest).toBeDefined()
    expect(latest.version).toBe(maxVer)
    expect(latest.highlights.length).toBeGreaterThan(0)
    // Curated+generated merge must dedupe by version and stay sorted desc.
    const versions = all.map((r) => normalizeVersion(r.version))
    expect(new Set(versions).size).toBe(versions.length)
    for (let i = 1; i < all.length; i++) {
      expect(compareVersions(all[i - 1].version, all[i].version)).toBeGreaterThan(0)
    }

    const v18 = getChangelogForVersion('0.0.18')
    expect(v18).toBeDefined()
    expect(v18?.version).toBe('0.0.18')

    const vBetaWithV = getChangelogForVersion('v0.1.1')
    expect(vBetaWithV).toBeDefined()
    expect(vBetaWithV?.version).toBe('0.1.1')

    const unknown = getChangelogForVersion('99.99.99')
    expect(unknown).toBeNull()

    expect(all.length).toBeGreaterThanOrEqual(4)
    expect(all[0].version).toBe(maxVer)
  })

  it('registers "What\'s New in Pano" command in Spotlight', () => {
    const commands = electronCommands()
    const whatsNewCmd = commands.find((c) => c.id === 'pano.whatsNew.open')
    expect(whatsNewCmd).toBeDefined()
    expect(whatsNewCmd?.title).toContain("What's New")
    expect(whatsNewCmd?.keywords).toContain('changelog')
  })
})

describe('Release notes generator script logic', () => {
  it('correctly categorizes commits into structured release sections', () => {
    const sampleCommits = [
      {
        hash: '17f234e',
        subject: 'Add Devin CLI built-in tool, pane formal name resolution, and workspace drag-reorder',
        author: 'ModerIRAQ'
      },
      {
        hash: '57b09a2',
        subject: 'feat: add Antigravity CLI tool, refine terminal pane insets, and improve workspace delete confirmation',
        author: 'ModerIRAQ'
      },
      {
        hash: 'a35e448',
        subject: 'feat: refine agent visibility, title bar reveal, and workspace creation',
        author: 'ModerIRAQ'
      },
      {
        hash: '9a0c45c',
        subject: 'fix: pane focus regression on window resize',
        author: 'ModerIRAQ'
      },
      {
        hash: '1234567',
        subject: 'perf: optimize node-pty buffer throughput',
        author: 'ModerIRAQ'
      }
    ]

    const categorized = categorizeCommits(sampleCommits)
    expect(categorized.agents.items.length).toBeGreaterThanOrEqual(2)
    expect(categorized.agents.items.some((i) => i.raw.includes('Devin'))).toBe(true)
    expect(categorized.agents.items.some((i) => i.raw.includes('Antigravity'))).toBe(true)

    expect(categorized.fixes.items.length).toBeGreaterThanOrEqual(1)
    expect(categorized.system.items.length).toBeGreaterThanOrEqual(1)
  })

  it('formats clean Markdown release notes with compare links', () => {
    const categorized = {
      agents: {
        title: '🤖 AI Agents & Built-in Tools',
        items: [{ hash: '17f234e', text: 'Add Devin CLI tool', raw: 'Add Devin CLI tool', author: 'Moder' }]
      },
      features: { title: '🚀 Features & Capabilities', items: [] },
      ui: {
        title: '🎨 UI & Workspace Experience',
        items: [{ hash: 'a1b2c3d', text: 'Drag to reorder workspaces', raw: 'Drag to reorder', author: 'Moder' }]
      },
      fixes: { title: '🐛 Bug Fixes & Refinements', items: [] },
      system: { title: '⚙️ Performance & Internal Systems', items: [] }
    }

    const md = generateMarkdownNotes('0.0.19', 'v0.0.18', categorized)
    expect(md).toContain("## What's Changed in Pano v0.0.19")
    expect(md).toContain('### 🤖 AI Agents & Built-in Tools')
    expect(md).toContain('- Add Devin CLI tool (`17f234e`)')
    expect(md).toContain('### 🎨 UI & Workspace Experience')
    expect(md).toContain('https://github.com/ModerIRAQ/pano/compare/v0.0.18...v0.0.19')
  })
})

describe('First-run and update startup detection lifecycle', () => {
  it('simulates fresh install vs. updated version startup logic', () => {
    // Mock a simulated localStorage map
    const storage = new Map<string, string>()

    function handleStartup(currentVersion: string): { triggeredModal: boolean; lastSeenStored: string } {
      const STORAGE_KEY = 'pano.version.lastSeen'
      const lastSeen = storage.get(STORAGE_KEY)
      let triggeredModal = false

      if (!lastSeen) {
        // Fresh install: save baseline, do NOT show update modal
        storage.set(STORAGE_KEY, currentVersion)
        triggeredModal = false
      } else if (normalizeVersion(lastSeen) !== normalizeVersion(currentVersion)) {
        // Updated version started: show modal once and record current version
        triggeredModal = true
        storage.set(STORAGE_KEY, currentVersion)
      } else {
        // Same version re-launch: do not show
        triggeredModal = false
      }

      return {
        triggeredModal,
        lastSeenStored: storage.get(STORAGE_KEY) || ''
      }
    }

    // Step 1: Fresh install of v0.0.18
    const run1 = handleStartup('0.0.18')
    expect(run1.triggeredModal).toBe(false)
    expect(run1.lastSeenStored).toBe('0.0.18')

    // Step 2: Second launch of v0.0.18 (no update)
    const run2 = handleStartup('0.0.18')
    expect(run2.triggeredModal).toBe(false)
    expect(run2.lastSeenStored).toBe('0.0.18')

    // Step 3: Updated version v0.0.19 launches for the first time
    const run3 = handleStartup('0.0.19')
    expect(run3.triggeredModal).toBe(true) // SHOWS MODAL ONCE!
    expect(run3.lastSeenStored).toBe('0.0.19')

    // Step 4: Subsequent launch of v0.0.19
    const run4 = handleStartup('0.0.19')
    expect(run4.triggeredModal).toBe(false) // Does NOT show again!
    expect(run4.lastSeenStored).toBe('0.0.19')
  })
})

describe('What\'s New dialog resolution and release note generation', () => {
  it('never falls back to an older release when resolving an unknown installed version', () => {
    const unknown = resolveReleaseForDialog('0.2.99')
    expect(unknown.version).toBe('0.2.99')
    expect(unknown.highlights.length).toBeGreaterThan(0)

    const curated = resolveReleaseForDialog('v0.1.8')
    expect(curated.version).toBe('0.1.8')
    expect(curated.highlights.some((h) => h.title.includes('Remote Folder'))).toBe(true)
  })

  it('includes bug fixes in highlights for fix-only releases', () => {
    const categorized = categorizeCommits([
      {
        hash: '111aaaa',
        subject: 'fix(terminal): Preserve scrollback position — Keep tail visible across workspace switches',
        author: 'ModerIRAQ'
      }
    ])
    const entry = buildChangelogEntry('0.2.5', 'November 2026', categorized)
    expect(entry).not.toBeNull()
    expect(entry?.highlights.length).toBe(1)
    expect(entry?.highlights[0].title).toBe('Preserve scrollback position')
    expect(entry?.highlights[0].description).toBe('Keep tail visible across workspace switches')
    expect(entry?.tagline).toBe('Bug fixes and stability improvements.')
  })

  it('prioritizes user-facing commits over ci/docs/test commits and supports empty fallback', () => {
    const mixed = categorizeCommits([
      {
        hash: '222bbbb',
        subject: 'ci(discord): automate release changelog announcements',
        author: 'ModerIRAQ'
      },
      {
        hash: '333cccc',
        subject: 'feat(ui): Redesigned Settings inspector — Unclipped panels and theme-aware model picker',
        author: 'ModerIRAQ'
      }
    ])
    const mixedEntry = buildChangelogEntry('0.2.6', 'November 2026', mixed)
    expect(mixedEntry?.highlights).toHaveLength(1)
    expect(mixedEntry?.highlights[0].title).toBe('Redesigned Settings inspector')
    expect(mixedEntry?.tagline).not.toBe(mixedEntry?.highlights[0].title)

    const ciOnly = categorizeCommits([
      {
        hash: '444dddd',
        subject: 'ci(discord): automate release changelog announcements via webhook',
        author: 'ModerIRAQ'
      }
    ])
    const ciEntry = buildChangelogEntry('0.2.2', 'November 2026', ciOnly)
    expect(ciEntry?.highlights.length).toBe(1)
    expect(ciEntry?.highlights[0].title).toContain('Automate release changelog announcements')

    const empty = categorizeCommits([])
    expect(buildChangelogEntry('0.2.7', 'November 2026', empty)).toBeNull()
    const fallback = buildChangelogEntry('0.2.7', 'November 2026', empty, { fallbackIfEmpty: true })
    expect(fallback?.version).toBe('0.2.7')
    expect(fallback?.highlights.length).toBeGreaterThan(0)
  })
})
