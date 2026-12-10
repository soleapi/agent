// @vitest-environment jsdom
/**
 * The board canvas pans and zooms like Figma, animates commands, refits or keeps its centre on resize, selects boards,
 * and makes frames ignore the pointer while a drag pans over them.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ArtifactBoard, ArtifactBoardLayout } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { BoardCanvas, NUDGE_SAVE_DELAY_MS, VIEW_ANIMATION_MS, type BoardCanvasHandle, type BoardCanvasProps } from '../src/client/BoardCanvas.tsx'
import { canvasKeys } from '../src/client/CanvasToolbar.tsx'
import { sameView } from '../src/client/build/camera.ts'
import type { CanvasCommand } from '../src/client/canvas-input.ts'
import { en } from '../src/client/locales.ts'

let size = { width: 1000, height: 600 }
let reduced = true
let resized: (() => void) | undefined
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 0
let clock: MockInstance<() => number>

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => size.width })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => size.height })
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(): void { resized = () => { this.callback([], this) } }
    unobserve(): void {}
    disconnect(): void { resized = undefined }
  }
  window.matchMedia = (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' }) as MediaQueryList
  window.requestAnimationFrame = (callback) => { nextFrame += 1; frames.set(nextFrame, callback); return nextFrame }
  window.cancelAnimationFrame = (id) => { frames.delete(id) }
  // Animations measure time from a fixed clock, which only the frames below advance.
  clock = vi.spyOn(performance, 'now').mockReturnValue(1000)
})
beforeEach(() => {
  size = { width: 1000, height: 600 }
  reduced = true
  frames.clear()
  clock.mockReturnValue(1000)
})
afterEach(cleanup)

/** Run the pending animation frames as if `elapsed` milliseconds passed since the animation started. */
function advance(elapsed: number): void {
  const now = 1000 + elapsed
  act(() => {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(now)
  })
}

const boards: ArtifactBoard[] = [
  { id: 'a', name: 'Phone', kind: 'html', entry: 'a.html', width: 390, height: 844, x: 0, y: 0 },
  { id: 'b', name: 'Desktop', kind: 'html', entry: 'b.html', width: 1280, height: 800, x: 470, y: 0 },
]

/** The Desktop board grew with its page. */
const heights = new Map([['b', 5000]])

function setup(props: Partial<BoardCanvasProps> = {}) {
  const inert: boolean[] = []
  const handle = createRef<BoardCanvasHandle>()
  const renderBoard = (board: ArtifactBoard, interactive: boolean) => { inert.push(!interactive); return <p>{board.id}</p> }
  const toolbar = (zoom: number, run: (command: CanvasCommand) => void) => (
    <div role="toolbar" aria-label={en.canvasControls}>
      <output aria-live="polite">{`${String(Math.round(zoom * 100))}%`}</output>
      <button type="button" onClick={() => { run('in') }}>{en.zoomIn}</button>
    </div>
  )
  const props_: BoardCanvasProps = {
    boards, fitKey: 'one', heights, t: makeTranslate(en), renderBoard, tool: 'move' as const, space: false, toolbar, ref: handle, layout: [],
    onComment: () => {}, onFill: () => {}, onShortcuts: () => {}, keys: canvasKeys(false), ...props,
  }
  const view = render(<BoardCanvas {...props_} />)
  const plane = () => document.querySelector<HTMLElement>('[style*="translate"]')!
  const zoom = () => document.querySelector('[aria-live]')!.textContent
  const transform = () => {
    const match = /translate\((?<x>[-\d.e]+)px, (?<y>[-\d.e]+)px\) scale\((?<z>[-\d.e]+)\)/u.exec(plane().style.transform)!.groups!
    return { x: Number(match.x), y: Number(match.y), zoom: Number(match.z) }
  }
  const rerender = (next: Partial<BoardCanvasProps>) => { view.rerender(<BoardCanvas {...props_} {...next} />) }
  return { inert, plane, zoom, transform, handle: () => handle.current!, canvas: plane().parentElement!, rerender }
}

/** Double-click as a pointer does: two presses, then the double-click that pointer capture sends to the canvas. */
function doubleClick(target: Element): void {
  for (const pointerId of [11, 12]) {
    fireEvent.pointerDown(target, { button: 0, pointerId })
    fireEvent.pointerUp(target, { pointerId })
  }
  fireEvent.doubleClick(target)
}

const wheel = (target: Element, init: WheelEventInit): boolean => {
  let delivered = true
  act(() => { delivered = target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })) })
  return delivered
}

