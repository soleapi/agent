/** Pan-and-zoom canvas that lays out an artifact's boards at their recorded positions and displayed sizes. */
import {
  useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref,
} from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { clampZoom, stepZoom, wheelAction, type CanvasCommand, type CanvasTool, type WheelInput } from './canvas-input.ts'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Space kept beside and above the boards when fitting them, in screen pixels. */
const FIT_MARGIN = 32
/** Height of a board's name label above it, in screen pixels. */
const LABEL = 24
/** Screen distance a label must travel before a press becomes a move. */
const DRAG_THRESHOLD = 4
/** Duration of an animated view change, in milliseconds. */
export const VIEW_ANIMATION_MS = 200

/** Rectangle in canvas or screen pixels. */
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Canvas position: screen offset of the canvas origin and its scale. */
export interface CanvasView { readonly x: number; readonly y: number; readonly zoom: number }

/** Viewport size in screen pixels. */
type Size = Pick<Rect, 'width' | 'height'>

/**
 * View that shows a rectangle's full width, centered across the viewport, with its top edge and labels near the top.
 * Boards grow as tall as their pages, so the height does not limit the scale.
 * @param bounds - canvas rectangle to show.
 * @param viewport - viewport size in screen pixels.
 * @returns the fitted view, never above 100%.
 */
export function fitView(bounds: Rect, viewport: Size): CanvasView {
  const zoom = clampZoom(Math.min(1, Math.max(1, viewport.width - FIT_MARGIN * 2) / bounds.width))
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
 * @returns the new view, its zoom within 2%..800%.
 */
export function zoomAt(view: CanvasView, factor: number, at: { x: number; y: number }): CanvasView {
  const zoom = clampZoom(view.zoom * factor)
  const ratio = zoom / view.zoom
  return { zoom, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio }
}

/**
 * View after the viewport resized from one size to another while the user's own view stays: the canvas point at the
 * viewport's centre stays at its centre.
 * @param view - the view before the resize.
 * @param before - the old viewport size.
 * @param after - the new viewport size.
 * @returns the moved view.
 */
export function keepCenter(view: CanvasView, before: Size, after: Size): CanvasView {
  return { zoom: view.zoom, x: view.x + (after.width - before.width) / 2, y: view.y + (after.height - before.height) / 2 }
}

/**
 * View part way through an animated change, eased out.
 * @param from - the view the change starts from.
 * @param to - the view it ends at.
 * @param progress - elapsed share of the duration, 0 to 1.
 * @returns the view at that moment.
 */
export function easeView(from: CanvasView, to: CanvasView, progress: number): CanvasView {
  const eased = 1 - (1 - progress) ** 3
  const mix = (a: number, b: number): number => a + (b - a) * eased
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), zoom: mix(from.zoom, to.zoom) }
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

/** The owner's handle on the canvas, for keys and input that reach the owner instead of the canvas element. */
export interface BoardCanvasHandle {
  /**
   * Change the view; every command animates unless the user prefers reduced motion.
   * @param command - fit every board, fit the selected board (every board when none is selected), step the zoom in or
   *   out about the viewport centre, or show 50%, 100%, or 200% about it.
   */
  readonly run: (command: CanvasCommand) => void
  /**
   * Pan or zoom by one wheel event, at once.
   * @param input - the wheel event, its pointer in this window's client coordinates.
   */
  readonly wheel: (input: WheelInput) => void
  /**
   * Pan by a drag that a board's page reports, such as a middle-button drag over the page.
   * @param phase - `start` begins the drag, `move` pans by the distance since the last point, `end` finishes it.
   * @param screenX - the pointer's horizontal screen position.
   * @param screenY - the pointer's vertical screen position.
   */
  readonly pan: (phase: 'start' | 'move' | 'end', screenX: number, screenY: number) => void
  /**
   * Clear the board selection.
   * @returns whether a board was selected.
   */
  readonly clearSelection: () => boolean
}

/** Inputs of the canvas. */
export interface BoardCanvasProps extends PropsLocale<typeof NS> {
  readonly boards: readonly ArtifactBoard[]
  /** Displayed height of each board that grew with its page; other boards show at their own height. */
  readonly heights: ReadonlyMap<string, number>
  /** Render one board's content at its full size; `inert` is true while its page must not take the pointer. */
  readonly renderBoard: (board: ArtifactBoard, inert: boolean) => ReactNode
  /** Save a board's new position after the user dragged its label; absent when boards cannot move. */
  readonly onMove?: ((board: ArtifactBoard, x: number, y: number) => void) | undefined
  /** Active tool; Hand pans with every drag. */
  readonly tool: CanvasTool
  /** Whether Space is held, which pans with every drag like the Hand tool. */
  readonly space: boolean
  /** Controls floating over the canvas, given the zoom and the command runner. */
  readonly toolbar?: ((zoom: number, run: (command: CanvasCommand) => void) => ReactNode) | undefined
  /** Receives the handle while the canvas is mounted. */
  readonly ref?: Ref<BoardCanvasHandle> | undefined
}

