/** Masonry placement over a CSS grid whose implicit rows are a few pixels tall. */
import { useLayoutEffect, type RefObject } from 'react'

/**
 * Size each child of a grid to the rows its height and the grid's column gap need, so auto-placement puts it in the
 * shortest column while the children keep their document order. The grid sets `grid-auto-rows` to a small length,
 * `row-gap` to 0, and `align-self: start` on its children, so a child's own height never follows its span.
 * @param ref - the grid element.
 * @param children - the value the children are rendered from; a new value re-places them.
 */
export function useMasonry(ref: RefObject<HTMLElement | null>, children: unknown): void {
  useLayoutEffect(() => {
    const grid = ref.current
    if (grid === null) return
    const style = getComputedStyle(grid)
    // Without the grid stylesheet both read as empty; a 1px row and no gap keep every span finite.
    const row = Number.parseFloat(style.gridAutoRows) || 1
    const gap = Number.parseFloat(style.columnGap) || 0
    const place = (item: Element): void => {
      if (!(item instanceof HTMLElement)) return
      const span = Math.max(1, Math.ceil((item.getBoundingClientRect().height + gap) / row))
      item.style.gridRowEnd = `span ${String(span)}`
    }
    const items = [...grid.children]
    items.forEach(place)
    // Card heights follow the column width, which follows the window.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => { for (const entry of entries) place(entry.target) })
    for (const item of items) observer.observe(item)
    return () => { observer.disconnect() }
  }, [ref, children])
}
