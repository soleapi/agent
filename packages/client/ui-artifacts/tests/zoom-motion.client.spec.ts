// @vitest-environment jsdom
/**
 * A held zoom key steps once and then zooms at a constant rate until released, and mouse wheel notches glide to their
 * accumulated zoom no faster than the speed limit, on animation frames timed by the real elapsed time.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MAX_ZOOM, MIN_ZOOM } from '../src/client/canvas-input.ts'
import {
  WHEEL_GLIDE_MAX_RATE, WHEEL_GLIDE_MIN_MS, ZOOM_HOLD_DELAY_MS, ZOOM_HOLD_REPEAT_GAP_MS, ZoomGlide, ZoomHold, type ZoomKeyPress,
} from '../src/client/zoom-motion.ts'

/** One animation frame at 60 frames per second. */
const FRAME_MS = 16

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
})
afterEach(() => { vi.useRealTimers() })

/** A held key's view: the zoom it shows, with every step and scale it received. */
function holdTarget(start = 1, limit = MAX_ZOOM) {
  const target = {
    zoom: start,
    steps: [] as number[],
    scales: 0,
    step: (direction: 1 | -1) => { target.steps.push(direction); target.zoom *= direction === 1 ? 1.5 : 1 / 1.5 },
    scale: (factor: number) => {
      target.scales += 1
      target.zoom = Math.min(limit, Math.max(MIN_ZOOM, target.zoom * factor))
      return factor > 1 ? target.zoom < limit : target.zoom > MIN_ZOOM
    },
  }
  return target
}

const equal = (overrides: Partial<ZoomKeyPress> = {}): ZoomKeyPress => ({ key: '=', code: 'Equal', metaKey: false, repeat: false, ...overrides })
const minus: ZoomKeyPress = { key: '-', code: 'Minus', metaKey: false, repeat: false }

it('steps exactly once for a tap released before the hold delay', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal())
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS - 50)
  hold.release(equal())
  vi.advanceTimersByTime(2000)
  expect(target.steps).toEqual([1])
  expect(target.scales).toBe(0)
  expect(target.zoom).toBe(1.5)
})

it('zooms by x2 in the second after the hold delay and stops at the key\'s release', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal())
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS)
  expect(target.zoom).toBe(1.5)
  vi.advanceTimersByTime(1000)
  expect(target.zoom / 1.5).toBeGreaterThan(2 * 0.95)
  expect(target.zoom / 1.5).toBeLessThan(2 * 1.05)
  // Repeats of the held key neither step nor change the rate.
  hold.press(1, equal({ repeat: true }))
  hold.press(1, equal({ repeat: true }))
  expect(target.steps).toEqual([1])
  // The release of another key leaves the hold running; the held key's release, with Shift released first, ends it.
  hold.release({ key: 'a', code: 'KeyA' })
  const before = target.zoom
  vi.advanceTimersByTime(500)
  expect(target.zoom / before).toBeCloseTo(Math.SQRT2, 1)
  hold.release({ key: '+', code: 'Equal' })
  const released = target.zoom
  vi.advanceTimersByTime(1000)
  expect(target.zoom).toBe(released)
  expect(target.steps).toEqual([1])
})

it('zooms out at the same rate and stops at the zoom limit', () => {
  const target = holdTarget(1)
  const hold = new ZoomHold(target)
  hold.press(-1, minus)
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS + 1000)
  expect(target.zoom * 1.5).toBeCloseTo(0.5, 1)
  const limited = holdTarget(4, 5)
  const atLimit = new ZoomHold(limited)
  atLimit.press(1, equal())
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS + 1000)
  expect(limited.zoom).toBe(5)
  const scales = limited.scales
  vi.advanceTimersByTime(1000)
  expect(limited.scales).toBe(scales)
})

it('stops before or during the continuous zoom when stopped, as on blur, a hidden page, or a pointer press', () => {
  for (const at of [ZOOM_HOLD_DELAY_MS / 2, ZOOM_HOLD_DELAY_MS + 200]) {
    const target = holdTarget()
    const hold = new ZoomHold(target)
    hold.press(1, equal())
    vi.advanceTimersByTime(at)
    hold.stop()
    const stopped = target.zoom
    vi.advanceTimersByTime(2000)
    expect(target.zoom, String(at)).toBe(stopped)
    // A later release and a second stop do nothing.
    hold.release(equal())
    hold.stop()
  }
})

