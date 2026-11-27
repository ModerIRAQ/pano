/**
 * Unit tests for Discord release changelog embed formatting (`scripts/notify-discord.mjs`).
 */
import { describe, expect, it } from 'vitest'
import { buildDiscordPayload } from '../scripts/notify-discord.mjs'

describe('buildDiscordPayload', () => {
  it('builds a clean release embed with stripped top heading and metadata fields', () => {
    const payload = buildDiscordPayload({
      version: 'v0.2.2',
      notes: "## What's Changed in Pano v0.2.2\n\n### 🚀 Features\n- Added Discord release notes\n",
      repo: 'ModerIRAQ/pano',
      downloadUrl: 'https://pano.iqtp.top/download/Pano-Setup.exe',
      sha256: 'abc123def456'
    })

    expect(payload.username).toBe('Pano Releases')
    expect(payload.content).toBeUndefined()
    expect(payload.allowed_mentions).toBeUndefined()
    expect(payload.embeds).toHaveLength(1)

    const [embed] = payload.embeds
    expect(embed.title).toBe('Pano v0.2.2')
    expect(embed.url).toBe('https://github.com/ModerIRAQ/pano/releases/tag/v0.2.2')
    expect(embed.description).toBe('### 🚀 Features\n- Added Discord release notes')
    expect(embed.color).toBe(0x34d399)
    expect(embed.fields).toEqual([
      {
        name: 'Download (Windows x64)',
        value: '[Pano-Setup.exe](https://pano.iqtp.top/download/Pano-Setup.exe)',
        inline: true
      },
      {
        name: 'GitHub Release',
        value: '[v0.2.2](https://github.com/ModerIRAQ/pano/releases/tag/v0.2.2)',
        inline: true
      },
      {
        name: 'Website',
        value: '[pano.iqtp.top](https://pano.iqtp.top/)',
        inline: true
      },
      {
        name: 'SHA-256',
        value: '`abc123def456`',
        inline: false
      }
    ])
  })

  it('truncates long changelogs safely under Discord embed limits', () => {
    const longNotes = 'A'.repeat(5000)
    const payload = buildDiscordPayload({ version: '0.2.2', notes: longNotes })
    const desc = payload.embeds[0].description

    expect(desc.length).toBeLessThanOrEqual(3900)
    expect(desc).toContain('see full changelog on GitHub')
  })

  it('uses a fallback description when release notes are empty', () => {
    const payload = buildDiscordPayload({ version: '0.2.2', notes: "## What's Changed in Pano v0.2.2\n   \n" })
    expect(payload.embeds[0].description).toBe('New Pano release is now available.')
  })

  it('includes role mention and allowed_mentions only when roleId is provided', () => {
    const payload = buildDiscordPayload({
      version: '0.2.2',
      notes: '- Small fix',
      roleId: '1234567890'
    })
    expect(payload.content).toBe('<@&1234567890>')
    expect(payload.allowed_mentions).toEqual({ roles: ['1234567890'] })
  })
})
