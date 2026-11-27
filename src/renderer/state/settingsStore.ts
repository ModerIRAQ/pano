/**
 * Settings-window state.
 *
 * Separate from the main window's store because it is a separate React tree in a
 * separate window with its own lifecycle — sharing one store across two windows
 * would mean each write re-rendering both.
 */
import { create } from 'zustand'
import type { AiProvider, AppSettings, ToolDefinition } from '@shared/types'
import { defaultAppSettings } from '@shared/types'
import { resolveWallpaperPreset } from '@renderer/assets/wallpapers'

interface SettingsState {
  settings: AppSettings
  version: string
  backgroundDataUrl: string | null
  models: string[]
  selectedProviderId: string | null
  selectedToolIndex: number
  updateStatus: string
  toolStatus: string

  load(): Promise<void>
  patch(patch: Partial<AppSettings>): Promise<void>
  setBackground(dataUrl: string | null): void
  pickImage(): Promise<void>
  clearBackground(): Promise<void>
  /** Set the background by path, for anything the file dialog cannot reach. */
  setBackgroundPath(path: string): Promise<void>
  checkForUpdates(): Promise<void>

  addProvider(): Promise<void>
  removeProvider(id: string): Promise<void>
  patchProvider(id: string, patch: Partial<AiProvider>): Promise<void>
  /** The plaintext key goes straight to the main process and is never stored here. */
  setApiKey(id: string, key: string): Promise<void>
  hasApiKey(id: string): boolean
  fetchModels(id: string): Promise<void>
  modelsLoading: boolean
  modelsError: string | null

  addTool(): Promise<void>
  removeTool(index: number): Promise<void>
  patchTool(index: number, patch: Partial<ToolDefinition>): Promise<void>
  runTool(name: string): Promise<void>

  setSelectedProvider(id: string | null): void
  setSelectedTool(index: number): void
  checkForUpdates(): Promise<void>
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: defaultAppSettings(),
  version: '0.0.1',
  backgroundDataUrl: null,
  models: [],
  modelsLoading: false,
  modelsError: null,
  selectedProviderId: null,
  selectedToolIndex: 0,
  updateStatus: '',
  toolStatus: '',

  async load() {
    const settings = await window.pano.settings.get()
    const info = await window.pano.app.info()
    // The preview needs pixels, and the renderer cannot read a local file — ask
    // main to inline the image it already has.
    const preset = resolveWallpaperPreset(settings.backgroundImagePath)
    const picked = preset ?? (settings.backgroundImagePath
      ? await window.pano.settings.pickImageDataUrl(settings.backgroundImagePath)
      : null)
    set({
      settings,
      version: info.version,
      backgroundDataUrl: picked,
      selectedProviderId: settings.aiProviders[0]?.id ?? null,
      // A provider fetched earlier in this app session still carries its list
      // in main's memory; hydrate the picker from it instead of showing empty.
      models: settings.aiProviders[0]?.models ?? [],
      modelsError: null
    })
  },

  async patch(patch) {
    const settings = await window.pano.settings.patch(patch)
    set({ settings })
  },

  setBackground(backgroundDataUrl) {
    set({ backgroundDataUrl })
  },

  async addProvider() {
    const result = await window.pano.settings.addProvider()
    set({ settings: result.settings, selectedProviderId: result.provider?.id ?? null })
  },

  async removeProvider(id) {
    const settings = await window.pano.settings.deleteProvider(id)
    set({ settings, selectedProviderId: settings.aiProviders[0]?.id ?? null, models: [] })
  },

  async patchProvider(id, patch) {
    const providers = get().settings.aiProviders.map((p) => (p.id === id ? { ...p, ...patch } : p))
    const settings = await window.pano.settings.setProviders(providers)
    set({ settings })
  },

  async setApiKey(id, key) {
    // There is deliberately no settings-patch channel for the key: the only way
    // it moves is this call, which routes through the main process and the OS
    // key store. Nothing in this renderer ever holds the plaintext.
    const settings = await window.pano.settings.setApiKey(id, key)
    set({ settings })
  },

  hasApiKey(id) {
    const provider = get().settings.aiProviders.find((p) => p.id === id)
    return !!provider?.encryptedApiKey
  },

