/** Canvas geometry: bounds, fitting, zooming about a point, keeping the centre on resize, and easing. */
import { expect, it } from 'vitest'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { boardBounds, easeView, fitView, keepCenter, zoomAt } from '../src/client/BoardCanvas.tsx'
import { artifactAddress, parseArtifactAddress } from '../src/client/address.ts'

const board = (x: number, y: number, width: number, height: number): ArtifactBoard => ({ id: `b${String(x)}`, name: 'B', kind: 'html', entry: 'a.html', x, y, width, height })

it('encloses every board', () => {
  expect(boardBounds([board(0, 0, 390, 844), board(470, -10, 1280, 800)])).toEqual({ x: 0, y: -10, width: 1750, height: 854 })
})

it('fits the boards\' width, centered across and top-aligned, without enlarging them', () => {
  expect(fitView({ x: 0, y: 0, width: 100, height: 100 }, { width: 400, height: 400 })).toEqual({ zoom: 1, x: 150, y: 56 })
  // A full page far taller than the viewport still fits by width, with its top under the label.
  expect(fitView({ x: 100, y: 40, width: 1000, height: 9000 }, { width: 564, height: 600 })).toEqual({ zoom: 0.5, x: -18, y: 36 })
  expect(fitView({ x: 0, y: 0, width: 1e9, height: 1 }, { width: 10, height: 10 }).zoom).toBe(0.02)
})

it('zooms about a fixed screen point within limits', () => {
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 2, { x: 100, y: 50 })).toEqual({ zoom: 2, x: -100, y: -50 })
  expect(zoomAt({ x: 0, y: 0, zoom: 3 }, 10, { x: 0, y: 0 }).zoom).toBe(8)
  expect(zoomAt({ x: 0, y: 0, zoom: 0.03 }, 0.1, { x: 0, y: 0 }).zoom).toBe(0.02)
})

it('keeps the canvas point at the viewport centre when the viewport resizes', () => {
  // The centre of a 1000 × 600 viewport shows canvas point (500 - 100) / 2 = 200 across.
  const view = { x: 100, y: -50, zoom: 2 }
  const after = keepCenter(view, { width: 1000, height: 600 }, { width: 700, height: 800 })
  expect(after).toEqual({ x: -50, y: 50, zoom: 2 })
  expect((350 - after.x) / after.zoom).toBe((500 - view.x) / view.zoom)
  expect((400 - after.y) / after.zoom).toBe((300 - view.y) / view.zoom)
})

it('eases a view change out, from its start to its end', () => {
  const from = { x: 0, y: 0, zoom: 1 }
  const to = { x: 100, y: -100, zoom: 2 }
  expect(easeView(from, to, 0)).toEqual(from)
  expect(easeView(from, to, 1)).toEqual(to)
  // Ease-out covers most of the distance in the first half.
  expect(easeView(from, to, 0.5)).toEqual({ x: 87.5, y: -87.5, zoom: 1.875 })
})

it('encodes and validates artifact addresses', () => {
  expect(artifactAddress('art_k1_0123abcd')).toBe('dsh-resource://artifact/art_k1_0123abcd')
  expect(parseArtifactAddress('dsh-resource://artifact/art_k1_0123abcd')).toBe('art_k1_0123abcd')
  expect(parseArtifactAddress('dsh-resource://artifact/../x')).toBeUndefined()
  expect(parseArtifactAddress('dsh-resource://plan/art_k1_0123abcd')).toBeUndefined()
})
