/** A build session drives the scheduler from its frames' unit reports and sends each frame its reveals and its end. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserClock, BuildSession, type BuildSessionOptions } from '../src/client/build/session.ts'
import type { BuildFrame } from '../src/client/build/scheduler.ts'
import { BUILD_PALETTE } from '../src/client/build/settings.ts'
import { fakeClock, fakeLink, unit } from './build-fixture.client.ts'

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

  it('shows the units revealed so far in a frame attached later, such as a rebuilt draft frame', () => {
    const { built, advance } = session()
    const handle = built.board(HOME, { frame: false })
    const first = fakeLink()
    handle.attach(first.link)
    handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40)], removed: [] })
    advance(3000)
    expect(first.revealed()).toEqual(['0:p', '1:p'])
    handle.attach(undefined)
    const rebuilt = fakeLink()
    handle.attach(rebuilt.link)
    expect(rebuilt.link.reveal).toHaveBeenCalledWith([{ id: '0:p', ms: 0 }, { id: '1:p', ms: 0 }])
    built.stop()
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
    // Nothing follows a session that does not animate, so a tool card keeps its preview.
    expect(built.finished).toBe(true)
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
