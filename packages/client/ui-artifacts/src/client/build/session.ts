/**
 * Build animations as the view runs them. A {@link BuildStage} is one animation: the scheduler, its frame loop, and
 * the frames it publishes once per display frame to its subscribers, such as the canvas overlay and the tool card. A
 * {@link BuildSession} is one call's part in a stage: the stream of its draft boards, or the replay of its published
 * version. The live calls of one artifact join the stage that still plays, so the same cursors go on from one call to
 * the next: each session's units form a group of their own, which the cursors of a board draw after the groups of the
 * sessions that joined before (see `scheduler.ts`). A stage completes once each of its sessions expects no more units,
 * and is over once its cursors finished and faded out, or when it is stopped.
 *
 * Frames report their units to their session; the stage plans them and sends each frame the reveals of its units as
 * the cursors release them. A session finishes once it expects no more units, every unit it added has been revealed,
 * and no unit report arrived for the settle time; its frames' builds then end, which shows anything still hidden.
 * Every session of a stage finishes when the stage is over.
 *
 * A board's units wait until its page settles, that is, until no unit report arrived for the settle time after its
 * first report, or until the hold limit passes without any; the stage then plans them in document order. A streamed
 * board starts settling only once its call is written, when its draft frame has every file of the call, so its units
 * take the rectangles of the finished, styled page and none is drawn while the call is still being written; units its
 * page reports after it settled, such as after a web font loaded, are drawn as they arrive. A streamed board whose page
 * links files the artifact does not have yet, such as a stylesheet a later call writes, does not settle until they
 * arrive, the session is released, or the link wait passes after its call was written, so its unstyled page is never
 * drawn. A replayed board settles
 * from its first report; it then shows the units that did not change at once, which also ends the page's hold, and
 * replays the others. A streamed board given the units its page had before the call (see
 * {@link BuildBoardHandle.compare}) also shows its unchanged units at once when it settles and draws only the others.
 * Once every board settled, the session expects no more units; a board added to a written call's session after that,
 * as when a view first shows the drafts of a call written before it mounted, makes it expect units again until that
 * board settles.
 */
import type { FrameBuildHandlers, FrameLink } from '../frame/bridge.ts'
import { BuildScheduler, type BuildBoard, type BuildFrame, type BuildPalette, type BuildTiming } from './scheduler.ts'
import { BOARD_UNIT, changedUnits, type BuildUnit, type UnitBatch } from './units.ts'

/** Time and display frames, injected so tests control both. */
export interface BuildClock {
  /** Current time in milliseconds on a monotonic clock. */
  readonly now: () => number
  /**
   * Run a callback before the next display frame.
   * @returns a cancel function.
   */
  readonly frame: (callback: () => void) => () => void
  /**
   * Run a callback after a delay in milliseconds.
   * @returns a cancel function.
   */
  readonly after: (ms: number, callback: () => void) => () => void
}

/**
 * The browser's clock: `performance.now`, `requestAnimationFrame`, and `setTimeout`.
 * @returns the clock.
 */
export function browserClock(): BuildClock {
  return {
    now: () => performance.now(),
    frame: (callback) => {
      const id = requestAnimationFrame(callback)
      return () => { cancelAnimationFrame(id) }
    },
    after: (ms, callback) => {
      const id = setTimeout(callback, ms)
      return () => { clearTimeout(id) }
    },
  }
}

/** A subscriber's view: the newest frame, or undefined once the animation, or the subscribed part of it, is over. */
export type BuildListener = (frame: BuildFrame | undefined) => void

/** Frames of a build animation as its followers read them. */
export interface BuildFrames {
  /** The newest frame, or undefined before the first one and once over. */
  readonly current: BuildFrame | undefined
  /** Whether it finished or stopped. */
  readonly finished: boolean
  /**
   * Follow the frames.
   * @param listener - called with each frame, and with undefined once over.
   * @returns the unsubscriber.
   */
  readonly subscribe: (listener: BuildListener) => () => void
}

/** How a stage plays. */
export interface BuildStageOptions extends BuildTiming {
  readonly palette: BuildPalette
  /**
   * With reduced motion, or with the animation turned off, the stage is over from the start: every frame's build ends
   * as it attaches, so all units show without cursors, and nothing follows the stage.
   */
  readonly reducedMotion: boolean
  readonly clock: BuildClock
}

