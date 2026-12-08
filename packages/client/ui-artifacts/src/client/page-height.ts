/**
 * Height of a whole-page board on the canvas. An html or markdown board grows from its set height to the height of its
 * page, so the canvas shows the whole page as one long board. Growing a frame also grows the page's viewport. The frame
 * runtime keeps viewport-relative lengths at the board's set size, so sections of `height: 100vh` do not follow the
 * frame; a page whose height follows the frame by other means, such as `html, body { height: 100% }`, would grow
 * without end. The board grows one step and reads the page's next report. Content that grew at least half as much as
 * the frame follows the frame height, and the board returns to its set height with the page scrolling inside it.
 * Content that grew less, such as a margin that collapses through a body of `min-height: 100%`, gets one more step to
 * the height where it meets the frame at that rate, and whatever still overflows then scrolls inside the board. A grown
 * board does not shrink while its frame stays open, because a document's scroll height never drops below its viewport.
 */

/** Content and viewport height of a board's document, in CSS pixels, measured together. */
export interface PageSize {
  /** Scroll height of the document; never below the viewport height. */
  readonly height: number
  /** Height of the frame's viewport when the content was measured. */
  readonly viewport: number
}

/**
 * How a board's displayed height `shown` follows its page:
 *
 * - `settled`: the board stays at `shown` until the page reports content taller than `content`, the content height last
 *   reported at this height.
 * - `probing`: the board just grew from `from` because the content was `before` tall; the next report shows whether
 *   the content followed the frame.
 * - `landing`: the board took the height where the content is expected to fit; the next report settles it.
 * - `fixed`: the content followed the frame height, so the board keeps its set height and ignores later reports.
 */
export type PageHeight =
  | { readonly phase: 'settled'; readonly shown: number; readonly content: number }
  | { readonly phase: 'probing'; readonly shown: number; readonly from: number; readonly before: number }
  | { readonly phase: 'landing'; readonly shown: number }
  | { readonly phase: 'fixed'; readonly shown: number }

/** Board height limit while the Host sends no `pageHeightLimit`; the Config default. */
export const ABSENT_PAGE_HEIGHT_LIMIT = 20_000

/** Rounding of the measured heights, in CSS pixels, below which two heights count as equal. */
const TOLERANCE = 1

/**
 * Content growth per pixel of frame growth from which a page counts as following the frame height. A section of the
 * frame's full height grows by the whole frame growth; a margin around a body of `min-height: 100%` adds a constant.
 */
const FOLLOWING = 0.5

/**
 * State of a board whose page has not reported yet.
 * @param base - the board's set height.
 * @returns the board shown at its set height.
 */
export function initialPageHeight(base: number): PageHeight {
  return { phase: 'settled', shown: base, content: base }
}

/**
 * Follow one report of a board's page.
 * @param current - the board's state before the report.
 * @param size - the reported content and viewport height.
 * @param base - the board's set height, the smallest height it is shown at.
 * @param limit - the tallest the board grows to; a longer page scrolls inside it.
 * @returns the next state, `current` itself when the report changes nothing.
 */
export function followPage(current: PageHeight, size: PageSize, base: number, limit: number): PageHeight {
  // A report measured before the frame took its displayed height is followed by one measured after it.
  if (current.phase === 'fixed' || Math.abs(size.viewport - current.shown) > TOLERANCE) return current
  const overflows = size.height > size.viewport + TOLERANCE
  switch (current.phase) {
    case 'landing':
      return { phase: 'settled', shown: current.shown, content: size.height }
    case 'probing': {
      if (!overflows) return { phase: 'settled', shown: current.shown, content: size.height }
      const rate = (size.height - current.before) / (current.shown - current.from)
      if (rate >= FOLLOWING) return { phase: 'fixed', shown: base }
      // On a straight line through the two reports, the content meets the frame at this height.
      const target = Math.min(limit, Math.ceil((size.height - rate * current.shown) / (1 - rate)))
      return target > current.shown ? { phase: 'landing', shown: target } : { phase: 'settled', shown: current.shown, content: size.height }
    }
    case 'settled': {
      if (!overflows || size.height <= current.content + TOLERANCE) return current
      const target = Math.min(limit, Math.ceil(size.height))
      if (target <= current.shown) return { phase: 'settled', shown: current.shown, content: size.height }
      return { phase: 'probing', shown: target, from: current.shown, before: size.height }
    }
  }
}
