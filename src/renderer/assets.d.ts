/**
 * Ambient asset declarations.
 *
 * Kept in its own file with no top-level imports or exports: in a *module* file
 * `declare module '*.png'` would be an augmentation of an existing module rather
 * than a new ambient declaration, and TypeScript would reject it.
 */

declare module '*.png' {
  const src: string
  export default src
}

declare module '*.jpg' {
  const src: string
  export default src
}

declare module '*.jpeg' {
  const src: string
  export default src
}

declare module '*.webp' {
  const src: string
  export default src
}

declare module '*.svg' {
  const src: string
  export default src
}

declare module '*.css'

/**
 * Electron augments `<webview>` at runtime, but the DOM lib does not describe
 * it. Only the members this app actually uses are declared, so a typo is still a
 * compile error.
 */
interface HTMLWebViewElement {
  /** Valid only once the element is attached and has fired `dom-ready`. */
  getWebContentsId(): number
  loadURL(url: string): Promise<void>
  reload(): void
  goBack(): void
  goForward(): boolean
  canGoBack(): boolean
  canGoForward(): boolean
  isLoading(): boolean
  stop(): void
  zoomFactor: number
}