/**
 * Plans and plays the build animation of an artifact's live calls: on each board a team of named cursors, a lead per
 * role that has work and the helpers its work needs, drags a box from each unit's top-left to its bottom-right corner,
 * after which the frame reveals the unit's content. The scheduler is deterministic and touches no DOM and no clock: the
 * caller passes the time of every change and every frame, and the same sequence of calls gives the same result.
 *
 * Motion. Time runs on an animation clock that advances by the real time between frames, at most 0.1 s per frame,
 * times {@link BuildTiming.speed} and the catch-up factor. A cursor flies to the next start corner along a quadratic
 * Bezier curve whose bend varies per unit, eased in-out cubic, for 0.22 to 0.75 s by on-screen distance; it then drags
 * for 0.26 to 0.7 s by on-screen diagonal, eased in-out on a time warp of q^0.85 with an overshoot bump of
 * 0.035·sin(π·(q−0.55)/0.45), and the box follows it exactly. Thin horizontal bars drag left to right at full height,
 * vertical bars from the bottom-left corner up. After the release the content reveals with a left-to-right wipe lasting
 * 0.25 to 0.8 s by text length, or 0.32 s without text, while the cursor drifts 14, 12 screen pixels and sways gently
 * until it leaves for its next unit from there. The cursor shows at 0.88 of its size while pressed. Each unit starts up
 * to 0.3 s after it arrives, by a hash of its id, and a cursor rests 0.06 to 0.18 s between units, so cursors never move
 * in lockstep. The badge of a drawing box shows its live size; the box and its badge fade over the 0.35 s after the
 * release. Distances are measured at the canvas zoom given with the units, because durations follow what the user sees.
 *
 * Teams. A board's units arrive in document order, and each role's units are drawn by the board's cursors of that
 * role: its lead, and helpers numbered from 2. A board's team starts when its first units arrive, and the Layout lead
 * first draws the board's own frame. Units come in groups, one per call or replay that adds them: a unit of a later
 * group waits until every unit of an earlier group on its board finished its reveal, so the same team draws one call
 * after another. Each arrival of new units sets the board's deadline {@link BuildTiming.finishSeconds} after it. Each
 * time the board's units are planned, on an arrival or a change, every role gets as many cursors as its work needs to
 * end by the deadline: the time its cursors spend on its waiting units of every group, each unit's flight, drag, and
 * rest, divided by the time left, rounded up, at least 1 and at most {@link BuildTiming.cursorLimit}, and the limit
 * once the deadline passed; a role with little work so ends early and is never slowed to the deadline. The role's
 * waiting units go in document order, each to its cursor that is free first, so helpers draw neighbouring units; a
 * unit keeps its cursor once the cursor departed for it. A helper fades in over the 0.3 s before it departs for its first unit, from
 * near it, fades out once it has no more units, and joins again when the role needs it. Cursor colors come from the
 * palette in order, unique among the cursors on screen while the palette lasts; a color is free again once its cursor
 * faded out, and a helper joining again takes the next free color when a cursor on screen has its own.
 *
 * Pace. Cursors draw at {@link BuildTiming.speed} whether units still arrive, the drawing completed, or units replay;
 * more cursors, not a faster pace, end the drawing near its deadline. Only once more than
 * {@link BuildTiming.lagSeconds} of animation wait, as when the cursor limit binds, does the pace rise, smoothly, up to
 * {@link BuildTiming.catchUpLimit} times. With reduced motion there are no cursors and every unit is revealed when it
 * arrives.
 */
import { BOARD_UNIT, BUILD_ROLES, UNIT_ROLES, type BuildRole, type BuildUnit, type UnitKind } from './units.ts'

/** Pace of the animation and the size of each board's team; each value is a Config field (see the package Config). */
export interface BuildTiming {
  /** Animation seconds per real second at the normal pace. */
  readonly speed: number
  /** Largest factor the pace rises to while it catches up with a large backlog. */
  readonly catchUpLimit: number
  /** Animation seconds of drawing waiting beyond which the pace starts to rise. */
  readonly lagSeconds: number
  /** Animation seconds after units arrive on a board by which its drawing should end. */
  readonly finishSeconds: number
  /** Most cursors of one role on one board: its lead and its helpers; 1 means no helpers. */
  readonly cursorLimit: number
}

/** What one scheduler plays. */
export interface SchedulerOptions extends BuildTiming {
  /** Cursor colors, as CSS colors, assigned in order. */
  readonly palette: BuildPalette
  /** Whether the user asked for reduced motion: no cursors, and units revealed at once. */
  readonly reducedMotion: boolean
}

/** A board the scheduler draws on. */
export interface BuildBoard {
  readonly id: string
  /** Name shown in cursor labels and status. */
  readonly name: string
  readonly width: number
  /** First-screen height; the board-frame unit has this height. */
  readonly height: number
}

/** A rectangle in a board's CSS pixels. */
export interface BuildRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * Place of a cursor among its board's cursors of its role: 1 for the lead, 2 and up for helpers, whose names carry the
 * number.
 */
export type CursorRank = number

