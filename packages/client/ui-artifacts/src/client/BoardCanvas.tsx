/**
 * Pan-and-zoom canvas that lays out an artifact's boards at their recorded positions and displayed sizes, and lets the
 * user select, move, resize, and enter them the way Figma treats frames.
 */
import {
  useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent, type ReactNode, type Ref,
} from 'react'
import type { ArtifactBoard, ArtifactBoardLayout } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  between, enclose, entryWith, HANDLES, lockedAxis, resizeBox, SNAP_SCREEN_PX, snapMove, touches,
  type Box, type Gap, type Guide, type Handle, type Resized,
} from './board-arrange.ts'
import { followStep, sameView } from './build/camera.ts'
import { CanvasMenu, type CanvasAnimationToggle, type CanvasMenuTarget } from './CanvasMenu.tsx'
import { boardPoint } from './Comments.tsx'
import type { CanvasKeys } from './CanvasToolbar.tsx'
import {
  clampZoom, gestureInput, gestureZoomFactor, isMouseWheel, MAX_ZOOM, MIN_ZOOM, stepZoom, wheelAction,
  type BoardShortcut, type CanvasCommand, type CanvasTool, type WheelInput,
} from './canvas-input.ts'
import type { NS } from './locales.ts'
import { ZoomGlide } from './zoom-motion.ts'
import css from './ArtifactView.module.css'

/** Space kept beside and above the boards when fitting them, in screen pixels. */
const FIT_MARGIN = 32
/** Height of a board's name label above it, in screen pixels. */
const LABEL = 24
/** Screen distance a press must travel before it becomes a move or a marquee. */
const DRAG_THRESHOLD = 4
/** Wait after the last arrow key before the nudged positions are saved, so a held or repeated key saves once. */
export const NUDGE_SAVE_DELAY_MS = 500
/** Duration of an animated view change, in milliseconds. */
export const VIEW_ANIMATION_MS = 200

/** Rectangle in canvas or screen pixels. */
export type Rect = Box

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
  return enclose(boards)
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

/** A pointer drag in progress on the canvas. */
type Gesture =
  /** Panning; `x` and `y` are the pointer's last client position. */
  | { readonly kind: 'pan'; readonly pointer: number; readonly x: number; readonly y: number }
  /**
   * A press on a board that becomes a move once it travels past the threshold. Released in place, `toggle` drops the
   * board from the selection, as a Shift+click on a selected board does, and `solo` selects only it.
   */
  | { readonly kind: 'press'; readonly pointer: number; readonly board: string; readonly startX: number; readonly startY: number; readonly toggle: boolean; readonly solo: boolean }
  /** Moving the selected boards by an offset in canvas pixels, after snapping. */
  | {
    readonly kind: 'move'
    readonly pointer: number
    readonly ids: readonly string[]
    readonly startX: number
    readonly startY: number
    readonly origin: Box
    readonly dx: number
    readonly dy: number
    readonly guides: readonly Guide[]
    readonly gaps: readonly Gap[]
  }
  /** Drawing a marquee between two canvas points; `base` stays selected, as with Shift. */
  | { readonly kind: 'marquee'; readonly pointer: number; readonly from: Point; readonly to: Point; readonly base: readonly string[]; readonly started: boolean; readonly startX: number; readonly startY: number }
  /** Resizing one board by a handle. */
  | { readonly kind: 'resize'; readonly pointer: number; readonly board: string; readonly handle: Handle; readonly startX: number; readonly startY: number; readonly start: Box; readonly box: Resized }

/** A point in canvas pixels. */
interface Point { readonly x: number; readonly y: number }

/** Arrow-key moves waiting to be saved. */
interface Nudge { readonly ids: readonly string[]; readonly dx: number; readonly dy: number }

/** The owner's handle on the canvas, for keys and input that reach the owner instead of the canvas element. */
export interface BoardCanvasHandle {
  /**
   * Change the view; every command animates unless the user prefers reduced motion.
   * @param command - fit every board, fit the selected boards (every board when none is selected), step the zoom in or
   *   out about the viewport centre, or show 50%, 100%, or 200% about it.
   */
  readonly run: (command: CanvasCommand) => void
  /**
   * Scale the view about the viewport centre at once, as a held zoom key does on each frame.
   * @param factor - multiplier of the zoom.
   * @returns whether the zoom can still change in the factor's direction: false once it reaches its limit.
   */
  readonly scale: (factor: number) => boolean
  /**
   * Pan or zoom by one wheel event, as a wheel over the canvas does (see {@link BoardCanvas}).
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
   * Step back one level as Escape does: leave the board the user interacts with, or else clear the selection.
   * @returns whether either happened.
   */
  readonly escape: () => boolean
  /**
   * Leave the board the user interacts with, as picking a tool does.
   * @returns whether the user was interacting with a board.
   */
  readonly leave: () => boolean
  /**
   * Apply a board key pressed in this window.
   * @param shortcut - select every board, nudge the selection, or interact with the one selected board.
   * @returns whether it did something; nothing happens while the user interacts with a board.
   */
  readonly key: (shortcut: BoardShortcut) => boolean
  /** @returns the zoom on screen now. */
  readonly zoom: () => number
}