/** A unit to reveal in a frame, wiping in over `ms` milliseconds, at once for 0. */
interface Reveal {
  readonly id: string
  readonly ms: number
}

/** What a stage asks of one of its sessions. */
interface Member {
  /** Whether the session expects no more units. */
  readonly complete: () => boolean
  /** Units of the session released at a frame, on one board, by their own ids. */
  readonly reveal: (board: string, units: readonly Reveal[]) => void
  /** A new frame was published. */
  readonly frame: () => void
  /** The stage is over. */
  readonly end: () => void
}

/** What a session does on its stage; ids are the session's own, and the stage keeps them apart from other sessions'. */
interface Seat {
  /** The session's group: its order among the stage's sessions. */
  readonly group: number
  readonly board: (board: BuildBoard, frame: boolean, zoom: number) => void
  readonly units: (board: string, units: readonly BuildUnit[], removed: readonly string[], zoom: number) => void
  /** Whether a unit the session added was revealed by the last frame. */
  readonly shown: (board: string, id: string) => boolean
  /** The session's expectation of more units changed, or it left. */
  readonly changed: () => void
  /** The session stopped: the stage forgets its units; once every session left, the stage is over. */
  readonly leave: () => void
}

/** Id of a session's unit in the stage's scheduler; the board's own frame keeps its id. */
function stageId(group: number, id: string): string {
  return id === BOARD_UNIT ? id : `${String(group)}/${id}`
}

/** One build animation; see the module description. */
export class BuildStage implements BuildFrames {
  private readonly scheduler: BuildScheduler
  private readonly members: (Member | undefined)[] = []
  private readonly listeners = new Set<BuildListener>()
  /** Board ids in frames of the boards that took a drawn board over, by their own id. */
  private readonly aliases = new Map<string, string>()
  private cancelFrame: (() => void) | undefined
  private completed = false
  private over: boolean
  private last: BuildFrame | undefined

  /** @param options - timing, palette, reduced motion, and clock. */
  constructor(private readonly options: BuildStageOptions) {
    this.scheduler = new BuildScheduler({ ...options, reducedMotion: false })
    this.over = options.reducedMotion
  }

  /** The newest frame, or undefined before the first one and once the animation is over. */
  get current(): BuildFrame | undefined {
    return this.over ? undefined : this.last
  }

  /** Whether the animation finished or stopped. */
  get finished(): boolean {
    return this.over
  }

