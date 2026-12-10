// @vitest-environment jsdom
/**
 * The artifact view's tools bar, zoom menu, and shortcut sheet, and canvas shortcuts from every place they may come
 * from: the canvas, the toolbar, a board's page through its frame, and the document while the pointer is over the boards.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import { canvasKeys } from '../src/client/CanvasToolbar.tsx'
import type { FrameInput } from '../src/client/frame/bridge.ts'
import { en } from '../src/client/locales.ts'
import { board, fakeData, hello, ID, LIMIT, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
  // View changes apply at once under reduced motion.
  window.matchMedia = () => ({ matches: true }) as Partial<MediaQueryList> as MediaQueryList
})
afterEach(cleanup)

const page = { 'index.html': '<h1>Page</h1><input>' }

/** Show a two-board artifact on the canvas with its first frame connected. */
async function open() {
  // 1800 pixels of boards fit a 1000-pixel viewport at (1000 - 2 × 32) / 1800, 52%.
  const boards = [{ ...board('main', 'html', 'index.html'), width: 1280 }, board('side', 'markdown', 's.md', 1400)]
  const fixture = fakeData({ 1: snapshot(1, boards, { ...page, 's.md': 'Side' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={fixture.data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  act(() => { hello(frame); fireEvent.load(frame) })
  const canvas = screen.getByRole('group', { name: en.canvasLabel })
  const zoom = () => screen.getByRole('button', { name: /^Zoom, \d+%$/u }).textContent
  const forward = (input: FrameInput) => { act(() => { fixture.handlers[0]!.onInput(input) }) }
  const key = (key: string, code: string, modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat', boolean>> = {}, phase: 'down' | 'up' = 'down'): FrameInput =>
    ({ kind: 'key', phase, key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...modifiers })
  return { ...fixture, frame, canvas, zoom, forward, key }
}

const pressed = (name: string): string | null => screen.getByRole('button', { name }).getAttribute('aria-pressed')

it('shows one tools bar with the tools, the view switch, and the zoom, and no other canvas controls', async () => {
  const { zoom } = await open()
  const bar = screen.getByRole('toolbar', { name: en.canvasControls })
  expect(within(bar).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
    en.toolMove, en.toolHand, en.commentMode, 'Zoom, 52%',
  ])
  expect(within(bar).getByRole('tab', { name: en.viewCanvas }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getAllByRole('toolbar')).toHaveLength(1)
  expect(zoom()).toBe('52%')
  expect(pressed(en.toolMove)).toBe('true')
  expect(within(bar).getByRole('button', { name: en.toolHand }).getAttribute('aria-keyshortcuts')).toBe('H')
  // A press on a tool keeps focus where it was, so keys keep reaching the canvas.
  expect(fireEvent.mouseDown(within(bar).getByRole('button', { name: en.toolHand }))).toBe(false)
  fireEvent.click(within(bar).getByRole('button', { name: en.toolHand }))
  expect(pressed(en.toolHand)).toBe('true')
  expect(screen.getByTitle('MAIN').style.pointerEvents).toBe('none')
  fireEvent.click(within(bar).getByRole('button', { name: en.commentMode }))
  expect(pressed(en.commentMode)).toBe('true')
  expect(screen.getByRole('complementary', { name: en.commentsTitle })).toBeTruthy()
  fireEvent.click(within(bar).getByRole('button', { name: en.toolMove }))
  expect(screen.queryByRole('button', { name: 'Place a comment on MAIN' })).toBeNull()
  expect(screen.getByTitle('MAIN').style.pointerEvents).toBe('none')
  // Switching to the code leaves the Comment tool; the Hand tool stays for the return.
  fireEvent.click(within(bar).getByRole('button', { name: en.commentMode }))
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.click(screen.getByRole('tab', { name: en.preview }))
  expect(pressed(en.toolMove)).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: en.toolHand }))
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.click(screen.getByRole('tab', { name: en.preview }))
  expect(pressed(en.toolHand)).toBe('true')
})

it('shows ⌘ and ⇧ on Apple devices and Ctrl and Shift elsewhere', () => {
  expect(canvasKeys(true)).toMatchObject({ in: ['⌘', '+'], out: ['⌘', '-'], fit: ['⇧', '1'], selection: ['⇧', '2'], zoom100: ['⇧', '0'], zoomModifier: '⌘' })
  expect(canvasKeys(false)).toMatchObject({ in: ['Ctrl', '+'], fit: ['Shift', '1'], zoomModifier: 'Ctrl', space: ['Space'], escape: ['Esc'] })
})

it('zooms from the zoom menu and opens the shortcut sheet from it', async () => {
  const { zoom } = await open()
  const choose = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Zoom, \d+%$/u }))
    fireEvent.click(screen.getByRole('menuitem', { name }))
  }
  fireEvent.click(screen.getByRole('button', { name: /^Zoom, \d+%$/u }))
  const rows = screen.getAllByRole('menuitem')
  expect(rows.map(row => row.textContent)).toEqual([
    `${en.zoomIn}Ctrl+`, `${en.zoomOut}Ctrl-`, `${en.zoomFit}Shift1`, `${en.zoomSelection}Shift2`, 'Zoom to 50%', 'Zoom to 100%Shift0',
    'Zoom to 200%', `${en.shortcutsTitle}?`,
  ])
  fireEvent.keyDown(screen.getByRole('menuitem', { name: en.zoomIn }), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  for (const [name, shown] of [[en.zoomIn, '67%'], [en.zoomOut, '50%'], ['Zoom to 200%', '200%'], ['Zoom to 50%', '50%'], ['Zoom to 100%', '100%'],
    [en.zoomFit, '52%'], [en.zoomSelection, '52%']] as const) {
    choose(name)
    expect(zoom(), name).toBe(shown)
  }
  choose(en.shortcutsTitle)
  const sheet = screen.getByRole('dialog', { name: en.shortcutsTitle })
  expect(within(sheet).getByText(en.toolHand).nextElementSibling!.textContent).toBe('H')
  expect(within(sheet).getByText(en.shortcutPan).nextElementSibling!.textContent).toBe('Space')
  expect(within(sheet).getByText('Zoom at the pointer: pinch, or scroll with Ctrl').nextElementSibling!.textContent).toBe('')
  expect(within(sheet).getByText(en.shortcutEscape).nextElementSibling!.textContent).toBe('Esc')
  expect(within(sheet).getByText('Zoom in; hold to zoom continuously').nextElementSibling!.textContent).toBe('Ctrl+')
  expect(within(sheet).getByText('Zoom out; hold to zoom continuously').nextElementSibling!.textContent).toBe('Ctrl-')
  // Keys pressed while the sheet is open stay the sheet's.
  expect(fireEvent.keyDown(sheet, { key: 'h', code: 'KeyH' })).toBe(true)
  fireEvent.click(within(sheet).getByRole('button', { name: en.close }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(pressed(en.toolMove)).toBe('true')
})

it('runs shortcuts with focus on the canvas or the toolbar, and marks them handled', async () => {
  const { canvas, zoom } = await open()
  const bar = screen.getByRole('toolbar', { name: en.canvasControls })
  const press = (target: Element, key: string, code: string, modifiers: Record<string, boolean> = {}) =>
    fireEvent.keyDown(target, { key, code, ...modifiers })
  expect(press(canvas, ')', 'Digit0', { shiftKey: true })).toBe(false)
  expect(zoom()).toBe('100%')
  // Ctrl/⌘ + = and - are cancelled so the browser does not zoom the application.
  expect(press(canvas, '-', 'Minus', { ctrlKey: true })).toBe(false)
  expect(zoom()).toBe('67%')
  expect(press(within(bar).getByRole('button', { name: en.toolMove }), '=', 'Equal', { metaKey: true })).toBe(false)
  expect(zoom()).toBe('100%')
  expect(press(within(bar).getByRole('button', { name: en.toolMove }), '!', 'Digit1', { shiftKey: true })).toBe(false)
  expect(zoom()).toBe('52%')
  expect(press(within(bar).getByRole('button', { name: en.toolMove }), 'h', 'KeyH')).toBe(false)
  expect(pressed(en.toolHand)).toBe('true')
  expect(press(canvas, 'v', 'KeyV')).toBe(false)
  expect(pressed(en.toolMove)).toBe('true')
  // Shift+2 fits the selected board, Escape clears the selection, and then Shift+2 fits every board.
  fireEvent.click(screen.getByRole('button', { name: 'SIDE · 400' }))
  press(canvas, '@', 'Digit2', { shiftKey: true })
  expect(zoom()).toBe('100%')
  expect(press(canvas, 'Escape', 'Escape')).toBe(false)
  expect(press(canvas, 'Escape', 'Escape')).toBe(true)
  press(canvas, '@', 'Digit2', { shiftKey: true })
  expect(zoom()).toBe('52%')
  expect(press(canvas, '?', 'Slash', { shiftKey: true })).toBe(false)
  expect(screen.getByRole('dialog', { name: en.shortcutsTitle })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  expect(press(canvas, 'a', 'KeyA')).toBe(true)
  // An open menu keeps its keys.
  fireEvent.click(screen.getByRole('button', { name: /^Zoom, \d+%$/u }))
  expect(press(screen.getByRole('menuitem', { name: en.zoomIn }), 'h', 'KeyH')).toBe(true)
  expect(pressed(en.toolMove)).toBe('true')
})

it('steps once for a zoom key tap and zooms at x2 per second while it is held, from the canvas and from a board\'s page', async () => {
  const { canvas, zoom, forward, key } = await open()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  try {
    const percent = (): number => Number(zoom().replace('%', ''))
    // A tap steps to the next level and nothing more.
    expect(fireEvent.keyDown(canvas, { key: '=', code: 'Equal' })).toBe(false)
    fireEvent.keyUp(canvas, { key: '=', code: 'Equal' })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(zoom()).toBe('67%')
    // Held: one step, then x2 in the second after the delay; repeats are handled without stepping, and the release stops it.
    fireEvent.keyDown(canvas, { key: '=', code: 'Equal' })
    expect(zoom()).toBe('100%')
    act(() => { vi.advanceTimersByTime(300) })
    for (let repeat = 0; repeat < 30; repeat += 1) {
      expect(fireEvent.keyDown(canvas, { key: '=', code: 'Equal', ctrlKey: true, repeat: true })).toBe(false)
      act(() => { vi.advanceTimersByTime(1000 / 30) })
    }
    expect(percent()).toBeGreaterThanOrEqual(195)
    expect(percent()).toBeLessThanOrEqual(205)
    fireEvent.keyUp(document.body, { key: '=', code: 'Equal' })
    const released = zoom()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(zoom()).toBe(released)

    // A pointer press, the window's blur, a hidden page, and a tool change each end a hold.
    const stoppers: readonly (() => void)[] = [
      () => { fireEvent.pointerDown(document.body) },
      () => { fireEvent.blur(window) },
      () => { fireEvent(document, new Event('visibilitychange')) },
      () => { fireEvent.click(screen.getByRole('button', { name: en.toolHand })) },
    ]
    for (const stop of stoppers) {
      fireEvent.keyDown(canvas, { key: '-', code: 'Minus' })
      act(() => { vi.advanceTimersByTime(500) })
      stop()
      const stopped = zoom()
      act(() => { vi.advanceTimersByTime(500) })
      expect(zoom()).toBe(stopped)
      fireEvent.keyUp(document.body, { key: '-', code: 'Minus' })
    }

    // From a board's page: its forwarded release ends the hold, and a forwarded repeat never steps.
    forward(key(')', 'Digit0', { shiftKey: true }))
    forward(key('=', 'Equal'))
    expect(zoom()).toBe('150%')
    forward(key('=', 'Equal', { repeat: true }))
    expect(zoom()).toBe('150%')
    act(() => { vi.advanceTimersByTime(1300) })
    expect(percent()).toBeGreaterThanOrEqual(290)
    expect(percent()).toBeLessThanOrEqual(310)
    forward(key('=', 'Equal', {}, 'up'))
    const fromPage = zoom()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(zoom()).toBe(fromPage)

    // Leaving the canvas for the code ends a hold; the canvas fits the boards again on return.
    fireEvent.keyDown(canvas, { key: '=', code: 'Equal' })
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.click(screen.getByRole('tab', { name: en.code }))
    act(() => { vi.advanceTimersByTime(500) })
    fireEvent.click(screen.getByRole('tab', { name: en.preview }))
    act(() => { vi.advanceTimersByTime(500) })
    expect(zoom()).toBe('52%')
    fireEvent.keyUp(document.body, { key: '=', code: 'Equal' })
  } finally {
    vi.useRealTimers()
  }
})

it('holds Space to pan with grab cursors, except on a control Space activates, and releases it on keyup or blur', async () => {
  const { canvas, frame } = await open()
  expect(fireEvent.keyDown(screen.getByRole('button', { name: en.toolHand }), { key: ' ', code: 'Space' })).toBe(true)
  expect(canvas.hasAttribute('data-grab')).toBe(false)
  expect(fireEvent.keyDown(canvas, { key: ' ', code: 'Space' })).toBe(false)
  expect(canvas.hasAttribute('data-grab')).toBe(true)
  expect(frame.style.pointerEvents).toBe('none')
  fireEvent.keyUp(document.body, { key: 'Shift', code: 'ShiftLeft' })
  expect(canvas.hasAttribute('data-grab')).toBe(true)
  fireEvent.keyUp(document.body, { key: ' ', code: 'Space' })
  expect(canvas.hasAttribute('data-grab')).toBe(false)
  fireEvent.keyDown(canvas, { key: ' ', code: 'Space' })
  // Focus moving into a board's page blurs the window; the page then reports the release itself.
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => frame })
  try {
    fireEvent.blur(window)
    expect(canvas.hasAttribute('data-grab')).toBe(true)
  } finally {
    Reflect.deleteProperty(document, 'activeElement')
  }
  fireEvent.blur(window)
  expect(canvas.hasAttribute('data-grab')).toBe(false)
})

it('applies the keys, wheels, and drags a board\'s page forwards', async () => {
  const { forward, key, zoom, canvas, frame } = await open()
  forward(key('!', 'Digit1', { shiftKey: true }))
  forward(key(')', 'Digit0', { shiftKey: true }))
  expect(zoom()).toBe('100%')
  forward(key('h', 'KeyH'))
  expect(pressed(en.toolHand)).toBe('true')
  forward(key(' ', 'Space'))
  expect(canvas.hasAttribute('data-grab')).toBe(true)
  forward(key(' ', 'Space', {}, 'up'))
  forward(key('v', 'KeyV'))
  expect(canvas.hasAttribute('data-grab')).toBe(false)
  forward(key('c', 'KeyC'))
  expect(pressed(en.commentMode)).toBe('true')
  forward(key('Escape', 'Escape'))
  expect(pressed(en.toolMove)).toBe('true')
  forward(key('?', 'Slash', { shiftKey: true }))
  // While the sheet is open, forwarded keys are ignored.
  forward(key('h', 'KeyH'))
  expect(pressed(en.toolMove)).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: en.close }))
  // A forwarded key that is no canvas shortcut changes nothing.
  forward(key('a', 'KeyA'))
  // The frame's pointer, in its CSS pixels, lands on the canvas at the frame's position and scale.
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 }) as DOMRect
  frame.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 150 }) as DOMRect
  Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: 400 })
  const plane = () => document.querySelector<HTMLElement>('[style*="translate("]')!.style.transform
  const before = plane()
  forward({ kind: 'wheel', clientX: 0, clientY: 0, deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false })
  expect(zoom()).toBe('118%')
  // Zooming about (100, 50) keeps that point still: x' = 100 - (100 - x) × 2^0.24.
  const [x] = /translate\((?<x>[-\d.]+)px/u.exec(plane())!.slice(1).map(Number)
  const [x0] = /translate\((?<x>[-\d.]+)px/u.exec(before)!.slice(1).map(Number)
  expect(x).toBeCloseTo(100 - (100 - x0!) * 2 ** 0.24, 6)
  Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: 0 })
  forward({ kind: 'wheel', clientX: 0, clientY: 0, deltaX: 0, deltaY: 30, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false })
  const panned = plane()
  forward({ kind: 'pan', phase: 'start', screenX: 0, screenY: 0 })
  forward({ kind: 'pan', phase: 'move', screenX: 0, screenY: 40 })
  forward({ kind: 'pan', phase: 'end', screenX: 0, screenY: 40 })
  expect(plane()).not.toBe(panned)
})

