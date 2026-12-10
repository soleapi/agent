/** Version history groups an Agent turn's versions into one change and keeps user edits, restores, and legacy versions apart. */
import { describe, expect, it } from 'vitest'
import type { ArtifactAuthor, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import { entryOf, historyEntries } from '../src/client/history.ts'

const agent = (turn: number | undefined, sessionId = 's1'): ArtifactAuthor =>
  turn === undefined ? { kind: 'agent', sessionId, callId: 'c' } : { kind: 'agent', sessionId, callId: 'c', turn }

function summary(version: number, author: ArtifactAuthor, note?: string): ArtifactVersionSummary {
  return { version, author, createdAt: version * 1000, ...note === undefined ? {} : { note } }
}

describe('history entries', () => {
  it('makes three Agent versions of one turn one entry showing the last version', () => {
    const entries = historyEntries([
      summary(3, agent(1), 'Add footer'), summary(1, agent(1), 'Layout'), summary(2, agent(1), 'Add hero'),
    ])
    expect(entries).toEqual([{ version: 3, versions: [1, 2, 3], author: agent(1), notes: ['Layout', 'Add hero', 'Add footer'], createdAt: 3000 }])
  })

  it('keeps a user edit between Agent versions of one turn apart, splitting the turn', () => {
    const entries = historyEntries([
      summary(1, agent(1), 'Layout'), summary(2, { kind: 'user' }, 'Edited index.html'), summary(3, agent(1), 'Add hero'),
    ])
    expect(entries.map(entry => [entry.versions, entry.author.kind, entry.notes])).toEqual([
      [[3], 'agent', ['Add hero']], [[2], 'user', ['Edited index.html']], [[1], 'agent', ['Layout']],
    ])
  })

  it('keeps restores, consecutive user edits, other turns, and other Sessions apart', () => {
    const entries = historyEntries([
      summary(1, agent(1)), summary(2, agent(2)), summary(3, agent(2, 's2')), summary(4, { kind: 'user' }), summary(5, { kind: 'user' }),
      summary(6, { kind: 'restore', from: 1 }), summary(7, { kind: 'restore', from: 1 }),
    ])
    expect(entries.map(entry => entry.versions)).toEqual([[7], [6], [5], [4], [3], [2], [1]])
    expect(entries.every(entry => entry.notes.length === 0)).toBe(true)
  })

  it('keeps each Agent version stored before turns were recorded apart, and a turn after them on its own', () => {
    const entries = historyEntries([summary(1, agent(undefined)), summary(2, agent(undefined)), summary(3, agent(1)), summary(4, agent(1))])
    expect(entries.map(entry => entry.versions)).toEqual([[3, 4], [2], [1]])
  })

  it('finds the entry of a version', () => {
    const entries = historyEntries([summary(1, agent(1)), summary(2, agent(1)), summary(3, { kind: 'user' })])
    expect(entryOf(entries, 1)?.version).toBe(2)
    expect(entryOf(entries, 3)?.version).toBe(3)
    expect(entryOf(entries, 9)).toBeUndefined()
    expect(historyEntries([])).toEqual([])
  })
})
