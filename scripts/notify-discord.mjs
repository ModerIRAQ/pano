/**
 * Posts Pano release changelog announcements to a Discord webhook.
 * Used by `.github/workflows/build-release.yml` after uploading release assets.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

const DEFAULT_REPO = 'ModerIRAQ/pano'
const DEFAULT_DOWNLOAD_URL = 'https://pano.iqtp.top/download/Pano-Setup.exe'
const MAX_DESCRIPTION_LEN = 3900
const TRUNCATION_SUFFIX = '\n\n… *(see full changelog on GitHub)*'
const EMBED_COLOR = 0x34d399

/**
 * Strip redundant top heading from `release-notes.md` and clamp under Discord's
 * 4,096-character embed description limit.
 */
function formatNotes(notes) {
  const cleaned = String(notes ?? '')
    .replace(/^##\s+What's Changed[^\r\n]*[\r\n]*/i, '')
    .trim()

  if (!cleaned) return 'New Pano release is now available.'
  if (cleaned.length <= MAX_DESCRIPTION_LEN) return cleaned

  const maxBody = MAX_DESCRIPTION_LEN - TRUNCATION_SUFFIX.length
  return cleaned.slice(0, maxBody).trimEnd() + TRUNCATION_SUFFIX
}

/**
 * Build a Discord webhook JSON payload for a Pano release announcement.
 */
export function buildDiscordPayload({
  version,
  notes = '',
  repo = DEFAULT_REPO,
  downloadUrl = DEFAULT_DOWNLOAD_URL,
  sha256 = '',
  roleId = ''
}) {
  const ver = String(version ?? '').trim().replace(/^v/i, '') || 'Next'
  const releaseUrl = `https://github.com/${repo}/releases/tag/v${ver}`
  const fields = [
    { name: 'Download (Windows x64)', value: `[Pano-Setup.exe](${downloadUrl})`, inline: true },
    { name: 'GitHub Release', value: `[v${ver}](${releaseUrl})`, inline: true },
    { name: 'Website', value: '[pano.iqtp.top](https://pano.iqtp.top/)', inline: true }
  ]

  const cleanSha = String(sha256 ?? '').trim()
  if (cleanSha) {
    fields.push({ name: 'SHA-256', value: `\`${cleanSha}\``, inline: false })
  }

  const payload = {
    username: 'Pano Releases',
    embeds: [
      {
        title: `Pano v${ver}`,
        url: releaseUrl,
        description: formatNotes(notes),
        color: EMBED_COLOR,
        fields,
        footer: { text: 'Pano Releases • Open Source on GitHub' },
        timestamp: new Date().toISOString()
      }
    ]
  }

  const cleanRole = String(roleId ?? '').trim()
  if (cleanRole) {
    payload.content = `<@&${cleanRole}>`
    payload.allowed_mentions = { roles: [cleanRole] }
  }

  return payload
}

/**
 * Read local release metadata and POST the embed to Discord.
 */
export async function notifyDiscord() {
  const webhookUrl = (process.env.DISCORD_WEBHOOK_URL ?? '').trim()
  if (!webhookUrl) {
    console.log('[discord] DISCORD_WEBHOOK_URL not set; skipping.')
    return
  }

  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  const version = (process.env.VERSION ?? pkg.version ?? '').trim().replace(/^v/i, '')
  const repo = (process.env.REPO ?? DEFAULT_REPO).trim() || DEFAULT_REPO

  const notesPath = resolve(root, process.env.RELEASE_NOTES_PATH || 'release-notes.md')
  const notes = existsSync(notesPath) ? readFileSync(notesPath, 'utf8') : ''

  let sha256 = ''
  let downloadUrl = DEFAULT_DOWNLOAD_URL
  const manifestPath = resolve(root, process.env.UPDATE_MANIFEST_PATH || 'update-manifest.json')
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (typeof manifest.sha256 === 'string') sha256 = manifest.sha256
      if (typeof manifest.downloadUrl === 'string' && manifest.downloadUrl.trim()) {
        downloadUrl = manifest.downloadUrl.trim()
      }
    } catch {
      /* optional metadata; fall back to defaults */
    }
  }

  const payload = buildDiscordPayload({
    version,
    notes,
    repo,
    downloadUrl,
    sha256,
    roleId: process.env.DISCORD_ROLE_ID ?? ''
  })

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Discord webhook HTTP ${res.status}: ${body || res.statusText}`)
  }

  console.log(`[discord] Posted release announcement for Pano v${version}.`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await notifyDiscord()
}
