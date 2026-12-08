/** A Session's published artifact calls group by turn and artifact, and a group says what its turn did. */
import { expect, it, vi } from 'vitest'
import type { CardMeta } from '../src/client/ArtifactToolCard.tsx'
import { TurnCards, turnChange, type TurnCall } from '../src/client/turn-cards.ts'

const BOARD = { id: 'main', name: 'Main', kind: 'html' }

function call(callId: string, seq: number, meta: Partial<CardMeta> = {}, created = false): TurnCall {
  return { callId, seq, created, meta: { id: 'art_a', version: seq, title: 'A', boards: [BOARD], ...meta } }
}

it('groups calls by turn and artifact in result order, once each, and notifies the group\'s followers', () => {
  const cards = new TurnCards()
  const listener = vi.fn()
  const unsubscribe = cards.subscribe(1, 'art_a', listener)
  const other = vi.fn()
  cards.subscribe(1, 'art_b', other)
  cards.add(1, call('c2', 20))
  cards.add(1, call('c1', 10))
  cards.add(1, call('c1', 10))
  cards.add(2, call('c3', 30))
  cards.add(1, call('c4', 15, { id: 'art_b' }))
  expect(cards.group(1, 'art_a')?.map(entry => entry.callId)).toEqual(['c1', 'c2'])
  expect(cards.group(2, 'art_a')?.map(entry => entry.callId)).toEqual(['c3'])
  expect(cards.group(3, 'art_a')).toBeUndefined()
  expect(listener).toHaveBeenCalledTimes(2)
  expect(other).toHaveBeenCalledTimes(1)
  const before = cards.group(1, 'art_a')
  cards.add(1, call('c2', 20))
  expect(cards.group(1, 'art_a')).toBe(before)
  unsubscribe()
  cards.add(1, call('c5', 40))
  expect(listener).toHaveBeenCalledTimes(2)
  // A key subscribed again after its last follower left starts a new follower set.
  const again = vi.fn()
  cards.subscribe(1, 'art_a', again)
  cards.add(1, call('c6', 50))
  expect(again).toHaveBeenCalledTimes(1)
})

it('says a turn created, added boards to, or updated an artifact', () => {
  expect(turnChange([call('c1', 1, {}, true), call('c2', 2, { boards: [BOARD, { id: 'b', name: 'B', kind: 'svg' }] })]))
    .toEqual({ kind: 'created', boards: 2 })
  const phone = { id: 'phone', name: 'Phone', kind: 'html' }
  expect(turnChange([call('c1', 1, { addedBoards: ['phone', 'gone'] }), call('c2', 2, { boards: [BOARD, phone], note: 'Phone' })]))
    .toEqual({ kind: 'added', names: ['Phone'] })
  expect(turnChange([call('c1', 1, { note: 'First' }), call('c2', 2, { note: 'Second' })])).toEqual({ kind: 'updated', note: 'Second' })
  expect(turnChange([call('c1', 1)])).toEqual({ kind: 'updated', note: undefined })
})
