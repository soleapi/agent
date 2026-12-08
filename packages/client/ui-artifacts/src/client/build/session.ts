/**
 * One build animation as the view runs it: the scheduler of one live call or replay, the frames of its boards, and the
 * frame loop that drives both. Frames report their units to the session; the session plans them, sends each frame the
 * reveals of its units as the cursors release them, and publishes every animation frame to its subscribers, such as
 * the canvas overlay and the tool card, once per display frame. When the animation finishes or stops, every frame's
 * build ends, which shows anything still hidden.
 *
 * A streamed board's units are drawn as they arrive. A replayed board waits until its page settles, that is, until no
 * unit report arrived for the settle time after its first report, or until the hold limit passes without any; it then
 * shows the units that did not change at once, which also ends the page's hold, and replays the others. Once every
 * replayed board settled, the replay completes and finishes within the replay time.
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

/** How a session plays. */
export interface BuildSessionOptions extends BuildTiming {
  /** `stream` draws a live call's boards as they are written; `replay` replays published pages. */
  readonly mode: 'stream' | 'replay'
  readonly palette: BuildPalette
  /**
   * With reduced motion, or with the animation turned off, the session is over from the start: every frame's build
   * ends as it attaches, so all units show without cursors, and nothing follows the session.
   */
  readonly reducedMotion: boolean
  readonly clock: BuildClock
  /** Canvas scale now; read when units arrive. */
  readonly zoom: () => number
  /** Quiet time after a replayed page's last unit report before its replay starts, in milliseconds. */
  readonly settleMs: number
  /** Longest a replayed page stays held without reporting any unit, in milliseconds. */
  readonly holdLimitMs: number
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
  /**
   * Attach the board's frame link once connected, or detach it with undefined; reveals and the build's end go to the
   * attached link. A link attached after units were revealed, such as a rebuilt frame's, first receives those units
   * to show at once.
   */
  readonly attach: (link: FrameLink | undefined) => void
}

/** A subscriber's view: the newest frame, or undefined once the animation is over. */
export type BuildListener = (frame: BuildFrame | undefined) => void

interface BoardState {
  readonly spec: BuildBoard
  readonly options: BuildBoardOptions
  link: FrameLink | undefined
  /** Units reported while a replayed board settles. */
  readonly pending: Map<string, BuildUnit>
  settled: boolean
  /** Units a settled replay draws; later reports of others show at once. */
  replayed: ReadonlySet<string>
  cancelSettle: (() => void) | undefined
  ended: boolean
  /** Units revealed so far; a frame attached later, such as a draft frame rebuilt for a new size, shows them at once. */
  readonly shown: Set<string>
}

/** The session of one live call or one replay; see the module description. */
export class BuildSession {
  private readonly scheduler: BuildScheduler
  private readonly boards = new Map<string, BoardState>()
  private readonly listeners = new Set<BuildListener>()
  private cancelFrame: (() => void) | undefined
  private completed = false
  private over = false
  private last: BuildFrame | undefined

