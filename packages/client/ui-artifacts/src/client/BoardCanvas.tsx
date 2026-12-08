/** Pan-and-zoom canvas that lays out an artifact's boards at their recorded positions and displayed sizes. */
import {
  useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode,
} from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Smallest and largest canvas scale. */
const MIN_ZOOM = 0.05
const MAX_ZOOM = 4
/** Scale change of one zoom step from the controls or the keyboard. */
const ZOOM_STEP = 1.25
/** Space kept beside and above the boards when fitting them, in screen pixels. */
const FIT_MARGIN = 32
/** Height of a board's name label above it, in screen pixels. */
const LABEL = 24
/** Screen distance a label must travel before a press becomes a move. */
const DRAG_THRESHOLD = 4
/** Keys of the canvas shortcuts, as the tooltips show them. */
const FIT_KEYS = ['Shift', '1']
const ACTUAL_KEYS = ['Shift', '0']
const IN_KEYS = ['+']
const OUT_KEYS = ['-']

/** Rectangle in canvas or screen pixels. */
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Canvas position: screen offset of the canvas origin and its scale. */
export interface CanvasView { readonly x: number; readonly y: number; readonly zoom: number }

/**
 * View that shows a rectangle's full width, centered across the viewport, with its top edge and labels near the top.
 * Boards grow as tall as their pages, so the height does not limit the scale.
 * @param bounds - canvas rectangle to show.
 * @param viewport - viewport size in screen pixels.
 * @returns the fitted view, never above 100%.
 */
export function fitView(bounds: Rect, viewport: Pick<Rect, 'width' | 'height'>): CanvasView {
  const zoom = clamp(Math.min(1, Math.max(1, viewport.width - FIT_MARGIN * 2) / bounds.width))
  return {
    zoom,
    x: (viewport.width - bounds.width * zoom) / 2 - bounds.x * zoom,
    y: FIT_MARGIN + LABEL - bounds.y * zoom,
  }
}

/**
 * Rectangle that encloses every board.
 * @param boards - boards with positions and sizes.
 * @returns their bounding box.
 */
