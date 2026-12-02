import { describe, expect, it } from 'vitest'
import { asciiFrame, type AsciiGrid, type AsciiPattern } from '../src/client/ascii-field.ts'

const grid: AsciiGrid = { cols: 85, rows: 45, cellWidth: 7.2, cellHeight: 16, width: 600, height: 700 }
const patterns: readonly AsciiPattern[] = ['ribbon', 'vortex', 'planet']
const glyphs = (rows: readonly string[]): number => rows.join('').replaceAll(' ', '').length

describe('welcome ASCII background frames', () => {
  it.each(patterns)('fills the %s grid with three disjoint brightness layers', (pattern) => {
    const frame = asciiFrame(pattern, grid, 3.5, 'SoleAPI')
    for (const layer of [frame.deep, frame.mid, frame.bright]) {
      expect(layer).toHaveLength(grid.rows)
      expect(layer.every(row => row.length === grid.cols)).toBe(true)
    }
    for (let y = 0; y < grid.rows; y++) {
      for (let x = 0; x < grid.cols; x++) {
        const used = [frame.deep[y]![x], frame.mid[y]![x], frame.bright[y]![x]].filter(cell => cell !== ' ')
        expect(used.length).toBeLessThanOrEqual(1)
      }
    }
    expect(glyphs(frame.deep) + glyphs(frame.mid) + glyphs(frame.bright)).toBeGreaterThan(200)
    expect(glyphs(frame.bright)).toBeGreaterThan(0)
  })

  it('draws the same frame for the same time and moves over time', () => {
    expect(asciiFrame('ribbon', grid, 1, 'SoleAPI')).toEqual(asciiFrame('ribbon', grid, 1, 'SoleAPI'))
    expect(asciiFrame('ribbon', grid, 1, 'SoleAPI')).not.toEqual(asciiFrame('ribbon', grid, 1.5, 'SoleAPI'))
  })

  it('gives each pattern its own figure', () => {
    const frames = patterns.map(pattern => asciiFrame(pattern, grid, 2, 'SoleAPI').mid.join('\n'))
    expect(new Set(frames).size).toBe(patterns.length)
  })

  it('scatters only the brand letters, and none for an empty word', () => {
    const letters = (word: string) => new Set(patterns.flatMap(pattern => [0, 1, 2, 3, 4, 5, 6, 7].map(seconds =>
      asciiFrame(pattern, grid, seconds, word).bright.join('').replace(/[ .'`,:;~\-+=*xX#%@]/gu, ''))).join(''))
    const scattered = letters('SoleAPI')
    expect(scattered.size).toBeGreaterThan(0)
    expect([...scattered].every(letter => 'SOLEAPI'.includes(letter))).toBe(true)
    expect(letters('').size).toBe(0)
  })
})