/** One cursor at one frame. */
export interface CursorView {
  readonly board: string
  readonly role: BuildRole
  readonly rank: CursorRank
  readonly color: string
  /** Name of the cursor's board, for a lead's label `<board> · <role>`. */
  readonly boardName: string
  /** Tip position in the board's CSS pixels. */
  readonly x: number
  readonly y: number
  /** Offset of the tip in screen pixels, added after the canvas transform. */
  readonly offsetX: number
  readonly offsetY: number
  /** Size factor: 0.88 while pressed, otherwise 1. */
  readonly scale: number
  readonly opacity: number
}

/** A unit drawn or revealing at one frame. */
export interface UnitView {
  readonly board: string
  readonly id: string
  readonly color: string
  /** `drawing` while the cursor drags its box, `revealing` while its content wipes in. */
  readonly phase: 'drawing' | 'revealing'
  /** The box: the dragged part while drawing, the whole unit after. */
  readonly rect: BuildRect
  /** Wipe progress from 0 to 1, eased; 0 while drawing. */
  readonly reveal: number
  /** Opacity of the dashed box: 1 while drawing, fading out over the 0.35 s after the release. */
  readonly opacity: number
}

/** The size badge of a box being drawn or just released. */
export interface BadgeView {
  readonly board: string
  /** The unit's id. */
  readonly id: string
  readonly color: string
  /** Bottom-right corner of the box, in the board's CSS pixels. */
  readonly x: number
  readonly y: number
  /** Size shown, in whole CSS pixels. */
  readonly width: number
  readonly height: number
  /** The unit's whole size in CSS pixels, which decides whether the badge fits (see {@link badgeFits}). */
  readonly unit: Pick<BuildRect, 'width' | 'height'>
  readonly opacity: number
}

/** A cursor shown as an avatar next to its board's name. */
export interface AvatarView {
  readonly role: BuildRole
  readonly rank: CursorRank
  readonly color: string
}

/**
 * What one cursor is doing:
 *
 * - `waiting`: its first unit has not started.
 * - `drawing`: it draws or reveals `kind` in `section`.
 * - `between`: it finished its units so far and waits for more.
 * - `done`: the drawing completed and it finished all `count` units.
 */
export type CursorStatus =
  | { readonly state: 'waiting' | 'between' | 'done'; readonly count: number }
  | { readonly state: 'drawing'; readonly count: number; readonly kind: UnitKind; readonly section?: string }

/** One cursor's status line. */
export interface StatusView {
  readonly board: string
  readonly role: BuildRole
  readonly rank: CursorRank
  readonly color: string
  readonly status: CursorStatus
}

/** One board's progress. */
export interface BoardView {
  readonly id: string
  readonly name: string
  readonly width: number
  /** Cursors working on the board now, in role order, each role's lead before its helpers. */
  readonly avatars: readonly AvatarView[]
  /** Units whose reveal finished, and all units, the board frame included. */
  readonly drawn: number
  readonly total: number
}

/** A unit whose box was released at a frame, so its content starts to reveal; `ms` is the wipe's real duration. */
export interface RevealEvent {
  readonly board: string
  readonly id: string
  readonly ms: number
}

/** Everything to draw at one frame. */
export interface BuildFrame {
  /** Animation clock, in seconds. */
  readonly time: number
  readonly cursors: readonly CursorView[]
  readonly units: readonly UnitView[]
  readonly badges: readonly BadgeView[]
  readonly boards: readonly BoardView[]
  /** Every cursor that had work, by board, in role order, each role's lead before its helpers. */
  readonly status: readonly StatusView[]
  /** Units released since the previous frame, in release order. */
  readonly reveals: readonly RevealEvent[]
  /** Whether the drawing completed and every cursor finished and faded out. */
  readonly done: boolean
}

/** Detailed state of one unit at the last frame, for consumers that follow a single unit. */
export interface UnitState {
  readonly phase: 'waiting' | 'drawing' | 'revealing' | 'shown'
  /** The box as drawn now; zero-sized while waiting. */
  readonly rect: BuildRect
  readonly reveal: number
  readonly released: boolean
}

/** Cursor colors, at least one. */
export type BuildPalette = readonly [string, ...string[]]

/** Planned times of one unit, in animation seconds. */
export interface UnitTimeline {
  readonly depart: number
  readonly press: number
  readonly release: number
  readonly done: number
}

/** Longest step of the animation clock per frame, in real seconds, so a stalled tab does not jump. */
const MAX_FRAME_SECONDS = 0.1
/** How fast the catch-up factor follows its target, per second. */
const PACE_RATE = 1
/** Screen offset of the point a cursor enters from, relative to its first start corner. */
const ENTRY_X = -130
const ENTRY_Y = -90
/** Seconds after its last reveal before a cursor of a completed drawing fades, and the fade's length. */
const FADE_DELAY = 0.4
const FADE_SECONDS = 0.5
/** Seconds a cursor fades in for before it departs for the unit it enters with. */
const FADE_IN = 0.3
/** Seconds the dashed box and its size badge take to fade after the release. */
const RELEASE_FADE = 0.35

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value))
const unit01 = (value: number): number => clamp(value, 0, 1)
const inOutCubic = (p: number): number => p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2
const outCubic = (p: number): number => 1 - (1 - p) ** 3

