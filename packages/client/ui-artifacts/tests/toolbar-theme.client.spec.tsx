// @vitest-environment jsdom
/**
 * The artifact view's one-row header and quiet footer, and every artifact frame following the application's light or
 * dark theme without reloading its page.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { SidebarRightTabActions, SidebarRightTabInfo, PaneId, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ArtifactFrame } from '../src/client/ArtifactFrame.tsx'
import { ArtifactTab, type ArtifactTabProps } from '../src/client/ArtifactTab.tsx'
import { ArtifactToolCard, type ArtifactToolCardProps } from '../src/client/ArtifactToolCard.tsx'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { authorLabel, changeLabel, CommentButton, HistoryMenu, notesSummary, problemSummary, timeAgo } from '../src/client/Toolbar.tsx'
import { board, fakeData, hello, ID, LIMIT, snapshot, t, themeSource } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

/** The call of a card whose arguments are still streaming. */
type PreparingBlock = Extract<ArtifactToolCardProps, { readonly phase: 'preparing' }>['block']

/** Every document the frames were built from, in build order. */
const documents: Blob[] = []

beforeAll(() => {
  URL.revokeObjectURL = vi.fn()
})
beforeEach(() => {
  documents.length = 0
  URL.createObjectURL = vi.fn((blob: Blob) => { documents.push(blob); return `blob:frame-${String(documents.length)}` })
})
afterEach(cleanup)

const page = { 'index.html': '<h1>Todo</h1>' }

it('lays the header out as mode tabs, the history menu, the comment button, and an overflow menu of three actions', async () => {
  const comments = [{ id: 'c_00000000', version: 1, board: 'main', text: 'Hi', anchor: { x: 1, y: 1 }, resolved: false, createdAt: 1 }]
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page), 2: snapshot(2, [board('main', 'html', 'index.html')], page) }, comments)
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} openComments={1} data={data} popOut={vi.fn()} t={t} />)
  const header = (await screen.findByRole('tablist', { name: en.viewLabel })).parentElement!
  expect(header.tagName).toBe('HEADER')
  const controls = [...header.children]
  expect(controls).toHaveLength(3)
  expect(within(controls[0] as HTMLElement).getAllByRole('tab').map(tab => tab.textContent)).toEqual([en.preview, en.code])
  const version = within(controls[1] as HTMLElement).getByRole('button')
  expect(version.getAttribute('aria-haspopup')).toBe('menu')
  expect(version.textContent).toBe(en.history)
  expect(version.querySelector('svg')).toBeTruthy()
  const end = within(controls[2] as HTMLElement).getAllByRole('button')
  expect(end.map(button => button.getAttribute('aria-label'))).toEqual(['Comments (1 open)', en.more])
  expect(end[0]!.textContent).toBe('1')
  expect(end[1]!.getAttribute('aria-haspopup')).toBe('menu')
  fireEvent.click(end[1]!)
  expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.reload, en.download, en.popOut])
})

it('summarizes problems, authors, and version ages in the words of each count', () => {
  expect(problemSummary(0, 0, t)).toBe('No problems')
  expect(problemSummary(1, 0, t)).toBe('1 error')
  expect(problemSummary(0, 2, t)).toBe('2 warnings')
  expect(problemSummary(2, 1, t)).toBe('2 errors, 1 warning')
  expect(authorLabel({ kind: 'agent', sessionId: 's', callId: 'c' }, t)).toBe('by the agent')
  expect(authorLabel({ kind: 'user' }, t)).toBe('edited by you')
  expect(authorLabel({ kind: 'restore', from: 3 }, t)).toBe('restored by you')
  const minute = 60_000
  const day = 24 * 60 * minute
  expect([0, 5 * minute, 3 * 60 * minute, 2 * day, 60 * day, 800 * day].map(age => timeAgo(1_000, 1_000 + age, t)))
    .toEqual(['just now', '5 min ago', '3 h ago', '2 d ago', '2 mo ago', '2 y ago'])
})

it('names a change by its first two notes and how many more it has, or by its author without notes', () => {
  expect(notesSummary([], t)).toBeUndefined()
  expect(notesSummary(['Layout'], t)).toBe('Layout')
  expect(notesSummary(['Layout', 'Hero'], t)).toBe('Layout; Hero')
  expect(notesSummary(['Layout', 'Hero', 'Footer', 'Colors'], t)).toBe('Layout; Hero +2 more')
  expect(changeLabel({ kind: 'agent', sessionId: 's', callId: 'c' }, t)).toBe(en.changeByAgent)
  expect(changeLabel({ kind: 'user' }, t)).toBe(en.changeByUser)
  expect(changeLabel({ kind: 'restore', from: 1 }, t)).toBe(en.changeRestore)
})

