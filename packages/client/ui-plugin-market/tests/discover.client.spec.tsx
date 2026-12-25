// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { MarketListingEntry, MarketListingVersion, MarketSearchResult } from '@deepseek-ai/dsh-api-remotes/client'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { DiscoverSection, type DiscoverSectionProps } from '../src/client/DiscoverSection.tsx'
import type { DetailsState, DiscoverState, ListingState } from '../src/client/market-store.ts'
import { INITIAL_QUERY, type DiscoverQuery } from '../src/client/presentation.ts'
import { en, zh, type PluginMarketLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

function translator(dictionary: Record<PluginMarketLocaleKey, string>): DiscoverSectionProps['t'] {
  return ((key: PluginMarketLocaleKey, params?: Record<string, string>): string =>
    Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), dictionary[key])) as DiscoverSectionProps['t']
}

const A = 'https://a.example/index.json'
const B = 'https://b.example/index.json'
const COMMIT = '0123456789abcdef0123456789abcdef01234567'

function release(name: string, version: string, fields: Partial<MarketListingVersion> = {}): MarketListingVersion {
  return {
    version, publishTimestamp: 1790476800, source: { type: 'npm' }, engines: {},
    install: { spec: `${name}@${version}` }, compatibility: { compatible: true }, update: false, ...fields,
  }
}

const INCOMPATIBLE = { compatible: false, runtimeVersion: '0.2.0', requirements: { 'engines.dsh': '0.1.0' } } as const

function entry(
  name: string, fields: Partial<MarketListingEntry> = {}, metadata: Partial<MarketListingEntry['metadata']> = {},
  version: Partial<MarketListingVersion> = {},
): MarketListingEntry {
  const only = release(name, '1.0.0', version)
  return {
    name, versions: [only], ...installableDefault(only), installation: { status: 'not-installed' },
    ...fields, metadata: { keywords: [], labels: [], sortKeys: {}, ...metadata },
  }
}

function installableDefault(version: MarketListingVersion): { defaultVersion?: string } {
  return version.compatibility.compatible ? { defaultVersion: version.version } : {}
}

const LISTING: MarketSearchResult = {
  url: A,
  fetchedAt: 1,
  total: 6,
  nextOffset: null,
  title: { en: 'Alpha index', zh: '甲索引' },
  metadata: {
    categories: { tools: { title: 'Tools' }, themes: { title: 'Themes' } },
    labels: { official: { title: 'Official' }, beta: { title: 'Beta' } },
    sortKeys: { downloads: { title: 'Downloads', order: 'desc' } },
  },
  entries: [
    entry('dsh-a', {
      title: { en: 'Alpha', zh: '甲' }, description: 'Does A', author: 'Jane', icon: 'https://cdn.example/a.png',
      homepage: 'https://example.com/alpha#readme', repository: { url: 'https://github.com/o/plugins', directory: 'packages/a' },
    }, { category: 'tools', labels: ['official', 'beta'], sortKeys: { downloads: 1 } }, {
      source: { type: 'npm', registry: 'https://r.example/' }, install: { spec: 'dsh-a@1.0.0', registry: 'https://r.example/' },
    }),
    entry('dsh-b', { installation: { status: 'installed', installedVersion: '1.0.0' } }, { category: 'themes', labels: ['official'], sortKeys: { downloads: 9 } }, {
      publishTimestamp: 1790000000, source: { type: 'git', url: 'https://github.com/o/r', commit: COMMIT, path: 'packages/b' },
    }),
    entry('dsh-c', { installation: { status: 'update-available', installedVersion: '0.9.0' }, repository: { url: 'https://git.example/o/c' } }),
    entry('dsh-f', { installation: { status: 'provided' } }, {}, { source: { type: 'git', url: 'https://github.com/o/f', commit: COMMIT } }),
    entry('dsh-g', {}, {}, { compatibility: { ...INCOMPATIBLE, exempted: false } }),
    entry('dsh-h', {}, {}, { compatibility: { ...INCOMPATIBLE, exempted: true } }),
  ],
}

const READY: DiscoverState = {
  status: 'ready', indexes: [{ url: A, title: LISTING.title }, { url: B }], selected: A,
  listing: { url: A, query: INITIAL_QUERY, status: 'ready', value: LISTING, answered: INITIAL_QUERY, failure: null },
}

