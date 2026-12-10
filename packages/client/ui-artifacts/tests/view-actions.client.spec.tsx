// @vitest-environment jsdom
/** The artifact view's user actions: comments, page model requests, restore, download, board moves, and code edits. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ArtifactBoardLayout, ArtifactComment } from '@deepseek-ai/dsh-artifacts/types'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactView, downloadName } from '../src/client/ArtifactView.tsx'
import { en } from '../src/client/locales.ts'
import { board, chooseMore, fakeData, footer, hello, ID, LIMIT, pickVersion, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
  HTMLElement.prototype.setPointerCapture = () => {}
})
afterEach(cleanup)

function comment(id: string, boardId: string, resolved = false, selector?: string, snippet?: string): ArtifactComment {
  const anchor = { x: 10, y: 20, ...selector === undefined ? {} : { selector }, ...snippet === undefined ? {} : { snippet } }
  return { id, version: 1, board: boardId, text: `text ${id}`, anchor, resolved, createdAt: 1 }
}

const page = { 'index.html': '<h1>Todo</h1>' }

const frameOf = (id: string): Promise<HTMLIFrameElement> => waitFor(() => {
  const frame = document.querySelector<HTMLIFrameElement>(`iframe[data-artifact-board="${id}"]`)
  if (frame === null) throw new Error(`no frame for ${id}`)
  return frame
})

/** Drag a board by its label 400 pixels right and down. */
function dragBy400(label: HTMLElement): void {
  fireEvent.pointerDown(label, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
  fireEvent.pointerMove(label, { pointerId: 1, clientX: 400, clientY: 400 })
  fireEvent.pointerUp(label, { pointerId: 1 })
}

async function loadedFrame(title = 'MAIN'): Promise<HTMLElement> {
  const frame = await screen.findByTitle(title)
  act(() => { hello(frame); fireEvent.load(frame) })
  return frame
}

it('places a comment on an inspected element, lists and resolves comments, and sends them to the agent', async () => {
  const existing = [comment('c_00000000', 'main', false, 'body > p'), comment('c_00000001', 'gone', false, 'p', 'snip'), comment('c_00000002', 'main', true)]
  const { data, inspect } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page) }, existing)
  const discuss = vi.fn()
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} openComments={2} data={data} discuss={discuss} t={t} />)
  await loadedFrame()
  const toggle = await screen.findByRole('button', { name: 'Comments (2 open)' })
  expect(toggle.textContent).toBe('2')
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'Comment 1: text c_00000000' }))
  expect(toggle.getAttribute('aria-pressed')).toBe('true')
  let list = screen.getByRole('complementary', { name: en.commentsTitle })
  expect(list.querySelector('[data-focused]')!.textContent).toContain('text c_00000000')
  expect(within(list).getByText('body > p')).toBeTruthy()
  expect(within(list).getByText(/^gone · \d+ y ago$/u)).toBeTruthy()
  expect(within(list).getByText('p · snip')).toBeTruthy()
  fireEvent.click(within(list).getByRole('button', { name: 'Resolved (1)' }))
  expect(within(list).getByText('text c_00000002')).toBeTruthy()
  fireEvent.click(within(list).getByRole('button', { name: en.reopen }))
  expect(await within(list).findByRole('button', { name: 'Ask the agent to address 3' })).toBeTruthy()
  fireEvent.click(within(list).getByRole('button', { name: 'Ask the agent to address 3' }))
  expect(discuss).toHaveBeenCalledWith(t('discussComments', { count: 3, title: 'Todo', id: ID }))
  // The list opened from a pin closes with the comment button.
  fireEvent.click(screen.getByRole('button', { name: 'Comments (3 open)' }))
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Place a comment on MAIN' })).toBeNull()

  // The Comment tool places comments and opens the list.
  fireEvent.click(screen.getByRole('button', { name: en.commentMode }))
  list = screen.getByRole('complementary', { name: en.commentsTitle })
  expect(screen.getByRole('button', { name: 'Comments (3 open)' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: en.commentMode }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByTitle('MAIN').style.pointerEvents).toBe('none')
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { clientX: 30, clientY: 40 })
  expect(inspect).toHaveBeenCalledWith(30, 40)
  const text = await screen.findByRole('textbox', { name: en.commentTitle })
  expect(screen.getByText('On MAIN: Todo')).toBeTruthy()
  expect(screen.getByRole('button', { name: en.commentPost })).toHaveProperty('disabled', true)
  fireEvent.change(text, { target: { value: 'fail' } })
  fireEvent.click(screen.getByRole('button', { name: en.commentPost }))
  expect(await screen.findByText('The comment was not saved: too long')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.dismiss }))
  fireEvent.change(text, { target: { value: 'Bigger' } })
  fireEvent.click(screen.getByRole('button', { name: en.commentPost }))
  await waitFor(() => { expect(screen.queryByRole('textbox', { name: en.commentTitle })).toBeNull() })
  expect(data.addComment).toHaveBeenLastCalledWith(ID, { version: 1, board: 'main', text: 'Bigger', anchor: { x: 30, y: 50, selector: 'body > h1', snippet: 'Todo' } })
  expect(screen.getByRole('button', { name: 'Comment 4: Bigger' })).toBeTruthy()

  inspect.mockResolvedValueOnce({ scrollX: 0, scrollY: 0 })
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { clientX: 1, clientY: 2 })
  expect(await screen.findByText('On MAIN')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  inspect.mockResolvedValueOnce({ selector: 'body > ul', scrollX: 0, scrollY: 0 })
  // The canvas scale is the layout width over the drawn width.
  const capture = screen.getByRole('button', { name: 'Place a comment on MAIN' })
  Object.defineProperty(capture, 'offsetWidth', { value: 400, configurable: true })
  capture.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 150 }) as DOMRect
  fireEvent.click(capture, { clientX: 110, clientY: 60 })
  expect(inspect).toHaveBeenLastCalledWith(20, 20)
  expect(await screen.findByText('On MAIN: body > ul')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  Reflect.deleteProperty(capture, 'offsetWidth')
  Reflect.deleteProperty(capture, 'getBoundingClientRect')
  inspect.mockResolvedValueOnce(undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { clientX: 3, clientY: 4 })
  fireEvent.change(await screen.findByRole('textbox', { name: en.commentTitle }), { target: { value: 'Plain' } })
  fireEvent.click(screen.getByRole('button', { name: en.commentPost }))
  await waitFor(() => { expect(data.addComment).toHaveBeenLastCalledWith(ID, expect.objectContaining({ anchor: { x: 3, y: 4 } })) })
  fireEvent.click(within(list).getAllByRole('button', { name: en.resolve })[0]!)
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Comments (4 open)' })).toBeTruthy() })

  // Escape leaves the Comment tool and the list unless an open menu took it first.
  fireEvent.click(screen.getByRole('button', { name: en.more }))
  fireEvent.keyDown(screen.getByRole('menuitem', { name: en.reload }), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByRole('complementary', { name: en.commentsTitle })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { key: 'Enter' })
  expect(screen.getByRole('complementary', { name: en.commentsTitle })).toBeTruthy()
  // Leaving the Comment tool marks the Escape handled, so the application's Escape shortcuts ignore it.
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { key: 'Escape' })).toBe(false)
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Place a comment on MAIN' })).toBeNull()
  expect(screen.getByTitle('MAIN').style.pointerEvents).toBe('none')
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Comments (4 open)' }), { key: 'Escape' })).toBe(true)
  expect(screen.getByRole('button', { name: 'Comments (4 open)' }).getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByRole('button', { name: en.toolMove }).getAttribute('aria-pressed')).toBe('true')
})

