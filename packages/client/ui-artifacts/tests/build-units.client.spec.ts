/** Unit batches from a frame are untrusted: each field is validated, and an edit's changed units are found by content. */
import { describe, expect, it } from 'vitest'
import { BUILD_ROLES, changedUnits, MAX_BATCH_UNITS, MAX_SECTION, parseUnitBatch, UNIT_ROLES, type BuildUnit } from '../src/client/build/units.ts'

const GOOD = { id: '1.0:h1', kind: 'heading', x: 80, y: 168.5, width: 600, height: 84, text: 37, section: 'Hero', digest: '0a1b2c3d' }

describe('parseUnitBatch', () => {
  it('accepts a well-formed batch', () => {
    expect(parseUnitBatch({ type: 'units', units: [GOOD, { ...GOOD, id: '2:svg', kind: 'chart', section: undefined, x: -4 }], removed: ['0:nav'] })).toEqual({
      units: [GOOD, { id: '2:svg', kind: 'chart', x: -4, y: 168.5, width: 600, height: 84, text: 37, digest: '0a1b2c3d' }],
      removed: ['0:nav'],
    })
    expect(parseUnitBatch({ units: [], removed: [] })).toEqual({ units: [], removed: [] })
  })

  it.each([
    ['missing arrays', {}],
    ['units not an array', { units: {}, removed: [] }],
    ['removed not an array', { units: [], removed: 'x' }],
    ['too many units', { units: Array.from({ length: MAX_BATCH_UNITS + 1 }, (_value, index) => ({ ...GOOD, id: `${String(index)}:p` })), removed: [] }],
    ['too many removed ids', { units: [], removed: Array.from({ length: MAX_BATCH_UNITS + 1 }, (_value, index) => `${String(index)}:p`) }],
    ['a unit that is no object', { units: [null], removed: [] }],
    ['a unit that is a string', { units: ['1:p'], removed: [] }],
    ['a malformed id', { units: [{ ...GOOD, id: 'h1' }], removed: [] }],
    ['an id with markup', { units: [{ ...GOOD, id: '1:<img>' }], removed: [] }],
    ['an overlong id', { units: [{ ...GOOD, id: `${'1.'.repeat(300)}1:p` }], removed: [] }],
    ['a repeated id', { units: [GOOD, GOOD], removed: [] }],
    ['an unknown kind', { units: [{ ...GOOD, kind: 'cursor' }], removed: [] }],
    ['the board kind', { units: [{ ...GOOD, kind: 'board' }], removed: [] }],
    ['an inherited kind', { units: [{ ...GOOD, kind: 'toString' }], removed: [] }],
    ['an infinite coordinate', { units: [{ ...GOOD, x: Number.POSITIVE_INFINITY }], removed: [] }],
    ['a NaN length', { units: [{ ...GOOD, width: Number.NaN }], removed: [] }],
    ['a huge coordinate', { units: [{ ...GOOD, y: 2_000_000 }], removed: [] }],
    ['a negative width', { units: [{ ...GOOD, width: -1 }], removed: [] }],
    ['a string height', { units: [{ ...GOOD, height: '84' }], removed: [] }],
    ['a fractional text length', { units: [{ ...GOOD, text: 1.5 }], removed: [] }],
    ['a negative text length', { units: [{ ...GOOD, text: -1 }], removed: [] }],
    ['a huge text length', { units: [{ ...GOOD, text: 2_000_000 }], removed: [] }],
    ['an empty section', { units: [{ ...GOOD, section: '' }], removed: [] }],
    ['an overlong section', { units: [{ ...GOOD, section: 'x'.repeat(MAX_SECTION + 1) }], removed: [] }],
    ['a section that is no string', { units: [{ ...GOOD, section: 3 }], removed: [] }],
    ['a malformed digest', { units: [{ ...GOOD, digest: 'xyz' }], removed: [] }],
    ['a missing digest', { units: [{ ...GOOD, digest: undefined }], removed: [] }],
    ['a malformed removed id', { units: [], removed: [7] }],
  ])('rejects a batch with %s', (_name, data) => {
    expect(parseUnitBatch(data)).toBeUndefined()
  })
})

describe('roles', () => {
  it('gives every kind one of the four roles', () => {
    expect(new Set(Object.values(UNIT_ROLES))).toEqual(new Set(BUILD_ROLES))
    expect(UNIT_ROLES.section).toBe('layout')
    expect(UNIT_ROLES.heading).toBe('copy')
    expect(UNIT_ROLES.button).toBe('visual')
    expect(UNIT_ROLES.row).toBe('data')
  })
})

describe('changedUnits', () => {
  const unit = (id: string, digest: string, y: number): BuildUnit => ({ id, kind: 'paragraph', x: 0, y, width: 100, height: 20, text: 4, digest })

  it('finds units whose content or place changed, matching by content whatever the id', () => {
    const before = [unit('0:p', 'aaaaaaaa', 0), unit('1:p', 'bbbbbbbb', 30), unit('2:p', 'cccccccc', 60)]
    const after = [unit('0:p', 'aaaaaaaa', 0.3), unit('1:p', 'dddddddd', 30), unit('2:p', 'cccccccc', 90), unit('9:p', 'aaaaaaaa', 0)]
    expect(changedUnits(before, after)).toEqual(new Set(['1:p', '2:p']))
    expect(changedUnits([], after)).toEqual(new Set(['0:p', '1:p', '2:p', '9:p']))
  })
})
