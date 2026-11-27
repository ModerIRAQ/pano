/**
 * Icon generator.
 *
 * `build/icon.ico` is referenced by the window constructor and `build/tray.png`
 * by the tray, but a binary asset is a poor thing to keep in review. So the
 * icons are generated from `build/icon.svg`'s geometry by hand-rolling the two
 * formats — PNG (zlib-deflated scanlines) and ICO (which since Vista is just a
 * header wrapping a PNG payload).
 *
 * Run via `npm run icons`; it is part of `setup` and `package`.
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const buildDir = join(here, '..', 'build')

// ---- rasteriser -----------------------------------------------------------
// The mark is simple enough to draw analytically at any size: a rounded square
// plate, a terminal chevron, an underscore, and an accent dot.

const PLATE = [0x0b, 0x0d, 0x15]
const ACCENT = [0x7c, 0x8c, 0xff]
const ACCENT_BRIGHT = [0xa1, 0xad, 0xff]

function roundedPlate(x, y, size, radius) {
  const inset = size * 0.06
  const min = inset
  const max = size - inset
  if (x < min || x > max || y < min || y > max) return false
  // Distance to the rounded-rect boundary.
  const cx = Math.min(Math.max(x, min + radius), max - radius)
  const cy = Math.min(Math.max(y, min + radius), max - radius)
  return Math.hypot(x - cx, y - cy) <= radius
}

function insideRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1
}

/** A thick line segment, used to draw the chevron and underscore. */
function insideSegment(x, y, ax, ay, bx, by, halfWidth) {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lenSq))
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= halfWidth
}

function insideCircle(x, y, cx, cy, r) {
  return Math.hypot(x - cx, y - cy) <= r
}

function renderRgba(size) {
  const px = Buffer.alloc(size * size * 4)
  const s = size
  const radius = s * 0.18
  const stroke = Math.max(1, s * 0.055)

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4
      // 1x supersample so the diagonals are not jagged at 16 px.
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (const [ox, oy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75]
      ]) {
        const px_ = x + ox
        const py_ = y + oy
        let colour = null
        if (!roundedPlate(px_, py_, s, radius)) {
          colour = null
        } else if (insideCircle(px_, py_, s * 0.78, s * 0.79, s * 0.115)) {
          colour = ACCENT
        } else if (
          insideSegment(px_, py_, s * 0.29, s * 0.38, s * 0.41, s * 0.5, stroke * 0.62) ||
          insideSegment(px_, py_, s * 0.41, s * 0.5, s * 0.29, s * 0.62, stroke * 0.62)
        ) {
          colour = ACCENT
        } else if (insideSegment(px_, py_, s * 0.47, s * 0.63, s * 0.7, s * 0.63, stroke * 0.5)) {
          colour = ACCENT_BRIGHT
        } else {
          colour = PLATE
        }
        if (colour) {
          r += colour[0]
          g += colour[1]
          b += colour[2]
          a += 255
        }
      }
      const n = 4
      const hits = a / 255
      px[i] = hits ? Math.round(r / n) : 0
      px[i + 1] = hits ? Math.round(g / n) : 0
      px[i + 2] = hits ? Math.round(b / n) : 0
      px[i + 3] = Math.round(a / n)
    }
  }
  return px
}

// ---- PNG ------------------------------------------------------------------

function crc32(buf) {
  let c
  const table = crc32.table ?? (crc32.table = (() => {
    const t = new Int32Array(256)
    for (let n = 0; n < 256; n++) {
      c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      t[n] = c
    }
    return t
  })())
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff]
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

function encodePng(rgba, size) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // colour type: RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  // One filter byte (0 = None) per scanline.
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    const from = y * size * 4
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, from, from + size * 4)
  }

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ---- ICO ------------------------------------------------------------------

/**
 * An ICO whose single entry wraps a PNG payload. Supported by Windows Vista and
 * later, which is the whole target, and avoids hand-writing BMP/DIB rows.
 */
function encodeIco(png) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(1, 4) // one image

  // A 256px entry is encoded as 0; ours is smaller, so the real size.
  const entry = Buffer.alloc(16)
  entry[0] = 0 // width  (0 means 256)
  entry[1] = 0 // height
  entry[2] = 0 // palette size
  entry[3] = 0 // reserved
  entry.writeUInt16LE(1, 4) // colour planes
  entry.writeUInt16LE(32, 6) // bits per pixel
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(header.length + entry.length, 12)

  return Buffer.concat([header, entry, png])
}

// ---------------------------------------------------------------------------

mkdirSync(buildDir, { recursive: true })
mkdirSync(join(buildDir, 'icons'), { recursive: true })

const icon256 = encodePng(renderRgba(256), 256)
const iconPng = encodePng(renderRgba(64), 64)
const trayPng = encodePng(renderRgba(32), 32)

writeFileSync(join(buildDir, 'icon.ico'), encodeIco(icon256))
writeFileSync(join(buildDir, 'icon.png'), iconPng)
writeFileSync(join(buildDir, 'tray.png'), trayPng)
writeFileSync(join(buildDir, 'icons', '256x256.png'), icon256) // for Linux packaging

console.log('[icons] wrote build/icon.ico, build/icon.png, build/tray.png, build/icons/256x256.png')

export default async function beforePack() {
  // Satisfy electron-builder hook contract
}