/** Tooltip of a menu trigger, quiet while its menu is open and, after a keyboard close, until the pointer or focus leaves. */
import { useEffect, useState } from 'react'
import { pointerModality } from '@deepseek-ai/dsh-client-ui-primitives/client'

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
 * Keep a menu trigger's tooltip hidden while its menu is open. After the menu closes from the keyboard, as with Escape
 * or Enter, the tooltip stays hidden until the pointer leaves the trigger or the trigger loses focus: closing returns
 * focus to the trigger, which would otherwise show the tooltip again and keep it up for as long as the trigger keeps
 * focus. After the menu closes from a pointer, the tooltip is enabled again at once, so the next hover shows it; the
 * `Tooltip` already ignores focus that follows pointer input.
 * @param open - whether the trigger's menu is open.
 * @returns the tooltip's `disabled` flag and the trigger's handlers.
 */
export function useMenuTooltip(open: boolean): MenuTooltip {
  const [quiet, setQuiet] = useState(open)
  // Derived during render, so the tooltip is already disabled when the menu's first commit moves focus.
  if (open && !quiet) setQuiet(true)
  useEffect(() => {
    if (!open && pointerModality()) setQuiet(false)
  }, [open])
  const wake = (): void => { if (!open) setQuiet(false) }
  return { disabled: open || quiet, onPointerLeave: wake, onBlur: wake }
}
