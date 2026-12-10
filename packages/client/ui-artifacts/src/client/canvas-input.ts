/**
 * Wheel, gesture, and keyboard input of the board canvas, as pure functions shared by the canvas, the artifact view,
 * and the frame channel. The bindings follow Figma: a trackpad scroll pans in both axes, a mouse wheel pans
 * vertically and with Shift horizontally, a pinch or Ctrl/⌘ + wheel zooms about the pointer, and single keys pick
 * tools and zoom levels.
 */

/** Smallest canvas scale, 2%. */
export const MIN_ZOOM = 0.02
/** Largest canvas scale, 800%. */
export const MAX_ZOOM = 8

/** Pixels of one wheel line, for wheel events that count lines (`deltaMode` 1), as Firefox's mouse wheel does. */
export const WHEEL_LINE_PX = 16

/**
 * Largest wheel distance, in pixels, one zoom event counts. A mouse notch is 100 pixels and a line-mode notch of 3
 * lines is 48, so either reaches this limit and changes the zoom by the same step; a fast pinch reaches it too, which
 * keeps one event from jumping more than one notch.
 */
export const ZOOM_WHEEL_CLAMP = 24
/**
 * Wheel distance, in pixels, that halves or doubles the zoom. With {@link ZOOM_WHEEL_CLAMP}, one notch changes the zoom
 * by 2^(24/100), 18%, and a pinch event of 5 pixels by 3.5%.
 */
export const ZOOM_WHEEL_HALVING = 100

/**
 * Smallest vertical distance, in pixels, of a pixel-mode wheel event that counts as a mouse wheel notch. A browser
 * reports a notch as 40 pixels or more, and a trackpad pinch or scroll as many smaller events.
 */
export const MOUSE_NOTCH_PX = 40

/** Zoom levels the zoom in and zoom out commands step through, as scales. */
export const ZOOM_STEPS: readonly number[] = [0.02, 0.03, 0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 6, 8]

/** Wheel fields the canvas reads; a native `WheelEvent` has them all. */
export interface WheelInput {
  readonly clientX: number
  readonly clientY: number
  readonly deltaX: number
  readonly deltaY: number
  /** 0 counts pixels, 1 lines, and 2 pages. */
  readonly deltaMode: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
}

/** Key fields the canvas reads; a native or React `KeyboardEvent` has them all. */
export interface KeyInput {
  readonly key: string
  readonly code: string
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
}

/** What one wheel event does to the canvas: zoom by a factor about the pointer, or pan by screen pixels. */
export type WheelAction =
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }

/**
 * Wheel distances in pixels.
 * @param input - the wheel event.
 * @param page - height of one page in pixels, the canvas viewport's height, for `deltaMode` 2.
 * @returns the horizontal and vertical distance.
 */
export function wheelPixels(input: Pick<WheelInput, 'deltaX' | 'deltaY' | 'deltaMode'>, page: number): { readonly x: number; readonly y: number } {
  const unit = input.deltaMode === 1 ? WHEEL_LINE_PX : input.deltaMode === 2 ? page : 1
  return { x: input.deltaX * unit, y: input.deltaY * unit }
}

/**
 * Zoom factor of one zoom wheel event: 2^(-d / {@link ZOOM_WHEEL_HALVING}), with the distance d clamped to
 * ±{@link ZOOM_WHEEL_CLAMP}. Scrolling up or pinching out zooms in.
 * @param deltaY - vertical wheel distance in pixels.
 * @returns the factor, between 0.85 and 1.19.
 */
export function wheelZoomFactor(deltaY: number): number {
  const clamped = Math.min(ZOOM_WHEEL_CLAMP, Math.max(-ZOOM_WHEEL_CLAMP, deltaY))
  return 2 ** (-clamped / ZOOM_WHEEL_HALVING)
}

/**
 * Whether a wheel event comes from a mouse wheel notch rather than a trackpad: it counts lines or pages, or at least
 * {@link MOUSE_NOTCH_PX} pixels vertically.
 * @param input - the wheel event.
 * @returns true for a mouse wheel notch.
 */
export function isMouseWheel(input: Pick<WheelInput, 'deltaY' | 'deltaMode'>): boolean {
  return input.deltaMode !== 0 || Math.abs(input.deltaY) >= MOUSE_NOTCH_PX
}

/**
 * Canvas action of one wheel event. A pinch arrives as a wheel event with `ctrlKey`, so it zooms like Ctrl/⌘ + wheel.
 * Shift turns a vertical-only wheel horizontal, as browsers that do not do so themselves leave it vertical.
 * @param input - the wheel event.
 * @param page - height of one page in pixels, for `deltaMode` 2.
 * @returns the zoom factor or the pan distance; a pan moves the canvas against the wheel.
 */
