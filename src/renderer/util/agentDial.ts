/**
 * Geometry for the Ctrl+Shift+A segmented agent wheel.
 *
 * The wheel is a compact donut, not a full-screen ring: equal wedges around a
 * dark hub, with the icon+label column sitting inside each wedge. Paths are
 * generated here so the component only maps agents onto geometry.
 */
export const DIAL_MIN_SIZE = 400
export const DIAL_MAX_SIZE = 560

const OUTER_INSET = 8

export interface DialContentSlot {
  x: number
  y: number
  width: number
}

export interface DialSegmentLayout {
  index: number
  startAngle: number
  endAngle: number
  midAngle: number
  content: DialContentSlot
  sectorPath: string
  rimPath: string
}

export interface DialLayout {
  size: number
  outerRadius: number
  innerRadius: number
  hubSize: number
  segments: DialSegmentLayout[]
}

const fmt = (value: number): string => String(Number(value.toFixed(2)))

function fullCirclePath(cx: number, cy: number, radius: number, sweep: 0 | 1): string {
  return `M ${fmt(cx + radius)} ${fmt(cy)} A ${fmt(radius)} ${fmt(radius)} 0 1 ${sweep} ${fmt(
    cx - radius
  )} ${fmt(cy)} A ${fmt(radius)} ${fmt(radius)} 0 1 ${sweep} ${fmt(cx + radius)} ${fmt(cy)} Z`
}

function annulusPath(cx: number, cy: number, outer: number, inner: number): string {
  return `${fullCirclePath(cx, cy, outer, 1)} ${fullCirclePath(cx, cy, inner, 0)}`
}

export function dialLayout(
  count: number,
  viewportWidth: number,
  viewportHeight: number
): DialLayout {
  const items = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const width = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0
  const height = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0
  const viewport = Math.min(width, height)

  // A little extra room as the ring gets denser, but never full-screen.
  const countBoost = Math.min(120, Math.max(0, items - 6) * 10)
  const size = Math.round(
    Math.min(DIAL_MAX_SIZE, Math.max(DIAL_MIN_SIZE, viewport * 0.62 + countBoost))
  )
  const center = size / 2
  const outerRadius = size / 2 - OUTER_INSET
  const innerRadius = Math.max(56, Math.round(size * 0.16))
  const hubSize = Math.round(innerRadius * 2 + 8)

  if (items === 0) {
    return { size, outerRadius, innerRadius, hubSize, segments: [] }
  }

  const step = (Math.PI * 2) / items
  const contentRadius = innerRadius + (outerRadius - innerRadius) * 0.58
  const contentWidth = Math.max(
    30,
    Math.min(112, Math.floor(2 * contentRadius * Math.sin(step / 2) - 8))
  )

  const polar = (radius: number, angle: number): { x: number; y: number } => ({
    x: center + Math.cos(angle) * radius,
    y: center + Math.sin(angle) * radius
  })

  const segments = Array.from({ length: items }, (_, index): DialSegmentLayout => {
    // Center the first wedge on 12 o'clock so the first agent sits at the top.
    const start = -Math.PI / 2 - step / 2 + index * step
    const end = start + step
    const mid = items === 1 ? -Math.PI / 2 : start + step / 2
    const largeArc = step > Math.PI ? 1 : 0

    const outerStart = polar(outerRadius, start)
    const outerEnd = polar(outerRadius, end)
    const innerEnd = polar(innerRadius, end)
    const innerStart = polar(innerRadius, start)
    const slot = polar(contentRadius, mid)

    const sectorPath =
      items === 1
        ? annulusPath(center, center, outerRadius, innerRadius)
        : `M ${fmt(outerStart.x)} ${fmt(outerStart.y)} A ${fmt(outerRadius)} ${fmt(
            outerRadius
          )} 0 ${largeArc} 1 ${fmt(outerEnd.x)} ${fmt(outerEnd.y)} L ${fmt(
            innerEnd.x
          )} ${fmt(innerEnd.y)} A ${fmt(innerRadius)} ${fmt(innerRadius)} 0 ${largeArc} 0 ${fmt(
            innerStart.x
          )} ${fmt(innerStart.y)} Z`

    const rimPath =
      items === 1
        ? fullCirclePath(center, center, outerRadius, 1)
        : `M ${fmt(outerStart.x)} ${fmt(outerStart.y)} A ${fmt(outerRadius)} ${fmt(
            outerRadius
          )} 0 ${largeArc} 1 ${fmt(outerEnd.x)} ${fmt(outerEnd.y)}`

    return {
      index,
      startAngle: start,
      endAngle: end,
      midAngle: mid,
      content: { x: slot.x, y: slot.y, width: contentWidth },
      sectorPath,
      rimPath
    }
  })

  return { size, outerRadius, innerRadius, hubSize, segments }
}
