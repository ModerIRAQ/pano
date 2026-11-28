/**
 * Settings UI structure & anti-cutoff regression guards.
 *
 * Ensures the Tools & Agents and AI split-editor panes never re-introduce the
 * `.scroll-fade` vertical mask or fixed-height overflow clipping that cut off
 * the top header/button shadows and floating model menus.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')
const settingsCss = readFileSync(join(ROOT, 'src/renderer/styles/settings.css'), 'utf8')
const toolsTsx = readFileSync(join(ROOT, 'src/renderer/settings/sections/tools.tsx'), 'utf8')
const aiTsx = readFileSync(join(ROOT, 'src/renderer/settings/sections/ai.tsx'), 'utf8')

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  return match?.[1] ?? ''
}

describe('Settings AI & Tools UI', () => {
  it('does not mask or clip .stg-editor in tools.tsx or ai.tsx', () => {
    expect(toolsTsx).not.toContain('stg-editor scroll-fade')
    expect(aiTsx).not.toContain('stg-editor scroll-fade')
    expect(aiTsx).not.toContain('stg-model-list scroll-fade')

    const editorRule = ruleBody(settingsCss, '.stg-editor')
    expect(editorRule).toContain('overflow: visible')
    expect(editorRule).not.toContain('max-height: 430px')
  })

  it('keeps .stg-panel unclipped so floating pickers and focus rings never truncate', () => {
    const panelRule = ruleBody(settingsCss, '.stg-panel')
    expect(panelRule).toContain('overflow: visible')
  })

  it('themes .stg-model-menu with surface tokens instead of a hardcoded dark rgb fill', () => {
    const menuRule = ruleBody(settingsCss, '.stg-model-menu')
    expect(menuRule).toContain('var(--surface-flyout)')
    expect(menuRule).not.toContain('rgb(16 20 38')
  })

  it('preserves tool run validation and AI provider/model accessibility hooks', () => {
    expect(toolsTsx).toContain('validateTool(selectedTool)')
    expect(toolsTsx).toContain('disabled={toolProblem !== null}')
    expect(toolsTsx).toContain('Run tool')
    expect(toolsTsx).toContain('stg-list-search')

    expect(aiTsx).toContain('id="stg-model-filter"')
    expect(aiTsx).toContain('aria-label="API key"')
    expect(aiTsx).toContain('stg-editor-hero')
  })
})