export function wheelAction(input: WheelInput, page: number): WheelAction {
  const { x, y } = wheelPixels(input, page)
  if (input.ctrlKey || input.metaKey) return { kind: 'zoom', factor: wheelZoomFactor(y) }
  if (input.shiftKey && x === 0) return { kind: 'pan', dx: -y, dy: 0 }
  return { kind: 'pan', dx: -x, dy: -y }
}

/** Scale and pointer of a Safari trackpad pinch, which Safari reports as `gesturestart` and `gesturechange` events. */
export interface GestureInput {
  /** Scale since the pinch began, 1 at its start. */
  readonly scale: number
  readonly clientX: number
  readonly clientY: number
}

/**
 * Read a Safari gesture event, whose fields the DOM typings lack.
 * @param event - a `gesturestart` or `gesturechange` event.
 * @returns its scale and pointer, or undefined when a field is missing or the scale is not a positive finite number.
 */
export function gestureInput(event: Event): GestureInput | undefined {
  const scale = 'scale' in event ? event.scale : undefined
  const clientX = 'clientX' in event ? event.clientX : undefined
  const clientY = 'clientY' in event ? event.clientY : undefined
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || typeof clientX !== 'number' || typeof clientY !== 'number') return undefined
  return { scale, clientX, clientY }
}

/**
 * Zoom factor of one step of a Safari pinch, limited as a wheel zoom event is (see {@link wheelZoomFactor}).
 * @param previous - the pinch's scale at the previous event.
 * @param next - its scale now.
 * @returns the change of scale, between 0.85 and 1.19.
 */
export function gestureZoomFactor(previous: number, next: number): number {
  const limit = 2 ** (ZOOM_WHEEL_CLAMP / ZOOM_WHEEL_HALVING)
  return Math.min(limit, Math.max(1 / limit, next / previous))
}

/**
 * Scale within the canvas limits.
 * @param zoom - a scale.
 * @returns the scale clamped to 2%..800%.
 */
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))
}

/**
 * Next zoom level in a direction.
 * @param zoom - current scale.
 * @param direction - 1 zooms in, -1 zooms out.
 * @returns the nearest level of {@link ZOOM_STEPS} beyond the current scale, or the limit.
 */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  // A level within 1% of the current scale counts as the current one, so a step always changes the zoom visibly.
  const next = direction === 1
    ? ZOOM_STEPS.find(level => level > zoom * 1.01)
    : ZOOM_STEPS.findLast(level => level < zoom / 1.01)
  return next ?? (direction === 1 ? MAX_ZOOM : MIN_ZOOM)
}

/** View change of a zoom command. */
export type CanvasCommand = 'fit' | 'selection' | 'in' | 'out' | 'zoom50' | 'zoom100' | 'zoom200'

/** Canvas tool: Move selects, moves, resizes, and enters boards, Hand pans with every drag, Comment places comments. */
export type CanvasTool = 'move' | 'hand' | 'comment'

/** What a canvas key does. */
export type CanvasShortcut =
  | { readonly kind: 'command'; readonly command: CanvasCommand }
  | { readonly kind: 'tool'; readonly tool: CanvasTool }
  /** Leave the comment tool, close the comment list, or clear the selection. */
  | { readonly kind: 'escape' }
  /** Open the keyboard shortcut sheet. */
  | { readonly kind: 'shortcuts' }
  /** Hold to pan by dragging. */
  | { readonly kind: 'space' }

/** Letter keys of the tools. */
const TOOL_KEYS: Readonly<Record<string, CanvasTool>> = { v: 'move', h: 'hand', c: 'comment' }

/**
 * Canvas shortcut of a key press, Figma-compatible: Shift+0 zooms to 100%, Shift+1 fits every board, Shift+2 fits the
 * selection, + and - with or without Ctrl/⌘ zoom, V, H, and C pick the Move, Hand, and Comment tools, Esc leaves a
 * mode, Shift+/ (?) opens the shortcut sheet, and Space held pans. Digits are read by physical key, because Shift
 * changes the character they type; a tool letter matches its character, or its physical key on a layout whose
 * character is not a Latin letter. Presses with Alt, and other presses with Ctrl or ⌘, are left to the page and the
 * browser.
 * @param event - the key press.
 * @returns the shortcut, or undefined for other keys.
 */