it('picks the Comment tool from the code view with C, drops an unsent comment on Escape, and leaves the tool on the next', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('doc', 'markdown', 'a.md')], { 'a.md': 'doc' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  fireEvent.click(await screen.findByRole('tab', { name: en.code }))
  // Zoom keys do nothing without the canvas, so the browser keeps them.
  expect(fireEvent.keyDown(screen.getByRole('tab', { name: en.code }), { key: '!', code: 'Digit1', shiftKey: true })).toBe(true)
  expect(fireEvent.keyDown(screen.getByRole('tab', { name: en.code }), { key: ' ', code: 'Space' })).toBe(true)
  expect(fireEvent.keyDown(screen.getByRole('tab', { name: en.code }), { key: 'c', code: 'KeyC' })).toBe(false)
  expect(screen.getByRole('tab', { name: en.preview }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText(en.commentsEmpty)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on DOC' }), { clientX: 5, clientY: 6 })
  const draft = await screen.findByRole('textbox', { name: en.commentTitle })
  // Typing in the draft never picks a tool.
  expect(fireEvent.keyDown(draft, { key: 'v', code: 'KeyV' })).toBe(true)
  fireEvent.keyDown(draft, { key: 'Enter' })
  expect(fireEvent.keyDown(draft, { key: 'Escape' })).toBe(false)
  expect(screen.queryByRole('textbox', { name: en.commentTitle })).toBeNull()
  expect(screen.getByText(en.commentsEmpty)).toBeTruthy()
  expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Place a comment on DOC' }), { key: 'Escape' })).toBe(false)
  expect(screen.queryByText(en.commentsEmpty)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Place a comment on DOC' })).toBeNull()
})

it('reports a failed resolve and keeps the last list when comments cannot be read', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('doc', 'markdown', 'a.md')], { 'a.md': 'doc' }) }, [comment('c_broken00', 'doc')])
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} openComments={1} data={data} t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Comments (1 open)' }))
  expect(screen.queryByRole('button', { name: /Ask the agent/u })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.resolve }))
  expect(await screen.findByText('The comment was not saved: offline')).toBeTruthy()
  vi.mocked(data.comments).mockRejectedValueOnce(new Error('gone'))
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} openComments={0} data={data} t={t} />)
  await waitFor(() => { expect(data.comments).toHaveBeenCalledTimes(2) })
  expect(screen.getByText('text c_broken00')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Place a comment on DOC' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.commentMode }))
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on DOC' }), { clientX: 5, clientY: 6 })
  expect(await screen.findByText('On DOC')).toBeTruthy()
  view.unmount()
  const empty = fakeData({ 1: snapshot(1, [board('doc', 'markdown', 'a.md')], { 'a.md': 'doc' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={empty.data} t={t} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Comments (0 open)' }))
  expect(screen.getByText(en.commentsEmpty)).toBeTruthy()
})

it('asks the user before a page reaches the model, once, for the view, or not at all', async () => {
  const { data, handlers } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await loadedFrame()
  const [frame] = handlers
  let once!: Promise<string>
  let denied!: Promise<string>
  act(() => { once = frame!.onAsk('first'); denied = frame!.onAsk('x'.repeat(3000)) })
  const dialog = screen.getByRole('alertdialog', { name: en.askTitle })
  expect(dialog.textContent).toContain('“first”')
  fireEvent.click(within(dialog).getByRole('button', { name: en.askAllow }))
  expect(await once).toBe('answer: first')
  expect(screen.getByRole('alertdialog', { name: en.askTitle }).textContent).toContain(`“${'x'.repeat(3000)}”`)
  fireEvent.click(screen.getByRole('button', { name: en.askDeny }))
  await expect(denied).rejects.toThrow('The user declined the request.')
  let a!: Promise<string>
  let b!: Promise<string>
  act(() => { a = frame!.onAsk('a'); b = frame!.onAsk('b') })
  fireEvent.click(screen.getByRole('button', { name: en.askAlways }))
  expect(await Promise.all([a, b])).toEqual(['answer: a', 'answer: b'])
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(await frame!.onAsk('direct')).toBe('answer: direct')
})

it('asks again for a newer version and drops requests of frames that reload', async () => {
  const one = { 1: snapshot(1, [board('main', 'html', 'index.html')], page) }
  const { data, handlers } = fakeData({ ...one, 2: snapshot(2, [board('main', 'html', 'index.html')], page) })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await loadedFrame()
  let allowed!: Promise<string>
  act(() => { allowed = handlers[0]!.onAsk('first') })
  fireEvent.click(screen.getByRole('button', { name: en.askAlways }))
  expect(await allowed).toBe('answer: first')
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} t={t} />)
  expect(await screen.findByText(footer(2, en.byAgent))).toBeTruthy()
  await loadedFrame()
  let dropped!: Promise<string>
  act(() => { dropped = handlers.at(-1)!.onAsk('second') })
  expect(screen.getByRole('alertdialog', { name: en.askTitle })).toBeTruthy()
  chooseMore(en.reload)
  await expect(dropped).rejects.toThrow('The page was reloaded.')
  await waitFor(() => { expect(screen.queryByRole('alertdialog', { name: en.askTitle })).toBeNull() })
})

it('restores an earlier version, downloads the files with standalone pages, and pops out', async () => {
  const boards = [board('main', 'html', 'index.html'), board('doc', 'markdown', 'a.md', 500)]
  const versions = {
    1: snapshot(1, boards, { ...page, 'a.md': 'doc' }, 'restore', '!!!'),
    2: snapshot(2, boards, { ...page, 'a.md': 'doc 2' }, 'agent', 'Todo app: draft'),
  }
  const { data } = fakeData(versions)
  const popOut = vi.fn()
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} popOut={popOut} t={t} />)
  await frameOf('main')
  expect(screen.queryByRole('button', { name: en.restore })).toBeNull()
  chooseMore(en.download)
  await waitFor(() => { expect(data.download).toHaveBeenCalledTimes(1) })
  const [name, blob] = vi.mocked(data.download).mock.calls[0]!
  expect(name).toBe(downloadName('Todo app: draft', versions[2].version.createdAt))
  expect(name).toMatch(/^Todo-app-draft-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/u)
  const zip = unzipSync(new Uint8Array(await blob.arrayBuffer()))
  expect(Object.keys(zip).sort()).toEqual(['a.md', 'index.html', 'standalone/main.html'])
  expect(strFromU8(zip['standalone/main.html']!)).toContain('<h1>Todo</h1>')
  chooseMore(en.popOut)
  expect(popOut).toHaveBeenCalled()

  pickVersion(1)
  expect(await screen.findByText(footer(1, en.byRestore))).toBeTruthy()
  chooseMore(en.download)
  await waitFor(() => { expect(data.download).toHaveBeenCalledTimes(2) })
  expect(vi.mocked(data.download).mock.calls[1]![0]).toBe(downloadName('!!!', versions[1].version.createdAt))
  expect(vi.mocked(data.download).mock.calls[1]![0]).toMatch(/^artifact-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/u)
  vi.mocked(data.restore).mockRejectedValueOnce(new Error('conflict'))
  fireEvent.click(screen.getByRole('button', { name: en.restore }))
  expect(await screen.findByText('Not saved: conflict')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  expect(screen.getAllByRole('menuitem').map(item => item.textContent?.split('by ')[0])).toEqual(['Rename' + en.latest, en.changeRestore + 'restored ', en.restore])
  fireEvent.click(screen.getByRole('menuitem', { name: en.restore }))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  expect(data.restore).toHaveBeenLastCalledWith(ID, 1, 2)
  expect(await screen.findByText(footer(2, en.byAgent))).toBeTruthy()
  view.unmount()
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={undefined} data={data} t={t} />)
  await frameOf('main')
  expect(screen.queryByRole('button', { name: en.restore })).toBeNull()
})