  /**
   * Follow the animation's frames.
   * @param listener - called with each frame, and with undefined once the animation is over.
   * @returns the unsubscriber.
   */
  subscribe(listener: BuildListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * The id a board has in the frames: its own, or that of the board it took over.
   * @param board - a canvas board id.
   * @returns the board's id in the frames.
   */
  board(board: string): string {
    return this.aliases.get(board) ?? board
  }

  /**
   * Rename a board in cursor labels, avatars, and progress, keeping what it has drawn; the canvas board taking it over
   * draws on it from here on, in every session.
   * @param board - the board's id in the frames.
   * @param canvas - id of the canvas board that takes it over.
   * @param name - the new name.
   * @param width - the width its progress shows.
   */
  rename(board: string, canvas: string, name: string, width: number): void {
    if (canvas !== board) this.aliases.set(canvas, board)
    this.scheduler.rename(board, name, width)
  }

  /** Stop the animation, as when the user skips it, turns it off, or the view closes: every frame shows all its units. */
  stop(): void {
    this.finish()
  }

  /**
   * Add a session; a stage that already completed takes its completion back, so its cursors stay for the new units.
   * @param member - what the stage asks of the session.
   * @returns what the session may do on the stage.
   */
  join(member: Member): Seat {
    const group = this.members.length
    this.members.push(member)
    this.reopen()
    return {
      group,
      // A session's own end comes with the stage's, so its seat is used only while the stage plays.
      board: (board, frame, zoom) => {
        this.scheduler.board(board, this.options.clock.now(), frame, zoom, group)
        this.run()
      },
      units: (board, units, removed, zoom) => {
        const own = units.map(unit => ({ ...unit, id: stageId(group, unit.id) }))
        this.scheduler.units(board, own, removed.map(id => stageId(group, id)), this.options.clock.now(), zoom, group)
        this.run()
      },
      shown: (board, id) => this.scheduler.unit(board, stageId(group, id))?.phase === 'shown',
      changed: () => { this.evaluate() },
      leave: () => {
        this.members[group] = undefined
        if (this.members.every(other => other === undefined)) this.finish()
        else this.evaluate()
      },
    }
  }

  /**
   * Complete the scheduler once every session expects no more units, and take the completion back once one expects
   * units again.
   */
  private evaluate(): void {
    if (this.over) return
    if (!this.members.every(member => member === undefined || member.complete())) { this.reopen(); return }
    if (this.completed) return
    this.completed = true
    this.scheduler.complete(this.options.clock.now())
    this.run()
  }

  /** Take back a completion of a stage that still plays, so its cursors stay for the units to come. */
  private reopen(): void {
    if (!this.completed || this.over) return
    this.completed = false
    this.scheduler.reopen(this.options.clock.now())
  }

  /** Keep the frame loop running while the animation lasts. */
  private run(): void {
    if (this.over || this.cancelFrame !== undefined) return
    this.cancelFrame = this.options.clock.frame(() => {
      this.cancelFrame = undefined
      this.tick()
    })
  }

  private tick(): void {
    const frame = this.scheduler.frame(this.options.clock.now())
    const reveals = new Map<Member, Map<string, Reveal[]>>()
    for (const { board, id, ms } of frame.reveals) {
      // The board's own frame is drawn over the canvas, not in the page.
      const slash = id.indexOf('/')
      if (slash < 0) continue
      // A session that left took its units out of the scheduler, so whoever's units are released is still here.
      const member = this.members[Number(id.slice(0, slash))] as Member
      const boards = reveals.get(member) ?? new Map<string, Reveal[]>()
      reveals.set(member, boards)
      boards.set(board, [...boards.get(board) ?? [], { id: id.slice(slash + 1), ms }])
    }
    for (const [member, boards] of reveals) {
      for (const [board, units] of boards) member.reveal(board, units)
    }
    this.last = frame
    for (const listener of [...this.listeners]) listener(frame)
    for (const member of [...this.members]) member?.frame()
    if (frame.done) this.finish()
    else this.run()
  }

  private finish(): void {
    if (this.over) return
    this.over = true
    this.cancelFrame?.()
    this.cancelFrame = undefined
    for (const member of [...this.members]) member?.end()
    for (const listener of [...this.listeners]) listener(undefined)
  }
}

/** How a session plays. */
export interface BuildSessionOptions extends BuildStageOptions {
  /** `stream` draws a live call's boards as they are written; `replay` replays published pages. */
  readonly mode: 'stream' | 'replay'
  /**
   * The stage of an earlier call of the same artifact; the session joins it while it plays, and otherwise starts a
   * stage of its own with the options above. A session with reduced motion never joins.
   */
  readonly stage?: BuildStage | undefined
  /** Canvas scale now; read when units arrive. */
  readonly zoom: () => number
  /**
   * Quiet time a page's units stay unchanged, in milliseconds: after a page's last unit report before its units are
   * planned, and after a session expects no more units before it may finish.
   */
  readonly settleMs: number
  /** Longest a page waits for its first unit report before its units are planned, in milliseconds. */
  readonly holdLimitMs: number
  /**
   * Longest a written call's board waits for files its page links that the artifact does not have yet, in
   * milliseconds, counted from when the call was written.
   */
  readonly linkWaitMs: number
}

/** How one board takes part. */
export interface BuildBoardOptions {
  /** Whether the Layout cursor first draws the board's frame, as for a board the call creates. */
  readonly frame: boolean
  /**
   * For a replayed board, the units of the version before an edit: only units that changed against them replay.
   * Absent replays every unit.
   */
  readonly previous?: readonly BuildUnit[] | undefined
}

/** A board's part in the session: the handlers its frame reports to, and the attachment of its frame's link. */
export interface BuildBoardHandle extends FrameBuildHandlers {
  /** Id of the board in the stage's frames, which differs from the canvas board's after a takeover. */
  readonly board: string
  /**
   * Attach the board's frame link once connected, or detach it with undefined; reveals and the build's end go to the
   * attached link. A link attached after the board settled, such as a rebuilt or remounted frame's, first receives the
   * units revealed so far to show at once, in a reveal sent even when there are none, which ends a held page's hold; a
   * link attached after the board's build ended receives the build's end.
   */
  readonly attach: (link: FrameLink | undefined) => void
  /**
   * Say whether the board's page links files the artifact does not have yet, such as a stylesheet a later call writes.
   * While it does, a streamed board does not settle, so none of its units is planned and its draft shows nothing; it
   * settles once the files arrive, or once the session stops waiting for files (see {@link BuildSession.release}).
   * @param lacking - whether files are missing.
   */
  readonly lacking: (lacking: boolean) => void
  /**
   * Give the board the units its page had before the call, such as the published page an edit rewrites whole: once the
   * board settles, units that did not change against them show at once and only the others are drawn. Units given
   * after the board settled are ignored, so its units are then all drawn.
   * @param units - the earlier units, or undefined when they could not be read, which draws every unit.
   */
  readonly compare: (units: readonly BuildUnit[] | undefined) => void
}

interface BoardState {
  readonly spec: BuildBoard
  readonly options: BuildBoardOptions
  /** Units of the page before the call or edit; only units that changed against them are drawn. */
  previous: readonly BuildUnit[] | undefined
  link: FrameLink | undefined
  /** Units reported before the board settled. */
  readonly pending: Map<string, BuildUnit>
  settled: boolean
  /** Units a settled replay draws; later reports of others show at once. */
  replayed: ReadonlySet<string>
  cancelSettle: (() => void) | undefined
  /** Whether the board's build ended, so each frame attached to it shows every unit. */
  ended: boolean
  /** Whether the page links files the artifact does not have yet. */
  lacking: boolean
  /** Units revealed so far; a frame attached later, such as a draft frame rebuilt for a new size, shows them at once. */
  readonly shown: Set<string>
  /** Units the session added to the stage and that are still on the page. */
  readonly drawn: Set<string>
}

/**
 * A unit's place in its document: its element index path (see {@link BuildUnit.id}) with every index padded to the
 * same width, so the keys sort as strings in pre-order, an element before its descendants.
 */
function documentKey(unit: BuildUnit): string {
  return (unit.id.split(':')[0] as string).split('.').map(step => step.padStart(10, '0')).join('.')
}

/** Units by document order. */
function documentOrder(a: BuildUnit, b: BuildUnit): number {
  const left = documentKey(a)
  const right = documentKey(b)
  return Number(left > right) - Number(left < right)
}

/** One call's stream or replay on a stage; see the module description. */
export class BuildSession implements BuildFrames {
  /** The animation the session plays in, which later calls of the same artifact may join. */
  readonly stage: BuildStage
  private readonly seat: Seat
  /** Boards by their id in the stage's frames. */
  private readonly boards = new Map<string, BoardState>()
  private readonly listeners = new Set<BuildListener>()
  private completed = false
  private over: boolean
  /** Whether boards may settle: a replay's at once, a stream's once its call is written. */
  private written: boolean
  /** Time of the completion or the last unit report after it, whichever is later. */
  private quietSince = 0
  /** Whether boards no longer wait for files their pages link. */
  private released = false
  /** Cancels the timer that ends the wait for linked files. */
  private cancelRelease: (() => void) | undefined

