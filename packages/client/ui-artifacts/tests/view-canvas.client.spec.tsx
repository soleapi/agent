// @vitest-environment jsdom
/** Every artifact opens on the canvas, whole-page boards grow with their pages, and one board can fill the panel. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import { en } from '../src/client/locales.ts'
import { board, chooseMore, fakeData, hello, ID, LIMIT, observers, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
})
afterEach(cleanup)

const page = { 'index.html': '<h1>Page</h1>' }

function desktop(id: string, kind: ArtifactBoard['kind'], entry: string, x = 0): ArtifactBoard {
  return { id, name: id.toUpperCase(), kind, entry, width: 1280, height: 800, x, y: 0 }
}

/** Wait for a board's frame and connect its channel. */
async function connect(title: string): Promise<void> {
  const frame = await screen.findByTitle(title)
  act(() => { hello(frame); fireEvent.load(frame) })
}

const shownHeight = (name: string): string => screen.getByRole('region', { name }).style.height
const plane = (): HTMLElement => document.querySelector<HTMLElement>('[style*="translate("]')!

it('shows a single board on the canvas, fitted to its width with its top near the top', async () => {
  const { data } = fakeData({ 1: snapshot(1, [desktop('page', 'html', 'index.html')], page) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await screen.findByTitle('PAGE')
  expect(screen.getByRole('group', { name: en.canvasLabel })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'PAGE · 1280' })).toBeTruthy()
  // (1000 - 2 × 32) / 1280, never above 100%.
  expect(document.querySelector('[aria-live]')!.textContent).toBe('73%')
  expect(plane().style.transform).toMatch(/^translate\(32(?:\.\d+)?px, 56px\)/u)
  expect(screen.getByRole('tab', { name: en.viewCanvas }).getAttribute('aria-selected')).toBe('true')
  expect(document.getElementById(`${ID}-boards-canvas-panel`)!.getAttribute('aria-labelledby')).toBe(`${ID}-boards-canvas`)
})

it('grows an html board to its page, keeps a page that follows the frame height at its set height, and starts again on reload', async () => {
  const { data, handlers } = fakeData({
    1: snapshot(1, [desktop('page', 'html', 'index.html'), desktop('art', 'svg', 'a.svg', 1400)], { ...page, 'a.svg': '<svg/>' }),
  })
  render(<ArtifactView theme="light" pageHeightLimit={3000} id={ID} head={1} data={data} t={t} />)
  await connect('PAGE')
  await connect('ART')
  const [flowing, art] = handlers
  act(() => { flowing!.onPageSize({ height: 2400, viewport: 800 }) })
  expect(shownHeight('PAGE')).toBe('2400px')
  act(() => { flowing!.onPageSize({ height: 2400, viewport: 2400 }) })
  expect(shownHeight('PAGE')).toBe('2400px')
  // Content added later grows the board again, up to the limit.
  act(() => { flowing!.onPageSize({ height: 9000, viewport: 2400 }) })
  act(() => { flowing!.onPageSize({ height: 9000, viewport: 3000 }) })
  expect(shownHeight('PAGE')).toBe('3000px')
  act(() => { art!.onPageSize({ height: 5000, viewport: 800 }) })
  expect(shownHeight('ART')).toBe('800px')

  chooseMore(en.reload)
  // The reloaded frame replaces the old one and starts again from the set height.
  await waitFor(() => { expect(shownHeight('PAGE')).toBe('800px') })
  await connect('PAGE')
  const sections = handlers.at(-1)!
  // Three sections of height: 100vh: the content grows with the frame.
  act(() => { sections.onPageSize({ height: 2400, viewport: 800 }) })
  expect(shownHeight('PAGE')).toBe('2400px')
  act(() => { sections.onPageSize({ height: 7200, viewport: 2400 }) })
  expect(shownHeight('PAGE')).toBe('800px')
  act(() => { sections.onPageSize({ height: 2400, viewport: 800 }) })
  expect(shownHeight('PAGE')).toBe('800px')
})

