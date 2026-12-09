/** Arriving at a Session opens the tabs of the artifacts its unseen turns created, as if the user had watched them. */
import type { ArtifactId, ArtifactRecord, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { UiSessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, vi } from 'vitest'
import { followArrivals } from '../src/client/arrivals.ts'
import type { LibrarySnapshot } from '../src/client/library-source.ts'

type Reading = NonNullable<ReturnType<UiSessionStatus['readingOf']>>

const S = 's' as SessionId
const OTHER = 'other' as SessionId

function record(id: string, sessionId: string = S): ArtifactRecord {
  return {
    id: id as ArtifactId, title: id, boards: 1, kinds: ['html'], head: 1, sessionId, pinned: false, openComments: 0,
    createdAt: 1, updatedAt: 1, layoutRevision: 0,
  }
}

function version(
  number: number, callId: string, turn: number | undefined, createdAt: number, sessionId: string = S,
): ArtifactVersionSummary {
  return { version: number, author: { kind: 'agent', sessionId, callId, ...turn === undefined ? {} : { turn } }, createdAt }
}

async function settled(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0) })
}

/** Follow arrivals over fake sources; `mounted` is on screen once the arrivals start. */
function setup(options: { readonly ready?: boolean; readonly mounted?: SessionId; readonly listed?: boolean } = {}) {
  const mounted = createSnapshotStore<SessionId | undefined>(undefined)
  // As the status table's, readiness notifies on every change of the reading records.
  const records = createSnapshotStore({ ready: options.ready ?? true, items: new Map<SessionId, Reading>() })
  const status = {
    readingReady: { getSnapshot: () => records.getSnapshot().ready, subscribe: (listener: () => void) => records.subscribe(listener) },
    readingOf: (sessionId: SessionId) => records.getSnapshot().ready ? records.getSnapshot().items.get(sessionId) : undefined,
  }
  const reading = (sessionId: SessionId, readTurn: number, completedTurn: number): void => {
    const { ready, items } = records.getSnapshot()
    records.set({ ready, items: new Map(items).set(sessionId, { sessionId, readTurn, completedTurn, failed: false, manualUnread: false }) })
  }
  const setReady = (ready: boolean): void => { records.set({ ...records.getSnapshot(), ready }) }
  const library = createSnapshotStore<LibrarySnapshot>({ artifacts: options.listed === false ? null : [], connected: true })
  const histories = new Map<string, readonly ArtifactVersionSummary[]>()
  const versions = vi.fn(async (id: string) => {
    const history = histories.get(id)
    if (history === undefined) throw new Error(`no history of ${id}`)
    return history
  })
  const watchedCalls = new Set<string>()
  const shows: (readonly [SessionId, string, boolean])[] = []
  const show = vi.fn(async (session: SessionId, id: string, open: boolean) => { shows.push([session, id, open]) })
  let present = true
  const artifacts = (...items: readonly (readonly [ArtifactRecord, readonly ArtifactVersionSummary[] | undefined])[]): void => {
    for (const [item, history] of items) {
      if (history !== undefined) histories.set(item.id, history)
    }
    library.set({ artifacts: items.map(([item]) => item), connected: true })
  }
  const start = (): (() => void) => {
    const stop = followArrivals({
      mounted, status: () => present ? status : undefined, library, versions, watched: callId => watchedCalls.has(callId), show,
    })
    mounted.set(options.mounted)
    return stop
  }
  return {
    mounted, reading, setReady, library, artifacts, versions, watchedCalls, shows, show, start,
    removeStatus: () => { present = false },
  }
}

it('opens the tabs of the artifacts unseen turns created, the newest last, and shows a changed one only in its tab', async () => {
  const a = setup({ mounted: S })
  a.reading(S, 1, 3)
  a.watchedCalls.add('watched')
  a.artifacts(
    [record('older'), [version(1, 'c1', 1, 5), version(2, 'e2', 2, 20), { version: 3, author: { kind: 'user' }, createdAt: 50 }]],
    [record('newest'), [version(1, 'c3', 3, 30), version(2, 'later', 4, 60)]],
    [record('first'), [version(1, 'c2', 2, 10), version(2, 'e3', 3, 40), version(3, 'x', 3, 45, 'other')]],
    [record('watched'), [version(1, 'watched', 3, 35)]],
    [record('seen'), [version(1, 'c0', 1, 2)]],
    [record('untimed'), [version(1, 'c9', undefined, 3)]],
    [record('elsewhere', 'other'), [version(1, 'x', 2, 15, 'other')]],
    [record('unreadable'), undefined],
  )
  const stop = a.start()
  await vi.waitFor(() => { expect(a.shows).toHaveLength(3) })
  expect(a.shows).toEqual([[S, 'older', false], [S, 'first', true], [S, 'newest', true]])
  expect(a.versions).toHaveBeenCalledTimes(7)
  stop()
})