it('takes shortcuts from the document while the pointer is over the boards, but not from text fields or elsewhere', async () => {
  const { zoom } = await open()
  const outside = document.createElement('input')
  const button = document.createElement('button')
  document.body.append(outside, button)
  try {
    const panel = document.getElementById(`${ID}-boards-canvas-panel`)!
    expect(fireEvent.keyDown(button, { key: ')', code: 'Digit0', shiftKey: true })).toBe(true)
    expect(zoom()).toBe('52%')
    fireEvent.pointerEnter(panel)
    expect(fireEvent.keyDown(outside, { key: ')', code: 'Digit0', shiftKey: true })).toBe(true)
    expect(zoom()).toBe('52%')
    expect(fireEvent.keyDown(button, { key: ')', code: 'Digit0', shiftKey: true })).toBe(false)
    expect(zoom()).toBe('100%')
    fireEvent.pointerLeave(panel)
    fireEvent.keyDown(button, { key: '!', code: 'Digit1', shiftKey: true })
    expect(zoom()).toBe('100%')
  } finally {
    outside.remove()
    button.remove()
  }
})

it('takes board keys only from inside the view, so arrows, Enter, and select-all elsewhere stay the application\'s', async () => {
  const { canvas } = await open()
  const button = document.createElement('button')
  document.body.append(button)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'SIDE · 400' }))
    fireEvent.pointerEnter(document.getElementById(`${ID}-boards-canvas-panel`)!)
    for (const init of [{ key: 'ArrowRight', code: 'ArrowRight' }, { key: 'Enter', code: 'Enter' }, { key: 'a', code: 'KeyA', ctrlKey: true }]) {
      expect(fireEvent.keyDown(button, init), init.key).toBe(true)
    }
    expect(canvas.querySelector('[data-interacting]')).toBeNull()
    expect(canvas.querySelectorAll('[data-selected]')).toHaveLength(1)
    // Inside the view they nudge, select every board, and enter the one selected board.
    expect(fireEvent.keyDown(canvas, { key: 'ArrowRight', code: 'ArrowRight' })).toBe(false)
    expect(fireEvent.keyDown(canvas, { key: 'a', code: 'KeyA', metaKey: true })).toBe(false)
    expect(canvas.querySelectorAll('[data-selected]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'SIDE · 400' }))
    expect(fireEvent.keyDown(canvas, { key: 'Enter', code: 'Enter' })).toBe(false)
    expect(canvas.querySelector('[data-interacting]')).not.toBeNull()
  } finally {
    button.remove()
  }
})

