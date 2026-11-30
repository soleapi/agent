/** Usage derivations: local dates, zero-filled series, heatmap weeks, projections, and the low-balance rule. */
import { describe, expect, it } from 'vitest'
import {
  activityLevel, activitySummary, activityValues, activityWeeks, compactTokens, dailySeries, daysLeft, localDate, lowBalance,
} from '../src/client/usage.ts'

const day = (date: string, totalTokens: number, requests = 1, cost = '0.01') => ({ date, requests, totalTokens, cost })

describe('local dates', () => {
  it('places an instant on the report zone\'s calendar and falls back to UTC for an unknown zone', () => {
    const instant = new Date('2026-11-27T20:00:00Z')
    expect(localDate('Asia/Shanghai', instant)).toBe('2026-11-28')
    expect(localDate('America/New_York', instant)).toBe('2026-11-27')
    expect(localDate(undefined, instant)).toBe('2026-11-27')
    expect(localDate('Not/AZone', instant)).toBe('2026-11-27')
  })
})

describe('daily series', () => {
  it('fills days the report omits with zero, oldest first', () => {
    expect(dailySeries([day('2026-11-26', 50)], '2026-11-28', 3)).toEqual([
      { date: '2026-11-26', requests: 1, totalTokens: 50, cost: '0.01' },
      { date: '2026-11-27', requests: 0, totalTokens: 0, cost: '0' },
      { date: '2026-11-28', requests: 0, totalTokens: 0, cost: '0' },
    ])
  })

  it('arranges a year into Sunday-first weeks that stop after the last day', () => {
    // 2026-11-28 is a Saturday, so the last column is a full week.
    const weeks = activityWeeks([day('2026-11-23', 10)], '2026-11-25', 53)
    expect(weeks).toHaveLength(53)
    expect(weeks.at(-1)!.start).toBe('2026-11-22')
    expect(weeks.at(-1)!.days.map(entry => entry?.totalTokens ?? null)).toEqual([0, 10, 0, 0, null, null, null])
    expect(weeks[0]!.days.every(entry => entry !== null)).toBe(true)
  })
})

describe('activity', () => {
  it('gives each view a value for every cell of the same grid', () => {
    // Columns start on Sundays: 2026-11-15 and 2026-11-22; 2026-11-25 is the last day shown.
    const weeks = activityWeeks([day('2026-11-16', 3), day('2026-11-23', 10), day('2026-11-24', 5)], '2026-11-25', 2)
    expect(activityValues(weeks, 'daily')).toEqual([[0, 3, 0, 0, 0, 0, 0], [0, 10, 5, 0, null, null, null]])
    expect(activityValues(weeks, 'weekly')).toEqual([[3, 3, 3, 3, 3, 3, 3], [15, 15, 15, 15, null, null, null]])
    expect(activityValues(weeks, 'cumulative')).toEqual([[0, 3, 3, 3, 3, 3, 3], [3, 13, 18, 18, null, null, null]])
  })

  it('scales levels to the busiest value shown', () => {
    expect([0, 1, 25, 26, 100].map(value => activityLevel(value, 100))).toEqual([0, 1, 1, 2, 4])
    expect(activityLevel(5, 0)).toBe(0)
  })

  it('totals tokens, active days, and the longest run of active days', () => {
    const series = dailySeries([day('2026-11-20', 5), day('2026-11-21', 5), day('2026-11-22', 5), day('2026-11-25', 7)], '2026-11-25', 7)
    expect(activitySummary(series)).toEqual({ totalTokens: 22, activeDays: 4, longestStreak: 3 })
  })

  it('writes token counts in compact form', () => {
    expect([950, 58_500, 1_250_000].map(compactTokens)).toEqual(['950', '58.5K', '1.3M'])
  })
})

describe('balance', () => {
  it('projects whole days at the 30-day average and has no projection without spend', () => {
    expect(daysLeft('3329.61', '1.41')).toBe(70_842)
    expect(daysLeft('10', '30')).toBe(10)
    expect(daysLeft('0', '30')).toBe(0)
    expect(daysLeft('100', '0')).toBeNull()
  })

  it('warns strictly below the threshold', () => {
    expect(lowBalance('9.99', 10)).toBe(true)
    expect(lowBalance('10', 10)).toBe(false)
  })
})
