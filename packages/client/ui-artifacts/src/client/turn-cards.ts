/**
 * The published artifact calls of one Session's turns, grouped so the conversation shows one card per artifact per
 * turn: the model writes an artifact in several calls, and to the user they are one change.
 */
import type { CardMeta } from './ArtifactToolCard.tsx'

/** One published call as its card registered it. */
export interface TurnCall {
  readonly callId: string
  /** Session sequence number of the call's result; it orders the calls of a turn. */
  readonly seq: number
  /** Whether the call created the artifact. */
  readonly created: boolean
  readonly meta: CardMeta
}

/** The calls of one turn that published one artifact, oldest first. */
export type TurnGroup = readonly [TurnCall, ...TurnCall[]]

/**
 * Calls registered by the cards of one Session's conversation, by turn and artifact. A call stays registered for the
 * store's life, so a card that scrolls out of view and unmounts still counts, and the group's first card keeps showing.
 * A running call that changes an artifact its turn already published reports what it is doing to the group, so the
 * group's card shows that call's progress instead of the conversation showing a second card.
 */
export class TurnCards {
  private readonly groups = new Map<string, TurnGroup>()
  private readonly turns = new Set<number>()
  /** Activity of running calls by group key, then call id, in the order the calls began reporting. */
  private readonly running = new Map<string, Map<string, string>>()
  private readonly listeners = new Map<string, Set<() => void>>()

  /**
   * Register a published call; a call already registered is ignored.
   * @param turn - the Session turn the call ran in.
   * @param call - the call.
   */
  add(turn: number, call: TurnCall): void {
    const key = keyOf(turn, call.meta.id)
    const group = this.groups.get(key) ?? []
    if (group.some(known => known.callId === call.callId)) return
    // Sorting keeps the array's length, so it still holds the call.
    this.groups.set(key, [call, ...group].sort((left, right) => left.seq - right.seq) as [TurnCall, ...TurnCall[]])
    this.turns.add(turn)
    this.notify(key)
    this.notify(String(turn))
  }

  /**
   * Whether any call of a turn has been registered.
   * @param turn - the Session turn.
   * @returns true once a call of the turn is registered.
   */
  published(turn: number): boolean {
    return this.turns.has(turn)
  }

  /**
   * Report what a running call is doing to an artifact of its turn's group, or that it stopped.
   * @param turn - the Session turn the call runs in.
   * @param artifact - the artifact id the call changes.
   * @param callId - the running call.
   * @param activity - the call's progress as the group's card shows it; undefined once the call stops running.
   */
  report(turn: number, artifact: string, callId: string, activity: string | undefined): void {
    const key = keyOf(turn, artifact)
    const calls = this.running.get(key) ?? new Map<string, string>()
    if (calls.get(callId) === activity) return
    if (activity === undefined) calls.delete(callId)
    else calls.set(callId, activity)
    if (calls.size === 0) this.running.delete(key)
    else this.running.set(key, calls)
    this.notify(key)
  }

  /**
   * Read what the running calls of a group are doing.
   * @param turn - the Session turn.
   * @param artifact - the artifact id.
   * @returns the activity of the call that began reporting last; undefined while no call of the group runs.
   */
  activity(turn: number, artifact: string): string | undefined {
    const calls = this.running.get(keyOf(turn, artifact))
    return calls === undefined ? undefined : [...calls.values()].at(-1)
  }

  /**
   * Read which running call of a group the group's card shows.
   * @param turn - the Session turn.
   * @param artifact - the artifact id.
   * @returns the id of the call that began reporting last, whose activity {@link activity} returns; undefined while no
   *   call of the group runs.
   */
  runner(turn: number, artifact: string): string | undefined {
    const calls = this.running.get(keyOf(turn, artifact))
    return calls === undefined ? undefined : [...calls.keys()].at(-1)
  }

  /**
   * Read the calls of one turn that published one artifact.
   * @param turn - the Session turn.
   * @param artifact - the artifact id.
   * @returns the calls oldest first, or undefined before any is registered; the same array until the group changes.
   */
  group(turn: number, artifact: string): TurnGroup | undefined {
    return this.groups.get(keyOf(turn, artifact))
  }

  /**
   * Follow one group, or every group of a turn.
   * @param turn - the Session turn.
   * @param artifact - the artifact id; undefined to follow the calls the turn gains for any artifact.
   * @param listener - called after each call the group gains and each change of its activity; for a whole turn, after
   *   each call the turn gains.
   * @returns the unsubscriber.
   */
  subscribe(turn: number, artifact: string | undefined, listener: () => void): () => void {
    // A turn's own key has no newline, so it never equals a group's key.
    const key = artifact === undefined ? String(turn) : keyOf(turn, artifact)
    const listeners = this.listeners.get(key) ?? new Set()
    listeners.add(listener)
    this.listeners.set(key, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.listeners.delete(key)
    }
  }

  private notify(key: string): void {
    for (const listener of this.listeners.get(key) ?? []) listener()
  }
}

function keyOf(turn: number, artifact: string): string {
  return `${String(turn)}\n${artifact}`
}

/**
 * What a turn's card says happened to the artifact.
 * @param group - the turn's calls for the artifact, oldest first; at least one.
 * @returns `created` when a call created it; otherwise `added` with the names of the boards the calls added that the
 *   newest version still has, in its board order, or `updated` with the newest call's note.
 */
export function turnChange(group: TurnGroup):
  | { readonly kind: 'created'; readonly boards: number }
  | { readonly kind: 'added'; readonly names: readonly string[] }
  | { readonly kind: 'updated'; readonly note: string | undefined } {
  const latest = group.reduce((_previous, call) => call)
  const { boards } = latest.meta
  if (group.some(call => call.created)) return { kind: 'created', boards: boards.length }
  const added = new Set(group.flatMap(call => call.meta.addedBoards ?? []))
  const names = boards.flatMap(board => added.has(board.id) ? [board.name] : [])
  return names.length > 0 ? { kind: 'added', names } : { kind: 'updated', note: latest.meta.note }
}
