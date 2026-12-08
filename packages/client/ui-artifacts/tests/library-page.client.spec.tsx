// @vitest-environment jsdom
/** The library lists, filters, opens, pins, and deletes artifacts. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createBoardViews } from '../src/client/board-views.ts'
import type { ArtifactData } from '../src/client/data.ts'
import { LibraryPage, libraryOrder, type LibraryPageProps } from '../src/client/LibraryPage.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import { en } from '../src/client/locales.ts'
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

it('pins, deletes after confirmation, and reports a failed deletion', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => { vi.useRealTimers() })
  const { pin, remove } = show({ artifacts: ITEMS, connected: true })
  const notes = screen.getAllByRole('listitem')[0]!
  fireEvent.click(within(notes).getByRole('button', { name: en.unpin }))
  expect(pin).toHaveBeenCalledWith('art_c_00000003', false)
  fireEvent.click(within(notes).getByRole('button', { name: en.delete }))
  expect(screen.getByText('Delete "Notes"?')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  fireEvent.click(within(notes).getByRole('button', { name: en.delete }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(within(screen.getAllByRole('listitem')[2]!).getByRole('button', { name: en.delete }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  await waitFor(() => { expect(remove).toHaveBeenCalledWith('art_a_00000001') })
  fireEvent.click(within(notes).getByRole('button', { name: en.delete }))
  remove.mockResolvedValueOnce(false)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  expect(remove).toHaveBeenCalledWith('art_c_00000003')
  expect(await screen.findByText(en.deleteFailed)).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(screen.queryByText(en.deleteFailed)).toBeNull()
})

it('opens an artifact in place with its conversation links and returns to the list', async () => {
  const openSession = vi.fn()
  const startChat = vi.fn()
  const { remove } = show({ artifacts: ITEMS, connected: true }, { openSession, startChat })
  fireEvent.click(screen.getByText('Todo app'))
  expect(screen.getByRole('heading', { name: 'Todo app' })).toBeTruthy()
  expect(await screen.findByText(en.missing)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.openConversation }))
  expect(openSession).toHaveBeenCalledWith('s1')
  fireEvent.click(screen.getByRole('button', { name: en.continueChat }))
  expect(startChat).toHaveBeenCalledWith(makeTranslate(en)('continuePrompt', { title: 'Todo app', id: 'art_a_00000001' }))
  fireEvent.click(screen.getByRole('button', { name: en.delete }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
  await waitFor(() => { expect(remove).toHaveBeenCalledWith('art_a_00000001') })
  await waitFor(() => { expect(screen.queryByRole('heading', { name: 'Todo app' })).toBeNull() })
  fireEvent.click(screen.getByText('Sales chart'))
  expect(screen.queryByRole('button', { name: en.openConversation })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '←' }))
  expect(titles()).toHaveLength(3)
})
