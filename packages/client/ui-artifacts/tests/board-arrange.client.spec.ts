/** Marquee, snapping, axis locking, resizing, and layout entries of canvas boards. */
import { expect, it } from 'vitest'
import {
  between, enclose, entryWith, lockedAxis, replaceEntries, resizeBox, SNAP_SCREEN_PX, snapMove, touches, type Box,
} from '../src/client/board-arrange.ts'

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height })

it('encloses rectangles, spans two corners in any order, and touches on overlap or a shared edge', () => {
  expect(enclose([box(0, 0, 10, 10), box(20, -5, 10, 10)])).toEqual(box(0, -5, 30, 15))
  expect(between({ x: 10, y: 5 }, { x: 2, y: 9 })).toEqual(box(2, 5, 8, 4))
  expect(touches(box(0, 0, 10, 10), box(10, 10, 5, 5))).toBe(true)
  expect(touches(box(0, 0, 10, 10), box(5, 5, 1, 1))).toBe(true)
  expect(touches(box(0, 0, 10, 10), box(11, 0, 5, 5))).toBe(false)
  expect(touches(box(0, 0, 10, 10), box(0, 11, 5, 5))).toBe(false)
})

it('locks a drag to the axis it moved further along', () => {
  expect(lockedAxis(10, 3)).toBe('y')
  expect(lockedAxis(-2, -9)).toBe('x')
  expect(lockedAxis(4, -4)).toBe('y')
})

it('snaps edges and centres to another board within the threshold and draws the guides where they meet', () => {
  const other = box(0, 0, 400, 300)
  const moving = box(500, 400, 200, 100)
  // The left edge lands 3 pixels right of the other board's right edge, and the moving centre 2 pixels below its centre.
  const snapped = snapMove(moving, -97, -248, [other], SNAP_SCREEN_PX)
  expect([snapped.dx, snapped.dy]).toEqual([-100, -250])
  expect(snapped.guides).toEqual([
    { axis: 'x', at: 400, from: 0, to: 300 },
    { axis: 'y', at: 150, from: 0, to: 400 + 200 },
  ])
  // Right edges and centres snap too; the nearest line wins.
  const right = snapMove(box(0, 400, 100, 50), 298, 0, [other], SNAP_SCREEN_PX)
  expect(right.dx).toBe(300)
  expect(right.guides).toContainEqual({ axis: 'x', at: 400, from: 0, to: 450 })
  const centre = snapMove(box(0, 400, 100, 50), 151, 0, [other], SNAP_SCREEN_PX)
  expect(centre.dx).toBe(150)
  expect(centre.guides).toContainEqual({ axis: 'x', at: 200, from: 0, to: 450 })
})

it('keeps the threshold at 6 screen pixels whatever the zoom, and does not snap with a threshold of zero', () => {
  const other = box(0, 0, 400, 300)
  const moving = box(500, 0, 100, 100)
  // At 50%, 6 screen pixels are 12 canvas pixels: a left edge 11 pixels from 400 snaps, 13 does not.
  expect(snapMove(moving, -89, 0, [other], SNAP_SCREEN_PX / 0.5).dx).toBe(-100)
  expect(snapMove(moving, -87, 0, [other], SNAP_SCREEN_PX / 0.5).dx).toBe(-87)
  // At 200%, 6 screen pixels are 3 canvas pixels.
  expect(snapMove(moving, -97, 0, [other], SNAP_SCREEN_PX / 2).dx).toBe(-100)
  expect(snapMove(moving, -96, 0, [other], SNAP_SCREEN_PX / 2).dx).toBe(-96)
  // Ctrl or ⌘ held passes zero: the selection lands where dragged, with guides only where it meets exactly.
  const free = snapMove(moving, -97, 0, [other], 0)
  expect([free.dx, free.dy]).toEqual([-97, 0])
  expect(free.guides).toEqual([{ axis: 'y', at: 0, from: 0, to: 503 }])
})

it('leaves a Shift-locked axis as dragged', () => {
  const other = box(0, 0, 400, 300)
  const snapped = snapMove(box(500, 400, 100, 100), -97, 0, [other], SNAP_SCREEN_PX, 'y')
  expect([snapped.dx, snapped.dy]).toEqual([-100, 0])
  const vertical = snapMove(box(500, 400, 100, 100), 0, -97, [other], SNAP_SCREEN_PX, 'x')
  expect([vertical.dx, vertical.dy]).toEqual([0, -100])
})