it('fits the boards\' width with their top near the top and zooms with the toolbar, at once under reduced motion', () => {
  const { zoom, plane } = setup()
  // (1000 - 2 × 32) / 1750 wide; the top sits under the margin and the label.
  expect(zoom()).toBe('53%')
  expect(plane().style.transform).toMatch(/^translate\(32(?:\.0+\d*)?px, 56px\) scale\(0\.53/u)
  fireEvent.click(screen.getByRole('button', { name: en.zoomIn }))
  expect(zoom()).toBe('67%')
  expect(frames.size).toBe(0)
})

it('runs every command from the handle, animating over about 200ms with ease-out', () => {
  reduced = false
  const { zoom, handle, transform } = setup()
  act(() => { handle().run('zoom100') })
  expect(zoom()).toBe('53%')
  advance(VIEW_ANIMATION_MS / 2)
  // Ease-out covers 87.5% of the change at half time.
  expect(transform().zoom).toBeCloseTo(0.535 + (1 - 0.535) * 0.875, 2)
  advance(VIEW_ANIMATION_MS)
  expect(zoom()).toBe('100%')
  expect(frames.size).toBe(0)
  // Commands in quick succession start from the previous one's end, not from the frame shown.
  act(() => { handle().run('in'); handle().run('in') })
  advance(VIEW_ANIMATION_MS)
  expect(zoom()).toBe('200%')
  for (const [command, shown] of [['out', '150%'], ['zoom50', '50%'], ['zoom200', '200%'], ['fit', '53%'], ['selection', '53%']] as const) {
    act(() => { handle().run(command) })
    advance(VIEW_ANIMATION_MS)
    expect(zoom(), command).toBe(shown)
  }
  // A wheel during an animation stops it where the wheel moved the view.
  act(() => { handle().run('zoom100') })
  advance(VIEW_ANIMATION_MS / 4)
  const midway = transform()
  wheel(document.querySelector('[role="group"]')!, { deltaY: 10 })
  advance(VIEW_ANIMATION_MS)
  expect(transform()).toEqual({ ...midway, y: midway.y - 10 })
})

it('labels each board with its name and width, shows a grown board at its displayed height, and fits it on double-click', () => {
  const { zoom } = setup()
  const desktop = screen.getByRole('button', { name: 'Desktop · 1280' })
  expect(desktop.textContent).toBe('Desktop· 1280')
  expect(desktop.title).toBe('Desktop · 1280')
  expect(screen.getByRole('region', { name: 'Desktop' }).style.height).toBe('5000px')
  expect(screen.getByRole('region', { name: 'Phone' }).style.height).toBe('844px')
  doubleClick(screen.getByRole('button', { name: 'Phone · 390' }))
  expect(zoom()).toBe('100%')
})

it('selects a board by its name from the keyboard, zooms to the selection, and clears it from the background or the handle', () => {
  const { zoom, handle, canvas } = setup()
  const phone = screen.getByRole('button', { name: 'Phone · 390' })
  expect(handle().escape()).toBe(false)
  fireEvent.click(phone)
  expect(phone.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('region', { name: 'Phone' }).hasAttribute('data-selected')).toBe(true)
  // A pointer's click selected on its press; its click event does nothing more.
  fireEvent.click(screen.getByRole('button', { name: 'Desktop · 1280' }), { detail: 1 })
  expect(phone.getAttribute('aria-pressed')).toBe('true')
  act(() => { handle().run('selection') })
  expect(zoom()).toBe('100%')
  act(() => { expect(handle().escape()).toBe(true) })
  expect(phone.getAttribute('aria-pressed')).toBe('false')
  // With nothing selected, zoom to selection fits every board.
  act(() => { handle().run('selection') })
  expect(zoom()).toBe('53%')
  fireEvent.click(phone)
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(phone.getAttribute('aria-pressed')).toBe('false')
  expect(document.activeElement).toBe(canvas)
  expect(canvas.getAttribute('aria-keyshortcuts')).toBe('Shift+0 Shift+1 Shift+2 + - V H C Space Escape Enter ? ArrowLeft ArrowRight ArrowUp ArrowDown Control+A Meta+A')
})

it('pans by a trackpad scroll, the wheel, and Shift + wheel, and zooms about the pointer with a pinch or Ctrl/⌘ + wheel', () => {
  const { transform, canvas } = setup()
  canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 600 }) as DOMRect
  const start = transform()
  expect(wheel(canvas, { deltaX: 5, deltaY: 7 })).toBe(false)
  expect(transform()).toEqual({ ...start, x: start.x - 5, y: start.y - 7 })
  // Three lines of a line-mode mouse wheel are 48 pixels.
  wheel(canvas, { deltaY: 3, deltaMode: 1 })
  expect(transform().y).toBe(start.y - 7 - 48)
  wheel(canvas, { deltaY: 100, shiftKey: true })
  expect(transform().x).toBe(start.x - 5 - 100)
  const before = transform()
  wheel(canvas, { deltaY: -100, ctrlKey: true, clientX: 600, clientY: 350 })
  const after = transform()
  expect(after.zoom / before.zoom).toBeCloseTo(2 ** 0.24, 6)
  // The canvas point under the pointer, at (500, 300) in the viewport, stays under it.
  expect((500 - after.x) / after.zoom).toBeCloseTo((500 - before.x) / before.zoom, 6)
  expect((300 - after.y) / after.zoom).toBeCloseTo((300 - before.y) / before.zoom, 6)
  wheel(canvas, { deltaY: 2, metaKey: true, clientX: 600, clientY: 350 })
  expect(transform().zoom / after.zoom).toBeCloseTo(2 ** -0.02, 6)
})