  /** @param options - mode, timing, palette, reduced motion, clock, zoom, and replay waits. */
  constructor(private readonly options: BuildSessionOptions) {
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
   * Add a board, once; its frame then reports to the returned handle.
   * @param board - id, name, and size.
   * @param options - whether its frame is drawn, and the units before an edit.
   * @returns the board's handle.
   */
  board(board: BuildBoard, options: BuildBoardOptions): BuildBoardHandle {
    const state: BoardState = {
      spec: board, options, link: undefined, pending: new Map(), settled: this.options.mode === 'stream',
      replayed: new Set(), cancelSettle: undefined, ended: false, shown: new Set(),
    }
    this.boards.set(board.id, state)
    if (!this.over && this.options.mode === 'stream') {
      this.scheduler.board(board, this.options.clock.now(), options.frame, this.options.zoom())
      this.run()
    }
    return {
      attach: (link) => {
        state.link = link
        if (link === undefined) return
        if (this.over) { this.endBoard(state); return }
        if (!state.settled) this.waitForSettle(state, this.options.holdLimitMs)
        else if (state.shown.size > 0) link.reveal([...state.shown].map(id => ({ id, ms: 0 })))
      },
      onUnits: (batch) => { this.receive(state, batch) },
      onMalformed: () => {
        // A frame that cannot report its units shows them without the animation.
        this.endBoard(state)
      },
    }
  }

  /**
   * Rename a board in cursor labels, avatars, and progress, keeping what it has drawn.
   * @param board - the board's id in the session.
   * @param name - the new name.
   * @param width - the width its progress shows.
   */
  rename(board: string, name: string, width: number): void {
    this.scheduler.rename(board, name, width)
  }

  /**
   * Mark the live call complete: no more units arrive, and the rest finishes within the finish time. A replay completes
   * by itself once its boards settled.
   */
  complete(): void {
    if (this.options.mode !== 'stream' || this.completed) return
    this.completed = true
    this.scheduler.complete(this.options.clock.now())
    this.run()
  }

  /** Stop the animation, as when the user turns it off or the view closes: every frame shows all its units. */
  stop(): void {
    this.finish()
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

  private receive(state: BoardState, batch: UnitBatch): void {
    if (this.over || state.ended) return
    if (!state.settled) {
      for (const id of batch.removed) state.pending.delete(id)
      for (const unit of batch.units) state.pending.set(unit.id, unit)
      this.waitForSettle(state, this.options.settleMs)
      return
    }
    const now = this.options.clock.now()
    if (this.options.mode === 'replay') {
      // A page that changes after its replay started shows its new units at once.
      const late = batch.units.filter(unit => !state.replayed.has(unit.id))
      if (late.length > 0) this.reveal(state, late.map(unit => ({ id: unit.id, ms: 0 })))
      this.scheduler.units(state.spec.id, batch.units.filter(unit => state.replayed.has(unit.id)), batch.removed, now, this.options.zoom())
    } else {
      this.scheduler.units(state.spec.id, batch.units, batch.removed, now, this.options.zoom())
    }
    this.run()
  }

  private waitForSettle(state: BoardState, ms: number): void {
    state.cancelSettle?.()
    state.cancelSettle = this.options.clock.after(ms, () => {
      state.cancelSettle = undefined
      this.settle(state)
    })
  }

  /** Start a replayed board; its settle timer is cancelled whenever the board ends, so it runs at most once. */
  private settle(state: BoardState): void {
    state.settled = true
    const units = [...state.pending.values()]
    const changed = state.options.previous === undefined ? new Set(units.map(unit => unit.id)) : changedUnits(state.options.previous, units)
    state.replayed = changed
    // The first reveal also ends the page's hold, so it is sent even when every unit replays.
    this.reveal(state, units.filter(unit => !changed.has(unit.id)).map(unit => ({ id: unit.id, ms: 0 })))
    const now = this.options.clock.now()
    this.scheduler.board(state.spec, now, state.options.frame, this.options.zoom())
    this.scheduler.units(state.spec.id, units.filter(unit => changed.has(unit.id)), [], now, this.options.zoom())
    this.run()
    this.completeReplay()
  }

  /** Complete a replay once every board settled or ended. */
  private completeReplay(): void {
    if (this.options.mode !== 'replay' || this.completed || this.over) return
    if (![...this.boards.values()].every(board => board.settled)) return
    this.completed = true
    this.scheduler.complete(this.options.clock.now())
    this.run()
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
    const reveals = new Map<string, { id: string; ms: number }[]>()
    for (const { board, id, ms } of frame.reveals) {
      // The board's own frame is drawn over the canvas, not in the page.
      if (id !== BOARD_UNIT) reveals.set(board, [...reveals.get(board) ?? [], { id, ms }])
    }
    // The scheduler draws only boards the session added.
    for (const [board, units] of reveals) this.reveal(this.boards.get(board) as BoardState, units)
    this.last = frame
    for (const listener of this.listeners) listener(frame)
    if (frame.done) this.finish()
    else this.run()
  }

  /** Reveal units in a board's frame, remembering them for a frame attached later. */
  private reveal(state: BoardState, units: readonly { readonly id: string; readonly ms: number }[]): void {
    for (const { id } of units) state.shown.add(id)
    state.link?.reveal(units)
  }

  /** End a board's build: its frame shows every unit, and a replay no longer waits for it. */
  private endBoard(state: BoardState): void {
    state.cancelSettle?.()
    state.cancelSettle = undefined
    state.settled = true
    if (!state.ended && state.link !== undefined) {
      state.ended = true
      state.link.endBuild()
    }
    this.completeReplay()
  }

  private finish(): void {
    if (this.over) return
    this.over = true
    this.cancelFrame?.()
    this.cancelFrame = undefined
    for (const state of this.boards.values()) this.endBoard(state)
    for (const listener of this.listeners) listener(undefined)
  }
}
