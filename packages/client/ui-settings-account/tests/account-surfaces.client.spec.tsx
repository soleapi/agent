// @vitest-environment jsdom
/** The account page panels and the sidebar entry render the usage report and wallet as the design orders them. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { AccountView, SoleapiUsage, SoleapiUsagePeriod } from '@deepseek-ai/dsh-deepseek-account/types'
import { AccountSection, type AccountSectionProps, type AccountSnapshot } from '../src/client/AccountSection.tsx'
import { AccountMenu, type AccountMenuProps } from '../src/client/AccountMenu.tsx'
import { en, type AccountKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

const t = (key: AccountKey, params?: Record<string, unknown>) => en[key].replace(/\{(\w+)\}/g, (match, name: string) => {
  const value = params?.[name]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : match
})

const links = {
  consoleUrl: 'https://soleapi.test/console', usageUrl: 'https://soleapi.test/console/usage',
  walletUrl: 'https://soleapi.test/console/wallet', topUpUrl: 'https://soleapi.test/console/wallet?utm_source=soleapi-agent',
}
const view: AccountView = { status: 'credential-stored', links, attempt: null }
const period = (cost: string, requests: number, totalTokens: number, topModels: SoleapiUsagePeriod['topModels'] = []) =>
  ({ cost, requests, totalTokens, topModels })
const usage: SoleapiUsage = {
  today: period('0.28', 4, 9_000),
  last7d: period('0.31', 21, 58_500),
  last30d: period('1.41', 60, 210_000, [{ modelName: 'grok-imagine-video-1.5', cost: '0.80' }, { modelName: 'claude-opus-5', cost: '0.28' }]),
  timezone: 'UTC',
}

function snapshot(balance: string, report: SoleapiUsage | undefined): AccountSnapshot {
  return {
    view, avatar: undefined, failed: false,
    details: {
      profile: { status: 'ready', value: { id: null, name: 'Ada', contact: 'a****@soleapi.test' } },
      balance: { status: 'ready', value: [{ currency: 'CNY', balance }], ...report === undefined ? {} : { soleapiUsage: report } },
    },
  }
}

function operations(account: AccountSnapshot) {
  return {
    t, avatarFailed: vi.fn(), lowBalanceCredits: 10, refreshAccount: vi.fn(async () => {}),
    contactUs: vi.fn(), showLogin: vi.fn(),
    start: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    hasRunningAccountTasks: vi.fn(async () => false), signOut: vi.fn(async () => {}),
    useAccount: <S,>(select: (value: AccountSnapshot) => S) => select(account),
    useTheme: <S,>(select: (value: { active: { colorScheme: 'light' } }) => S) => select({ active: { colorScheme: 'light' } }),
    useLocale: <S,>(select: (value: { active: string }) => S) => select({ active: 'en' }),
  }
}

function renderSection(account: AccountSnapshot) {
  render(<AccountSection {...{ ...operations(account), close: vi.fn() } as AccountSectionProps} />)
}

it('shows the wallet, its CNY equivalent, 30-day spend, and the capped days-left projection', () => {
  renderSection(snapshot('3329.61', usage))
  const wallet = screen.getByRole('region', { name: 'Wallet balance' })
  expect(wallet.textContent).toContain('3,329.61Credits')
  expect(wallet.textContent).toContain('≈ ¥3,329.61')
  expect(wallet.textContent).toContain('Spent in the last 30 days1.41')
  expect(wallet.textContent).toContain('365+ days')
  expect(within(wallet).getByRole('link', { name: /Top up/ }).getAttribute('href')).toBe(links.topUpUrl)
  expect(within(wallet).getByRole('link', { name: /Open wallet/ }).getAttribute('href')).toBe(links.walletUrl)
})

it('projects days left below the cap and shows no projection without 30-day spend', () => {
  renderSection(snapshot('10', { ...usage, last30d: period('30', 1, 1) }))
  expect(screen.getByRole('region', { name: 'Wallet balance' }).textContent).toContain('10 days')
  cleanup()
  renderSection(snapshot('10', { ...usage, last30d: period('0', 0, 0) }))
  expect(screen.getByRole('region', { name: 'Wallet balance' }).textContent).toContain('Balance lasts about—')
})

it('renders token activity only when the report carries daily usage, and keeps the wallet free of daily bars', () => {
  vi.useFakeTimers({ now: new Date('2026-11-28T12:00:00Z'), toFake: ['Date'] })
  renderSection(snapshot('100', usage))
  expect(screen.queryByRole('region', { name: 'Token activity' })).toBeNull()
  cleanup()
  renderSection(snapshot('100', { ...usage, daily: [{ date: '2026-11-27', requests: 3, totalTokens: 4_200, cost: '0.02' }] }))
  const activity = screen.getByRole('region', { name: 'Token activity' })
  expect(within(activity).getByRole('img', { name: 'Daily token usage over the last 12 months' })).toBeTruthy()
  expect(activity.textContent).toContain('4.2K tokens this year')
  expect(activity.textContent).toContain('Active 1 days')
  expect(screen.getByRole('region', { name: 'Wallet balance' }).querySelector('[role="img"]')).toBeNull()
})

it('shows every activity view as the same heatmap and changes only what a cell measures', () => {
  vi.useFakeTimers({ now: new Date('2026-11-28T12:00:00Z'), toFake: ['Date'] })
  renderSection(snapshot('100', { ...usage, daily: [
    { date: '2026-11-23', requests: 1, totalTokens: 1_000, cost: '0.01' },
    { date: '2026-11-27', requests: 3, totalTokens: 4_200, cost: '0.02' },
  ] }))
  const activity = screen.getByRole('region', { name: 'Token activity' })
  const cell = (title: string) => {
    const found = [...activity.querySelectorAll('[title]')].find(element => element.getAttribute('title') === title)
    expect(found, title).toBeDefined()
    return found!
  }
  const grid = within(activity).getByRole('img', { name: 'Daily token usage over the last 12 months' })
  const cells = grid.querySelectorAll('[data-level]').length
  fireEvent.mouseEnter(cell('Nov 27 · 4.2K tokens'))
  expect(activity.textContent).toContain('Nov 27 · 4.2K tokens')

  fireEvent.click(within(activity).getByRole('button', { name: 'Weekly' }))
  const weekly = within(activity).getByRole('img', { name: 'Weekly token usage over the last 12 months' })
  expect(weekly.querySelectorAll('[data-level]')).toHaveLength(cells)
  // Every day of the week shows the week's total, so a quiet day shares its busy neighbour's level.
  expect(cell('Nov 24 · 5.2K tokens that week').getAttribute('data-level')).toBe('4')

  fireEvent.click(within(activity).getByRole('button', { name: 'Cumulative' }))
  expect(within(activity).getByRole('img', { name: 'Cumulative token usage over the last 12 months' })).toBeTruthy()
  expect(cell('Nov 24 · 1K tokens to date').getAttribute('data-level')).toBe('1')
  expect(cell('Nov 28 · 5.2K tokens to date').getAttribute('data-level')).toBe('4')
})

it('shows identity in its own card with sign-out as a destructive text action', () => {
  renderSection(snapshot('100', usage))
  const signOut = screen.getByRole('button', { name: 'Sign out' })
  const card = signOut.closest('header')!
  expect(card.textContent).toContain('Ada')
  expect(card.textContent).toContain('a****@soleapi.test')
  expect(within(card).getByRole('link', { name: /Manage account/ }).getAttribute('href')).toBe(links.consoleUrl)
})

it('switches the usage overview between windows, starting at the last 7 days', () => {
  renderSection(snapshot('100', usage))
  const overview = screen.getByRole('region', { name: 'Usage overview' })
  expect(overview.textContent).toContain('Requests21')
  expect(overview.textContent).toContain('Total tokens58.5K')
  fireEvent.click(within(overview).getByRole('button', { name: 'Today' }))
  expect(overview.textContent).toContain('Requests4')
  expect(overview.textContent).toContain('Total spend0.28')
})

it('lists the 30-day top models with their share of the 30-day spend', () => {
  renderSection(snapshot('100', usage))
  const rows = within(screen.getByRole('region', { name: 'Top models in the last 30 days' })).getAllByRole('row').slice(1)
  expect(rows.map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent).filter(Boolean)))
    .toEqual([['grok-imagine-video-1.5', '0.80', '57%'], ['claude-opus-5', '0.28', '20%']])
})

function renderMenu(account: AccountSnapshot, openSettings = vi.fn()) {
  const props = { ...operations(account), wide: true, settingsOpen: false, openSettings, openOnboarding: vi.fn() }
  render(<AccountMenu {...props as AccountMenuProps} />)
  return openSettings
}

it('shows the balance in the sidebar entry and warns below the configured threshold', () => {
  renderMenu(snapshot('3329.61', usage))
  expect(screen.getByRole('button', { name: 'Account: Ada, 3,329.61 Credits' }).textContent).toBe('AAda3,329.61 Credits')
  cleanup()
  renderMenu(snapshot('9.50', usage))
  expect(screen.getByRole('button', { expanded: false }).textContent).toContain('9.50 CreditsRunning low')
})

it('opens a menu of identity and actions without the wallet, and opens the account page', () => {
  const openSettings = renderMenu(snapshot('3329.61', usage))
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  const menu = screen.getByRole('menu')
  expect(menu.textContent).toContain('a****@soleapi.test')
  expect(menu.textContent).not.toContain('3,329.61')
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Account & usage', 'Settings', 'Feedback', 'Sign out'])
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Account & usage' }))
  expect(openSettings).toHaveBeenCalledExactlyOnceWith('account')
})

it('offers sign-in from a card when signed out', () => {
  const account: AccountSnapshot = { view: { status: 'signed-out', links, attempt: null }, details: undefined, avatar: undefined, failed: false }
  const props = renderMenu(account)
  expect(props).not.toHaveBeenCalled()
  const card = screen.getByRole('region', { name: 'Sign in to get started' })
  expect(within(card).getByRole('button', { name: 'Sign in with SoleAPI' })).toBeTruthy()
})
