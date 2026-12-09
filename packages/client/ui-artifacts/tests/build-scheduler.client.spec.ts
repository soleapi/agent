/** The build scheduler plans and plays the cursors' drawing deterministically from the times it is given. */
import { describe, expect, it } from 'vitest'
import { badgeFits, BuildScheduler, dragEase, hash01, type BuildFrame, type SchedulerOptions } from '../src/client/build/scheduler.ts'
import { BUILD_PALETTE } from '../src/client/build/settings.ts'
import { BOARD_UNIT, type BuildUnit, type UnitKind } from '../src/client/build/units.ts'

const OPTIONS: SchedulerOptions = { palette: BUILD_PALETTE, reducedMotion: false, speed: 1.4, catchUpLimit: 1.5, lagSeconds: 60 }

function unit(id: string, kind: UnitKind, x: number, y: number, width: number, height: number, text = 0, section?: string): BuildUnit {
  return { id, kind, x, y, width, height, text, digest: '00000000', ...section === undefined ? {} : { section } }
}

const HOME = { id: 'home', name: 'Home', width: 1280, height: 800 }
const PHONE = { id: 'phone', name: 'Phone', width: 390, height: 844 }

/** A landing page's first units in document order. */
const PAGE: readonly BuildUnit[] = [
  unit('0:nav', 'section', 0, 0, 1280, 72, 0, 'Top'),
  unit('0.0:strong', 'text', 40, 20, 120, 32, 8, 'Top'),
  unit('0.1:button', 'button', 1136, 16, 104, 40, 8, 'Top'),
  unit('1:section', 'section', 0, 72, 1280, 620, 0, 'Hero'),
  unit('1.0:h1', 'heading', 80, 168, 600, 84, 37, 'Hero'),
  unit('1.1:p', 'paragraph', 80, 360, 520, 64, 120, 'Hero'),
  unit('1.2:a', 'button', 80, 456, 190, 54, 16, 'Hero'),
  unit('2.0:table', 'table', 80, 800, 1120, 320, 0, 'Price'),
  unit('2.0.0:tr', 'row', 80, 800, 1120, 64, 30, 'Price'),
  unit('2.1:div', 'bar', 748, 1752, 360, 14),
  unit('2.2:div', 'bar', 150, 2192, 30, 98),
]

/** A scheduler with clock helpers: `at` the current fake time, `run` frames 16 ms apart. */
function harness(options: Partial<SchedulerOptions> = {}) {
  const scheduler = new BuildScheduler({ ...OPTIONS, ...options })
  const state = { at: 0 }
  const frames: BuildFrame[] = []
  const run = (ms: number): BuildFrame => {
    const end = state.at + ms
    let frame: BuildFrame | undefined
    while (frame === undefined || state.at < end) {
      state.at += 16
      frame = scheduler.frame(state.at)
      frames.push(frame)
    }
    return frame
  }
  return { scheduler, state, frames, run }
}

describe('easing', () => {
  it('eases the drag from 0 to 1 with a small overshoot near the end', () => {
    expect(dragEase(0)).toBe(0)
    expect(dragEase(1)).toBeCloseTo(1, 10)
    expect(dragEase(-1)).toBe(0)
    const samples = Array.from({ length: 101 }, (_value, index) => dragEase(index / 100))
    const peak = Math.max(...samples)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThan(1.04)
    expect(samples.slice(0, 60).every((value, index) => index === 0 || value >= samples[index - 1]!)).toBe(true)
  })

  it('hashes text to a stable number from 0 to 1', () => {
    expect(hash01('home/0:nav')).toBe(hash01('home/0:nav'))
    expect(hash01('a')).not.toBe(hash01('b'))
    for (const text of ['', 'a', 'home/1.0:h1']) expect(hash01(text)).toBeGreaterThanOrEqual(0)
    for (const text of ['', 'a', 'home/1.0:h1']) expect(hash01(text)).toBeLessThan(1)
  })

  it('fits a badge on boxes at least 90 by 18 screen pixels', () => {
    expect(badgeFits({ width: 150, height: 30 }, 0.6)).toBe(true)
    expect(badgeFits({ width: 140, height: 30 }, 0.6)).toBe(false)
    expect(badgeFits({ width: 150, height: 29 }, 0.6)).toBe(false)
  })
})

