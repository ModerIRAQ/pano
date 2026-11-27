/**
 * The start page's Recent grid is ranked, not listed.
 *
 * These pin the pure half of `browserFrecency.ts` — scoring, recording and
 * selection — because the ranking is the whole feature: a plain recency list
 * would bury the page the user opens thirty times a day under whatever they
 * happened to click last.
 */
import { describe, expect, it } from 'vitest'
import { frecencyScore, recordVisit, topFrecency, type FrecencyEntry } from '../src/main/browserFrecency'

const DAY = 86_400_000
const NOW = 1_700_000_000_000

const entry = (url: string, visits: number, ageDays: number, title = ''): FrecencyEntry => ({
  url,
  title,
  visits,
  last: NOW - ageDays * DAY
})

describe('recording visits', () => {
  it('adds a first visit and increments repeats', () => {
    let list = recordVisit([], 'https://example.com/', 'Example', NOW)
    expect(list).toHaveLength(1)
    expect(list[0].visits).toBe(1)
    list = recordVisit(list, 'https://example.com/', 'Example — new title', NOW + 1000)
    expect(list).toHaveLength(1)
    expect(list[0].visits).toBe(2)
    expect(list[0].title).toBe('Example — new title')
  })

  it('treats a trailing slash as the same page', () => {
    const list = recordVisit(recordVisit([], 'https://example.com', 'Example', NOW), 'https://example.com/', '', NOW)
    expect(list).toHaveLength(1)
    expect(list[0].visits).toBe(2)
  })

  it('ignores anything that is not a real page', () => {
    expect(recordVisit([], 'pano://abc/', 'Dashboard', NOW)).toEqual([])
    expect(recordVisit([], 'about:blank', '', NOW)).toEqual([])
    expect(recordVisit([], '', '', NOW)).toEqual([])
  })

  it('caps the log so a lifetime of browsing stays a small file', () => {
    let list: FrecencyEntry[] = []
    for (let i = 0; i < 60; i++) list = recordVisit(list, `https://site-${i}.test/`, `Site ${i}`, NOW)
    expect(list.length).toBeLessThanOrEqual(40)
  })
})

describe('ranking', () => {
  it('puts a daily habit above an old burst', () => {
    const daily = entry('https://daily.test/', 10, 0)
    const burst = entry('https://burst.test/', 40, 30)
    expect(frecencyScore(daily, NOW)).toBeGreaterThan(frecencyScore(burst, NOW))
    const top = topFrecency([burst, daily], NOW)
    expect(top[0].url).toBe('https://daily.test/')
  })

  it('still surfaces a fresh single visit', () => {
    const fresh = entry('https://fresh.test/', 1, 0)
    const stale = entry('https://stale.test/', 5, 20)
    expect(topFrecency([stale, fresh], NOW)[0].url).toBe('https://fresh.test/')
  })

  it('excludes what the caller already shows', () => {
    const list = [entry('https://a.test/', 5, 0), entry('https://b.test/', 4, 0)]
    const top = topFrecency(list, NOW, new Set(['https://a.test']))
    expect(top.map((e) => e.url)).toEqual(['https://b.test/'])
  })

  it('matches exclusions regardless of trailing slash', () => {
    const list = [entry('https://a.test/', 5, 0), entry('https://b.test/', 4, 0)]
    expect(topFrecency(list, NOW, new Set(['https://a.test/'])).map((e) => e.url)).toEqual(['https://b.test/'])
  })
})
