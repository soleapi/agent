/**
 * What the build animation draws over the canvas and in the conversation: the named cursors, the dashed boxes they
 * drag with their size badges, the avatars of the cursors working on each board, and the team progress a tool card
 * shows. Every part follows the frames of its build stages (see `build/session.ts`) on its own, so a frame re-renders
 * these parts and nothing else.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cursorLabel, cursorName, roleName, statusText } from './build/labels.ts'
import { badgeFits, type AvatarView, type BuildFrame } from './build/scheduler.ts'
import type { BuildFrames } from './build/session.ts'
import { BOARD_UNIT, BUILD_ROLES } from './build/units.ts'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Shortest time between two updates of a card's team progress, in milliseconds. */
const PROGRESS_INTERVAL_MS = 120

/** Most avatars after a board's name: one per role fits the board label's row; the other cursors show as `+N`. */
const AVATAR_LIMIT = 4

/** Frames of one subscription: the stages it follows and their newest frames, kept while none changes. */
interface FrameCache {
  readonly sessions: readonly BuildFrames[]
  readonly current: readonly (BuildFrame | undefined)[]
  readonly frames: readonly BuildFrame[]
}

/**
 * Follow the newest frames of some stages, re-rendering on each of their display frames.
 * @param sessions - the stages, in drawing order.
 * @returns the frames of the stages whose animation still plays.
 */
export function useBuildFrames(sessions: readonly BuildFrames[]): readonly BuildFrame[] {
  const cache = useRef<FrameCache | undefined>(undefined)
  const kept = cache.current !== undefined && cache.current.sessions.length === sessions.length
    && cache.current.sessions.every((session, index) => session === sessions[index])
    ? cache.current.sessions
    : sessions
  // A subscription stays while the set of sessions does.
  const subscribe = useMemo(() => subscribeAll(kept), [kept])
  return useSyncExternalStore(subscribe, () => {
    const current = kept.map(session => session.current)
    const last = cache.current
    if (last?.sessions === kept && last.current.every((frame, index) => frame === current[index])) return last.frames
    const frames = current.flatMap(frame => frame === undefined ? [] : [frame])
    cache.current = { sessions: kept, current, frames }
    return frames
  })
}

function subscribeAll(sessions: readonly BuildFrames[]): (listener: () => void) => () => void {
  return (listener) => {
    const stops = sessions.map(session => session.subscribe(() => { listener() }))
    return () => { for (const stop of stops) stop() }
  }
}

/** Inputs of the overlay. */
export interface BuildOverlayProps extends PropsLocale<typeof NS> {
  readonly sessions: readonly BuildFrames[]
  /** @returns the canvas position of each board's top-left corner, by board id; units of other boards are not drawn. */
  readonly boards: () => ReadonlyMap<string, { readonly x: number; readonly y: number }>
  /** The canvas zoom now, which decides whether a box is large enough on screen for its badge. */
  readonly zoom: () => number
}

/**
 * Draw the cursors, the boxes being dragged, and their size badges in canvas coordinates. A box is dashed in its
 * cursor's color on a 12% tint of it; it and its badge, under the box's bottom-right corner, fade after the release;
 * a role's lead carries the label `<board> · <role>` and a helper only its numbered name, such as `Copy 2`; a cursor
 * shows smaller while pressed.
 * Cursors, labels, badges, and line widths keep their screen size at any zoom. Nothing here takes pointer input.
 * @param props - stages, board positions, the zoom, and copy.
 * @returns the overlay layer.
 */
