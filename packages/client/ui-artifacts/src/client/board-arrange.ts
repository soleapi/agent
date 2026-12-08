/**
 * Selection, moving, snapping, and resizing of canvas boards, as pure functions over rectangles in canvas pixels. The
 * rules follow Figma's frames: a marquee selects every board it touches, Shift locks a move to one axis, a moving
 * selection snaps its edges and centre to other boards' edges and centres, and a resize handle moves the edges it
 * touches.
 */
import type { ArtifactBoardLayout } from '@deepseek-ai/dsh-artifacts/types'

/** Rectangle in canvas pixels. */
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Distance from a board's edge or centre to another's, in screen pixels, within which a move snaps. */
export const SNAP_SCREEN_PX = 6

/** Smallest board width or height, as the Host accepts it. */
export const MIN_BOARD_SIZE = 120
/** Largest board width or height, as the Host accepts it. */
export const MAX_BOARD_SIZE = 4096

/**
 * A snap line: on the `x` axis a vertical line at `x = at` from `y = from` to `y = to`, and on the `y` axis a horizontal
 * line at `y = at` from `x = from` to `x = to`.
 */
export interface Guide { readonly axis: 'x' | 'y'; readonly at: number; readonly from: number; readonly to: number }

/**
 * Space between the moving selection and its nearest neighbour on one side: on the `x` axis a horizontal span from
 * `x = from` to `x = to` drawn at `y = at`, and on the `y` axis a vertical span drawn at `x = at`.
 */
export interface Gap { readonly axis: 'x' | 'y'; readonly from: number; readonly to: number; readonly at: number }

/** Where a moving selection lands and the lines that show why. */
export interface Snapped {
  /** Offset of the selection after snapping, in canvas pixels. */
  readonly dx: number
  readonly dy: number
  readonly guides: readonly Guide[]
  readonly gaps: readonly Gap[]
}

/**
 * Rectangle that encloses others.
 * @param boxes - at least one rectangle.
 * @returns their bounding box.
 */