it('glides a mouse wheel notch\'s zoom about the pointer over 100ms, adds up notches, and keeps a pinch immediate', () => {
  reduced = false
  const { transform, canvas, handle } = setup()
  canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 600 }) as DOMRect
  /** Run the pending frames at a time `elapsed` milliseconds after the clock's start. */
  const tick = (elapsed: number): void => {
    clock.mockReturnValue(1000 + elapsed)
    advance(elapsed)
  }
  const at = { ctrlKey: true, clientX: 600, clientY: 350 }
  const before = transform()
  expect(wheel(canvas, { deltaY: -100, ...at })).toBe(false)
  expect(transform()).toEqual(before)
  tick(50)
  expect(transform().zoom / before.zoom).toBeCloseTo(2 ** 0.12, 6)
  tick(100)
  const after = transform()
  expect(after.zoom / before.zoom).toBeCloseTo(2 ** 0.24, 6)
  // The canvas point under the pointer, at (500, 300) in the viewport, stays under it.
  expect((500 - after.x) / after.zoom).toBeCloseTo((500 - before.x) / before.zoom, 6)
  expect(frames.size).toBe(0)
  // Three quick line-mode notches add up to 0.72 doublings, which take 240ms at 3 doublings per second.
  for (const _notch of [1, 2, 3]) wheel(canvas, { deltaY: -3, deltaMode: 1, ...at })
  tick(220)
  expect(transform().zoom / after.zoom).toBeCloseTo(2 ** 0.36, 6)
  tick(400)
  const added = transform()
  expect(added.zoom / after.zoom).toBeCloseTo(2 ** 0.72, 6)
  // A pinch's small steps apply at once and end a glide; so does a command.
  wheel(canvas, { deltaY: 100, ...at })
  tick(420)
  wheel(canvas, { deltaY: 2, ...at })
  const pinched = transform()
  tick(600)
  expect(transform()).toEqual(pinched)
  wheel(canvas, { deltaY: -100, ...at })
  act(() => { handle().run('zoom100') })
  tick(1000)
  expect(transform().zoom).toBe(1)
  // A notch during an animated command starts from the frame on screen.
  act(() => { handle().run('zoom50') })
  tick(1050)
  const midway = transform()
  wheel(canvas, { deltaY: 100, ...at })
  expect(transform()).toEqual(midway)
  tick(1300)
  expect(transform().zoom / midway.zoom).toBeCloseTo(2 ** -0.24, 6)
  // Under reduced motion a notch applies at once.
  reduced = true
  const still = transform()
  wheel(canvas, { deltaY: -100, ...at })
  expect(transform().zoom / still.zoom).toBeCloseTo(2 ** 0.24, 6)
  expect(frames.size).toBe(0)
})

it('scales about the viewport centre from the handle and reports when a limit stops it', () => {
  const { transform, handle } = setup()
  const before = transform()
  let more = false
  act(() => { more = handle().scale(2) })
  expect(more).toBe(true)
  const after = transform()
  expect(after.zoom / before.zoom).toBeCloseTo(2, 6)
  expect((500 - after.x) / after.zoom).toBeCloseTo((500 - before.x) / before.zoom, 6)
  act(() => { more = handle().scale(100) })
  expect([more, transform().zoom]).toEqual([false, 8])
  act(() => { more = handle().scale(0.5) })
  expect(more).toBe(true)
  act(() => { more = handle().scale(0.001) })
  expect([more, transform().zoom]).toEqual([false, 0.02])
})

it('zooms about the pointer by Safari pinch gestures, at most a notch per event, and takes the wheel over the tools bar', () => {
  const { transform, canvas } = setup()
  canvas.parentElement!.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 600 }) as DOMRect
  const gesture = (type: string, fields: Record<string, number>): boolean => {
    let delivered = true
    act(() => { delivered = canvas.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), fields)) })
    return delivered
  }
  const at = { clientX: 600, clientY: 350 }
  const start = transform()
  expect(gesture('gesturestart', { scale: 1, ...at })).toBe(false)
  expect(gesture('gesturechange', { scale: 1.1, ...at })).toBe(false)
  const first = transform()
  expect(first.zoom / start.zoom).toBeCloseTo(1.1, 6)
  // The canvas point under the pointer, at (500, 300) in the viewport, stays under it.
  expect((500 - first.x) / first.zoom).toBeCloseTo((500 - start.x) / start.zoom, 6)
  // A Ctrl + wheel during the pinch is cancelled without zooming twice.
  expect(wheel(canvas, { deltaY: -100, ctrlKey: true, ...at })).toBe(false)
  expect(wheel(canvas, { deltaY: -100, metaKey: true, ...at })).toBe(false)
  expect(transform()).toEqual(first)
  // One event never zooms more than one mouse notch.
  gesture('gesturechange', { scale: 3, ...at })
  const second = transform()
  expect(second.zoom / first.zoom).toBeCloseTo(2 ** 0.24, 6)
  // A malformed event ends the pinch, as gestureend does; changes after either do nothing.
  gesture('gesturechange', { scale: 0, ...at })
  gesture('gesturechange', { scale: 2, ...at })
  expect(transform()).toEqual(second)
  gesture('gesturestart', { scale: 1, ...at })
  expect(gesture('gestureend', { scale: 1.2, ...at })).toBe(false)
  gesture('gesturechange', { scale: 1.5, ...at })
  expect(transform()).toEqual(second)
  // After the pinch, Ctrl + wheel zooms again, over the tools bar too, so the browser never zooms the application there.
  expect(wheel(screen.getByRole('toolbar'), { deltaY: -100, ctrlKey: true, ...at })).toBe(false)
  expect(transform().zoom / second.zoom).toBeCloseTo(2 ** 0.24, 6)
})

it('pans with the middle button anywhere, and the left button on the background only with the Comment tool', () => {
  const { transform, canvas, inert, rerender } = setup()
  const before = transform()
  // The middle button pans from the background and from a board, and its press is cancelled so the browser does not
  // autoscroll.
  expect(fireEvent.pointerDown(canvas, { button: 1, pointerId: 1, clientX: 10, clientY: 10 })).toBe(false)
  expect(inert.at(-1)).toBe(true)
  expect(canvas.hasAttribute('data-panning')).toBe(true)
  fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 99, clientY: 99 })
  expect(transform()).toEqual(before)
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 30, clientY: 15 })
  expect(transform()).toEqual({ ...before, x: before.x + 20, y: before.y + 5 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  const board = screen.getByText('a')
  expect(fireEvent.pointerDown(board, { button: 1, pointerId: 3, clientX: 0, clientY: 0 })).toBe(false)
  fireEvent.pointerMove(canvas, { pointerId: 3, clientX: -10, clientY: 0 })
  fireEvent.pointerCancel(canvas, { pointerId: 3 })
  expect(transform().x).toBe(before.x + 10)
  expect(canvas.hasAttribute('data-panning')).toBe(false)
  // The right button leaves the canvas alone, and a cancel of another pointer changes nothing.
  fireEvent.pointerDown(canvas, { button: 2, pointerId: 4 })
  fireEvent.pointerCancel(canvas, { pointerId: 4 })
  expect(canvas.hasAttribute('data-panning')).toBe(false)
  // The Comment tool keeps a left drag on the background for panning.
  rerender({ tool: 'comment' })
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 5, clientX: 0, clientY: 0 })
  fireEvent.pointerMove(canvas, { pointerId: 5, clientX: 0, clientY: 30 })
  fireEvent.pointerUp(canvas, { pointerId: 5 })
  expect(transform().y).toBe(before.y + 35)
})

