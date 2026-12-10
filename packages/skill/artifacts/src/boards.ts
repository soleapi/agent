/**
 * Board sizes and positions of the versions an Agent publishes. A board an edit names that the edited version has keeps
 * its size and position, as the canvas shows them, for every value the call omits; a new board takes the default size
 * and goes to the right of the boards before it. The Client's draft of a running call (`build/draft.ts` of
 * `@deepseek-ai/dsh-client-ui-artifacts`) lays boards out by the same rule, so a board shows at one size and position
 * while the call is written and after it publishes.
 */
import type { LayoutReplacement } from './store.ts'
import type { ArtifactBoard, ArtifactBoardDefaults, ArtifactBoardLayout, BoardKind } from './types.ts'

/** A board as the model writes it: size and position may be omitted. */
export interface BoardRequest {
  readonly id: string
  readonly name: string
  readonly kind: BoardKind
  readonly entry: string
  readonly width?: number
  readonly height?: number
  readonly x?: number
  readonly y?: number
}

/** An edited version's boards as stored, and the board layout the user set on the canvas. */
export interface BoardBase {
  readonly boards: readonly ArtifactBoard[]
  /** Layout entries by board id; entries may name boards the version lacks. */
  readonly layout: ReadonlyMap<string, ArtifactBoardLayout>
}

/**
 * A board at its effective position and size.
 * @param board - a version's board.
 * @param entry - the user's layout entry of that board, if any.
 * @returns the board with the user's values over its own.
 */
export function placeBoard(board: ArtifactBoard, entry: ArtifactBoardLayout | undefined): ArtifactBoard {
  if (entry === undefined) return board
  const { board: _id, ...values } = entry
  return { ...board, ...values }
}

/**
 * Where the canvas shows a call's boards once its version publishes. A board in `shown` keeps the value shown there for
 * each of `width`, `height`, `x`, and `y` the request omits. A new board takes the default width and height for
 * omitted ones and `y` 0 for an omitted `y`; without `x`, it starts one gap to the right of the rightmost right edge of
 * the boards in `shown` and of the boards requested before it, or at 0 when that is further left.
 * @param requests - the call's boards, in order.
 * @param defaults - the size of a new board and the gap beside it.
 * @param shown - for an edit, the edited version's boards as the canvas shows them, with the user's layout over them;
 *   empty for a creation.
 * @returns the boards in request order.
 */
export function layOutBoards(
  requests: readonly BoardRequest[], defaults: ArtifactBoardDefaults, shown: readonly ArtifactBoard[],
): ArtifactBoard[] {
  const current = new Map(shown.map(board => [board.id, board]))
  const placed: ArtifactBoard[] = []
  const nextX = (): number => [...shown, ...placed].reduce((right, board) => Math.max(right, board.x + board.width + defaults.gap), 0)
  for (const request of requests) {
    const { id, name, kind, entry } = request
    const own = current.get(id)
    placed.push({
      id, name, kind, entry,
      width: request.width ?? own?.width ?? defaults.width,
      height: request.height ?? own?.height ?? defaults.height,
      x: request.x ?? own?.x ?? nextX(),
      y: request.y ?? own?.y ?? 0,
    })
  }
  return placed
}

/**
 * The boards of the version an edit publishes, and the user's layout values it replaces. Each board shows where
 * {@link layOutBoards} places it: the version keeps a known board's own width, height, and position for the values the
 * request omits, so the user's layout values for them stay in effect, and a value the request gives replaces the user's.
 * A request giving one of `x` and `y` replaces the user's position and keeps the other value where the canvas showed
 * it. A new board replaces every value of a layout the user gave an earlier board of its id.
 * @param requests - the call's boards, in order.
 * @param defaults - the size of a new board and the gap beside it.
 * @param base - the edited version's boards and the user's layout.
 * @returns the boards to store, in request order, and one replacement per board.
 */
export function editBoards(
  requests: readonly BoardRequest[], defaults: ArtifactBoardDefaults, base: BoardBase,
): { boards: ArtifactBoard[]; replaces: LayoutReplacement[] } {
  const stored = new Map(base.boards.map(board => [board.id, board]))
  const placed = layOutBoards(requests, defaults, base.boards.map(board => placeBoard(board, base.layout.get(board.id))))
  const boards: ArtifactBoard[] = []
  const replaces: LayoutReplacement[] = []
  requests.forEach((request, index) => {
    const board = placed[index] as ArtifactBoard
    const own = stored.get(request.id)
    const moved = request.x !== undefined || request.y !== undefined
    replaces.push({
      board: request.id, position: own === undefined || moved,
      width: own === undefined || request.width !== undefined, height: own === undefined || request.height !== undefined,
    })
    boards.push(own === undefined ? board : {
      ...board, width: request.width ?? own.width, height: request.height ?? own.height, ...moved ? {} : { x: own.x, y: own.y },
    })
  })
  return { boards, replaces }
}
