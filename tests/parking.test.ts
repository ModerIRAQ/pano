import { describe, expect, it } from 'vitest'
import { parkRect } from '../src/renderer/util/parking'

describe('parkRect', () => {
  it('falls back to the default size when there is no rect', () => {
    expect(parkRect(null)).toEqual({ x: -20000, y: -20000, width: 900, height: 600 })
    expect(parkRect(undefined)).toEqual({ x: -20000, y: -20000, width: 900, height: 600 })
  })

  it('preserves the size of the rect it parks', () => {
    expect(parkRect({ x: 40, y: 60, width: 812, height: 540 })).toEqual({
      x: -20000,
      y: -20000,
      width: 812,
      height: 540
    })
  })

  it('re-parking a parked rect is identity in size', () => {
    const once = parkRect({ x: 40, y: 60, width: 812, height: 540 })
    const twice = parkRect(once)
    expect(twice.width).toBe(once.width)
    expect(twice.height).toBe(once.height)
    expect(twice).toEqual(once)
  })

  it('always lands off screen', () => {
    for (const rect of [null, { x: 0, y: 0, width: 1, height: 1 }]) {
      const parked = parkRect(rect)
      expect(parked.x).toBeLessThan(-1000)
      expect(parked.y).toBeLessThan(-1000)
    }
  })
})
