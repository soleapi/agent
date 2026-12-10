/** Board sizes and positions of the versions Agents create and edit, and the user's layout values an edit replaces. */
import { describe, expect, it } from 'vitest'
import { editBoards, layOutBoards, placeBoard, type BoardRequest } from '../src/boards.ts'
import type { ArtifactBoard, ArtifactBoardLayout } from '../src/types.ts'

const DEFAULTS = { width: 1280, height: 800, gap: 80 }

const request = (id: string, values: Partial<BoardRequest> = {}): BoardRequest =>
  ({ id, name: id, kind: 'html', entry: `${id}.html`, ...values })

const geometry = (boards: readonly ArtifactBoard[]) => boards.map(board => [board.id, board.width, board.height, board.x, board.y])

const layoutOf = (...entries: ArtifactBoardLayout[]) => new Map(entries.map(entry => [entry.board, entry]))

/** The boards of a landing page with a desktop and a phone board, as `artifact_create` stores them. */
const LANDING = layOutBoards([request('desktop', { width: 1280, height: 800 }), request('mobile', { width: 390, height: 844 })], DEFAULTS, [])

describe('creations', () => {
  it('places boards left to right after the boards before them, at y 0, with the default size for omitted values', () => {
    expect(geometry(LANDING)).toEqual([['desktop', 1280, 800, 0, 0], ['mobile', 390, 844, 1360, 0]])
    expect(geometry(layOutBoards([
      request('a'), request('b', { x: 5000, y: 40 }), request('c', { y: 300 }), request('d', { x: 10 }),
    ], DEFAULTS, []))).toEqual([['a', 1280, 800, 0, 0], ['b', 1280, 800, 5000, 40], ['c', 1280, 800, 6360, 300], ['d', 1280, 800, 10, 0]])
    // A board without x never starts left of 0.
    expect(geometry(layOutBoards([request('a', { x: -4000, y: 0 }), request('b')], DEFAULTS, []))).toEqual([['a', 1280, 800, -4000, 0], ['b', 1280, 800, 0, 0]])
  })
})