/** A camera the canvas follows while the owner asks it to, such as the build animation's (see `build/camera.ts`). */
export interface CanvasFollow {
  /**
   * The view to move toward, read on every display frame.
   * @param viewport - viewport size in screen pixels.
   * @returns the goal, or undefined to hold the view where it is.
   */
  readonly goal: (viewport: Size) => CanvasView | undefined
  /** The user moved the view or worked with the boards; the owner stops following. */
  readonly release: () => void
}

/** Inputs of the canvas. */
export interface BoardCanvasProps extends PropsLocale<typeof NS> {
  /** Boards at their effective positions and sizes. */
  readonly boards: readonly ArtifactBoard[]
  /** Changes when the canvas should fit every board again, such as when the version adds, removes, or resizes boards. */
  readonly fitKey: string
  /** Displayed height of each board that grew with its page; other boards show at their own height. */
  readonly heights: ReadonlyMap<string, number>
  /** Render one board's content at its full size; `interactive` is true while its page takes the pointer. */
  readonly renderBoard: (board: ArtifactBoard, interactive: boolean) => ReactNode
  /** The user's layout, which the board menu's resets and the saved entries start from. */
  readonly layout: readonly ArtifactBoardLayout[]
  /** Save the whole new layout entries of the boards a gesture moved, resized, or reset; absent when boards cannot change. */
  readonly onArrange?: ((entries: readonly ArtifactBoardLayout[]) => void) | undefined
  /** A point the user picked for a comment, in the board's CSS pixels. */
  readonly onComment: (board: ArtifactBoard, x: number, y: number) => void
  /** Show one board filling the panel. */
  readonly onFill: (board: ArtifactBoard) => void
  /** Open the keyboard shortcut sheet. */
  readonly onShortcuts: () => void
  /** Active tool; Hand pans with every drag. */
  readonly tool: CanvasTool
  /** Whether Space is held, which pans with every drag like the Hand tool. */
  readonly space: boolean
  /** Keycaps the context menus show. */
  readonly keys: CanvasKeys
  /** Controls floating over the canvas, given the zoom and the command runner. */
  readonly toolbar?: ((zoom: number, run: (command: CanvasCommand) => void) => ReactNode) | undefined
  /** Receives the handle while the canvas is mounted. */
  readonly ref?: Ref<BoardCanvasHandle> | undefined
  /** Drawn over the boards in canvas coordinates, taking no pointer input, such as the build animation's cursors. */
  readonly overlay?: ReactNode
  /** Shown after a board's name and width, such as the avatars of the cursors drawing it. */
  readonly labelExtra?: ((board: ArtifactBoard) => ReactNode) | undefined
  /** Boards hidden, name included, until their frame is drawn. */
  readonly pending?: ReadonlySet<string> | undefined
  /** Camera to follow; absent while the canvas follows none. */
  readonly follow?: CanvasFollow | undefined
  /** The build animation setting its background menu toggles; absent where no build plays. */
  readonly animation?: CanvasAnimationToggle | undefined
}

