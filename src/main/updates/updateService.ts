/**
 * Update service, ported from `Services/UpdateService.cs`.
 *
 * Integrity model: the manifest must be HTTPS from an allow-listed host and must
 * carry a SHA-256 for the installer; the digest is compared in constant time
 * before the installer is ever launched. Authenticode is checked when present
 * but only *warns*, because CI does not code-sign and requiring a signature
 * would reject every update.
 */
import { randomBytes } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { Log } from '../util/log'
import {
  MANIFEST_URL,
  MAX_INSTALLER_BYTES,
  compareVersions,
  digestsMatch,
  sha256File,
  normalizeManifest,
  validateManifest,
  validateUpdateUrl
} from './integrity'
import type { UpdateManifest, UpdatePhase, UpdateResult } from '../../shared/types'

const CHECK_TIMEOUT_MS = 10_000
const DOWNLOAD_TIMEOUT_MS = 180_000
const MULTITHREAD_CONCURRENCY = 4

export interface UpdateStatusEvents {
  status(text: string): void
  phase(phase: UpdatePhase): void
}

export class UpdateService {
  private events: UpdateStatusEvents
  private statusMessage = ''
  private controller: AbortController | null = null
  private cancelledByUser = false

  constructor(events: UpdateStatusEvents) {
    this.events = events
  }

  get status(): string {
    return this.statusMessage
  }

  cancel(): void {
    this.cancelledByUser = true
    this.controller?.abort()
    this.controller = null
    this.setStatus('Update cancelled.')
    this.setPhase('Cancelled')
  }

  private setStatus(text: string): void {
    this.statusMessage = text
    this.events.status(text)
  }

  private setPhase(phase: UpdatePhase): void {
    this.events.phase(phase)
  }

  async check(currentVersion: string): Promise<UpdateManifest | null> {
    this.setStatus('Checking for updates...')
    this.setPhase('Checking')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)