it('pans with every drag under the Hand tool or while Space is held, with grab cursors', () => {
  const { transform, canvas, inert, rerender } = setup({ onArrange: () => { throw new Error('the Hand tool does not move boards') } })
  expect(canvas.getAttribute('data-tool')).toBe('move')
  expect(canvas.hasAttribute('data-grab')).toBe(false)
  for (const props of [{ tool: 'hand' as const }, { tool: 'move' as const, space: true }]) {
    rerender(props)
    expect(canvas.hasAttribute('data-grab')).toBe(true)
    expect(inert.at(-1)).toBe(true)
    const before = transform()
    const label = screen.getByRole('button', { name: 'Desktop · 1280' })
    for (const target of [document.querySelector('[data-board="b"] [data-hit]')!, label]) {
      fireEvent.pointerDown(target, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
      fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 0, clientY: 10 })
      fireEvent.pointerUp(canvas, { pointerId: 1 })
    }
    fireEvent.click(label)
    expect(label.getAttribute('aria-pressed')).toBe('false')
    expect(transform().y).toBe(before.y + 20)
  }
  rerender({ tool: 'comment', space: false })
  expect(canvas.getAttribute('data-tool')).toBe('comment')
  // Boards stay inert with every tool until the user enters one.
  expect(inert.at(-1)).toBe(true)
})

it('pans by a drag a board\'s page reports in screen coordinates', () => {
  const { transform, handle } = setup()
  const before = transform()
  act(() => {
    handle().pan('move', 50, 50)
    handle().pan('start', 100, 100)
    handle().pan('move', 130, 90)
    handle().pan('end', 130, 90)
    handle().pan('move', 500, 500)
  })
  expect(transform()).toEqual({ ...before, x: before.x + 30, y: before.y - 10 })
})

it('refits on a viewport resize until the user moves the view, then keeps the centre', () => {
  const { zoom, transform, canvas } = setup()
  size = { width: 564, height: 600 }
  act(() => { resized!() })
  // (564 - 64) / 1750.
  expect(zoom()).toBe('29%')
  act(() => { resized!() })
  expect(zoom()).toBe('29%')
  wheel(canvas, { deltaY: 40 })
  const moved = transform()
  size = { width: 1000, height: 400 }
  act(() => { resized!() })
  expect(transform()).toEqual({ zoom: moved.zoom, x: moved.x + 218, y: moved.y - 100 })
})

it('moves a board by its name past a small threshold, saving its whole entry once, and keeps the view', () => {
  const saves: unknown[] = []
  const { zoom, transform } = setup({ heights: new Map(), layout: [{ board: 'b', width: 1000 }], onArrange: (entries) => { saves.push(entries) } })
  const label = screen.getByRole('button', { name: /Desktop/u })
  expect(label.hasAttribute('data-movable')).toBe(true)
  fireEvent.pointerDown(label, { button: 2, pointerId: 1 })
  fireEvent.pointerMove(label, { pointerId: 1, clientX: 50, clientY: 0 })
  fireEvent.pointerUp(label, { pointerId: 1 })
  fireEvent.pointerDown(label, { button: 0, pointerId: 2, clientX: 100, clientY: 100 })
  fireEvent.pointerMove(label, { pointerId: 9, clientX: 900, clientY: 900 })
  fireEvent.pointerMove(label, { pointerId: 2, clientX: 101, clientY: 101 })
  fireEvent.pointerUp(label, { pointerId: 9 })
  fireEvent.pointerUp(label, { pointerId: 2 })
  expect(saves).toEqual([])
  const scale = transform().zoom
  // Far from every other board's lines, so nothing snaps.
  fireEvent.pointerDown(label, { button: 0, pointerId: 3, clientX: 100, clientY: 100 })
  fireEvent.pointerMove(label, { pointerId: 3, clientX: 100 + 99 * scale, clientY: 100 - 49 * scale })
  expect(label.closest('[data-moving]')).not.toBeNull()
  fireEvent.pointerUp(label, { pointerId: 3 })
  expect(saves).toEqual([[{ board: 'b', x: 569, y: -49, width: 1000 }]])
  expect(zoom()).toBe('53%')
  fireEvent.pointerDown(label, { button: 0, pointerId: 4, clientX: 0, clientY: 0 })
  fireEvent.pointerMove(label, { pointerId: 4, clientX: 50, clientY: 0 })
  fireEvent.pointerCancel(label, { pointerId: 4 })
  expect(document.querySelector('[data-moving]')).toBeNull()
  expect(saves).toHaveLength(1)
})

it('renders without a toolbar and ignores a wheel once unmounted', () => {
  const { canvas } = setup({ toolbar: undefined })
  expect(screen.queryByRole('toolbar')).toBeNull()
  cleanup()
  expect(wheel(canvas, { deltaY: 5 })).toBe(true)
})