it('lists one history entry per Agent turn, restores the entry\'s last version, and keeps user edits apart', () => {
  const agent = { kind: 'agent', sessionId: 's', callId: 'c', turn: 1 } as const
  const history = [
    { version: 1, author: agent, note: 'Layout', createdAt: 1 }, { version: 2, author: agent, note: 'Hero', createdAt: 2 },
    { version: 3, author: agent, note: 'Footer', createdAt: 3 }, { version: 4, author: { kind: 'user' } as const, note: 'Edited index.html', createdAt: 4 },
  ]
  const onPick = vi.fn()
  const onRestore = vi.fn()
  vi.spyOn(Date, 'now').mockReturnValue(3_600_000)
  render(<HistoryMenu history={history} version={3} head={4} disabled={false} onPick={onPick} onRestore={onRestore} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  vi.mocked(Date.now).mockRestore()
  const rows = screen.getAllByRole('menuitem')
  expect(rows.map(row => row.textContent)).toEqual([
    `Edited index.html${en.latest}edited by you · 59 min ago`, 'Layout; Hero +1 moreby the agent · 59 min ago', en.restore,
  ])
  expect(rows[1]!.getAttribute('aria-current')).toBe('page')
  fireEvent.click(rows[1]!)
  expect(onPick).toHaveBeenLastCalledWith(3)
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  fireEvent.click(screen.getAllByRole('menuitem')[0]!)
  expect(onPick).toHaveBeenLastCalledWith(undefined)
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.restore }))
  expect(onRestore).toHaveBeenCalledTimes(1)
})

it('caps the comment badge and shows none without open comments', () => {
  const view = render(<CommentButton active={false} open={120} onToggle={vi.fn()} t={t} />)
  expect(screen.getByRole('button', { name: 'Comments (120 open)' }).textContent).toBe('99+')
  view.rerender(<CommentButton active open={0} onToggle={vi.fn()} t={t} />)
  expect(screen.getByRole('button', { name: 'Comments (0 open)' }).textContent).toBe('')
})

it('translates every header and footer string in every locale', () => {
  const keys = ['more', 'history', 'savedAt', 'versionsTooltip', 'latest', 'olderVersion', 'showLatest', 'restore', 'commentButton', 'healthy', 'errorsOne',
    'errorsMany', 'warningsOne', 'warningsMany', 'problemsJoin', 'timeNow', 'timeMinutes', 'timeHours', 'timeDays', 'timeMonths', 'timeYears'] as const
  for (const locale of [en, zh, ja, es, fr, de, ru, pt]) {
    for (const key of keys) expect(locale[key], key).not.toBe('')
  }
  for (const key of ['more', 'history', 'versionsTooltip', 'showLatest', 'restore', 'commentButton', 'healthy', 'timeNow'] as const) {
    expect(new Set([en, zh, ja, es, fr, de, ru, pt].map(locale => locale[key])).size, key).toBe(8)
  }
})

it('shows a footer status dot for no problems, warnings, and errors', async () => {
  const { data, handlers } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  act(() => { hello(frame); fireEvent.load(frame) })
  const dot = (): string | null => screen.getByRole('button', { name: /problem|warning|error/u }).querySelector('[data-state]')!.getAttribute('data-state')
  expect(dot()).toBe('done')
  act(() => { handlers[0]!.onDiagnostic({ level: 'warning', message: 'slow' }) })
  expect(dot()).toBe('warning')
  act(() => { handlers[0]!.onDiagnostic({ level: 'error', message: 'boom' }) })
  expect(dot()).toBe('error')
})