it('ends a hold at the other zoom key, which steps and holds itself', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal())
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS + 500)
  hold.press(-1, minus)
  expect(target.steps).toEqual([1, -1])
  const stepped = target.zoom
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS)
  expect(target.zoom).toBe(stepped)
  vi.advanceTimersByTime(1000)
  expect(stepped / target.zoom).toBeCloseTo(2, 1)
  // The released zoom-in key no longer ends anything; releasing the minus key does.
  hold.release(equal())
  const held = target.zoom
  vi.advanceTimersByTime(100)
  expect(target.zoom).toBeLessThan(held)
  hold.release(minus)
})

it('ignores repeats without a hold and matches a key without a physical key by its character', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal({ repeat: true }))
  expect(target.steps).toEqual([])
  hold.release(equal())
  hold.press(1, { key: '+', code: '', metaKey: false, repeat: false })
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS + 100)
  hold.release({ key: '=', code: '' })
  const before = target.zoom
  vi.advanceTimersByTime(100)
  expect(target.zoom).toBeGreaterThan(before)
  hold.release({ key: '+', code: '' })
  const after = target.zoom
  vi.advanceTimersByTime(100)
  expect(target.zoom).toBe(after)
})

it('steps once for a tap with ⌘ still down, which macOS reports without a release', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal({ metaKey: true }))
  vi.advanceTimersByTime(5000)
  expect(target.steps).toEqual([1])
  expect(target.scales).toBe(0)
  // A second tap steps again and still zooms no further.
  hold.press(1, equal({ metaKey: true }))
  vi.advanceTimersByTime(5000)
  expect(target.steps).toEqual([1, 1])
  expect(target.scales).toBe(0)
  hold.release({ key: 'Meta', code: 'MetaLeft' })
})

it('zooms a key held with ⌘ once its repeats arrive, even after the delay, at the same rate', () => {
  const target = holdTarget()
  const hold = new ZoomHold(target)
  hold.press(1, equal({ metaKey: true }))
  // A slow first repeat, as with a long key repeat delay, starts the continuous zoom when it arrives.
  vi.advanceTimersByTime(500)
  expect(target.zoom).toBe(1.5)
  for (let index = 0; index < 34; index += 1) {
    hold.press(1, equal({ metaKey: true, repeat: true }))
    vi.advanceTimersByTime(30)
  }
  expect(target.zoom / 1.5).toBeGreaterThan(2 * 0.95)
  expect(target.zoom / 1.5).toBeLessThan(2 * 1.05)
  hold.release({ key: 'Meta', code: 'MetaLeft' })
})

it('ends a key held with ⌘ when ⌘ is released or its repeats stop, as macOS sends no release then', () => {
  const target = holdTarget(0.1)
  const hold = new ZoomHold(target)
  hold.press(1, equal({ metaKey: true }))
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS)
  hold.press(1, equal({ metaKey: true, repeat: true }))
  vi.advanceTimersByTime(100)
  expect(target.scales).toBeGreaterThan(0)
  hold.release({ key: 'Meta', code: 'MetaLeft' })
  const released = target.zoom
  vi.advanceTimersByTime(500)
  expect(target.zoom).toBe(released)

  hold.press(1, equal({ metaKey: true }))
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS)
  // Repeats every 30ms keep it going; once they stop, it ends after the gap.
  for (let index = 0; index < 20; index += 1) {
    vi.advanceTimersByTime(30)
    hold.press(1, equal({ metaKey: true, repeat: true }))
  }
  const repeating = target.zoom
  vi.advanceTimersByTime(ZOOM_HOLD_REPEAT_GAP_MS + 2 * FRAME_MS)
  const gapped = target.zoom
  expect(gapped).toBeGreaterThan(repeating)
  vi.advanceTimersByTime(500)
  expect(target.zoom).toBe(gapped)
  // Without ⌘, Meta's release leaves a hold running.
  hold.press(1, equal())
  vi.advanceTimersByTime(ZOOM_HOLD_DELAY_MS + 50)
  hold.release({ key: 'Meta', code: 'MetaLeft' })
  const running = target.zoom
  vi.advanceTimersByTime(100)
  expect(target.zoom).toBeGreaterThan(running)
  hold.stop()
})