/**
 * Drag progress at drag time q: in-out cubic over a time warp of q^0.85, plus an overshoot bump near the end.
 * @param q - drag time from 0 to 1.
 * @returns the share of the way from the start corner to the end corner: 0 at q = 0, 1 at q = 1, briefly past 1 near the end.
 */
export function dragEase(q: number): number {
  return inOutCubic(unit01(q) ** 0.85) + 0.035 * Math.sin(Math.PI * unit01((q - 0.55) / 0.45))
}

/**
 * A number from 0 to 1 that depends only on the text, for per-unit variation.
 * @param text - any text.
 * @returns the text's FNV-1a hash scaled to [0, 1).
 */
export function hash01(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) / 0x1_0000_0000
}

/**
 * Whether a box is large enough on screen to carry its size badge.
 * @param rect - the unit's rectangle in CSS pixels.
 * @param zoom - the canvas scale.
 * @returns true for boxes at least 90 by 18 screen pixels.
 */
export function badgeFits(rect: Pick<BuildRect, 'width' | 'height'>, zoom: number): boolean {
  return rect.width * zoom >= 90 && rect.height * zoom >= 18
}

/** How a unit's box is dragged. */
type Shape = 'box' | 'hbar' | 'vbar'

/** Fixed times of a planned unit, on the animation clock. */
interface Plan {
  /** The cursor leaves for the start corner. */
  readonly depart: number
  /** The cursor presses at the start corner. */
  readonly press: number
  /** The cursor releases at the end corner. */
  readonly release: number
  /** The reveal finishes. */
  readonly done: number
  /** Where the cursor departs from, in board pixels. */
  readonly fromX: number
  readonly fromY: number
  /** Bend of the flight curve. */
  readonly curve: number
  /** Rest after the release before the cursor may depart again. */
  readonly rest: number
}

interface Item {
  readonly board: string
  readonly id: string
  /** Group the unit came with; see the module description. */
  readonly group: number
  kind: UnitKind
  rect: BuildRect
  text: number
  section: string | undefined
  /** Animation time the unit arrived. */
  readonly arrival: number
  /** Canvas zoom the unit arrived at. */
  readonly zoom: number
  plan: Plan | undefined
  /** The cursor that draws the unit, set with its plan. */
  cursor: Cursor | undefined
  revealed: boolean
}

interface Cursor {
  readonly board: string
  readonly role: BuildRole
  readonly rank: CursorRank
  readonly index: number
  color: string
  /** The units it departed for, then the units planned for it, in the order it draws them. */
  items: Item[]
  faded: boolean
  /**
   * Index of the unit the cursor fades in for: 0, or its first unit after it faded out and the drawing reopened or,
   * for a helper, after it faded out and joined again. Units before it are not shown.
   */
  enter: number
  /** For a helper, the earliest departure for the unit it fades in for: 0.3 s after it joined. */
  since: number
}

/**
 * When a cursor is free for its next unit, and where it is; a cursor without a place enters near the unit, departing
 * up to 0.3 s after `t` by the unit's hash.
 */
interface Free {
  readonly t: number
  readonly at: { readonly x: number; readonly y: number } | undefined
}

/** One of the cursors a role's waiting units go to while they are planned. */
interface Seat {
  /** Undefined for a helper not created yet, which is created with its first unit. */
  cursor: Cursor | undefined
  readonly rank: CursorRank
  free: Free
}

interface Board {
  spec: BuildBoard
  readonly items: Map<string, Item>
  /** Cursors of each role that had work, by rank: the lead first. */
  readonly teams: Map<BuildRole, Cursor[]>
  /** Animation time the board's drawing should end by: the finish time after its last arrival of new units. */
  deadline: number
}

function shapeOf(item: Item): Shape {
  if (item.kind !== 'bar' && item.kind !== 'divider' && item.kind !== 'meter') return 'box'
  return item.rect.width >= item.rect.height ? 'hbar' : 'vbar'
}

/** Start and end corners of a unit's drag. */
function corners(item: Item): readonly [number, number, number, number] {
  const { x, y, width, height } = item.rect
  return shapeOf(item) === 'vbar' ? [x, y + height, x + width, y] : [x, y, x + width, y + height]
}

/** Real seconds of a unit's reveal on the animation clock: by text length, or a fixed time without text. */
function revealSeconds(item: Item): number {
  return item.text > 0 ? clamp(0.2 + item.text * 0.014, 0.25, 0.8) : 0.32
}

/** The point a cursor enters from before it departs for a unit: up and to the left of its start corner on screen. */
function entryPoint(item: Item): { x: number; y: number } {
  const [sx, sy] = corners(item)
  return { x: sx + ENTRY_X / item.zoom, y: sy + ENTRY_Y / item.zoom }
}

/**
 * Seconds a cursor spends on a unit before it may leave for the next: its flight from a point, by on-screen distance,
 * its drag, by on-screen diagonal, and its rest, by the unit's hash.
 */
function steps(item: Item, from: { x: number; y: number }): { flight: number; drag: number; rest: number } {
  const [sx, sy] = corners(item)
  const z = item.zoom
  const diagonal = Math.hypot(item.rect.width, shapeOf(item) === 'hbar' ? 0 : item.rect.height) * z
  return {
    flight: clamp(0.2 + Math.hypot(sx - from.x, sy - from.y) * z / 1000, 0.22, 0.75),
    drag: clamp(0.22 + diagonal / 1200, 0.26, 0.7),
    rest: 0.06 + hash01(`${item.board}/${item.id}#rest`) * 0.12,
  }
}

