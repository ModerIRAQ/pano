/**
 * Guest-browser context menu shape.
 *
 * The menu is a function of the click, and the cases that matter are the ones
 * that made right-clicking feel dead before: a link, a selection, a misspelled
 * word in a form, an image, and the plain-page case that should still offer
 * navigation. The builder is pure, so each of those is a test instead of a
 * manual right-click.
 */
import { describe, expect, it } from 'vitest'
import { buildGuestMenu, searchUrl, type GuestMenuEntry, type GuestMenuInput } from '../src/main/contextMenu'

const base: GuestMenuInput = {
  canGoBack: false,
  canGoForward: false,
  isEditable: false,
  editFlags: {
    canUndo: false,
    canRedo: false,
    canCut: false,
    canCopy: true,
    canPaste: false,
    canSelectAll: true
  },
  selectionText: '',
  linkURL: '',
  srcURL: '',
  mediaType: '',
  misspelledWord: '',
  dictionarySuggestions: [],
  dev: false
}

const ids = (menu: GuestMenuEntry[]): string[] =>
  menu.filter((entry): entry is Exclude<GuestMenuEntry, { separator: true }> => !('separator' in entry)).map((entry) => entry.id)

const labels = (menu: GuestMenuEntry[]): string[] =>
  menu.filter((entry): entry is Exclude<GuestMenuEntry, { separator: true }> => !('separator' in entry)).map((entry) => entry.label)

describe('buildGuestMenu', () => {
  it('a plain page still gets navigation', () => {
    const menu = buildGuestMenu(base)
    expect(ids(menu)).toEqual(['back', 'forward', 'reload'])
    expect(menu.filter((entry) => 'separator' in entry)).toHaveLength(0)
  })

  it('a link gets the link actions, in order', () => {
    const menu = buildGuestMenu({ ...base, linkURL: 'https://example.com' })
    expect(ids(menu)).toEqual(['open-link-pane', 'open-link-external', 'copy-link', 'back', 'forward', 'reload'])
  })

  it('a selection that is not editable gets Copy and Search', () => {
    const menu = buildGuestMenu({ ...base, selectionText: 'how do magnets work' })
    expect(ids(menu).slice(0, 2)).toEqual(['copy', 'search-text'])
    expect(labels(menu)[1]).toBe('Search the web for "how do magnets work"')
  })

  it('truncates a long selection in the label', () => {
    const menu = buildGuestMenu({ ...base, selectionText: 'x'.repeat(120) })
    const label = labels(menu).find((text) => text.startsWith('Search')) ?? ''
    expect(label.length).toBeLessThan(60)
    expect(label.endsWith('…"')).toBe(true)
  })

  it('an editable field gets the edit block and no duplicate Copy', () => {
    const menu = buildGuestMenu({ ...base, isEditable: true, editFlags: { ...base.editFlags, canCut: true, canPaste: true, canUndo: true } })
    expect(ids(menu).slice(0, 6)).toEqual(['undo', 'redo', 'cut', 'copy', 'paste', 'select-all'])
    expect(ids(menu).filter((id) => id === 'copy')).toHaveLength(1)
  })

  it('a misspelled word puts suggestions first, then Add to dictionary', () => {
    const menu = buildGuestMenu({
      ...base,
      isEditable: true,
      misspelledWord: 'recieve',
      dictionarySuggestions: ['receive', 'relieve', 'reprieve', 'deceive', 'perceive', 'extra']
    })
    expect(ids(menu).slice(0, 6)).toEqual([
      'spell:receive',
      'spell:relieve',
      'spell:reprieve',
      'spell:deceive',
      'spell:perceive',
      'spell-add'
    ])
    // At most five suggestions; the sixth is dropped.
    expect(ids(menu)).not.toContain('spell:extra')
  })

  it('an image gets Save image as…', () => {
    const menu = buildGuestMenu({ ...base, mediaType: 'image', srcURL: 'https://example.com/a.png' })
    expect(ids(menu)[0]).toBe('save-image')
  })

  it('navigation enables exactly what history allows', () => {
    const menu = buildGuestMenu({ ...base, canGoBack: true, canGoForward: false })
    const back = menu.find((entry) => !('separator' in entry) && entry.id === 'back')
    const forward = menu.find((entry) => !('separator' in entry) && entry.id === 'forward')
    expect(back && !('separator' in back) && back.enabled).toBe(true)
    expect(forward && !('separator' in forward) && forward.enabled).toBe(false)
  })

  it('Inspect element is dev-only', () => {
    expect(ids(buildGuestMenu(base))).not.toContain('inspect')
    expect(ids(buildGuestMenu({ ...base, dev: true }))).toContain('inspect')
  })

  it('never emits two separators in a row', () => {
    const menu = buildGuestMenu({
      ...base,
      misspelledWord: 'wurd',
      dictionarySuggestions: ['word'],
      linkURL: 'https://example.com',
      mediaType: 'image',
      srcURL: 'https://example.com/a.png',
      dev: true
    })
    let previousWasSeparator = true
    for (const entry of menu) {
      const isSeparator = 'separator' in entry
      expect(isSeparator && previousWasSeparator).toBe(false)
      previousWasSeparator = isSeparator
    }
  })
})

describe('searchUrl', () => {
  it('matches the address bar engine and encodes the query', () => {
    expect(searchUrl('a b&c')).toBe('https://duckduckgo.com/?q=a%20b%26c')
  })
})