it('shows a Session\'s unseen turns once, so a tab the user closed does not open again on the next arrival', async () => {
  const a = setup({ mounted: OTHER })
  const stop = a.start()
  a.reading(S, 0, 1)
  a.artifacts([record('page'), [version(1, 'c1', 1, 10)]])
  a.mounted.set(S)
  await vi.waitFor(() => { expect(a.shows).toEqual([[S, 'page', true]]) })
  // The user closes the tab and comes back before the Host recorded that the turn was seen.
  a.mounted.set(OTHER)
  a.mounted.set(S)
  await settled()
  a.mounted.set(undefined)
  a.reading(S, 1, 2)
  a.artifacts([record('page'), [version(1, 'c1', 1, 10), version(2, 'e2', 2, 20)]], [record('next'), [version(1, 'c2', 2, 30)]])
  a.mounted.set(S)
  await vi.waitFor(() => { expect(a.shows).toHaveLength(3) })
  expect(a.shows.slice(1)).toEqual([[S, 'page', false], [S, 'next', true]])
  expect(a.versions).toHaveBeenCalledTimes(3)
  stop()
})

it('opens the tabs once when the user comes back while the first arrival still reads them', async () => {
  const a = setup({ listed: false })
  const stop = a.start()
  a.reading(S, 0, 1)
  a.mounted.set(S)
  a.mounted.set(OTHER)
  a.mounted.set(S)
  a.artifacts([record('page'), [version(1, 'c1', 1, 10)]])
  await vi.waitFor(() => { expect(a.versions).toHaveBeenCalledTimes(2) })
  await settled()
  expect(a.shows).toEqual([[S, 'page', true]])
  stop()
})

it('opens nothing in a Session whose turns the user saw', async () => {
  const a = setup()
  const stop = a.start()
  a.reading(S, 2, 2)
  a.artifacts([record('page'), [version(1, 'c1', 2, 10)]])
  a.mounted.set(S)
  a.mounted.set(OTHER)
  await settled()
  expect(a.versions).not.toHaveBeenCalled()
  expect(a.show).not.toHaveBeenCalled()
  stop()
})

it('reads the unseen turns once the reading baseline arrives and opens their tabs once the library is listed', async () => {
  const a = setup({ ready: false, listed: false, mounted: S })
  a.reading(S, 0, 1)
  const stop = a.start()
  a.setReady(false)
  a.setReady(true)
  // The main view records the turn as seen before the library is listed; the arrival already read it.
  a.reading(S, 1, 1)
  a.library.set({ artifacts: null, connected: false })
  a.artifacts([record('page'), [version(1, 'c1', 1, 10)]])
  await vi.waitFor(() => { expect(a.shows).toEqual([[S, 'page', true]]) })
  stop()
})

it('opens nothing for a Session the user left or without a status table', async () => {
  const a = setup({ ready: false, listed: false })
  const stop = a.start()
  a.reading(S, 0, 1)
  a.reading(OTHER, 0, 1)
  a.mounted.set(S)
  // The user leaves before the reading baseline arrives, then comes back and leaves while the histories are read.
  a.mounted.set(undefined)
  a.setReady(true)
  a.mounted.set(S)
  a.mounted.set(OTHER)
  a.artifacts([record('page'), [version(1, 'c1', 1, 10)]], [record('there', 'other'), [version(1, 'o1', 1, 10, 'other')]])
  await vi.waitFor(() => { expect(a.versions).toHaveBeenCalledTimes(2) })
  await settled()
  expect(a.shows).toEqual([[OTHER, 'there', true]])
  a.removeStatus()
  a.mounted.set(S)
  await settled()
  expect(a.shows).toHaveLength(1)
  stop()
})

it('opens nothing once it stops following', async () => {
  const reading = setup()
  const stopReading = reading.start()
  reading.reading(S, 0, 1)
  reading.artifacts([record('page'), [version(1, 'c1', 1, 10)]])
  reading.mounted.set(S)
  stopReading()
  await vi.waitFor(() => { expect(reading.versions).toHaveBeenCalledOnce() })
  await settled()
  expect(reading.show).not.toHaveBeenCalled()

  const listing = setup({ listed: false })
  const stopListing = listing.start()
  listing.reading(S, 0, 1)
  listing.mounted.set(S)
  stopListing()
  listing.artifacts([record('page'), [version(1, 'c1', 1, 10)]])
  listing.mounted.set(OTHER)
  await settled()
  expect(listing.versions).not.toHaveBeenCalled()
  expect(listing.show).not.toHaveBeenCalled()
})