it('keeps moved board positions without publishing, reports a refused move, and follows moves made elsewhere', async () => {
  const boards = [board('main', 'html', 'index.html'), board('doc', 'markdown', 'a.md', 500)]
  const { data } = fakeData({ 1: snapshot(1, boards, { ...page, 'a.md': 'doc' }), 2: snapshot(2, boards, { ...page, 'a.md': 'doc' }) })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} layoutRevision={1} data={data} t={t} />)
  const label = await screen.findByRole('button', { name: /^DOC/u })
  const left = (): string => (label.closest('section') as HTMLElement).style.left
  expect(data.layout).not.toHaveBeenCalled()
  const drag = (): void => { dragBy400(label) }
  vi.mocked(data.arrangeBoards).mockRejectedValueOnce(new Error('no such board'))
  drag()
  expect(left()).not.toBe('500px')
  expect(await screen.findByText('Not saved: no such board')).toBeTruthy()
  await waitFor(() => { expect(left()).toBe('500px') })
  expect(data.layout).toHaveBeenCalledTimes(1)
  drag()
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  const [artifact, entries] = vi.mocked(data.arrangeBoards).mock.calls[1]!
  const { board: moved, x = 0, y = 0 } = entries[0]!
  expect([artifact, moved]).toEqual([ID, 'doc'])
  expect(x).toBeGreaterThan(500)
  expect(y).toBeGreaterThan(0)
  expect(left()).toBe(`${String(x)}px`)
  expect(data.publish).not.toHaveBeenCalled()

  vi.mocked(data.layout).mockResolvedValueOnce([{ board: 'doc', x: 900, y: 40 }, { board: 'gone', x: 1, y: 1 }])
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} layoutRevision={2} data={data} t={t} />)
  await waitFor(() => { expect(left()).toBe('900px') })
  vi.mocked(data.layout).mockRejectedValueOnce(new Error('offline'))
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} layoutRevision={3} data={data} t={t} />)
  await waitFor(() => { expect(data.layout).toHaveBeenCalledTimes(3) })
  expect(left()).toBe('900px')
  const late = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  vi.mocked(data.layout).mockReturnValueOnce(late.promise)
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} layoutRevision={4} data={data} t={t} />)
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} layoutRevision={5} data={data} t={t} />)
  await waitFor(() => { expect(left()).toBe('500px') })
  await act(async () => { late.resolve([{ board: 'doc', x: 1, y: 1 }]); await late.promise })
  expect(left()).toBe('500px')
  vi.mocked(data.arrangeBoards).mockRejectedValueOnce('refused')
  vi.mocked(data.layout).mockRejectedValueOnce(new Error('offline'))
  drag()
  expect(await screen.findByText('Not saved: refused')).toBeTruthy()
  await waitFor(() => { expect(data.layout).toHaveBeenCalledTimes(6) })
  pickVersion(1)
  await waitFor(() => { expect(screen.getByRole('button', { name: /^DOC/u }).hasAttribute('data-movable')).toBe(false) })
})