it('drops a wheel the handle receives before the viewport mounts', () => {
  const early: string[] = []
  const ref = (handle: BoardCanvasHandle | null) => {
    if (handle === null || early.length > 0) return
    handle.wheel({ clientX: 0, clientY: 0, deltaX: 0, deltaY: 50, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false })
    early.push(document.querySelector<HTMLElement>('[style*="translate"]')!.style.transform)
  }
  setup({ ref })
  expect(early[0]).toBe('translate(0px, 0px) scale(1)')
})

/** Three 400 × 300 boards that fit at 100%: the canvas origin sits at client (50, 56). */
const grid: ArtifactBoard[] = [
  { id: 'a', name: 'A', kind: 'html', entry: 'a.html', width: 400, height: 300, x: 0, y: 0 },
  { id: 'b', name: 'B', kind: 'html', entry: 'b.html', width: 400, height: 300, x: 500, y: 0 },
  { id: 'c', name: 'C', kind: 'html', entry: 'c.html', width: 400, height: 300, x: 0, y: 500 },
]
const ORIGIN = { x: 50, y: 56 }

/** Canvas on the grid boards, recording saved entries and reporting which boards are selected or interactive. */
function arranged(props: Partial<BoardCanvasProps> = {}) {
  const saves: (readonly ArtifactBoardLayout[])[] = []
  const renderBoard = (board: ArtifactBoard, interactive: boolean) => <p data-interactive={interactive || undefined}>{board.id}</p>
  const result = setup({ boards: grid, heights: new Map(), renderBoard, onArrange: (entries) => { saves.push(entries) }, ...props })
  expect(result.transform()).toEqual({ ...ORIGIN, zoom: 1 })
  const section = (id: string) => document.querySelector<HTMLElement>(`[data-board="${id}"]`)!
  const hit = (id: string) => section(id).querySelector<HTMLElement>('[data-hit]')!
  const selection = () => grid.filter(board => document.querySelector(`[data-board="${board.id}"]`)?.hasAttribute('data-selected')).map(board => board.id)
  const interactive = () => [...document.querySelectorAll('[data-interactive]')].map(element => element.textContent)
  /** Press at a canvas point on a target, optionally drag through more points, and release. */
  const drag = (target: Element, points: readonly (readonly [number, number])[], init: PointerEventInit = {}) => {
    const [first, ...rest] = points.map(([x, y]) => ({ clientX: ORIGIN.x + x, clientY: ORIGIN.y + y }))
    fireEvent.pointerDown(target, { button: 0, pointerId: 7, ...first, ...init })
    for (const point of rest) fireEvent.pointerMove(result.canvas, { pointerId: 7, ...point, ...init })
    fireEvent.pointerUp(result.canvas, { pointerId: 7, ...init })
  }
  return { ...result, saves, section, hit, selection, interactive, drag }
}

it('selects a board with a click, adds and removes boards with Shift, and clears the selection from the background', () => {
  const { hit, selection, section, drag, canvas, handle } = arranged()
  drag(hit('a'), [[100, 100]])
  expect(selection()).toEqual(['a'])
  expect(section('a').textContent).toContain('400 × 300')
  drag(hit('b'), [[600, 100]], { shiftKey: true })
  drag(hit('c'), [[100, 600]], { shiftKey: true })
  expect(selection()).toEqual(['a', 'b', 'c'])
  // A Shift+click on a selected board removes it; a click on a selected board keeps only it.
  drag(hit('b'), [[600, 100]], { shiftKey: true })
  expect(selection()).toEqual(['a', 'c'])
  drag(hit('c'), [[100, 600]])
  expect(selection()).toEqual(['c'])
  drag(canvas, [[450, 400]])
  expect(selection()).toEqual([])

  act(() => { expect(handle().key({ kind: 'select-all' })).toBe(true) })
  expect(selection()).toEqual(['a', 'b', 'c'])
  act(() => { expect(handle().escape()).toBe(true) })
  expect(selection()).toEqual([])
  act(() => { expect(handle().escape()).toBe(false) })
})

it('selects every board a marquee on the background touches, keeping the selection with Shift', () => {
  const { hit, selection, drag, canvas } = arranged()
  const marquee = () => document.querySelector('svg rect')
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: ORIGIN.x - 10, clientY: ORIGIN.y - 10 })
  // A short wobble is still a click.
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: ORIGIN.x - 8, clientY: ORIGIN.y - 9 })
  expect(marquee()).toBeNull()
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: ORIGIN.x + 450, clientY: ORIGIN.y + 200 })
  expect(selection()).toEqual(['a'])
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: ORIGIN.x + 550, clientY: ORIGIN.y + 200 })
  expect(selection()).toEqual(['a', 'b'])
  expect(marquee()?.getAttribute('width')).toBe('560')
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(marquee()).toBeNull()
  drag(hit('b'), [[600, 100]])
  drag(canvas, [[450, 450], [50, 550]], { shiftKey: true })
  expect(selection()).toEqual(['b', 'c'])
})

it('moves every selected board together, saving their whole entries once per drag, on one axis with Shift', () => {
  const { hit, drag, saves, section, canvas } = arranged({ layout: [{ board: 'b', width: 400 }] })
  drag(hit('a'), [[100, 100]])
  drag(hit('b'), [[600, 100]], { shiftKey: true })
  fireEvent.pointerDown(hit('a'), { button: 0, pointerId: 2, clientX: ORIGIN.x + 100, clientY: ORIGIN.y + 100 })
  for (const step of [10, 20, 30]) {
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: ORIGIN.x + 100 + step, clientY: ORIGIN.y + 100 + step + 7 })
  }
  expect(section('b').style.left).toBe('530px')
  expect(section('a').hasAttribute('data-moving')).toBe(true)
  expect(saves).toEqual([])
  fireEvent.pointerUp(canvas, { pointerId: 2 })
  expect(saves).toEqual([[{ board: 'a', x: 30, y: 37 }, { board: 'b', x: 530, y: 37, width: 400 }]])
  // Shift keeps the move on the axis it went further along.
  drag(hit('a'), [[100, 100], [150, 110]], { shiftKey: true })
  expect(saves[1]).toEqual([{ board: 'a', x: 50, y: 0 }, { board: 'b', x: 550, y: 0, width: 400 }])
  drag(hit('a'), [[100, 100], [95, 160]], { shiftKey: true })
  expect(saves[2]).toEqual([{ board: 'a', x: 0, y: 60 }, { board: 'b', x: 500, y: 60, width: 400 }])
  // Released where it started, a move saves nothing.
  drag(hit('a'), [[100, 100], [140, 100], [100, 100]])
  expect(saves).toHaveLength(3)
})