  /** @param options - mode, the stage to join, timing, palette, reduced motion, clock, zoom, and replay waits. */
  constructor(private readonly options: BuildSessionOptions) {
    const joined = options.stage !== undefined && !options.stage.finished && !options.reducedMotion
    this.stage = joined ? options.stage : new BuildStage(options)
    this.over = this.stage.finished
    this.written = options.mode === 'replay'
    this.seat = this.stage.join({
      complete: () => this.completed,
      reveal: (board, units) => { this.reveal(this.boards.get(board) as BoardState, units) },
      frame: () => {
        if (this.over) return
        const frame = this.stage.current as BuildFrame
        for (const listener of [...this.listeners]) listener(frame)
        this.check()
      },
      end: () => { this.finish() },
    })
  }

  /** The stage's newest frame while the session plays, else undefined. */
  get current(): BuildFrame | undefined {
    return this.over ? undefined : this.stage.current
  }

  /** Whether the session finished or stopped. */
  get finished(): boolean {
    return this.over
  }

  /**
   * Add a board, once; its frame then reports to the returned handle. A canvas board that took over a board of an
   * earlier session draws on that board. A streamed board's own frame is planned at once, so the Layout cursor draws it
   * while the call is still being written.
   * @param board - id, name, and size.
   * @param options - whether its frame is drawn, and the units before an edit.
   * @returns the board's handle.
   */
  board(board: BuildBoard, options: BuildBoardOptions): BuildBoardHandle {
    const id = this.stage.board(board.id)
    const spec = { ...board, id }
    const state: BoardState = {
      spec, options, previous: options.previous, link: undefined, pending: new Map(), settled: this.over,
      replayed: new Set(), cancelSettle: undefined, ended: false, shown: new Set(), drawn: new Set(),
      lacking: false,
    }
    this.boards.set(id, state)
    if (!this.over && this.options.mode === 'stream') {
      // A board added once the call was written, as when a view first shows the drafts of a call written before it
      // mounted, waits for its page as the boards that `complete` found do, and the session expects units again.
      if (this.written) {
        this.startSettle(state, this.options.holdLimitMs)
        if (this.completed) {
          this.completed = false
          this.seat.changed()
        }
      }
      this.seat.board(spec, options.frame, this.options.zoom())
      if (options.frame) state.drawn.add(BOARD_UNIT)
    }
    return {
      board: id,
      attach: (link) => {
        state.link = link
        if (link === undefined) return
        // A frame attached after the board's build ended, such as one mounted again, shows everything too.
        if (state.ended) { link.endBuild(); return }
        if (this.over) { this.endBoard(state); return }
        if (!state.settled) {
          this.startSettle(state, this.options.holdLimitMs)
          return
        }
        // The first reveal ends a held page's hold, so it is sent even when nothing was revealed yet.
        link.reveal([...state.shown].map(unit => ({ id: unit, ms: 0 })))
      },
      onUnits: (batch) => { this.receive(state, batch) },
      onMalformed: () => {
        // A frame that cannot report its units shows them without the animation.
        this.endBoard(state)
      },
      lacking: (lacking) => {
        if (state.settled || state.lacking === lacking) return
        state.lacking = lacking
        if (!lacking) { this.startSettle(state, state.link === undefined ? this.options.holdLimitMs : this.options.settleMs); return }
        state.cancelSettle?.()
        state.cancelSettle = undefined
        this.watchLinks()
      },
      compare: (units) => {
        if (!state.settled) state.previous = units
      },
    }
  }

