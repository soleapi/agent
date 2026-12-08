/**
 * Camera of the build animation: where the canvas looks while cursors draw, and how it moves there. When a board's
 * team starts, which is when its Layout cursor draws the board's frame, and once every cursor finished, the camera
 * shows every board of the build; in between it follows the region being drawn, with the boards that hold it filling
 * three quarters of the viewport's width, at most at 100%, and the region's top a quarter down the viewport. It moves
 * by easing its zoom in log space and its centre linearly toward that goal, as the approved prototype does, so it never
 * jumps.
 */
import { enclose, type Box } from '../board-arrange.ts'
import { clampZoom } from '../canvas-input.ts'
import type { BuildFrame } from './scheduler.ts'
import { BOARD_UNIT } from './units.ts'

/** A canvas view: screen offset of the canvas origin and its scale. */
export interface CameraView { readonly x: number; readonly y: number; readonly zoom: number }

/** A viewport size in screen pixels. */
export interface CameraViewport { readonly width: number; readonly height: number }

/** Share of the viewport's width the boards being drawn take while the camera follows them. */
const FOCUS_WIDTH = 0.75
/** Share of the viewport's height above the top of the region being drawn. */
const FOCUS_TOP = 0.25
/** How fast the camera closes on its goal, per second: the share left after t seconds is e^(−rate·t). */
const FOLLOW_RATE = 3
/** Largest frame step the easing takes, in seconds, so a stalled tab does not jump. */
const MAX_STEP = 0.05

/**
 * Where the camera should look at one frame of the animation.
 * @param frame - the frame.
 * @param boards - canvas rectangle of each board on the canvas, by board id.
 * @param viewport - viewport size.
 * @param fit - the view that shows a rectangle whole, as the canvas fits its boards.
 * @returns the goal, or undefined when no board of the frame is on the canvas.
 */
export function cameraGoal(
  frame: BuildFrame, boards: ReadonlyMap<string, Box>, viewport: CameraViewport, fit: (bounds: Box, viewport: CameraViewport) => CameraView,
): CameraView | undefined {
  const built = frame.boards.flatMap(board => boards.get(board.id) ?? [])
  if (built.length === 0) return undefined
  const drawing = frame.units.flatMap((unit) => {
    const board = boards.get(unit.board)
    return board === undefined ? [] : [{ unit, board }]
  })
  if (frame.done || drawing.length === 0 || drawing.some(({ unit }) => unit.id === BOARD_UNIT)) return fit(enclose(built), viewport)
  const holding = enclose([...new Set(drawing.map(({ board }) => board))])
  const top = Math.min(...drawing.map(({ unit, board }) => board.y + unit.rect.y))
  const zoom = clampZoom(Math.min(1, viewport.width * FOCUS_WIDTH / Math.max(1, holding.width)))
  return {
    zoom,
    x: viewport.width / 2 - (holding.x + holding.width / 2) * zoom,
    y: viewport.height * FOCUS_TOP - top * zoom,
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