it('measures the gap to the nearest board on each side that overlaps the selection across the axis', () => {
  const left = box(0, 0, 100, 100)
  const nearLeft = box(150, 20, 100, 40)
  const right = box(500, 50, 100, 100)
  const farRight = box(700, 0, 100, 100)
  const above = box(300, -300, 50, 100)
  const below = box(300, 400, 50, 50)
  const elsewhere = box(1000, 1000, 10, 10)
  const snapped = snapMove(box(300, 0, 100, 100), 0, 0, [left, nearLeft, right, farRight, above, below, elsewhere], 0)
  expect(snapped.gaps).toEqual([
    { axis: 'x', from: 250, to: 300, at: 40 },
    { axis: 'x', from: 400, to: 500, at: 75 },
    { axis: 'y', from: -200, to: 0, at: 325 },
    { axis: 'y', from: 100, to: 400, at: 325 },
  ])
  // A neighbour touching the selection has no gap to show.
  expect(snapMove(box(100, 0, 50, 50), 0, 0, [left], 0).gaps).toEqual([])
  expect(snapMove(box(-50, 0, 50, 50), 0, 0, [left], 0).gaps).toEqual([])
})

it('resizes from each handle, keeping the opposite edges, within the size limits', () => {
  const start = box(100, 100, 400, 300)
  expect(resizeBox(start, 'e', 50, 999, false)).toEqual({ x: 100, y: 100, width: 450, height: 300, widthChanged: true, heightChanged: false })
  expect(resizeBox(start, 'w', 50, 0, false)).toEqual({ x: 150, y: 100, width: 350, height: 300, widthChanged: true, heightChanged: false })
  expect(resizeBox(start, 's', 0, -20, false)).toEqual({ x: 100, y: 100, width: 400, height: 280, widthChanged: false, heightChanged: true })
  expect(resizeBox(start, 'n', 0, -20, false)).toEqual({ x: 100, y: 80, width: 400, height: 320, widthChanged: false, heightChanged: true })
  expect(resizeBox(start, 'nw', 10, 10, false)).toMatchObject({ x: 110, y: 110, width: 390, height: 290 })
  expect(resizeBox(start, 'se', 0.4, 0.6, false)).toMatchObject({ width: 400, height: 301 })
  // A board never goes below 120 or above 4096 pixels; a left handle keeps the right edge.
  expect(resizeBox(start, 'w', 1000, 0, false)).toMatchObject({ x: 380, width: 120 })
  expect(resizeBox(start, 'se', 9000, 9000, false)).toMatchObject({ width: 4096, height: 4096 })
  // A page board grown taller than 4096 pixels keeps its displayed height while a side handle changes its width.
  expect(resizeBox(box(0, 0, 1280, 9000.5), 'e', -256, 0, false)).toEqual({ x: 0, y: 0, width: 1024, height: 9000.5, widthChanged: true, heightChanged: false })
  expect(resizeBox(box(0, 0, 1280, 9000), 's', 0, -100, false)).toMatchObject({ width: 1280, height: 4096 })
})

it('keeps the aspect ratio with Shift: a corner follows the axis that changed more, an edge scales the other size', () => {
  const start = box(0, 0, 400, 200)
  expect(resizeBox(start, 'se', 400, 10, true)).toEqual({ x: 0, y: 0, width: 800, height: 400, widthChanged: true, heightChanged: true })
  expect(resizeBox(start, 'se', 10, 100, true)).toMatchObject({ width: 600, height: 300 })
  expect(resizeBox(start, 'e', -200, 0, true)).toMatchObject({ width: 200, height: 120 })
  expect(resizeBox(start, 's', 0, 100, true)).toMatchObject({ width: 600, height: 300 })
  expect(resizeBox(start, 'nw', -400, 0, true)).toMatchObject({ x: -400, y: -200, width: 800, height: 400 })
})

it('builds one board\'s whole layout entry and replaces entries as the Host does', () => {
  const layout = [{ board: 'a', x: 1, y: 2, width: 500 }, { board: 'b', height: 700 }]
  expect(entryWith(layout, 'a', { x: 5, y: 6 })).toEqual({ board: 'a', x: 5, y: 6, width: 500 })
  expect(entryWith(layout, 'a', {}, 'size')).toEqual({ board: 'a', x: 1, y: 2 })
  expect(entryWith(layout, 'a', {}, 'position')).toEqual({ board: 'a', width: 500 })
  expect(entryWith(layout, 'b', { width: 300 })).toEqual({ board: 'b', width: 300, height: 700 })
  expect(entryWith(layout, 'c', {})).toEqual({ board: 'c' })
  expect(replaceEntries(layout, [{ board: 'b' }, { board: '0', x: 0, y: 0 }, { board: 'a', width: 1 }]))
    .toEqual([{ board: '0', x: 0, y: 0 }, { board: 'a', width: 1 }])
})
