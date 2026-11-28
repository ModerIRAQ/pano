/**
 * Generates release notes from git commits between the previous tag and HEAD.
 * Used by GitHub Actions release workflow and local builds.
 */
import { execSync } from 'node:child_process'
import { writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

function run(cmd) {
  try {
    return execSync(cmd, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

export function getPreviousTag(currentVersion) {
  const currentTag = currentVersion ? `v${currentVersion.replace(/^v/, '')}` : null

  // 1. Try git describe on HEAD (or HEAD^) as it strictly follows commit ancestry
  let tag = run('git describe --tags --abbrev=0')
  if (tag === currentTag) {
    tag = run('git describe --tags --abbrev=0 HEAD^')
  }
  if (tag && tag !== currentTag) {
    return tag
  }

  // 2. Fallback: match tags in the current or 0.x version series, sorted by commit date
  const prefix =
    currentVersion && (currentVersion.startsWith('0.1.') || currentVersion.startsWith('0.0.'))
      ? 'v0.*'
      : 'v*'
  const allTags = run(`git tag --list "${prefix}" --sort=-creatordate`)
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean)

  for (const t of allTags) {
    if (t !== currentTag) {
      return t
    }
  }
  return null
}

export function parseCommits(fromTag) {
  return parseCommitRange(fromTag ? `${fromTag}..HEAD` : 'HEAD')
}

export function parseCommitRange(range) {
  const log = run(`git log ${range} --pretty=format:"%h%x09%s%x09%an"`)
  if (!log) return []

  const lines = log.split('\n').filter(Boolean)
  const commits = []

  for (const line of lines) {
    const parts = line.split('\t')
    if (parts.length < 2) continue
    const hash = parts[0].trim()
    const subject = parts[1].trim()
    const author = parts[2]?.trim() || ''

    // Skip automated/noisy commits if needed
    if (subject.startsWith('Merge ') || subject.startsWith('chore(release):')) {
      continue
    }

    commits.push({ hash, subject, author })
  }
  return commits
}

export function categorizeCommits(commits) {
  const categories = {
    agents: { title: '🤖 AI Agents & Built-in Tools', items: [] },
    features: { title: '🚀 Features & Capabilities', items: [] },
    ui: { title: '🎨 UI & Workspace Experience', items: [] },
    fixes: { title: '🐛 Bug Fixes & Refinements', items: [] },
    system: { title: '⚙️ Performance & Internal Systems', items: [] }
  }

  for (const { hash, subject, author } of commits) {
    const lower = subject.toLowerCase()

    // Clean subject for display
    let clean = subject
      .replace(/^(feat|fix|perf|refactor|docs|style|test|chore|ci)(\([^)]+\))?:\s*/i, '')
      .trim()
    if (clean.length > 0) {
      clean = clean[0].toUpperCase() + clean.slice(1)
    }

    const item = { hash, text: clean, raw: subject, author }

    if (
      lower.includes('devin') ||
      lower.includes('antigravity') ||
      lower.includes('claude') ||
      lower.includes('qoder') ||
      lower.includes('agent') ||
      lower.includes('ai provider') ||
      lower.includes('ai service')
    ) {
      categories.agents.items.push(item)
    } else if (
      lower.startsWith('fix') ||
      lower.includes('fix(') ||
      lower.includes('bug') ||
      lower.includes('crash') ||
      lower.includes('error') ||
      lower.includes('regression')
    ) {
      categories.fixes.items.push(item)
    } else if (
      lower.includes('rail') ||
      lower.includes('pane') ||
      lower.includes('workspace') ||
      lower.includes('drag') ||
      lower.includes('glass') ||
      lower.includes('title bar') ||
      lower.includes('padding') ||
      lower.includes('inset') ||
      lower.includes('carousel') ||
      lower.includes('spotlight') ||
      lower.includes('capsule')
    ) {
      categories.ui.items.push(item)
    } else if (lower.startsWith('feat') || lower.startsWith('add ')) {
      categories.features.items.push(item)
    } else {
      categories.system.items.push(item)
    }
  }

  return categories
}

export function generateMarkdownNotes(version, prevTag, categorized) {
  const ver = version ? version.replace(/^v/, '') : 'Next'
  const sections = []

  sections.push(`## What's Changed in Pano v${ver}\n`)

  let hasItems = false
  for (const key of ['agents', 'features', 'ui', 'fixes', 'system']) {
    const cat = categorized[key]
    if (cat.items.length > 0) {
      hasItems = true
      sections.push(`### ${cat.title}`)
      for (const item of cat.items) {
        sections.push(`- ${item.text} (\`${item.hash}\`)`)
      }
      sections.push('')
    }
  }

  if (!hasItems) {
    sections.push('### Highlights')
    sections.push('- General performance improvements and system refinements.\n')
  }

  if (prevTag) {
    sections.push(`**Full Changelog**: https://github.com/ModerIRAQ/pano/compare/${prevTag}...v${ver}`)
  }

  return sections.join('\n').trim() + '\n'
}

export function generateReleaseNotes(version) {
  const pkgPath = resolve(root, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const targetVer = version || process.env.VERSION || pkg.version

  const prevTag = getPreviousTag(targetVer)
  console.log(`Generating release notes for v${targetVer} (previous tag: ${prevTag || 'none'})...`)

  const commits = parseCommits(prevTag)
  console.log(`Found ${commits.length} commits since ${prevTag || 'repo start'}.`)

  const categorized = categorizeCommits(commits)
  const markdown = generateMarkdownNotes(targetVer, prevTag, categorized)

  // 1. Write release-notes.md at root
  const outPath = resolve(root, 'release-notes.md')
  writeFileSync(outPath, markdown, 'utf8')
  console.log(`Wrote ${outPath}`)

  // 2. Write to dist/ if dist exists or create it
  const distDir = resolve(root, 'dist')
  mkdirSync(distDir, { recursive: true })
  writeFileSync(resolve(distDir, 'release-notes.md'), markdown, 'utf8')

  // 3. Update top-level CHANGELOG.md if appropriate
  const changelogPath = resolve(root, 'CHANGELOG.md')
  let existingChangelog = ''
  if (existsSync(changelogPath)) {
    existingChangelog = readFileSync(changelogPath, 'utf8')
  }

  const dateStr = new Date().toISOString().split('T')[0]
  const changelogEntry = `# Changelog\n\n## [${targetVer}] - ${dateStr}\n\n` + markdown.replace(/^##[^\n]+\n+/, '')

  let updatedChangelog = ''
  if (existingChangelog.includes('# Changelog')) {
    // Check if this version header already exists
    if (!existingChangelog.includes(`## [${targetVer}]`)) {
      updatedChangelog = existingChangelog.replace(
        '# Changelog\n\n',
        `# Changelog\n\n## [${targetVer}] - ${dateStr}\n\n` + markdown.replace(/^##[^\n]+\n+/, '') + '\n\n'
      )
    } else {
      updatedChangelog = existingChangelog
    }
  } else {
    updatedChangelog = changelogEntry
  }

  writeFileSync(changelogPath, updatedChangelog, 'utf8')
  console.log(`Updated ${changelogPath}`)

  // 4. Regenerate the in-app "What's New" entries (src/shared/changelog.generated.ts)
  generateChangelogTs(targetVer, prevTag)

  return { targetVer, prevTag, markdown, categorized }
}

// ---------------------------------------------------------------------------
// In-app changelog generation
//
// The What's New dialog ships inside the bundle and reads structured entries
// from src/shared/changelog.ts. That file is hand-curated and routinely lags
// the release, which previously made the dialog fall back to stale content.
// We therefore regenerate changelog.generated.ts from git history on every
// release build: one entry for the release being cut plus one per historical
// tag pair. Curated entries in changelog.ts always win on version collision.
// ---------------------------------------------------------------------------

const GENERATED_CHANGELOG_PATH = 'src/shared/changelog.generated.ts'
// The dialog only shows the installed release, so one entry is enough.
const MAX_GENERATED_RELEASES = 1
const MAX_SECTION_ITEMS = 10
const MAX_HIGHLIGHTS = 4

const CATEGORY_META = {
  agents: { title: 'AI Agents & Tools', category: 'agents', icon: 'bot' },
  features: { title: 'Features & Capabilities', category: 'features', icon: 'sparkles' },
  ui: { title: 'UI & Workspace Experience', category: 'ui', icon: 'layout' },
  fixes: { title: 'Bug Fixes & Refinements', category: 'fixes', icon: 'shield' },
  system: { title: 'Performance & Internal Systems', category: 'system', icon: 'refresh' }
}

function compareVersionTags(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(Number)
  const pb = b.replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0
    const nb = pb[i] ?? 0
    if (na !== nb) return na - nb
  }
  return 0
}

function formatReleaseDate(isoDate) {
  const d = new Date(isoDate)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function truncate(text, max) {
  if (text.length <= max) return text
  const sliced = text.slice(0, max - 1)
  const lastSpace = sliced.lastIndexOf(' ')
  if (lastSpace > Math.floor(max * 0.6)) {
    return `${sliced.slice(0, lastSpace).trimEnd()}…`
  }
  return `${sliced.trimEnd()}…`
}

function isInternalOnlyCommit(raw) {
  return /^(ci|test|docs|chore|build|style)(\([^)]+\))?:/i.test(String(raw ?? '').trim())
}

function splitHighlight(text) {
  const clean = String(text ?? '').trim()
  const emDash = clean.indexOf(' — ')
  const hyphen = clean.indexOf(' - ')
  const sepIdx = emDash !== -1 ? emDash : hyphen
  if (sepIdx > 0) {
    const title = clean.slice(0, sepIdx).trim()
    const description = clean.slice(sepIdx + 3).trim()
    if (title && description) {
      return {
        title: truncate(title, 56),
        description: truncate(description, 120)
      }
    }
  }
  return {
    title: truncate(clean, 64),
    description: ''
  }
}

const CATEGORY_SUMMARY_LABELS = {
  features: 'new features',
  agents: 'AI agents & tools',
  ui: 'UI & workspace polish',
  fixes: 'bug fixes',
  system: 'performance & reliability'
}

function buildTagline(categorized, totalItems) {
  if (totalItems === 0) return 'Maintenance update and stability improvements.'
  const active = ['features', 'agents', 'ui', 'fixes', 'system'].filter(
    (key) => categorized[key].items.length > 0
  )
  if (active.length === 1) {
    const only = active[0]
    if (only === 'fixes') return 'Bug fixes and stability improvements.'
    if (only === 'system') return 'Performance and reliability improvements.'
    const label = CATEGORY_SUMMARY_LABELS[only]
    return `${label[0].toUpperCase()}${label.slice(1)} in this release.`
  }
  const labels = active.map((key) => CATEGORY_SUMMARY_LABELS[key])
  if (labels.length === 2) {
    const first = `${labels[0][0].toUpperCase()}${labels[0].slice(1)}`
    return `${first} and ${labels[1]} in this release.`
  }
  const first = `${labels[0][0].toUpperCase()}${labels[0].slice(1)}`
  return `${first}, ${labels[1]}, and ${labels[2]} in this release.`
}

export function buildChangelogEntry(version, dateStr, categorized, options = {}) {
  const sections = []
  let totalItems = 0

  for (const key of ['agents', 'features', 'ui', 'fixes', 'system']) {
    const meta = CATEGORY_META[key]
    const items = categorized[key].items
    totalItems += items.length
    if (items.length === 0) continue

    sections.push({
      title: meta.title,
      category: meta.category,
      items: items.slice(0, MAX_SECTION_ITEMS).map((item) => ({
        category: meta.category,
        title: truncate(item.text, 110)
      }))
    })
  }

  if (totalItems === 0) {
    if (options.fallbackIfEmpty) {
      return {
        version,
        date: dateStr,
        tagline: 'Maintenance update and stability improvements.',
        highlights: [
          {
            title: 'Maintenance & Reliability',
            description: 'Under-the-hood refinements for this release.',
            icon: 'refresh'
          }
        ],
        sections: []
      }
    }
    return null
  }

  const userPool = []
  const fallbackPool = []
  for (const key of ['features', 'agents', 'ui', 'fixes', 'system']) {
    const meta = CATEGORY_META[key]
    for (const item of categorized[key].items) {
      const entry = { item, icon: meta.icon }
      if (isInternalOnlyCommit(item.raw)) {
        fallbackPool.push(entry)
      } else {
        userPool.push(entry)
      }
    }
  }

  const chosen = userPool.length > 0 ? userPool : fallbackPool
  const highlights = chosen.slice(0, MAX_HIGHLIGHTS).map(({ item, icon }) => {
    const { title, description } = splitHighlight(item.text)
    return { title, description, icon }
  })

  const tagline = buildTagline(categorized, totalItems)
  return { version, date: dateStr, tagline, highlights, sections }
}

export function generateChangelogTs(targetVer, prevTag) {
  // Collect release ranges: the release being cut, then consecutive tag pairs.
  const ranges = []
  const today = formatReleaseDate(new Date().toISOString())
  ranges.push({
    version: targetVer,
    range: prevTag ? `${prevTag}..HEAD` : 'HEAD',
    date: today,
    isCurrent: true
  })

  // Limit history to the same version series as the release being cut so a
  // stale pre-beta tag (e.g. v1.0.7) can never outrank the current series.
  const seriesPrefix = /^0\./.test(targetVer) ? 'v0.*' : 'v*'
  const tags = run(`git tag --list "${seriesPrefix}"`)
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .sort(compareVersionTags)
    .reverse()

  for (let i = 0; i + 1 < tags.length && ranges.length < MAX_GENERATED_RELEASES; i++) {
    const newer = tags[i]
    const older = tags[i + 1]
    if (newer === `v${targetVer}`) continue
    const tagDate = formatReleaseDate(run(`git log -1 --format=%cs ${newer}`))
    ranges.push({
      version: newer.replace(/^v/, ''),
      range: `${older}..${newer}`,
      date: tagDate,
      isCurrent: false
    })
  }

  const entries = []
  for (const { version, range, date, isCurrent } of ranges) {
    const commits = parseCommitRange(range)
    const entry = buildChangelogEntry(version, date, categorizeCommits(commits), {
      fallbackIfEmpty: isCurrent
    })
    if (entry) entries.push(entry)
  }

  const out =
    `/**\n` +
    ` * AUTO-GENERATED by scripts/generate-release-notes.mjs — do not edit by hand.\n` +
    ` *\n` +
    ` * Rebuilt from git tag history during every release run and baked into the\n` +
    ` * shipped bundle so the "What's New" dialog always knows the current\n` +
    ` * release. Hand-written entries in changelog.ts override these on\n` +
    ` * version collision. Regenerate locally with:\n` +
    ` *   node scripts/generate-release-notes.mjs <version>\n` +
    ` */\n` +
    `import type { ChangelogRelease } from './changelog'\n\n` +
    `export const GENERATED_RELEASES: ChangelogRelease[] = ` +
    JSON.stringify(entries, null, 2) +
    `\n`

  const outPath = resolve(root, GENERATED_CHANGELOG_PATH)
  writeFileSync(outPath, out, 'utf8')
  console.log(`Wrote ${outPath} (${entries.length} generated release entries)`)
}

// Direct execution
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const ver = process.argv[2]
  generateReleaseNotes(ver)
}