function renderTab(state: Partial<DiscoverState> = {}, dictionary: Record<PluginMarketLocaleKey, string> = en) {
  const store = createSnapshotStore<DiscoverState>({ ...READY, ...state })
  const language = dictionary === en ? 'en' : 'zh'
  const locale = createSnapshotStore<LocaleSnapshot>({ active: language, locales: [], revision: 0 })
  const actions = {
    ensure: vi.fn(), reload: vi.fn(), select: vi.fn(), search: vi.fn(), more: vi.fn(), refresh: vi.fn(), retry: vi.fn(),
    loadDetail: vi.fn(), retryDetail: vi.fn(), detailImage: vi.fn(() => undefined),
  }
  const install = vi.fn()
  const update = vi.fn()
  const openPackage = vi.fn()
  let subpage: Parameters<DiscoverSectionProps['setSubpage']>[0] = null
  const setSubpage = vi.fn((next: typeof subpage) => { subpage = next })
  const props = {
    t: translator(dictionary), install, update, openPackage, setSubpage, ...actions,
    resolveText: (text: string | Record<string, string>) => typeof text === 'string' ? text : text[language] ?? text.en,
    useDiscover: bindSnapshotSelector(store),
    useLocale: bindSnapshotSelector(locale),
    useDetails: bindSnapshotSelector(createSnapshotStore<DetailsState>({})),
  } as DiscoverSectionProps
  render(<DiscoverSection {...props} />)
  const set = (next: Partial<DiscoverState>): void => { act(() => { store.set({ ...store.getSnapshot(), ...next }) }) }
  /** Show the selected listing answering `query`, as the Controller publishes it. */
  const answer = (query: DiscoverQuery, value: Partial<MarketSearchResult> = {}): void => {
    set({ listing: { ...store.getSnapshot().listing as ListingState, query, value: { ...LISTING, ...value }, answered: query } })
  }
  /** Return to the list through the crumb the Plugins page shows for the opened entry. */
  const back = (): void => { act(() => { subpage?.onBack() }) }
  return { actions, install, update, openPackage, setSubpage, set, answer, back, subpage: () => subpage }
}

const names = (): string[] => Array.from(document.querySelectorAll('[data-market-entry]')).map(node => node.getAttribute('data-market-entry') ?? '')
const card = (name: string) => within(document.querySelector(`[data-market-entry="${name}"]`) as HTMLElement)
const openMenu = (name: RegExp | string): void => { fireEvent.click(screen.getByRole('button', { name })) }
const pick = (name: string): void => { fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(name) })) }

