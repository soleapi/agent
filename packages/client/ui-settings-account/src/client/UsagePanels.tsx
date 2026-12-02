/** Wallet, activity, usage, and top-model panels of the account page; each renders from one usage report. */
import { useMemo, useState } from 'react'
import { Big } from 'big.js'
import { IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountLinks, SoleapiUsage, SoleapiUsagePeriod } from '@deepseek-ai/dsh-deepseek-account/types'
import type { AccountKey } from './locales.ts'
import { formatBalance } from './formatBalance.ts'
import {
  activityLevel, activitySummary, activityValues, activityWeeks, addDays, compactTokens, daysLeft, localDate,
  type ActivityMode, type UsageDay,
} from './usage.ts'
import { ArrowRightIcon, WalletIcon } from './icons.tsx'
import css from './AccountSection.module.css'

type Translate = (key: AccountKey, params?: Record<string, unknown>) => string

/** Weeks the activity heatmap shows. */
const ACTIVITY_WEEKS = 53
/** Days at which the balance projection stops counting. */
const DAYS_LEFT_CAP = 365
const PERIODS = ['today', 'last7d', 'last30d'] as const
type Period = typeof PERIODS[number]

/**
 * Format a date for display in the UI language.
 * @param locale - active UI locale.
 * @param date - calendar date.
 * @param options - Intl date fields.
 * @returns localized text.
 */
