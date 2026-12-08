// @vitest-environment jsdom
/** The library lists, filters, opens, pins, and deletes artifacts. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createBoardViews } from '../src/client/board-views.ts'
import type { ArtifactData } from '../src/client/data.ts'
import { folderName, relativeLabel } from '../src/client/LibraryCard.tsx'
import { LibraryPage, libraryOrder, type LibraryPageProps } from '../src/client/LibraryPage.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { themeSource } from './view-fixture.client.ts'

afterEach(cleanup)

function record(id: string, title: string, extra: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return { id, title, boards: 1, kinds: ['html'], head: 1, pinned: false, createdAt: 1, updatedAt: 1, layoutRevision: 0, ...extra } as ArtifactRecord
}

const ITEMS = [
  record('art_a_00000001', 'Todo app', { updatedAt: 5, workspace: '/w/one', sessionId: 's1' }),
  record('art_b_00000002', 'Sales chart', { kinds: ['svg'], updatedAt: 9, workspace: '/w/two' }),
  record('art_c_00000003', 'Notes', { kinds: ['markdown', 'html'], boards: 3, head: 4, pinned: true, updatedAt: 2 }),
]

function show(snapshot: LibrarySnapshot, overrides: Partial<LibraryPageProps> = {}) {
  const store = createSnapshotStore(snapshot)
  const pin = vi.fn(async () => true)
  const remove = vi.fn(async () => true)
  const unused = async (): Promise<never> => { throw new Error('not in this test') }
  const data: ArtifactData = {
    snapshot: unused, versions: async () => [], storage: async () => ({}), comments: async () => [], addComment: unused,
    resolveComments: unused, reportProblems: vi.fn(), layout: async () => [], arrangeBoards: unused, publish: unused, restore: unused,
    ask: unused, download: vi.fn(),
    hub: { retain: () => () => {} } as Pick<ArtifactData['hub'], 'retain'> as ArtifactData['hub'], openLink: vi.fn(),
    boardViews: createBoardViews(createSnapshotStore<unknown>({})),
  }
  const useLibrary = <T,>(select: (value: LibrarySnapshot) => T) => select(store.getSnapshot())
  const useThumbnailLoads = <T,>(select: (value: number | undefined) => T) => select(undefined)
  const usePageHeightLimit = <T,>(select: (value: number | undefined) => T) => select(undefined)
  const useLiveThumbnails = useThumbnailLoads
  const props = {
    t: makeTranslate(en), useLibrary, useThumbnailLoads, useLiveThumbnails, usePageHeightLimit, useTheme: themeSource('light'), data, pin, remove,
    openSession: undefined, ...overrides,
  }
  render(<LibraryPage {...props as Partial<LibraryPageProps> as LibraryPageProps} />)
  return { pin, remove }
}

const titles = () => screen.queryAllByRole('listitem').map(item => item.querySelector('button')!.textContent)

it('orders pinned artifacts first, then by newest change', () => {
  expect(libraryOrder(ITEMS).map(item => item.id)).toEqual(['art_c_00000003', 'art_b_00000002', 'art_a_00000001'])
})

it('shows loading, empty, and disconnected states', () => {
  show({ artifacts: null, connected: false })
  expect(screen.getByRole('status').textContent).toBe(en.loading)
  cleanup()
  show({ artifacts: [], connected: true })
  expect(screen.getByText(en.libraryEmpty)).toBeTruthy()
  cleanup()
  show({ artifacts: ITEMS, connected: false })
  expect(screen.getByText(en.disconnected)).toBeTruthy()
})

it('filters by title search, kind, and workspace', () => {
  show({ artifacts: ITEMS, connected: true })
  expect(titles()).toEqual([expect.stringContaining('Notes'), expect.stringContaining('Sales chart'), expect.stringContaining('Todo app')])
  expect(screen.getByText('v4 · 3 boards', { exact: false })).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: 'tdo' } })
  expect(titles()).toEqual([expect.stringContaining('Todo app')])
  fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: 'zzz' } })
  expect(screen.getByText(en.libraryNoMatch)).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: '' } })
  fireEvent.click(screen.getByRole('tab', { name: en.kindSvg }))
  expect(titles()).toEqual([expect.stringContaining('Sales chart')])
  fireEvent.click(screen.getByRole('tab', { name: en.filterAll }))
  fireEvent.change(screen.getByRole('combobox', { name: en.workspaceLabel }), { target: { value: '/w/one' } })
  expect(titles()).toEqual([expect.stringContaining('Todo app')])
})

/** Open the action menu of a card or the header and return its rows' labels. */
function openMenu(trigger: HTMLElement): string[] {
  fireEvent.click(trigger)
  return within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)
}