it('snaps a moving board to other boards with guide lines and gap distances, and not while Ctrl or ⌘ is held', () => {
  const { hit, saves, canvas } = arranged()
  const guides = () => [...document.querySelectorAll('svg line[data-axis]')].map(line => [line.getAttribute('data-axis'), line.getAttribute('x1')])
  fireEvent.pointerDown(hit('c'), { button: 0, pointerId: 3, clientX: ORIGIN.x + 100, clientY: ORIGIN.y + 600 })
  fireEvent.pointerMove(canvas, { pointerId: 3, clientX: ORIGIN.x + 603, clientY: ORIGIN.y + 600 })
  // The left edge lands on B's left edge, 200 pixels below it.
  expect(guides()).toContainEqual(['x', String(ORIGIN.x + 500)])
  expect([...document.querySelectorAll('svg text')].map(text => text.textContent)).toContain('200')
  fireEvent.pointerMove(canvas, { pointerId: 3, clientX: ORIGIN.x + 603, clientY: ORIGIN.y + 600, ctrlKey: true })
  expect(guides()).toEqual([])
  fireEvent.pointerUp(canvas, { pointerId: 3 })
  expect(saves).toEqual([[{ board: 'c', x: 503, y: 500 }]])
  fireEvent.pointerDown(hit('c'), { button: 0, pointerId: 4, clientX: ORIGIN.x + 100, clientY: ORIGIN.y + 600 })
  fireEvent.pointerMove(canvas, { pointerId: 4, clientX: ORIGIN.x + 597, clientY: ORIGIN.y + 600, metaKey: true })
  fireEvent.pointerMove(canvas, { pointerId: 4, clientX: ORIGIN.x + 597, clientY: ORIGIN.y + 600 })
  fireEvent.pointerUp(canvas, { pointerId: 4 })
  expect(saves[1]).toEqual([{ board: 'c', x: 500, y: 500 }])
  expect(document.querySelector('svg line')).toBeNull()
})

it('nudges the selection with arrow keys and saves once after the last key', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const { hit, drag, saves, section, handle } = arranged()
    act(() => { expect(handle().key({ kind: 'nudge', dx: 1, dy: 0 })).toBe(false) })
    drag(hit('a'), [[100, 100]])
    act(() => {
      handle().key({ kind: 'nudge', dx: 1, dy: 0 })
      handle().key({ kind: 'nudge', dx: 0, dy: 10 })
    })
    expect(section('a').style.top).toBe('10px')
    act(() => { vi.advanceTimersByTime(NUDGE_SAVE_DELAY_MS - 1) })
    expect(saves).toEqual([])
    act(() => { vi.advanceTimersByTime(1) })
    expect(saves).toEqual([[{ board: 'a', x: 1, y: 10 }]])
    // A press on the canvas, another selection, and unmounting save the nudges waiting.
    act(() => { handle().key({ kind: 'nudge', dx: -1, dy: 0 }) })
    drag(hit('b'), [[600, 100]])
    expect(saves[1]).toEqual([{ board: 'a', x: -1, y: 0 }])
    act(() => { handle().key({ kind: 'nudge', dx: 0, dy: -1 }) })
    act(() => { handle().key({ kind: 'select-all' }) })
    act(() => { handle().key({ kind: 'nudge', dx: 2, dy: 0 }) })
    expect(saves[2]).toEqual([{ board: 'b', x: 500, y: -1 }])
    cleanup()
    expect(saves[3]).toEqual([{ board: 'a', x: 2, y: 0 }, { board: 'b', x: 502, y: 0 }, { board: 'c', x: 2, y: 500 }])
    // A version that cannot change does not nudge.
    const frozen = arranged({ onArrange: undefined })
    act(() => { frozen.handle().key({ kind: 'select-all' }) })
    act(() => { expect(frozen.handle().key({ kind: 'nudge', dx: 1, dy: 0 })).toBe(false) })
  } finally {
    vi.useRealTimers()
  }
})

