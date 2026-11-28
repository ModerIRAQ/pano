/**
 * Changelog entries and version history for Pano.
 *
 * Provides structured release highlights for the "What's New" startup dialog,
 * Spotlight commands, Settings, and release documentation.
 */

import { GENERATED_RELEASES } from './changelog.generated'

export interface ChangelogItem {
  category: 'agents' | 'workspaces' | 'terminal' | 'ui' | 'fixes' | 'features' | 'system'
  title: string
  description?: string
  badge?: string
}

export interface ChangelogRelease {
  version: string
  date: string
  tagline: string
  highlights: {
    title: string
    description: string
    icon: 'bot' | 'layout' | 'terminal' | 'sparkles' | 'refresh' | 'shield'
  }[]
  sections: {
    title: string
    category: ChangelogItem['category']
    items: ChangelogItem[]
  }[]
}

/**
 * Hand-written release entries. These always win over generated entries for
 * the same version (see RELEASES merge below) — keep the newest release
 * curated for the best "What's New" copy.
 */
const CURATED_RELEASES: ChangelogRelease[] = [
  {
    version: '0.1.8',
    date: 'November 2026',
    tagline: "Remote folder browsing is reliable again — no more 'Channel open failure' after a few clicks.",
    highlights: [
      {
        title: 'Stable Remote Folder Browser',
        description: 'Browsing an SSH server now reuses one file-transfer channel instead of opening a new one per click.',
        icon: 'shield'
      },
      {
        title: 'Automatic Reconnect',
        description: 'If the browsing connection drops, Pano reconnects once on its own instead of staying stuck on an error.',
        icon: 'refresh'
      }
    ],
    sections: []
  },
  {
    version: '0.1.7',
    date: 'November 2026',
    tagline: "A calmer mint accent across the app and a cleaner, single-card What's New.",
    highlights: [
      {
        title: 'Softer Mint Accent',
        description: 'The Smoked Obsidian green is toned down everywhere — buttons, glows, status dots and launch cards.',
        icon: 'sparkles'
      },
      {
        title: "Simpler What's New",
        description: 'One compact card for the release you just installed, no version history to wade through.',
        icon: 'layout'
      },
      {
        title: 'Always-Current Release Notes',
        description: 'Release notes are now generated at build time, so this dialog never shows an older version.',
        icon: 'refresh'
      }
    ],
    sections: []
  },
  {
    version: '0.1.5',
    date: 'November 2026',
    tagline: 'Remote workspaces: open folders on SSH servers and WSL distros, with port forwarding straight into browser panes.',
    highlights: [
      {
        title: 'Remote SSH & WSL Workspaces',
        description: 'Open a folder on any SSH server or WSL distribution and work in it like a local workspace.',
        icon: 'layout'
      },
      {
        title: 'Guided Server Setup',
        description: 'Add servers with agent, key-file, or password auth — plus hosts imported from ~/.ssh/config.',
        icon: 'bot'
      },
      {
        title: 'One-Click Port Forwarding',
        description: 'Forward a remote port and open it in a browser pane directly from the workspace rail.',
        icon: 'sparkles'
      },
      {
        title: 'Smoother Workspace Switching',
        description: 'Hidden workspaces no longer resize terminals — CLI agents keep their scroll position.',
        icon: 'refresh'
      }
    ],
    sections: [
      {
        title: 'Remote Workspaces',
        category: 'workspaces',
        items: [
          {
            category: 'workspaces',
            title: 'SSH & WSL remote folders',
            description: 'Browse a remote filesystem over SFTP or inside a WSL distro and open it as a workspace whose terminals run on that machine.'
          },
          {
            category: 'workspaces',
            title: 'Server picker & add-server flow',
            description: 'Saved servers, ~/.ssh/config hosts, and WSL distros in one picker, with a required connection test and host-key trust flow.'
          },
          {
            category: 'workspaces',
            title: 'Port forwarding to browser panes',
            description: 'Tunnel remote ports through the SSH connection and open them as browser panes; forwards show as chips on the workspace row.'
          }
        ]
      },
      {
        title: 'UI & Workspace Experience',
        category: 'ui',
        items: [
          {
            category: 'ui',
            title: 'Single-line workspace rail rows',
            description: 'Long workspace names stay on one line; controls moved into the context menu.'
          },
          {
            category: 'ui',
            title: 'Mobile-responsive website',
            description: 'Hamburger navigation, RTL-safe Arabic typography, and wrapping fixes across all phone widths.'
          }
        ]
      },
      {
        title: 'Bug Fixes',
        category: 'fixes',
        items: [
          {
            category: 'fixes',
            title: 'Agent output no longer jumps to top on workspace switch',
            description: 'Hidden panes keep their real size, so switching back lands on the latest output instead of a redrawn top.'
          }
        ]
      }
    ]
  },
  {
    version: '0.1.1',
    date: 'November 2026',
    tagline: 'Beta 0.1 milestone: Devin CLI & Antigravity agents, Radial Agent Dial, 4 Glass Themes, and workspace drag-to-reorder.',
    highlights: [
      {
        title: 'Devin CLI Built-in Tool',
        description: 'First-class Cognition AI Devin CLI integration with bypass mode and official branding.',
        icon: 'bot'
      },
      {
        title: 'Workspace Drag-to-Reorder',
        description: 'Drag and reorder your workspaces directly in the left rail with instant persistence.',
        icon: 'layout'
      },
      {
        title: 'Formal Tool Naming',
        description: 'Pane title bars now display clean, formal tool names stripped of raw version noise.',
        icon: 'sparkles'
      },
      {
        title: 'Balanced Terminal Insets',
        description: 'Symmetrical left and right insets ensure terminal and CLI prompts breathe cleanly.',
        icon: 'terminal'
      }
    ],
    sections: [
      {
        title: 'AI Agents & Tools',
        category: 'agents',
        items: [
          {
            category: 'agents',
            title: 'Devin CLI First-Class Citizen',
            description: 'Integrated `devin --permission-mode bypass` with official green Cognition AI logo.'
          },
          {
            category: 'agents',
            title: 'Formal Tool Names in Pane Headers',
            description: 'Pane title bars show "Qoder CLI", "Antigravity", "Devin", and "Claude Code" without version clutter.'
          },
          {
            category: 'agents',
            title: 'Antigravity CLI Built-in Tool',
            description: 'Embedded Google DeepMind Antigravity CLI agent with custom icon and auto-seeding.'
          }
        ]
      },
      {
        title: 'Workspace & Navigation',
        category: 'workspaces',
        items: [
          {
            category: 'workspaces',
            title: 'Drag to Reorder Workspaces',
            description: 'Left rail workspaces can now be reordered via smooth drag-and-drop handles.'
          },
          {
            category: 'workspaces',
            title: 'Workspace Delete Confirmation',
            description: 'Clear, styled modal confirming workspace deletion to prevent accidental loss.'
          }
        ]
      },
      {
        title: 'Terminal & Aesthetics',
        category: 'terminal',
        items: [
          {
            category: 'terminal',
            title: 'Symmetrical Terminal Insets',
            description: 'Terminal text padding is equalized on left and right borders for balanced readability.'
          },
          {
            category: 'terminal',
            title: 'Glass Design System Refinements',
            description: 'Specular gradients and translucent tints polished across title bar and rail.'
          }
        ]
      },
      {
        title: 'Release & Updates',
        category: 'system',
        items: [
          {
            category: 'system',
            title: 'Automatic GitHub Release Changelogs',
            description: 'GitHub releases now contain categorized notes generated from git commits.'
          },
          {
            category: 'system',
            title: 'Post-Update "What\'s New" Dialog',
            description: 'Shows release highlights once upon starting an updated version of Pano.'
          }
        ]
      }
    ]
  },
  {
    version: '0.0.18',
    date: 'November 2026',
    tagline: 'Qoder CLI support and workspace focus management.',
    highlights: [
      {
        title: 'Qoder CLI Integration',
        description: 'Support for Qoder CLI with dedicated icon and command arguments.',
        icon: 'bot'
      },
      {
        title: 'Focus Stabilization',
        description: 'Smooth focus handling when closing panes and switching workspaces.',
        icon: 'layout'
      }
    ],
    sections: [
      {
        title: 'AI Agents & Tools',
        category: 'agents',
        items: [
          {
            category: 'agents',
            title: 'Qoder CLI Tool',
            description: 'Integrated Qoder CLI as top-tier agent with default auto-bypass.'
          }
        ]
      },
      {
        title: 'Workspaces',
        category: 'workspaces',
        items: [
          {
            category: 'workspaces',
            title: 'Workspace Focus Transitions',
            description: 'Ensured active pane remains focused across workspace switches.'
          }
        ]
      }
    ]
  },
  {
    version: '0.0.17',
    date: 'October 2026',
    tagline: 'PowerShell defaults with inline predictions and multi-threaded updates.',
    highlights: [
      {
        title: 'PowerShell with Inline Predictions',
        description: 'Default to modern pwsh with PSReadLine predictive IntelliSense.',
        icon: 'terminal'
      },
      {
        title: 'Parallel Chunked Updates',
        description: 'High-speed multi-threaded downloader with automatic retry and range support.',
        icon: 'refresh'
      }
    ],
    sections: [
      {
        title: 'Terminal & Performance',
        category: 'terminal',
        items: [
          {
            category: 'terminal',
            title: 'Modern pwsh Environment',
            description: 'Integrated inline prediction support for rapid command autocompletion.'
          },
          {
            category: 'system',
            title: 'Multi-threaded Chunked Updater',
            description: 'Downloads updates in 4 parallel streams with integrity verification.'
          }
        ]
      }
    ]
  },
  {
    version: '0.0.16',
    date: 'October 2026',
    tagline: 'Update cancellation and sleek progress indicators.',
    highlights: [
      {
        title: 'Update Cancellation Support',
        description: 'Easily cancel or hide downloads while updates proceed in the background.',
        icon: 'refresh'
      },
      {
        title: 'Compact Progress Capsule',
        description: 'Non-intrusive progress capsule at bottom right with phase feedback.',
        icon: 'sparkles'
      }
    ],
    sections: [
      {
        title: 'Updates & UI',
        category: 'system',
        items: [
          {
            category: 'system',
            title: 'Update Progress Capsule',
            description: 'Real-time progress reporting with cancel and hide controls.'
          }
        ]
      }
    ]
  }
]