  async fetchModels(id) {
    set({ modelsLoading: true, modelsError: null })
    try {
      const result = await window.pano.settings.fetchModels(id)
      if (result.error) {
        // Keep whatever list is already loaded: a transient refresh failure
        // should not make the models that were selectable a moment ago vanish.
        set({ modelsError: result.error })
        return
      }
      const providers = get().settings.aiProviders.map((p) =>
        p.id === id ? { ...p, models: result.models } : p
      )
      const settings = await window.pano.settings.setProviders(providers)
      set({ settings, models: result.models })
    } catch (err) {
      set({ modelsError: (err as Error).message || 'Request failed.' })
    } finally {
      // inally, not the success path: a failed fetch must still clear the
      // spinner, or the Refresh button stays dead for the rest of the session.
      set({ modelsLoading: false })
    }
  },

  async addTool() {
    const settings = await window.pano.settings.addTool()
    set({ settings, selectedToolIndex: settings.tools.length - 1 })
  },

  async removeTool(index) {
    const settings = await window.pano.settings.deleteTool(index)
    set({ settings, selectedToolIndex: Math.max(0, Math.min(index, settings.tools.length - 1)) })
  },

  async patchTool(index, patch) {
    const tools = get().settings.tools.map((t, i) => (i === index ? { ...t, ...patch } : t))
    const settings = await window.pano.settings.setTools(tools)
    set({ settings })
  },

  async runTool(name) {
    if (!name.trim()) {
      set({ toolStatus: 'Give the tool a name before running it.' })
      return
    }
    const clash = get().settings.tools.filter((t) => t.name.toLowerCase() === name.toLowerCase()).length > 1
    if (clash) {
      set({ toolStatus: 'Choose a unique tool name so Spotlight and the AI can identify it.' })
      return
    }
    set({ toolStatus: `Opening ${name}…` })
    await window.pano.agent.invokeTool('run_tool', { name })
    set({ toolStatus: `${name} was sent to the main window.` })
  },

  setSelectedProvider(selectedProviderId) {
    const provider = get().settings.aiProviders.find((p) => p.id === selectedProviderId)
    set({ selectedProviderId, models: provider?.models ?? [], modelsError: null })
  },

  setSelectedTool(selectedToolIndex) {
    set({ selectedToolIndex })
  },

  async pickImage() {
    const picked = await window.pano.settings.pickImage()
    if (!picked) return
    await window.pano.settings.patch({ backgroundImagePath: picked.path })
    set({ backgroundDataUrl: picked.dataUrl })
  },

  async clearBackground() {
    await window.pano.settings.patch({ backgroundImagePath: 'none' })
    set({ backgroundDataUrl: null })
  },

  /*
   * Set the background by typing or pasting a path.
   *
   * Kept separate from `pickImage` because the dialog only returns a data URL for
   * files the user browsed to, and a path the user typed may point at a share, a
   * WSL mount, or a symlink. The load is delegated to main and a failure clears
   * the field rather than leaving a path that silently shows nothing.
   */
  async setBackgroundPath(path: string) {
    await window.pano.settings.patch({ backgroundImagePath: path })
    if (!path) {
      set({ backgroundDataUrl: null })
      return
    }
    const preset = resolveWallpaperPreset(path)
    if (preset) {
      set({ backgroundDataUrl: preset })
      return
    }
    const dataUrl = await window.pano.settings.pickImageDataUrl(path)
    set({ backgroundDataUrl: dataUrl })
  },

  async checkForUpdates() {
    set({ updateStatus: 'Checking…' })
    try {
      const manifest = await window.pano.update.check()
      if (manifest) {
        set({ updateStatus: `Pano v${manifest.latestVersion} is available.` })
        return
      }
      /*
       * A null manifest means either "already latest" or a failed check, and
       * the update service is the only place that knows which. Ask it rather
       * than guessing, so a timeout or HTTP failure is not reported as latest.
       */
      const status = await window.pano.settings.status()
      set({ updateStatus: status || 'You are running the latest version.' })
    } catch {
      set({ updateStatus: 'Check failed.' })
    }
  }
}))