it('offers Move and Comment while one board fills the panel, and leaves zoom and Hand keys alone there', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html'), board('side', 'markdown', 's.md', 500)], { ...page, 's.md': 'Side' }) })
  data.boardViews.write(ID, 'fill')
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  const bar = await screen.findByRole('toolbar', { name: en.canvasControls })
  expect(within(bar).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([en.toolMove, en.commentMode])
  expect(within(bar).getByRole('combobox', { name: en.boardPick })).toBeTruthy()
  const panel = document.getElementById(`${ID}-boards-fill-panel`)!
  expect(fireEvent.keyDown(panel, { key: 'h', code: 'KeyH' })).toBe(true)
  expect(fireEvent.keyDown(panel, { key: ' ', code: 'Space' })).toBe(true)
  expect(fireEvent.keyDown(panel, { key: '=', code: 'Equal', ctrlKey: true })).toBe(true)
  expect(fireEvent.keyDown(panel, { key: 'Escape', code: 'Escape' })).toBe(true)
  expect(fireEvent.keyDown(panel, { key: 'c', code: 'KeyC' })).toBe(false)
  expect(pressed(en.commentMode)).toBe('true')
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  fireEvent.click(screen.getByRole('button', { name: en.toolHand }))
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  // Hand has no use on one board, so Move shows as the tool there.
  expect(pressed(en.toolMove)).toBe('true')
})
