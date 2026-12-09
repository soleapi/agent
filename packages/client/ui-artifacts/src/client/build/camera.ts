/**
 * Camera of the build animation: where the canvas looks while cursors draw, and how it moves there. Until the first unit
 * other than a board's frame starts, and once the animation ends, the camera shows every board of the build. In
 * between, its zoom and horizontal centre frame the boards whose team started and that still have units to draw, with
 * them filling three quarters of the viewport's width, at most at 100%, so they change only when a board starts or
 * finishes; while no board has units left, the framing stays. Vertically the camera follows one lead board, the board
 * with the most units left when it is chosen, the first on a tie, until that board finishes. It holds the topmost of
 * the lead's cursors a quarter down the viewport, and moves only once that cursor leaves the band from 15% to 60% of
 * the viewport's height; cursors fly from unit to unit without gaps, unlike the units being drawn, so the camera does
 * not bob between sections as units start and end. The other boards draw on wherever their units are. A
 * board whose frame starts later never refits the view. The camera eases its zoom in log space and its centre linearly
 * toward its goal, as the approved prototype does, so it never jumps. The follower is deterministic and clock-free: its
 * goal depends only on the frames it was given.
 */
import { enclose, type Box } from '../board-arrange.ts'
import { clampZoom } from '../canvas-input.ts'
import type { BoardView, BuildFrame } from './scheduler.ts'
import { BOARD_UNIT } from './units.ts'

/** A canvas view: screen offset of the canvas origin and its scale. */
export interface CameraView { readonly x: number; readonly y: number; readonly zoom: number }

/** A viewport size in screen pixels. */
export interface CameraViewport { readonly width: number; readonly height: number }

/** Share of the viewport's width the framed boards take while the camera follows them. */
const FOCUS_WIDTH = 0.75
/** Share of the viewport's height above the lead's topmost cursor when the camera moves to it. */
const FOCUS_TOP = 0.25
/** Shares of the viewport's height between which the lead's topmost cursor may move without the camera moving. */
const BAND_TOP = 0.15
const BAND_BOTTOM = 0.6
/** How fast the camera closes on its goal, per second: the share left after t seconds is e^(−rate·t). */
const FOLLOW_RATE = 3
/** Largest frame step the easing takes, in seconds, so a stalled tab does not jump. */
const MAX_STEP = 0.05

/** The view that shows a rectangle whole, as the canvas fits its boards. */
export type CameraFit = (bounds: Box, viewport: CameraViewport) => CameraView

/** Where the camera of one build animation looks, frame after frame; see the module description. */
export class BuildCamera {
  /** Whether a unit other than a board's frame started, which ends the opening view of every board. */
  private following = false
  /** Boards whose team started. */
  private readonly started = new Set<string>()
  /** Boards the zoom and horizontal centre frame. */
  private framed: readonly string[] = []
  /** The board the camera follows vertically. */
  private lead: string | undefined
  /** Canvas y the camera holds a quarter down the viewport. */
  private aim: number | undefined

  /**
   * Take the next frame of the animation and say where the camera should look.
   * @param frame - the newest frame.
   * @param boards - canvas rectangle of each board on the canvas, by board id.
   * @param viewport - viewport size.
   * @param fit - the view that shows a rectangle whole.
   * @returns the goal, or undefined when no board of the frame is on the canvas.
   */
  goal(frame: BuildFrame, boards: ReadonlyMap<string, Box>, viewport: CameraViewport, fit: CameraFit): CameraView | undefined {
    const built = frame.boards.flatMap(board => boards.get(board.id) ?? [])
    if (built.length === 0) return undefined
    for (const unit of frame.units) {
      this.started.add(unit.board)
      if (unit.id !== BOARD_UNIT) this.following = true
    }
    for (const board of frame.boards) {
      if (board.drawn > 0) this.started.add(board.id)
    }
    if (frame.done || !this.following) return fit(enclose(built), viewport)
    const open = frame.boards.filter(board => this.started.has(board.id) && board.drawn < board.total && boards.has(board.id))
    if (open.length > 0) this.framed = open.map(board => board.id)
    if (!open.some(board => board.id === this.lead)) {
      const next = open.reduce<BoardView | undefined>(
        (chosen, board) => (chosen === undefined || board.total - board.drawn > chosen.total - chosen.drawn ? board : chosen),
        undefined,
      )
      if (next !== undefined) this.lead = next.id
    }
    const framed = this.framed.flatMap(id => boards.get(id) ?? [])
    const holding = enclose(framed.length > 0 ? framed : built)
    const zoom = clampZoom(Math.min(1, viewport.width * FOCUS_WIDTH / Math.max(1, holding.width)))
    const lead = this.lead === undefined ? undefined : boards.get(this.lead)
    const cursors = lead === undefined ? [] : frame.cursors.filter(cursor => cursor.board === this.lead)
    if (lead !== undefined && cursors.length > 0) {
      const top = lead.y + Math.min(...cursors.map(cursor => cursor.y))
      // Screen distance of the topmost cursor below the point the camera holds, as a share of the viewport's height.
      const below = (top - (this.aim ?? top)) * zoom / viewport.height
      if (this.aim === undefined || below < BAND_TOP - FOCUS_TOP || below > BAND_BOTTOM - FOCUS_TOP) this.aim = top
    }
    return {
      zoom,
      x: viewport.width / 2 - (holding.x + holding.width / 2) * zoom,
      y: viewport.height * FOCUS_TOP - (this.aim ?? (lead ?? holding).y) * zoom,
    }
  }
}

/**
 * Move the camera one frame toward its goal: the zoom eases in log space and the canvas point at the viewport's centre
 * eases linearly, both by 1 − e^(−3·dt).
 * @param current - the view on screen.
 * @param goal - the goal view.
 * @param seconds - time since the last frame, at most 0.05 s counted.
 * @param viewport - viewport size.
 * @returns the next view.
 */
export function followStep(current: CameraView, goal: CameraView, seconds: number, viewport: CameraViewport): CameraView {
  const k = 1 - Math.exp(-Math.min(MAX_STEP, Math.max(0, seconds)) * FOLLOW_RATE)
  const centre = (view: CameraView): { x: number; y: number } =>
    ({ x: (viewport.width / 2 - view.x) / view.zoom, y: (viewport.height / 2 - view.y) / view.zoom })
  const from = centre(current)
  const to = centre(goal)
  const zoom = Math.exp(Math.log(current.zoom) + (Math.log(goal.zoom) - Math.log(current.zoom)) * k)
  const x = from.x + (to.x - from.x) * k
  const y = from.y + (to.y - from.y) * k
  return { zoom, x: viewport.width / 2 - x * zoom, y: viewport.height / 2 - y * zoom }
}

/**
 * Whether two views look the same on screen.
 * @param a - one view.
 * @param b - another view.
 * @returns true when their offsets differ by under half a pixel and their zooms by under 0.05%.
 */
export function sameView(a: CameraView, b: CameraView): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom / b.zoom - 1) < 0.0005
}