function pick(label: string): void {
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: label }))
}

const more = (title: string) => screen.getByRole('button', { name: `More actions for "${title}"` })

it('pins, deletes after confirmation, and reports a failed deletion from the card menu', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => { vi.useRealTimers() })
  const { pin, remove } = show({ artifacts: ITEMS, connected: true })
  // Cards carry no action buttons of their own besides the menu.
  for (const label of [en.pin, en.unpin, en.delete]) expect(screen.queryByRole('button', { name: label })).toBeNull()
  expect(openMenu(more('Notes'))).toEqual([en.unpin, en.delete])
  pick(en.unpin)
  expect(pin).toHaveBeenCalledWith('art_c_00000003', false)
  expect(screen.queryByRole('menu')).toBeNull()
  openMenu(more('Sales chart'))
  pick(en.pin)
  expect(pin).toHaveBeenCalledWith('art_b_00000002', true)
  openMenu(more('Notes'))
  pick(en.delete)
  expect(screen.getByText('Delete "Notes"?')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  openMenu(more('Notes'))
  pick(en.delete)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  openMenu(more('Todo app'))
  pick(en.delete)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  await waitFor(() => { expect(remove).toHaveBeenCalledWith('art_a_00000001') })
  openMenu(more('Notes'))
  pick(en.delete)
  remove.mockResolvedValueOnce(false)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  expect(remove).toHaveBeenCalledWith('art_c_00000003')
  expect(await screen.findByText(en.deleteFailed)).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.queryByText(en.deleteFailed)).toBeNull()
})

it('marks a pinned card with a pin icon and offers its conversation in the card menu when it is known', () => {
  const openSession = vi.fn()
  show({ artifacts: ITEMS, connected: true }, { openSession })
  const [notes, sales] = screen.getAllByRole('listitem')
  expect(within(notes!).getByRole('img', { name: en.pinned })).toBeTruthy()
  expect(within(sales!).queryByRole('img', { name: en.pinned })).toBeNull()
  expect(openMenu(more('Todo app'))).toEqual([en.openConversation, en.pin, en.delete])
  pick(en.openConversation)
  expect(openSession).toHaveBeenCalledWith('s1')
  expect(openMenu(more('Sales chart'))).toEqual([en.pin, en.delete])
})

it('reaches each card and its menu with the keyboard, in reading order', () => {
  show({ artifacts: ITEMS, connected: true })
  const [notes] = screen.getAllByRole('listitem')
  const focusable = [...notes!.querySelectorAll<HTMLElement>('button, [tabindex]')].filter(element => element.tabIndex >= 0 && !element.closest('[inert]'))
  expect(focusable.map(element => element.getAttribute('aria-label') ?? 'card')).toEqual(['card', 'More actions for "Notes"'])
  expect(focusable[1]!.getAttribute('aria-haspopup')).toBe('menu')
  focusable[1]!.focus()
  fireEvent.keyDown(focusable[1]!, { key: 'Enter' })
  fireEvent.click(focusable[1]!)
  expect(screen.getByRole('menu')).toBeTruthy()
})

it('says how long ago each artifact changed, with the full time in a tooltip, and counts again every minute', async () => {
  vi.useFakeTimers({ now: new Date('2026-12-08T12:00:00Z') })
  onTestFinished(() => { vi.useRealTimers() })
  const now = Date.now()
  show({ artifacts: [
    record('art_a_00000001', 'Fresh', { updatedAt: now - 20_000 }),
    record('art_b_00000002', 'Minutes', { updatedAt: now - 3 * 60_000 }),
    record('art_c_00000003', 'Old', { updatedAt: now - 3 * 86_400_000 }),
  ], connected: true })
  const detail = (title: string) => screen.getByText(title).closest('button')!.textContent
  expect(detail('Fresh')).toContain('v1 · now')
  expect(detail('Minutes')).toContain('v1 · 3 minutes ago')
  expect(detail('Old')).toContain('v1 · 3 days ago')
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(detail('Fresh')).toContain('v1 · 1 minute ago')
  expect(detail('Minutes')).toContain('v1 · 4 minutes ago')
  const time = screen.getByText('3 days ago')
  fireEvent.keyDown(window, { key: 'Tab' })
  fireEvent.focusIn(time)
  const full = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(now - 3 * 86_400_000)
  expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(full)
})