describe('planning', () => {
  it('gives the same frames for the same calls', () => {
    const play = () => {
      const { scheduler, run } = harness()
      scheduler.board(HOME, 0, true, 0.6)
      scheduler.units('home', PAGE, [], 0, 0.6)
      const out: BuildFrame[] = []
      for (let step = 0; step < 40; step++) out.push(run(100))
      return out
    }
    expect(play()).toEqual(play())
  })

  it('keeps flights, drags, and reveals within their ranges, and rests between units', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.units('home', PAGE, [], 0, 0.6)
    let previousByRole = new Map<string, number>()
    for (const item of [{ id: BOARD_UNIT, kind: 'board', text: 0 }, ...PAGE]) {
      const times = scheduler.timeline('home', item.id)!
      expect(times.press - times.depart).toBeGreaterThanOrEqual(0.22 - 1e-9)
      expect(times.press - times.depart).toBeLessThanOrEqual(0.75 + 1e-9)
      expect(times.release - times.press).toBeGreaterThanOrEqual(0.26 - 1e-9)
      expect(times.release - times.press).toBeLessThanOrEqual(0.7 + 1e-9)
      const reveal = times.done - times.release
      if (item.text > 0) expect(reveal).toBeCloseTo(Math.min(0.8, Math.max(0.25, 0.2 + item.text * 0.014)), 9)
      else expect(reveal).toBeCloseTo(0.32, 9)
      previousByRole = new Map(previousByRole)
    }
    // A cursor departs for its next unit 0.06 to 0.18 s after releasing the one before.
    const heading = scheduler.timeline('home', '1.0:h1')!
    const paragraph = scheduler.timeline('home', '1.1:p')!
    expect(paragraph.depart - heading.release).toBeGreaterThanOrEqual(0.06)
    expect(paragraph.depart - heading.release).toBeLessThanOrEqual(0.18)
    expect(scheduler.timeline('home', 'missing')).toBeUndefined()
  })

  it('times flights and drags by the distances on screen', () => {
    const near = harness()
    near.scheduler.board(HOME, 0, false, 0.05)
    near.scheduler.units('home', [unit('a:div', 'image', 0, 0, 100, 100), unit('b:div', 'image', 3000, 3000, 2000, 2000)], [], 0, 0.05)
    const far = harness()
    far.scheduler.board(HOME, 0, false, 1)
    far.scheduler.units('home', [unit('a:div', 'image', 0, 0, 100, 100), unit('b:div', 'image', 3000, 3000, 2000, 2000)], [], 0, 1)
    const small = near.scheduler.timeline('home', 'b:div')!
    const large = far.scheduler.timeline('home', 'b:div')!
    expect(large.press - large.depart).toBeCloseTo(0.75, 9)
    expect(large.release - large.press).toBeCloseTo(0.7, 9)
    expect(small.press - small.depart).toBeLessThan(0.75)
    expect(small.release - small.press).toBeLessThan(0.7)
  })

  it('starts the units of different cursors at different times, up to 0.3 s after the skeleton shows', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:img', 'image', 500, 0, 200, 200), unit('2:table', 'table', 0, 300, 800, 300)], [], 0, 0.6)
    const departs = ['0:h1', '1:img', '2:table'].map(id => scheduler.timeline('home', id)!.depart)
    expect(new Set(departs).size).toBe(3)
    // The skeleton shows at once and holds for 0.3 s.
    for (const depart of departs) expect(depart).toBeGreaterThanOrEqual(0.3)
    for (const depart of departs) expect(depart).toBeLessThanOrEqual(0.6)
  })
})