/**
 * Lay out the boards, fit their width on first display with their top near the top, and work like Figma's canvas.
 *
 * - View: a trackpad scroll or the wheel pans, a pinch or Ctrl/⌘ + wheel zooms about the pointer (see
 *   {@link wheelAction}; Safari's pinch gesture events zoom by at most as much per event), over the boards and the
 *   tools bar alike, and a middle-button drag, a drag while Space is held, or any drag with the Hand tool pans.
 *   Commands from the toolbar, the menus, and the owner animate over {@link VIEW_ANIMATION_MS}, unless the user prefers
 *   reduced motion. A mouse wheel notch's zoom (see {@link isMouseWheel}) glides toward the zoom of every notch so far
 *   (see {@link ZoomGlide}) unless the user prefers reduced motion; trackpad scrolls, pinches, wheel pans, and drags
 *   apply at once. Commands, fits, and pinches end a glide. The view refits when `fitKey` changes; when the viewport
 *   resizes, it refits if the user has not zoomed or panned since the last fit, and otherwise keeps the canvas point at
 *   the viewport's centre.
 * - Selection, with the Move tool: boards are inert, and a layer over each takes the pointer; comment pins stay
 *   buttons of their own. Hovering outlines a board,
 *   a click selects it, Shift+click adds or removes it, and a drag on the background draws a marquee that selects every
 *   board it touches. A click on the background, Escape, and Ctrl/⌘+A clear or fill the selection.
 * - Moving: dragging a selected board or its name moves every selected board; Shift keeps the move on one axis. The
 *   selection snaps its edges and centre to other boards' within {@link SNAP_SCREEN_PX} screen pixels, with guide lines
 *   and the distance to the nearest board on each side; holding Ctrl/⌘ moves without snapping. Arrow keys nudge by 1
 *   pixel, 10 with Shift. A drag saves once when released; nudges save once {@link NUDGE_SAVE_DELAY_MS} after the
 *   last key.
 * - Resizing: one selected board shows edge and corner handles; dragging one changes the board's width or height with
 *   its size shown below it, Shift keeps the aspect ratio, and a double-click resets the board to its own size.
 * - Interacting: a double-click on a board, or Enter with one board selected, passes the pointer to its page with an
 *   outline and a chip until Escape, a click elsewhere, or picking a tool.
 * - Comment tool: a click on a board picks a comment point.
 * - Context menu: on a board, zoom to it, show it filling the panel, comment there, or reset its position or size; on
 *   the background, zoom to fit, zoom to 100%, or open the shortcut sheet.
 * - Following: while `follow` is given, each display frame eases the view toward its goal (see `build/camera.ts`). Any
 *   pan, zoom, view command, press on the canvas, or board key the user makes calls its `release` first.
 * - Build overlay: `overlay` is drawn over the boards in canvas coordinates, `labelExtra` follows each board's name,
 *   and boards in `pending` stay hidden until their frame is drawn.
 * @param props - boards and their layout, displayed heights, the board renderer, callbacks, the tool, Space, keycaps,
 *   the toolbar, the handle, the build overlay, label extras, pending boards, the camera to follow, and copy.
 * @returns the canvas.
 */