it('follows the application theme in board frames without rebuilding them', async () => {
  const { data, connect, theme } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page) })
  const library = { artifacts: [snapshot(1, [], {}).artifact], connected: true }
  const actions = { openResource: vi.fn(), close: vi.fn() } as Partial<SidebarRightTabActions> as SidebarRightTabActions
  const useTabInfo = (): SidebarRightTabInfo => ({ panel: { id: 'pane' as PaneId, isFloating: false }, tab: {
    id: 'tab' as TabId, kind: 'artifact', contentId: 'content', title: 'Artifact', visible: true, signal: new AbortController().signal,
    navigation: { address: `dsh-resource://artifact/${ID}`, params: undefined, revision: 1 }, actions,
  } }) as Partial<SidebarRightTabInfo> as SidebarRightTabInfo
  const props = (scheme: 'light' | 'dark') => ({
    useTabInfo, useLibrary: <T,>(select: (value: LibrarySnapshot) => T): T => select(library),
    usePageHeightLimit: <T,>(select: (value: number | undefined) => T): T => select(undefined),
    useTheme: themeSource(scheme), data, discuss: undefined, sessionId: 's1' as SessionId, t,
  }) as Partial<ArtifactTabProps> as ArtifactTabProps
  const view = render(<ArtifactTab {...props('light')} />)
  const frame = await screen.findByTitle('MAIN')
  expect(frame.style.colorScheme).toBe('light')
  expect(await documents[0]!.text()).toContain('data-theme="light"')
  // The theme changes before the page asks for its channel; the connection brings the page up to date.
  view.rerender(<ArtifactTab {...props('dark')} />)
  expect(frame.style.colorScheme).toBe('dark')
  act(() => { hello(frame); fireEvent.load(frame) })
  expect(connect).toHaveBeenCalledTimes(1)
  expect(theme).toHaveBeenLastCalledWith('dark')
  view.rerender(<ArtifactTab {...props('light')} />)
  expect(frame.style.colorScheme).toBe('light')
  expect(theme).toHaveBeenLastCalledWith('light')
  expect(screen.getByTitle('MAIN')).toBe(frame)
  expect(documents).toHaveLength(1)
})

it('follows the application theme and the board viewport in a read-only miniature', async () => {
  const { data, theme, viewport } = fakeData({})
  const props = { artifact: 'art_page', board: { ...board('main', 'html', 'index.html'), kind: 'html' as const }, files: new Map(Object.entries(page)),
    hub: data.hub, inert: true, t, access: { mode: 'read-only' as const, onLoaded: vi.fn(), onStopped: vi.fn() } }
  const view = render(<ArtifactFrame {...props} theme="dark" viewport="board" />)
  const frame = document.querySelector('iframe')!
  expect(frame.style.colorScheme).toBe('dark')
  expect(await documents.at(-1)!.text()).toContain('\\"viewport\\":{\\"width\\":400,\\"height\\":300}')
  act(() => { hello(frame); fireEvent.load(frame) })
  expect(theme).toHaveBeenLastCalledWith('dark')
  expect(viewport).toHaveBeenLastCalledWith({ width: 400, height: 300 })
  view.rerender(<ArtifactFrame {...props} theme="light" viewport="board" />)
  expect(theme).toHaveBeenLastCalledWith('light')
  expect(document.querySelector('iframe')!.style.colorScheme).toBe('light')
  // A new board size or viewport choice reaches the page without rebuilding its document.
  const count = documents.length
  view.rerender(<ArtifactFrame {...props} board={{ ...props.board, width: 375 }} theme="light" viewport="board" />)
  expect(viewport).toHaveBeenLastCalledWith({ width: 375, height: 300 })
  view.rerender(<ArtifactFrame {...props} board={{ ...props.board, width: 375 }} theme="light" viewport="frame" />)
  expect(viewport).toHaveBeenLastCalledWith(null)
  expect(documents).toHaveLength(count)
})

it('follows the application theme in the live preview of a page being written', () => {
  const args = new PartialArguments()
  args.append('{"title":"T","files":[{"path":"index.html","content":"<h1>Hi')
  // The card reads only the arguments of a call being prepared.
  const block = { args } as Partial<PreparingBlock> as PreparingBlock
  const props = (scheme: 'light' | 'dark') => ({
    t: makeTranslate(en), open: vi.fn(), useTheme: themeSource(scheme), toolName: 'artifact_create', phase: 'preparing' as const, block,
  }) as Partial<ArtifactToolCardProps> as ArtifactToolCardProps
  const view = render(<ArtifactToolCard {...props('light')} />)
  const preview = (): HTMLIFrameElement => screen.getByTitle('Live preview of index.html')
  expect(preview().style.colorScheme).toBe('light')
  expect(preview().getAttribute('srcdoc')).toContain('data-theme="light"')
  view.rerender(<ArtifactToolCard {...props('dark')} />)
  expect(preview().style.colorScheme).toBe('dark')
  expect(preview().getAttribute('srcdoc')).toContain('data-theme="dark"')
})