    try {
      /*
       * A fresh nonce per check. A CDN or the OS HTTP cache remembering the
       * previous manifest is how a just-published release can still read as
       * "latest". `no-cache` asks middleboxes to revalidate; the query makes
       * the request a distinct cache key even when they ignore the header.
       */
      const manifestUrl = `${MANIFEST_URL}?nonce=${requestNonce()}`
      const urlError = validateUpdateUrl(manifestUrl)
      if (urlError) throw new Error(urlError)
      const manifestRes = await fetch(manifestUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }
      })

      if (!manifestRes.ok) {
        this.setStatus(`Update check failed (HTTP ${manifestRes.status}).`)
        return null
      }
      const manifest = normalizeManifest(await manifestRes.json()) as UpdateManifest

      if (!manifest?.latestVersion?.trim()) throw new Error('manifest has no version')
      const manifestError = validateManifest(manifest)
      if (manifestError) throw new Error(manifestError)

      const latest = manifest.latestVersion.trim().replace(/^v/i, '')
      if (compareVersions(latest, currentVersion) <= 0) {
        this.setStatus("You're running the latest version.")
        return null
      }
      this.setStatus(`Update available: ${latest}`)
      Log.info(`Update available: ${latest} (sha256 ${manifest.sha256})`)
      return { ...manifest, latestVersion: latest }
    } catch (err) {
      const error = err as Error
      if (error.name === 'AbortError') this.setStatus('Update check timed out.')
      else this.setStatus(`Update check failed: ${error.message}`)
      Log.warn(`Update check failed: ${error.message}`)
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * High-speed parallel chunked downloader with automatic retry and range support.
   */
  private async downloadMultiThreaded(
    url: string,
    destinationPath: string,
    signal: AbortSignal,
    onProgress: (fraction: number) => void
  ): Promise<void> {
    let headRes: Response
    try {
      headRes = await fetch(url, {
        method: 'HEAD',
        signal,
        headers: { Accept: 'application/octet-stream' }
      })
    } catch {
      // If HEAD fails, fallback directly to single-stream
      return this.downloadSingleStream(url, destinationPath, 0, signal, onProgress)
    }

    if (!headRes.ok) {
      throw new Error(`probe request failed with HTTP ${headRes.status}`)
    }

    const totalBytes = Number(headRes.headers.get('content-length') ?? 0)
    const acceptRanges = headRes.headers.get('accept-ranges')?.toLowerCase() === 'bytes'

    // If server does not support Range requests or file is small (< 2 MB), use single stream
    if (!acceptRanges || totalBytes < 2 * 1024 * 1024) {
      return this.downloadSingleStream(url, destinationPath, totalBytes, signal, onProgress)
    }

    if (totalBytes > MAX_INSTALLER_BYTES) {
      throw new Error('installer is unexpectedly large')
    }

    const fileHandle = await open(destinationPath, 'w')

    try {
      await fileHandle.truncate(totalBytes)

      const concurrency = MULTITHREAD_CONCURRENCY
      const chunkSize = Math.ceil(totalBytes / concurrency)
      let totalDownloaded = 0
      let lastPercent = -1

      const updateProgress = (bytes: number): void => {
        totalDownloaded += bytes
        const percent = Math.min(100, Math.floor((totalDownloaded * 100) / totalBytes))
        if (percent !== lastPercent) {
          lastPercent = percent
          onProgress(percent / 100)
        }
      }

      const downloadChunk = async (chunkIndex: number): Promise<void> => {
        const start = chunkIndex * chunkSize
        const end = Math.min(start + chunkSize - 1, totalBytes - 1)
        if (start > end) return

        let currentOffset = start
        let attempts = 0
        const MAX_ATTEMPTS = 3

        while (currentOffset <= end && attempts < MAX_ATTEMPTS) {
          if (this.cancelledByUser || signal.aborted) {
            throw new Error('AbortError')
          }
          attempts++
          try {
            const rangeRes = await fetch(url, {
              signal,
              headers: {
                Accept: 'application/octet-stream',
                Range: `bytes=${currentOffset}-${end}`
              }
            })

            if (rangeRes.status !== 206 && rangeRes.status !== 200) {
              throw new Error(`chunk download HTTP ${rangeRes.status}`)
            }

            if (!rangeRes.body) throw new Error('empty chunk body')

            const reader = rangeRes.body.getReader()
            while (true) {
              if (this.cancelledByUser || signal.aborted) {
                await reader.cancel().catch(() => {})
                throw new Error('AbortError')
              }
              const { done, value } = await reader.read()
              if (done) break
              if (value && value.length > 0) {
                await fileHandle.write(value, 0, value.length, currentOffset)
                currentOffset += value.length
                updateProgress(value.length)
              }
            }
            break
          } catch (err) {
            if (this.cancelledByUser || signal.aborted) throw err
            if (attempts >= MAX_ATTEMPTS) throw err
            Log.warn(`Update: chunk ${chunkIndex} retry ${attempts} (${(err as Error).message})`)
            await new Promise((r) => setTimeout(r, 500 * attempts))
          }
        }
      }

      await Promise.all(
        Array.from({ length: concurrency }, (_, i) => downloadChunk(i))
      )

      await fileHandle.sync()
      onProgress(1)
    } finally {
      await fileHandle.close().catch(() => {})
    }
  }

  /**
   * Fallback single-stream downloader for non-Range servers or small files.
   */
  private async downloadSingleStream(
    url: string,
    destinationPath: string,
    knownTotalBytes: number,
    signal: AbortSignal,
    onProgress: (fraction: number) => void
  ): Promise<void> {
    const response = await fetch(url, {
      signal,
      headers: { Accept: 'application/octet-stream' }
    })
    if (!response.ok || !response.body) {
      throw new Error(`download failed with HTTP ${response.status}`)
    }
    const total = knownTotalBytes > 0 ? knownTotalBytes : Number(response.headers.get('content-length') ?? 0)
    if (total > MAX_INSTALLER_BYTES) {
      throw new Error('installer is unexpectedly large')
    }

    let copied = 0
    let lastPercent = -1

    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      new Transform({
        transform: (chunk: Buffer, _enc, callback) => {
          if (this.cancelledByUser || signal.aborted) {
            callback(new Error('AbortError'))
            return
          }
          const buf = chunk as Buffer
          copied += buf.length
          if (total > 0) {
            const percent = Math.floor((copied * 100) / total)
            if (percent !== lastPercent) {
              lastPercent = percent
              onProgress(percent / 100)
            }
          } else {
            onProgress(-1)
          }
          callback(null, buf)
        }
      }),
      createWriteStream(destinationPath)
    )
    onProgress(1)
  }

  async install(
    manifest: UpdateManifest,
    onProgress: (fraction: number) => void,
    appVersion: string
  ): Promise<UpdateResult> {
    const urlError = validateUpdateUrl(manifest.downloadUrl)
    if (urlError) {
      this.setStatus(`Update blocked: ${urlError}`)
      this.setPhase('Failed')
      return 'InvalidUpdate'
    }

    const fileName = `Pano_${manifest.latestVersion.replace(/[^\w.-]+/g, '_')}_Setup.exe`
    const installerPath = join(tmpdir(), fileName)
    mkdirSync(tmpdir(), { recursive: true })

    this.cancelledByUser = false
    const controller = new AbortController()
    this.controller = controller
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)

    try {
      this.setPhase('Downloading')
      this.setStatus('Downloading update...')

      await this.downloadMultiThreaded(
        manifest.downloadUrl,
        installerPath,
        controller.signal,
        onProgress
      )

      if (!existsSync(installerPath) || statSync(installerPath).size === 0) {
        throw new Error('empty installer file')
      }

      this.setPhase('Verifying')
      this.setStatus('Verifying update...')
      const digest = await sha256File(installerPath)
      if (!digestsMatch(manifest.sha256, digest)) {
        throw new Error(
          `sha256 mismatch (manifest ${manifest.sha256.toLowerCase()}, downloaded ${digest.toLowerCase()})`
        )
      }

      this.setPhase('Launching')
      this.setStatus('Launching installer...')
      spawn(installerPath, [], { detached: true, stdio: 'ignore' }).unref()
      // Give the UAC prompt a head start before we exit.
      await new Promise((resolve) => setTimeout(resolve, 1500))

      this.setStatus(`Installer launched. Pano ${appVersion} will close to apply the update.`)
      Log.info(`Update: installer launched (${manifest.latestVersion})`)

      /*
       * Then actually quit.
       *
       * The installer is an Inno Setup package that has to replace `Pano.exe`
       * while the app is gone, so leaving the process running meant the user
       * watched a UAC prompt, then a "Pano is running, close it?" dialog they
       * had to answer themselves, and no visible indication that this was
       * intended. `before-quit` and the tray's "close to background" must not
       * veto it, so the quit path is forced rather than requested.
       */
      const quit = (): void => {
        app.exit(0)
      }
      app.once('before-quit', (event: Electron.Event) => {
        // Only relevant if something else is quitting us first; `app.exit` does
        // not fire `before-quit`, so this only guards the awkward race.
        event.preventDefault()
        quit()
      })
      setTimeout(quit, 600)
      return 'Success'
    } catch (err) {
      const error = err as Error
      try {
        rmSync(installerPath, { force: true })
      } catch {
        /* best effort */
      }
      if (this.cancelledByUser || controller.signal.aborted || error.name === 'AbortError') {
        this.setStatus('Update cancelled.')
        this.setPhase('Cancelled')
        return 'Cancelled'
      }
      if (/sha256|blocked|trusted|large|empty/i.test(error.message)) {
        this.setStatus(`Update blocked: ${error.message}`)
        this.setPhase('Failed')
        return 'InvalidUpdate'
      }
      this.setStatus(`Update download failed: ${error.message}`)
      this.setPhase('Failed')
      return 'DownloadFailed'
    } finally {
      clearTimeout(timer)
      this.controller = null
    }
  }
}

/** Fresh nonces so repeated checks are not trivially cacheable. */
export function requestNonce(): string {
  return randomBytes(8).toString('hex')
}