describe('playing', () => {
  it('drags the box with the cursor, which shows pressed, then reveals the content and drifts away', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 100, 100, 600, 80, 20, 'Hero')], [], 0, 0.6)
    const times = scheduler.timeline('home', '0:h1')!
    let drawing = 0
    let pressedSeen = false
    while (scheduler.unit('home', '0:h1')?.released !== true) {
      const frame = run(16)
      const view = frame.units.find(item => item.id === '0:h1')
      if (view?.phase !== 'drawing') continue
      drawing += 1
      const [cursor] = frame.cursors
      expect(cursor!.x).toBeCloseTo(view.rect.x + view.rect.width, 6)
      expect(cursor!.y).toBeCloseTo(view.rect.y + view.rect.height, 6)
      if (cursor!.scale < 0.9) pressedSeen = true
      const badge = frame.badges.find(item => item.id === '0:h1')!
      const size = { width: Math.round(view.rect.width), height: Math.round(view.rect.height) }
      expect(badge).toMatchObject({ opacity: 1, ...size, color: cursor!.color, unit: { width: 600, height: 80 } })
    }
    expect(drawing).toBeGreaterThan(5)
    expect(pressedSeen).toBe(true)
    expect(scheduler.unit('home', '0:h1')!.phase).toBe('revealing')
    expect(run(16).time).toBeGreaterThan(times.release)
    const later = run(400)
    const [cursor] = later.cursors
    expect(cursor!.offsetX).toBeGreaterThan(10)
    expect(cursor!.offsetY).toBeGreaterThan(8)
    expect(cursor!.scale).toBe(1)
    expect(later.badges).toEqual([])
    expect(scheduler.unit('home', '0:h1')).toMatchObject({ phase: 'shown', reveal: 1, released: true })
  })

  it('fades the released box with its badge over 0.35 s', () => {
    const { scheduler, frames, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 100, 100, 600, 80, 60, 'Hero')], [], 0, 0.6)
    const { release } = scheduler.timeline('home', '0:h1')!
    run(3000)
    const boxes = frames.flatMap(frame => frame.units.filter(item => item.id === '0:h1').map(item => ({ time: frame.time, ...item })))
    expect(boxes.filter(box => box.phase === 'drawing').every(box => box.opacity === 1)).toBe(true)
    const after = boxes.filter(box => box.phase === 'revealing')
    expect(after.length).toBeGreaterThan(0)
    for (const box of after) {
      expect(box.opacity).toBeCloseTo(Math.max(0, 1 - (box.time - release) / 0.35), 6)
      expect(box.rect).toEqual({ x: 100, y: 100, width: 600, height: 80 })
    }
  })

  it('leaves for the next unit from where the idle cursor drifted to, without a jump', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 100, 100, 600, 80, 20)], [], 0, 0.6)
    run(3000)
    const idle = run(16).cursors[0]!
    expect(idle.offsetX).toBeGreaterThan(10)
    scheduler.units('home', [unit('1:h2', 'heading', 100, 400, 600, 80, 20)], [], 3032, 0.6)
    const { depart } = scheduler.timeline('home', '1:h2')!
    const screen = (cursor: typeof idle) => ({ x: cursor.x * 0.6 + cursor.offsetX, y: cursor.y * 0.6 + cursor.offsetY })
    let last = screen(idle)
    let frame = run(16)
    while (frame.time < depart) {
      last = screen(frame.cursors[0]!)
      frame = run(16)
    }
    // The eased flight starts slowly from the drifted point, far less than the 18 px drift away.
    const first = screen(frame.cursors[0]!)
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeLessThan(3)
  })

  it('reports each release once with the reveal\'s real duration', () => {
    const { scheduler, frames, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 100, 100, 600, 80, 20)], [], 0, 0.6)
    run(3000)
    const reveals = frames.flatMap(frame => frame.reveals)
    expect(reveals).toHaveLength(1)
    const times = scheduler.timeline('home', '0:h1')!
    expect(reveals[0]).toMatchObject({ board: 'home', id: '0:h1' })
    expect(reveals[0]!.ms).toBeGreaterThan(0)
    expect(reveals[0]!.ms).toBeLessThanOrEqual(Math.round((times.done - times.release) / 1.4 * 1000))
  })

  it('drags a thin horizontal bar at full height and a vertical bar up from its bottom', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:div', 'bar', 100, 100, 400, 14), unit('1:div', 'meter', 600, 100, 30, 200)], [], 0, 0.6)
    let wide = 0
    let tall = 0
    for (let step = 0; step < 300; step++) {
      const frame = run(16)
      for (const view of frame.units) {
        if (view.phase !== 'drawing') continue
        if (view.id === '0:div') { expect(view.rect).toMatchObject({ y: 100, height: 14 }); wide += 1 }
        if (view.id === '1:div') { expect(view.rect.y + view.rect.height).toBeCloseTo(300, 6); tall += 1 }
      }
    }
    expect(wide).toBeGreaterThan(0)
    expect(tall).toBeGreaterThan(0)
  })

  it('gives every board its own team with a cursor per role that has work, in unique colors', () => {
    const { scheduler, state, run } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.units('home', PAGE, [], 0, 0.6)
    run(500)
    scheduler.board(PHONE, state.at, true, 0.6)
    scheduler.units('phone', [unit('0:h1', 'heading', 20, 90, 340, 112, 20), unit('1:p', 'paragraph', 20, 220, 340, 80, 60)], [], state.at, 0.6)
    const frame = run(1500)
    const teams = frame.status.map(item => `${item.board}:${item.role}`)
    expect(teams).toEqual(['home:layout', 'home:copy', 'home:visual', 'home:data', 'phone:layout', 'phone:copy'])
    expect(new Set(frame.status.map(item => item.color)).size).toBe(6)
    expect(frame.status.map(item => item.color)).toEqual(BUILD_PALETTE.slice(0, 6))
    expect(frame.cursors.every(cursor => cursor.boardName === (cursor.board === 'home' ? 'Home' : 'Phone'))).toBe(true)
    const phone = frame.boards.find(board => board.id === 'phone')!
    expect(phone.avatars.map(avatar => avatar.role).every(role => role === 'layout' || role === 'copy')).toBe(true)
    expect(frame.boards.find(board => board.id === 'home')!.avatars.length).toBeGreaterThan(0)
    // The second board's team starts when its units arrive, not with the first board's.
    const phoneFrame = scheduler.timeline('phone', BOARD_UNIT)!
    expect(phoneFrame.depart).toBeGreaterThanOrEqual(scheduler.timeline('home', BOARD_UNIT)!.depart + 0.5)
  })

  it('describes each cursor\'s status from waiting to done', () => {
    const { scheduler, state, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10, 'Hero'), unit('1:p', 'paragraph', 0, 80, 400, 60, 10)], [], 0, 0.6)
    expect(scheduler.frame(0).status[0]!.status).toEqual({ state: 'waiting', count: 0 })
    const busy = run(500)
    expect(busy.status[0]!.status).toEqual({ state: 'drawing', count: 0, kind: 'heading', section: 'Hero' })
    const idle = run(3000)
    expect(idle.status[0]!.status).toEqual({ state: 'between', count: 2 })
    expect(idle.boards[0]).toMatchObject({ drawn: 2, total: 2, avatars: [] })
    scheduler.units('home', [unit('2:p', 'paragraph', 0, 160, 400, 60, 10)], [], state.at, 0.6)
    const resumed = run(300)
    expect(resumed.status[0]!.status).toEqual({ state: 'drawing', count: 2, kind: 'paragraph' })
    scheduler.complete(state.at)
    const end = run(3000)
    expect(end.status[0]!.status).toEqual({ state: 'done', count: 3 })
    expect(end.done).toBe(true)
    expect(end.cursors).toEqual([])
  })

  it('keeps waiting cursors on screen while the call streams and fades them once it completes', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10)], [], 0, 0.6)
    expect(run(5000).cursors).toHaveLength(1)
    scheduler.complete(5008)
    const fading = run(500)
    expect(fading.cursors[0]!.opacity).toBeLessThan(1)
    expect(run(1000).cursors).toEqual([])
  })
})