function formatDate(locale: string, date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

/**
 * The blue wallet card: balance, its CNY equivalent, 30-day spend, and projected days left.
 * @param props - wallet balance, usage report, account links, and copy.
 * @returns the wallet card.
 */
export function WalletCard({ balance, usage, links, t }: {
  balance: string
  usage: SoleapiUsage | undefined
  links: AccountLinks
  t: Translate
}) {
  const remaining = usage === undefined ? null : daysLeft(balance, usage.last30d.cost)
  return <section className={css.wallet} aria-label={t('wallet')}>
    <div className={css.walletHeader}>
      <span className={css.walletLabel}><WalletIcon />{t('wallet')}</span>
      <span className={css.walletActions}>
        <a className={css.walletLink} href={links.walletUrl} target="_blank" rel="noreferrer">{t('openWallet')}<ArrowRightIcon /></a>
        <a className={css.walletTopUp} href={links.topUpUrl} target="_blank" rel="noreferrer">
          <IconPlusOutlineRegular size={13} />{t('topUp')}
        </a>
      </span>
    </div>
    <div className={css.walletBody}>
      <div className={css.walletAmount}>
        <span className={css.walletFigure}>
          <span className={css.walletNumber}>{formatBalance(balance, '')}</span>
          <span className={css.walletUnit}>{t('credits')}</span>
        </span>
        <span className={css.walletCny}>{t('approxCny', { amount: formatBalance(balance, '¥') })}</span>
      </div>
      {usage !== undefined && <div className={css.walletTiles}>
        <div className={css.walletTile}>
          <span className={css.walletTileLabel}>{t('last30dSpend')}</span>
          <span className={css.walletTileValue}>{formatBalance(usage.last30d.cost, '')}</span>
        </div>
        <div className={css.walletTile}>
          <span className={css.walletTileLabel}>{t('daysLeft')}</span>
          <span className={css.walletTileValue}>{remaining === null ? t('noEstimate')
            : remaining > DAYS_LEFT_CAP ? t('daysOver', { days: DAYS_LEFT_CAP }) : t('days', { days: remaining })}</span>
        </div>
      </div>}
    </div>
  </section>
}

/** Copy keys of each activity view, in segment order: its segment, its grid, and one cell's value. */
const ACTIVITY_MODE_KEYS: Readonly<Record<ActivityMode, { segment: AccountKey; grid: AccountKey; cell: AccountKey }>> = {
  daily: { segment: 'activityDaily', grid: 'activityGrid', cell: 'activityDay' },
  weekly: { segment: 'activityWeekly', grid: 'activityGridWeekly', cell: 'activityWeek' },
  cumulative: { segment: 'activityTotal', grid: 'activityGridCumulative', cell: 'activityCumulative' },
}
const ACTIVITY_MODES = Object.keys(ACTIVITY_MODE_KEYS) as ActivityMode[]

/**
 * The yearly token heatmap; every view keeps the same weeks-by-days grid and changes only what a cell measures.
 * Rendered only when the report carries daily usage.
 * @param props - daily usage, the report's last local day, UI locale, and copy.
 * @returns the activity panel.
 */
export function TokenActivity({ daily, today, locale, t }: {
  daily: NonNullable<SoleapiUsage['daily']>
  today: string
  locale: string
  t: Translate
}) {
  const [mode, setMode] = useState<ActivityMode>('daily')
  const [hover, setHover] = useState<string>()
  const weeks = useMemo(() => activityWeeks(daily, today, ACTIVITY_WEEKS), [daily, today])
  const days = useMemo(() => weeks.flatMap(week => week.days.filter((day): day is UsageDay => day !== null)), [weeks])
  const values = useMemo(() => activityValues(weeks, mode), [weeks, mode])
  const summary = activitySummary(days)
  const max = Math.max(0, ...values.flat().map(value => value ?? 0))
  const keys = ACTIVITY_MODE_KEYS[mode]
  const months = weeks.map((week, index, all) => {
    const previous = all[index - 1]
    return previous !== undefined && week.start.slice(5, 7) !== previous.start.slice(5, 7)
      ? formatDate(locale, week.start, { month: 'short' }) : ''
  })
  const cellLabel = (day: UsageDay, value: number) => t(keys.cell, {
    date: formatDate(locale, day.date, { month: 'short', day: 'numeric' }), tokens: compactTokens(value),
  })
  // Monday, Wednesday, and Friday label the second, fourth, and sixth rows.
  const weekdays = [1, 3, 5].map(offset => formatDate(locale, addDays('2023-01-01', offset), { weekday: 'narrow' }))
  return <section className={css.card} aria-label={t('activity')}>
    <div className={css.cardHeader}>
      <div className={css.cardTitleGroup}>
        <h2 className={css.cardTitle}>{t('activity')}</h2>
        <span className={css.caption} aria-live="polite">{hover ?? t('activityHint')}</span>
      </div>
      <div className={css.segmented} role="group" aria-label={t('activityMode')}>
        {ACTIVITY_MODES.map(id => <button key={id} type="button" className={css.segment} aria-pressed={mode === id}
          onClick={() => { setMode(id); setHover(undefined) }}>{t(ACTIVITY_MODE_KEYS[id].segment)}</button>)}
      </div>
    </div>
    <div className={css.heatmap}>
      <div className={css.heatmapGrid} role="img" aria-label={t(keys.grid)} onMouseLeave={() => { setHover(undefined) }}>
        {['', weekdays[0], '', weekdays[1], '', weekdays[2], ''].map((label, row) =>
          <span key={`weekday-${row}`} className={css.weekday} aria-hidden="true">{label}</span>)}
        {weeks.map((week, column) => week.days.map((day, row) => {
          const value = values[column]?.[row] ?? null
          if (day === null || value === null) return <span key={`${week.start}-${row}`} className={css.cell} data-level="none" />
          const label = cellLabel(day, value)
          return <span key={day.date} className={css.cell} data-level={activityLevel(value, max)} title={label}
            onMouseEnter={() => { setHover(label) }} />
        }))}
      </div>
      <div className={css.months} aria-hidden="true">
        <span />
        {months.map((label, column) => <span key={weeks[column]?.start} className={css.month}>{label}</span>)}
      </div>
    </div>
    <div className={css.activityFooter}>
      <span className={css.activityStats}>
        <span>{t('activityYearTokens', { tokens: compactTokens(summary.totalTokens) })}</span>
        <span>{t('activityActiveDays', { days: summary.activeDays })}</span>
        <span>{t('activityStreak', { days: summary.longestStreak })}</span>
      </span>
      <span className={css.legend} aria-hidden="true">
        {t('activityLess')}
        {[0, 1, 2, 3, 4].map(level => <span key={level} className={css.legendCell} data-level={level} />)}
        {t('activityMore')}
      </span>
    </div>
  </section>
}

/**
 * Requests, tokens, and spend of the chosen window, with each window's spend compared on a shared scale.
 * @param props - usage report, UI locale, and copy.
 * @returns the usage overview panel.
 */
export function UsageOverview({ usage, locale, t }: { usage: SoleapiUsage; locale: string; t: Translate }) {
  const [period, setPeriod] = useState<Period>('last7d')
  const current: SoleapiUsagePeriod = usage[period]
  const scale = PERIODS.reduce((max, key) => { const cost = new Big(usage[key].cost); return cost.gt(max) ? cost : max }, new Big(0))
  const requests = new Intl.NumberFormat(locale).format(current.requests)
  return <section className={css.card} aria-label={t('overview')}>
    <div className={css.cardHeader}>
      <h2 className={css.cardTitle}>{t('overview')}</h2>
      <div className={css.segmented} role="group" aria-label={t('overviewPeriod')}>
        {PERIODS.map(key => <button key={key} type="button" className={css.segment} aria-pressed={period === key}
          onClick={() => { setPeriod(key) }}>{t(key)}</button>)}
      </div>
    </div>
    <div className={css.stats}>
      <div className={css.stat}><span className={css.statLabel}>{t('requests')}</span><span className={css.statValue}>{requests}</span></div>
      <div className={css.stat}><span className={css.statLabel}>{t('totalTokens')}</span><span className={css.statValue}>{compactTokens(current.totalTokens)}</span></div>
      <div className={css.stat}><span className={css.statLabel}>{t('totalSpend')}</span><span className={css.statValue}>{formatBalance(current.cost, '')}</span></div>
    </div>
    <div className={css.periodBars}>
      {PERIODS.map(key => <div key={key} className={css.periodBar}>
        <div className={css.periodBarTop}>
          <span className={css.periodBarLabel}>{t(key)}</span>
          <span className={css.mono}>{formatBalance(usage[key].cost, '')}</span>
        </div>
        <div className={css.track} aria-hidden="true">
          <span className={css.fill} data-current={key === period}
            style={{ width: `${scale.eq(0) ? 0 : Math.max(Number(new Big(usage[key].cost).div(scale).times(100).toFixed(2)), 2)}%` }} />
        </div>
      </div>)}
    </div>
  </section>
}

/**
 * The 30-day top models as a table of spend and share of the 30-day total.
 * @param props - 30-day window and copy.
 * @returns the model table, or nothing when the window lists no model.
 */
export function TopModels({ period, t }: { period: SoleapiUsagePeriod; t: Translate }) {
  if (period.topModels.length === 0) return null
  const total = new Big(period.cost)
  const share = (cost: string) => total.eq(0) ? 0 : Number(new Big(cost).div(total).times(100).toFixed(1))
  return <section className={css.card} data-flush="true" aria-label={t('topModels')}>
    <div className={css.tableHeader}>
      <h2 className={css.cardTitle}>{t('topModels')}</h2>
      <span className={css.mono}>{t('topModelsTotal', { amount: formatBalance(period.cost, '') })}</span>
    </div>
    <table className={css.table}>
      <thead>
        <tr><th scope="col">{t('model')}</th><th scope="col">{t('share')}</th><th scope="col">{t('spend')}</th><th scope="col">{t('percent')}</th></tr>
      </thead>
      <tbody>
        {period.topModels.map(model => <tr key={model.modelName}>
          <td className={css.modelName}>{model.modelName}</td>
          <td><span className={css.track} aria-hidden="true"><span className={css.fill} data-current="true"
            style={{ width: `${Math.max(share(model.cost), 2)}%` }} /></span></td>
          <td className={css.number}>{formatBalance(model.cost, '')}</td>
          <td className={css.number} data-muted="true">{t('percentValue', { value: Math.round(share(model.cost)) })}</td>
        </tr>)}
      </tbody>
    </table>
  </section>
}

/**
 * The local day the report ends on.
 * @param usage - usage report.
 * @param now - current instant.
 * @returns today in the report's zone.
 */
export function usageToday(usage: SoleapiUsage | undefined, now: Date): string {
  return localDate(usage?.timezone, now)
}
