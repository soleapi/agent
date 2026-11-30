/** Pure derivations of the SoleAPI usage report shown by the account page and the sidebar entry. */
import { Big } from 'big.js'
import type { SoleapiUsageDay } from '@deepseek-ai/dsh-deepseek-account/types'

const DAY = 86_400_000

/** One local day of a zero-filled series; `cost` stays a decimal string. */
export interface UsageDay {
  readonly date: string
  readonly requests: number
  readonly totalTokens: number
  readonly cost: string
}

/**
 * The local calendar date of an instant in a zone.
 * @param timeZone - IANA zone of the usage report; absent uses UTC, which the site also falls back to.
 * @param now - instant to place.
 * @returns the date in `YYYY-MM-DD` form.
 */
export function localDate(timeZone: string | undefined, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  } catch (_unknownZone) {
    // A zone this runtime does not know falls back to UTC, as the site does for an unknown user zone.
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  }
}

/**
 * Shift a `YYYY-MM-DD` date by whole days.
 * @param date - calendar date.
 * @param days - signed day count.
 * @returns the shifted date.
 */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
}

/**
 * Day of the week of a calendar date.
 * @param date - calendar date.
 * @returns 0 for Sunday through 6 for Saturday.
 */
export function weekday(date: string): number {
  return new Date(Date.parse(`${date}T00:00:00Z`)).getUTCDay()
}

/**
 * The consecutive days ending at `end`, with days the report omits counted as zero.
 * @param daily - reported days with traffic.
 * @param end - last local day of the series.
 * @param length - number of days.
 * @returns `length` days, oldest first.
 */
export function dailySeries(daily: readonly SoleapiUsageDay[], end: string, length: number): UsageDay[] {
  const byDate = new Map(daily.map(day => [day.date, day]))
  return Array.from({ length }, (_, index) => {
    const date = addDays(end, index - length + 1)
    const day = byDate.get(date)
    return day === undefined ? { date, requests: 0, totalTokens: 0, cost: '0' } : { date, requests: day.requests, totalTokens: day.totalTokens, cost: day.cost }
  })
}

/** One heatmap column: a Sunday-to-Saturday week, with days after the report's last day absent. */
export interface ActivityWeek {
  /** Sunday of the week. */
  readonly start: string
  readonly days: readonly (UsageDay | null)[]
}

/**
 * Arrange the year of days ending at `end` into week columns.
 * @param daily - reported days with traffic.
 * @param end - last local day shown.
 * @param weeks - number of columns.
 * @returns columns oldest first, each holding seven days or null after `end`.
 */
export function activityWeeks(daily: readonly SoleapiUsageDay[], end: string, weeks: number): ActivityWeek[] {
  const lastSunday = addDays(end, -weekday(end))
  const first = addDays(lastSunday, -(weeks - 1) * 7)
  const days = dailySeries(daily, end, (weeks - 1) * 7 + weekday(end) + 1)
  const byDate = new Map(days.map(day => [day.date, day]))
  return Array.from({ length: weeks }, (_, column) => {
    const start = addDays(first, column * 7)
    return { start, days: Array.from({ length: 7 }, (__, row) => byDate.get(addDays(start, row)) ?? null) }
  })
}

/** What a heatmap cell measures: its day, its whole week, or the running total through its day. */
export type ActivityMode = 'daily' | 'weekly' | 'cumulative'

/**
 * The value each heatmap cell shows in a view; every view keeps the same weeks-by-days grid.
 * @param weeks - heatmap columns, oldest first.
 * @param mode - daily tokens, the week's total on every day of that week, or the running total through the day.
 * @returns one value per cell in column order, null where the column has no day.
 */
export function activityValues(weeks: readonly ActivityWeek[], mode: ActivityMode): (number | null)[][] {
  let running = 0
  return weeks.map((week) => {
    const total = week.days.reduce((sum, day) => sum + (day?.totalTokens ?? 0), 0)
    return week.days.map((day) => {
      if (day === null) return null
      running += day.totalTokens
      return mode === 'weekly' ? total : mode === 'cumulative' ? running : day.totalTokens
    })
  })
}

/**
 * Intensity of a value relative to the busiest value shown.
 * @param value - token count of one day or week.
 * @param max - largest value shown.
 * @returns 0 for no activity, otherwise 1 to 4.
 */
export function activityLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || max <= 0) return 0
  return Math.min(4, Math.max(1, Math.ceil(value / max * 4))) as 1 | 2 | 3 | 4
}

/**
 * Totals of a day series.
 * @param days - zero-filled days, oldest first.
 * @returns total tokens, days with requests, and the longest run of consecutive days with requests.
 */
export function activitySummary(days: readonly UsageDay[]): { totalTokens: number; activeDays: number; longestStreak: number } {
  let totalTokens = 0
  let activeDays = 0
  let longestStreak = 0
  let run = 0
  for (const day of days) {
    totalTokens += day.totalTokens
    if (day.requests > 0) { activeDays++; run++; longestStreak = Math.max(longestStreak, run) } else run = 0
  }
  return { totalTokens, activeDays, longestStreak }
}

/**
 * Days the balance lasts at the average daily spend of the last 30 days.
 * @param remaining - wallet balance in Credits.
 * @param last30dCost - spend of the last 30 days in Credits.
 * @returns whole days, or null when there was no spend to project from.
 */
export function daysLeft(remaining: string, last30dCost: string): number | null {
  const spend = new Big(last30dCost)
  if (spend.lte(0)) return null
  const balance = new Big(remaining)
  if (balance.lte(0)) return 0
  return Number(balance.times(30).div(spend).round(0, Big.roundDown).toString())
}

/**
 * Whether a wallet balance is below the configured warning threshold.
 * @param balance - wallet balance in Credits.
 * @param threshold - configured threshold in Credits.
 * @returns true below the threshold.
 */
export function lowBalance(balance: string, threshold: number): boolean {
  return new Big(balance).lt(threshold)
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

/**
 * Short token count, the unit-free form the usage panels share (`58.5K`, `1.2M`).
 * @param tokens - token count.
 * @returns compact text.
 */
export function compactTokens(tokens: number): string {
  return compact.format(tokens)
}