it('resizes one selected board by its handles, keeps the aspect ratio with Shift, and resets its size on double-click', () => {
  const { hit, drag, saves, section, rerender } = arranged({ layout: [{ board: 'a', x: 0, y: 0, width: 400 }] })
  const handleOf = (id: string, which: string) => section(id).querySelector(`[data-handle="${which}"]`)
  expect(handleOf('a', 'e')).toBeNull()
  drag(hit('a'), [[100, 100]])
  expect(section('a').querySelectorAll('[data-handle]')).toHaveLength(8)
  fireEvent.pointerDown(handleOf('a', 'e')!, { button: 0, pointerId: 5, clientX: ORIGIN.x + 400, clientY: ORIGIN.y + 150 })
  fireEvent.pointerMove(handleOf('a', 'e')!, { pointerId: 5, clientX: ORIGIN.x + 500, clientY: ORIGIN.y + 170 })
  expect(section('a').textContent).toContain('500 × 300')
  expect(section('a').style.width).toBe('500px')
  fireEvent.pointerUp(handleOf('a', 'e')!, { pointerId: 5 })
  expect(saves).toEqual([[{ board: 'a', x: 0, y: 0, width: 500 }]])
  drag(handleOf('a', 'nw')!, [[0, 0], [10, 20]])
  expect(saves[1]).toEqual([{ board: 'a', x: 10, y: 20, width: 390, height: 280 }])
  drag(handleOf('a', 'se')!, [[400, 300], [800, 310]], { shiftKey: true })
  expect(saves[2]).toEqual([{ board: 'a', x: 0, y: 0, width: 800, height: 600 }])
  // A press without a change saves nothing.
  drag(handleOf('a', 's')!, [[200, 300]])
  expect(saves).toHaveLength(3)
  drag(handleOf('a', 's')!, [[200, 300], [200, 350]])
  expect(saves[3]).toEqual([{ board: 'a', x: 0, y: 0, width: 400, height: 350 }])
  doubleClick(handleOf('a', 'e')!)
  expect(saves[4]).toEqual([{ board: 'a', x: 0, y: 0 }])
  // Several selected boards, another tool, or a version that cannot change show no handles.
  drag(hit('b'), [[600, 100]], { shiftKey: true })
  expect(document.querySelector('[data-handle]')).toBeNull()
  drag(hit('b'), [[600, 100]])
  expect(document.querySelector('[data-handle]')).not.toBeNull()
  rerender({ tool: 'hand' })
  expect(document.querySelector('[data-handle]')).toBeNull()
  rerender({ onArrange: undefined })
  expect(document.querySelector('[data-handle]')).toBeNull()
})

it('passes the pointer to a board\'s page after a double-click or Enter until Escape, a click elsewhere, or a tool change', () => {
  const { hit, drag, interactive, handle, canvas, section, rerender, selection } = arranged()
  expect(interactive()).toEqual([])
  doubleClick(hit('a'))
  expect(interactive()).toEqual(['a'])
  expect(selection()).toEqual(['a'])
  expect(section('a').hasAttribute('data-interacting')).toBe(true)
  expect(section('a').querySelector('[role="status"]')?.textContent).toBe(en.interacting)
  // The board's page takes the pointer instead of the layer over it, and board keys wait.
  expect(section('a').querySelector('[data-hit]')).toBeNull()
  act(() => { expect(handle().key({ kind: 'select-all' })).toBe(false) })
  // A press on its own name stays inside.
  fireEvent.pointerDown(screen.getByRole('button', { name: 'A · 400' }), { button: 0, pointerId: 1 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(interactive()).toEqual(['a'])
  act(() => { expect(handle().escape()).toBe(true) })
  expect(interactive()).toEqual([])
  expect(selection()).toEqual(['a'])
  act(() => { expect(handle().key({ kind: 'enter' })).toBe(true) })
  expect(interactive()).toEqual(['a'])
  drag(canvas, [[450, 450]])
  expect(interactive()).toEqual([])
  drag(hit('a'), [[100, 100]])
  act(() => { handle().key({ kind: 'enter' }) })
  rerender({ tool: 'comment' })
  expect(interactive()).toEqual([])
  rerender({ tool: 'move' })
  act(() => { handle().key({ kind: 'enter' }) })
  act(() => { expect(handle().leave()).toBe(true) })
  act(() => { expect(handle().leave()).toBe(false) })
  // Enter needs exactly one selected board; the Hand tool does not enter on double-click.
  act(() => { handle().key({ kind: 'select-all' }) })
  act(() => { expect(handle().key({ kind: 'enter' })).toBe(false) })
  act(() => { handle().escape() })
  act(() => { expect(handle().key({ kind: 'enter' })).toBe(false) })
  rerender({ tool: 'hand' })
  doubleClick(hit('b'))
  expect(interactive()).toEqual([])
  rerender({ tool: 'comment' })
  doubleClick(hit('b'))
  rerender({ tool: 'move' })
  doubleClick(canvas)
  expect(interactive()).toEqual([])
  // A board that leaves the version leaves the selection and stops taking the pointer.
  rerender({ tool: 'move' })
  doubleClick(hit('b'))
  expect(interactive()).toEqual(['b'])
  rerender({ boards: grid.filter(board => board.id !== 'c') })
  expect(interactive()).toEqual(['b'])
  rerender({ boards: grid.filter(board => board.id !== 'b') })
  expect(document.querySelector('[data-selected]')).toBeNull()
  rerender({ boards: grid })
  expect(interactive()).toEqual([])
})

it('picks comment points with the Comment tool on the layer over a board', () => {
  const comments: [string, number, number][] = []
  const { hit, selection, rerender } = arranged({ onComment: (board, x, y) => { comments.push([board.id, x, y]) } })
  fireEvent.click(hit('a'), { clientX: 10, clientY: 20 })
  expect(comments).toEqual([])
  rerender({ tool: 'comment' })
  const layer = screen.getByRole('button', { name: 'Place a comment on B' })
  fireEvent.pointerDown(layer, { button: 0, pointerId: 1 })
  expect(selection()).toEqual([])
  fireEvent.click(layer, { clientX: 3, clientY: 4 })
  // The layout width over the drawn width undoes the canvas scale.
  Object.defineProperty(layer, 'offsetWidth', { value: 400, configurable: true })
  layer.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 150 }) as DOMRect
  fireEvent.click(layer, { clientX: 110, clientY: 60 })
  expect(comments).toEqual([['b', 3, 4], ['b', 20, 20]])
})

