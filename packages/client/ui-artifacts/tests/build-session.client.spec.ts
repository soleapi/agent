/** A build session drives the scheduler from its frames' unit reports and sends each frame its reveals and its end. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FrameLink } from '../src/client/frame/bridge.ts'
import { browserClock, BuildSession, type BuildClock, type BuildSessionOptions } from '../src/client/build/session.ts'
import type { BuildFrame } from '../src/client/build/scheduler.ts'
import { BUILD_PALETTE } from '../src/client/build/settings.ts'
import type { BuildUnit } from '../src/client/build/units.ts'

/** A clock whose time, display frames, and timers advance only when the test says so. */
function fakeClock() {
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

function fakeLink() {
  const link: FrameLink = {
    disconnect: vi.fn(), inspect: vi.fn(async () => undefined), theme: vi.fn(), viewport: vi.fn(),
    draft: vi.fn(), reveal: vi.fn(), endBuild: vi.fn(),
  }
  const revealed = (): string[] => vi.mocked(link.reveal).mock.calls.flatMap(([units]) => units.map(unit => unit.id))
  return { link, revealed }
}

function unit(id: string, y: number, digest = '00000000'): BuildUnit {
  return { id, kind: 'paragraph', x: 0, y, width: 400, height: 30, text: 20, digest }
}

const HOME = { id: 'home', name: 'Home', width: 1280, height: 800 }

function session(options: Partial<BuildSessionOptions> = {}) {
  const time = fakeClock()
  const built = new BuildSession({
    mode: 'stream', palette: BUILD_PALETTE, reducedMotion: false, speed: 1.4, catchUpLimit: 3, lagSeconds: 3,
    finishSeconds: 2, replaySeconds: 4, settleMs: 400, holdLimitMs: 2000, clock: time.clock, zoom: () => 0.6, ...options,
  })
  const frames: (BuildFrame | undefined)[] = []
  built.subscribe((frame) => { frames.push(frame) })
  return { built, frames, ...time }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('streams', () => {
  it('draws units as they arrive, reveals them in their frame, and ends every frame\'s build once done', () => {
    const { built, frames, advance, pending } = session()
    const handle = built.board(HOME, { frame: true })
    const { link, revealed } = fakeLink()
    handle.attach(link)
    expect(built.current).toBeUndefined()
    advance(100)
    expect(built.current?.boards.map(board => board.id)).toEqual(['home'])
    handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40)], removed: [] })
    advance(3000)
    expect(revealed()).toEqual(['0:p', '1:p'])
    expect(link.endBuild).not.toHaveBeenCalled()
    expect(built.finished).toBe(false)
    built.complete()
    built.complete()
    advance(3000)
    expect(built.finished).toBe(true)
    expect(built.current).toBeUndefined()
    expect(frames.at(-1)).toBeUndefined()
    expect(frames.at(-2)?.done).toBe(true)
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    expect(pending()).toBe(0)
    // Reports after the end change nothing.
    handle.onUnits({ units: [unit('2:p', 80)], removed: [] })
    built.stop()
    expect(link.reveal).toHaveBeenCalledTimes(2)
  })

  it('ends the build of a frame whose report is malformed, and of one attached after the end', () => {
    const { built, advance } = session()
    const handle = built.board(HOME, { frame: false })
    const { link } = fakeLink()
    handle.onMalformed()
    handle.attach(undefined)
    handle.attach(link)
    handle.onMalformed()
    handle.onMalformed()
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    built.stop()
    const late = fakeLink()
    built.board({ ...HOME, id: 'late' }, { frame: false }).attach(late.link)
    expect(late.link.endBuild).toHaveBeenCalledTimes(1)
    advance(100)
  })

  it('stops at once, showing everything, and lets a subscriber leave', () => {
    const { built, frames, advance, pending } = session()
    const { link } = fakeLink()
    built.board(HOME, { frame: true }).attach(link)
    const other = vi.fn()
    const leave = built.subscribe(other)
    advance(50)
    leave()
    built.stop()
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toBeUndefined()
    expect(other).not.toHaveBeenCalledWith(undefined)
    expect(pending()).toBe(0)
  })

  it('shows every unit without cursors under reduced motion', () => {
    const { built, frames, advance } = session({ reducedMotion: true })
    const handle = built.board(HOME, { frame: true })
    const { link } = fakeLink()
    handle.attach(link)
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
    built.complete()
    advance(100)
    expect(built.finished).toBe(true)
    expect(frames.every(frame => frame === undefined || frame.cursors.length === 0)).toBe(true)
  })
})

