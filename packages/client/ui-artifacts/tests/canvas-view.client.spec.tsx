// @vitest-environment jsdom
/** The board canvas pans, zooms, fits, and makes frames ignore the pointer while it pans. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { BoardCanvas } from '../src/client/BoardCanvas.tsx'
import { en } from '../src/client/locales.ts'

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
})
afterEach(cleanup)

const boards: ArtifactBoard[] = [
  { id: 'a', name: 'Phone', kind: 'html', entry: 'a.html', width: 390, height: 844, x: 0, y: 0 },
  { id: 'b', name: 'Desktop', kind: 'html', entry: 'b.html', width: 1280, height: 800, x: 470, y: 0 },
]

/** The Desktop board grew with its page. */
const heights = new Map([['b', 5000]])

function setup() {
  const inert: boolean[] = []
  const renderBoard = (board: ArtifactBoard, isInert: boolean) => { inert.push(isInert); return <p>{board.id}</p> }
  render(<BoardCanvas boards={boards} heights={heights} t={makeTranslate(en)} renderBoard={renderBoard} controls={<span>extra</span>} />)
  const plane = () => document.querySelector<HTMLElement>('[style*="translate"]')!
  const zoom = () => document.querySelector('[aria-live]')!.textContent
  return { inert, plane, zoom, canvas: plane().parentElement! }
}

it('fits the boards\' width with their top near the top, zooms with the controls, and refits', () => {
  const { zoom, plane } = setup()
  // (1000 - 2 × 32) / 1750 wide; the top sits under the margin and the label.
  expect(zoom()).toBe('53%')
  expect(plane().style.transform).toMatch(/^translate\(32(?:\.0+\d*)?px, 56px\) scale\(0\.53/u)
  expect(screen.getByRole('toolbar', { name: en.canvasControls }).textContent).toMatch(/^extra/u)
  fireEvent.click(screen.getByRole('button', { name: en.zoomIn }))
  expect(zoom()).toBe('67%')
  fireEvent.click(screen.getByRole('button', { name: en.zoomOut }))
  fireEvent.click(screen.getByRole('button', { name: en.zoomOut }))
  expect(zoom()).toBe('43%')
  fireEvent.click(screen.getByRole('button', { name: en.actualHint }))
  expect(zoom()).toBe('100%')
  fireEvent.click(screen.getByRole('button', { name: en.fit }))
  expect(zoom()).toBe('53%')
  fireEvent.doubleClick(screen.getByRole('button', { name: 'Phone · 390' }))
  expect(zoom()).toBe('100%')
})

it('labels each board with its name and width and shows a grown board at its displayed height', () => {
  setup()
  const desktop = screen.getByRole('button', { name: 'Desktop · 1280' })
  expect(desktop.textContent).toBe('Desktop· 1280')
  expect(desktop.title).toBe('Desktop · 1280')
  expect(screen.getByRole('region', { name: 'Desktop' }).style.height).toBe('5000px')
  expect(screen.getByRole('region', { name: 'Phone' }).style.height).toBe('844px')
})

it('takes focus from a press on the background and zooms with Shift+1, Shift+0, +, and -', () => {
  const { zoom, canvas } = setup()
  expect(canvas.getAttribute('aria-keyshortcuts')).toBe('Shift+1 Shift+0 + -')
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 0, clientY: 0 })
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(document.activeElement).toBe(canvas)
  const press = (key: string, code: string, shiftKey = false) => fireEvent.keyDown(canvas, { key, code, shiftKey })
  expect(press(')', 'Digit0', true)).toBe(false)
  expect(zoom()).toBe('100%')
  press('-', 'Minus')
  expect(zoom()).toBe('80%')
  press('+', 'Equal', true)
  expect(zoom()).toBe('100%')
  press('!', 'Digit1', true)
  expect(zoom()).toBe('53%')
  expect(press('a', 'KeyA')).toBe(true)
  expect(zoom()).toBe('53%')
})

it('pans by dragging the background and scrolling, and zooms with Ctrl or ⌘ + scroll', () => {
  const { plane, zoom, canvas, inert } = setup()
  const before = plane().style.transform
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
  expect(inert.at(-1)).toBe(true)
  fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 99, clientY: 99 })
  expect(plane().style.transform).toBe(before)
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 30, clientY: 15 })
  expect(plane().style.transform).not.toBe(before)
  fireEvent.pointerUp(canvas, { pointerId: 1 })
  expect(inert.at(-1)).toBe(false)
  fireEvent.pointerDown(canvas, { button: 2, pointerId: 3 })
  fireEvent.pointerDown(screen.getByText('a'), { button: 0, pointerId: 4 })
  expect(canvas.hasAttribute('data-panning')).toBe(false)
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 5, clientX: 0, clientY: 0 })
  fireEvent.pointerCancel(canvas, { pointerId: 5 })
  expect(canvas.hasAttribute('data-panning')).toBe(false)
  const panned = plane().style.transform
  act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaX: 5, deltaY: 7, cancelable: true })) })
  expect(plane().style.transform).not.toBe(panned)
  act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true })) })
  expect(zoom()).not.toBe('53%')
  const zoomed = zoom()
  act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, metaKey: true, cancelable: true })) })
  expect(zoom()).not.toBe(zoomed)
})

it('moves a board by its name past a small threshold and keeps the view', () => {
  const moves: [string, number, number][] = []
  const renderBoard = (board: ArtifactBoard) => <p>{board.id}</p>
  const onMove = (board: ArtifactBoard, x: number, y: number): void => { moves.push([board.id, x, y]) }
  render(<BoardCanvas boards={boards} heights={new Map()} t={makeTranslate(en)} renderBoard={renderBoard} onMove={onMove} />)
  const zoom = () => document.querySelector('[aria-live]')!.textContent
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