export function canvasShortcut(event: KeyInput): CanvasShortcut | undefined {
  if (event.altKey) return undefined
  const zoomIn = event.key === '+' || event.key === '=' || event.code === 'NumpadAdd'
  const zoomOut = event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract'
  if (zoomIn) return { kind: 'command', command: 'in' }
  if (zoomOut) return { kind: 'command', command: 'out' }
  if (event.ctrlKey || event.metaKey) return undefined
  if (event.shiftKey) {
    switch (event.code) {
      case 'Digit0': return { kind: 'command', command: 'zoom100' }
      case 'Digit1': return { kind: 'command', command: 'fit' }
      case 'Digit2': return { kind: 'command', command: 'selection' }
      default: return event.key === '?' ? { kind: 'shortcuts' } : undefined
    }
  }
  if (event.key === 'Escape') return { kind: 'escape' }
  if (event.key === ' ') return { kind: 'space' }
  // A letter by its character, or by its key position when the layout types a character outside ASCII.
  const typed = /^[a-z]$/iu.test(event.key) ? event.key.toLowerCase() : undefined
  const placed = /^Key[A-Z]$/u.test(event.code) && !/^[\x20-\x7e]$/u.test(event.key) ? event.code.slice(3).toLowerCase() : undefined
  const letter = typed ?? placed
  const tool = letter === undefined ? undefined : TOOL_KEYS[letter]
  return tool === undefined ? undefined : { kind: 'tool', tool }
}

/**
 * Direction of a zoom key's shortcut, the one shortcut that zooms continuously while its key is held.
 * @param shortcut - a canvas shortcut.
 * @returns 1 for zoom in, -1 for zoom out, and undefined for every other shortcut.
 */
export function zoomDirection(shortcut: CanvasShortcut): 1 | -1 | undefined {
  if (shortcut.kind !== 'command') return undefined
  return shortcut.command === 'in' ? 1 : shortcut.command === 'out' ? -1 : undefined
}

/**
 * What a board key does. Board keys are read only from presses in the application window, never from a page's
 * forwarded input, because a page that the user interacts with keeps its own arrows, Enter, and select-all.
 */
export type BoardShortcut =
  /** Select every board: Ctrl/⌘+A. */
  | { readonly kind: 'select-all' }
  /** Move the selection by a distance in canvas pixels: an arrow key, 1 pixel, or 10 with Shift. */
  | { readonly kind: 'nudge'; readonly dx: number; readonly dy: number }
  /** Interact with the one selected board: Enter. */
  | { readonly kind: 'enter' }

/** Direction of each arrow key. */
const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
}

/**
 * Board shortcut of a key press, as in Figma: Ctrl/⌘+A selects every board, an arrow nudges the selection by 1 pixel
 * and with Shift by 10, and Enter interacts with the selected board. Presses with Alt, and arrows or Enter with Ctrl or
 * ⌘, are left to the browser.
 * @param event - the key press.
 * @returns the shortcut, or undefined for other keys.
 */
export function boardShortcut(event: KeyInput): BoardShortcut | undefined {
  if (event.altKey) return undefined
  if (event.ctrlKey || event.metaKey) {
    return !event.shiftKey && (event.key.toLowerCase() === 'a' || event.code === 'KeyA') ? { kind: 'select-all' } : undefined
  }
  const arrow = ARROWS[event.key]
  if (arrow !== undefined) {
    const step = event.shiftKey ? 10 : 1
    return { kind: 'nudge', dx: arrow[0] * step, dy: arrow[1] * step }
  }
  return event.key === 'Enter' && !event.shiftKey ? { kind: 'enter' } : undefined
}

/** Input types that take no typed text; every other input type does. */
const TEXTLESS_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit'])

/**
 * Whether a key press goes into text the user is typing: an input that takes text, a textarea, a select, or editable
 * content. Canvas shortcuts never fire there.
 * @param target - the key event's target.
 * @returns true for an editable target.
 */
export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLInputElement) return !TEXTLESS_INPUTS.has(target.type)
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLElement && target.isContentEditable
}

/**
 * Whether a key press belongs to an open menu or dialog, which reads keys itself, such as a menu's type-ahead.
 * @param target - the key event's target.
 * @returns true inside a menu or dialog.
 */
export function inMenuOrDialog(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]') !== null
}

/**
 * Whether Space activates the key press's target, such as a focused button, so Space does not start a pan there.
 * @param target - the key event's target.
 * @returns true for a button, link, tab, or summary.
 */
export function activatedBySpace(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"]') !== null
}

/**
 * Whether the device is an Apple one, whose shortcuts use ⌘ where others use Ctrl. The desktop application marks its
 * platform on the root element; a browser reports it through `navigator.platform`.
 * @returns true on macOS and iOS.
 */
export function isApple(): boolean {
  return /darwin|mac|iphone|ipad/iu.test(document.documentElement.dataset.platform ?? navigator.platform)
}
