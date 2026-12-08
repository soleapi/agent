/** Canvas geometry: bounds, fitting, and zooming about a point. */
import { expect, it } from 'vitest'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { boardBounds, canvasCommand, fitView, zoomAt } from '../src/client/BoardCanvas.tsx'
import { artifactAddress, parseArtifactAddress } from '../src/client/address.ts'

const board = (x: number, y: number, width: number, height: number): ArtifactBoard => ({ id: `b${String(x)}`, name: 'B', kind: 'html', entry: 'a.html', x, y, width, height })

it('encloses every board', () => {
  expect(boardBounds([board(0, 0, 390, 844), board(470, -10, 1280, 800)])).toEqual({ x: 0, y: -10, width: 1750, height: 854 })
})

it('fits the boards\' width, centered across and top-aligned, without enlarging them', () => {
  expect(fitView({ x: 0, y: 0, width: 100, height: 100 }, { width: 400, height: 400 })).toEqual({ zoom: 1, x: 150, y: 56 })
  // A full page far taller than the viewport still fits by width, with its top under the label.
  expect(fitView({ x: 100, y: 40, width: 1000, height: 9000 }, { width: 564, height: 600 })).toEqual({ zoom: 0.5, x: -18, y: 36 })
  expect(fitView({ x: 0, y: 0, width: 1e9, height: 1 }, { width: 10, height: 10 }).zoom).toBe(0.05)
})

it('maps Shift+1, Shift+0, +, and - to canvas commands and leaves other presses to the browser', () => {
  const key = (key: string, code: string, modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) =>
    canvasCommand({ key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers })
  expect(key('!', 'Digit1', { shiftKey: true })).toBe('fit')
  expect(key(')', 'Digit0', { shiftKey: true })).toBe('actual')
  expect(key('+', 'Equal', { shiftKey: true })).toBe('in')
  expect(key('=', 'Equal')).toBe('in')
  expect(key('-', 'Minus')).toBe('out')
  expect(key('_', 'Minus', { shiftKey: true })).toBe('out')
  expect(key('1', 'Digit1')).toBeUndefined()
  expect(key('0', 'Digit0')).toBeUndefined()
  expect(key('=', 'Equal', { metaKey: true })).toBeUndefined()
  expect(key('-', 'Minus', { ctrlKey: true })).toBeUndefined()
  expect(key('!', 'Digit1', { shiftKey: true, altKey: true })).toBeUndefined()
  expect(key('a', 'KeyA')).toBeUndefined()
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
