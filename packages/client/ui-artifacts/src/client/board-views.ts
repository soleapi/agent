/**
 * How each artifact shows its boards in this browser: on the canvas, the default, or with one board filling the panel.
 * The storage value maps an artifact id to `'fill'`; an artifact shown on the canvas has no entry, so the entries name
 * only the artifacts the user switched. Storage holds whatever an earlier build or the user wrote, so each entry is read
 * rather than trusted.
 */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Browser storage key of the choices. A change an earlier build would misread takes a new key. */
export const BOARD_VIEWS_KEY = 'dsh.artifacts.board-views.v1'

/** `canvas` lays every board out at its own size; `fill` shows one board at the panel's width and height. */
export type BoardView = 'canvas' | 'fill'

/** The board view of every artifact. */
export interface BoardViews {
  /**
   * @param artifact - artifact id.
   * @returns the artifact's view; `canvas` unless the user chose `fill`.
   */
  readonly read: (artifact: string) => BoardView
  /**
   * Keep the user's choice for an artifact.
   * @param artifact - artifact id.
   * @param view - the chosen view.
   */
  readonly write: (artifact: string, view: BoardView) => void
  /**
   * @param listener - called after any artifact's choice changes.
   * @returns the unsubscriber.
   */
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * Keep the board views of every artifact in one store.
 * @param store - the store, usually persisted; its value may be anything JSON can hold.
 * @returns the views by artifact.
 */
export function createBoardViews(store: SnapshotStore<unknown>): BoardViews {
  const entries = (): [string, unknown][] => {
    const stored = store.getSnapshot()
    return typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? Object.entries(stored) : []
  }
  return {
    read: artifact => entries().some(([id, view]) => id === artifact && view === 'fill') ? 'fill' : 'canvas',
    write: (artifact, view) => {
      const others = entries().filter(([id]) => id !== artifact)
      store.set(Object.fromEntries(view === 'fill' ? [...others, [artifact, view]] : others))
    },
    subscribe: listener => store.subscribe(listener),
  }
}
