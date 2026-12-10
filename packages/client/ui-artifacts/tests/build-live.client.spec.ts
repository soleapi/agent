/** The live calls of a Client, the camera that follows their animation, and the address of a creation's canvas. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, vi } from 'vitest'
import { callAddress, parseArtifactAddress, parseCallAddress } from '../src/client/address.ts'
import { fitView } from '../src/client/BoardCanvas.tsx'
import { BuildCamera, followStep, sameView } from '../src/client/build/camera.ts'
import type { CallText, DraftBoard } from '../src/client/build/draft.ts'
import { createBuildAnimation, LiveBuilds, type CallReport, type LiveBuildsOptions } from '../src/client/build/live.ts'
import type { BoardView, BuildFrame, CursorView, UnitView } from '../src/client/build/scheduler.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import { BOARD_UNIT } from '../src/client/build/units.ts'
import { fakeClock, fakeLink, unit } from './build-fixture.client.ts'

/** A paragraph unit at row `row` of its page. */
function unitAt(id: string, row: number) {
  return unit(id, row * 120)
}

/** What a call wrote, over the empty reading of a creation. */
function text(fields: Partial<CallText> = {}): CallText {
  return {
    toolName: 'artifact_create', title: 'Site', artifact: undefined, written: new Map(), writing: undefined, boards: [],
    filesEnded: false, edits: false, ...fields,
  }
}

function report(callId: string, fields: Partial<CallReport> = {}): CallReport {
  return { callId, sessionId: 's', phase: 'running', written: false, text: text(), ...fields }
}

function registry(options: Partial<LiveBuildsOptions> = {}) {
  const time = fakeClock()
  const store = createSnapshotStore<unknown>(true)
  const openCall = vi.fn()
  const defaults = vi.fn(async () => ({ width: 1280, height: 800, gap: 80 }))
  const builds = new LiveBuilds({
    openCall, settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(store), defaults, clock: time.clock,
    reducedMotion: () => false, palette: BUILD_PALETTE, ...options,
  })
  return { builds, openCall, defaults, store, ...time }
}

function draft(id: string, entry = 'index.html'): DraftBoard {
  return { id, name: id, kind: 'html', entry, width: 1280, height: 800, x: 0, y: 0, text: '<h1>', scriptBuilt: false }
}

describe('build animation setting', () => {
  it('plays unless the user turned it off, and keeps the choice in its store', () => {
    const store = createSnapshotStore<unknown>({})
    const setting = createBuildAnimation(store)
    const listener = vi.fn()
    const stop = setting.subscribe(listener)
    expect(setting.enabled()).toBe(true)
    setting.set(false)
    expect([setting.enabled(), store.getSnapshot(), listener.mock.calls.length]).toEqual([false, false, 1])
    stop()
    setting.set(true)
    expect([setting.enabled(), listener.mock.calls.length]).toEqual([true, 1])
  })
})