  /**
   * Mark the live call written: its arguments are complete, so its draft frames have every file of the call. Each board
   * then settles and its units are planned; the session expects no more units once every board settled. A replay
   * settles by itself.
   */
  complete(): void {
    if (this.written) return
    this.written = true
    for (const state of this.boards.values()) {
      if (!state.settled) this.startSettle(state, state.link === undefined ? this.options.holdLimitMs : this.options.settleMs)
    }
    this.watchLinks()
    this.completeSettled()
  }

  /**
   * Stop waiting for files the boards' pages link, as once the turn that wrote the call ended or the session's link
   * wait passed: each written board that waited for them settles and is drawn without them.
   */
  release(): void {
    if (this.released) return
    this.released = true
    this.cancelRelease?.()
    this.cancelRelease = undefined
    for (const state of this.boards.values()) {
      if (state.settled || !state.lacking) continue
      this.startSettle(state, state.link === undefined ? this.options.holdLimitMs : this.options.settleMs)
    }
  }

  /**
   * Stop the session, as when its call fails: every frame shows all its units, and the stage forgets the session's
   * units; a stage none of whose sessions plays any more is over.
   */
  stop(): void {
    if (this.over) return
    for (const [board, state] of this.boards) this.seat.units(board, [], [...state.drawn], 0)
    this.seat.leave()
    this.finish()
  }

