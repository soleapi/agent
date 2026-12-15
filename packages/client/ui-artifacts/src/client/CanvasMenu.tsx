/** Context menus of the board canvas: one for a board, one for the background. */
import { useCallback } from 'react'
import type { ArtifactBoard, ArtifactBoardLayout } from '@deepseek-ai/dsh-artifacts/types'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasKeys } from './CanvasToolbar.tsx'
import type { CanvasCommand } from './canvas-input.ts'
import type { NS } from './locales.ts'

/** Where the user opened a menu: the client point and, over a board, that board and the point in its CSS pixels. */
export type CanvasMenuTarget =
  | { readonly clientX: number; readonly clientY: number; readonly board?: undefined }
  | { readonly clientX: number; readonly clientY: number; readonly board: ArtifactBoard; readonly x: number; readonly y: number }

/** Inputs of the canvas menus. */
export interface CanvasMenuProps extends PropsLocale<typeof NS> {
  /** The open menu's target; undefined while closed. */
  readonly target: CanvasMenuTarget | undefined
  /** Close the menu, after a choice or when the user dismisses it. */
  readonly onClose: () => void
  /** The user's layout, which says whether a board has a position or size to reset. */
  readonly layout: readonly ArtifactBoardLayout[]
  /** Whether boards can move and resize; the resets need it. */
  readonly canArrange: boolean
  /** Keycaps shown beside the zoom choices. */
  readonly keys: CanvasKeys
  /** Zoom to one board. */
  readonly onZoomBoard: (board: ArtifactBoard) => void
  /** Show one board filling the panel. */
  readonly onFill: (board: ArtifactBoard) => void
  /** Start a comment at a point in the board's CSS pixels. */
  readonly onComment: (board: ArtifactBoard, x: number, y: number) => void
  /** Drop the user's position or size of a board. */
  readonly onReset: (board: ArtifactBoard, part: 'position' | 'size') => void
  /** Run a canvas view command. */
  readonly onCommand: (command: CanvasCommand) => void
  /** Open the keyboard shortcut sheet. */
  readonly onShortcuts: () => void
  /** The build animation setting the background menu toggles; absent where no build plays. */
  readonly animation?: CanvasAnimationToggle | undefined
}

/** The build animation setting as the background menu shows it. */
export interface CanvasAnimationToggle {
  readonly enabled: boolean
  /**
   * Keep the user's choice.
   * @param enabled - whether live artifact calls play the build animation.
   */
  readonly onChange: (enabled: boolean) => void
}

/**
 * Show the board menu (zoom to the board, show it filling the panel, comment at the point, reset its position or
 * size) or the background menu (zoom to fit, zoom to 100%, keyboard shortcuts, and, where given, the build animation
 * toggle, checked while on) at the pointer. A reset is disabled
 * while the board has no user value to reset or boards cannot change.
 * @param props - the target, the layout, callbacks, keycaps, and copy.
 * @returns the menu, closed while there is no target.
 */
export function CanvasMenu(props: CanvasMenuProps) {
  const { target, onClose, layout, canArrange, keys, onZoomBoard, onFill, onComment, onReset, onCommand, onShortcuts, animation, t } = props
  const entry = target?.board === undefined ? undefined : layout.find(candidate => candidate.board === target.board.id)
  const items: readonly MenuEntry[] = target?.board === undefined
    ? [
      { id: 'fit', label: t('zoomFit'), shortcut: { keys: keys.fit } },
      { id: 'zoom100', label: t('zoomTo', { percent: 100 }), shortcut: { keys: keys.zoom100 } },
      { type: 'separator', id: 'sheet-separator' },
      { id: 'shortcuts', label: t('shortcutsTitle'), shortcut: { keys: keys.shortcuts } },
      ...animation === undefined ? [] : [
        { type: 'separator', id: 'animation-separator' } as const,
        { id: 'build-animation', label: t('buildAnimation') },
      ],
    ]
    : [
      { id: 'zoom-board', label: t('menuZoomBoard'), shortcut: { keys: keys.selection } },
      { id: 'fill', label: t('menuShowFill') },
      { id: 'comment', label: t('menuCommentHere') },
      { type: 'separator', id: 'reset-separator' },
      { id: 'reset-position', label: t('menuResetPosition'), disabled: !canArrange || entry?.x === undefined },
      { id: 'reset-size', label: t('menuResetSize'), disabled: !canArrange || (entry?.width === undefined && entry?.height === undefined) },
    ]
  const select = useCallback((id: string): void => {
    onClose()
    // The menu opens only with a target; without a board it is the background menu.
    if (target?.board === undefined) {
      if (id === 'shortcuts') onShortcuts()
      else if (id === 'build-animation') animation?.onChange(!animation.enabled)
      else onCommand(id === 'fit' ? 'fit' : 'zoom100')
      return
    }
    const { board } = target
    switch (id) {
      case 'zoom-board': onZoomBoard(board); return
      case 'fill': onFill(board); return
      case 'comment': onComment(board, target.x, target.y); return
      default: onReset(board, id === 'reset-position' ? 'position' : 'size')
    }
  }, [target, onClose, onShortcuts, animation, onCommand, onZoomBoard, onFill, onComment, onReset])
  return (
    <Menu open={target !== undefined} anchor={null}
      anchorPoint={target === undefined ? undefined : { x: target.clientX, y: target.clientY }}
      portal contextual autoFocus items={items} onSelect={select} onClose={onClose}
      selectedIds={animation?.enabled === true ? ['build-animation'] : undefined} />
  )
}
