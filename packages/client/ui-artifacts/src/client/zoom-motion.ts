/**
 * Timed zoom motions of the board canvas: a zoom key held past a short delay zooms continuously at a constant rate, and
 * mouse wheel notches glide to their accumulated zoom instead of jumping. Both advance on animation frames by the real
 * time elapsed between frames, so their speed does not depend on the frame rate.
 */
import { MAX_ZOOM, MIN_ZOOM } from './canvas-input.ts'

/** Time a zoom key must stay down after its press before it zooms continuously, in milliseconds. */
export const ZOOM_HOLD_DELAY_MS = 300
/** Doublings per second of a held zoom key: the zoom doubles or halves every second. */
export const ZOOM_HOLD_RATE = 1
/**
 * Longest wait between repeated key presses of a zoom key held with ⌘, in milliseconds, after which the key counts as
 * released. macOS sends no key release for a key released while ⌘ stays down, so the repeats stand in for it: such a
 * key zooms continuously only once its repeats arrive, and stops when they stop.
 */
export const ZOOM_HOLD_REPEAT_GAP_MS = 300
/** Fastest wheel glide, in doublings per second. */
export const WHEEL_GLIDE_MAX_RATE = 3
/** Shortest time one wheel notch's zoom change takes, in milliseconds. */
export const WHEEL_GLIDE_MIN_MS = 100

/** Zoom direction: 1 zooms in, -1 zooms out. */
export type ZoomDirection = 1 | -1

/** Key fields a held zoom key is matched by. */
export interface ZoomKeyPress {
  readonly key: string
  readonly code: string
  readonly metaKey: boolean
  /** Whether the press is the operating system's repeat of a held key. */
  readonly repeat: boolean
}

/** What a held zoom key changes. */
export interface ZoomHoldTarget {
  /**
   * Step to the next zoom level in a direction, as a single press does.
   * @param direction - the key's direction.
   */
  readonly step: (direction: ZoomDirection) => void
  /**
   * Scale the view about the viewport centre at once.
   * @param factor - multiplier of the zoom.
   * @returns whether the zoom can still change in the factor's direction; false at a limit or without a canvas.
   */
  readonly scale: (factor: number) => boolean
}

/** The zoom key that is down. */
interface Held {
  readonly direction: ZoomDirection
  /** Physical key, or the character on a key event that reports no physical key. */
  readonly id: string
  readonly metaKey: boolean
  /** Pending start of the continuous zoom. */
  timer: ReturnType<typeof setTimeout> | undefined
  frame: number | undefined
  /** Time of the previous frame or of the start, in `performance.now()` milliseconds. */
  last: number
  /** Time of the last repeated press, once one arrived. */
  repeated: number | undefined
  /** Whether a key held with ⌘ is past the delay and waits for its first repeat to zoom continuously. */
  waiting: boolean
}

/** Identity of a key across its press and release: the physical key, or the character when the event has none. */
function keyId(press: Pick<ZoomKeyPress, 'key' | 'code'>): string {
  return press.code === '' ? press.key : press.code
}

/**
 * Zoom key holding: a press steps the zoom once; the key still down {@link ZOOM_HOLD_DELAY_MS} after its press zooms
 * continuously at {@link ZOOM_HOLD_RATE} doublings per second until it is released or {@link ZoomHold.stop} is called.
 * Repeated presses never step again. A press of the other zoom key ends the hold and starts its own. A key held with ⌘
 * zooms continuously only once its first repeated press arrives, as a tap of the key while ⌘ stays down reports no
 * release; it ends when ⌘ is released or when its repeated presses stop for {@link ZOOM_HOLD_REPEAT_GAP_MS}.
 */
export class ZoomHold {
  private held: Held | undefined

  /**
   * @param target - the view the hold steps and scales.
   */
  constructor(private readonly target: ZoomHoldTarget) {}

  /**
   * Take a zoom key press.
   * @param direction - the key's direction.
   * @param press - the press.
   */
  press(direction: ZoomDirection, press: ZoomKeyPress): void {
    const held = this.held
    if (press.repeat) {
      if (held === undefined || held.id !== keyId(press)) return
      held.repeated = performance.now()
      if (held.waiting) this.start(held)
      return
    }
    this.stop()
    const next: Held = {
      direction, id: keyId(press), metaKey: press.metaKey, timer: undefined, frame: undefined, last: 0, repeated: undefined, waiting: false,
    }
    this.held = next
    this.target.step(direction)
    next.timer = setTimeout(() => {
      next.timer = undefined
      if (next.metaKey && next.repeated === undefined) next.waiting = true
      else this.start(next)
    }, ZOOM_HOLD_DELAY_MS)
  }

