// @vitest-environment jsdom
/** The build animation's cursors, boxes, and badges over the canvas, the avatars by a board's name, and a card's team. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardAvatars, BuildOverlay, TeamProgress } from '../src/client/BuildOverlay.tsx'
import type { AvatarView, BoardView } from '../src/client/build/scheduler.ts'
import { BOARD_UNIT } from '../src/client/build/units.ts'
import { buildFrame, fakeSession } from './build-fake-session.client.ts'
import { t } from './view-fixture.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const HOME = { x: 100, y: 50 }

describe('overlay', () => {
  it('draws boxes being dragged, size badges that fit, and labelled cursors in canvas coordinates, following each frame', () => {
    const { session, emit, listeners } = fakeSession()
    const other = fakeSession()
    let zoom = 0.5
    const boards = new Map([['home', HOME]])
    const view = render(<BuildOverlay sessions={[session, other.session]} boards={() => boards} zoom={() => zoom} t={t} />)
    const layer = view.container.querySelector<HTMLElement>('[data-build-overlay]')!
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(layer.textContent).toBe('')
    act(() => {
      emit(buildFrame({
        units: [
          { board: 'home', id: BOARD_UNIT, color: '#2563eb', phase: 'drawing', rect: { x: 0, y: 0, width: 640, height: 400 }, reveal: 0, opacity: 1 },
          { board: 'home', id: '1:h1', color: '#ea580c', phase: 'revealing', rect: { x: 10, y: 10, width: 200, height: 40 }, reveal: 0.5, opacity: 0.5 },
          { board: 'home', id: '1:h2', color: '#ea580c', phase: 'revealing', rect: { x: 10, y: 10, width: 200, height: 40 }, reveal: 1, opacity: 0 },
          { board: 'home', id: '2:p', color: '#ea580c', phase: 'drawing', rect: { x: 10, y: 60, width: 200, height: 20 }, reveal: 0, opacity: 1 },
          { board: 'gone', id: '2:p', color: '#ea580c', phase: 'drawing', rect: { x: 0, y: 0, width: 10, height: 10 }, reveal: 0, opacity: 1 },
        ],
        badges: [
          { board: 'home', id: BOARD_UNIT, color: '#2563eb', x: 640, y: 400, width: 640, height: 400, unit: { width: 1280, height: 800 }, opacity: 0.5 },
          { board: 'home', id: '3:small', color: '#ea580c', x: 20, y: 20, width: 20, height: 20, unit: { width: 20, height: 20 }, opacity: 1 },
          { board: 'gone', id: '4:p', color: '#ea580c', x: 0, y: 0, width: 400, height: 400, unit: { width: 400, height: 400 }, opacity: 1 },
        ],
        cursors: [
          { board: 'home', role: 'layout', rank: 1, color: '#2563eb', boardName: 'Home', x: 640, y: 400, offsetX: 14, offsetY: 12, scale: 0.88, opacity: 1 },
          { board: 'home', role: 'copy', rank: 2, color: '#059669', boardName: 'Home', x: 0, y: 0, offsetX: 0, offsetY: 0, scale: 1, opacity: 0.5 },
          { board: 'gone', role: 'copy', rank: 1, color: '#ea580c', boardName: 'Gone', x: 0, y: 0, offsetX: 0, offsetY: 0, scale: 1, opacity: 1 },
        ],
      }))
    })
    const boxes = [...layer.querySelectorAll<HTMLElement>('[data-build-box]')]
    // A released box stays while it fades.
    const shown = boxes.map(({ dataset, style }) =>
      [dataset.buildBox, dataset.buildUnit, style.left, style.top, style.width, style.height, style.opacity])
    expect(shown).toEqual([
      ['board', BOARD_UNIT, '100px', '50px', '640px', '400px', '1'], ['unit', '1:h1', '110px', '60px', '200px', '40px', '0.5'],
      ['unit', '2:p', '110px', '110px', '200px', '20px', '1'],
    ])
    expect(boxes[0]!.style.getPropertyValue('--build-color')).toBe('#2563eb')
    const badges = [...layer.querySelectorAll<HTMLElement>('[data-build-badge]')]
    expect(badges.map(badge => [badge.textContent, badge.style.left, badge.style.top, badge.style.opacity])).toEqual([['640 × 400', '740px', '450px', '0.5']])
    const cursors = [...layer.querySelectorAll<HTMLElement>('[data-build-cursor]')]
    expect(cursors.map(cursor => [cursor.dataset.buildCursor, cursor.dataset.buildRank, cursor.textContent])).toEqual([
      ['layout', '1', 'Home · Layout'], ['copy', '2', 'Copy 2'],
    ])
    expect(cursors[0]!.style.left).toBe('calc(740px + 14px / var(--artifact-zoom, 1))')
    expect(cursors[0]!.style.getPropertyValue('--build-press')).toBe('0.88')
    expect(cursors[0]!.querySelector('path')!.getAttribute('fill')).toBe('#2563eb')
    // A badge shows only while its whole unit is large enough on screen.
    zoom = 0.05
    act(() => { emit(buildFrame({ badges: [{ board: 'home', id: '5:p', color: '#000', x: 1, y: 1, width: 1, height: 1, unit: { width: 400, height: 40 }, opacity: 1 }] })) })
    expect(layer.querySelectorAll('[data-build-badge]')).toHaveLength(0)
    // The same sessions in a new array keep the subscription.
    const before = listeners()
    view.rerender(<BuildOverlay sessions={[session, other.session]} boards={() => boards} zoom={() => zoom} t={t} />)
    expect(listeners()).toBe(before)
    view.rerender(<BuildOverlay sessions={[session]} boards={() => boards} zoom={() => zoom} t={t} />)
    expect(other.listeners()).toBe(0)
    act(() => { emit(undefined) })
    expect(layer.textContent).toBe('')
    view.unmount()
    expect(listeners()).toBe(0)
  })
})

describe('avatars', () => {
  const home = (avatars: readonly AvatarView[]): BoardView => ({ id: 'home', name: 'Home', width: 1280, drawn: 1, total: 9, avatars })
  const shown = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-build-avatars] > span')]
    .map(avatar => [avatar.textContent, avatar.dataset.role ?? null, avatar.dataset.rank ?? null])

  it('shows the role initial of each cursor working on the board, in its color, while at most 4 work', () => {
    const { session, emit } = fakeSession()
    const view = render(<BoardAvatars sessions={[session]} board="home" t={t} />)
    expect(view.container.textContent).toBe('')
    act(() => {
      emit(buildFrame({
        boards: [
          home([
            { role: 'layout', rank: 1, color: '#2563eb' }, { role: 'data', rank: 1, color: '#db2777' },
            { role: 'data', rank: 2, color: '#059669' }, { role: 'data', rank: 3, color: '#7c3aed' },
          ]),
          { id: 'other', name: 'Other', width: 390, avatars: [{ role: 'copy', rank: 1, color: '#ea580c' }], drawn: 0, total: 1 },
        ],
      }))
    })
    const avatars = [...view.container.querySelectorAll<HTMLElement>('[data-build-avatars] > span')]
    expect(avatars.map(avatar => [avatar.textContent, avatar.dataset.role, avatar.dataset.rank, avatar.style.background])).toEqual([
      ['L', 'layout', '1', 'rgb(37, 99, 235)'], ['D', 'data', '1', 'rgb(219, 39, 119)'], ['D', 'data', '2', 'rgb(5, 150, 105)'],
      ['D', 'data', '3', 'rgb(124, 58, 237)'],
    ])
    expect(view.container.querySelector('[data-build-avatars-more]')).toBeNull()
    act(() => { emit(buildFrame({ boards: [] })) })
    expect(view.container.textContent).toBe('')
  })

  it('shows each working role\'s lead first, then helpers by role and rank, and counts the cursors past 4 in one chip', () => {
    const { session, emit } = fakeSession()
    const view = render(<BoardAvatars sessions={[session]} board="home" t={t} />)
    act(() => {
      emit(buildFrame({
        boards: [home([
          { role: 'layout', rank: 1, color: '#2563eb' }, { role: 'copy', rank: 1, color: '#ea580c' },
          { role: 'copy', rank: 2, color: '#059669' }, { role: 'copy', rank: 3, color: '#7c3aed' },
          { role: 'visual', rank: 1, color: '#0891b2' }, { role: 'data', rank: 1, color: '#db2777' }, { role: 'data', rank: 2, color: '#ca8a04' },
        ])],
      }))
    })
    expect(shown(view.container)).toEqual([
      ['L', 'layout', '1'], ['C', 'copy', '1'], ['V', 'visual', '1'], ['D', 'data', '1'], ['+3', null, null],
    ])
    expect(view.container.querySelector('[data-build-avatars-more]')!.textContent).toBe('+3')
    // With fewer roles working, helpers fill the places the missing leads leave, by role and rank.
    act(() => {
      emit(buildFrame({
        boards: [home([
          { role: 'copy', rank: 1, color: '#ea580c' }, { role: 'copy', rank: 2, color: '#059669' }, { role: 'copy', rank: 3, color: '#7c3aed' },
          { role: 'data', rank: 1, color: '#db2777' }, { role: 'data', rank: 2, color: '#ca8a04' }, { role: 'data', rank: 3, color: '#0891b2' },
        ])],
      }))
    })
    expect(shown(view.container)).toEqual([['C', 'copy', '1'], ['D', 'data', '1'], ['C', 'copy', '2'], ['C', 'copy', '3'], ['+2', null, null]])
  })
})

describe('team progress', () => {
  const classes = { team: 'team', board: 'board', boardHead: 'head', boardCount: 'count', worker: 'worker', dot: 'dot', role: 'role', status: 'status' }

  it('lists each board with its drawn units and each cursor with its role and status, at most every 120 ms', () => {
    vi.useFakeTimers()
    const { session, emit, listeners } = fakeSession()
    const view = render(<TeamProgress session={session} classes={classes} t={t} />)
    expect(view.container.textContent).toBe('')
    const frame = (drawn: number) => buildFrame({
      boards: [{ id: 'home', name: 'Home', width: 1280, avatars: [], drawn, total: 9 }],
      status: [
        { board: 'home', role: 'layout', rank: 1, color: '#2563eb', status: { state: 'drawing', count: 0, kind: 'section', section: 'Hero' } },
        { board: 'home', role: 'copy', rank: 1, color: '#ea580c', status: { state: 'waiting', count: 0 } },
        { board: 'home', role: 'copy', rank: 2, color: '#059669', status: { state: 'between', count: 3 } },
        { board: 'other', role: 'data', rank: 1, color: '#db2777', status: { state: 'done', count: 1 } },
      ],
    })
    act(() => { emit(frame(1)) })
    const group = view.getByRole('group', { name: 'Build progress' })
    expect(group.querySelector('.head')!.textContent).toBe('Home · 12801 / 9')
    expect([...group.querySelectorAll('.worker')].map(row => row.textContent)).toEqual([
      'LayoutDrawing Hero · section', 'CopyWaiting', `Copy 2${t('buildBetween')}`,
    ])
    act(() => {
      emit(frame(2))
      emit(frame(3))
    })
    expect(group.querySelector('.count')!.textContent).toBe('1 / 9')
    act(() => { vi.advanceTimersByTime(120) })
    expect(group.querySelector('.count')!.textContent).toBe('3 / 9')
    act(() => { vi.advanceTimersByTime(500) })
    act(() => { emit(frame(4)) })
    expect(group.querySelector('.count')!.textContent).toBe('4 / 9')
    act(() => { emit(frame(5)) })
    view.unmount()
    expect(listeners()).toBe(0)
  })
})
