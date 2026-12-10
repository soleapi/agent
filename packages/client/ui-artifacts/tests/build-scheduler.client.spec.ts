/** The build scheduler plans and plays the cursors' drawing deterministically from the times it is given. */
import { describe, expect, it } from 'vitest'
import { badgeFits, BuildScheduler, dragEase, hash01, type BuildFrame, type SchedulerOptions } from '../src/client/build/scheduler.ts'
import { BUILD_PALETTE } from '../src/client/build/settings.ts'
import { BOARD_UNIT, type BuildUnit, type UnitKind } from '../src/client/build/units.ts'

const OPTIONS: SchedulerOptions = {
  palette: BUILD_PALETTE, reducedMotion: false, speed: 1.4, catchUpLimit: 1.5, lagSeconds: 60, finishSeconds: 15, cursorLimit: 6,
}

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

  it('starts the units of different cursors at different times', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [unit('0:h1', 'heading', 0, 0, 400, 60, 10), unit('1:img', 'image', 500, 0, 200, 200), unit('2:table', 'table', 0, 300, 800, 300)], [], 0, 0.6)
    const departs = ['0:h1', '1:img', '2:table'].map(id => scheduler.timeline('home', id)!.depart)
    expect(new Set(departs).size).toBe(3)
    for (const depart of departs) expect(depart).toBeLessThanOrEqual(0.3)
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
    const { scheduler, run } = harness({ cursorLimit: 1 })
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

  it('keeps the normal pace while it streams and after, and ends a large call about the finish time after its last units', () => {
    const { scheduler, state, frames, run } = harness()
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.board(PHONE, 0, true, 0.6)
    const kinds: readonly UnitKind[] = ['section', 'paragraph', 'image', 'figure']
    const page = (board: string, index: number): BuildUnit =>
      unit(`${String(index)}:div`, kinds[Math.floor(index / 2) % 4]!, 0, index * 120, board === 'home' ? 800 : 360, 100, 40)
    // 150 units across the two boards stream in during the first second; the call completes at 2 s.
    let arrived = 0
    for (let index = 0; index < 150; index++) {
      const board = index % 2 === 0 ? 'home' : 'phone'
      state.at = Math.floor(index / 150 * 1000)
      scheduler.units(board, [page(board, index)], [], state.at, 0.6)
      arrived = scheduler.frame(state.at).time
    }
    run(2000 - state.at)
    scheduler.complete(state.at)
    while (!scheduler.frame(state.at).done) run(16)
    // Every role on both boards had helpers, and the last reveal ended near the deadline, 15 s after the last units.
    const status = scheduler.frame(state.at).status
    expect(new Set(status.map(item => `${item.board}:${item.role}`)).size).toBe(8)
    expect(status.length).toBeGreaterThan(8)
    const end = Math.max(...frames.flatMap(frame => frame.units.map(() => frame.time)))
    expect(end - arrived).toBeGreaterThan(15 * 0.75)
    expect(end - arrived).toBeLessThan(15 + 1)
    // Every frame advanced the drawing at the normal pace.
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
    expect(scheduler.unit('home', '49:p')!.phase).toBe('waiting')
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

describe('helpers', () => {
  /** `count` paragraphs in a column, 40 px apart, whose ids start with `prefix`. */
  const column = (count: number, prefix = ''): BuildUnit[] =>
    Array.from({ length: count }, (_value, index) => unit(`${prefix}${String(index)}:p`, 'paragraph', 0, index * 40, 600, 30, 40))
  const ranks = (frame: BuildFrame): number[] => frame.status.map(item => item.rank)
  const lastDone = (scheduler: BuildScheduler, units: readonly BuildUnit[]): number =>
    Math.max(...units.map(item => scheduler.timeline('home', item.id)!.done))

  /** Animation seconds one cursor alone spends on the units: until it departs for one more unit after them. */
  function workAlone(units: readonly BuildUnit[]): number {
    const { scheduler } = harness({ cursorLimit: 1 })
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [...units, unit('next:p', 'paragraph', 0, units.length * 40, 600, 30, 40)], [], 0, 0.6)
    return scheduler.timeline('home', 'next:p')!.depart - scheduler.timeline('home', units[0]!.id)!.depart
  }

  it('gives a long queue as many cursors as its work needs to end by the deadline, which they end it near', () => {
    const units = column(100)
    // A finish time of 1/3.5 of the work one cursor does: four cursors.
    const finishSeconds = workAlone(units) / 3.5
    const { scheduler, run } = harness({ finishSeconds })
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', units, [], 0, 0.6)
    expect(run(16).status.map(item => [item.role, item.rank])).toEqual([['copy', 1], ['copy', 2], ['copy', 3], ['copy', 4]])
    expect(lastDone(scheduler, units)).toBeGreaterThan(finishSeconds * 0.75)
    expect(lastDone(scheduler, units)).toBeLessThan(finishSeconds + 1)
  })

  it('keeps one cursor for a queue that ends before the deadline, at the pace it has alone', () => {
    const units = column(5)
    const alone = harness({ cursorLimit: 1 })
    const { scheduler, run } = harness()
    for (const each of [alone.scheduler, scheduler]) {
      each.board(HOME, 0, false, 0.6)
      each.units('home', units, [], 0, 0.6)
    }
    expect(ranks(run(16))).toEqual([1])
    for (const item of units) expect(scheduler.timeline('home', item.id)).toEqual(alone.scheduler.timeline('home', item.id))
    expect(lastDone(scheduler, units)).toBeLessThan(15 / 2)
  })

  it('caps the cursors at the limit, also once the deadline passed, and the pace then catches up with the backlog', () => {
    const { scheduler, state, run } = harness({ cursorLimit: 2, finishSeconds: 5, lagSeconds: 10 })
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', column(150), [], 0, 0.6)
    expect(ranks(scheduler.frame(0))).toEqual([1, 2])
    const t0 = run(8000).time
    expect(t0).toBeGreaterThan(5)
    // Past the deadline, a moved waiting unit leaves the role at the limit.
    scheduler.units('home', [unit('140:p', 'paragraph', 0, 140 * 40 + 5, 600, 30, 40)], [], state.at, 0.6)
    expect(ranks(scheduler.frame(state.at))).toEqual([1, 2])
    const t1 = run(1000).time
    expect(t1 - t0).toBeGreaterThan(1.4 * 1.3)
    expect(t1 - t0).toBeLessThanOrEqual(1.4 * 1.5 * 1.02)
  })

  it('keeps its cursors between arrivals, also when a waiting unit moves, each on screen for one stretch', () => {
    const { scheduler, state, frames, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', column(60), [], 0, 0.6)
    const team = ranks(scheduler.frame(0))
    expect(team.length).toBeGreaterThan(1)
    run(4000)
    scheduler.units('home', [unit('50:p', 'paragraph', 0, 50 * 40 + 5, 600, 30, 40)], [], state.at, 0.6)
    expect(ranks(scheduler.frame(state.at))).toEqual(team)
    scheduler.complete(state.at)
    while (!scheduler.frame(state.at).done) run(16)
    for (const rank of team) {
      const shown = frames.map(frame => frame.cursors.some(cursor => cursor.rank === rank))
      expect(shown.slice(shown.indexOf(true), shown.lastIndexOf(true) + 1).every(Boolean)).toBe(true)
    }
  })

  it('moves the deadline with each arrival and gives the role cursors for the work then left', () => {
    const { scheduler, state, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', column(8), [], 0, 0.6)
    expect(ranks(scheduler.frame(0))).toEqual([1])
    const arrival = run(3000).time
    const later = column(50, 'b')
    scheduler.units('home', later, [], state.at, 0.6)
    expect(ranks(scheduler.frame(state.at)).length).toBeGreaterThan(2)
    expect(ranks(scheduler.frame(state.at)).length).toBeLessThan(6)
    expect(lastDone(scheduler, later) - arrival).toBeGreaterThan(15 * 0.6)
    expect(lastDone(scheduler, later) - arrival).toBeLessThan(15 + 1)
  })

  it('counts the waiting units of later groups, and draws each group after the earlier ones', () => {
    const { scheduler } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    const earlier = column(4)
    scheduler.units('home', earlier, [], 0, 0.6)
    expect(ranks(scheduler.frame(0))).toEqual([1])
    const later = column(80, 'b')
    scheduler.units('home', later, [], 0, 0.6, 1)
    expect(ranks(scheduler.frame(0)).length).toBeGreaterThan(2)
    for (const item of later) expect(scheduler.timeline('home', item.id)!.depart).toBeGreaterThanOrEqual(lastDone(scheduler, earlier))
  })

  it('numbers helpers after the lead in free colors, fades each in near its first unit and out after its last, and lets it come back', () => {
    const { scheduler, state, frames, run } = harness()
    scheduler.board(HOME, 0, false, 0.6)
    scheduler.units('home', [...column(60), unit('60:img', 'image', 0, 2400, 200, 200)], [], 0, 0.6)
    const team = scheduler.frame(0).status
    const copy = team.filter(item => item.role === 'copy').map(item => item.rank)
    expect(copy.length).toBeGreaterThan(2)
    expect(team.map(item => `${item.role} ${String(item.rank)}`)).toEqual([...copy.map(rank => `copy ${String(rank)}`), 'visual 1'])
    expect(copy).toEqual(copy.map((_rank, index) => index + 1))
    // Leads take colors as their roles' units arrive, helpers the next free ones.
    expect(team.map(item => item.color)).toEqual([0, ...copy.slice(1), 1].map(index => BUILD_PALETTE[index]))
    run(2000)
    const entering = frames.find(frame => frame.cursors.some(cursor => cursor.rank === 2))!.cursors.find(cursor => cursor.rank === 2)!
    expect(entering.opacity).toBeLessThan(1)
    const first = frames.flatMap(frame => frame.units).find(view => view.color === entering.color)!
    expect(entering.x - first.rect.x).toBeCloseTo(-130 / 0.6, 6)
    expect(entering.y - first.rect.y).toBeCloseTo(-90 / 0.6, 6)
    // Still streaming: the helpers fade out once their units are drawn, and the leads stay.
    run(40_000)
    expect(run(16).cursors.map(cursor => `${cursor.role} ${String(cursor.rank)} ${String(cursor.opacity)}`)).toEqual(['copy 1 1', 'visual 1 1'])
    // Another board's lead takes the first free color, so the helper coming back takes another.
    scheduler.board(PHONE, state.at, false, 0.6)
    scheduler.units('phone', [unit('0:p', 'paragraph', 0, 0, 300, 30, 10)], [], state.at, 0.6)
    expect(scheduler.frame(state.at).status.at(-1)!.color).toBe(BUILD_PALETTE[2])
    scheduler.units('home', column(60, 'b'), [], state.at, 0.6)
    const back = run(2000).cursors
    expect(back.filter(cursor => cursor.board === 'home' && cursor.role === 'copy').map(cursor => cursor.rank)).toEqual(copy)
    expect(new Set(back.map(cursor => cursor.color)).size).toBe(back.length)
  })
})

describe('reduced motion', () => {
  it('shows no cursors and reveals every unit at once', () => {
    const { scheduler, run } = harness({ reducedMotion: true })
    scheduler.board(HOME, 0, true, 0.6)
    scheduler.units('home', PAGE.slice(0, 3), [], 0, 0.6)
    const frame = run(16)
    expect(frame.cursors).toEqual([])
    expect(frame.units).toEqual([])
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
