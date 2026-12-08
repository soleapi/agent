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
 */
export class TurnCards {
  private readonly groups = new Map<string, TurnGroup>()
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
    for (const listener of this.listeners.get(key) ?? []) listener()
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
   * Follow one group.
   * @param turn - the Session turn.
   * @param artifact - the artifact id.
   * @param listener - called after each call the group gains.
   * @returns the unsubscriber.
   */
  subscribe(turn: number, artifact: string, listener: () => void): () => void {
    const key = keyOf(turn, artifact)
    const listeners = this.listeners.get(key) ?? new Set()
    listeners.add(listener)
    this.listeners.set(key, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.listeners.delete(key)
    }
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