describe('changes while streaming', () => {
  it('replans units not yet started when one is removed or moves, and follows a started unit\'s new box', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:p', 'paragraph', 0, 80, 400, 60, 10), unit('2:p', 'paragraph', 0, 160, 400, 60, 10)], [], 0, 0.6)
    const before = scheduler.timeline('home', '2:p')!
    scheduler.units('home', [], ['1:p', 'unknown'], 0, 0.6)
    expect(scheduler.timeline('home', '1:p')).toBeUndefined()
    expect(scheduler.timeline('home', '2:p')!.depart).toBeLessThan(before.depart)
    // A removed id removed again, and units of an unknown board, change nothing.
    scheduler.units('home', [], ['1:p'], 0, 0.6)
    scheduler.units('nowhere', [unit('0:h1', 'heading', 0, 0, 1, 1)], [], 0, 0.6)
    run(500)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 10, 400, 70, 12, 'Moved')], [], 500, 0.6)
    const frame = run(16)
    const view = frame.units.find(item => item.id === '0:h1')
    expect(view === undefined || view.rect.y === 10).toBe(true)
    // A unit whose kind changes to another role keeps its cursor.
    scheduler.units('home', [unit('2:p', 'image', 0, 160, 400, 60)], [], 516, 0.6)
    expect(run(16).status.map(item => item.role)).toEqual(['copy'])
    // Changed text alone leaves the plan as it was.
    const kept = scheduler.timeline('home', '2:p')
    scheduler.units('home', [unit('2:p', 'text', 0, 160, 400, 60, 99)], [], 532, 0.6)
    expect(scheduler.timeline('home', '2:p')).toEqual(kept)
  })

  it('hides a cursor whose units all left the page', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:img', 'image', 0, 80, 400, 60)], [], 0, 0.6)
    scheduler.units('home', [], ['0:h1'], 0, 0.6)
    const frame = run(600)
    expect(frame.cursors.map(cursor => cursor.role)).toEqual(['visual'])
    expect(frame.status.map(item => [item.role, item.status.state])).toEqual([['copy', 'waiting'], ['visual', 'drawing']])
  })

  it('adds each board once and ignores a second completion', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.board({ ...HOME, name: 'Other' }, 0, true, 0.6)
    expect(scheduler.frame(0).boards).toHaveLength(1)
    scheduler.complete(0)
    scheduler.complete(5000)
  })

  it('renames a board in its labels and progress, and ignores an unknown board', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.rename('home', 'Desktop', 1440)
    scheduler.rename('nowhere', 'Nothing', 1)
    const frame = run(500)
    expect(frame.boards.map(board => [board.id, board.name, board.width])).toEqual([['home', 'Desktop', 1440]])
    expect(frame.cursors.map(cursor => cursor.boardName)).toEqual(['Desktop'])
  })

  it('speeds up only past a large backlog, smoothly and at most to the catch-up limit', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    const many = Array.from({ length: 150 }, (_value, index) => unit(`${String(index)}:p`, 'paragraph', 0, index * 40, 600, 30, 40))
    scheduler.units('home', many, [], 0, 0.6)
    const start = scheduler.frame(0).time
    const early = run(1000).time - start
    const t0 = run(8000).time
    const t1 = run(1000).time
    expect(early).toBeGreaterThan(1.4 * 1.05)
    expect(early).toBeLessThan(1.4 * 1.5)
    expect(t1 - t0).toBeGreaterThan(1.4 * 1.4)
    expect(t1 - t0).toBeLessThanOrEqual(1.4 * 1.5 * 1.02)
  })

  it('keeps the normal pace while it streams, once it completes, and after, so a large call takes its natural time', () => {
    const { scheduler, state, frames, run } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.board(PHONE, 0, true, 0.6)
    const kinds: readonly UnitKind[] = ['section', 'paragraph', 'image', 'figure']
    const page = (board: string, index: number): BuildUnit =>
      unit(`${String(index)}:div`, kinds[Math.floor(index / 2) % 4]!, 0, index * 120, board === 'home' ? 800 : 360, 100, 40)
    // 150 units across the two boards stream in during the first second; the call completes at 2 s.
    for (let index = 0; index < 150; index++) {
      const board = index % 2 === 0 ? 'home' : 'phone'
      state.at = Math.floor(index / 150 * 1000)
      scheduler.units(board, [page(board, index)], [], state.at, 0.6)
    }
    run(2000 - state.at)
    scheduler.complete(state.at)
    const completedAt = state.at
    while (!scheduler.frame(state.at).done) run(16)
    expect(new Set(scheduler.frame(state.at).status.map(item => `${item.board}:${item.role}`)).size).toBe(8)
    // Done only after the drawing's natural duration, far beyond the completion.
    expect(state.at).toBeGreaterThan(20_000)
    expect(state.at - completedAt).toBeGreaterThan(15_000)
    // Every frame advanced the drawing at the normal pace: the backlog never exceeded the lag limit.
    const steps = frames.slice(1).map((frame, index) => frame.time - frames[index]!.time)
    for (const step of steps) expect(step).toBeCloseTo(0.016 * 1.4, 9)
  })

  it('advances at most 0.1 s per frame when frames come late, so the drawing never jumps to its end', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', Array.from({ length: 50 }, (_value, index) => unit(`${String(index)}:p`, 'paragraph', 0, index * 40, 600, 30, 40)), [], 0, 0.6)
    scheduler.complete(0)
    scheduler.frame(100)
    // Two frames: at most 0.2 s of real time at the pace, which has barely started to rise.
    expect(scheduler.frame(2500).time).toBeLessThan(0.2 * 1.4 * 1.1)
    expect(scheduler.unit('home', '49:p')!.phase).toBe('placeholder')
  })
})