describe('DiscoverSection', () => {
  it('shows the list skeleton until the sources are read, and a retry when they cannot be', () => {
    const { actions, set } = renderTab({ status: 'loading' })
    expect(actions.ensure).toHaveBeenCalledOnce()
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    set({ status: 'error' })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe(en.sourcesFailed)
    expect(alert.querySelector('[data-state="error"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(actions.reload).toHaveBeenCalledOnce()
  })

  it('holds the source retry while loading, reports a repeat failure once and clears on recovery', () => {
    vi.useFakeTimers()
    try {
      const { actions, set } = renderTab({ status: 'error' })
      const retry = screen.getByRole('button', { name: en.retry })
      fireEvent.click(retry)
      set({ status: 'loading' })
      act(() => { vi.advanceTimersByTime(500) })
      fireEvent.click(retry)
      expect(actions.reload).toHaveBeenCalledOnce()
      expect(retry.getAttribute('aria-busy')).toBe('true')
      expect(retry.querySelector('[data-state="ongoing"]')).not.toBeNull()
      expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
      set({ status: 'error' })
      expect(screen.getAllByRole('alert')).toHaveLength(2)
      expect(retry).toHaveProperty('disabled', false)
      act(() => { vi.advanceTimersByTime(4500) })
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      fireEvent.click(retry)
      set({ status: 'error' })
      act(() => { vi.advanceTimersByTime(399) })
      expect(retry).toHaveProperty('disabled', true)
      act(() => { vi.advanceTimersByTime(1) })
      expect(screen.getAllByRole('alert')).toHaveLength(2)
      set({ status: 'loading' })
      expect(screen.queryByRole('alert')).toBeNull()
      set({ status: 'error' })
      fireEvent.click(screen.getByRole('button', { name: en.retry }))
      set({ status: 'ready', listing: null })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when the installation offers no plugin market', () => {
    renderTab({ indexes: [], selected: null, listing: null })
    expect(screen.getByText(en.emptyTitle)).toBeTruthy()
    expect(screen.getByText(en.emptyDescription)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lists entries with one action each: install after confirmation, or open the installed bundle', () => {
    const { install, openPackage } = renderTab()
    expect(names()).toEqual(['dsh-a', 'dsh-b', 'dsh-c', 'dsh-f', 'dsh-g', 'dsh-h'])
    expect(card('dsh-a').getByText('Official')).toBeTruthy()
    expect(card('dsh-a').getByText('Does A')).toBeTruthy()
    expect(card('dsh-a').getByText('1.0.0')).toBeTruthy()
    expect(card('dsh-a').getByText('Jane')).toBeTruthy()
    expect(card('dsh-c').getByText(/^Sep/)).toBeTruthy()
    fireEvent.click(card('dsh-a').getByRole('button', { name: 'Install Alpha' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Install "Alpha"?' }))
    expect(dialog.getByText('dsh-a@1.0.0')).toBeTruthy()
    expect(dialog.getByText('https://r.example/')).toBeTruthy()
    expect(dialog.getByText('Jane')).toBeTruthy()
    expect(dialog.getByText(en.installTrust)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(install).not.toHaveBeenCalled()
    fireEvent.click(card('dsh-a').getByRole('button', { name: 'Install Alpha' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.install }))
    expect(install).toHaveBeenCalledWith({ spec: 'dsh-a@1.0.0', title: 'Alpha', version: '1.0.0' })
    expect(screen.queryByRole('dialog')).toBeNull()
    for (const [name, label] of [['dsh-b', en.statusInstalled], ['dsh-c', en.statusUpdate], ['dsh-f', en.statusProvided]] as const) {
      fireEvent.click(card(name).getByRole('button', { name: `View ${name} in Installed` }))
      expect(card(name).getByText(label)).toBeTruthy()
      expect(openPackage).toHaveBeenLastCalledWith(name)
    }
    // An incompatible entry cannot be installed; an exempted one can, and its dialog says why.
    fireEvent.click(card('dsh-g').getByRole('button', { name: 'Install dsh-g' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(card('dsh-g').getByRole('button', { name: 'Install dsh-g' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(card('dsh-h').getByRole('button', { name: 'Install dsh-h' }))
    expect(within(screen.getByRole('dialog')).getByText(en.exempted)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('falls back to the default artwork when an icon fails to load', () => {
    renderTab()
    const image = document.querySelector('[data-market-entry="dsh-a"] img') as HTMLImageElement
    expect(image.getAttribute('loading')).toBe('lazy')
    fireEvent.error(image)
    expect(document.querySelector('[data-market-entry="dsh-a"] img')).toBeNull()
  })

  it('sends typed text after a pause, ordered by relevance, and offers that order only with text', () => {
    vi.useFakeTimers()
    try {
      const { actions, answer } = renderTab()
      const box = screen.getByRole('searchbox', { name: en.search })
      fireEvent.change(box, { target: { value: 'do' } })
      fireEvent.change(box, { target: { value: 'does a' } })
      act(() => { vi.advanceTimersByTime(249) })
      expect(actions.search).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      const typed = { ...INITIAL_QUERY, text: 'does a', sort: { kind: 'relevance' } } as const
      expect(actions.search).toHaveBeenCalledExactlyOnceWith(typed)
      answer(typed, { entries: LISTING.entries.slice(0, 1), total: 1 })
      expect(names()).toEqual(['dsh-a'])
      openMenu(/^Sort: Best match/)
      pick(en.sortDefault)
      expect(actions.search).toHaveBeenLastCalledWith({ ...typed, sort: { kind: 'index' } })
      answer({ ...typed, sort: { kind: 'index' } })
      openMenu(/^Sort: Default order/)
      pick(en.sortRelevance)
      expect(actions.search).toHaveBeenLastCalledWith(typed)
      fireEvent.change(box, { target: { value: '' } })
      act(() => { vi.advanceTimersByTime(250) })
      expect(actions.search).toHaveBeenLastCalledWith({ ...INITIAL_QUERY, sort: { kind: 'index' } })
      answer(INITIAL_QUERY)
      openMenu(/^Sort: Default order/)
      expect(screen.queryByRole('menuitem', { name: en.sortRelevance })).toBeNull()
      expect(actions.search).toHaveBeenCalledTimes(4)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('filters by category and labels, and tells an empty index from no matches', () => {
    const { actions, answer, set } = renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Themes' }))
    expect(actions.search).toHaveBeenLastCalledWith({ ...INITIAL_QUERY, category: 'themes' })
    answer({ ...INITIAL_QUERY, category: 'themes' })
    expect(screen.getByRole('button', { name: 'Themes' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en.allCategories }))
    expect(actions.search).toHaveBeenLastCalledWith(INITIAL_QUERY)
    openMenu(en.filter)
    pick('Beta')
    expect(actions.search).toHaveBeenLastCalledWith({ ...INITIAL_QUERY, labels: ['beta'], category: 'themes' })
    answer({ ...INITIAL_QUERY, labels: ['beta'] })
    expect(screen.getByRole('button', { name: 'Labels · 1' })).toBeTruthy()
    pick('Beta')
    expect(actions.search).toHaveBeenLastCalledWith(INITIAL_QUERY)
    pick('Official')
    expect(actions.search).toHaveBeenLastCalledWith({ ...INITIAL_QUERY, labels: ['beta', 'official'] })
    answer({ ...INITIAL_QUERY, labels: ['beta'] }, { entries: [], total: 0 })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
    // Clearing the filters keeps the filtered results' wording until the unfiltered answer arrives.
    set({ listing: { ...READY.listing as ListingState, status: 'loading', value: { ...LISTING, entries: [], total: 0 }, answered: { ...INITIAL_QUERY, labels: ['beta'] } } })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
    answer(INITIAL_QUERY, { entries: [], total: 0 })
    expect(screen.getByText(en.emptyIndex)).toBeTruthy()
  })

  it('sorts by publish date, an index sort key, either direction, and back to the index order', () => {
    const { actions, answer } = renderTab()
    openMenu(/^Sort: Default order/)
    pick(en.sortPublished)
    const published = { ...INITIAL_QUERY, sort: { kind: 'published', direction: 'desc' } } as const
    expect(actions.search).toHaveBeenLastCalledWith(published)
    answer(published)
    openMenu(/^Sort: Publish date/)
    pick(en.switchToAscending)
    expect(actions.search).toHaveBeenLastCalledWith({ ...INITIAL_QUERY, sort: { kind: 'published', direction: 'asc' } })
    answer({ ...INITIAL_QUERY, sort: { kind: 'published', direction: 'asc' } })
    openMenu(/^Sort: Publish date/)
    pick(en.switchToDescending)
    expect(actions.search).toHaveBeenLastCalledWith(published)
    openMenu(/^Sort:/)
    pick('Downloads')
    const downloads = { ...INITIAL_QUERY, sort: { kind: 'key', id: 'downloads', direction: 'desc' } } as const
    expect(actions.search).toHaveBeenLastCalledWith(downloads)
    answer(downloads)
    openMenu(/^Sort: Downloads/)
    pick(en.sortDefault)
    expect(actions.search).toHaveBeenLastCalledWith(INITIAL_QUERY)
    answer(INITIAL_QUERY)
    openMenu(/^Sort: Default order/)
    expect(screen.queryByRole('menuitem', { name: en.switchToAscending })).toBeNull()
    for (const name of [/^Sort:/, en.filter, /^Switch plugin index/]) {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      openMenu(name)
      expect(screen.getByRole('menu')).toBeTruthy()
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    openMenu(/^Switch plugin index/)
    openMenu(/^Switch plugin index/)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('switches indexes from the index menu, which offers no source management', () => {
    const { actions, set } = renderTab()
    openMenu('Switch plugin index, currently Alpha index')
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Alpha index', 'b.example'])
    pick('b.example')
    expect(actions.select).toHaveBeenCalledWith(B)
    // A listing whose source a newer source read no longer lists is named by its host.
    set({ indexes: [] })
    expect(screen.getByRole('button', { name: 'Switch plugin index, currently a.example' })).toBeTruthy()
  })

  it('keeps the Raw index title before its GitHub repository on the button and in the menu', () => {
    const url = 'https://raw.githubusercontent.com/acme/plugins/main/index.json'
    const other = 'git+ssh://git@github.com/acme/internal.git'
    const label = 'Alpha index · github:acme/plugins'
    const { actions } = renderTab({
      indexes: [{ url, title: LISTING.title }, { url: other, title: 'Internal plugins' }], selected: url,
      listing: { url, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, url }, answered: INITIAL_QUERY, failure: null },
    })
    const button = screen.getByRole('button', { name: `Switch plugin index, currently ${label}` })
    expect(button.getAttribute('title')).toBe(label)
    fireEvent.click(button)
    expect(screen.getByRole('menuitem', { name: label })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'github:acme/internal' }))
    expect(actions.select).toHaveBeenCalledWith(other)
  })

  it('distinguishes Git indexes in the same GitHub repository by ref and file path', () => {
    const url = 'git+https://github.com/acme/plugins.git'
    const other = 'git+ssh://git@github.com/acme/plugins.git?path=market%2Findex.json&ref=release%2Fstable'
    const label = 'github:acme/plugins · HEAD:index.json'
    const otherLabel = 'github:acme/plugins · release/stable:market/index.json'
    const listing: ListingState = {
      url, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, url }, answered: INITIAL_QUERY, failure: null,
    }
    const { actions, set } = renderTab({ indexes: [{ url }, { url: other }], selected: url, listing })
    openMenu(`Switch plugin index, currently ${label}`)
    expect(screen.getByRole('menuitem', { name: label })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: otherLabel }))
    expect(actions.select).toHaveBeenCalledWith(other)
    set({ selected: other, listing: { ...listing, url: other, value: { ...LISTING, url: other } } })
    const button = screen.getByRole('button', { name: `Switch plugin index, currently ${otherLabel}` })
    expect(button.getAttribute('title')).toBe(otherLabel)
  })

  it('opens an entry page under the page crumb with its overview, document, install command, and facts, and returns to the list', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { install, openPackage, actions, back, subpage } = renderTab({ listing: { ...READY.listing as ListingState, value: { ...LISTING, profile: 'desktop' } } })
    fireEvent.click(card('dsh-a').getByRole('button', { name: 'View Alpha' }))
    expect(subpage()?.title).toBe('Alpha')
    const detail = within(document.querySelector('[data-market-detail="dsh-a"]') as HTMLElement)
    expect(actions.loadDetail).toHaveBeenCalledWith({ url: A, name: 'dsh-a', version: '1.0.0', npm: true }, 'en')
    expect(detail.getByRole('status', { name: en.detailLoading })).toBeTruthy()
    const overview = within(detail.getByRole('region', { name: 'Alpha' }))
    expect(overview.getByRole('heading', { name: 'Alpha', level: 1 })).toBeTruthy()
    for (const value of ['v1.0.0', 'Jane', 'dsh-a', 'Does A', 'Tools', 'Official', 'Beta', 'Downloads 1', en.compatible]) {
      expect(overview.getByText(value)).toBeTruthy()
    }
    expect(overview.queryByRole('note')).toBeNull()
    const facts = within(detail.getByRole('region', { name: en.detailsTitle }))
    for (const value of ['Jane', 'Tools', 'dsh-a@1.0.0', 'https://r.example/', 'Alpha index']) expect(facts.getByText(value)).toBeTruthy()
    const homepage = facts.getByRole('link', { name: 'https://example.com/alpha#readme' })
    expect([homepage.getAttribute('href'), homepage.getAttribute('target'), homepage.getAttribute('rel')])
      .toEqual(['https://example.com/alpha#readme', '_blank', 'noopener noreferrer'])
    const repository = facts.getByRole('link', { name: 'https://github.com/o/plugins' })
    expect([repository.getAttribute('href'), repository.getAttribute('target')]).toEqual(['https://github.com/o/plugins', '_blank'])
    expect(facts.getByText(en.factSourceCode)).toBeTruthy()
    expect(facts.getByText('packages/a')).toBeTruthy()
    const installCard = within(detail.getByRole('region', { name: en.installInfoTitle }))
    expect(installCard.getByText('npm · r.example')).toBeTruthy()
    const command = 'sole plugin --profile desktop add dsh-a@1.0.0'
    expect(installCard.getByText(command)).toBeTruthy()
    expect(installCard.getByText('Run it in a terminal to install into the desktop profile.')).toBeTruthy()
    const copy = installCard.getByRole('button', { name: en.copyCommand })
    fireEvent.click(copy)
    await waitFor(() => { expect(copy.getAttribute('data-copied')).toBe('true') })
    expect(writeText).toHaveBeenCalledWith(command)
    openMenu(en.moreActions)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.copyCommand, en.openHomepage, en.openSourceCode])
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    pick(en.openSourceCode)
    expect(open).toHaveBeenCalledWith('https://github.com/o/plugins', '_blank', 'noopener,noreferrer')
    openMenu(en.moreActions)
    pick(en.openHomepage)
    expect(open).toHaveBeenLastCalledWith('https://example.com/alpha#readme', '_blank', 'noopener,noreferrer')
    open.mockRestore()
    openMenu(en.moreActions)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(overview.getByRole('button', { name: 'Install Alpha 1.0.0' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.install }))
    expect(install).toHaveBeenCalledOnce()
    back()
    expect(document.querySelector('[data-market-detail]')).toBeNull()
    expect(subpage()).toBeNull()
    fireEvent.click(card('dsh-b').getByRole('button', { name: 'View dsh-b' }))
    const git = within(document.querySelector('[data-market-detail="dsh-b"]') as HTMLElement)
    expect(actions.loadDetail).toHaveBeenLastCalledWith({ url: A, name: 'dsh-b', version: '1.0.0', npm: false }, 'en')
    expect(git.queryByRole('link')).toBeNull()
    for (const value of ['https://github.com/o/r', COMMIT, 'packages/b']) expect(git.getByText(value)).toBeTruthy()
    expect(within(git.getByRole('region', { name: 'dsh-b' })).getByText(en.statusInstalled)).toBeTruthy()
    expect(within(git.getByRole('region', { name: en.installedInfoTitle })).getByText('Git · github.com')).toBeTruthy()
    openMenu(en.moreActions)
    pick(en.manageInstalled)
    expect(openPackage).toHaveBeenLastCalledWith('dsh-b')
    fireEvent.click(git.getByRole('button', { name: en.manage }))
    expect(openPackage).toHaveBeenCalledTimes(2)
    back()
    fireEvent.click(card('dsh-g').getByRole('button', { name: 'View dsh-g' }))
    expect(screen.getByRole('note').textContent).toBe('This plugin needs SoleAPI Agent 0.1.0, and this is 0.2.0. Update SoleAPI Agent to install it.')
    expect(screen.getByText('This version is not compatible with the running SoleAPI Agent 0.2.0; it requires SoleAPI Agent 0.1.0.')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.versionIncompatible }).disabled).toBe(true)
    back()
    fireEvent.click(card('dsh-h').getByRole('button', { name: 'View dsh-h' }))
    expect(screen.getAllByText(en.exempted)).toHaveLength(2)
    back()
    fireEvent.click(card('dsh-c').getByRole('button', { name: 'View dsh-c' }))
    // The publish date is local: Sep 27 00:00 UTC.
    expect(screen.getByRole('note').textContent).toMatch(/^v0\.9\.0 is installed\. You can update to v1\.0\.0, published Sep 2[67], 2026\.$/)
    fireEvent.click(screen.getByRole('button', { name: 'Update dsh-c to 1.0.0' }))
    expect(openPackage).toHaveBeenLastCalledWith('dsh-c')
  })

  it('links a repository without a directory', () => {
    renderTab()
    fireEvent.click(card('dsh-c').getByRole('button', { name: 'View dsh-c' }))
    const detail = within(document.querySelector('[data-market-detail="dsh-c"]') as HTMLElement)
    expect(detail.getByRole('link', { name: 'https://git.example/o/c' }).closest('dd')?.querySelector('code')).toBeNull()
  })

  it('lists three versions until asked for all, and installs the version chosen in the header or a row while none is installed', () => {
    const name = 'dsh-v'
    const versions = [
      release(name, '3.0.0-rc.1'),
      release(name, '2.0.0', { compatibility: { ...INCOMPATIBLE, exempted: false } }),
      release(name, '1.1.0'),
      release(name, '1.0.0+build.1', { publishTimestamp: 1780000000 }),
    ]
    const multi: MarketListingEntry = {
      name, versions, defaultVersion: '1.1.0', installation: { status: 'different-version', installedVersion: '1.0.0+build.1' },
      metadata: { keywords: ['editor', 'input'], labels: [], sortKeys: {} },
    }
    const listing = (entry: MarketListingEntry): ListingState => ({ url: A, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, entries: [entry] }, answered: INITIAL_QUERY, failure: null })
    const { install, set } = renderTab({ listing: listing(multi) })
    expect(card(name).getByText('1.1.0')).toBeTruthy()
    fireEvent.click(card(name).getByRole('button', { name: `View ${name}` }))
    const shown = (): (string | null)[] => Array.from(document.querySelectorAll('[data-market-version]')).map(node => node.getAttribute('data-market-version'))
    const row = (version: string) => within(document.querySelector(`[data-market-version="${version}"]`) as HTMLElement)
    expect(shown()).toEqual(['3.0.0-rc.1', '2.0.0', '1.1.0'])
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4 versions' }))
    expect(shown()).toEqual(['3.0.0-rc.1', '2.0.0', '1.1.0', '1.0.0+build.1'])
    expect(screen.getByRole('button', { name: en.collapseVersions }).getAttribute('aria-expanded')).toBe('true')
    expect(row('3.0.0-rc.1').getByText(en.versionPrerelease)).toBeTruthy()
    expect(row('2.0.0').getByText(en.versionIncompatible)).toBeTruthy()
    expect(row('1.1.0').getByText(en.versionDefault)).toBeTruthy()
    expect(row('1.0.0+build.1').getByText(en.versionInstalled)).toBeTruthy()
    expect(row('1.0.0+build.1').queryByText(en.versionPrerelease)).toBeNull()
    const overview = within(screen.getByRole('region', { name }))
    expect(overview.getByText('v1.0.0+build.1')).toBeTruthy()
    expect(overview.getByRole('note').textContent).toBe('v1.0.0+build.1 is installed, which differs from v1.1.0 in the plugin market.')
    expect(within(screen.getByRole('region', { name: en.detailsTitle })).getByText('editor')).toBeTruthy()
    // Installation never goes over an installed copy.
    expect(within(screen.getByRole('list', { name: `Versions of ${name}` })).queryByRole('button')).toBeNull()
    set({ listing: listing({ ...multi, installation: { status: 'not-installed' } }) })
    expect(row('2.0.0').queryByRole('button')).toBeNull()
    fireEvent.click(row('3.0.0-rc.1').getByRole('button', { name: `Install ${name} 3.0.0-rc.1` }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText('dsh-v@3.0.0-rc.1')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.install }))
    expect(install).toHaveBeenCalledWith({ spec: 'dsh-v@3.0.0-rc.1', title: 'dsh-v', version: '3.0.0-rc.1' })
    // The header installs the version chosen in its picker, among the installable ones.
    fireEvent.click(overview.getByRole('button', { name: 'Choose the version to install, now 1.1.0' }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['v3.0.0-rc.1Prerelease', 'v1.1.0Recommended', 'v1.0.0+build.1'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'v1.0.0+build.1' }))
    fireEvent.click(overview.getByRole('button', { name: `Install ${name} 1.0.0+build.1` }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.install }))
    expect(install).toHaveBeenLastCalledWith({ spec: 'dsh-v@1.0.0+build.1', title: 'dsh-v', version: '1.0.0+build.1' })
    fireEvent.click(overview.getByRole('button', { name: 'Choose the version to install, now 1.0.0+build.1' }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('updates a registry copy to a newer version from its card and its version list through the Plugins page', () => {
    const name = 'dsh-u'
    const published = (version: string, update: boolean): MarketListingVersion => release(name, version, { update })
    const upgradable: MarketListingEntry = {
      name, title: 'Upgrade', versions: [published('1.2.0', true), published('1.1.0', true), published('1.0.0', false), published('0.9.0', false)], defaultVersion: '1.2.0',
      installation: { status: 'update-available', installedVersion: '1.0.0' }, metadata: { keywords: [], labels: [], sortKeys: {} },
    }
    const { install, update } = renderTab({ listing: { url: A, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, entries: [upgradable] }, answered: INITIAL_QUERY, failure: null } })
    fireEvent.click(card(name).getByRole('button', { name: 'Update Upgrade to 1.2.0' }))
    expect(update).toHaveBeenLastCalledWith({ packageName: name, version: '1.2.0' })
    // The Plugins page confirms the update, so Discover opens no dialog of its own.
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(card(name).getByRole('button', { name: 'View Upgrade' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show all 4 versions' }))
    const row = (version: string) => within(document.querySelector(`[data-market-version="${version}"]`) as HTMLElement)
    fireEvent.click(row('1.1.0').getByRole('button', { name: 'Update Upgrade to 1.1.0' }))
    expect(update).toHaveBeenLastCalledWith({ packageName: name, version: '1.1.0' })
    expect(row('1.0.0').queryByRole('button')).toBeNull()
    expect(row('0.9.0').queryByRole('button')).toBeNull()
    expect(within(document.querySelector('[data-market-detail="dsh-u"]') as HTMLElement).getAllByRole('button', { name: /^Update Upgrade to 1\.2\.0$/ })).toHaveLength(2)
    expect(install).not.toHaveBeenCalled()
  })

  it('offers the newest stable update on the card when the default version does not update the installed copy', () => {
    const name = 'dsh-w'
    const published = (version: string, update: boolean): MarketListingVersion => release(name, version, { update })
    const moved: MarketListingEntry = {
      name, versions: [published('2.0.0-rc.1', true), release(name, '1.3.0'), published('1.2.0', true), published('1.0.0', false)], defaultVersion: '1.3.0',
      installation: { status: 'update-available', installedVersion: '1.0.0' }, metadata: { keywords: [], labels: [], sortKeys: {} },
    }
    const { update } = renderTab({ listing: { url: A, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, entries: [moved] }, answered: INITIAL_QUERY, failure: null } })
    fireEvent.click(card(name).getByRole('button', { name: `Update ${name} to 1.2.0` }))
    expect(update).toHaveBeenLastCalledWith({ packageName: name, version: '1.2.0' })
  })

  it('marks exempted versions and offers no version of a built-in bundle', () => {
    const name = 'dsh-x'
    const exempted = release(name, '2.0.0', { compatibility: { ...INCOMPATIBLE, exempted: true } })
    const entries: MarketListingEntry[] = [
      { name, versions: [exempted], installation: { status: 'not-installed' }, metadata: { keywords: [], labels: [], sortKeys: {} } },
      entry('dsh-p', { installation: { status: 'provided', installedVersion: '0.9.0' } }),
    ]
    const { back } = renderTab({ listing: { url: A, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, entries }, answered: INITIAL_QUERY, failure: null } })
    fireEvent.click(card(name).getByRole('button', { name: `View ${name}` }))
    const row = within(document.querySelector('[data-market-version="2.0.0"]') as HTMLElement)
    expect(row.getByText(en.versionExempted)).toBeTruthy()
    expect(row.getAllByText(en.exempted).length).toBeGreaterThan(0)
    expect(row.getByRole('button', { name: `Install ${name} 2.0.0` })).toBeTruthy()
    back()
    fireEvent.click(card('dsh-p').getByRole('button', { name: 'View dsh-p' }))
    expect(within(document.querySelector('[data-market-version="1.0.0"]') as HTMLElement).queryByRole('button')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'dsh-p' })).getAllByText(en.statusProvided)).toHaveLength(2)
  })

  it('asks for the next page while the Host has more', () => {
    const many = Array.from({ length: 50 }, (_, index) => entry(`dsh-${String(index).padStart(3, '0')}`))
    const { actions, set } = renderTab({
      listing: { url: A, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, metadata: { categories: {}, labels: {}, sortKeys: {} }, entries: many, total: 120, nextOffset: 50 }, answered: INITIAL_QUERY, failure: null },
    })
    expect(names()).toHaveLength(50)
    expect(screen.queryByRole('group', { name: en.categoriesLabel })).toBeNull()
    expect(screen.queryByRole('button', { name: en.filter })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.showMore }))
    expect(actions.more).toHaveBeenCalledOnce()
    const value = { ...LISTING, entries: many, total: 50, nextOffset: null }
    const listing = { url: A, query: INITIAL_QUERY, value, answered: INITIAL_QUERY, failure: null }
    set({ listing: { ...listing, status: 'more', value: { ...listing.value, nextOffset: 50 } } })
    expect(screen.getByRole('button', { name: en.showMore }).hasAttribute('disabled')).toBe(true)
    set({ listing: { ...listing, status: 'ready' } })
    expect(screen.queryByRole('button', { name: en.showMore })).toBeNull()
  })

  it('loads the next page once the end of the list comes near, and asks again only after that page settles', () => {
    interface FakeObserver {
      callback: IntersectionObserverCallback
      options: IntersectionObserverInit | undefined
      targets: Element[]
      live: boolean
    }
    const observers: FakeObserver[] = []
    vi.stubGlobal('IntersectionObserver', class {
      readonly record
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = { callback, options, targets: [] as Element[], live: true }
        observers.push(this.record)
      }
      observe(target: Element) { this.record.targets.push(target) }
      disconnect() { this.record.live = false }
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const reach = (isIntersecting: boolean): void => {
      const observer = observers.findLast(item => item.live)
      act(() => { observer?.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver) })
    }
    const many = Array.from({ length: 50 }, (_, index) => entry(`dsh-${String(index).padStart(3, '0')}`))
    const value = { ...LISTING, entries: many, total: 120, nextOffset: 50 }
    const listing = { url: A, query: INITIAL_QUERY, value, answered: INITIAL_QUERY, failure: null }
    const { actions, set } = renderTab({ listing: { ...listing, status: 'ready' } })
    expect(observers.at(-1)?.options).toEqual({ scrollMargin: '480px' })
    expect(observers.at(-1)?.targets).toEqual([screen.getByRole('button', { name: en.showMore }).parentElement])
    reach(false)
    expect(actions.more).not.toHaveBeenCalled()
    reach(true)
    expect(actions.more).toHaveBeenCalledOnce()
    // The observer that asked is spent; the page in flight arms nothing.
    expect(observers.some(item => item.live)).toBe(false)
    set({ listing: { ...listing, status: 'more' } })
    expect(observers.some(item => item.live)).toBe(false)
    set({ listing: { ...listing, status: 'ready', value: { ...value, entries: [...many, entry('dsh-050')], nextOffset: 51 } } })
    reach(true)
    expect(actions.more).toHaveBeenCalledTimes(2)
  })

  it('keeps an opened entry page when a reload no longer includes it, and shows its latest state when it does', () => {
    const { answer } = renderTab()
    fireEvent.click(card('dsh-a').getByRole('button', { name: 'View Alpha' }))
    answer(INITIAL_QUERY, { entries: LISTING.entries.slice(1) })
    expect(document.querySelector('[data-market-detail="dsh-a"]')).toBeTruthy()
    const installed = { ...LISTING.entries[0] as MarketListingEntry, installation: { status: 'installed', installedVersion: '1.0.0' } } as const
    answer(INITIAL_QUERY, { entries: [installed] })
    expect(screen.getByRole('button', { name: en.manage })).toBeTruthy()
  })

  it('keeps the index retry visible without a list skeleton until the first results arrive', () => {
    const empty = { url: A, query: INITIAL_QUERY, value: null, answered: null }
    const { actions, set } = renderTab({ listing: { ...empty, status: 'error', failure: 'fetch' } })
    expect(screen.getByRole('alert').textContent).toBe(en.readFailed)
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(actions.retry).toHaveBeenCalledOnce()
    set({ listing: { ...empty, status: 'loading', failure: null } })
    expect(screen.getByRole('button', { name: en.retry }).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    set({ listing: READY.listing })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(names()).toHaveLength(LISTING.entries.length)
  })

  it('keeps the listing beside a failed read, and shows an empty index, a first read, and a refresh in flight', () => {
    const { actions, set } = renderTab()
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'error', value: LISTING, answered: INITIAL_QUERY, failure: 'fetch' } })
    expect(screen.getByRole('alert').textContent).toBe(en.readFailed)
    expect(names()).toHaveLength(6)
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(actions.retry).toHaveBeenCalledOnce()
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'loading', value: LISTING, answered: INITIAL_QUERY, failure: null } })
    expect(screen.getByRole('button', { name: en.retry })).toHaveProperty('disabled', true)
    set({ listing: READY.listing })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(actions.refresh).toHaveBeenCalledOnce()
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'error', value: LISTING, answered: INITIAL_QUERY, failure: 'changed' } })
    expect(screen.getByRole('alert').textContent).toBe(en.readChanged)
    expect(screen.getByRole('alert').querySelector('[data-state="error"]')).toBeNull()
    expect(names()).toHaveLength(6)
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'loading', value: LISTING, answered: INITIAL_QUERY, failure: null } })
    expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(true)
    expect(names()).toHaveLength(6)
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'error', value: null, answered: null, failure: 'invalid' } })
    expect(screen.getByRole('alert').textContent).toBe(en.readInvalid)
    set({ listing: { url: A, query: INITIAL_QUERY, status: 'loading', value: null, answered: null, failure: null } })
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    expect(screen.getByRole('button', { name: en.refresh }).hasAttribute('disabled')).toBe(true)
    set({ listing: { url: B, query: INITIAL_QUERY, status: 'ready', value: { ...LISTING, url: B, entries: [], total: 0 }, answered: INITIAL_QUERY, failure: null } })
    expect(screen.getByRole('button', { name: 'Switch plugin index, currently b.example' })).toBeTruthy()
  })

  it('renders the Chinese copy and dates', () => {
    renderTab({}, zh)
    expect(screen.getByRole('button', { name: '切换插件索引，当前为 甲索引' })).toBeTruthy()
    expect(card('dsh-a').getByText('甲')).toBeTruthy()
    expect(card('dsh-a').getByText(/^2026年9月/)).toBeTruthy()
    expect(card('dsh-b').getByText(zh.statusInstalled)).toBeTruthy()
  })
})
