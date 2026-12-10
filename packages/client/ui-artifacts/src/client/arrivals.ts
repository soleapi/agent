/**
 * Tabs for the artifacts that turns of a Session created or changed while the user was elsewhere, opened when the user
 * arrives at the Session as if the user had watched those turns.
 *
 * The Host reading record of a Session names the turns that ended without the user seeing them: those after its
 * `readTurn` through its `completedTurn` (see `UiSessionStatus.readingOf`). When a Session comes on screen, its record
 * is read once the reading baseline is ready, before the main view acknowledges those turns, so a later arrival finds
 * them seen. A version whose Agent author names the Session and one of those turns belongs to them, unless a card of
 * this Client reported its call: such a call opened or showed its tab as it ran (see `live.ts`), so a tab the user
 * closed after that stays closed. An artifact such a version created opens in its tab, the one already showing it if
 * there is one, the newest creation last so its tab is selected; an artifact such a version only changed shows in the
 * tab already showing it, and opens none. A Session's turns are shown once in this Client, so its tabs do not open
 * again before the Host records the acknowledgement.
 */
import type { ArtifactRecord, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { UiSessionStatus } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { LibrarySnapshot } from './library-source.ts'

/** The sources the arrivals follow and the way they show an artifact. */
export interface ArrivalOptions {
  /** The Session on screen. */
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  /** The status table whose reading records name the unseen turns; undefined while none is loaded, which shows nothing. */
  readonly status: () => Pick<UiSessionStatus, 'readingOf' | 'readingReady'> | undefined
  /** The Host library, whose records name the Session that created each artifact. */
  readonly library: ObservableSnapshot<LibrarySnapshot>
  /** Read an artifact's version history. */
  readonly versions: (id: string) => Promise<readonly ArtifactVersionSummary[]>
  /** Whether a card of this Client reported a call. */
  readonly watched: (callId: string) => boolean
  /**
   * Show an artifact in the tab of the on-screen Session already showing it, or, with `open`, in a new tab when none
   * does; nothing happens once the Session is no longer on screen.
   * @returns settles once the artifact is shown or found not shown.
   */
  readonly show: (session: SessionId, id: string, open: boolean) => Promise<void>
}

/** An artifact the unseen turns created, or else changed, with when they created it or last changed it. */
interface Unseen {
  readonly id: string
  readonly created: boolean
  readonly at: number
}

/**
 * Follow arrivals at Sessions and show the artifacts their unseen turns created or changed.
 * @param options - the sources and the way to show an artifact.
 * @returns stops following; an arrival whose histories are being read shows nothing after that.
 */
export function followArrivals(options: ArrivalOptions): () => void {
  // The latest turn of each Session that an arrival showed in this Client.
  const shown = new Map<SessionId, number>()
  const waits = new Set<() => void>()
  let current: SessionId | undefined
  let active = true
  let releaseArrival = (): void => {}
  /** The library listing, once the first one arrived; pending while it has not and the arrivals are followed. */
  const listing = (): Promise<readonly ArtifactRecord[]> => new Promise((resolve) => {
    const settle = (): boolean => {
      const { artifacts } = options.library.getSnapshot()
      if (artifacts !== null) resolve(artifacts)
      return artifacts !== null
    }
    if (settle()) return
    const release = options.library.subscribe(() => {
      if (!settle()) return
      release()
      waits.delete(release)
    })
    waits.add(release)
  })
  const showUnseen = async (session: SessionId, after: number, through: number): Promise<void> => {
    const records = await listing()
    const found = await Promise.all(records.filter(record => record.sessionId === session).map(async record => unseenOf(
      record, await options.versions(record.id).catch((_error: unknown) => {
        // An unreadable history opens nothing for its artifact; its card and the library still open it.
        return []
      }), session, after, through, options.watched,
    )))
    if (!active || options.mounted.getSnapshot() !== session || (shown.get(session) ?? 0) >= through) return
    shown.set(session, through)
    const unseen = found.flatMap(item => item === undefined ? [] : [item]).sort((left, right) => left.at - right.at)
    for (const item of unseen) {
      if (!item.created) await options.show(session, item.id, false)
    }
    for (const item of unseen) {
      if (item.created) await options.show(session, item.id, true)
    }
  }
  const arrive = (): void => {
    const session = options.mounted.getSnapshot()
    if (session === current) return
    current = session
    releaseArrival()
    releaseArrival = () => {}
    const status = session === undefined ? undefined : options.status()
    if (session === undefined || status === undefined) return
    const read = (): boolean => {
      if (!status.readingReady.getSnapshot()) return false
      const record = status.readingOf(session)
      const after = Math.max(record?.readTurn ?? 0, shown.get(session) ?? 0)
      const through = record?.completedTurn ?? 0
      if (through > after) void showUnseen(session, after, through)
      return true
    }
    // After a reload the reading baseline may arrive after the Session came on screen.
    if (read()) return
    const release = status.readingReady.subscribe(() => {
      if (!read()) return
      release()
      releaseArrival = () => {}
    })
    releaseArrival = release
  }
  const stop = options.mounted.subscribe(arrive)
  arrive()
  return () => {
    active = false
    stop()
    releaseArrival()
    for (const release of waits) release()
    waits.clear()
  }
}

/**
 * What the unseen turns of a Session did to one artifact it created.
 * @param record - the artifact's library record.
 * @param history - the artifact's versions.
 * @param session - the Session.
 * @param after - the last turn the user saw.
 * @param through - the last unseen turn.
 * @param watched - whether a card of this Client reported a call.
 * @returns the artifact if an unwatched call of an unseen turn created or changed it, else undefined.
 */
function unseenOf(
  record: ArtifactRecord, history: readonly ArtifactVersionSummary[], session: SessionId, after: number, through: number,
  watched: (callId: string) => boolean,
): Unseen | undefined {
  const versions = history.filter(({ author }) => author.kind === 'agent' && author.sessionId === session
    && author.turn !== undefined && author.turn > after && author.turn <= through && !watched(author.callId))
  if (versions.length === 0) return undefined
  const creation = versions.find(entry => entry.version === 1)
  return creation === undefined
    ? { id: record.id, created: false, at: Math.max(...versions.map(entry => entry.createdAt)) }
    : { id: record.id, created: true, at: creation.createdAt }
}
