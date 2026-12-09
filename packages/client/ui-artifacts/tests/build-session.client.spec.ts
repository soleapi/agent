/** A build session drives its stage's scheduler from its frames' unit reports and sends each frame its reveals and its end. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserClock, BuildSession, BuildStage, type BuildSessionOptions } from '../src/client/build/session.ts'
import type { BuildFrame } from '../src/client/build/scheduler.ts'
import { BUILD_PALETTE } from '../src/client/build/settings.ts'
import { fakeClock, fakeLink, unit } from './build-fixture.client.ts'

const HOME = { id: 'home', name: 'Home', width: 1280, height: 800 }

type Time = ReturnType<typeof fakeClock>

function options(time: Time, fields: Partial<BuildSessionOptions> = {}): BuildSessionOptions {
  return {
    mode: 'stream', palette: BUILD_PALETTE, reducedMotion: false, speed: 1.4, catchUpLimit: 1.5, lagSeconds: 60, finishSeconds: 15,
    cursorLimit: 6, settleMs: 400, holdLimitMs: 2000, linkWaitMs: 120_000, clock: time.clock, zoom: () => 0.6, ...fields,
  }
}

function session(fields: Partial<BuildSessionOptions> = {}) {
  const time = fakeClock()
  const built = new BuildSession(options(time, fields))
  const frames: (BuildFrame | undefined)[] = []
  built.subscribe((frame) => { frames.push(frame) })
  return { built, frames, ...time }
}

/** Paragraph units `<prefix>0:p` … in document order. */
function paragraphs(count: number, prefix = ''): ReturnType<typeof unit>[] {
  return Array.from({ length: count }, (_value, index) => unit(`${prefix}${String(index)}:p`, index * 40))
}

afterEach(() => { vi.unstubAllGlobals() })

