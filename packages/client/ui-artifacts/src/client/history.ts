/** Version history as the user sees it: one entry per change, without version numbers. */
import type { ArtifactAuthor, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'

/**
 * One change in an artifact's history. Consecutive versions an Agent published in one Session turn are one change,
 * because the model writes an artifact in several calls; every user edit and every restore is a change of its own, as
 * is each Agent version stored before turns were recorded.
 */
export interface HistoryEntry {
  /** The change's newest version, which the view shows and restores for the entry. */
  readonly version: number
  /** Every version of the change, oldest first. */
  readonly versions: readonly number[]
  /** Author of the newest version. */
  readonly author: ArtifactAuthor
  /** The versions' notes, oldest first. */
  readonly notes: readonly string[]
  /** When the newest version was made, in epoch milliseconds. */
  readonly createdAt: number
}

/**
 * Whether a version continues the change before it.
 * @param previous - author of the change's newest version.
 * @param next - author of the version after it.
 * @returns true when both come from the same Agent turn of the same Session.
 */
function sameTurn(previous: ArtifactAuthor, next: ArtifactAuthor): boolean {
  return previous.kind === 'agent' && next.kind === 'agent' && next.turn !== undefined
    && previous.turn === next.turn && previous.sessionId === next.sessionId
}

/**
 * Group versions into changes.
 * @param history - version summaries in any order.
 * @returns changes, newest first.
 */
export function historyEntries(history: readonly ArtifactVersionSummary[]): HistoryEntry[] {
  const entries: HistoryEntry[] = []
  for (const summary of [...history].sort((left, right) => left.version - right.version)) {
    const last = entries.at(-1)
    const notes = summary.note === undefined ? [] : [summary.note]
    const entry = { version: summary.version, author: summary.author, createdAt: summary.createdAt }
    if (last !== undefined && sameTurn(last.author, summary.author)) {
      entries[entries.length - 1] = { ...entry, versions: [...last.versions, summary.version], notes: [...last.notes, ...notes] }
    } else {
      entries.push({ ...entry, versions: [summary.version], notes })
    }
  }
  return entries.reverse()
}

/**
 * Find the change a version belongs to.
 * @param entries - changes from {@link historyEntries}.
 * @param version - a version number.
 * @returns the change, or undefined when no change holds the version.
 */
export function entryOf(entries: readonly HistoryEntry[], version: number): HistoryEntry | undefined {
  return entries.find(entry => entry.versions.includes(version))
}