it('leaves a press on a comment pin to the pin, in every tool that does not pan', () => {
  const opened: string[] = []
  const renderBoard = (board: ArtifactBoard) => (
    <button type="button" data-pin="" onClick={() => { opened.push(board.id) }}>{board.id}</button>
  )
  const { selection, drag, rerender } = arranged({ renderBoard })
  const pin = () => screen.getByRole('button', { name: 'a' })
  drag(pin(), [[10, 10], [200, 10]])
  rerender({ tool: 'comment' })
  drag(pin(), [[10, 10]])
  fireEvent.click(pin())
  expect(selection()).toEqual([])
  expect(opened).toEqual(['a'])
  expect(document.querySelector('[data-board="a"]')!.getAttribute('style')).toContain('left: 0px')
})

it('opens a board menu and a background menu on right-click', () => {
  const fills: string[] = []
  const comments: [string, number, number][] = []
  let sheets = 0
  const { hit, canvas, selection, saves, zoom, rerender } = arranged({
    layout: [{ board: 'b', x: 500, y: 0, height: 600 }],
    onFill: (board) => { fills.push(board.id) },
    onComment: (board, x, y) => { comments.push([board.id, x, y]) },
    onShortcuts: () => { sheets += 1 },
  })
  const choose = (target: Element, at: readonly [number, number], name: string) => {
    fireEvent.contextMenu(target, { clientX: ORIGIN.x + at[0], clientY: ORIGIN.y + at[1] })
    fireEvent.click(screen.getByRole('menuitem', { name }))
    expect(screen.queryByRole('menu')).toBeNull()
  }
  fireEvent.contextMenu(hit('a'), { clientX: ORIGIN.x + 10, clientY: ORIGIN.y + 10 })
  expect(selection()).toEqual(['a'])
  for (const name of [en.menuZoomBoard, en.menuShowFill, en.menuCommentHere, en.menuResetPosition, en.menuResetSize]) {
    expect(screen.getByRole('menuitem', { name })).toBeTruthy()
  }
  expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: en.menuResetPosition }).disabled).toBe(true)
  fireEvent.keyDown(screen.getByRole('menuitem', { name: en.menuShowFill }), { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  choose(hit('b'), [620, 40], en.menuShowFill)
  expect(fills).toEqual(['b'])
  choose(hit('b'), [620, 40], en.menuCommentHere)
  expect(comments).toEqual([['b', 120, 40]])
  choose(hit('b'), [620, 40], en.menuResetPosition)
  choose(hit('b'), [620, 40], en.menuResetSize)
  expect(saves).toEqual([[{ board: 'b', height: 600 }], [{ board: 'b', x: 500, y: 0 }]])
  expect(selection()).toEqual(['b'])
  choose(hit('b'), [620, 40], en.menuZoomBoard)
  choose(canvas, [450, 450], en.zoomTo.replace('{percent}', '100'))
  expect(zoom()).toBe('100%')
  choose(canvas, [450, 450], en.zoomFit)
  choose(canvas, [450, 450], en.shortcutsTitle)
  expect(sheets).toBe(1)
  // Without a way to save, the resets are disabled.
  rerender({ onArrange: undefined })
  fireEvent.contextMenu(hit('b'), { clientX: 0, clientY: 0 })
  expect(screen.getByRole<HTMLButtonElement>('menuitem', { name: en.menuResetSize }).disabled).toBe(true)
})

it('follows a camera each display frame until the user moves the view, and draws the build overlay', () => {
  const release = vi.fn()
  let goal: { x: number; y: number; zoom: number } | undefined = { x: 100, y: 50, zoom: 1 }
  const follow = { goal: () => goal, release }
  const { transform, canvas, rerender, handle } = setup({
    follow, overlay: <i data-testid="overlay" />, labelExtra: board => <b>{`extra ${board.id}`}</b>, pending: new Set(['a']),
  })
  expect(screen.getByTestId('overlay')).toBeTruthy()
  expect(screen.getByText('extra b')).toBeTruthy()
  expect(document.querySelector('[data-board="a"]')!.hasAttribute('data-pending')).toBe(true)
  expect(document.querySelector('[data-board="b"]')!.hasAttribute('data-pending')).toBe(false)
  const start = transform()
  advance(0)
  expect(transform()).toEqual(start)
  advance(50)
  expect(transform()).not.toEqual(start)
  expect(handle().zoom()).toBe(transform().zoom)
  for (let step = 2; step < 200; step++) advance(step * 50)
  const reached = transform()
  expect(sameView(reached, { x: 100, y: 50, zoom: 1 })).toBe(true)
  // At the goal, or without one, the view stays.
  advance(10_000)
  goal = undefined
  advance(10_050)
  expect(transform()).toEqual(reached)
  fireEvent.pointerDown(canvas, { button: 1, pointerId: 3 })
  fireEvent.pointerUp(canvas, { pointerId: 3 })
  expect(release).toHaveBeenCalled()
  rerender({ follow: undefined })
  expect(frames.size).toBe(0)
})

it('keeps the view when it has no boards to fit, and toggles the build animation from the background menu', () => {
  const changes: boolean[] = []
  const onChange = (enabled: boolean) => { changes.push(enabled) }
  const { canvas, transform, rerender } = setup({ boards: [], animation: { enabled: true, onChange } })
  const start = transform()
  rerender({ boards: [], fitKey: 'two', animation: { enabled: true, onChange } })
  expect(transform()).toEqual(start)
  fireEvent.contextMenu(canvas, { clientX: 400, clientY: 300 })
  fireEvent.click(screen.getByRole('menuitem', { name: en.buildAnimation }))
  rerender({ boards: [], animation: { enabled: false, onChange } })
  fireEvent.contextMenu(canvas, { clientX: 400, clientY: 300 })
  fireEvent.click(screen.getByRole('menuitem', { name: en.buildAnimation }))
  expect(changes).toEqual([false, true])
})