/**
 * Lay out the boards, fit their width on first display with their top near the top, and move the view the way Figma
 * does: a trackpad scroll or the wheel pans, a pinch or Ctrl/⌘ + wheel zooms about the pointer (see
 * {@link wheelAction}), and dragging the background, a middle-button drag, a drag while Space is held, or any drag
 * with the Hand tool pans. Clicking a board's name selects it, double-clicking fits it, and, when boards can move,
 * dragging it moves the board. Commands from the toolbar and the owner animate over {@link VIEW_ANIMATION_MS}, unless
 * the user prefers reduced motion; wheel, pinch, and drags apply at once. Frames ignore the pointer while the canvas
 * pans, a board moves, Space is held, or the Hand tool is active, so the drag reaches the canvas over them. The view
 * refits when boards are added, removed, or resized, but not when a board grows with its page. When the viewport
 * resizes, the view refits if the user has not zoomed or panned since the last fit, and otherwise keeps the canvas
 * point at the viewport's centre.
 * @param props - boards, their displayed heights, the board renderer, the tool, Space, the toolbar, the handle, and copy.
 * @returns the canvas.
 */
export function BoardCanvas({ boards, heights, renderBoard, onMove, tool, space, toolbar, ref, t }: BoardCanvasProps) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  // The layout effect fits the boards once the viewport mounts, before the first paint.
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, zoom: 1 })
  const [panning, setPanning] = useState(false)
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const framePan = useRef<{ x: number; y: number } | null>(null)
  const [moving, setMoving] = useState<BoardMove | null>(null)
  const size = useRef<Size>({ width: 0, height: 0 })
  // The view the canvas shows or is animating to, read by commands that follow one another quickly.
  const target = useRef(view)
  const shown = useRef(view)
  shown.current = view
  // Whether the view is the last fit of every board, untouched since; a resize then refits.
  const fitted = useRef(false)
  const animation = useRef<number | undefined>(undefined)
  const latest = useRef({ boards, selected })
  latest.current = { boards, selected }

  const stop = (): void => {
    if (animation.current !== undefined) cancelAnimationFrame(animation.current)
    animation.current = undefined
  }
  /** Change the view at once; a user's own change ends the fitted state. */
  const jump = (next: CanvasView, fit: boolean): void => {
    stop()
    fitted.current = fit
    target.current = next
    setView(next)
  }
  const move = (change: (current: CanvasView) => CanvasView): void => {
    // A change during an animation starts from the frame on screen.
    if (animation.current !== undefined) target.current = shown.current
    jump(change(target.current), false)
  }
  /** Change the view over the animation duration. */
  const glide = (next: CanvasView, fit: boolean): void => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { jump(next, fit); return }
    stop()
    const from = shown.current
    const start = performance.now()
    target.current = next
    fitted.current = fit
    const step = (now: number): void => {
      const progress = Math.min(1, (now - start) / VIEW_ANIMATION_MS)
      setView(progress === 1 ? next : easeView(from, next, progress))
      animation.current = progress === 1 ? undefined : requestAnimationFrame(step)
    }
    animation.current = requestAnimationFrame(step)
  }
  const fitAll = (): CanvasView => fitView(boardBounds(latest.current.boards), size.current)
  const run = (command: CanvasCommand): void => {
    const center = { x: size.current.width / 2, y: size.current.height / 2 }
    const current = target.current
    const to = (zoom: number): CanvasView => zoomAt(current, zoom / current.zoom, center)
    switch (command) {
      case 'fit': glide(fitAll(), true); return
      case 'selection': {
        const board = latest.current.boards.find(entry => entry.id === latest.current.selected)
        if (board === undefined) glide(fitAll(), true)
        else glide(fitView(boardBounds([board]), size.current), false)
        return
      }
      case 'in': glide(to(stepZoom(current.zoom, 1)), false); return
      case 'out': glide(to(stepZoom(current.zoom, -1)), false); return
      case 'zoom50': glide(to(0.5), false); return
      case 'zoom100': glide(to(1), false); return
      case 'zoom200': glide(to(2), false); return
    }
  }
  const wheel = (input: WheelInput): void => {
    if (viewport === null) return
    const action = wheelAction(input, size.current.height)
    if (action.kind === 'pan') { move(current => ({ ...current, x: current.x + action.dx, y: current.y + action.dy })); return }
    const rect = viewport.getBoundingClientRect()
    move(current => zoomAt(current, action.factor, { x: input.clientX - rect.left, y: input.clientY - rect.top }))
  }
  useImperativeHandle(ref, () => ({
    run,
    wheel,
    pan: (phase, screenX, screenY) => {
      const last = framePan.current
      framePan.current = phase === 'end' ? null : { x: screenX, y: screenY }
      if (phase !== 'move' || last === null) return
      move(current => ({ ...current, x: current.x + screenX - last.x, y: current.y + screenY - last.y }))
    },
    clearSelection: () => {
      const had = latest.current.selected !== undefined
      setSelected(undefined)
      return had
    },
  }))

  const layout = boards.map(board => `${board.id}:${String(board.width)}x${String(board.height)}`).join(';')
  // Refit when the viewport mounts or boards are added, removed, or resized; a moved board keeps the view the user had.
  useLayoutEffect(() => {
    if (viewport === null) return
    size.current = { width: viewport.clientWidth, height: viewport.clientHeight }
    jump(fitAll(), true)
  }, [layout, viewport])
  useEffect(() => stop, [])

  useEffect(() => {
    if (viewport === null) return
    const observer = new ResizeObserver(() => {
      const before = size.current
      const after = { width: viewport.clientWidth, height: viewport.clientHeight }
      if (after.width === before.width && after.height === before.height) return
      size.current = after
      if (fitted.current) jump(fitAll(), true)
      else jump(keepCenter(target.current, before, after), false)
    })
    observer.observe(viewport)
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      wheel(event)
    }
    // React registers wheel listeners as passive, which cannot prevent the page from scrolling or zooming.
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('wheel', onWheel)
    }
  }, [viewport])

  const grabbing = tool === 'hand' || space
  const dragProps = (board: ArtifactBoard): HTMLAttributes<HTMLButtonElement> & { 'data-movable'?: true } => onMove === undefined ? {} : {
    'data-movable': true,
    onPointerDown: (event) => {
      // The canvas pans for other buttons, the Hand tool, and Space.
      if (event.button !== 0 || grabbing) return
      event.stopPropagation()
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
  const endPan = (): void => { drag.current = null; setPanning(false) }

  return (
    <div className={css.canvasWrap}>
      <div
        ref={setViewport}
        className={css.canvas}
        data-tool={tool}
        data-grab={grabbing || undefined}
        data-panning={panning || undefined}
        tabIndex={0}
        role="group"
        aria-label={t('canvasLabel')}
        aria-keyshortcuts="Shift+0 Shift+1 Shift+2 + - V H C Space Escape ?"
        onPointerDown={(event) => {
          const background = event.target === event.currentTarget
          // The middle button pans anywhere; the left button pans the background, or anywhere with Hand or Space.
          if (event.button === 1) event.preventDefault()
          else if (event.button !== 0 || !(background || grabbing)) return
          if (background) {
            event.currentTarget.focus({ preventScroll: true })
            setSelected(undefined)
          }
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
          move(current => ({ ...current, x: current.x + dx, y: current.y + dy }))
        }}
        onPointerUp={endPan}
        onPointerCancel={endPan}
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
                data-selected={selected === board.id || undefined}
                style={{ left: x, top: y, width: board.width, height: heights.get(board.id) ?? board.height }}>
                <button type="button" className={css.boardLabel} style={{ transform: `scale(${String(1 / view.zoom)})` }}
                  aria-pressed={selected === board.id}
                  onClick={() => { if (!grabbing) setSelected(board.id) }}
                  onDoubleClick={() => { glide(fitView(boardBounds([board]), size.current), false) }}
                  title={label} aria-label={label} {...dragProps(board)}>
                  <span className={css.boardName}>{board.name}</span>
                  <span className={css.boardSize}>{t('boardWidth', { width: board.width })}</span>
                </button>
                <div className={css.boardBody}>{renderBoard(board, panning || moving !== null || grabbing)}</div>
              </section>
            )
          })}
        </div>
      </div>
      {toolbar?.(view.zoom, run)}
    </div>
  )
}