/** Plan one unit once its cursor is free, the barrier passed, and not before now; returns when the cursor is free next. */
function planUnit(item: Item, free: Free, barrier: number, time: number): { readonly plan: Plan; readonly next: Free } {
  const [, , ex, ey] = corners(item)
  const seed = `${item.board}/${item.id}`
  const jitter = hash01(seed) * 0.3
  const from = free.at ?? entryPoint(item)
  const depart = Math.max(free.at === undefined ? free.t + jitter : free.t, item.arrival + jitter, time, barrier)
  const { flight, drag, rest } = steps(item, from)
  const press = depart + flight
  const release = press + drag
  const curve = (hash01(`${seed}#curve`) - 0.5) * 0.7
  return {
    plan: { depart, press, release, done: release + revealSeconds(item), fromX: from.x, fromY: from.y, curve, rest },
    next: { t: release + rest, at: { x: ex, y: ey } },
  }
}

/**
 * Seconds of cursor time a role's waiting units take: each unit's flight from the one before in order, the first's
 * from its entry point, its drag, and its rest. A cursor leaves while the unit reveals, so reveals add nothing.
 */
function workOf(queue: readonly Item[]): number {
  let work = 0
  let from: { x: number; y: number } | undefined
  for (const item of queue) {
    const { flight, drag, rest } = steps(item, from ?? entryPoint(item))
    work += flight + drag + rest
    const [, , x, y] = corners(item)
    from = { x, y }
  }
  return work
}

/**
 * Scheduler of an artifact's build animation. Every method takes the current time in milliseconds on any monotonic
 * clock, which must not go back.
 */
export class BuildScheduler {
  private readonly boards = new Map<string, Board>()
  private readonly cursors: Cursor[] = []
  private clock = 0
  private last: number | undefined
  private pace = 1
  /** Animation time the drawing completed at. */
  private completedAt: number | undefined
  private pendingReveals: RevealEvent[] = []
  private state = new Map<string, UnitState>()

  /** @param options - timing, palette, and reduced motion. */
  constructor(private readonly options: SchedulerOptions) {}

  /**
   * Add a board, once, before its units. With `frame`, the board's Layout cursor first draws the board's frame.
   * @param board - id, name, and size.
   * @param now - current time in milliseconds.
   * @param frame - whether the board's own frame is drawn, as for a board the call creates.
   * @param zoom - canvas scale, which sets the on-screen distances the frame is planned with.
   * @param group - group of the board's frame unit; see {@link BuildScheduler.units}.
   */
  board(board: BuildBoard, now: number, frame: boolean, zoom: number, group = 0): void {
    if (this.boards.has(board.id)) return
    this.tick(now)
    this.boards.set(board.id, { spec: board, items: new Map(), teams: new Map(), deadline: this.clock })
    if (frame) {
      this.add(board.id, [{ id: BOARD_UNIT, kind: 'board', x: 0, y: 0, width: board.width, height: board.height, text: 0, digest: '00000000' }], [], zoom, group)
    }
  }

  /**
   * Rename a board and change the width its labels show, as when a named board takes over the board a call drafted
   * before it named any; the board's planned units stay.
   * @param board - board id, added before.
   * @param name - the new name.
   * @param width - the new width shown.
   */
  rename(board: string, name: string, width: number): void {
    const known = this.boards.get(board)
    if (known !== undefined) known.spec = { ...known.spec, name, width }
  }

  /**
   * Add a board's new units, update the units whose fields changed, and drop removed ones. A unit already started keeps
   * its times and follows its new rectangle; a unit not yet started is planned again. New units move the board's
   * deadline to the finish time after now.
   * @param board - board id, added before.
   * @param units - new and changed units in document order.
   * @param removed - ids of units that left the page.
   * @param now - current time in milliseconds.
   * @param zoom - canvas scale, which sets the on-screen distances new units are planned with.
   * @param group - the new units' group, such as the order of the call that adds them; a unit of a later group starts
   *   only after every unit of an earlier group on the board finished its reveal. A changed unit keeps its group.
   */
  units(board: string, units: readonly BuildUnit[], removed: readonly string[], now: number, zoom: number, group = 0): void {
    this.tick(now)
    this.add(board, units, removed, zoom, group)
  }

  /**
   * Mark the drawing complete: no more units arrive, so each cursor fades out once it finished its units. The rest of
   * the drawing keeps its pace.
   * @param now - current time in milliseconds.
   */
  complete(now: number): void {
    if (this.completedAt !== undefined) return
    this.tick(now)
    this.completedAt = this.clock
  }

  /**
   * Take back a completion, as when another call joins a drawing that has not finished: cursors stay instead of fading,
   * and a cursor that already faded out fades in again before its next unit. Without a completion it does nothing.
   * @param now - current time in milliseconds.
   */
  reopen(now: number): void {
    if (this.completedAt === undefined) return
    this.tick(now)
    for (const cursor of this.cursors) {
      if (this.fadeOut(cursor, this.clock) === 0) {
        cursor.enter = cursor.items.length
        cursor.faded = true
      }
    }
    this.completedAt = undefined
  }