/**
 * Release entries shown by the "What's New" dialog: hand-curated entries
 * merged with generated ones (changelog.generated.ts, rebuilt from git tags
 * on every release). Curated wins on version collision; result is sorted
 * semver-descending so index 0 is always the newest release.
 */
export const RELEASES: ChangelogRelease[] = (() => {
  const byVersion = new Map<string, ChangelogRelease>()
  for (const r of GENERATED_RELEASES) byVersion.set(normalizeVersion(r.version), r)
  for (const r of CURATED_RELEASES) byVersion.set(normalizeVersion(r.version), r)
  return [...byVersion.values()].sort((a, b) => compareVersions(b.version, a.version))
})()

/**
 * Normalizes version strings by removing 'v' prefix and trimming whitespace.
 */
export function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '')
}

/**
 * Retrieves the changelog release for a given version or the latest release if omitted.
 */
export function getChangelogForVersion(version?: string): ChangelogRelease | null {
  if (!version) return RELEASES[0] ?? null
  const target = normalizeVersion(version)
  return RELEASES.find((r) => normalizeVersion(r.version) === target) ?? null
}

/**
 * Returns the most recent release changelog.
 */
export function getLatestChangelog(): ChangelogRelease {
  return RELEASES[0]
}

/**
 * Resolves the release entry for the What's New dialog without falling back
 * to an older version's copy when the installed version is unindexed.
 */
export function resolveReleaseForDialog(version?: string): ChangelogRelease {
  const normalized = version ? normalizeVersion(version) : ''
  if (!normalized) return getLatestChangelog()
  const exact = getChangelogForVersion(normalized)
  if (exact) return exact
  return {
    version: normalized,
    date: '',
    tagline: 'Latest improvements and refinements installed.',
    highlights: [
      {
        title: 'Up to date',
        description: `You are running Pano v${normalized}.`,
        icon: 'sparkles'
      }
    ],
    sections: []
  }
}

/**
 * Returns all changelog releases in reverse chronological order.
 */
export function getAllChangelogs(): ChangelogRelease[] {
  return RELEASES
}

/**
 * Compares two semver strings (returns > 0 if a > b, < 0 if a < b, 0 if equal).
 */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a).split('.').map(Number)
  const pb = normalizeVersion(b).split('.').map(Number)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0
    const nb = pb[i] ?? 0
    if (na > nb) return 1
    if (na < nb) return -1
  }
  return 0
}
