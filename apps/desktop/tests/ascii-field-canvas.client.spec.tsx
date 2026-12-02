// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AsciiField } from '../src/client/AsciiField.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fakeContext() {
  return {
    setTransform: vi.fn(), measureText: vi.fn(() => ({ width: 7.2 })), clearRect: vi.fn(), fillText: vi.fn(),
    font: '', textBaseline: '', globalAlpha: 1, fillStyle: '', shadowColor: '', shadowBlur: 0,
  }
}

function motionPreference(reduce: boolean) {
  const listeners = new Set<() => void>()
  const query = {
    matches: reduce,
    addEventListener: vi.fn((_type: string, listener: () => void) => { listeners.add(listener) }),
    removeEventListener: vi.fn((_type: string, listener: () => void) => { listeners.delete(listener) }),
  }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  return { query, change(next: boolean) { query.matches = next; listeners.forEach((listener) => { listener() }) } }
}

function frames() {
  const callbacks = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { callbacks.set(++next, callback); return next }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => { callbacks.delete(id) }))
  return {
    pending: () => callbacks.size,
    run(now: number) {
      const due = [...callbacks.values()]
      callbacks.clear()
      act(() => { due.forEach((callback) => { callback(now) }) })
    },
  }
}

it('draws three color layers per frame at about eleven frames per second, and stops on unmount', () => {
  const context = fakeContext()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  motionPreference(false)
  const loop = frames()
  const view = render(<AsciiField pattern="ribbon" palette="sapphire" word="SoleAPI" />)
  expect(context.fillText).not.toHaveBeenCalled()
  loop.run(1000)
  const perFrame = context.fillText.mock.calls.length
  expect(perFrame).toBeGreaterThan(0)
  expect(perFrame % 3).toBe(0)
  expect(context.shadowBlur).toBe(8)
  loop.run(1040)
  expect(context.fillText).toHaveBeenCalledTimes(perFrame)
  loop.run(1100)
  expect(context.fillText).toHaveBeenCalledTimes(perFrame * 2)
  view.unmount()
  expect(loop.pending()).toBe(0)
})

it('draws one still frame under reduced motion and resumes when motion is allowed', () => {
  const context = fakeContext()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  const preference = motionPreference(true)
  const loop = frames()
  const view = render(<AsciiField pattern="planet" palette="ember" word="SoleAPI" />)
  const still = context.fillText.mock.calls.length
  expect(still).toBeGreaterThan(0)
  expect(loop.pending()).toBe(0)
  act(() => { preference.change(false) })
  expect(loop.pending()).toBe(1)
  view.unmount()
  expect(preference.query.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function))
})

it('leaves only the CSS backdrop and the brand codes when the canvas has no 2D context', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const loop = frames()
  const view = render(<AsciiField pattern="vortex" palette="sapphire" word="Sole" />)
  expect(loop.pending()).toBe(0)
  expect(view.container.querySelector('.ascii-field')!.getAttribute('aria-hidden')).toBe('true')
  expect(view.container.querySelector('.ascii-codes')!.textContent).toBe('0x53S0x6Fo0x6Cl0x65e')
})