export function BuildOverlay({ sessions, boards: positions, zoom, t }: BuildOverlayProps) {
  const frames = useBuildFrames(sessions)
  const scale = zoom()
  const boards = positions()
  return (
    <div className={css.buildLayer} aria-hidden="true" data-build-overlay="">
      {frames.map((frame, index) => (
        <div key={index}>
          {frame.units.map((unit) => {
            const board = boards.get(unit.board)
            if (board === undefined || unit.opacity <= 0) return null
            const style = {
              left: board.x + unit.rect.x, top: board.y + unit.rect.y, width: unit.rect.width, height: unit.rect.height,
              opacity: unit.opacity, '--build-color': unit.color,
            } as CSSProperties
            return <div key={`${unit.board}\n${unit.id}`} className={css.buildBox} style={style} data-build-box={unit.id === BOARD_UNIT ? 'board' : 'unit'} data-build-unit={unit.id} />
          })}
          {frame.badges.map((badge) => {
            const board = boards.get(badge.board)
            if (board === undefined || !badgeFits(badge.unit, scale)) return null
            return (
              <span key={`${badge.board}\n${badge.id}`} className={css.buildBadge} data-build-badge=""
                style={{ left: board.x + badge.x, top: board.y + badge.y, opacity: badge.opacity, background: badge.color }}>
                {t('boardSize', { width: badge.width, height: badge.height })}
              </span>
            )
          })}
          {frame.cursors.map((cursor) => {
            const board = boards.get(cursor.board)
            if (board === undefined) return null
            const style = {
              left: `calc(${String(board.x + cursor.x)}px + ${String(cursor.offsetX)}px / var(--artifact-zoom, 1))`,
              top: `calc(${String(board.y + cursor.y)}px + ${String(cursor.offsetY)}px / var(--artifact-zoom, 1))`,
              opacity: cursor.opacity, '--build-press': cursor.scale, '--build-color': cursor.color,
            } as CSSProperties
            return (
              <div key={`${cursor.board}\n${cursor.role}\n${String(cursor.rank)}`} className={css.buildCursor} style={style}
                data-build-cursor={cursor.role} data-build-rank={cursor.rank}>
                <svg width="20" height="20" viewBox="0 0 20 20">
                  <path d="M2.5 1.8 L17 9.3 L10.2 10.9 L7.2 17.6 Z" fill={cursor.color} stroke="#ffffff" strokeWidth="1.5" strokeLinejoin="round" />
                </svg>
                <span className={css.buildCursorLabel}>{cursorLabel(cursor.boardName, cursor.role, cursor.rank, t)}</span>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

/** Inputs of a board's avatars. */
export interface BoardAvatarsProps extends PropsLocale<typeof NS> {
  readonly sessions: readonly BuildFrames[]
  /** The board's id in the frames. */
  readonly board: string
}

/**
 * Show a small round avatar per cursor working on one board now, the first letter of its role in its color: each
 * working role's lead in role order, then the helpers by role and rank. At most 4 avatars show; one neutral `+N` chip
 * after them counts the other cursors.
 * @param props - stages, the board id, and copy.
 * @returns the avatars, or nothing while no cursor works on the board.
 */
export function BoardAvatars({ sessions, board, t }: BoardAvatarsProps) {
  const frames = useBuildFrames(sessions)
  const avatars = frames.flatMap(frame => frame.boards.find(view => view.id === board)?.avatars ?? []).sort(leadsFirst)
  if (avatars.length === 0) return null
  const shown = avatars.slice(0, AVATAR_LIMIT)
  const more = avatars.length - shown.length
  return (
    <span className={css.buildAvatars} aria-hidden="true" data-build-avatars="">
      {shown.map(avatar => (
        <span key={`${avatar.role}\n${String(avatar.rank)}`} className={css.buildAvatar} style={{ background: avatar.color }}
          data-role={avatar.role} data-rank={avatar.rank}>
          {Array.from(roleName(avatar.role, t))[0]}
        </span>
      ))}
      {more > 0 && (
        <span className={`${css.buildAvatar} ${css.buildAvatarMore}`} data-build-avatars-more="">
          {t('buildAvatarsMore', { count: more })}
        </span>
      )}
    </span>
  )
}

function leadsFirst(a: AvatarView, b: AvatarView): number {
  return Number(a.rank !== 1) - Number(b.rank !== 1) || BUILD_ROLES.indexOf(a.role) - BUILD_ROLES.indexOf(b.role) || a.rank - b.rank
}

/** Inputs of a card's team progress. */
export interface TeamProgressProps extends PropsLocale<typeof NS> {
  /** The stage whose drawing the progress shows. */
  readonly session: BuildFrames
  /** Class names of the progress parts, from the card's own styles. */
  readonly classes: Readonly<Record<'team' | 'board' | 'boardHead' | 'boardCount' | 'worker' | 'dot' | 'role' | 'status', string | undefined>>
}

/**
 * Show a build's progress per board, `<name> · <width>` and `<drawn> / <total>`, then one row per cursor of the board,
 * helpers included, with its color, name, and status, updating at most every 120 ms.
 * @param props - the stage, class names, and copy.
 * @returns the progress, or nothing before the first frame.
 */
export function TeamProgress({ session, classes, t }: TeamProgressProps) {
  const [frame, setFrame] = useState<BuildFrame | undefined>(session.current)
  useEffect(() => {
    let shownAt = Number.NEGATIVE_INFINITY
    let timer: ReturnType<typeof setTimeout> | undefined
    const show = (): void => {
      timer = undefined
      shownAt = performance.now()
      setFrame(session.current)
    }
    const stop = session.subscribe(() => {
      if (timer !== undefined) return
      const wait = shownAt + PROGRESS_INTERVAL_MS - performance.now()
      if (wait <= 0) show()
      else timer = setTimeout(show, wait)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [session])
  if (frame === undefined) return null
  return (
    <div className={classes.team} data-build-progress="" role="group" aria-label={t('buildTeam')}>
      {frame.boards.map(board => (
        <div key={board.id} className={classes.board}>
          <div className={classes.boardHead}>
            <span>{t('boardLabel', { name: board.name, width: board.width })}</span>
            <span className={classes.boardCount}>{t('buildProgress', { drawn: board.drawn, total: board.total })}</span>
          </div>
          {frame.status.filter(row => row.board === board.id).map(row => (
            <div key={`${row.role}\n${String(row.rank)}`} className={classes.worker} data-role={row.role} data-rank={row.rank}>
              <span className={classes.dot} style={{ background: row.color }} aria-hidden="true" />
              <span className={classes.role}>{cursorName(row.role, row.rank, t)}</span>
              <span className={classes.status}>{statusText(row.status, t)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