describe('edits', () => {
  it('keeps the size and position of each board the edit restates without them', () => {
    const renamed = editBoards([request('desktop', { name: 'Landing desktop' }), request('mobile', { name: 'Landing phone' })], DEFAULTS, { boards: LANDING, layout: new Map() })
    expect(renamed.boards).toEqual([
      { ...LANDING[0], name: 'Landing desktop' },
      { ...LANDING[1], name: 'Landing phone' },
    ])
    expect(renamed.replaces).toEqual([
      { board: 'desktop', position: false, width: false, height: false },
      { board: 'mobile', position: false, width: false, height: false },
    ])
  })

  it('takes each value the edit gives and keeps the others', () => {
    const { boards, replaces } = editBoards([request('desktop', { height: 900 }), request('mobile', { width: 430 })], DEFAULTS, { boards: LANDING, layout: new Map() })
    expect(geometry(boards)).toEqual([['desktop', 1280, 900, 0, 0], ['mobile', 430, 844, 1360, 0]])
    expect(replaces).toEqual([
      { board: 'desktop', position: false, width: false, height: true },
      { board: 'mobile', position: false, width: true, height: false },
    ])
  })

  it('places a new board without x right of every board, the user\'s moved ones and those the edit names before it included', () => {
    const layout = layoutOf({ board: 'mobile', x: 3000, y: 900 })
    const { boards, replaces } = editBoards([
      request('desktop'), request('mobile'), request('checkout-desktop'), request('checkout-mobile', { width: 390, height: 844, y: 120 }),
    ], DEFAULTS, { boards: LANDING, layout })
    // The moved board's stored position stays the version's; the user's position stays in effect over it.
    expect(geometry(boards)).toEqual([
      ['desktop', 1280, 800, 0, 0], ['mobile', 390, 844, 1360, 0],
      ['checkout-desktop', 1280, 800, 3470, 0], ['checkout-mobile', 390, 844, 4830, 120],
    ])
    expect(replaces.slice(2)).toEqual([
      { board: 'checkout-desktop', position: true, width: true, height: true },
      { board: 'checkout-mobile', position: true, width: true, height: true },
    ])
    // A board the edit drops still counts, so a new board never covers it before the version publishes.
    expect(geometry(layOutBoards([request('desktop'), request('extra')], DEFAULTS, LANDING))).toEqual([
      ['desktop', 1280, 800, 0, 0], ['extra', 1280, 800, 1830, 0],
    ])
    // A board the edit names later, or gives a new place, counts where the canvas shows it before the edit.
    expect(geometry(layOutBoards([request('extra'), request('mobile', { x: 9000, y: 0 })], DEFAULTS, LANDING))).toEqual([
      ['extra', 1280, 800, 1830, 0], ['mobile', 390, 844, 9000, 0],
    ])
  })

  it('keeps the user\'s size and position over the version\'s own until the edit gives a value', () => {
    const layout = layoutOf({ board: 'desktop', x: 600, y: 120, width: 1024, height: 768 })
    const shown = LANDING.map(board => placeBoard(board, layout.get(board.id)))
    const kept = editBoards([request('desktop')], DEFAULTS, { boards: LANDING, layout })
    expect(geometry(kept.boards)).toEqual([['desktop', 1280, 800, 0, 0]])
    expect(geometry(layOutBoards([request('desktop')], DEFAULTS, shown))).toEqual([['desktop', 1024, 768, 600, 120]])
    // One of x and y replaces the user's position and keeps the other value where the canvas showed it.
    const moved = editBoards([request('desktop', { x: 2000, width: 1280 })], DEFAULTS, { boards: LANDING, layout })
    expect(geometry(moved.boards)).toEqual([['desktop', 1280, 800, 2000, 120]])
    expect(moved.replaces).toEqual([{ board: 'desktop', position: true, width: true, height: false }])
    expect(geometry(layOutBoards([request('desktop', { x: 2000, width: 1280 })], DEFAULTS, shown))).toEqual([['desktop', 1280, 768, 2000, 120]])
  })

  it('gives a board the version lacks none of the layout the user gave an earlier board of its id', () => {
    const layout = layoutOf({ board: 'tablet', x: -900, y: 0, width: 600 })
    const { boards, replaces } = editBoards([request('desktop'), request('tablet', { width: 768, height: 1024 })], DEFAULTS, { boards: LANDING.slice(0, 1), layout })
    expect(geometry(boards)).toEqual([['desktop', 1280, 800, 0, 0], ['tablet', 768, 1024, 1360, 0]])
    expect(replaces[1]).toEqual({ board: 'tablet', position: true, width: true, height: true })
  })

  it('keeps the landing page boards and places the next pages beside them across two edits', () => {
    // Calls like those of a reported session, which restate the boards they rename without sizes or positions.
    const beans = editBoards([
      request('desktop', { name: 'Landing desktop 1280' }), request('mobile', { name: 'Landing phone 390' }),
      request('bean-desktop', { entry: 'bean.html', width: 1280, height: 800, x: 0, y: 6200 }),
      request('bean-mobile', { entry: 'bean.html', width: 390, height: 844, x: 1360, y: 6200 }),
    ], DEFAULTS, { boards: LANDING, layout: new Map() }).boards
    expect(geometry(beans)).toEqual([
      ['desktop', 1280, 800, 0, 0], ['mobile', 390, 844, 1360, 0], ['bean-desktop', 1280, 800, 0, 6200], ['bean-mobile', 390, 844, 1360, 6200],
    ])
    const checkout = editBoards([
      request('desktop'), request('mobile'), request('bean-desktop', { entry: 'bean.html' }), request('bean-mobile', { entry: 'bean.html' }),
      request('checkout-desktop', { width: 1280, height: 800 }), request('checkout-mobile', { width: 390, height: 844 }),
    ], DEFAULTS, { boards: beans, layout: new Map() }).boards
    expect(geometry(checkout)).toEqual([
      ['desktop', 1280, 800, 0, 0], ['mobile', 390, 844, 1360, 0], ['bean-desktop', 1280, 800, 0, 6200], ['bean-mobile', 390, 844, 1360, 6200],
      ['checkout-desktop', 1280, 800, 1830, 0], ['checkout-mobile', 390, 844, 3190, 0],
    ])
  })
})