  /**
   * Follow the session.
   * @param listener - called with each of the stage's frames while the session plays, and with undefined once it
   *   finished.
   * @returns the unsubscriber.
   */
  subscribe(listener: BuildListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Whether a board's units still wait to be planned: a streamed board's until its call is written and its page
   * settled, a replayed board's until its page settled.
   * @param board - the board's id in the stage's frames.
   * @returns false once the board settled or ended, once the session finished, and for a board it never added.
   */
  waiting(board: string): boolean {
    return this.boards.get(board)?.settled === false
  }

  /**
   * Whether the session finished drawing a board: it expects no more units and revealed every unit it added there.
   * @param board - the board's id in the stage's frames.
   * @returns true also once the session finished, and for a board it never added.
   */
  drawn(board: string): boolean {
    if (this.over) return true
    const state = this.boards.get(board)
    if (state === undefined) return true
    return this.completed && state.settled && [...state.drawn].every(id => this.seat.shown(board, id))
  }

  private markComplete(): void {
    this.completed = true
    this.quietSince = this.options.clock.now()
    this.seat.changed()
    this.check()
  }

  private receive(state: BoardState, batch: UnitBatch): void {
    if (this.over || state.ended) return
    if (!state.settled) {
      for (const id of batch.removed) state.pending.delete(id)
      for (const unit of batch.units) state.pending.set(unit.id, unit)
      this.startSettle(state, this.options.settleMs)
      return
    }
    if (this.completed) this.quietSince = this.options.clock.now()
    let drawn = batch.units
    if (this.options.mode === 'replay') {
      // A page that changes after its replay started shows its new units at once.
      const late = batch.units.filter(unit => !state.replayed.has(unit.id))
      if (late.length > 0) this.reveal(state, late.map(unit => ({ id: unit.id, ms: 0 })))
      drawn = batch.units.filter(unit => state.replayed.has(unit.id))
    }
    for (const id of batch.removed) state.drawn.delete(id)
    for (const unit of drawn) state.drawn.add(unit.id)
    this.seat.units(state.spec.id, drawn, batch.removed, this.options.zoom())
  }

  /** Wait for a board to settle once the call is written and the board waits for no linked file. */
  private startSettle(state: BoardState, ms: number): void {
    if (!this.written || (state.lacking && !this.released)) return
    this.waitForSettle(state, ms)
  }

  /** End the wait for linked files after the link wait, once the call is written and a board waits for them. */
  private watchLinks(): void {
    if (!this.written || this.released || this.over || this.cancelRelease !== undefined) return
    if (![...this.boards.values()].some(state => !state.settled && state.lacking)) return
    this.cancelRelease = this.options.clock.after(this.options.linkWaitMs, () => {
      this.cancelRelease = undefined
      this.release()
    })
  }

  private waitForSettle(state: BoardState, ms: number): void {
    state.cancelSettle?.()
    state.cancelSettle = this.options.clock.after(ms, () => {
      state.cancelSettle = undefined
      this.settle(state)
    })
  }

  /**
   * Plan a settled board's units in document order; its settle timer is cancelled whenever the board ends, so it runs
   * at most once.
   */
  private settle(state: BoardState): void {
    state.settled = true
    const units = [...state.pending.values()].sort(documentOrder)
    const changed = state.previous === undefined ? new Set(units.map(unit => unit.id)) : changedUnits(state.previous, units)
    state.replayed = changed
    const replayed = units.filter(unit => changed.has(unit.id))
    for (const unit of replayed) state.drawn.add(unit.id)
    const unchanged = units.filter(unit => !changed.has(unit.id)).map(unit => ({ id: unit.id, ms: 0 }))
    if (this.options.mode === 'replay') {
      // The first reveal also ends the page's hold, so it is sent even when every unit replays.
      this.reveal(state, unchanged)
      this.seat.board(state.spec, state.options.frame, this.options.zoom())
    } else if (unchanged.length > 0) {
      this.reveal(state, unchanged)
    }
    this.seat.units(state.spec.id, replayed, [], this.options.zoom())
    this.completeSettled()
  }

  /** Complete the session once its call is written and every board settled or ended. */
  private completeSettled(): void {
    if (!this.written || this.completed || this.over) return
    if (![...this.boards.values()].every(board => board.settled)) return
    this.markComplete()
  }

  /** Finish once the session expects no more units, stayed quiet for the settle time, and revealed every unit. */
  private check(): void {
    if (!this.completed || this.options.clock.now() - this.quietSince < this.options.settleMs) return
    if ([...this.boards.keys()].every(board => this.drawn(board))) this.finish()
  }

  /** Reveal units in a board's frame, remembering them for a frame attached later. */
  private reveal(state: BoardState, units: readonly Reveal[]): void {
    for (const { id } of units) state.shown.add(id)
    state.link?.reveal(units)
  }

  /**
   * End a board's build, once: its frame shows every unit, as does every frame attached later, and a replay no longer
   * waits for it.
   */
  private endBoard(state: BoardState): void {
    state.cancelSettle?.()
    state.cancelSettle = undefined
    state.settled = true
    if (!state.ended) {
      state.ended = true
      state.link?.endBuild()
    }
    this.completeSettled()
  }

  private finish(): void {
    if (this.over) return
    this.over = true
    this.cancelRelease?.()
    this.cancelRelease = undefined
    for (const state of this.boards.values()) this.endBoard(state)
    // The stage may complete now that this session expects nothing more.
    this.completed = true
    this.seat.changed()
    for (const listener of [...this.listeners]) listener(undefined)
  }
}
