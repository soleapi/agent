/** Tooltip of a menu trigger, quiet while its menu is open and after it closes until the pointer or focus leaves. */
import { useState } from 'react'

/** Props for a menu trigger's `Tooltip` and its trigger button. */
export interface MenuTooltip {
  /** Pass to the `Tooltip`'s `disabled`. */
  readonly disabled: boolean
  /** Pass to the trigger button. */
  readonly onPointerLeave: () => void
  /** Pass to the trigger button. */
  readonly onBlur: () => void
}

/**
 * Keep a menu trigger's tooltip hidden while its menu is open and after it closes, until the pointer leaves the
 * trigger or the trigger loses focus. Closing a menu returns focus to its trigger, which would otherwise show the
 * tooltip again and keep it up for as long as the trigger keeps focus.
 * @param open - whether the trigger's menu is open.
 * @returns the tooltip's `disabled` flag and the trigger's handlers.
 */
export function useMenuTooltip(open: boolean): MenuTooltip {
  const [quiet, setQuiet] = useState(open)
  // Derived during render, so the tooltip is already disabled when the menu's first commit moves focus.
  if (open && !quiet) setQuiet(true)
  const wake = (): void => { if (!open) setQuiet(false) }
  return { disabled: open || quiet, onPointerLeave: wake, onBlur: wake }
}