it('words relative times and full dates in the copy\'s language', () => {
  expect(relativeLabel(1_000_000, 1_000_000 + 3 * 60_000, 'zh-CN')).toBe('3分钟前')
  expect(relativeLabel(0, 2 * 3_600_000, 'de')).toBe('vor 2 Stunden')
  expect(relativeLabel(0, 45 * 86_400_000, 'en')).toBe('last month')
  expect(relativeLabel(0, 800 * 86_400_000, 'fr')).toBe('il y a 2 ans')
  for (const locale of [zh, ja, es, fr, de, ru, pt]) expect(() => new Intl.RelativeTimeFormat(locale.intlLocale)).not.toThrow()
  expect(folderName('/Users/me/work/project')).toBe('project')
  expect(folderName('C:\\Users\\me\\project\\')).toBe('project')
  expect(folderName('/')).toBe('/')
})

it('names each card\'s workspace folder, with its full path in a tooltip, only while the library holds more than one', () => {
  show({ artifacts: ITEMS, connected: true })
  const [, sales, todo] = screen.getAllByRole('listitem')
  expect(within(sales!).getByText('two')).toBeTruthy()
  expect(within(todo!).getByText('one')).toBeTruthy()
  expect(screen.queryByText('/w/two', { selector: 'span' })).toBeNull()
  const folder = within(sales!).getByText('two')
  fireEvent.keyDown(window, { key: 'Tab' })
  fireEvent.focusIn(folder)
  expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('/w/two')
  cleanup()
  show({ artifacts: [ITEMS[0]!, ITEMS[2]!], connected: true })
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.queryByRole('combobox', { name: en.workspaceLabel })).toBeNull()
})

it('opens an artifact in place under a one-row header with its actions and returns to the list', async () => {
  const openSession = vi.fn()
  const startChat = vi.fn()
  const { pin, remove } = show({ artifacts: ITEMS, connected: true }, { openSession, startChat })
  fireEvent.click(screen.getByText('Todo app'))
  const heading = screen.getByRole('heading', { name: 'Todo app' })
  expect(await screen.findByText(en.missing)).toBeTruthy()
  const header = heading.closest('header')!
  // Back, the title, continuing in a conversation, and the menu, in one flex row.
  const control = (child: Element) => child.matches('button') ? child : child.querySelector('button')!
  expect([...header.children].map(child => child.tagName === 'H1' ? 'title' : control(child).getAttribute('aria-label') ?? child.textContent))
    .toEqual([en.back, 'title', en.continueChat, en.more])
  expect(within(header).getByRole('button', { name: en.continueChat }).querySelector('svg')).not.toBeNull()
  fireEvent.click(within(header).getByRole('button', { name: en.continueChat }))
  expect(startChat).toHaveBeenCalledWith(makeTranslate(en)('continuePrompt', { title: 'Todo app', id: 'art_a_00000001' }))
  expect(openMenu(within(header).getByRole('button', { name: en.more }))).toEqual([en.openConversation, en.pin, en.delete])
  pick(en.openConversation)
  expect(openSession).toHaveBeenCalledWith('s1')
  openMenu(within(header).getByRole('button', { name: en.more }))
  pick(en.pin)
  expect(pin).toHaveBeenCalledWith('art_a_00000001', true)
  openMenu(within(header).getByRole('button', { name: en.more }))
  pick(en.delete)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  await waitFor(() => { expect(remove).toHaveBeenCalledWith('art_a_00000001') })
  await waitFor(() => { expect(screen.queryByRole('heading', { name: 'Todo app' })).toBeNull() })
  fireEvent.click(screen.getByText('Sales chart'))
  expect(openMenu(screen.getByRole('button', { name: en.more }))).toEqual([en.pin, en.delete])
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: en.back }))
  expect(titles()).toHaveLength(3)
})

it('leaves the continue button out of the header where no conversation can start', () => {
  show({ artifacts: ITEMS, connected: true })
  fireEvent.click(screen.getByText('Notes'))
  const header = screen.getByRole('heading', { name: 'Notes' }).closest('header')!
  expect([...header.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual([en.back, en.more])
  expect(openMenu(within(header).getByRole('button', { name: en.more }))).toEqual([en.unpin, en.delete])
})