  /**
   * Advance to a time and describe the frame.
   * @param now - current time in milliseconds.
   * @returns the cursors, boxes, badges, board progress, status, and the units released since the last frame.
   */
  frame(now: number): BuildFrame {
    this.tick(now)
    const time = this.clock
    const reveals = this.collectReveals()
    const state = new Map<string, UnitState>()
    const units: UnitView[] = []
    const badges: BadgeView[] = []
    const reduced = this.options.reducedMotion
    for (const board of this.boards.values()) {
      for (const item of board.items.values()) {
        const view = reduced ? shown(item) : this.unitState(item, time)
        state.set(`${item.board}\n${item.id}`, view)
        if (reduced || view.phase === 'waiting' || view.phase === 'shown') continue
        const color = (item.cursor as Cursor).color
        const plan = item.plan as Plan
        // The box and its badge fade together after the release, as the box's colors ease to the page's.
        const opacity = view.phase === 'drawing' ? 1 : unit01(1 - (time - plan.release) / RELEASE_FADE)
        units.push({ board: item.board, id: item.id, color, phase: view.phase, rect: view.rect, reveal: view.reveal, opacity })
        if (opacity > 0) {
          const shownRect = view.phase === 'drawing' ? view.rect : item.rect
          badges.push({
            board: item.board, id: item.id, color, opacity, unit: { width: item.rect.width, height: item.rect.height },
            x: shownRect.x + shownRect.width, y: shownRect.y + shownRect.height,
            width: Math.round(shownRect.width), height: Math.round(shownRect.height),
          })
        }
      }
    }
    this.state = state
    const cursors = reduced ? [] : this.cursors.flatMap(cursor => this.cursorView(cursor, time))
    const boards = [...this.boards.values()].map(board => this.boardView(board, time))
    const status = [...this.boards.values()].flatMap(board => teamOf(board).map(cursor => ({
      board: cursor.board, role: cursor.role, rank: cursor.rank, color: cursor.color, status: this.status(cursor, time),
    })))
    return { time, cursors, units, badges, boards, status, reveals, done: this.isDone(time) }
  }

  /**
   * State of one unit at the last frame.
   * @param board - board id.
   * @param id - unit id.
   * @returns the unit's phase, box, and reveal progress, or undefined for a unit not known at the last frame.
   */
  unit(board: string, id: string): UnitState | undefined {
    return this.state.get(`${board}\n${id}`)
  }

  /**
   * Planned times of one unit on the animation clock.
   * @param board - board id.
   * @param id - unit id.
   * @returns when its cursor departs for it, presses, releases, and its reveal ends; undefined for an unknown unit.
   */
  timeline(board: string, id: string): UnitTimeline | undefined {
    const plan = this.boards.get(board)?.items.get(id)?.plan
    return plan === undefined ? undefined : { depart: plan.depart, press: plan.press, release: plan.release, done: plan.done }
  }

  private tick(now: number): void {
    const last = this.last ?? now
    this.last = now
    const dt = Math.min(MAX_FRAME_SECONDS, Math.max(0, now - last) / 1000)
    const end = this.end()
    const { speed, lagSeconds, catchUpLimit } = this.options
    if (this.clock >= end) {
      // Nothing waits: cursors idle at the normal pace.
      this.pace = 1
    } else {
      const lag = end - this.clock
      const target = lag > lagSeconds ? Math.min(catchUpLimit, 1 + (lag - lagSeconds) / lagSeconds) : 1
      this.pace += (target - this.pace) * (1 - Math.exp(-dt * PACE_RATE))
    }
    this.clock += dt * speed * this.pace
  }

  /** Animation time at which every planned unit finished its reveal. */
  private end(): number {
    let end = this.clock
    for (const cursor of this.cursors) {
      const lastItem = cursor.items.at(-1)
      if (lastItem?.plan !== undefined) end = Math.max(end, lastItem.plan.done)
    }
    return end
  }

  private add(boardId: string, units: readonly BuildUnit[], removed: readonly string[], zoom: number, group: number): void {
    const board = this.boards.get(boardId)
    if (board === undefined) return
    let touched = false
    for (const id of removed) {
      const item = board.items.get(id)
      if (item === undefined) continue
      board.items.delete(id)
      const cursor = item.cursor as Cursor
      const index = cursor.items.indexOf(item)
      cursor.items.splice(index, 1)
      if (index < cursor.enter) cursor.enter -= 1
      touched = true
    }
    for (const unit of units) {
      const known = board.items.get(unit.id)
      if (known !== undefined) {
        const rectChanged = known.rect.x !== unit.x || known.rect.y !== unit.y
          || known.rect.width !== unit.width || known.rect.height !== unit.height
        known.rect = { x: unit.x, y: unit.y, width: unit.width, height: unit.height }
        known.text = unit.text
        known.section = unit.section
        // A unit keeps the cursor it was given; a changed kind only changes its status and its drag shape.
        known.kind = UNIT_ROLES[unit.kind] === UNIT_ROLES[known.kind] ? unit.kind : known.kind
        touched ||= rectChanged
        continue
      }
      const item: Item = {
        board: boardId, id: unit.id, group, kind: unit.kind, rect: { x: unit.x, y: unit.y, width: unit.width, height: unit.height },
        text: unit.text, section: unit.section, arrival: this.clock, zoom, plan: undefined, cursor: undefined, revealed: false,
      }
      board.items.set(unit.id, item)
      this.lead(board, UNIT_ROLES[unit.kind])
      board.deadline = this.clock + this.options.finishSeconds
      touched = true
      if (this.options.reducedMotion) this.pendingReveals.push({ board: boardId, id: unit.id, ms: 0 })
    }
    if (touched) this.replan(board)
  }

