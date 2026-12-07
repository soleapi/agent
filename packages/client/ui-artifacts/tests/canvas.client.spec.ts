/** Canvas geometry: bounds, fitting, and zooming about a point. */
import { expect, it } from 'vitest'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { boardBounds, fitView, zoomAt } from '../src/client/BoardCanvas.tsx'
import { artifactAddress, parseArtifactAddress } from '../src/client/address.ts'

const board = (x: number, y: number, width: number, height: number): ArtifactBoard => ({ id: `b${String(x)}`, name: 'B', kind: 'html', entry: 'a.html', x, y, width, height })

it('encloses every board', () => {
  expect(boardBounds([board(0, 0, 390, 844), board(470, -10, 1280, 800)])).toEqual({ x: 0, y: -10, width: 1750, height: 854 })
})

it('fits boards centered without enlarging them', () => {
  expect(fitView({ x: 0, y: 0, width: 100, height: 100 }, { width: 400, height: 400 })).toEqual({ zoom: 1, x: 150, y: 162 })
  const view = fitView({ x: 100, y: 0, width: 1000, height: 100 }, { width: 564, height: 600 })
  expect(view.zoom).toBe(0.5)
  expect(view.x).toBe(-18)
  expect(fitView({ x: 0, y: 0, width: 1e9, height: 1 }, { width: 10, height: 10 }).zoom).toBe(0.05)
})

it('zooms about a fixed screen point within limits', () => {
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, 2, { x: 100, y: 50 })).toEqual({ zoom: 2, x: -100, y: -50 })
  expect(zoomAt({ x: 0, y: 0, zoom: 3 }, 10, { x: 0, y: 0 }).zoom).toBe(4)
})

it('encodes and validates artifact addresses', () => {
  expect(artifactAddress('art_k1_0123abcd')).toBe('dsh-resource://artifact/art_k1_0123abcd')
  expect(parseArtifactAddress('dsh-resource://artifact/art_k1_0123abcd')).toBe('art_k1_0123abcd')
  expect(parseArtifactAddress('dsh-resource://artifact/../x')).toBeUndefined()
  expect(parseArtifactAddress('dsh-resource://plan/art_k1_0123abcd')).toBeUndefined()
})