  /**
   * Take a key release; the release of the held key, or of ⌘ for a key held with it, ends the hold.
   * @param release - the released key.
   */
  release(release: Pick<ZoomKeyPress, 'key' | 'code'>): void {
    const held = this.held
    if (held === undefined) return
    if (keyId(release) === held.id || (held.metaKey && release.key === 'Meta')) this.stop()
  }

  /** End the hold, including a continuous zoom that has not started yet. */
  stop(): void {
    const held = this.held
    if (held === undefined) return
    this.held = undefined
    clearTimeout(held.timer)
    if (held.frame !== undefined) cancelAnimationFrame(held.frame)
  }

  /** Start the continuous zoom on the next frame. */
  private start(held: Held): void {
    held.waiting = false
    held.last = performance.now()
    held.frame = requestAnimationFrame(() => { this.advance(held) })
  }

  /** Zoom by the time since the previous frame; {@link ZoomHold.stop} cancels the next frame. */
  private advance(held: Held): void {
    held.frame = undefined
    const now = performance.now()
    if (held.metaKey && held.repeated !== undefined && now - held.repeated > ZOOM_HOLD_REPEAT_GAP_MS) { this.stop(); return }
    const elapsed = now - held.last
    held.last = now
    const more = this.target.scale(2 ** (held.direction * ZOOM_HOLD_RATE * elapsed / 1000))
    if (more) held.frame = requestAnimationFrame(() => { this.advance(held) })
  }
}

/** A point in the canvas viewport, in screen pixels relative to its top-left corner. */
export interface ViewportPoint { readonly x: number; readonly y: number }

/** What a wheel glide changes. */
export interface ZoomGlideTarget {
  /**
   * The zoom shown now.
   * @returns the scale.
   */
  readonly zoom: () => number
  /**
   * Scale the view about a viewport point at once.
   * @param factor - multiplier of the zoom.
   * @param at - the point that stays still.
   */
  readonly scale: (factor: number, at: ViewportPoint) => void
}

/** A glide in progress. */
interface Gliding {
  /** Doublings still to go; negative zooms out. */
  remaining: number
  /** Doublings per millisecond. */
  speed: number
  at: ViewportPoint
  last: number
  frame: number
}

/**
 * Mouse wheel zoom glide. Each notch adds its change to a target zoom in doublings, so notches in quick succession add
 * up, and the view moves toward the target at a constant speed about the last notch's pointer. The speed is set at
 * each notch so the whole remaining change takes {@link WHEEL_GLIDE_MIN_MS}, but never more than
 * {@link WHEEL_GLIDE_MAX_RATE} doublings per second. The target stays within the canvas zoom limits.
 */
export class ZoomGlide {
  private gliding: Gliding | undefined

  /**
   * @param target - the view the glide scales.
   */
  constructor(private readonly target: ZoomGlideTarget) {}

  /**
   * Add one notch's change.
   * @param doublings - the change in doublings; positive zooms in.
   * @param at - the pointer, which stays still while the view glides.
   */
  add(doublings: number, at: ViewportPoint): void {
    const zoom = this.target.zoom()
    const wanted = (this.gliding?.remaining ?? 0) + doublings
    const remaining = Math.min(Math.log2(MAX_ZOOM / zoom), Math.max(Math.log2(MIN_ZOOM / zoom), wanted))
    const speed = Math.min(WHEEL_GLIDE_MAX_RATE / 1000, Math.abs(remaining) / WHEEL_GLIDE_MIN_MS)
    const gliding = this.gliding
    if (gliding === undefined) {
      if (remaining === 0) return
      const started: Gliding = { remaining, speed, at, last: performance.now(), frame: 0 }
      started.frame = requestAnimationFrame(() => { this.advance(started) })
      this.gliding = started
      return
    }
    gliding.remaining = remaining
    gliding.speed = speed
    gliding.at = at
  }

  /** Stop where the view is. */
  stop(): void {
    if (this.gliding !== undefined) cancelAnimationFrame(this.gliding.frame)
    this.gliding = undefined
  }

  /** Move toward the target by the time since the previous frame; {@link ZoomGlide.stop} cancels the next frame. */
  private advance(gliding: Gliding): void {
    const now = performance.now()
    const reach = gliding.speed * (now - gliding.last)
    gliding.last = now
    const change = Math.sign(gliding.remaining) * Math.min(Math.abs(gliding.remaining), reach)
    gliding.remaining -= change
    this.target.scale(2 ** change, gliding.at)
    if (gliding.remaining === 0) { this.gliding = undefined; return }
    gliding.frame = requestAnimationFrame(() => { this.advance(gliding) })
  }
}