it('keeps a layout change that saves while the version loads again over the loaded snapshot\'s layout', async () => {
  const boards = [board('main', 'html', 'index.html'), board('doc', 'markdown', 'a.md', 500)]
  const { data } = fakeData({ 1: snapshot(1, boards, { ...page, 'a.md': 'doc' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={1} data={data} t={t} />)
  const label = await screen.findByRole('button', { name: /^DOC/u })
  const left = (): string => (screen.getByRole('button', { name: /^DOC/u }).closest('section') as HTMLElement).style.left
  const saving = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  vi.mocked(data.arrangeBoards).mockReturnValueOnce(saving.promise)
  dragBy400(label)
  const dropped = left()
  chooseMore(en.reload)
  await waitFor(() => { expect(data.snapshot).toHaveBeenCalledTimes(2) })
  await act(async () => { await Promise.resolve() })
  expect(left()).toBe(dropped)
})

it('shows only the newest move\'s result and returns a refused board to its saved position', async () => {
  const boards = [board('main', 'html', 'index.html'), board('doc', 'markdown', 'a.md', 500)]
  const { data } = fakeData({ 1: snapshot(1, boards, { ...page, 'a.md': 'doc' }) })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={1} data={data} t={t} />)
  const label = await screen.findByRole('button', { name: /^DOC/u })
  const left = (): string => (label.closest('section') as HTMLElement).style.left
  const drag = (): void => { dragBy400(label) }
  const first = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  const second = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  vi.mocked(data.arrangeBoards).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  drag()
  const dropped = left()
  drag()
  const latest = left()
  expect(latest).not.toBe(dropped)
  const { x = 0, y = 0 } = vi.mocked(data.arrangeBoards).mock.calls[1]![1][0]!
  // A reading taken while the moves save, and the first move's result, are older than the second drop.
  vi.mocked(data.layout).mockResolvedValueOnce([{ board: 'doc', x: 1, y: 1 }])
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={2} data={data} t={t} />)
  await waitFor(() => { expect(data.layout).toHaveBeenCalledTimes(1) })
  await act(async () => { first.resolve([{ board: 'doc', x: 2, y: 2 }]); await first.promise })
  expect(left()).toBe(latest)
  await act(async () => { second.resolve([{ board: 'doc', x, y }]); await second.promise })
  expect(left()).toBe(`${String(x)}px`)

  // A reading that began before a drop does not undo it.
  const late = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  vi.mocked(data.layout).mockReturnValueOnce(late.promise)
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={3} data={data} t={t} />)
  await waitFor(() => { expect(data.layout).toHaveBeenCalledTimes(2) })
  drag()
  const third = left()
  await act(async () => { late.resolve([]); await late.promise })
  expect(left()).toBe(third)
  await waitFor(() => { expect(data.arrangeBoards).toHaveBeenCalledTimes(3) })

  vi.mocked(data.arrangeBoards).mockRejectedValueOnce(new Error('disk full'))
  vi.mocked(data.layout).mockRejectedValueOnce(new Error('offline'))
  drag()
  expect(await screen.findByText('Not saved: disk full')).toBeTruthy()
  await waitFor(() => { expect(left()).toBe(third) })

  // Positions read back after a refusal, and a refusal, change nothing once a newer drop has started.
  const reread = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  const unsettled = (): Promise<readonly ArtifactBoardLayout[]> => Promise.withResolvers<readonly ArtifactBoardLayout[]>().promise
  vi.mocked(data.arrangeBoards).mockRejectedValueOnce(new Error('busy')).mockReturnValueOnce(unsettled())
  vi.mocked(data.layout).mockReturnValueOnce(reread.promise)
  drag()
  expect(await screen.findByText('Not saved: busy')).toBeTruthy()
  await waitFor(() => { expect(data.layout).toHaveBeenCalledTimes(4) })
  drag()
  const fourth = left()
  await act(async () => { reread.resolve([{ board: 'doc', x: 1, y: 1 }]); await reread.promise })
  expect(left()).toBe(fourth)
  const refused = Promise.withResolvers<readonly ArtifactBoardLayout[]>()
  vi.mocked(data.arrangeBoards).mockReturnValueOnce(refused.promise).mockReturnValueOnce(unsettled())
  drag()
  drag()
  const fifth = left()
  await act(async () => { refused.reject(new Error('stale')); await refused.promise.catch((_refused: unknown) => undefined) })
  expect(screen.queryByText('Not saved: stale')).toBeNull()
  expect(left()).toBe(fifth)
})