export function enclose(boxes: readonly Box[]): Box {
  const left = Math.min(...boxes.map(box => box.x))
  const top = Math.min(...boxes.map(box => box.y))
  const right = Math.max(...boxes.map(box => box.x + box.width))
  const bottom = Math.max(...boxes.map(box => box.y + box.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * Rectangle between two corners in any order.
 * @param a - one corner.
 * @param b - the opposite corner.
 * @returns the rectangle.
 */
export function between(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

/**
 * Whether two rectangles touch, as a marquee touches the boards it selects.
 * @param a - one rectangle.
 * @param b - the other.
 * @returns true when they overlap or share an edge.
 */
export function touches(a: Box, b: Box): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}

/**
 * The axis a Shift-locked drag must not leave: the one it moved less along.
 * @param dx - horizontal offset.
 * @param dy - vertical offset.
 * @returns `y` for a mostly horizontal drag, whose vertical offset is dropped, and `x` otherwise.
 */
export function lockedAxis(dx: number, dy: number): 'x' | 'y' {
  return Math.abs(dx) >= Math.abs(dy) ? 'y' : 'x'
}

/** Start, centre, and end of a rectangle along one axis. */
function lines(box: Box, axis: 'x' | 'y'): readonly [number, number, number] {
  const start = axis === 'x' ? box.x : box.y
  const size = axis === 'x' ? box.width : box.height
  return [start, start + size / 2, start + size]
}

/** Smallest correction along one axis that puts a line of `moving` on a line of another box, within `threshold`. */
function nearest(moving: Box, others: readonly Box[], axis: 'x' | 'y', threshold: number): number {
  let best = 0
  let distance = Infinity
  for (const other of others) {
    for (const target of lines(other, axis)) {
      for (const line of lines(moving, axis)) {
        const correction = target - line
        if (Math.abs(correction) <= threshold && Math.abs(correction) < distance) {
          best = correction
          distance = Math.abs(correction)
        }
      }
    }
  }
  return best
}

/** Lines along one axis where `moving` meets another box, each spanning both boxes across the other axis. */
function guidesOf(moving: Box, others: readonly Box[], axis: 'x' | 'y'): Guide[] {
  const across = axis === 'x' ? 'y' : 'x'
  const guides = new Map<number, { from: number; to: number }>()
  for (const other of others) {
    for (const target of lines(other, axis)) {
      if (!lines(moving, axis).some(line => Math.abs(line - target) < 0.5)) continue
      const [movingStart, , movingEnd] = lines(moving, across)
      const [otherStart, , otherEnd] = lines(other, across)
      const known = guides.get(target)
      guides.set(target, {
        from: Math.min(known?.from ?? Infinity, movingStart, otherStart),
        to: Math.max(known?.to ?? -Infinity, movingEnd, otherEnd),
      })
    }
  }
  return [...guides].map(([at, span]) => ({ axis, at, ...span }))
}

/** Space to the nearest box before and after `moving` along one axis, among boxes that overlap it across that axis. */
function gapsOf(moving: Box, others: readonly Box[], axis: 'x' | 'y'): Gap[] {
  const across = axis === 'x' ? 'y' : 'x'
  const [start, , end] = lines(moving, axis)
  const [acrossStart, , acrossEnd] = lines(moving, across)
  let before: { edge: number; at: number } | undefined
  let after: { edge: number; at: number } | undefined
  for (const other of others) {
    const [otherStart, , otherEnd] = lines(other, axis)
    const [otherAcrossStart, , otherAcrossEnd] = lines(other, across)
    const overlapStart = Math.max(acrossStart, otherAcrossStart)
    const overlapEnd = Math.min(acrossEnd, otherAcrossEnd)
    if (overlapStart > overlapEnd) continue
    const at = (overlapStart + overlapEnd) / 2
    if (otherEnd <= start && (before === undefined || otherEnd > before.edge)) before = { edge: otherEnd, at }
    if (otherStart >= end && (after === undefined || otherStart < after.edge)) after = { edge: otherStart, at }
  }
  return [
    ...before === undefined || before.edge === start ? [] : [{ axis, from: before.edge, to: start, at: before.at }],
    ...after === undefined || after.edge === end ? [] : [{ axis, from: end, to: after.edge, at: after.at }],
  ]
}

/**
 * Snap a moving selection to the other boards. Along each axis the selection's start, centre, and end snap to the
 * nearest start, centre, or end of another board within `threshold`; the guides show every line where they meet after
 * snapping, and the gaps the space to the nearest board on each side that overlaps the selection across the axis.
 * @param moving - bounds of the selection before the drag.
 * @param dx - horizontal drag offset in canvas pixels.
 * @param dy - vertical drag offset in canvas pixels.
 * @param others - the boards that are not moving.
 * @param threshold - snap distance in canvas pixels: {@link SNAP_SCREEN_PX} over the zoom, so it stays 6 screen pixels.
 *   Zero turns snapping off and keeps the guides and gaps of where the selection lands.
 * @param locked - the axis whose offset stays as given and does not snap, as Shift locks a drag to the other axis.
 * @returns the snapped offset, guides, and gaps.
 */
export function snapMove(moving: Box, dx: number, dy: number, others: readonly Box[], threshold: number, locked?: 'x' | 'y'): Snapped {
  const raw = { ...moving, x: moving.x + dx, y: moving.y + dy }
  const snappedX = dx + (locked === 'x' ? 0 : nearest(raw, others, 'x', threshold))
  const snappedY = dy + (locked === 'y' ? 0 : nearest(raw, others, 'y', threshold))
  const landed = { ...moving, x: moving.x + snappedX, y: moving.y + snappedY }
  return {
    dx: snappedX,
    dy: snappedY,
    guides: [...guidesOf(landed, others, 'x'), ...guidesOf(landed, others, 'y')],
    gaps: [...gapsOf(landed, others, 'x'), ...gapsOf(landed, others, 'y')],
  }
}

/** A resize handle: an edge or a corner, by compass direction. */
export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

/** Every handle, edges first so corners are drawn above them. */
export const HANDLES: readonly Handle[] = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']

/** Size within the Host's limits. */
function clampSize(value: number): number {
  return Math.min(MAX_BOARD_SIZE, Math.max(MIN_BOARD_SIZE, Math.round(value)))
}

/** The rectangle a resize produced and which values it changed. */
export interface Resized extends Box {
  readonly widthChanged: boolean
  readonly heightChanged: boolean
}

/**
 * Resize a board by dragging a handle. The edges the handle touches follow the pointer, the opposite edges stay, and
 * the size stays within {@link MIN_BOARD_SIZE}..{@link MAX_BOARD_SIZE} in whole pixels. With `keepRatio`, as Shift
 * does, the board keeps its aspect ratio: a corner follows the axis that changed more, and an edge changes the other
 * size with it.
 * @param start - the board before the drag, at its displayed size.
 * @param handle - the dragged handle.
 * @param dx - horizontal pointer offset in canvas pixels.
 * @param dy - vertical pointer offset in canvas pixels.
 * @param keepRatio - whether to keep the aspect ratio.
 * @returns the new rectangle and which sizes it changed.
 */
export function resizeBox(start: Box, handle: Handle, dx: number, dy: number, keepRatio: boolean): Resized {
  const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  let width = start.width + horizontal * dx
  let height = start.height + vertical * dy
  if (keepRatio) {
    const ratio = start.width / start.height
    const byWidth = vertical === 0 || (horizontal !== 0 && Math.abs(width / start.width - 1) >= Math.abs(height / start.height - 1))
    if (byWidth) height = width / ratio
    else width = height * ratio
  }
  const widthChanged = keepRatio || horizontal !== 0
  const heightChanged = keepRatio || vertical !== 0
  // A size the handle leaves alone stays as displayed, such as a page board grown taller than the largest size.
  width = widthChanged ? clampSize(width) : start.width
  height = heightChanged ? clampSize(height) : start.height
  return {
    x: horizontal === -1 ? start.x + start.width - width : start.x,
    y: vertical === -1 ? start.y + start.height - height : start.y,
    width,
    height,
    widthChanged,
    heightChanged,
  }
}

/** Values of one board's layout entry; an absent value falls back to the version's own. */
export type LayoutValues = Omit<ArtifactBoardLayout, 'board'>

/**
 * One board's layout entry with some values set or dropped.
 * @param layout - the user's layout.
 * @param board - board id.
 * @param set - values to set; `x` and `y` go together.
 * @param drop - values to drop: the position, the size, or nothing.
 * @returns the board's whole new entry, holding only its id when no value is left.
 */
export function entryWith(layout: readonly ArtifactBoardLayout[], board: string, set: LayoutValues, drop?: 'position' | 'size'): ArtifactBoardLayout {
  const { x, y, width, height } = { ...layout.find(entry => entry.board === board), ...set }
  return {
    board,
    ...drop === 'position' || x === undefined || y === undefined ? {} : { x, y },
    ...drop === 'size' || width === undefined ? {} : { width },
    ...drop === 'size' || height === undefined ? {} : { height },
  }
}

/**
 * The user's layout after replacing some boards' entries, as the Host replaces them: an entry with values replaces the
 * board's entry and one holding only its id removes it.
 * @param layout - the user's layout.
 * @param entries - the new entries.
 * @returns the layout in board id order.
 */
export function replaceEntries(
  layout: readonly ArtifactBoardLayout[], entries: readonly ArtifactBoardLayout[],
): readonly ArtifactBoardLayout[] {
  const replaced = new Set(entries.map(entry => entry.board))
  return [...layout.filter(entry => !replaced.has(entry.board)), ...entries.filter(entry => Object.keys(entry).length > 1)]
    .sort((left, right) => left.board.localeCompare(right.board))
}
