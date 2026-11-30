import { describe, expect, it } from 'vitest'
import { generalGroupOf, groupGeneralItems } from '../src/client/general-groups.ts'

describe('General section grouping', () => {
  it('maps each hundred of order to a card, clamping below and above the bands', () => {
    expect([-20, 0, 99, 100, 199, 200, 350, 400, 9999].map(generalGroupOf))
      .toEqual(['basic', 'basic', 'basic', 'appearance', 'appearance', 'conversation', 'advanced', 'about', 'about'])
  })

  it('sorts rows within a card, keeps registration order on ties, and drops empty cards', () => {
    expect(groupGeneralItems([
      { id: 'b', order: 10 },
      { id: 'about', order: 410 },
      { id: 'a', order: 10 },
      { id: 'first', order: 0 },
    ])).toEqual([
      { id: 'basic', items: ['first', 'b', 'a'] },
      { id: 'about', items: ['about'] },
    ])
  })
})