describe('groups', () => {
  it('draws a later group on a board after every unit of the earlier groups there, with the same cursors', () => {
    const { scheduler, state, frames, run } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.board(PHONE, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:img', 'image', 0, 100, 200, 200), unit('2:p', 'paragraph', 0, 400, 400, 60, 30)], [], 0, 0.6)
    run(300)
    // A later call's units on the same board, and on another board, arrive while the first group draws.
    scheduler.units('home', [unit('9:p', 'paragraph', 0, 500, 400, 60, 10), unit('9:img', 'image', 0, 600, 100, 100)], [], state.at, 0.6, 1)
    scheduler.units('phone', [unit('0:h1', 'heading', 0, 0, 300, 60, 10)], [], state.at, 0.6, 1)
    const earlier = ['0:h1', '1:img', '2:p', BOARD_UNIT].map(id => scheduler.timeline('home', id)!.done)
    for (const id of ['9:p', '9:img']) expect(scheduler.timeline('home', id)!.depart).toBeGreaterThanOrEqual(Math.max(...earlier))
    // Another board does not wait for this board's earlier group.
    expect(scheduler.timeline('phone', '0:h1')!.depart).toBeLessThan(Math.max(...earlier))
    // A late unit of the earlier group goes before the later group's waiting units, which wait for it too.
    scheduler.units('home', [unit('3:p', 'paragraph', 0, 460, 400, 30, 10)], [], state.at, 0.6, 0)
    const late = scheduler.timeline('home', '3:p')!
    expect(late.depart).toBeLessThan(scheduler.timeline('home', '9:p')!.depart)
    expect(scheduler.timeline('home', '9:p')!.depart).toBeGreaterThanOrEqual(late.done)
    scheduler.complete(state.at)
    run(20_000)
    for (const frame of frames) {
      const cursors = frame.cursors.map(cursor => `${cursor.board}:${cursor.role}`)
      expect(new Set(cursors).size).toBe(cursors.length)
    }
    expect(frames.at(-1)!.done).toBe(true)
  })

  it('takes back a completion whose cursor lost every unit', () => {
    const { scheduler, state, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10)], [], 0, 0.6)
    scheduler.units('home', [], ['0:h1'], 0, 0.6)
    scheduler.complete(0)
    run(2000)
    scheduler.reopen(state.at)
    expect(run(16).cursors).toEqual([])
  })

  it('takes a completion back: cursors stay, and one that faded out fades in again before its next unit', () => {
    const { scheduler, state, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.reopen(0)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:img', 'image', 0, 100, 100, 100)], [], 0, 0.6)
    run(3000)
    scheduler.complete(state.at)
    run(300)
    // Reopened before the fade: the cursors stay.
    scheduler.reopen(state.at)
    expect(run(3000).cursors.map(cursor => cursor.opacity)).toEqual([1, 1])
    scheduler.complete(state.at)
    run(3000)
    scheduler.reopen(state.at)
    expect(run(500).cursors).toEqual([])
    scheduler.units('home', [unit('2:p', 'paragraph', 0, 300, 400, 60, 10)], [], state.at, 0.6, 1)
    const entering = scheduler.timeline('home', '2:p')!
    const seen = [scheduler.frame(state.at).cursors.find(cursor => cursor.role === 'copy')?.opacity ?? 0]
    while (scheduler.frame(state.at).time < entering.depart) seen.push(run(16).cursors.find(cursor => cursor.role === 'copy')?.opacity ?? 0)
    // It fades in over the 0.3 s before it departs, which starts up to 0.3 s after the unit arrived.
    expect(seen[0]).toBeLessThan(1)
    expect(seen.at(-1)).toBeGreaterThan(0.9)
    expect(run(16).cursors.map(cursor => cursor.role)).toEqual(['copy'])
    // Removing the cursor's earlier unit keeps it entering for the same unit.
    scheduler.units('home', [], ['0:h1'], state.at, 0.6)
    expect(run(16).cursors.map(cursor => [cursor.role, cursor.opacity])).toEqual([['copy', 1]])
  })
})