describe('streams', () => {
  it('draws the board while the call is written, then the settled page\'s units in document order, and finishes once they show', () => {
    const { built, frames, advance, pending } = session()
    const handle = built.board(HOME, { frame: true })
    expect(handle.board).toBe('home')
    const { link, revealed } = fakeLink()
    handle.attach(link)
    expect(built.current).toBeUndefined()
    advance(100)
    expect(built.current?.boards.map(board => board.id)).toEqual(['home'])
    // The unstyled page streams in; a unit that leaves and comes back keeps its place in the document.
    handle.onUnits({ units: [unit('0:p', 0), unit('2:p', 80)], removed: [] })
    handle.onUnits({ units: [], removed: ['0:p'] })
    handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40), unit('0.1:span', 4)], removed: [] })
    advance(3000)
    expect([revealed(), built.waiting('home'), built.drawn('home')]).toEqual([[], true, false])
    expect(built.current?.boards[0]?.total).toBe(1)
    // The stylesheet arrives with the rest of the call and moves the units.
    handle.onUnits({ units: [unit('1:p', 400), unit('2:p', 500)], removed: [] })
    advance(1000)
    built.complete()
    built.complete()
    expect(built.waiting('home')).toBe(true)
    // The last update of the draft restarts the settle time.
    advance(300)
    handle.onUnits({ units: [unit('2:p', 520)], removed: [] })
    advance(300)
    expect([built.waiting('home'), revealed()]).toEqual([true, []])
    advance(200)
    expect([built.waiting('home'), built.drawn('home')]).toEqual([false, false])
    expect(link.reveal).not.toHaveBeenCalled()
    // A unit reported after the page settled, as after a web font loaded, is drawn as it arrives.
    handle.onUnits({ units: [unit('3:p', 600)], removed: [] })
    expect(built.finished).toBe(false)
    while (!built.finished) advance(16)
    expect(revealed()).toEqual(['0:p', '0.1:span', '1:p', '2:p', '3:p'])
    // Every unit was drawn at its place in the styled page.
    const tops = new Map(frames.flatMap(frame => frame?.units ?? []).filter(view => view.phase === 'revealing').map(view => [view.id, view.rect.y]))
    expect([tops.get('0/1:p'), tops.get('0/2:p')]).toEqual([400, 520])
    expect([built.current, frames.at(-1), frames.at(-2)?.done]).toEqual([undefined, undefined, false])
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    // The stage goes on until its cursors faded out.
    expect(built.stage.finished).toBe(false)
    advance(2000)
    expect([built.stage.finished, built.stage.current, pending()]).toEqual([true, undefined, 0])
    // Reports after the end change nothing.
    const reveals = vi.mocked(link.reveal).mock.calls.length
    handle.onUnits({ units: [unit('4:p', 120)], removed: [] })
    built.stop()
    expect([vi.mocked(link.reveal).mock.calls.length, built.waiting('home')]).toEqual([reveals, false])
  })

  it('waits for a frame attached after the call is written, and plans a frame that never reports once the hold limit passes', () => {
    const { built, advance } = session()
    const home = built.board(HOME, { frame: false })
    const phone = built.board({ ...HOME, id: 'phone' }, { frame: false })
    built.complete()
    advance(1000)
    const { link, revealed } = fakeLink()
    home.attach(link)
    advance(900)
    expect([built.waiting('home'), built.waiting('phone')]).toEqual([true, true])
    home.onUnits({ units: [unit('0:p', 0)], removed: [] })
    advance(200)
    // The phone's frame never attached: its board is planned empty, and units it reports later are drawn as they arrive.
    expect([built.waiting('home'), built.waiting('phone'), built.waiting('elsewhere')]).toEqual([true, false, false])
    advance(200)
    expect(built.waiting('home')).toBe(false)
    const late = fakeLink()
    phone.attach(late.link)
    phone.onUnits({ units: [unit('0:p', 0)], removed: [] })
    while (!built.finished) advance(100)
    expect([revealed(), late.revealed()]).toEqual([['0:p'], ['0:p']])
  })

  it('completes at once when every frame ended before the call was written', () => {
    const { built, advance } = session()
    const handle = built.board(HOME, { frame: false })
    const { link } = fakeLink()
    handle.attach(link)
    handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
    handle.onMalformed()
    expect(built.waiting('home')).toBe(false)
    built.complete()
    advance(500)
    expect(built.finished).toBe(true)
    expect(link.reveal).not.toHaveBeenCalled()
  })

  it('ends a large call\'s drawing about the finish time after its units arrive, with helpers at the normal pace', () => {
    const { built, frames, advance } = session()
    const handle = built.board(HOME, { frame: false })
    handle.attach(fakeLink().link)
    handle.onUnits({ units: paragraphs(60), removed: [] })
    advance(1000)
    built.complete()
    let elapsed = 1000
    while (!built.finished) { advance(100); elapsed += 100 }
    const last = frames.findLast(frame => frame !== undefined)!
    expect(last.status.map(item => item.rank).length).toBeGreaterThan(2)
    // The units arrive once the written call's page settles, 1.4 s in; the drawing ends about 15 animation seconds
    // later, at 1.4 animation seconds per second, and its cursors fade out over about 0.65 s after.
    expect(elapsed - 1400).toBeGreaterThan(15 / 1.4 * 1000 * 0.75)
    expect(elapsed - 1400).toBeLessThan((15 + 1) / 1.4 * 1000 + 700)
    const times = frames.flatMap(frame => frame === undefined ? [] : [frame.time])
    for (const [index, time] of times.slice(1).entries()) expect(time - times[index]!).toBeLessThanOrEqual(0.1 * 1.4 + 1e-9)
  })

  it('shows the units revealed so far in a frame attached later, such as a rebuilt draft frame', () => {
    const { built, advance } = session()
    const handle = built.board(HOME, { frame: false })
    const first = fakeLink()
    handle.attach(first.link)
    handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40), unit('2:p', 80), unit('3:p', 120)], removed: [] })
    handle.onUnits({ units: [], removed: ['2:p'] })
    built.complete()
    while (first.revealed().length < 2) advance(16)
    expect(first.revealed()).toEqual(['0:p', '1:p'])
    handle.attach(undefined)
    const rebuilt = fakeLink()
    handle.attach(rebuilt.link)
    expect(rebuilt.link.reveal).toHaveBeenCalledWith([{ id: '0:p', ms: 0 }, { id: '1:p', ms: 0 }])
    built.stop()
  })

  it('holds a board whose page lacks linked files until they arrive, the session is released, or the link wait passes', () => {
    const { built, advance } = session({ linkWaitMs: 10_000 })
    const home = built.board(HOME, { frame: false })
    const phone = built.board({ ...HOME, id: 'phone' }, { frame: false })
    const tablet = built.board({ ...HOME, id: 'tablet' }, { frame: false })
    const links = [fakeLink(), fakeLink(), fakeLink()]
    for (const [index, handle] of [home, phone, tablet].entries()) {
      handle.attach(links[index]!.link)
      handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
    }
    home.lacking(true)
    home.lacking(true)
    built.complete()
    phone.lacking(true)
    advance(5000)
    expect([built.waiting('home'), built.waiting('phone'), built.waiting('tablet')]).toEqual([true, true, false])
    home.onUnits({ units: [unit('0:p', 10)], removed: [] })
    advance(1000)
    expect(built.waiting('home')).toBe(true)
    // The stylesheet arrives: the board settles and is drawn.
    home.lacking(false)
    advance(500)
    expect([built.waiting('home'), built.waiting('phone')]).toEqual([false, true])
    // The settled board goes on drawing what changes while the others wait.
    home.onUnits({ units: [], removed: ['9:p'] })
    home.lacking(true)
    expect(built.waiting('home')).toBe(false)
    // The phone's file never comes: the link wait ends the hold.
    advance(4000)
    expect(built.waiting('phone')).toBe(false)
    built.release()
    while (!built.finished) advance(100)
    expect(links.map(link => link.revealed())).toEqual([['0:p'], ['0:p'], ['0:p']])
  })

  it('releases held boards at once, and drops the link wait when it stops', () => {
    const { built, advance } = session()
    const home = built.board(HOME, { frame: false })
    home.lacking(true)
    home.attach(fakeLink().link)
    built.complete()
    advance(3000)
    expect(built.waiting('home')).toBe(true)
    built.release()
    advance(2500)
    expect(built.waiting('home')).toBe(false)
    const other = session()
    const held = other.built.board(HOME, { frame: false })
    const unlinked = other.built.board({ ...HOME, id: 'phone' }, { frame: false })
    held.lacking(true)
    unlinked.lacking(true)
    other.built.complete()
    // Boards without a frame wait out the hold limit.
    held.lacking(false)
    other.built.release()
    other.advance(1000)
    expect([other.built.waiting('home'), other.built.waiting('phone')]).toEqual([true, true])
    other.built.stop()
    expect(other.pending()).toBe(0)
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
    expect(built.drawn('late')).toBe(true)
    advance(100)
  })

  it('stops at once, showing everything, and lets a subscriber leave', () => {
    const { built, frames, advance, pending } = session()
    const { link } = fakeLink()
    built.board(HOME, { frame: true }).attach(link)
    const other = vi.fn()
    const leave = built.subscribe(other)
    const stage = vi.fn()
    built.stage.subscribe(stage)
    const gone = vi.fn()
    built.stage.subscribe(gone)()
    advance(50)
    expect(gone).not.toHaveBeenCalled()
    leave()
    built.stop()
    built.stop()
    expect(link.endBuild).toHaveBeenCalledTimes(1)
    expect(frames.at(-1)).toBeUndefined()
    expect(other).not.toHaveBeenCalledWith(undefined)
    expect(stage).toHaveBeenLastCalledWith(undefined)
    expect(pending()).toBe(0)
  })

  it('shows the units a rewritten page kept at once and draws only the others, once given the page before the call', () => {
    const { built, advance } = session()
    const handle = built.board(HOME, { frame: false })
    const { link, revealed } = fakeLink()
    handle.attach(link)
    handle.compare([unit('0:p', 0)])
    handle.onUnits({ units: paragraphs(2), removed: [] })
    built.complete()
    advance(416)
    // The kept unit shows as the board settles; the new one waits for its cursor.
    expect(revealed()).toEqual(['0:p'])
    // Units given after the board settled change nothing.
    handle.compare(undefined)
    advance(10_000)
    expect(revealed()).toEqual(['0:p', '1:p'])
    expect(built.finished).toBe(true)
  })

  it('shows every unit without cursors under reduced motion', () => {
    const { built, frames, advance } = session({ reducedMotion: true })
    // Nothing follows a session that does not animate, so a tool card keeps its preview.
    expect([built.finished, built.stage.finished]).toEqual([true, true])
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
    expect(built.drawn('home')).toBe(false)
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

  it('replays an edit in about the finish time at the normal pace, with as many cursors as its units need', () => {
    const { built, frames, advance } = session({ mode: 'replay' })
    const previous = paragraphs(60).map(item => ({ ...item, digest: 'aaaaaaaa' }))
    const handle = built.board(HOME, { frame: false, previous })
    const { link, revealed } = fakeLink()
    handle.attach(link)
    handle.onUnits({ units: paragraphs(60), removed: [] })
    let elapsed = 0
    while (!built.finished) { advance(16); elapsed += 16 }
    expect(revealed()).toHaveLength(60)
    expect(frames.findLast(frame => frame !== undefined)!.status.length).toBeGreaterThan(2)
    expect(elapsed).toBeGreaterThan(15 / 1.4 * 1000 * 0.75)
    expect(elapsed).toBeLessThan(400 + (15 + 1) / 1.4 * 1000 + 700)
    // Every frame after the settle advanced the drawing at 1.4 animation seconds per second.
    const times = frames.flatMap(frame => frame === undefined ? [] : [frame.time])
    for (const [index, time] of times.slice(1).entries()) expect(time - times[index]!).toBeCloseTo(0.016 * 1.4, 9)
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

  it('ends the hold of a page mounted again after its board settled, even before anything was revealed', () => {
    const { built, advance } = session({ mode: 'replay' })
    const handle = built.board(HOME, { frame: false })
    const first = fakeLink()
    handle.attach(first.link)
    handle.onUnits({ units: paragraphs(2), removed: [] })
    advance(416)
    expect(vi.mocked(first.link.reveal).mock.calls).toEqual([[[]]])
    handle.attach(undefined)
    const again = fakeLink()
    handle.attach(again.link)
    expect(vi.mocked(again.link.reveal).mock.calls).toEqual([[[]]])
    built.stop()
  })

  it('ends the build of a page mounted again after the build ended', () => {
    const { built } = session({ mode: 'replay' })
    const handle = built.board(HOME, { frame: false })
    const first = fakeLink()
    handle.attach(first.link)
    built.stop()
    expect(first.link.endBuild).toHaveBeenCalledTimes(1)
    handle.attach(undefined)
    const again = fakeLink()
    handle.attach(again.link)
    expect(again.link.endBuild).toHaveBeenCalledTimes(1)
    expect(first.link.endBuild).toHaveBeenCalledTimes(1)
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

describe('stages', () => {
  it('lets a later call join the drawing: the same cursors draw its units once it is written, after the earlier call\'s', () => {
    const time = fakeClock()
    const first = new BuildSession(options(time))
    const stage = first.stage
    const frames: BuildFrame[] = []
    stage.subscribe((frame) => { if (frame !== undefined) frames.push(frame) })
    const a = fakeLink()
    const handleA = first.board(HOME, { frame: true })
    handleA.attach(a.link)
    handleA.onUnits({ units: paragraphs(6), removed: [] })
    time.advance(1000)
    first.complete()
    // The second call starts while the first still draws; its units share ids with the first's.
    const second = new BuildSession(options(time, { stage }))
    expect(second.stage).toBe(stage)
    const b = fakeLink()
    const handleB = second.board(HOME, { frame: false })
    handleB.attach(b.link)
    handleB.onUnits({ units: [...paragraphs(3), unit('9:img', 0)].map(item => item.id === '9:img' ? { ...item, kind: 'image' as const } : item), removed: [] })
    expect(second.drawn('home')).toBe(false)
    // While the second call is written, the first keeps drawing, and the second's units wait even once it finished.
    let lastFirst = 0
    while (a.revealed().length < 6) {
      time.advance(100)
      lastFirst = frames.length
    }
    time.advance(3000)
    expect([first.finished, stage.finished, b.revealed(), second.waiting('home')]).toEqual([true, false, [], true])
    second.complete()
    const written = frames.length
    let firstSecond = Number.POSITIVE_INFINITY
    while (!stage.finished) {
      time.advance(100)
      if (b.revealed().length > 0) firstSecond = Math.min(firstSecond, frames.length)
    }
    expect(a.revealed()).toEqual(paragraphs(6).map(item => item.id))
    expect([...b.revealed()].sort()).toEqual(['0:p', '1:p', '2:p', '9:img'])
    expect(firstSecond).toBeGreaterThan(written)
    expect(written).toBeGreaterThan(lastFirst)
    expect(first.finished && second.finished).toBe(true)
    // One cursor per board and role on every frame, and the copy cursor keeps its color across both calls.
    for (const frame of frames) {
      const cursors = frame.cursors.map(cursor => `${cursor.board}:${cursor.role}`)
      expect(new Set(cursors).size).toBe(cursors.length)
    }
    expect(new Set(frames.flatMap(frame => frame.cursors.filter(cursor => cursor.role === 'copy').map(cursor => cursor.color))).size).toBe(1)
  })

  it('keeps its cursors while a joined call expects units, reopens a completed drawing, and starts anew once over', () => {
    const time = fakeClock()
    const first = new BuildSession(options(time))
    const stage = first.stage
    const handle = first.board(HOME, { frame: false })
    handle.attach(fakeLink().link)
    handle.onUnits({ units: paragraphs(1), removed: [] })
    time.advance(2000)
    // A call that joined and has written nothing keeps the cursor waiting after the first call completes.
    const waiting = new BuildSession(options(time, { stage }))
    first.complete()
    time.advance(3000)
    expect(first.finished).toBe(true)
    expect(stage.current?.cursors.map(cursor => cursor.opacity)).toEqual([1])
    waiting.complete()
    time.advance(500)
    // A replay that joins while the cursor fades takes the completion back.
    const replay = new BuildSession(options(time, { stage, mode: 'replay' }))
    expect(replay.stage).toBe(stage)
    const replayed = replay.board(HOME, { frame: false })
    replayed.attach(fakeLink().link)
    replayed.onUnits({ units: paragraphs(2, 'r'), removed: [] })
    time.advance(1000)
    expect(stage.current?.cursors.map(cursor => [cursor.role, cursor.opacity])).toEqual([['copy', 1]])
    time.advance(5000)
    expect([replay.finished, stage.finished]).toEqual([true, true])
    // A session offered a stage that is over starts its own.
    const later = new BuildSession(options(time, { stage }))
    expect(later.stage).not.toBe(stage)
    // Reduced motion never joins.
    const still = new BuildSession(options(time, { stage: later.stage, reducedMotion: true }))
    expect([still.stage === later.stage, still.finished]).toEqual([false, true])
    later.stop()
  })

  it('forgets a stopped session\'s units and ends the stage once every session stopped', () => {
    const time = fakeClock()
    const first = new BuildSession(options(time))
    const stage = first.stage
    const a = fakeLink()
    const handle = first.board(HOME, { frame: true })
    handle.attach(a.link)
    handle.onUnits({ units: paragraphs(4), removed: [] })
    const second = new BuildSession(options(time, { stage }))
    const b = fakeLink()
    const other = second.board(HOME, { frame: false })
    other.attach(b.link)
    other.onUnits({ units: paragraphs(2), removed: [] })
    first.complete()
    second.complete()
    time.advance(500)
    second.stop()
    time.advance(16)
    expect(b.link.endBuild).toHaveBeenCalledTimes(1)
    expect(stage.current?.boards[0]?.total).toBe(5)
    expect(stage.finished).toBe(false)
    first.stop()
    expect(stage.finished).toBe(true)
    expect(a.link.endBuild).toHaveBeenCalledTimes(1)
    // A stage over from the start, as without the animation, is never joined.
    const still = new BuildStage(options(time, { reducedMotion: true }))
    expect(new BuildSession(options(time, { stage: still })).stage).not.toBe(still)
  })

  it('draws a board taken over by a renamed canvas board on the board it took over, in every session', () => {
    const time = fakeClock()
    const first = new BuildSession(options(time))
    const stage = first.stage
    first.board({ ...HOME, id: 'main' }, { frame: true })
    stage.rename('main', 'home', 'Home page', 1440)
    stage.rename('main', 'main', 'Main', 1280)
    expect([stage.board('home'), stage.board('main'), stage.board('other')]).toEqual(['main', 'main', 'other'])
    const second = new BuildSession(options(time, { stage }))
    expect(second.board(HOME, { frame: false }).board).toBe('main')
    time.advance(100)
    expect(stage.current?.boards.map(board => [board.id, board.name])).toEqual([['main', 'Main']])
    expect(second.drawn('elsewhere')).toBe(true)
    stage.stop()
    stage.stop()
    expect([first.finished, second.finished]).toEqual([true, true])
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