it('grows a Markdown board to its document', async () => {
  const { data } = fakeData({ 1: snapshot(1, [desktop('doc', 'markdown', 'a.md')], { 'a.md': '# Long' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await screen.findByRole('heading', { name: 'Long' })
  const box = screen.getByRole('region', { name: 'DOC' }).querySelector('[class*="boardBody"]')!.firstElementChild!.firstElementChild!
  const observer = observers.find(entry => entry.targets.has(box))!
  expect(observer.targets.size).toBe(2)
  // A 15px horizontal scrollbar below the document counts in both heights.
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 3000 })
  Object.defineProperty(box, 'offsetHeight', { configurable: true, value: 800 })
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 785 })
  act(() => { observer.callback() })
  expect(shownHeight('DOC')).toBe('3015px')
  Object.defineProperty(box, 'offsetHeight', { configurable: true, value: 3015 })
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 3000 })
  act(() => { observer.callback() })
  expect(shownHeight('DOC')).toBe('3015px')
})

it('fills the panel with one picked board, remembers the choice per artifact, and returns to the canvas', async () => {
  const { data, handlers, viewport } = fakeData({
    1: snapshot(1, [board('main', 'html', 'index.html'), board('side', 'markdown', 's.md', 500)], { ...page, 's.md': 'Side notes' }),
  })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await connect('MAIN')
  // On the canvas the page is laid out for the board's set size.
  expect(viewport).toHaveBeenLastCalledWith({ width: 400, height: 300 })
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  expect(data.boardViews.read(ID)).toBe('fill')
  expect(data.boardViews.read('art_other')).toBe('canvas')
  expect(screen.queryByRole('group', { name: en.canvasLabel })).toBeNull()
  expect(document.getElementById(`${ID}-boards-fill-panel`)).toBeTruthy()
  expect(screen.queryByText('Side notes')).toBeNull()
  await connect('MAIN')
  expect(viewport).toHaveBeenLastCalledWith(null)
  // A board filling the panel keeps its size whatever its page reports.
  act(() => { handlers.at(-1)!.onPageSize({ height: 2400, viewport: 300 }) })
  const pick = screen.getByRole('combobox', { name: en.boardPick })
  expect([...pick.querySelectorAll('option')].map(option => option.textContent)).toEqual(['MAIN · 400', 'SIDE · 400'])
  fireEvent.change(pick, { target: { value: 'side' } })
  expect(screen.getByText('Side notes')).toBeTruthy()
  expect(screen.queryByTitle('MAIN')).toBeNull()
  view.unmount()

  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  expect((await screen.findByRole('tab', { name: en.viewFill })).getAttribute('aria-selected')).toBe('true')
  expect(await screen.findByTitle('MAIN')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  expect(screen.getByRole('group', { name: en.canvasLabel })).toBeTruthy()
  expect(screen.getByText('Side notes')).toBeTruthy()
  expect(data.boardViews.read(ID)).toBe('canvas')
})

it('fills the panel without a board picker for one board and with nothing for none', async () => {
  const one = fakeData({ 1: snapshot(1, [board('doc', 'markdown', 'a.md')], { 'a.md': 'Only' }) })
  one.data.boardViews.write(ID, 'fill')
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={one.data} t={t} />)
  expect(await screen.findByText('Only')).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: en.boardPick })).toBeNull()
  cleanup()
  const none = fakeData({ 1: snapshot(1, [], { 'a.md': 'Unused' }) })
  none.data.boardViews.write(ID, 'fill')
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={none.data} t={t} />)
  expect(await screen.findByRole('tab', { name: en.viewFill })).toBeTruthy()
  expect(document.querySelector(`#${ID}-boards-fill-panel [class*="single"]`)!.childElementCount).toBe(0)
})