  /** Create the board's lead of a role, with the next free palette color, unless it has one. */
  private lead(board: Board, role: BuildRole): void {
    if (!board.teams.has(role)) board.teams.set(role, [this.recruit(board, role, 1)])
  }

  /** A new cursor of the board, of a role and rank, with the next free palette color. */
  private recruit(board: Board, role: BuildRole, rank: CursorRank): Cursor {
    const cursor: Cursor = {
      board: board.spec.id, role, rank, index: this.cursors.length, color: this.freeColor(undefined), items: [], faded: false,
      enter: 0, since: 0,
    }
    this.cursors.push(cursor)
    return cursor
  }

  /** The first palette color no other cursor on screen has; past the palette, colors repeat in order. */
  private freeColor(self: Cursor | undefined): string {
    const used = new Set(this.cursors.filter(cursor => cursor !== self && !cursor.faded).map(cursor => cursor.color))
    const { palette } = this.options
    const reuse = this.cursors.length % palette.length
    return palette.find(candidate => !used.has(candidate))
      ?? palette.reduce((chosen, candidate, index) => (index === reuse ? candidate : chosen), palette[0])
  }

  /**
   * Plan again every unit of the board that has not departed yet. Each cursor keeps the units it departed for; each
   * role gets its cursors for the work left (see {@link BuildScheduler.crew}), and the waiting units of each group, after
   * every unit of the earlier groups on the board, go in order to their role's cursor free first.
   */
  private replan(board: Board): void {
    const time = this.clock
    const seats = new Map<Cursor, Free>()
    for (const cursor of teamOf(board)) {
      const planned = cursor.items.length
      cursor.items = cursor.items.filter(item => (item.plan as Plan).depart <= time)
      cursor.enter = Math.min(cursor.enter, cursor.items.length)
      const last = cursor.items.at(-1)
      if (cursor.rank === 1) {
        // A lead goes on from its last unit, also once it faded out; before its first unit it enters as units arrive.
        seats.set(cursor, last === undefined ? { t: Number.NEGATIVE_INFINITY, at: undefined } : freeAfter(last))
      } else if (planned > cursor.items.length || (last !== undefined && time < (last.plan as Plan).done + FADE_DELAY + FADE_SECONDS)) {
        // A helper on screen, or joined and about to enter, goes on from its last unit or keeps the time it enters at.
        seats.set(cursor, last !== undefined && cursor.items.length > cursor.enter ? freeAfter(last) : { t: cursor.since, at: undefined })
      }
    }
    // Waiting units in the order they are planned: by group, then in the order they arrived.
    const waiting = [...board.items.values()].filter(item => item.plan === undefined || item.plan.depart > time)
      .sort((a, b) => a.group - b.group)
    const crews = new Map<BuildRole, Seat[]>()
    for (const role of BUILD_ROLES) {
      const queue = waiting.filter(item => UNIT_ROLES[item.kind] === role)
      if (queue.length > 0) crews.set(role, this.crew(board, role, queue, seats, time))
    }
    const groups = [...new Set(waiting.map(item => item.group))]
    for (const group of groups) {
      // Every unit of an earlier group has its plan: it started, or it was planned earlier in this loop.
      let barrier = 0
      for (const item of board.items.values()) {
        if (item.group < group) barrier = Math.max(barrier, (item.plan as Plan).done)
      }
      for (const [role, crew] of crews) {
        for (const item of waiting) {
          if (item.group === group && UNIT_ROLES[item.kind] === role) this.give(board, role, item, crew, seats, barrier, time)
        }
      }
    }
  }

  /**
   * The cursors a role's waiting units on a board go to: as many as their work (see {@link workOf}) needs to end by the
   * board's deadline, rounded up, at least 1 and at most the cursor limit, which is also the count once the deadline
   * passed. The lead comes first, then the role's helpers on screen, then those not on screen, by rank, then new ones.
   * @param seats - when and where each cursor on screen is free next.
   */
  private crew(board: Board, role: BuildRole, queue: readonly Item[], seats: ReadonlyMap<Cursor, Free>, time: number): Seat[] {
    const team = board.teams.get(role) as Cursor[]
    const limit = this.options.reducedMotion ? 1 : this.options.cursorLimit
    const left = board.deadline - time
    const count = left > 0 ? clamp(Math.ceil(workOf(queue) / left), 1, limit) : limit
    const entering: Free = { t: time + FADE_IN, at: undefined }
    const chosen = [...team.filter(cursor => seats.has(cursor)), ...team.filter(cursor => !seats.has(cursor))]
      .slice(0, count)
      .map((cursor): Seat => ({ cursor, rank: cursor.rank, free: seats.get(cursor) ?? entering }))
    for (let rank = team.length + 1; chosen.length < count; rank++) chosen.push({ cursor: undefined, rank, free: entering })
    return chosen.sort((a, b) => a.rank - b.rank)
  }