export function BoardCanvas(props: BoardCanvasProps) {
  const { boards, fitKey, heights, renderBoard, layout, onArrange, onComment, onFill, onShortcuts, tool, space, keys, toolbar, ref } = props
  const { overlay, labelExtra, pending, follow, animation: animationToggle } = props
  const { t } = props
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null)
  // The layout effect fits the boards once the viewport mounts, before the first paint.
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, zoom: 1 })
  const [selected, setSelected] = useState<readonly string[]>([])
  const [interacting, setInteracting] = useState<string | undefined>(undefined)
  const [gesture, setGestureState] = useState<Gesture | null>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const setGesture = (next: Gesture | null): void => {
    gestureRef.current = next
    setGestureState(next)
  }
  const [nudge, setNudge] = useState<Nudge | null>(null)
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [menu, setMenu] = useState<CanvasMenuTarget | undefined>(undefined)
  const framePan = useRef<{ x: number; y: number } | null>(null)
  // The board part the last primary press hit outside the Hand tool, for the double-click that may follow.
  const pressed = useRef<{ readonly board: ArtifactBoard; readonly part: 'label' | 'body' | Handle } | undefined>(undefined)
  const size = useRef<Size>({ width: 0, height: 0 })
  // The view the canvas shows or is animating to, read by commands that follow one another quickly.
  const target = useRef(view)
  const shown = useRef(view)
  shown.current = view
  // Whether the view is the last fit of every board, untouched since; a resize then refits.
  const fitted = useRef(false)
  const animation = useRef<number | undefined>(undefined)
  const latest = useRef({ boards, heights, selected, layout, onArrange, nudge, interacting })
  latest.current = { boards, heights, selected, layout, onArrange, nudge, interacting }
  const followed = useRef(follow)
  followed.current = follow
  /**
   * The user takes the view or the boards over, which ends following at once: a follow frame that runs before the
   * owner's next render no longer moves the view.
   */
  const takeOver = (): void => {
    followed.current?.release()
    followed.current = undefined
  }

  const boxOf = (board: ArtifactBoard): Box =>
    ({ x: board.x, y: board.y, width: board.width, height: latest.current.heights.get(board.id) ?? board.height })
  const boxesOf = (ids: readonly string[]): Box[] => latest.current.boards.filter(board => ids.includes(board.id)).map(boxOf)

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
    takeOver()
    // A change during an animation starts from the frame on screen.
    if (animation.current !== undefined) target.current = shown.current
    jump(change(target.current), false)
  }
  // The wheel glide, created once, moves the view through the newest `move`.
  const latestMove = useRef(move)
  latestMove.current = move
  const [wheelGlide] = useState(() => new ZoomGlide({
    zoom: () => target.current.zoom,
    scale: (factor, at) => { latestMove.current(current => zoomAt(current, factor, at)) },
  }))
  const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  /** Change the view over the animation duration; it ends a wheel glide. */
  const glide = (next: CanvasView, fit: boolean): void => {
    takeOver()
    wheelGlide.stop()
    if (reducedMotion()) { jump(next, fit); return }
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
  // A canvas without boards, such as a call's before it names one, keeps its view.
  const fitAll = (): CanvasView => latest.current.boards.length === 0
    ? shown.current
    : fitView(boardBounds(latest.current.boards), size.current)
  const fitBoxes = (boxes: readonly Box[]): void => { glide(fitView(enclose(boxes), size.current), false) }
  const run = (command: CanvasCommand): void => {
    const center = { x: size.current.width / 2, y: size.current.height / 2 }
    const current = target.current
    const to = (zoom: number): CanvasView => zoomAt(current, zoom / current.zoom, center)
    switch (command) {
      case 'fit': glide(fitAll(), true); return
      case 'selection': {
        const boxes = boxesOf(latest.current.selected)
        if (boxes.length === 0) glide(fitAll(), true)
        else fitBoxes(boxes)
        return
      }
      case 'in': glide(to(stepZoom(current.zoom, 1)), false); return
      case 'out': glide(to(stepZoom(current.zoom, -1)), false); return
      case 'zoom50': glide(to(0.5), false); return
      case 'zoom100': glide(to(1), false); return
      case 'zoom200': glide(to(2), false); return
    }
  }
  // The menu's commands, created once, act through the newest `run`, `fitBoxes`, and `boxOf`.
  const latestCommands = useRef({ run, fitBoxes, boxOf })
  latestCommands.current = { run, fitBoxes, boxOf }
  const runCommand = useCallback((command: CanvasCommand): void => { latestCommands.current.run(command) }, [])
  const zoomBoard = useCallback((board: ArtifactBoard): void => {
    const commands = latestCommands.current
    commands.fitBoxes([commands.boxOf(board)])
  }, [])
  const closeMenu = useCallback((): void => { setMenu(undefined) }, [])
  const resetBoard = useCallback((board: ArtifactBoard, part: 'position' | 'size'): void => {
    onArrange?.([entryWith(layout, board.id, {}, part)])
  }, [onArrange, layout])
  const wheel = (input: WheelInput): void => {
    if (viewport === null) return
    const action = wheelAction(input, size.current.height)
    if (action.kind === 'pan') { move(current => ({ ...current, x: current.x + action.dx, y: current.y + action.dy })); return }
    const rect = viewport.getBoundingClientRect()
    const at = { x: input.clientX - rect.left, y: input.clientY - rect.top }
    if (isMouseWheel(input) && !reducedMotion()) {
      // The glide starts from the view on screen, not from where an animated command would end.
      if (animation.current !== undefined) move(current => current)
      wheelGlide.add(Math.log2(action.factor), at)
      return
    }
    wheelGlide.stop()
    move(current => zoomAt(current, action.factor, at))
  }
  /** Save positions of boards moved by an offset, from their layout entries. */
  const saveMove = (ids: readonly string[], dx: number, dy: number): void => {
    const { boards: all, layout: entries, onArrange: save } = latest.current
    if (save === undefined || (dx === 0 && dy === 0)) return
    const moved = all.filter(board => ids.includes(board.id))
    save(moved.map(board => entryWith(entries, board.id, { x: Math.round(board.x + dx), y: Math.round(board.y + dy) })))
  }
  const flushNudge = (): void => {
    clearTimeout(nudgeTimer.current)
    nudgeTimer.current = undefined
    const pending = latest.current.nudge
    if (pending === null) return
    latest.current.nudge = null
    setNudge(null)
    saveMove(pending.ids, pending.dx, pending.dy)
  }
  const leave = (): boolean => {
    const was = latest.current.interacting !== undefined
    setInteracting(undefined)
    return was
  }
  useImperativeHandle(ref, () => ({
    run,
    scale: (factor) => {
      move(current => zoomAt(current, factor, { x: size.current.width / 2, y: size.current.height / 2 }))
      return factor > 1 ? target.current.zoom < MAX_ZOOM : target.current.zoom > MIN_ZOOM
    },
    wheel,
    pan: (phase, screenX, screenY) => {
      const last = framePan.current
      framePan.current = phase === 'end' ? null : { x: screenX, y: screenY }
      if (phase !== 'move' || last === null) return
      move(current => ({ ...current, x: current.x + screenX - last.x, y: current.y + screenY - last.y }))
    },
    escape: () => {
      if (leave()) return true
      const had = latest.current.selected.length > 0
      setSelected([])
      return had
    },
    leave,
    key: (shortcut) => {
      const { boards: all, selected: chosen, interacting: inside, onArrange: save, nudge: pending } = latest.current
      if (inside !== undefined) return false
      takeOver()
      switch (shortcut.kind) {
        case 'select-all':
          setSelected(all.map(board => board.id))
          return true
        case 'enter': {
          const [only, ...others] = chosen
          if (only === undefined || others.length > 0) return false
          setInteracting(only)
          return true
        }
        case 'nudge': {
          if (save === undefined || chosen.length === 0) return false
          const same = pending !== null && pending.ids.join() === chosen.join()
          const next = { ids: chosen, dx: (same ? pending.dx : 0) + shortcut.dx, dy: (same ? pending.dy : 0) + shortcut.dy }
          if (!same) flushNudge()
          latest.current.nudge = next
          setNudge(next)
          clearTimeout(nudgeTimer.current)
          nudgeTimer.current = setTimeout(flushNudge, NUDGE_SAVE_DELAY_MS)
          return true
        }
      }
    },
    zoom: () => shown.current.zoom,
  }))

  // Refit when the viewport mounts or the owner asks; a moved or resized board keeps the view the user had.
  useLayoutEffect(() => {
    if (viewport === null) return
    size.current = { width: viewport.clientWidth, height: viewport.clientHeight }
    wheelGlide.stop()
    jump(fitAll(), true)
  }, [fitKey, viewport])
  // While following, each display frame eases the view toward the camera's goal.
  const following = follow !== undefined
  useEffect(() => {
    if (!following) return undefined
    let last: number | undefined
    let frame = requestAnimationFrame(function step(now: number) {
      const seconds = last === undefined ? 0 : (now - last) / 1000
      last = now
      const goal = followed.current?.goal(size.current)
      if (goal !== undefined && !sameView(shown.current, goal)) {
        const next = followStep(shown.current, goal, seconds, size.current)
        stop()
        fitted.current = false
        target.current = next
        shown.current = next
        setView(next)
      }
      frame = requestAnimationFrame(step)
    })
    return () => { cancelAnimationFrame(frame) }
  }, [following])
  // Unmounting saves the nudges still waiting.
  useEffect(() => () => { stop(); wheelGlide.stop(); flushNudge() }, [])
  // A board that leaves the version leaves the selection.
  const ids = boards.map(board => board.id).join('\n')
  useEffect(() => {
    const present = (id: string): boolean => boards.some(board => board.id === id)
    setSelected(current => current.every(present) ? current : current.filter(present))
    setInteracting(current => current !== undefined && boards.some(board => board.id === current) ? current : undefined)
  }, [ids])
  // Picking another tool leaves the board the user interacts with.
  useEffect(() => { setInteracting(undefined) }, [tool])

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
    return () => { observer.disconnect() }
  }, [viewport])
  // The wheel and pinches over the whole canvas, its tools bar included, move the canvas and never zoom the page.
  useEffect(() => {
    if (wrap === null) return
    // Safari reports a trackpad pinch as gesture events carrying the scale since the pinch began, not as Ctrl + wheel.
    let pinch: number | undefined
    const onGesture = (event: Event): void => {
      event.preventDefault()
      const input = gestureInput(event)
      if (event.type === 'gesturestart') { pinch = input?.scale; return }
      const last = pinch
      if (event.type === 'gestureend' || input === undefined || last === undefined) { pinch = undefined; return }
      pinch = input.scale
      const rect = wrap.getBoundingClientRect()
      move(current => zoomAt(current, gestureZoomFactor(last, input.scale), { x: input.clientX - rect.left, y: input.clientY - rect.top }))
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      // A browser that reports a pinch as gesture events zooms with those alone.
      if (pinch !== undefined && (event.ctrlKey || event.metaKey)) return
      wheel(event)
    }
    const gestures = ['gesturestart', 'gesturechange', 'gestureend']
    // React registers wheel listeners as passive, which cannot prevent the page from scrolling or zooming.
    wrap.addEventListener('wheel', onWheel, { passive: false })
    for (const type of gestures) wrap.addEventListener(type, onGesture)
    return () => {
      wrap.removeEventListener('wheel', onWheel)
      for (const type of gestures) wrap.removeEventListener(type, onGesture)
    }
  }, [wrap])

  const grabbing = tool === 'hand' || space
  /** Canvas point under a pointer event on the viewport. */
  const canvasPoint = (event: ReactMouseEvent<HTMLDivElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect()
    const current = shown.current
    return { x: (event.clientX - rect.left - current.x) / current.zoom, y: (event.clientY - rect.top - current.y) / current.zoom }
  }
  /** Element an event on the canvas hit; React reports a text node's parent element as the target. */
  const elementOf = (event: ReactMouseEvent<HTMLDivElement>): Element => event.target as Element
  const boardAt = (element: Element): ArtifactBoard | undefined => {
    const id = element.closest<HTMLElement>('[data-board]')?.dataset.board
    return boards.find(board => board.id === id)
  }
  const startPan = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId)
    setGesture({ kind: 'pan', pointer: event.pointerId, x: event.clientX, y: event.clientY })
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    // The middle button pans anywhere; its press is cancelled so the browser does not autoscroll.
    if (event.button === 1) { event.preventDefault(); takeOver(); flushNudge(); startPan(event); return }
    if (event.button !== 0) return
    takeOver()
    flushNudge()
    const element = elementOf(event)
    const board = boardAt(element)
    if (board?.id !== interacting) leave()
    // A pointer press focuses the canvas without the keyboard focus ring, even right after a key press.
    if (element.closest('button') === null) event.currentTarget.focus({ preventScroll: true, focusVisible: false })
    pressed.current = undefined
    if (grabbing) { startPan(event); return }
    // A comment pin is a button of its own; capturing its press would send its click to the canvas.
    if (element.closest('[data-pin]') !== null) return
    const handle = element.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | undefined
    if (board !== undefined) pressed.current = { board, part: handle ?? (element.closest('[data-label]') === null ? 'body' : 'label') }
    if (board !== undefined && handle !== undefined) {
      event.currentTarget.setPointerCapture(event.pointerId)
      const start = boxOf(board)
      setGesture({ kind: 'resize', pointer: event.pointerId, board: board.id, handle, startX: event.clientX, startY: event.clientY, start, box: { ...start, widthChanged: false, heightChanged: false } })
      return
    }
    if (board === undefined) {
      if (tool === 'comment') { startPan(event); return }
      const base = event.shiftKey ? selected : []
      if (!event.shiftKey) setSelected([])
      const from = canvasPoint(event)
      event.currentTarget.setPointerCapture(event.pointerId)
      setGesture({ kind: 'marquee', pointer: event.pointerId, from, to: from, base, started: false, startX: event.clientX, startY: event.clientY })
      return
    }
    // The Comment tool picks points with a click on a board's layer.
    if (tool === 'comment' && element.closest('[data-hit]') !== null) return
    const already = selected.includes(board.id)
    if (!already) setSelected(event.shiftKey ? [...selected, board.id] : [board.id])
    event.currentTarget.setPointerCapture(event.pointerId)
    setGesture({
      kind: 'press', pointer: event.pointerId, board: board.id, startX: event.clientX, startY: event.clientY,
      toggle: already && event.shiftKey, solo: already && !event.shiftKey,
    })
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = gestureRef.current
    if (current?.pointer !== event.pointerId) return
    const zoom = shown.current.zoom
    switch (current.kind) {
      case 'pan': {
        const dx = event.clientX - current.x
        const dy = event.clientY - current.y
        setGesture({ ...current, x: event.clientX, y: event.clientY })
        move(view => ({ ...view, x: view.x + dx, y: view.y + dy }))
        return
      }
      case 'press':
      case 'move': {
        if (current.kind === 'press' && (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_THRESHOLD || onArrange === undefined)) return
        const moving = current.kind === 'move' ? current.ids : latest.current.selected
        const origin = current.kind === 'move' ? current.origin : enclose(boxesOf(moving))
        const others = boards.filter(board => !moving.includes(board.id)).map(boxOf)
        const rawX = (event.clientX - current.startX) / zoom
        const rawY = (event.clientY - current.startY) / zoom
        const locked = event.shiftKey ? lockedAxis(rawX, rawY) : undefined
        const snapped = snapMove(origin, locked === 'x' ? 0 : rawX, locked === 'y' ? 0 : rawY, others,
          event.ctrlKey || event.metaKey ? 0 : SNAP_SCREEN_PX / zoom, locked)
        setGesture({
          kind: 'move', pointer: current.pointer, ids: moving, startX: current.startX, startY: current.startY, origin,
          dx: snapped.dx, dy: snapped.dy, guides: snapped.guides, gaps: snapped.gaps,
        })
        return
      }
      case 'marquee': {
        const started = current.started || Math.hypot(event.clientX - current.startX, event.clientY - current.startY) >= DRAG_THRESHOLD
        if (!started) return
        const to = canvasPoint(event)
        const area = between(current.from, to)
        const touched = boards.filter(board => touches(area, boxOf(board))).map(board => board.id)
        setSelected([...current.base, ...touched.filter(id => !current.base.includes(id))])
        setGesture({ ...current, to, started })
        return
      }
      case 'resize': {
        const dx = (event.clientX - current.startX) / zoom
        const box = resizeBox(current.start, current.handle, dx, (event.clientY - current.startY) / zoom, event.shiftKey)
        setGesture({ ...current, box })
        return
      }
    }
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = gestureRef.current
    if (current?.pointer !== event.pointerId) return
    setGesture(null)
    switch (current.kind) {
      case 'press':
        if (current.toggle) setSelected(selected.filter(id => id !== current.board))
        else if (current.solo) setSelected([current.board])
        return
      case 'move':
        saveMove(current.ids, current.dx, current.dy)
        return
      case 'resize': {
        const { start, box, board } = current
        if (onArrange === undefined || (box.width === start.width && box.height === start.height)) return
        const moved = box.x !== start.x || box.y !== start.y
        onArrange([entryWith(layout, board, {
          ...box.widthChanged ? { width: box.width } : {},
          ...box.heightChanged ? { height: box.height } : {},
          ...moved ? { x: Math.round(box.x), y: Math.round(box.y) } : {},
        })])
        return
      }
      case 'pan':
      case 'marquee':
        return
    }
  }

  /**
   * A double-click fits a board by its name, enters a board in the Move tool, and resets a board's size by a handle.
   * Pointer capture sends the double-click to the canvas, so the press before it says what it hit.
   */
  const onDoubleClick = (): void => {
    const target = pressed.current
    if (target === undefined) return
    const { board, part } = target
    switch (part) {
      case 'label': fitBoxes([boxOf(board)]); return
      case 'body':
        if (tool !== 'move') return
        setSelected([board.id])
        setInteracting(board.id)
        return
      default: onArrange?.([entryWith(layout, board.id, {}, 'size')])
    }
  }

  const onContextMenu = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const board = boardAt(elementOf(event))
    if (board !== undefined && !selected.includes(board.id)) setSelected([board.id])
    const { clientX, clientY } = event
    const point = canvasPoint(event)
    setMenu(board === undefined ? { clientX, clientY } : { clientX, clientY, board, x: point.x - board.x, y: point.y - board.y })
  }

  /** The rectangle a board shows at now, during a move, nudge, or resize. */
  const placed = (board: ArtifactBoard): Box & { readonly offset: boolean } => {
    const box = boxOf(board)
    if (gesture?.kind === 'resize' && gesture.board === board.id) return { ...gesture.box, offset: true }
    const shift = gesture?.kind === 'move' && gesture.ids.includes(board.id) ? gesture : nudge?.ids.includes(board.id) === true ? nudge : undefined
    return shift === undefined ? { ...box, offset: false } : { ...box, x: box.x + shift.dx, y: box.y + shift.dy, offset: true }
  }
  const dragging = gesture !== null && gesture.kind !== 'press'
  const toScreen = (point: Point): Point => ({ x: view.x + point.x * view.zoom, y: view.y + point.y * view.zoom })
  const [single] = selected.length === 1 ? selected : []

  return (
    <div ref={setWrap} className={css.canvasWrap}>
      <div
        ref={setViewport}
        className={css.canvas}
        data-tool={tool}
        data-grab={grabbing || undefined}
        data-panning={gesture?.kind === 'pan' || undefined}
        data-gesture={dragging || undefined}
        tabIndex={0}
        role="group"
        aria-label={t('canvasLabel')}
        aria-keyshortcuts="Shift+0 Shift+1 Shift+2 + - V H C Space Escape Enter ? ArrowLeft ArrowRight ArrowUp ArrowDown Control+A Meta+A"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(event) => { if (gestureRef.current?.pointer === event.pointerId) setGesture(null) }}
        onContextMenu={onContextMenu}
        onDoubleClick={onDoubleClick}
      >
        <div className={css.plane}
          style={{ transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.zoom)})`, '--artifact-zoom': view.zoom } as CSSProperties}>
          {boards.map((board) => {
            const box = placed(board)
            const label = t('boardLabel', { name: board.name, width: board.width })
            const isSelected = selected.includes(board.id)
            const inside = interacting === board.id
            return (
              <section key={board.id} className={css.board} aria-label={board.name} data-board={board.id}
                data-pending={pending?.has(board.id) === true || undefined}
                data-moving={box.offset || undefined} data-selected={isSelected || undefined} data-interacting={inside || undefined}
                style={{ left: box.x, top: box.y, width: box.width, height: box.height }}>
                <button type="button" className={css.boardLabel} style={{ transform: `scale(${String(1 / view.zoom)})` }}
                  aria-pressed={isSelected} data-movable={onArrange === undefined ? undefined : true}
                  // A pointer press selects on pointerdown; this click is a keyboard's.
                  onClick={(event) => { if (event.detail === 0 && !grabbing) setSelected([board.id]) }}
                  data-label="" title={label} aria-label={label}>
                  <span className={css.boardName}>{board.name}</span>
                  <span className={css.boardSize}>{t('boardWidth', { width: board.width })}</span>
                  {labelExtra?.(board)}
                </button>
                <div className={css.boardBody}>{renderBoard(board, inside && !dragging && !grabbing)}</div>
                {!inside && (
                  <div className={css.boardHit} data-hit=""
                    {...tool === 'comment'
                      ? { role: 'button', tabIndex: -1, 'aria-label': t('commentHere', { board: board.name }) }
                      : { 'aria-hidden': true }}
                    onClick={(event) => {
                      if (tool !== 'comment') return
                      const point = boardPoint(event)
                      onComment(board, point.x, point.y)
                    }} />
                )}
                {inside && <span className={css.interactChip} role="status">{t('interacting')}</span>}
                {isSelected && !inside && (
                  <span className={css.sizeBadge}>{t('boardSize', { width: Math.round(box.width), height: Math.round(box.height) })}</span>
                )}
                {single === board.id && !inside && onArrange !== undefined && tool === 'move' && HANDLES.map(handle => (
                  <span key={handle} className={css.handle} data-handle={handle} aria-hidden="true" />
                ))}
              </section>
            )
          })}
          {overlay}
        </div>
        <svg className={css.overlay} aria-hidden="true">
          {gesture?.kind === 'marquee' && gesture.started && (() => {
            const from = toScreen(gesture.from)
            const to = toScreen(gesture.to)
            return (
              <rect className={css.marquee} x={Math.min(from.x, to.x)} y={Math.min(from.y, to.y)}
                width={Math.abs(to.x - from.x)} height={Math.abs(to.y - from.y)} />
            )
          })()}
          {gesture?.kind === 'move' && gesture.guides.map((guide) => {
            const start = toScreen(guide.axis === 'x' ? { x: guide.at, y: guide.from } : { x: guide.from, y: guide.at })
            const end = toScreen(guide.axis === 'x' ? { x: guide.at, y: guide.to } : { x: guide.to, y: guide.at })
            return <line key={`${guide.axis}${String(guide.at)}`} className={css.guide} data-axis={guide.axis} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />
          })}
          {gesture?.kind === 'move' && gesture.gaps.map((gap) => {
            const start = toScreen(gap.axis === 'x' ? { x: gap.from, y: gap.at } : { x: gap.at, y: gap.from })
            const end = toScreen(gap.axis === 'x' ? { x: gap.to, y: gap.at } : { x: gap.at, y: gap.to })
            return (
              <g key={`${gap.axis}${String(gap.from)}`} className={css.gap} data-axis={gap.axis}>
                <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} />
                <text x={(start.x + end.x) / 2} y={(start.y + end.y) / 2} dy={gap.axis === 'x' ? -6 : 4} dx={gap.axis === 'y' ? 6 : 0}
                  textAnchor={gap.axis === 'x' ? 'middle' : 'start'}>{String(Math.round(gap.to - gap.from))}</text>
              </g>
            )
          })}
        </svg>
      </div>
      {toolbar?.(view.zoom, run)}
      <CanvasMenu target={menu} onClose={closeMenu} layout={layout} canArrange={onArrange !== undefined} keys={keys}
        t={t}
        onZoomBoard={zoomBoard} onFill={onFill} onComment={onComment}
        onReset={resetBoard}
        onCommand={runCommand} onShortcuts={onShortcuts} animation={animationToggle} />
    </div>
  )
}