describe('replays', () => {
  it('waits for the page to settle, shows unchanged units at once, and replays the changed ones', () => {
    const { built, advance } = session({ mode: 'replay' })
    const previous = [unit('0:p', 0, 'aaaaaaaa'), unit('1:p', 40, 'bbbbbbbb')]
    const handle = built.board(HOME, { frame: false, previous })
    const { link, revealed } = fakeLink()
    handle.attach(link)
    handle.onUnits({ units: [unit('0:p', 0, 'aaaaaaaa'), unit('1:p', 40, 'cccccccc'), unit('9:p', 80)], removed: [] })
    advance(300)
    handle.onUnits({ units: [], removed: ['9:p'] })
    advance(300)
    expect(link.reveal).not.toHaveBeenCalled()
    advance(200)
    expect(vi.mocked(link.reveal).mock.calls[0]).toEqual([[{ id: '0:p', ms: 0 }]])
    // A unit that appears during the replay shows at once; a replayed one that moves keeps its plan.
    handle.onUnits({ units: [unit('5:p', 200), unit('1:p', 44, 'cccccccc')], removed: [] })
    expect(vi.mocked(link.reveal).mock.calls[1]).toEqual([[{ id: '5:p', ms: 0 }]])
    handle.onUnits({ units: [unit('1:p', 44, 'cccccccc')], removed: [] })
    advance(5000)
    expect(revealed()).toEqual(['0:p', '5:p', '1:p'])
    expect(built.finished).toBe(true)
    expect(link.endBuild).toHaveBeenCalledTimes(1)
  })

  it('replays every unit of a page without a version before it, and lets the stream completion pass', () => {
    const { built, advance } = session({ mode: 'replay' })
    const handle = built.board(HOME, { frame: true })
    const { link, revealed } = fakeLink()
    handle.attach(link)
    built.complete()
    handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
    advance(400)
    expect(vi.mocked(link.reveal).mock.calls[0]).toEqual([[]])
    advance(5000)
    expect(revealed()).toEqual(['0:p'])
    expect(built.finished).toBe(true)
  })

  it('starts a page that reports nothing once the hold limit passes, and completes after its last board', () => {
    const { built, advance } = session({ mode: 'replay' })
    const first = built.board(HOME, { frame: false })
    const second = built.board({ ...HOME, id: 'phone' }, { frame: false })
    const a = fakeLink()
    const b = fakeLink()
    first.attach(a.link)
    advance(1000)
    second.attach(b.link)
    advance(900)
    expect(a.link.reveal).not.toHaveBeenCalled()
    advance(200)
    expect(a.link.reveal).toHaveBeenCalledWith([])
    expect(built.finished).toBe(false)
    second.onMalformed()
    expect(b.link.endBuild).toHaveBeenCalledTimes(1)
    advance(1000)
    expect(built.finished).toBe(true)
  })

  it('completes a reduced-motion replay once its frames attach', () => {
    const { built, advance } = session({ mode: 'replay', reducedMotion: true })
    const { link } = fakeLink()
    built.board(HOME, { frame: false }).attach(link)
    advance(100)
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    expect(built.finished).toBe(true)
  })
})

describe('browserClock', () => {
  it('uses the browser\'s time, display frames, and timers', () => {
    vi.useFakeTimers()
    const raf = vi.fn(() => 7)
    const caf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    vi.stubGlobal('cancelAnimationFrame', caf)
    const clock = browserClock()
    expect(clock.now()).toBe(performance.now())
    const callback = vi.fn()
    clock.frame(callback)()
    expect(raf).toHaveBeenCalledWith(callback)
    expect(caf).toHaveBeenCalledWith(7)
    const later = vi.fn()
    clock.after(10, later)
    clock.after(10, callback)()
    vi.advanceTimersByTime(10)
    expect(later).toHaveBeenCalledTimes(1)
    expect(callback).not.toHaveBeenCalled()
    vi.useRealTimers()
  })
})
