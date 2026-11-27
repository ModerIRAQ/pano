/**
 * Atmospheric wallpaper generator.
 *
 * Produces the default Pano wallpaper: a dark, ominous, high-production
 * background built from layered value noise, fog bands and two cold/warm light
 * sources. It exists as an *asset* rather than a CSS gradient for one reason —
 * the panes are translucent tinted glass, and glass needs real structure behind
 * it. A tint laid over a flat gradient is still just a card; laid over drifting
 * fog and light, the colour showing through reads as depth behind glass.
 *
 * Deliberately original artwork. Nothing here derives from any existing
 * franchise's key art; it borrows a mood, not an image.
 *
 * Run via `npm run wallpaper`. Output: `src/renderer/assets/wallpaper.png`.
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const outDir = join(root, 'src', 'renderer', 'assets')

const WIDTH = Number(process.env.PANO_WALLPAPER_W ?? 1600)
const HEIGHT = Number(process.env.PANO_WALLPAPER_H ?? 900)

// ---------------------------------------------------------------------------
// PNG encoding (same shape as the icon generator)
// ---------------------------------------------------------------------------

let crcTable = null
function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function encodePng(rgba, width, height) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc(height * (width * 4 + 1))
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ---------------------------------------------------------------------------
// noise
// ---------------------------------------------------------------------------

function mulberry32(seed): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const random = mulberry32(0x6e6f6f73)

/** A tileable value-noise lattice, sampled with smootherstep. */
function lattice(size): Float32Array {
  const grid = new Float32Array(size * size)
  for (let i = 0; i < grid.length; i++) grid[i] = random()
  return grid
}

function smootherstep(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function sampleLattice(grid, size, x, y) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const tx = smootherstep(x - xi)
  const ty = smootherstep(y - yi)
  const x0 = ((xi % size) + size) % size
  const y0 = ((yi % size) + size) % size
  const x1 = (x0 + 1) % size
  const y1 = (y0 + 1) % size
  const a = grid[y0 * size + x0]
  const b = grid[y0 * size + x1]
  const c = grid[y1 * size + x0]
  const d = grid[y1 * size + x1]
  const top = a + (b - a) * tx
  const bottom = c + (d - c) * tx
  return top + (bottom - top) * ty
}

/** Fractal brownian motion over a lattice, tileable in both axes. */
function makeFbm(seedGrid, size, octaves, gain) {
  return (u, v) => {
    let amplitude = 1
    let frequency = 1
    let sum = 0
    let norm = 0
    for (let o = 0; o < octaves; o++) {
      sum += amplitude * sampleLattice(seedGrid, size, u * size * frequency, v * size * frequency)
      norm += amplitude
      amplitude *= gain
      frequency *= 2
    }
    return sum / norm
  }
}

const CLOUD = makeFbm(lattice(16), 16, 5, 0.55)
const FOG = makeFbm(lattice(8), 8, 4, 0.6)
const GRAIN = mulberry32(0x9e3779b9)

// ---------------------------------------------------------------------------
// palette — cold shadows, one sickly warm key, cold rim
// ---------------------------------------------------------------------------

const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t
]

const VOID = [6, 7, 12]
const DEEP = [14, 26, 32]
const SLATE = [34, 52, 60]
const EMBER = [188, 122, 58]
const BONE = [214, 196, 166]
const COLD = [96, 140, 168]

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v
}

const px = Buffer.alloc(WIDTH * HEIGHT * 4)

for (let y = 0; y < HEIGHT; y++) {
  const v = y / HEIGHT
  for (let x = 0; x < WIDTH; x++) {
    const u = x / WIDTH

    // --- sky gradient: a cold horizon lifting into near-black above ----------
    const horizon = Math.pow(1 - v, 2.1)
    let colour = mix(VOID, DEEP, horizon * 0.85)

    // --- cloud mass: slow, large, low-contrast ---------------------------
    const cloud = CLOUD(u * 0.9, v * 0.55)
    colour = mix(colour, SLATE, Math.pow(cloud, 2.4) * 0.5)

    // --- warm key light from the upper left, raking across ---------------
    const keyX = (u - 0.26) * 1.25
    const keyY = (v - 0.2) * 1.7
    const key = Math.exp(-(keyX * keyX + keyY * keyY) * 3.1) * (0.55 + cloud * 0.65)
    colour = mix(colour, EMBER, Math.pow(key, 1.5) * 0.72)

    // --- cold rim from the lower right, keeping the corners from going flat -
    const rimX = (u - 0.84) * 1.1
    const rimY = (v - 0.82) * 1.6
    const rim = Math.exp(-(rimX * rimX + rimY * rimY) * 4.4)
    colour = mix(colour, COLD, Math.pow(rim, 1.8) * 0.3)

    // --- fog bands: horizontal strata that read as depth ------------------
    const fog = FOG(u * 1.6, v * 3.4)
    const band = Math.pow(Math.max(0, 1 - Math.abs(v - 0.62) * 3.4), 2) * fog
    colour = mix(colour, BONE, band * 0.07)

    // --- a single bright break in the cloud, for a focal point ------------
    const glint = Math.exp(-(((u - 0.33) / 0.05) ** 2 + ((v - 0.34) / 0.035) ** 2)) * (0.5 + cloud)
    colour = mix(colour, BONE, Math.min(1, glint) * 0.5)

    // --- vignette: pulls the eye to the centre and hides the edges ---------
    const cx = (u - 0.5) * 2
    const cy = (v - 0.5) * 2
    const vignette = 1 - Math.pow(Math.min(1, Math.hypot(cx * 0.92, cy * 0.92)), 2.4) * 0.72
    colour = [colour[0] * vignette, colour[1] * vignette, colour[2] * vignette]

    // --- grain: the same trick as the pane glass --------------------------
    const grain = (GRAIN() - 0.5) * 5

    const i = (y * WIDTH + x) * 4
    px[i] = clamp255(colour[0] + grain)
    px[i + 1] = clamp255(colour[1] + grain)
    px[i + 2] = clamp255(colour[2] + grain)
    px[i + 3] = 255
  }
}

// A tiny indirection so the fbm reads as a call, not a table lookup.
function COG(u: number, v): number {
  return CLOUD(u, v)
}

mkdirSync(outDir, { recursive: true })
const png = encodePng(px, WIDTH, HEIGHT)
const target = join(outDir, 'wallpaper.png')
writeFileSync(target, png)
console.log(
  `[wallpaper] wrote ${target} (${WIDTH}x${HEIGHT}, ${(png.length / 1024).toFixed(0)} KB)`
)