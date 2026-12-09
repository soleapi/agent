/** Shared fixtures of the build animation specs: a clock the spec advances, and a frame link that records its calls. */
import { vi } from 'vitest'
import type { BuildClock } from '../src/client/build/session.ts'
import type { FrameLink } from '../src/client/frame/bridge.ts'
import type { BuildUnit } from '../src/client/build/units.ts'

/**
 * A clock whose time, display frames, and timers advance only when the test says so.
 * @returns the clock, its advance in 16 ms display frames, and the count of waiting callbacks.
 */
export function fakeClock() {
  let time = 0
  let frames: (() => void)[] = []
  let timers: { at: number; callback: () => void }[] = []
  const clock: BuildClock = {
    now: () => time,
    frame: (callback) => {
      frames.push(callback)
      return () => { frames = frames.filter(item => item !== callback) }
    },
    after: (ms, callback) => {
      const timer = { at: time + ms, callback }
      timers.push(timer)
      return () => { timers = timers.filter(item => item !== timer) }
    },
  }
  /** Advance by `ms` in 16 ms display frames, running due timers and frame callbacks. */
  const advance = (ms: number): void => {
    const end = time + ms
    while (time < end) {
      time = Math.min(end, time + 16)
      for (const timer of timers.filter(item => item.at <= time)) {
        timers = timers.filter(item => item !== timer)
        timer.callback()
      }
      const due = frames
      frames = []
      for (const callback of due) callback()
    }
  }
  return { clock, advance, pending: () => frames.length + timers.length }
}

/**
 * A frame link whose calls the spec reads.
 * @param units - units a scan answers with; absent answers no scan.
 * @returns the link and the ids of the units it was told to reveal.
 */
export function fakeLink(units?: readonly BuildUnit[]) {
  const link: FrameLink = {
    disconnect: vi.fn(), inspect: vi.fn(async () => undefined), theme: vi.fn(), viewport: vi.fn(),
    draft: vi.fn(), skeleton: vi.fn(), reveal: vi.fn(), endBuild: vi.fn(), scan: vi.fn(async () => units),
  }
  const revealed = (): string[] => vi.mocked(link.reveal).mock.calls.flatMap(([batch]) => batch.map(unit => unit.id))
  return { link, revealed }
}

/**
 * A paragraph unit.
 * @param id - the unit id.
 * @param y - its top in the board.
 * @param digest - its content digest.
 * @returns the unit, 400 × 30 at the board's left edge.
 */
export function unit(id: string, y: number, digest = '00000000'): BuildUnit {
  return { id, kind: 'paragraph', x: 0, y, width: 400, height: 30, text: 20, digest }
}