describe('skeleton', () => {
  it('drags out a group\'s structure, shows every placeholder of the group, then draws its content over them', () => {
    const { scheduler, run, frames } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.units('home', PAGE, [], 0, 0.6)
    scheduler.complete(0)
    while (!run(16).done) { /* play to the end */ }
    const content = PAGE.filter(item => !['section', 'panel'].includes(item.kind)).map(item => item.id)
    const structure = [BOARD_UNIT, '0:nav', '1:section']
    // Each content unit's placeholder is reported once; the structure has none.
    const sketched = frames.flatMap(frame => frame.skeletons.map(event => event.id))
    expect([...sketched].sort()).toEqual([...content].sort())
    expect(frames.flatMap(frame => frame.skeletons).every(event => event.board === 'home')).toBe(true)
    const timeline = (id: string) => scheduler.timeline('home', id)!
    const shownAt = (id: string): number => frames.find(frame => frame.skeletons.some(event => event.id === id))!.time
    // Every placeholder shows before any content unit departs, and the structure is drawn before that.
    const firstContent = Math.min(...content.map(id => timeline(id).depart))
    expect(Math.max(...content.map(shownAt))).toBeLessThan(firstContent)
    expect(Math.max(...structure.map(id => timeline(id).done))).toBeLessThanOrEqual(firstContent)
    // A unit inside a box shows its placeholder once that box is released.
    expect(shownAt('1.0:h1')).toBeGreaterThanOrEqual(timeline('1:section').release)
    expect(shownAt('2.1:div')).toBeLessThan(timeline('1:section').release)
  })

  it('shows a placeholder at the unit\'s whole rectangle until its cursor presses', () => {
    const { scheduler, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:p', 'paragraph', 40, 60, 500, 48, 80)], [], 0, 0.6)
    expect(run(16).skeletons).toEqual([{ board: 'home', id: '0:p' }])
    expect(scheduler.unit('home', '0:p')).toEqual({ phase: 'placeholder', rect: { x: 40, y: 60, width: 500, height: 48 }, reveal: 0, released: false })
    expect(run(16).skeletons).toEqual([])
    while (scheduler.unit('home', '0:p')!.phase === 'placeholder') run(16)
    expect(scheduler.unit('home', '0:p')!.phase).toBe('drawing')
  })

  it('shows a later group\'s skeleton once the earlier group is drawn', () => {
    const { scheduler, run, frames } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:p', 'paragraph', 0, 0, 400, 30, 20)], [], 0, 0.6, 0)
    scheduler.units('home', [unit('1:p', 'paragraph', 0, 40, 400, 30, 20)], [], 0, 0.6, 1)
    scheduler.complete(0)
    while (!run(16).done) { /* play to the end */ }
    const shownAt = frames.find(frame => frame.skeletons.some(event => event.id === '1:p'))!.time
    expect(shownAt).toBeGreaterThanOrEqual(scheduler.timeline('home', '0:p')!.done)
  })

  it('keeps a placeholder already shown when the group\'s structure grows', () => {
    const { scheduler, run, state } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0.0:p', 'paragraph', 10, 10, 400, 30, 20)], [], 0, 0.6)
    run(32)
    expect(scheduler.unit('home', '0.0:p')!.phase).toBe('placeholder')
    // A box around the paragraph arrives late; the paragraph's placeholder stays, and its content waits for the box.
    scheduler.units('home', [unit('0:section', 'section', 0, 0, 1280, 400)], [], state.at, 0.6)
    run(16)
    expect(scheduler.unit('home', '0.0:p')!.phase).toBe('placeholder')
    expect(scheduler.timeline('home', '0.0:p')!.depart).toBeGreaterThanOrEqual(scheduler.timeline('home', '0:section')!.done)
  })
})

describe('reduced motion', () => {
  it('shows no cursors and no placeholders, and reveals every unit at once', () => {
    const { scheduler, run } = harness({ reducedMotion: true })
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.units('home', PAGE.slice(0, 3), [], 0, 0.6)
    const frame = run(16)
    expect(frame.cursors).toEqual([])
    expect(frame.units).toEqual([])
    expect(frame.skeletons).toEqual([])
    expect(frame.reveals.map(reveal => [reveal.id, reveal.ms])).toEqual([[BOARD_UNIT, 0], ['0:nav', 0], ['0.0:strong', 0], ['0.1:button', 0]])
    expect(scheduler.unit('home', '0:nav')).toMatchObject({ phase: 'shown', reveal: 1 })
    expect(frame.boards[0]).toMatchObject({ drawn: 4, total: 4, avatars: [] })
    expect(frame.status.map(item => item.status.state)).toEqual(['between', 'between', 'between'])
    expect(frame.done).toBe(false)
    scheduler.complete(16)
    expect(scheduler.frame(32)).toMatchObject({ done: true, reveals: [] })
    expect(scheduler.frame(32).status.map(item => item.status.state)).toEqual(['done', 'done', 'done'])
  })
})

describe('colors', () => {
  it('reuses colors past the palette and frees a faded cursor\'s color', () => {
    const { scheduler, run } = harness({ palette: ['red', 'blue'] })
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 100, 40, 3), unit('1:img', 'image', 0, 50, 100, 40), unit('2:table', 'table', 0, 100, 100, 40)], [], 0, 0.6)
    expect(run(16).status.map(item => item.color)).toEqual(['red', 'blue', 'red'])
    scheduler.complete(16)
    run(4000)
    // A cursor whose units all left fades out with the others.
    scheduler.units('home', [], ['2:table'], 4016, 0.6)
    scheduler.board(PHONE, 4016, false, 0.6)
    scheduler.units('phone', [unit('0:h1', 'heading', 0, 0, 100, 40, 3)], [], 4016, 0.6)
    expect(run(16).status.at(-1)!.color).toBe('red')
  })
})
