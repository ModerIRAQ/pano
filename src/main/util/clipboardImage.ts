/**
 * Clipboard image persistence and file detection helper for CLI and TUI pastes.
 *
 * When an image or file is on the system clipboard (e.g. from Snipping Tool, Win+Shift+S,
 * browser copy-image, or files copied in File Explorer / Finder), shells and TUIs (opencode,
 * claude, etc.) cannot accept raw binary image bytes over stdin. Instead, this helper extracts
 * the image or copied file path, writes screenshots as PNG to a temp directory, and returns the
 * formatted file path for pasting into the prompt.
 */
import { app, clipboard } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface SavePastedImageOptions {
  tempDir?: string
}

/**
 * Reads copied file path(s) from the clipboard (e.g. copied in File Explorer or Finder).
 */
export function readClipboardFilePath(): string | null {
  try {
    if (!clipboard) return null

    // Windows File Explorer copies files as 'FileNameW' (UTF-16LE null-terminated)
    // or standard 'CF_HDROP'
    if (process.platform === 'win32') {
      const fnBuf = clipboard.readBuffer('FileNameW')
      if (fnBuf && fnBuf.length > 0) {
        const parts = fnBuf
          .toString('utf16le')
          .split('\0')
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && existsSync(s))
        if (parts.length > 0) {
          return parts.map(formatPathForPaste).join(' ')
        }
      }

      const hdropBuf = clipboard.readBuffer('CF_HDROP')
      if (hdropBuf && hdropBuf.length >= 20) {
        const pFiles = hdropBuf.readUInt32LE(0)
        const fWide = hdropBuf.readInt32LE(16) !== 0
        if (pFiles < hdropBuf.length) {
          const encoding = fWide ? 'utf16le' : 'utf8'
          const parts = hdropBuf
            .subarray(pFiles)
            .toString(encoding)
            .split('\0')
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && existsSync(s))
          if (parts.length > 0) {
            return parts.map(formatPathForPaste).join(' ')
          }
        }
      }
    }

    // Standard URI list (file:// URLs, common on macOS/Linux)
    const uriList =
      clipboard.read('text/uri-list') || clipboard.readBuffer('text/uri-list').toString('utf8')
    if (uriList) {
      const lines = uriList
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.startsWith('file://'))
      if (lines.length > 0) {
        const paths = lines
          .map((u) => {
            try {
              return decodeURIComponent(new URL(u).pathname.replace(/^\/([a-zA-Z]:)/, '$1'))
            } catch {
              return u
            }
          })
          .filter(existsSync)
        if (paths.length > 0) {
          return paths.map(formatPathForPaste).join(' ')
        }
      }
    }

    return null
  } catch {
    return null
  }
}

/**
 * Saves image bitmap data from the clipboard to a temporary PNG file.
 * Returns the written file path, or null if the clipboard contains no image.
 */
export function saveClipboardImageToTemp(opts?: SavePastedImageOptions): string | null {
  try {
    if (!clipboard || typeof clipboard.readImage !== 'function') return null
    const image = clipboard.readImage()
    if (image.isEmpty()) return null

    const png = image.toPNG()
    if (!png || png.length === 0) return null

    const fallbackTemp = process.env.TEMP || process.env.TMP || '/tmp'
    const tempRoot = app && typeof app.getPath === 'function' ? app.getPath('temp') : fallbackTemp
    const baseDir = opts?.tempDir || join(tempRoot, 'pano', 'pasted-images')
    mkdirSync(baseDir, { recursive: true })

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const filePath = join(baseDir, `pasted_image_${timestamp}.png`)
    writeFileSync(filePath, png)

    return filePath
  } catch {
    return null
  }
}

/**
 * Formats a local filesystem path for shell / TUI paste, quoting if it contains spaces.
 */
export function formatPathForPaste(filePath: string): string {
  if (!filePath) return ''
  return filePath.includes(' ') ? `"${filePath}"` : filePath
}

/**
 * Reads clipboard content for terminal pasting in priority order:
 * 1. Plain text (if non-empty)
 * 2. File copied in File Explorer / Desktop
 * 3. Image bitmap / screenshot (persisted to temp PNG)
 */
export function readClipboardContent(): string {
  try {
    // 1. Text on clipboard
    const text = clipboard.readText()
    if (text && text.length > 0) return text

    // 2. File copied in File Explorer / Desktop (already formatted / quoted)
    const filePath = readClipboardFilePath()
    if (filePath) return filePath

    // 3. Image bitmap / screenshot on clipboard
    const imagePath = saveClipboardImageToTemp()
    if (imagePath) return formatPathForPaste(imagePath)

    return ''
  } catch {
    return ''
  }
}
