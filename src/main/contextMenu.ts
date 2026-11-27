/**
 * The guest-browser context menu.
 *
 * A `<webview>` guest has no default right-click menu — Electron deliberately
 * leaves it to the app — so until this existed, right-clicking a page did
 * nothing at all. (The terminal's right-click was likewise hand-wired; that one
 * stays as it is.) This is the standard browser menu, minus the parts Pano has
 * no use for.
 *
 * The template builder is pure: the menu's shape is a function of the click
 * (`ContextMenuParams`) and a few facts about the pane, which makes the shape a
 * test instead of a click-through. The popup maps the resulting ids onto
 * Electron calls.
 */
import {
  BrowserWindow,
  Menu,
  clipboard,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import { Log } from './util/log'

export interface GuestMenuInput {
  canGoBack: boolean
  canGoForward: boolean
  isEditable: boolean
  editFlags: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canSelectAll: boolean
  }
  selectionText: string
  linkURL: string
  srcURL: string
  mediaType: string
  misspelledWord: string
  dictionarySuggestions: string[]
  dev: boolean
}

export interface GuestMenuItem {
  id: string
  label: string
  enabled: boolean
}

export type GuestMenuEntry = GuestMenuItem | { separator: true }

function truncated(text: string, max = 32): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** The menu shape for one right-click. Pure; see the header. */
export function buildGuestMenu(input: GuestMenuInput): GuestMenuEntry[] {
  const menu: GuestMenuEntry[] = []
  const push = (item: GuestMenuItem): void => {
    menu.push(item)
  }
  const separator = (): void => {
    const last = menu[menu.length - 1]
    if (menu.length > 0 && last && !('separator' in last)) menu.push({ separator: true })
  }

  if (input.misspelledWord) {
    for (const suggestion of input.dictionarySuggestions.slice(0, 5)) {
      push({ id: `spell:${suggestion}`, label: suggestion, enabled: true })
    }
    push({ id: 'spell-add', label: 'Add to dictionary', enabled: true })
    separator()
  }

  if (input.isEditable) {
    push({ id: 'undo', label: 'Undo', enabled: input.editFlags.canUndo })
    push({ id: 'redo', label: 'Redo', enabled: input.editFlags.canRedo })
    separator()
    push({ id: 'cut', label: 'Cut', enabled: input.editFlags.canCut })
    push({ id: 'copy', label: 'Copy', enabled: input.editFlags.canCopy })
    push({ id: 'paste', label: 'Paste', enabled: input.editFlags.canPaste })
    push({ id: 'select-all', label: 'Select all', enabled: input.editFlags.canSelectAll })
    separator()
  } else if (input.selectionText) {
    push({ id: 'copy', label: 'Copy', enabled: input.editFlags.canCopy })
    push({
      id: 'search-text',
      label: `Search the web for "${truncated(input.selectionText)}"`,
      enabled: true
    })
    separator()
  }

  if (input.linkURL) {
    push({ id: 'open-link-pane', label: 'Open link in a new pane', enabled: true })
    push({ id: 'open-link-external', label: 'Open link in the system browser', enabled: true })
    push({ id: 'copy-link', label: 'Copy link address', enabled: true })
    separator()
  }

  if (input.mediaType === 'image' && input.srcURL) {
    push({ id: 'save-image', label: 'Save image as…', enabled: true })
    separator()
  }

  push({ id: 'back', label: 'Back', enabled: input.canGoBack })
  push({ id: 'forward', label: 'Forward', enabled: input.canGoForward })
  push({ id: 'reload', label: 'Reload', enabled: true })

  if (input.dev) {
    separator()
    push({ id: 'inspect', label: 'Inspect element', enabled: true })
  }

  return menu
}

/** The same engine the address bar uses for a bare query. */
export function searchUrl(text: string): string {
  return `https://duckduckgo.com/?q=${encodeURIComponent(text.trim())}`
}

interface ActionContext {
  params: ContextMenuParams
  wc: WebContents
  openInNewPane(url: string): void
}

/**
 * Run one menu action against the guest.
 *
 * Edit commands call the `WebContents` methods directly rather than using menu
 * roles: roles target whatever is focused on Windows, which is the main window's
 * menu model, not the guest — a role-based Copy here would be a coin flip.
 */
function runGuestMenuAction(id: string, ctx: ActionContext): void {
  const { params, wc } = ctx
  if (wc.isDestroyed()) return
  if (id.startsWith('spell:')) {
    wc.replaceMisspelling(id.slice('spell:'.length))
    return
  }
  switch (id) {
    case 'spell-add':
      wc.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      break
    case 'undo':
      wc.undo()
      break
    case 'redo':
      wc.redo()
      break
    case 'cut':
      wc.cut()
      break
    case 'copy':
      wc.copy()
      break
    case 'paste':
      wc.paste()
      break
    case 'select-all':
      wc.selectAll()
      break
    case 'search-text':
      ctx.openInNewPane(searchUrl(params.selectionText))
      break
    case 'open-link-pane':
      ctx.openInNewPane(params.linkURL)
      break
    case 'open-link-external':
      if (/^https?:\/\//i.test(params.linkURL)) void shell.openExternal(params.linkURL)
      break
    case 'copy-link':
      clipboard.writeText(params.linkURL)
      break
    case 'save-image':
      wc.downloadURL(params.srcURL)
      break
    case 'back':
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
      break
    case 'forward':
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
      break
    case 'reload':
      wc.reload()
      break
    case 'inspect':
      wc.inspectElement(params.x, params.y)
      break
    default:
      Log.debug(`ContextMenu: unhandled action '${id}'`)
  }
}

export interface ShowGuestMenuOptions {
  params: ContextMenuParams
  wc: WebContents
  win: BrowserWindow | null
  dev: boolean
  openInNewPane(url: string): void
}

export function showGuestMenu(options: ShowGuestMenuOptions): void {
  const { params, wc, win, dev, openInNewPane } = options
  if (!wc || wc.isDestroyed()) return

  const entries = buildGuestMenu({
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
    isEditable: params.isEditable,
    editFlags: {
      canUndo: params.editFlags.canUndo,
      canRedo: params.editFlags.canRedo,
      canCut: params.editFlags.canCut,
      canCopy: params.editFlags.canCopy,
      canPaste: params.editFlags.canPaste,
      canSelectAll: params.editFlags.canSelectAll
    },
    selectionText: params.selectionText,
    linkURL: params.linkURL,
    srcURL: params.srcURL,
    mediaType: params.mediaType,
    misspelledWord: params.misspelledWord,
    dictionarySuggestions: params.dictionarySuggestions ?? [],
    dev
  })
  if (entries.length === 0) return

  const template: MenuItemConstructorOptions[] = entries.map((entry) => {
    if ('separator' in entry) return { type: 'separator' }
    return {
      id: entry.id,
      label: entry.label,
      enabled: entry.enabled,
      click: () => runGuestMenuAction(entry.id, { params, wc, openInNewPane })
    }
  })
  Menu.buildFromTemplate(template).popup({ window: win ?? undefined })
}