describe('live calls', () => {
  it('admits a call only while it runs, opens a creation\'s canvas once, and shows an edit once it names its artifact', () => {
    const { builds, openCall } = registry()
    const changed = vi.fn()
    builds.subscribe(changed)
    builds.report(report('settled', { phase: 'published', published: { id: 'art_a', version: 1 } }))
    expect(builds.call('settled')).toBeUndefined()
    builds.report(report('c1'))
    const call = builds.call('c1')!
    expect([call.callId, call.sessionId, call.phase, call.artifact]).toEqual(['c1', 's', 'running', undefined])
    expect(openCall).toHaveBeenCalledWith(call)
    const version = builds.version()
    builds.report(report('c1'))
    builds.report(report('c1', { text: text({ title: 'Site 2' }) }))
    expect([openCall.mock.calls.length, call.text.title, builds.version()]).toEqual([1, 'Site 2', version])
    builds.report(report('edit', { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) }))
    expect(openCall).toHaveBeenCalledTimes(2)
    expect(openCall).toHaveBeenLastCalledWith(builds.call('edit'))
    expect(builds.call('edit')!.artifact).toBe('art_a')
    expect(changed).toHaveBeenCalled()
    // An edit whose arguments have not named its artifact yet is shown once they do.
    builds.report(report('later', { text: text({ toolName: 'artifact_edit' }) }))
    expect(openCall).toHaveBeenCalledTimes(2)
    builds.report(report('later', { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) }))
    builds.report(report('later', { text: text({ toolName: 'artifact_edit', artifact: 'art_a', title: 'x' }) }))
    expect(openCall).toHaveBeenCalledTimes(3)
    expect(openCall).toHaveBeenLastCalledWith(builds.call('later'))
  })

  it('completes the stream session on publication and stops it on failure, once', () => {
    const { builds } = registry()
    builds.report(report('ok'))
    builds.report(report('bad'))
    const ok = builds.call('ok')!
    const bad = builds.call('bad')!
    const stream = builds.session(ok, 'stream')
    const failing = builds.session(bad, 'stream')
    const complete = vi.spyOn(stream, 'complete')
    const stop = vi.spyOn(failing, 'stop')
    builds.report(report('ok', { phase: 'published', published: { id: 'art_ok', version: 1 } }))
    builds.report(report('bad', { phase: 'failed' }))
    builds.report(report('ok', { phase: 'failed', text: text({ title: 'Later' }) }))
    expect([ok.phase, ok.published, ok.artifact, ok.text.title]).toEqual(['published', { id: 'art_ok', version: 1 }, 'art_ok', 'Later'])
    expect([complete.mock.calls.length, stop.mock.calls.length, bad.phase]).toEqual([1, 1, 'failed'])
    expect(builds.creator('art_ok')).toBe(ok)
    expect(builds.creator('art_other')).toBeUndefined()
  })

  it('completes the stream session once the call\'s arguments are complete, before it publishes', () => {
    const { builds, advance } = registry()
    builds.report(report('c'))
    const call = builds.call('c')!
    const stream = builds.session(call, 'stream')
    const complete = vi.spyOn(stream, 'complete')
    const changed = vi.fn()
    call.subscribe(changed)
    builds.report(report('c', { written: true }))
    expect([call.written, call.phase, complete.mock.calls.length, changed.mock.calls.length]).toEqual([true, 'running', 1, 1])
    builds.report(report('c', { written: true }))
    builds.report(report('c', { phase: 'published', written: true, published: { id: 'art_c', version: 1 } }))
    expect([call.written, changed.mock.calls.length]).toEqual([true, 2])
    // A call that enters with its arguments complete completes its stream as soon as it starts.
    builds.report(report('d', { written: true }))
    const d = builds.call('d')!
    expect(d.written).toBe(true)
    const late = builds.session(d, 'stream')
    const board = late.board({ id: 'b', name: 'B', width: 100, height: 100 }, { frame: false })
    board.attach(fakeLink().link)
    expect(late.waiting('b')).toBe(true)
    advance(2100)
    expect(late.waiting('b')).toBe(false)
  })

  it('releases the held boards of its session\'s calls once their turn ends, before or after the stream starts', () => {
    const { builds, advance } = registry()
    builds.report(report('early'))
    builds.report(report('other', { sessionId: 't' }))
    const early = builds.call('early')!
    const stream = builds.session(early, 'stream')
    const held = stream.board({ id: 'b', name: 'B', width: 100, height: 100 }, { frame: false })
    held.lacking(true)
    held.attach(fakeLink().link)
    builds.report(report('early', { written: true }))
    advance(5000)
    expect(stream.waiting('b')).toBe(true)
    builds.endTurn('s')
    builds.endTurn('s')
    advance(500)
    expect([stream.waiting('b'), early.turnOver, builds.call('other')!.turnOver]).toEqual([false, true, false])
    // A stream that starts after its turn ended waits for no linked file.
    builds.report(report('late'))
    builds.endTurn('s')
    const late = builds.session(builds.call('late')!, 'stream')
    const board = late.board({ id: 'b', name: 'B', width: 100, height: 100 }, { frame: false })
    board.attach(fakeLink().link)
    board.lacking(true)
    builds.report(report('late', { written: true }))
    advance(500)
    expect(late.waiting('b')).toBe(false)
  })

  it('drops a running call whose cards all unmounted once another call of its session and turn enters', () => {
    const { builds, openCall } = registry()
    const unwatch = [builds.watch('broken'), builds.watch('broken')]
    builds.report(report('broken', { turn: 3 }))
    const broken = builds.call('broken')!
    builds.streamBoard(broken, draft('desktop'), true)
    const stream = broken.stream!
    // A card that never watched its call, a published call, and calls of another session or turn are not abandoned.
    builds.report(report('unwatched', { turn: 3 }))
    const done = builds.watch('done')
    builds.report(report('done', { turn: 3 }))
    builds.report(report('done', { phase: 'published', published: { id: 'art_d', version: 1 } }))
    done()
    unwatch[0]!()
    builds.report(report('mounted', { turn: 3 }))
    expect(builds.call('broken')).toBe(broken)
    unwatch[1]!()
    builds.report(report('elsewhere', { sessionId: 't', turn: 3 }))
    builds.report(report('next turn', { turn: 4 }))
    expect(builds.call('broken')).toBe(broken)
    const changed = vi.fn()
    broken.subscribe(changed)
    // The retried request's call takes over.
    builds.report(report('retry', { turn: 3 }))
    const retry = builds.call('retry')!
    expect([builds.call('broken'), stream.finished, changed.mock.calls.length > 0]).toEqual([undefined, true, true])
    expect([retry.turn, retry.supersedes, builds.call('unwatched')!.supersedes]).toEqual([3, ['broken'], []])
    expect(openCall).toHaveBeenLastCalledWith(retry)
    expect([builds.call('done')!.phase, builds.call('unwatched')!.phase]).toEqual(['published', 'running'])
    // A dropped call's later reports, and a card that mounts on it again, change nothing.
    const again = builds.watch('broken')
    builds.report(report('broken', { turn: 3, written: true }))
    builds.report(report('broken', { phase: 'failed' }))
    again()
    expect(builds.call('broken')).toBeUndefined()
  })

  it('drops an abandoned edit with its drawing on the stage it joined, and an abandoned call once its turn ends', () => {
    const { builds } = registry()
    builds.report(report('create', { turn: 1, written: true }))
    const create = builds.call('create')!
    builds.streamBoard(create, draft('main'), true)
    builds.report(report('create', { phase: 'published', written: true, published: { id: 'art_a', version: 1 } }))
    const edit = text({ toolName: 'artifact_edit', artifact: 'art_a' })
    const unwatch = builds.watch('broken')
    builds.report(report('broken', { turn: 1, text: edit }))
    const broken = builds.call('broken')!
    expect(broken.stream!.stage).toBe(create.stream!.stage)
    unwatch()
    builds.report(report('retry', { turn: 1, text: edit }))
    const retry = builds.call('retry')!
    expect([broken.stream!.finished, create.stream!.finished, builds.editOf('art_a'), builds.chain(retry)])
      .toEqual([true, false, retry, [create, retry]])
    // Without a successor, the abandoned call goes when its turn ends; a watched one stays.
    const leave = builds.watch('retry')
    leave()
    builds.watch('other')
    builds.report(report('other', { turn: 1, text: edit }))
    expect(builds.call('retry')).toBeUndefined()
    const last = builds.watch('last')
    builds.report(report('last', { turn: 2 }))
    last()
    builds.endTurn('s')
    expect([builds.call('last'), retry.stream!.finished, builds.call('other')!.turnOver]).toEqual([undefined, true, true])
  })

  it('creates each session once, completes or stops a stream that starts after its call ended, and tells the call when one ends', () => {
    const { builds, advance } = registry()
    builds.report(report('done'))
    builds.report(report('failed'))
    const done = builds.call('done')!
    const failed = builds.call('failed')!
    builds.report(report('done', { phase: 'published', published: { id: 'art_d', version: 1 } }))
    builds.report(report('failed', { phase: 'failed' }))
    const late = builds.session(done, 'stream')
    expect(builds.session(done, 'stream')).toBe(late)
    late.board({ id: 'b', name: 'B', width: 100, height: 100 }, { frame: true })
    advance(4000)
    expect(late.finished).toBe(true)
    expect(builds.session(failed, 'stream').finished).toBe(true)
    const replay = builds.session(done, 'replay')
    expect([builds.session(done, 'replay'), done.replay]).toEqual([replay, replay])
    const changed = vi.fn()
    done.subscribe(changed)
    const registryChanged = vi.fn()
    builds.subscribe(registryChanged)
    expect(done.active()).toBe(replay.stage)
    replay.stop()
    expect(changed).toHaveBeenCalled()
    expect(registryChanged).toHaveBeenCalled()
    expect(done.active()).toBeUndefined()
  })

  it('follows the stage of its playing session, and of its stream until a view decided its replay', () => {
    const { builds, advance } = registry()
    builds.report(report('c'))
    const call = builds.call('c')!
    expect(call.active()).toBeUndefined()
    const stream = builds.session(call, 'stream')
    const replay = builds.session(call, 'replay')
    // A call's replay draws on the stage of its stream.
    expect(replay.stage).toBe(stream.stage)
    expect(call.active()).toBe(stream.stage)
    stream.stop()
    expect(call.active()).toBe(replay.stage)
    replay.stop()
    expect(call.active()).toBeUndefined()
    // A published call whose stream finished keeps following its stage until its replay is decided.
    builds.report(report('d'))
    builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: 'art_d' }) }))
    const d = builds.call('d')!
    builds.streamBoard(d, draft('x'), true)
    builds.report(report('d', { phase: 'published', published: { id: 'art_d', version: 1 } }))
    builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: 'art_d', title: 'Edit' }) }))
    const e = builds.call('e')!
    expect(e.stream!.stage).toBe(d.stream!.stage)
    while (!d.stream!.finished) advance(100)
    expect(d.active()).toBe(d.stream!.stage)
    d.replayed = true
    expect(d.active()).toBeUndefined()
    const listener = vi.fn()
    const stop = call.subscribe(listener)
    stop()
    call.changed()
    expect(listener).not.toHaveBeenCalled()
    expect(call.zoom()).toBe(1)
  })

  it('finds the newest edit of an artifact worth showing', () => {
    const { builds } = registry()
    const edit = (callId: string) => report(callId, { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) })
    builds.report(report('create', { text: text() }))
    builds.report(edit('old'))
    builds.report(edit('new'))
    builds.report(report('elsewhere', { text: text({ toolName: 'artifact_edit', artifact: 'art_b' }) }))
    expect(builds.editOf('art_a')?.callId).toBe('new')
    builds.report(edit('broken'))
    builds.report({ ...edit('broken'), phase: 'failed' })
    expect(builds.editOf('art_a')?.callId).toBe('new')
    builds.report({ ...edit('new'), phase: 'published', published: { id: 'art_a', version: 3 } })
    expect(builds.editOf('art_a')?.callId).toBe('new')
    const call = builds.call('new')!
    call.replayed = true
    const replay = builds.session(call, 'replay')
    expect(builds.editOf('art_a')?.callId).toBe('new')
    replay.stop()
    expect(builds.editOf('art_a')?.callId).toBe('old')
    builds.report({ ...edit('old'), phase: 'failed' })
    expect(builds.editOf('art_a')).toBeUndefined()
  })

  it('gives each draft board one part in the stream, and lets a named board take over the default board of its entry', () => {
    const { builds, advance } = registry()
    builds.report(report('c'))
    const call = builds.call('c')!
    const main = builds.streamBoard(call, draft('main'), true)
    expect(builds.streamBoard(call, draft('main'), true)).toBe(main)
    call.text = text({ boards: [{ id: 'desktop', entry: 'index.html' }, { id: 'phone', entry: 'index.html' }] })
    const desktop = builds.streamBoard(call, { ...draft('desktop'), name: 'Desktop', width: 1440 }, true)
    expect(desktop).toBe(main)
    expect(desktop.board).toBe('main')
    // The cursors and progress of the board taken over carry the named board's name and width.
    advance(50)
    expect(call.stream!.current!.boards.map(board => [board.id, board.name, board.width])).toEqual([['main', 'Desktop', 1440]])
    const phone = builds.streamBoard(call, draft('phone'), true)
    expect(phone.board).toBe('phone')
    expect([...call.streamBoards.keys()]).toEqual(['desktop', 'phone'])
    // A later call's draft of the named board draws on the board it took over.
    builds.report(report('c', { phase: 'published', published: { id: 'art_c', version: 1 } }))
    builds.report(report('edit', { text: text({ toolName: 'artifact_edit', artifact: 'art_c' }) }))
    expect(builds.streamBoard(builds.call('edit')!, draft('desktop'), false).board).toBe('main')
    // Every board an edit drafts keeps a part of its own where boards share one entry.
    const shared = builds.call('edit')!
    expect(builds.streamBoard(shared, draft('phone'), false).board).toBe('phone')
    expect([...shared.streamBoards.keys()]).toEqual(['desktop', 'phone'])
  })

  it('lets a later call of the artifact join the drawing, so one team draws both calls in arrival order', () => {
    const { builds, advance } = registry()
    builds.report(report('a'))
    const a = builds.call('a')!
    const first = fakeLink()
    const handleA = builds.streamBoard(a, draft('home'), true).handle
    handleA.attach(first.link)
    handleA.onUnits({ units: Array.from({ length: 8 }, (_value, index) => unitAt(`${String(index)}:p`, index)), removed: [] })
    const stage = a.stream!.stage
    const frames: BuildFrame[] = []
    stage.subscribe((frame) => { if (frame !== undefined) frames.push(frame) })
    advance(500)
    builds.report(report('a', { phase: 'published', published: { id: 'art_a', version: 1 } }))
    // An edit joins once its arguments name the artifact, even before it drafts anything.
    builds.report(report('b', { text: text({ toolName: 'artifact_edit' }) }))
    const b = builds.call('b')!
    expect(b.stream).toBeUndefined()
    expect(builds.chain(b)).toEqual([b])
    builds.report(report('b', { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) }))
    expect(b.stream!.stage).toBe(stage)
    expect(builds.chain(b)).toEqual([a, b])
    expect(builds.chain(a)).toEqual([a])
    // An edit that names the artifact when it enters joins at once.
    builds.report(report('c', { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) }))
    expect(builds.call('c')!.stream!.stage).toBe(stage)
    builds.report(report('c', { phase: 'failed' }))
    const second = fakeLink()
    const handleB = builds.streamBoard(b, draft('home'), false).handle
    expect(handleB.board).toBe('home')
    handleB.attach(second.link)
    handleB.onUnits({ units: [unitAt('0:p', 0), unitAt('1:p', 1)], removed: [] })
    builds.report(report('b', { phase: 'published', published: { id: 'art_a', version: 2 } }))
    let firstDone = 0
    let secondStart = Number.POSITIVE_INFINITY
    while (!stage.finished) {
      advance(100)
      if (first.revealed().length < 8) firstDone = frames.length
      if (second.revealed().length > 0) secondStart = Math.min(secondStart, frames.length)
    }
    expect(second.revealed()).toEqual(['0:p', '1:p'])
    expect(secondStart).toBeGreaterThan(firstDone)
    for (const frame of frames) {
      const cursors = frame.cursors.map(cursor => `${cursor.board}:${cursor.role}`)
      expect(new Set(cursors).size).toBe(cursors.length)
    }
    // Both calls' drawing took its natural time, long after the second call published.
    expect(frames.at(-1)!.time / 1.4).toBeGreaterThan(10)
  })

  it('stops every session when the animation is turned off, and plays none while it is off or motion is reduced', () => {
    const reduced = { value: false }
    const { builds, store } = registry({ reducedMotion: () => reduced.value })
    builds.report(report('c'))
    const call = builds.call('c')!
    const stream = builds.session(call, 'stream')
    const replay = builds.session(call, 'replay')
    builds.setAnimation(true)
    expect([stream.finished, replay.finished, store.getSnapshot()]).toEqual([false, false, true])
    builds.setAnimation(false)
    expect([stream.finished, replay.finished, builds.animation.enabled()]).toEqual([true, true, false])
    builds.report(report('d'))
    const handle = builds.streamBoard(builds.call('d')!, draft('x'), true)
    expect(builds.call('d')!.stream!.current).toBeUndefined()
    expect(handle.board).toBe('x')
    builds.setAnimation(true)
    reduced.value = true
    builds.report(report('e'))
    builds.streamBoard(builds.call('e')!, draft('y'), true)
    expect(builds.call('e')!.stream!.current).toBeUndefined()
    expect(builds.settings()).toBe(ABSENT_BUILD_SETTINGS)
  })

  it('loads the Host\'s board defaults once, and again after a failed load', async () => {
    const defaults = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ width: 1, height: 2, gap: 3 })
    const { builds } = registry({ defaults })
    const changed = vi.fn()
    builds.subscribe(changed)
    expect(builds.boardDefaults()).toBeUndefined()
    expect(builds.boardDefaults()).toBeUndefined()
    await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
    expect(builds.boardDefaults()).toBeUndefined()
    await vi.waitFor(() => { expect(builds.boardDefaults()).toEqual({ width: 1, height: 2, gap: 3 }) })
    expect(defaults).toHaveBeenCalledTimes(2)
  })
})

