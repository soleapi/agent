// @vitest-environment jsdom
/**
 * The board canvas pans and zooms like Figma, animates commands, refits or keeps its centre on resize, selects boards,
 * and makes frames ignore the pointer while a drag pans over them.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { BoardCanvas, VIEW_ANIMATION_MS, type BoardCanvasHandle, type BoardCanvasProps } from '../src/client/BoardCanvas.tsx'
import type { CanvasCommand } from '../src/client/canvas-input.ts'
import { en } from '../src/client/locales.ts'

let size = { width: 1000, height: 600 }
let reduced = true
let resized: (() => void) | undefined
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 0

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
  vi.spyOn(performance, 'now').mockReturnValue(1000)
})
beforeEach(() => {
  size = { width: 1000, height: 600 }
  reduced = true
  frames.clear()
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
  const renderBoard = (board: ArtifactBoard, isInert: boolean) => { inert.push(isInert); return <p>{board.id}</p> }
  const toolbar = (zoom: number, run: (command: CanvasCommand) => void) => (
    <div role="toolbar" aria-label={en.canvasControls}>
      <output aria-live="polite">{`${String(Math.round(zoom * 100))}%`}</output>
      <button type="button" onClick={() => { run('in') }}>{en.zoomIn}</button>
    </div>
  )
  const props_ = { boards, heights, t: makeTranslate(en), renderBoard, tool: 'move' as const, space: false, toolbar, ref: handle, ...props }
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

const wheel = (target: Element, init: WheelEventInit): boolean => {
  let delivered = true
  act(() => { delivered = target.dispatchEvent(new WheelEvent('wheel', { cancelable: true, ...init })) })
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
  fireEvent.doubleClick(screen.getByRole('button', { name: 'Phone · 390' }))
  expect(zoom()).toBe('100%')
})

it('selects a board by its name, zooms to the selection, and clears it from the background or the handle', () => {
  const { zoom, handle, canvas } = setup()
  const phone = screen.getByRole('button', { name: 'Phone · 390' })
  expect(handle().clearSelection()).toBe(false)
  fireEvent.click(phone)
  expect(phone.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('region', { name: 'Phone' }).hasAttribute('data-selected')).toBe(true)
  act(() => { handle().run('selection') })
  expect(zoom()).toBe('100%')
  act(() => { expect(handle().clearSelection()).toBe(true) })
  expect(phone.getAttribute('aria-pressed')).toBe('false')
  // With nothing selected, zoom to selection fits every board.
  act(() => { handle().run('selection') })
  expect(zoom()).toBe('53%')
  fireEvent.click(phone)
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(phone.getAttribute('aria-pressed')).toBe('false')
  expect(document.activeElement).toBe(canvas)
  expect(canvas.getAttribute('aria-keyshortcuts')).toBe('Shift+0 Shift+1 Shift+2 + - V H C Space Escape ?')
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

it('pans by dragging the background or with the middle button anywhere, and lets frames ignore the pointer meanwhile', () => {
  const { transform, canvas, inert } = setup()
  const before = transform()
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
  expect(inert.at(-1)).toBe(true)
  expect(canvas.hasAttribute('data-panning')).toBe(true)
  fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 99, clientY: 99 })
  expect(transform()).toEqual(before)
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 30, clientY: 15 })
  expect(transform()).toEqual({ ...before, x: before.x + 20, y: before.y + 5 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(inert.at(-1)).toBe(false)
  // The middle button pans from a board too, and its press is cancelled so the browser does not autoscroll.
  const board = screen.getByText('a')
  expect(fireEvent.pointerDown(board, { button: 1, pointerId: 3, clientX: 0, clientY: 0 })).toBe(false)
  fireEvent.pointerMove(canvas, { pointerId: 3, clientX: -10, clientY: 0 })
  fireEvent.pointerCancel(canvas, { pointerId: 3 })
  expect(transform().x).toBe(before.x + 10)
  expect(canvas.hasAttribute('data-panning')).toBe(false)
  // The right button, and the left button on a board, leave the canvas alone.
  fireEvent.pointerDown(canvas, { button: 2, pointerId: 4 })
  fireEvent.pointerDown(board, { button: 0, pointerId: 5 })
  expect(canvas.hasAttribute('data-panning')).toBe(false)
})

it('pans with every drag under the Hand tool or while Space is held, with grab cursors', () => {
  const { transform, canvas, inert, rerender } = setup({ onMove: () => { throw new Error('the Hand tool does not move boards') } })
  expect(canvas.getAttribute('data-tool')).toBe('move')
  expect(canvas.hasAttribute('data-grab')).toBe(false)
  for (const props of [{ tool: 'hand' as const }, { tool: 'move' as const, space: true }]) {
    rerender(props)
    expect(canvas.hasAttribute('data-grab')).toBe(true)
    expect(inert.at(-1)).toBe(true)
    const before = transform()
    const label = screen.getByRole('button', { name: 'Desktop · 1280' })
    for (const target of [screen.getByText('b'), label]) {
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
  expect(inert.at(-1)).toBe(false)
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

it('moves a board by its name past a small threshold and keeps the view', () => {
  const moves: [string, number, number][] = []
  const onMove = (board: ArtifactBoard, x: number, y: number): void => { moves.push([board.id, x, y]) }
  const { zoom } = setup({ heights: new Map(), onMove })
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
  expect(moves).toEqual([])
  fireEvent.pointerDown(label, { button: 0, pointerId: 3, clientX: 100, clientY: 100 })
  fireEvent.pointerMove(label, { pointerId: 3, clientX: 153, clientY: 74 })
  expect(label.closest('[data-moving]')).not.toBeNull()
  fireEvent.pointerUp(label, { pointerId: 3 })
  expect(moves).toEqual([['b', 569, -49]])
  expect(zoom()).toBe('53%')
  fireEvent.pointerDown(label, { button: 0, pointerId: 4, clientX: 0, clientY: 0 })
  fireEvent.pointerCancel(label, { pointerId: 4 })
  expect(document.querySelector('[data-moving]')).toBeNull()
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