it('hands errors of the newest version to the agent after sending the waiting report', async () => {
  const { data, handlers } = fakeData({
    1: snapshot(1, [board('main', 'html', 'index.html')], page),
    2: snapshot(2, [board('main', 'html', 'index.html')], page, 'agent', 'Todo'),
  })
  const discuss = vi.fn()
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} discuss={discuss} t={t} />)
  await loadedFrame()
  const fixButtons = () => screen.queryAllByRole('button', { name: en.fixWithAgent })
  act(() => { handlers[0]!.onDiagnostic({ level: 'warning', message: 'slow' }) })
  expect(fixButtons()).toEqual([])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => { handlers[0]!.onDiagnostic({ level: 'error', message: 'boom', line: 4 }) })
    expect(fixButtons()).toHaveLength(1)
    expect(data.reportProblems).not.toHaveBeenCalled()
    fireEvent.click(fixButtons()[0]!)
    expect(data.reportProblems).toHaveBeenCalledTimes(1)
    expect(vi.mocked(data.reportProblems).mock.calls[0]).toEqual([ID, 2, 'main', [
      { level: 'warning', message: 'slow' }, { level: 'error', message: 'boom', line: 4 },
    ]])
    expect(vi.mocked(data.reportProblems).mock.invocationCallOrder[0]).toBeLessThan(discuss.mock.invocationCallOrder[0]!)
    expect(discuss).toHaveBeenCalledWith(t('fixErrors', { title: 'Todo', id: ID }))
    act(() => { vi.advanceTimersByTime(5000) })
    expect(data.reportProblems).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '1 error, 1 warning' }))
    expect(fixButtons()).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: en.problemsTitle })).getByRole('button', { name: en.fixWithAgent })).toBeTruthy()
    fireEvent.click(fixButtons()[0]!)
    expect(data.reportProblems).toHaveBeenCalledTimes(1)
    expect(discuss).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }

  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} t={t} />)
  expect(fixButtons()).toEqual([])
  pickVersion(1)
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} discuss={discuss} t={t} />)
  await waitFor(() => { expect(screen.getByText(footer(1, en.byAgent))).toBeTruthy() })
  // The frame of version 1 gets a channel of its own; the problems it reports belong to version 1.
  const reported = handlers.length
  act(() => { hello(screen.getByTitle('MAIN')) })
  expect(handlers).toHaveLength(reported + 1)
  act(() => { handlers.at(-1)!.onDiagnostic({ level: 'error', message: 'old' }) })
  expect(screen.getByRole('button', { name: '1 error' }).hasAttribute('data-errors')).toBe(true)
  expect(fixButtons()).toEqual([])
})