describe('camera', () => {
  const viewport = { width: 1000, height: 600 }
  const boards = new Map([['a', { x: 0, y: 0, width: 1200, height: 3000 }], ['b', { x: 1400, y: 0, width: 400, height: 3000 }]])
  const unitView = (board: string, id: string, y: number): UnitView => ({
    board, id, color: '#000', phase: 'drawing', rect: { x: 10, y, width: 100, height: 40 }, reveal: 0, opacity: 1,
  })
  const board = (id: string, drawn: number, total: number): BoardView => ({ id, name: id, width: 1, avatars: [], drawn, total })
  const frame = (fields: Partial<BuildFrame>): BuildFrame => ({
    time: 0, cursors: [], units: [], badges: [], status: [], reveals: [], done: false, boards: [board('a', 0, 10), board('b', 0, 5)], ...fields,
  })
  /**
   * The camera's goal for a frame that draws `units`, each with a cursor at its top, on boards with `left` units left
   * each, of 10 and 5.
   */
  const step = (camera: BuildCamera, units: readonly UnitView[], left: readonly [number, number], placed = boards) => {
    const cursors = units.map((view): CursorView => ({
      board: view.board, role: 'copy', rank: 1, color: '#000', boardName: view.board, x: view.rect.x, y: view.rect.y, offsetX: 0, offsetY: 0,
      scale: 1, opacity: 1,
    }))
    return camera.goal(frame({ units, cursors, boards: [board('a', 10 - left[0], 10), board('b', 5 - left[1], 5)] }), placed, viewport, fitView)!
  }
  const whole = fitView({ x: 0, y: 0, width: 1800, height: 3000 }, viewport)

  it('shows every board until a unit other than a frame starts and once the animation ends, never on a later board\'s frame', () => {
    const camera = new BuildCamera()
    expect(camera.goal(frame({}), boards, viewport, fitView)).toEqual(whole)
    expect(camera.goal(frame({ units: [unitView('a', BOARD_UNIT, 0)] }), boards, viewport, fitView)).toEqual(whole)
    const followed = step(camera, [unitView('a', '1:p', 300), unitView('a', '2:p', 500)], [9, 5])
    expect(followed.zoom).toBeCloseTo(0.625)
    expect(followed.x).toBeCloseTo(500 - 600 * 0.625)
    expect(followed.y).toBeCloseTo(150 - 300 * 0.625)
    expect(step(camera, [unitView('b', BOARD_UNIT, 0), unitView('a', '2:p', 500)], [8, 5]).zoom).toBeCloseTo(750 / 1800)
    expect(camera.goal(frame({ units: [unitView('a', '3:p', 300)], done: true }), boards, viewport, fitView)).toEqual(whole)
    expect(camera.goal(frame({ boards: [] }), boards, viewport, fitView)).toBeUndefined()
    expect(camera.goal(frame({ boards: [board('unplaced', 0, 1)] }), boards, viewport, fitView)).toBeUndefined()
  })

  it('frames the started boards with units left, changing only when a board starts or finishes, at most at 100%', () => {
    const camera = new BuildCamera()
    const views = [
      step(camera, [unitView('a', '1:p', 0)], [9, 5]),
      step(camera, [unitView('a', '2:p', 900)], [8, 5]),
      step(camera, [unitView('b', '0:p', 2000)], [8, 4]),
      step(camera, [unitView('a', '3:p', 1200)], [7, 4]),
      step(camera, [unitView('b', '1:p', 100)], [7, 3]),
      step(camera, [unitView('b', '2:p', 200)], [0, 2]),
      step(camera, [], [0, 0]),
    ]
    expect(views.map(view => [Number(view.zoom.toFixed(4)), Math.round(view.x)])).toEqual([
      [0.625, 125], [0.625, 125], [0.4167, 125], [0.4167, 125], [0.4167, 125], [1, -1100], [1, -1100],
    ])
    // A frame whose boards are not on the canvas leaves the view on the boards of the build that are.
    const gone = new BuildCamera().goal(frame({ units: [unitView('gone', '1:p', 300)] }), boards, viewport, fitView)!
    expect(gone.zoom).toBeCloseTo(750 / 1800)
    expect(gone.y).toBeCloseTo(150)
  })

  it('follows one lead board vertically, the one with the most units left, until it finishes, whichever board draws', () => {
    const camera = new BuildCamera()
    const views = [
      // Both boards started with as many units left: the first is the lead, whose top shows until its cursors come.
      step(camera, [unitView('b', '1:p', 2000)], [4, 4]),
      step(camera, [unitView('a', '1:p', 300), unitView('b', '2:p', 2200)], [4, 3]),
      step(camera, [unitView('b', '3:p', 2400)], [3, 3]),
      // The other board has more units left now, and the lead stays until it finishes.
      step(camera, [unitView('a', '2:p', 340), unitView('b', '4:p', 2600)], [1, 2]),
      step(camera, [unitView('b', '4:p', 2600)], [0, 2]),
      step(camera, [unitView('b', '4:p', 2700)], [0, 1]),
    ]
    // The canvas y held a quarter down the viewport.
    expect(views.map(view => Math.round((150 - view.y) / view.zoom))).toEqual([0, 300, 300, 300, 2600, 2600])
  })

  it('moves vertically only once the lead\'s topmost cursor leaves the band from 15% to 60% of the viewport', () => {
    const camera = new BuildCamera()
    // At 62.5%, the cursor moves 288 canvas pixels for 30% of the viewport's 600 pixels.
    const held = [300, 588, 700, 610, 600, 515].map(y => step(camera, [unitView('a', `${String(y)}:p`, y)], [5, 5]))
      .map(view => Math.round((150 - view.y) / view.zoom))
    expect(held).toEqual([300, 300, 700, 700, 600, 600])
    // Boards that leave the canvas leave the view framing the build's boards on it.
    const lost = step(camera, [], [5, 5], new Map([['b', boards.get('b')!]]))
    expect(lost.zoom).toBe(1)
  })

  it('eases the zoom in log space and the centre linearly, by 1 − e^(−3·dt), and treats a stalled frame as 50 ms', () => {
    const from = { x: 0, y: 0, zoom: 0.25 }
    const to = { x: -400, y: -300, zoom: 1 }
    expect(followStep(from, to, 0, viewport)).toEqual(from)
    const step = followStep(from, to, 0.05, viewport)
    const k = 1 - Math.exp(-0.15)
    expect(step.zoom).toBeCloseTo(Math.exp(Math.log(0.25) * (1 - k)))
    expect(followStep(from, to, 5, viewport)).toEqual(step)
    expect(followStep(from, to, -1, viewport)).toEqual(from)
    let view = from
    for (let index = 0; index < 400; index++) view = followStep(view, to, 0.05, viewport)
    expect(sameView(view, to)).toBe(true)
    expect(sameView(from, to)).toBe(false)
    expect(sameView(from, { ...from, x: 1 })).toBe(false)
    expect(sameView(from, { ...from, y: 1 })).toBe(false)
    expect(sameView(from, { ...from, zoom: 0.26 })).toBe(false)
  })
})

describe('call canvas address', () => {
  it('names a running call, which no artifact address parses as', () => {
    const address = callAddress('call/1 x')
    expect(address).toBe('dsh-resource://artifact/call/call%2F1%20x')
    expect([parseCallAddress(address), parseArtifactAddress(address)]).toEqual(['call/1 x', undefined])
    expect(parseCallAddress('dsh-resource://artifact/call/')).toBeUndefined()
    expect(parseCallAddress('dsh-resource://artifact/call/%E0%A4%A')).toBeUndefined()
    expect(parseCallAddress('dsh-resource://artifact/art_k1_0123abcd')).toBeUndefined()
  })
})
