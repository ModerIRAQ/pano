import { describe, expect, it } from 'vitest'
import {
  DIAL_MAX_SIZE,
  DIAL_MIN_SIZE,
  dialLayout
} from '../src/renderer/util/agentDial'

describe('agent wheel layout', () => {
  it('lays 18 agents out as wedges inside a 720×480 window', () => {
    const layout = dialLayout(18, 720, 480)

    expect(layout.segments).toHaveLength(18)
    expect(layout.size).toBeGreaterThanOrEqual(DIAL_MIN_SIZE)
    expect(layout.size).toBeLessThanOrEqual(480)
    expect(layout.outerRadius + 8).toBeCloseTo(layout.size / 2, 5)
    expect(layout.innerRadius).toBeGreaterThan(0)
    expect(layout.hubSize).toBeGreaterThan(layout.innerRadius)
    expect(layout.size).toBeLessThanOrEqual(DIAL_MAX_SIZE)

    for (const segment of layout.segments) {
      expect(segment.sectorPath.startsWith('M ')).toBe(true)
      expect(segment.sectorPath).toContain('A ')
      expect(segment.rimPath.startsWith('M ')).toBe(true)
      expect(segment.content.width).toBeGreaterThan(20)
      expect(segment.content.x).toBeGreaterThan(0)
      expect(segment.content.x).toBeLessThan(layout.size)
      expect(segment.content.y).toBeGreaterThan(0)
      expect(segment.content.y).toBeLessThan(layout.size)
    }

    const first = layout.segments[0]
    expect(first.midAngle).toBeCloseTo(-Math.PI / 2, 5)
    expect(first.content.x).toBeCloseTo(layout.size / 2, 5)
    expect(first.content.y).toBeLessThan(layout.size / 2)
    expect(layout.segments[1].midAngle).toBeCloseTo(first.midAngle + (Math.PI * 2) / 18, 5)
  })

  it('keeps the wheel compact and capped on a large display', () => {
    const layout = dialLayout(6, 1600, 1200)
    expect(layout.size).toBe(DIAL_MAX_SIZE)
  })

  it('returns an empty wheel when there are no agents', () => {
    const layout = dialLayout(0, 1200, 760)
    expect(layout.segments).toEqual([])
    expect(layout.size).toBeGreaterThanOrEqual(DIAL_MIN_SIZE)
    expect(layout.hubSize).toBeGreaterThan(0)
  })

  it('handles a single agent as one full ring wedge', () => {
    const layout = dialLayout(1, 1200, 760)
    expect(layout.segments).toHaveLength(1)
    const segment = layout.segments[0]
    expect(segment.sectorPath.trim().split('M ').length).toBeGreaterThan(1)
    expect(segment.rimPath).toContain('A ')
    expect(segment.content.x).toBeCloseTo(layout.size / 2, 5)
    expect(segment.content.y).toBeLessThan(layout.size / 2)
  })

  it('uses a comfortable slot width for a small wheel', () => {
    const layout = dialLayout(6, 1200, 760)
    expect(layout.segments[0].content.width).toBeGreaterThan(80)
  })
})