export function boardBounds(boards: readonly ArtifactBoard[]): Rect {
  const left = Math.min(...boards.map(board => board.x))
  const top = Math.min(...boards.map(board => board.y))
  const right = Math.max(...boards.map(board => board.x + board.width))
  const bottom = Math.max(...boards.map(board => board.y + board.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/**
 * Scale a view about a fixed screen point.
 * @param view - current view.
 * @param factor - multiplier of the zoom.
 * @param at - screen point, relative to the viewport, that stays still.
 * @returns the new view.
 */
export function zoomAt(view: CanvasView, factor: number, at: { x: number; y: number }): CanvasView {
  const zoom = clamp(view.zoom * factor)
  const ratio = zoom / view.zoom
  return { zoom, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio }
}

function clamp(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/** What a canvas control or shortcut does: fit the boards, show 100%, or zoom one step in or out. */
export type CanvasCommand = 'fit' | 'actual' | 'in' | 'out'

/**
 * Canvas command of a key press: Shift+1 fits, Shift+0 shows 100%, and + or - zooms. Presses with Ctrl, ⌘, or Alt are
 * left to the browser. Digits are read by physical key, because Shift changes the character they type.
 * @param event - the key press.
 * @returns the command, or undefined for other keys.
 */
export function canvasCommand(event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>): CanvasCommand | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined
  if (event.shiftKey && event.code === 'Digit1') return 'fit'
  if (event.shiftKey && event.code === 'Digit0') return 'actual'
  if (event.key === '+' || event.key === '=') return 'in'
  if (event.key === '-' || event.key === '_') return 'out'
  return undefined
}

/** A board drag in progress: the pointer, where it started on screen, and the offset so far in canvas pixels. */
interface BoardMove {
  readonly board: string
  readonly pointer: number
  readonly startX: number
  readonly startY: number
  readonly dx: number
  readonly dy: number
}

/** Inputs of the canvas. */
export interface BoardCanvasProps extends PropsLocale<typeof NS> {
  readonly boards: readonly ArtifactBoard[]
  /** Displayed height of each board that grew with its page; other boards show at their own height. */
  readonly heights: ReadonlyMap<string, number>
  /** Render one board's content at its full size; `inert` is true while the canvas pans or a board moves. */
  readonly renderBoard: (board: ArtifactBoard, inert: boolean) => ReactNode
  /** Save a board's new position after the user dragged its label; absent when boards cannot move. */
  readonly onMove?: ((board: ArtifactBoard, x: number, y: number) => void) | undefined
  /** Controls placed before the zoom controls, such as the view switch. */
  readonly controls?: ReactNode
}

/**
 * Lay out the boards, fit their width on first display with their top near the top, and let the user pan by dragging
 * the background or scrolling, zoom with the controls, the keyboard, or Ctrl/⌘ + scroll, fit one board by
 * double-clicking its name, and, when boards can move, drag a board by its name. A press on the background focuses the
 * canvas for its shortcuts: Shift+1 fits, Shift+0 shows 100%, and + and - zoom. Frames ignore the pointer while the
 * canvas pans or a board moves so the drag keeps going over them. The view refits when boards are added, removed, or
 * resized, but not when a board grows with its page.
 * @param props - boards, their displayed heights, the board renderer, extra controls, and copy.
 * @returns the canvas.
 */
export function BoardCanvas({ boards, heights, renderBoard, onMove, controls, t }: BoardCanvasProps) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  // The layout effect fits the boards once the viewport mounts, before the first paint.
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, zoom: 1 })
  const [panning, setPanning] = useState(false)
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const [moving, setMoving] = useState<BoardMove | null>(null)
  const size = { width: viewport?.clientWidth ?? 0, height: viewport?.clientHeight ?? 0 }
  const center = { x: size.width / 2, y: size.height / 2 }

  const fit = (target: readonly ArtifactBoard[]): void => { setView(fitView(boardBounds(target), size)) }
  const run = (command: CanvasCommand): void => {
    switch (command) {
      case 'fit': fit(boards); return
      case 'actual': setView(current => zoomAt(current, 1 / current.zoom, center)); return
      case 'in': setView(current => zoomAt(current, ZOOM_STEP, center)); return
      case 'out': setView(current => zoomAt(current, 1 / ZOOM_STEP, center)); return
    }
  }
  const layout = boards.map(board => `${board.id}:${String(board.width)}x${String(board.height)}`).join(';')
  // Refit when the viewport mounts or boards are added, removed, or resized; a moved board keeps the view the user had.
  useLayoutEffect(() => { if (viewport !== null) fit(boards) }, [layout, viewport])

  useEffect(() => {
    if (viewport === null) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const rect = viewport.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.01)
        setView(current => zoomAt(current, factor, { x: event.clientX - rect.left, y: event.clientY - rect.top }))
      } else {
        setView(current => ({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY }))
      }
    }
    // React registers wheel listeners as passive, which cannot prevent the page from scrolling.
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => { viewport.removeEventListener('wheel', onWheel) }
  }, [viewport])

  const dragProps = (board: ArtifactBoard): HTMLAttributes<HTMLButtonElement> & { 'data-movable'?: true } => onMove === undefined ? {} : {
    'data-movable': true,
    onPointerDown: (event) => {
      if (event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      setMoving({ board: board.id, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 })
    },
    onPointerMove: (event) => {
      if (moving?.pointer !== event.pointerId) return
      setMoving({ ...moving, dx: (event.clientX - moving.startX) / view.zoom, dy: (event.clientY - moving.startY) / view.zoom })
    },
    onPointerUp: (event) => {
      if (moving?.pointer !== event.pointerId) return
      setMoving(null)
      if (Math.hypot(moving.dx, moving.dy) * view.zoom < DRAG_THRESHOLD) return
      onMove(board, Math.round(board.x + moving.dx), Math.round(board.y + moving.dy))
    },
    onPointerCancel: () => { setMoving(null) },
  }

  return (
    <div className={css.canvasWrap}>
      <div
        ref={setViewport}
        className={css.canvas}
        data-panning={panning || undefined}
        tabIndex={0}
        role="group"
        aria-label={t('canvasLabel')}
        aria-keyshortcuts="Shift+1 Shift+0 + -"
        onKeyDown={(event) => {
          const command = canvasCommand(event)
          if (command === undefined) return
          event.preventDefault()
          run(command)
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.target !== event.currentTarget) return
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
          setPanning(true)
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (start?.pointer !== event.pointerId) return
          const dx = event.clientX - start.x
          const dy = event.clientY - start.y
          drag.current = { ...start, x: event.clientX, y: event.clientY }
          setView(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
        }}
        onPointerUp={() => { drag.current = null; setPanning(false) }}
        onPointerCancel={() => { drag.current = null; setPanning(false) }}
      >
        <div className={css.plane}
          style={{ transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.zoom)})`, '--artifact-zoom': view.zoom } as CSSProperties}>
          {boards.map((board) => {
            const offset = moving?.board === board.id ? moving : undefined
            const x = board.x + (offset?.dx ?? 0)
            const y = board.y + (offset?.dy ?? 0)
            const label = t('boardLabel', { name: board.name, width: board.width })
            return (
              <section key={board.id} className={css.board} aria-label={board.name} data-moving={offset === undefined ? undefined : true}
                style={{ left: x, top: y, width: board.width, height: heights.get(board.id) ?? board.height }}>
                <button type="button" className={css.boardLabel} style={{ transform: `scale(${String(1 / view.zoom)})` }}
                  onDoubleClick={() => { fit([board]) }} title={label} aria-label={label} {...dragProps(board)}>
                  <span className={css.boardName}>{board.name}</span>
                  <span className={css.boardSize}>{t('boardWidth', { width: board.width })}</span>
                </button>
                <div className={css.boardBody}>{renderBoard(board, panning || moving !== null)}</div>
              </section>
            )
          })}
        </div>
      </div>
      <div className={css.canvasControls} role="toolbar" aria-label={t('canvasControls')}>
        {controls}
        <Tooltip label={t('zoomOut')} shortcutKeys={OUT_KEYS} side="top">
          <Button size="sm" variant="toolbar" aria-label={t('zoomOut')} onClick={() => { run('out') }}>−</Button>
        </Tooltip>
        <span className={css.zoomValue} aria-live="polite">{t('percent', { percent: Math.round(view.zoom * 100) })}</span>
        <Tooltip label={t('zoomIn')} shortcutKeys={IN_KEYS} side="top">
          <Button size="sm" variant="toolbar" aria-label={t('zoomIn')} onClick={() => { run('in') }}>+</Button>
        </Tooltip>
        <Tooltip label={t('fitHint')} shortcutKeys={FIT_KEYS} side="top">
          <Button size="sm" variant="toolbar" onClick={() => { run('fit') }}>{t('fit')}</Button>
        </Tooltip>
        <Tooltip label={t('actualHint')} shortcutKeys={ACTUAL_KEYS} side="top">
          <Button size="sm" variant="toolbar" aria-label={t('actualHint')} onClick={() => { run('actual') }}>{t('percent', { percent: 100 })}</Button>
        </Tooltip>
      </div>
    </div>
  )
}