function snapshotVersion() {
  return snapshot(3, [], {}).version
}

it('reports each board\'s problems for the shown version after they settle', async () => {
  const { data, handlers } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<script src="gone.js"></script>' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await loadedFrame()
  act(() => { handlers[0]!.onDiagnostic({ level: 'error', message: 'boom', line: 4 }) })
  await waitFor(() => { expect(data.reportProblems).toHaveBeenCalled() }, { timeout: 3000 })
  expect(vi.mocked(data.reportProblems).mock.calls.at(-1)).toEqual([ID, 1, 'main', [
    { level: 'warning', message: 'Missing files: gone.js' },
    { level: 'error', message: 'boom', line: 4 },
  ]])
})

it('edits a file of the newest version and compares it with another version', async () => {
  const versions = {
    1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<h1>Old</h1>', 'gone.css': 'x' }),
    2: snapshot(2, [board('main', 'html', 'index.html')], { 'index.html': '<h1>Todo</h1>', 'app.js': 'go()' }),
    3: snapshot(3, [board('main', 'html', 'index.html')], { 'index.html': '<h1>Todo</h1>', 'app.js': 'go()' }),
    4: snapshot(4, [board('main', 'html', 'index.html')], { 'index.html': '<h1>Todo</h1>', 'app.js': 'go()', 'long.txt': Array.from({ length: 600 }, (_, i) => `line ${String(i)}`).join('\n') }),
  }
  const { data } = fakeData(versions)
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} t={t} />)
  await screen.findByTitle('MAIN')
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.click(screen.getByRole('button', { name: en.edit }))
  const editor = screen.getByRole('textbox', { name: 'Contents of index.html' })
  expect(screen.getByRole('button', { name: en.save })).toHaveProperty('disabled', true)
  fireEvent.change(editor, { target: { value: '<h1>New</h1>' } })
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  expect(await screen.findByText('Not saved: newer version exists')).toBeTruthy()
  vi.mocked(data.publish).mockRejectedValueOnce('offline')
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  expect(await screen.findByText('Not saved: offline')).toBeTruthy()
  vi.mocked(data.publish).mockResolvedValueOnce(snapshotVersion())
  fireEvent.click(screen.getByRole('button', { name: en.save }))
  await waitFor(() => { expect(screen.queryByRole('textbox', { name: 'Contents of index.html' })).toBeNull() })
  expect(data.publish).toHaveBeenLastCalledWith(ID, 2, { files: [{ path: 'index.html', content: '<h1>New</h1>' }], note: 'Edited index.html' })
  fireEvent.click(screen.getByRole('button', { name: en.edit }))
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))

  const compare = screen.getByRole('combobox', { name: en.compareLabel })
  // Every fixture summary was made at epoch millisecond 1, long ago.
  expect([...compare.querySelectorAll('option')].map(option => option.textContent?.replace(/\d+ y ago$/u, 'long ago'))).toEqual([
    en.compareOff, `Compare with ${en.changeByAgent} · long ago`, `Compare with ${en.changeByAgent} · long ago`, `Compare with ${en.changeByAgent} · long ago`,
  ])
  fireEvent.change(compare, { target: { value: '1' } })
  expect(screen.getByRole('status').textContent).toBe(en.loading)
  expect((await screen.findAllByText('gone.css')).length).toBeGreaterThan(0)
  expect(screen.getAllByText('app.js').length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: en.edit })).toBeNull()
  fireEvent.change(compare, { target: { value: '3' } })
  expect(await screen.findByText(en.compareSame)).toBeTruthy()
  fireEvent.change(compare, { target: { value: '4' } })
  expect((await screen.findAllByText('long.txt')).length).toBeGreaterThan(0)
  expect(screen.getAllByRole('button', { name: /^Show \d+ more lines$/u }).length).toBeGreaterThan(0)
  vi.mocked(data.snapshot).mockRejectedValueOnce(new Error('gone'))
  fireEvent.change(compare, { target: { value: '1' } })
  expect(await screen.findByText(en.compareFailed)).toBeTruthy()
  fireEvent.change(compare, { target: { value: '' } })
  expect(screen.getByRole('button', { name: en.edit })).toBeTruthy()

  pickVersion(1)
  expect(await screen.findByText(footer(1, en.byAgent))).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.edit })).toBeNull()
})

it('keeps an open file edit on its version when the agent publishes, then follows the newest version again', async () => {
  const versions = {
    1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<h1>One</h1>' }),
    2: snapshot(2, [board('main', 'html', 'index.html')], { 'index.html': '<h1>Two</h1>' }),
  }
  const { data } = fakeData(versions)
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await frameOf('main')
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.click(screen.getByRole('button', { name: en.edit }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Contents of index.html' }), { target: { value: 'draft' } })
  expect(screen.getByRole('button', { name: en.history })).toHaveProperty('disabled', true)
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} data={data} t={t} />)
  await waitFor(() => { expect(screen.queryByRole('button', { name: en.save })).toBeNull() })
  expect(screen.getByRole('textbox', { name: 'Contents of index.html' })).toHaveProperty('value', 'draft')
  expect(screen.queryByRole('button', { name: en.restore })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(await screen.findByText(footer(2, en.byAgent))).toBeTruthy()
  pickVersion(1)
  expect(await screen.findByText(footer(1, en.byAgent))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.restore }))
  expect(data.restore).toHaveBeenCalled()
})