it('anchors a comment at the page point on a grown board and adds the page scroll on a board at its set height', async () => {
  const { data, handlers, inspect } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], page) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await connect('MAIN')
  act(() => {
    handlers[0]!.onPageSize({ height: 1200, viewport: 300 })
    handlers[0]!.onPageSize({ height: 1200, viewport: 1200 })
  })
  expect(shownHeight('MAIN')).toBe('1200px')
  const place = async (x: number, y: number, text: string): Promise<void> => {
    fireEvent.click(screen.getByRole('button', { name: 'Place a comment on MAIN' }), { clientX: x, clientY: y })
    fireEvent.change(await screen.findByRole('textbox', { name: en.commentTitle }), { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: en.commentPost }))
    await screen.findByRole('button', { name: new RegExp(`: ${text}$`, 'u') })
  }
  fireEvent.click(screen.getByRole('button', { name: en.commentMode }))
  // The grown frame does not scroll, so the page point is the board point.
  inspect.mockResolvedValueOnce({ selector: 'footer', scrollX: 0, scrollY: 0 })
  await place(40, 1100, 'Grown')
  expect(data.addComment).toHaveBeenLastCalledWith(ID, expect.objectContaining({ anchor: { x: 40, y: 1100, selector: 'footer' } }))
  expect(screen.getByRole('button', { name: 'Comment 1: Grown' }).style.top).toBe('1100px')

  chooseMore(en.reload)
  // The reloaded frame replaces the old one and starts again from the set height.
  await waitFor(() => { expect(shownHeight('MAIN')).toBe('300px') })
  await connect('MAIN')
  expect(handlers).toHaveLength(2)
  act(() => {
    handlers.at(-1)!.onPageSize({ height: 900, viewport: 300 })
    handlers.at(-1)!.onPageSize({ height: 2700, viewport: 900 })
  })
  expect(shownHeight('MAIN')).toBe('300px')
  // The page scrolls inside the board, so its scroll offset turns the board point into a page point.
  inspect.mockResolvedValueOnce({ selector: 'section', scrollX: 5, scrollY: 600 })
  await place(40, 100, 'Fixed')
  expect(data.addComment).toHaveBeenLastCalledWith(ID, expect.objectContaining({ anchor: { x: 45, y: 700, selector: 'section' } }))
})

it('measures a grown board again after the user changes its width, and keeps a height the user set', async () => {
  const { data, handlers } = fakeData({ 1: snapshot(1, [desktop('page', 'html', 'index.html')], page) })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={1} data={data} t={t} />)
  await connect('PAGE')
  act(() => { handlers.at(-1)!.onPageSize({ height: 2400, viewport: 800 }) })
  expect(shownHeight('PAGE')).toBe('2400px')
  vi.mocked(data.layout).mockResolvedValueOnce([{ board: 'page', width: 1024 }])
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={2} data={data} t={t} />)
  await waitFor(() => { expect(screen.getByRole('region', { name: 'PAGE' }).style.width).toBe('1024px') })
  expect(shownHeight('PAGE')).toBe('800px')
  act(() => { handlers.at(-1)!.onPageSize({ height: 3000, viewport: 800 }) })
  expect(shownHeight('PAGE')).toBe('3000px')
  vi.mocked(data.layout).mockResolvedValueOnce([{ board: 'page', width: 1024, height: 600 }])
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} layoutRevision={3} data={data} t={t} />)
  await waitFor(() => { expect(shownHeight('PAGE')).toBe('600px') })
  act(() => { handlers.at(-1)!.onPageSize({ height: 3000, viewport: 600 }) })
  expect(shownHeight('PAGE')).toBe('600px')
})

it('shows a board filling the panel and starts a comment on it from the board menu', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html'), board('side', 'markdown', 's.md', 500)], { ...page, 's.md': 'Side' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await connect('MAIN')
  const layer = (name: string) => screen.getByRole('region', { name }).querySelector('[data-hit]')!
  fireEvent.contextMenu(layer('SIDE'))
  fireEvent.click(screen.getByRole('menuitem', { name: en.menuCommentHere }))
  expect(await screen.findByText('On SIDE')).toBeTruthy()
  expect(screen.getByRole('complementary', { name: en.commentsTitle })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  fireEvent.contextMenu(layer('SIDE'))
  fireEvent.click(screen.getByRole('menuitem', { name: en.menuShowFill }))
  expect(screen.getByRole('tab', { name: en.viewFill }).getAttribute('aria-selected')).toBe('true')
  expect(data.boardViews.read(ID)).toBe('fill')
  expect(screen.getByText('Side')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  fireEvent.contextMenu(screen.getByRole('group', { name: en.canvasLabel }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.shortcutsTitle }))
  expect(screen.getByRole('dialog', { name: en.shortcutsTitle })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('dialog', { name: en.shortcutsTitle }), { key: 'Escape' })
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  // With the Comment tool, the board filling the panel takes the click for a comment.
  fireEvent.keyDown(screen.getByText('Side'), { key: 'c', code: 'KeyC' })
  fireEvent.click(screen.getByRole('button', { name: 'Place a comment on SIDE' }), { clientX: 5, clientY: 6 })
  expect(await screen.findByText('On SIDE')).toBeTruthy()
})