  /**
   * Plan a waiting unit for the cursor of its role's crew free first, the lower rank on a tie. A helper joins with its
   * first unit: it is created, or, not on screen, fades in near the unit in a free color.
   * @param seats - when and where each cursor on screen is free next; a helper joining is added.
   */
  private give(
    board: Board, role: BuildRole, item: Item, crew: readonly Seat[], seats: Map<Cursor, Free>, barrier: number, time: number,
  ): void {
    const seat = crew.reduce((first, candidate) => (candidate.free.t < first.free.t ? candidate : first))
    const { plan, next } = planUnit(item, seat.free, barrier, time)
    seat.free = next
    let cursor = seat.cursor
    if (cursor === undefined) {
      cursor = this.recruit(board, role, seat.rank)
      const team = board.teams.get(role) as Cursor[]
      team.push(cursor)
      team.sort((a, b) => a.rank - b.rank)
      seat.cursor = cursor
    }
    if (!seats.has(cursor)) {
      cursor.enter = cursor.items.length
      cursor.since = time + FADE_IN
      const clash = this.cursors.some(other => other !== cursor && !other.faded && other.color === cursor.color)
      if (clash) cursor.color = this.freeColor(cursor)
      seats.set(cursor, next)
    }
    item.plan = plan
    item.cursor = cursor
    cursor.items.push(item)
    cursor.faded = false
  }

  /** Point of the drag at a time. */
  private dragPoint(item: Item, time: number): { x: number; y: number } {
    const plan = item.plan as Plan
    const [sx, sy, ex, ey] = corners(item)
    const f = dragEase((time - plan.press) / (plan.release - plan.press))
    return { x: sx + (ex - sx) * f, y: sy + (ey - sy) * f }
  }

  private unitState(item: Item, time: number): UnitState {
    const plan = item.plan as Plan
    if (time < plan.press) return { phase: 'waiting', rect: { ...item.rect, width: 0, height: 0 }, reveal: 0, released: false }
    if (time < plan.release) {
      const [sx, sy] = corners(item)
      const point = this.dragPoint(item, time)
      const rect = shapeOf(item) === 'hbar'
        ? { x: Math.min(sx, point.x), y: item.rect.y, width: Math.abs(point.x - sx), height: item.rect.height }
        : { x: Math.min(sx, point.x), y: Math.min(sy, point.y), width: Math.abs(point.x - sx), height: Math.abs(point.y - sy) }
      return { phase: 'drawing', rect, reveal: 0, released: false }
    }
    const reveal = outCubic(unit01((time - plan.release) / (plan.done - plan.release)))
    return { phase: reveal < 1 ? 'revealing' : 'shown', rect: item.rect, reveal, released: true }
  }

  /** Units released since the last frame, with their reveal's real duration at the current pace. */
  private collectReveals(): RevealEvent[] {
    const out = this.pendingReveals
    this.pendingReveals = []
    if (this.options.reducedMotion) return out
    const released: Item[] = []
    for (const board of this.boards.values()) {
      for (const item of board.items.values()) {
        if (!item.revealed && item.plan !== undefined && item.plan.release <= this.clock) released.push(item)
      }
    }
    released.sort((a, b) => (a.plan as Plan).release - (b.plan as Plan).release)
    const rate = this.options.speed * this.pace
    for (const item of released) {
      item.revealed = true
      const plan = item.plan as Plan
      // A unit released before this frame has already used part of its reveal.
      const left = Math.max(0, plan.done - Math.max(plan.release, this.clock))
      out.push({ board: item.board, id: item.id, ms: Math.round(left / rate * 1000) })
    }
    return out
  }