/** A glide's view: its zoom, sampled after every frame with the time and the pointer it scaled about. */
function glideTarget(start = 1) {
  const target = {
    zoom: start,
    samples: [] as { readonly at: number; readonly zoom: number; readonly x: number }[],
    scale: (factor: number, point: { x: number; y: number }) => {
      target.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, target.zoom * factor))
      target.samples.push({ at: performance.now(), zoom: target.zoom, x: point.x })
    },
  }
  return { target, glide: new ZoomGlide({ zoom: () => target.zoom, scale: target.scale }) }
}

/** One mouse notch's change, 18%, in doublings. */
const NOTCH = 0.24

it('glides one notch to +18% over no less than 100ms about the pointer', () => {
  const { target, glide } = glideTarget()
  const start = performance.now()
  glide.add(NOTCH, { x: 300, y: 200 })
  vi.advanceTimersByTime(WHEEL_GLIDE_MIN_MS - FRAME_MS)
  expect(target.zoom).toBeLessThan(2 ** NOTCH - 0.01)
  vi.advanceTimersByTime(4 * FRAME_MS)
  expect(target.zoom).toBeCloseTo(2 ** NOTCH, 10)
  const reached = target.samples.find(sample => Math.abs(sample.zoom - 2 ** NOTCH) < 1e-9)!
  expect(reached.at - start).toBeGreaterThanOrEqual(WHEEL_GLIDE_MIN_MS)
  expect(new Set(target.samples.map(sample => sample.x))).toEqual(new Set([300]))
  // A finished glide schedules nothing more.
  const count = target.samples.length
  vi.advanceTimersByTime(500)
  expect(target.samples).toHaveLength(count)
})

it('adds up rapid notches and never exceeds 3 doublings per second', () => {
  const { target, glide } = glideTarget(0.1)
  for (let notch = 0; notch < 10; notch += 1) {
    glide.add(NOTCH, { x: 100 + notch, y: 100 })
    vi.advanceTimersByTime(10)
  }
  vi.advanceTimersByTime(3000)
  // Ten notches add up to 2.4 doublings, which take at least 2.4 / 3 seconds; the last notch's pointer is the anchor.
  expect(target.zoom).toBeCloseTo(0.1 * 2 ** (10 * NOTCH), 8)
  expect(target.samples.at(-1)!.x).toBe(109)
  const last = target.samples.find(sample => Math.abs(sample.zoom - target.zoom) < 1e-12)!
  expect(last.at).toBeGreaterThanOrEqual((10 * NOTCH / WHEEL_GLIDE_MAX_RATE) * 1000)
  let previous = { at: 0, zoom: 0.1 }
  for (const sample of target.samples) {
    const rate = Math.log2(sample.zoom / previous.zoom) / ((sample.at - previous.at) / 1000)
    expect(rate).toBeLessThanOrEqual(WHEEL_GLIDE_MAX_RATE + 1e-9)
    previous = sample
  }
})

it('turns back on a notch the other way, stops within the zoom limits, and stops when asked', () => {
  const { target, glide } = glideTarget()
  glide.add(NOTCH, { x: 0, y: 0 })
  vi.advanceTimersByTime(FRAME_MS * 2)
  glide.add(-2 * NOTCH, { x: 0, y: 0 })
  vi.advanceTimersByTime(1000)
  expect(target.zoom).toBeCloseTo(2 ** -NOTCH, 10)

  const top = glideTarget(MAX_ZOOM / 1.1)
  for (let notch = 0; notch < 5; notch += 1) top.glide.add(NOTCH, { x: 0, y: 0 })
  vi.advanceTimersByTime(1000)
  expect(top.target.zoom).toBeCloseTo(MAX_ZOOM, 10)
  // At the limit a notch further in does nothing, and a notch back out acts at once instead of unwinding the excess.
  top.glide.add(NOTCH, { x: 0, y: 0 })
  expect(top.target.samples.length).toBeGreaterThan(0)
  const count = top.target.samples.length
  vi.advanceTimersByTime(100)
  expect(top.target.samples).toHaveLength(count)
  top.glide.add(-NOTCH, { x: 0, y: 0 })
  vi.advanceTimersByTime(FRAME_MS)
  expect(top.target.zoom).toBeLessThan(MAX_ZOOM)

  const stopped = glideTarget()
  stopped.glide.add(NOTCH, { x: 0, y: 0 })
  vi.advanceTimersByTime(FRAME_MS)
  stopped.glide.stop()
  const at = stopped.target.zoom
  vi.advanceTimersByTime(500)
  expect(stopped.target.zoom).toBe(at)
  stopped.glide.stop()
})