  private cursorView(cursor: Cursor, time: number): CursorView[] {
    // Every unit has its plan once added; a cursor waiting to enter again shows nothing.
    const entry = cursor.items[cursor.enter]
    if (entry === undefined) return []
    let current: Item | undefined
    let previous: Item | undefined
    for (const item of cursor.items.slice(cursor.enter)) {
      if ((item.plan as Plan).depart > time) break
      previous = current
      current = item
    }
    let x: number
    let y: number
    let offsetX = 0
    let offsetY = 0
    let scale = 1
    if (current === undefined) {
      const plan = entry.plan as Plan
      x = plan.fromX
      y = plan.fromY
    } else {
      const plan = current.plan as Plan
      const [sx, sy, ex, ey] = corners(current)
      if (time < plan.press) {
        const p = inOutCubic(unit01((time - plan.depart) / (plan.press - plan.depart)))
        const dx = sx - plan.fromX
        const dy = sy - plan.fromY
        const cx = plan.fromX + dx / 2 - dy * plan.curve
        const cy = plan.fromY + dy / 2 + dx * plan.curve
        x = (1 - p) * (1 - p) * plan.fromX + 2 * (1 - p) * p * cx + p * p * sx
        y = (1 - p) * (1 - p) * plan.fromY + 2 * (1 - p) * p * cy + p * p * sy
        // The flight leaves from where the idle cursor drifted to, so the cursor never jumps.
        if (previous !== undefined) {
          const idle = idleOffset((previous.plan as Plan).release, plan.depart, cursor.index)
          offsetX = idle.x * (1 - p)
          offsetY = idle.y * (1 - p)
        }
      } else if (time < plan.release) {
        ({ x, y } = this.dragPoint(current, time))
      } else {
        x = ex
        y = ey
        ;({ x: offsetX, y: offsetY } = idleOffset(plan.release, time, cursor.index))
      }
      scale = 1 - 0.12 * unit01((time - plan.press) / 0.08) * unit01((plan.release + 0.1 - time) / 0.1)
    }
    const lastPlan = (cursor.items.at(-1) as Item).plan as Plan
    const fadeIn = unit01((time - (entry.plan as Plan).depart + FADE_IN) / FADE_IN)
    const opacity = fadeIn * this.fadeOut(cursor, time)
    if (opacity === 0 && time > lastPlan.done) cursor.faded = true
    if (opacity === 0) return []
    const board = this.boards.get(cursor.board) as Board
    return [{
      board: cursor.board, role: cursor.role, rank: cursor.rank, color: cursor.color, boardName: board.spec.name,
      x, y, offsetX, offsetY, scale, opacity,
    }]
  }

  /**
   * Opacity of a cursor as it leaves: 1 until shortly after its last reveal, then fading to 0; a lead stays while the
   * drawing has not completed, and leaves no sooner than its completion.
   */
  private fadeOut(cursor: Cursor, time: number): number {
    const lastDone = cursor.items.at(-1)?.plan?.done ?? Number.NEGATIVE_INFINITY
    let end = lastDone
    if (cursor.rank === 1) {
      if (this.completedAt === undefined) return 1
      end = Math.max(lastDone, this.completedAt)
    }
    return unit01(1 - (time - end - FADE_DELAY) / FADE_SECONDS)
  }

  private busy(cursor: Cursor, time: number): Item | undefined {
    let found: Item | undefined
    for (const item of cursor.items) {
      if (item.plan !== undefined && item.plan.depart <= time && time < item.plan.done) found = item
    }
    return found
  }

  private boardView(board: Board, time: number): BoardView {
    const avatars: AvatarView[] = []
    for (const cursor of teamOf(board)) {
      if (this.options.reducedMotion || this.busy(cursor, time) === undefined) continue
      avatars.push({ role: cursor.role, rank: cursor.rank, color: cursor.color })
    }
    let drawn = 0
    for (const item of board.items.values()) {
      if (this.options.reducedMotion || (item.plan !== undefined && time >= item.plan.done)) drawn += 1
    }
    return { id: board.spec.id, name: board.spec.name, width: board.spec.width, avatars, drawn, total: board.items.size }
  }

  private status(cursor: Cursor, time: number): CursorStatus {
    const count = cursor.items.filter(item => this.options.reducedMotion || (item.plan !== undefined && time >= item.plan.done)).length
    const current = this.options.reducedMotion ? undefined : this.busy(cursor, time)
    if (current !== undefined) {
      return { state: 'drawing', count, kind: current.kind, ...current.section === undefined ? {} : { section: current.section } }
    }
    if (count === cursor.items.length && this.completedAt !== undefined) return { state: 'done', count }
    const started = this.options.reducedMotion || (cursor.items[0]?.plan !== undefined && cursor.items[0].plan.depart <= time)
    return { state: started ? 'between' : 'waiting', count }
  }

  private isDone(time: number): boolean {
    const completedAt = this.completedAt
    if (completedAt === undefined) return false
    if (this.options.reducedMotion) return true
    return this.cursors.every((cursor) => {
      const lastPlan = cursor.items.at(-1)?.plan
      return lastPlan === undefined || time >= Math.max(lastPlan.done, completedAt) + FADE_DELAY + FADE_SECONDS
    })
  }
}

/**
 * Screen offset of an idle cursor from the end corner it released at: a drift of 14, 12 pixels over 0.4 s, then a
 * gentle sway that differs per cursor.
 */
function idleOffset(release: number, time: number, index: number): { x: number; y: number } {
  const drift = outCubic(unit01((time - release) / 0.4))
  const sway = unit01((time - release - 0.25) / 0.6)
  return {
    x: 14 * drift + Math.sin(time * 1.9 + index * 2.1) * 3 * sway,
    y: 12 * drift + Math.cos(time * 1.4 + index * 1.3) * 2.5 * sway,
  }
}

/** Every cursor of a board, in role order, each role's lead before its helpers. */
function teamOf(board: Board): Cursor[] {
  return BUILD_ROLES.flatMap(role => board.teams.get(role) ?? [])
}

/** When and where a cursor is free after a unit: its rest after the release, at the unit's end corner. */
function freeAfter(item: Item): Free {
  const plan = item.plan as Plan
  const [, , x, y] = corners(item)
  return { t: plan.release + plan.rest, at: { x, y } }
}

function shown(item: Item): UnitState {
  return { phase: 'shown', rect: item.rect, reveal: 1, released: true }
}
