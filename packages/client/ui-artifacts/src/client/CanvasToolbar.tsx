/** Floating tools bar of the board canvas, its zoom menu, and the sheet that lists every canvas shortcut. */
import { useCallback, useState, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, Menu, MenuItemButton, Modal, ShortcutKeys, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasCommand, CanvasTool } from './canvas-input.ts'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Hover delay of the bar's tooltips, in milliseconds. */
const TOOLTIP_DELAY_MS = 300

/** Keycaps of the canvas shortcuts on one platform: Apple devices show ⌘ and ⇧, others Ctrl and Shift. */
export interface CanvasKeys {
  readonly tool: Readonly<Record<CanvasTool, readonly string[]>>
  readonly in: readonly string[]
  readonly out: readonly string[]
  readonly fit: readonly string[]
  readonly selection: readonly string[]
  readonly zoom100: readonly string[]
  readonly space: readonly string[]
  readonly escape: readonly string[]
  readonly shortcuts: readonly string[]
  readonly selectAll: readonly string[]
  readonly nudge: readonly string[]
  readonly nudgeLarge: readonly string[]
  readonly interact: readonly string[]
  /** Held while dragging: Shift locks a move to one axis and keeps a resized board's aspect ratio. */
  readonly shift: readonly string[]
  /** Held while moving boards to turn snapping off. */
  readonly noSnap: readonly string[]
  /** The modifier held while scrolling to zoom. */
  readonly zoomModifier: string
}

/**
 * Keycaps of the canvas shortcuts.
 * @param apple - whether the device is an Apple one.
 * @returns the keycaps by shortcut.
 */
export function canvasKeys(apple: boolean): CanvasKeys {
  const shift = apple ? '⇧' : 'Shift'
  const command = apple ? '⌘' : 'Ctrl'
  return {
    tool: { move: ['V'], hand: ['H'], comment: ['C'] },
    in: [command, '+'],
    out: [command, '-'],
    fit: [shift, '1'],
    selection: [shift, '2'],
    zoom100: [shift, '0'],
    space: ['Space'],
    escape: ['Esc'],
    shortcuts: ['?'],
    selectAll: [command, 'A'],
    nudge: ['←', '↑', '→', '↓'],
    nudgeLarge: [shift, '←', '↑', '→', '↓'],
    interact: [apple ? '↩' : 'Enter'],
    shift: [shift],
    noSnap: [command],
    zoomModifier: command,
  }
}

/** Name of each tool. */
function toolLabel(tool: CanvasTool, t: TranslateNS<typeof NS>): string {
  switch (tool) {
    case 'move': return t('toolMove')
    case 'hand': return t('toolHand')
    case 'comment': return t('commentMode')
  }
}

/** Outline icon of each tool, 16 pixels, drawn in the current color. */
function ToolIcon({ tool }: { readonly tool: CanvasTool }) {
  const path = {
    move: 'M4 2.5v10.2l2.9-2.8 1.8 4.1 1.6-.7-1.8-4h4L4 2.5Z',
    hand: 'M5.5 8V3.8a1 1 0 0 1 2 0V7.5m0-.5V2.8a1 1 0 0 1 2 0V7m0-.5V3.8a1 1 0 0 1 2 0v4.7m0-2.5a1 1 0 0 1 2 0v3.5c0 2.8-2 4.5-4.5 4.5-1.9 0-3-.8-4.1-2.4L3.2 9.4a1 1 0 0 1 1.6-1.2l.7.8',
    comment: 'M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z',
  }[tool]
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d={path} stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/** The zoom shown in the bar and the commands of its menu. */
export interface ToolbarZoom {
  readonly value: number
  readonly run: (command: CanvasCommand) => void
}

/** Inputs of the tools bar. */
export interface CanvasToolbarProps extends PropsLocale<typeof NS> {
  /** Tools the bar offers, in order. */
  readonly tools: readonly CanvasTool[]
  readonly tool: CanvasTool
  readonly onTool: (tool: CanvasTool) => void
  /** Board view switch, after the tools. */
  readonly view: ReactNode
  /** Controls after the view switch, such as the board picker. */
  readonly extra?: ReactNode
  /** Zoom percentage and its menu; absent where the view does not zoom. */
  readonly zoom?: ToolbarZoom | undefined
  readonly onShortcuts: () => void
  readonly keys: CanvasKeys
}

/** Keep focus where it is on a pointer press, so keys keep reaching the canvas. */
function keepFocus(event: { preventDefault: () => void }): void { event.preventDefault() }

interface CanvasToolButtonProps extends PropsLocale<typeof NS> {
  readonly entry: CanvasTool
  readonly active: boolean
  readonly onTool: (tool: CanvasTool) => void
  readonly keys: CanvasKeys
}

function CanvasToolButton({ entry, active, onTool, keys, t }: CanvasToolButtonProps) {
  const select = useCallback((): void => { onTool(entry) }, [onTool, entry])
  return (
    <Tooltip label={toolLabel(entry, t)} shortcutKeys={keys.tool[entry]} side="top" delayMs={TOOLTIP_DELAY_MS} portal>
      <Button size="sm" className={css.toolButton} aria-label={toolLabel(entry, t)} aria-pressed={active}
        aria-keyshortcuts={keys.tool[entry].join('+')} data-active={active || undefined}
        onMouseDown={keepFocus} onClick={select}>
        <ToolIcon tool={entry} />
      </Button>
    </Tooltip>
  )
}

/**
 * One floating pill at the bottom centre, in the style of Figma's UI3 toolbar: the tools, each with its shortcut in its
 * tooltip, then the board view switch, then the zoom percentage, which opens the zoom menu. The bar's buttons never
 * take focus from a pointer press, so keys keep reaching the canvas.
 * @param props - tools, the active tool, the view switch, extra controls, the zoom, the shortcut sheet opener, keycaps,
 *   and copy.
 * @returns the bar.
 */
export function CanvasToolbar({ tools, tool, onTool, view, extra, zoom, onShortcuts, keys, t }: CanvasToolbarProps) {
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const openShortcuts = useCallback((): void => { setOpen(false); onShortcuts() }, [onShortcuts])
  const choose = (command: CanvasCommand) => (): void => { setOpen(false); zoom?.run(command) }
  return (
    <div className={css.toolsBar} role="toolbar" aria-label={t('canvasControls')}>
      {tools.map(entry => (
        <CanvasToolButton key={entry} entry={entry} active={tool === entry} onTool={onTool} keys={keys} t={t} />
      ))}
      <span className={css.toolsDivider} aria-hidden="true" />
      {view}
      {extra}
      {zoom !== undefined && (
        <>
          <span className={css.toolsDivider} aria-hidden="true" />
          <Menu open={open} onClose={close} portal autoFocus side="top" align="end" anchor={(
            <Button size="sm" className={css.zoomButton} aria-label={t('zoomMenu', { percent: Math.round(zoom.value * 100) })}
              aria-haspopup="menu" aria-expanded={open} onMouseDown={keepFocus} onClick={toggle}>
              <span aria-live="polite">{t('percent', { percent: Math.round(zoom.value * 100) })}</span>
              <IconChevronDownOutlineRegular size={12} />
            </Button>
          )}>
            <MenuItemButton shortcut={{ keys: keys.in }} onSelect={choose('in')}>{t('zoomIn')}</MenuItemButton>
            <MenuItemButton shortcut={{ keys: keys.out }} onSelect={choose('out')}>{t('zoomOut')}</MenuItemButton>
            <MenuItemButton shortcut={{ keys: keys.fit }} onSelect={choose('fit')}>{t('zoomFit')}</MenuItemButton>
            <MenuItemButton shortcut={{ keys: keys.selection }} onSelect={choose('selection')}>{t('zoomSelection')}</MenuItemButton>
            <MenuItemButton separatorBefore onSelect={choose('zoom50')}>{t('zoomTo', { percent: 50 })}</MenuItemButton>
            <MenuItemButton shortcut={{ keys: keys.zoom100 }} onSelect={choose('zoom100')}>{t('zoomTo', { percent: 100 })}</MenuItemButton>
            <MenuItemButton onSelect={choose('zoom200')}>{t('zoomTo', { percent: 200 })}</MenuItemButton>
            <MenuItemButton separatorBefore shortcut={{ keys: keys.shortcuts }} onSelect={openShortcuts}>
              {t('shortcutsTitle')}
            </MenuItemButton>
          </Menu>
        </>
      )}
    </div>
  )
}

/** Inputs of the shortcut sheet. */
export interface ShortcutSheetProps extends PropsLocale<typeof NS> {
  readonly open: boolean
  readonly onClose: () => void
  readonly keys: CanvasKeys
}

/**
 * List every canvas shortcut with its keycaps in a dialog.
 * @param props - whether it shows, its closer, keycaps, and copy.
 * @returns the dialog, or nothing while closed.
 */
export function ShortcutSheet({ open, onClose, keys, t }: ShortcutSheetProps) {
  const rows: readonly (readonly [string, readonly string[]])[] = [
    [t('toolMove'), keys.tool.move],
    [t('toolHand'), keys.tool.hand],
    [t('commentMode'), keys.tool.comment],
    [t('shortcutSelect'), []],
    [t('shortcutSelectAdd', { key: keys.shift.join('+') }), []],
    [t('shortcutMarquee'), []],
    [t('shortcutSelectAll'), keys.selectAll],
    [t('shortcutNudge'), keys.nudge],
    [t('shortcutNudgeLarge'), keys.nudgeLarge],
    [t('shortcutAxis'), keys.shift],
    [t('shortcutNoSnap'), keys.noSnap],
    [t('shortcutKeepRatio'), keys.shift],
    [t('shortcutInteract'), keys.interact],
    [t('shortcutPan'), keys.space],
    [t('shortcutPanMiddle'), []],
    [t('shortcutWheelZoom', { key: keys.zoomModifier }), []],
    [t('shortcutZoomIn'), keys.in],
    [t('shortcutZoomOut'), keys.out],
    [t('zoomFit'), keys.fit],
    [t('zoomSelection'), keys.selection],
    [t('zoomTo', { percent: 100 }), keys.zoom100],
    [t('shortcutEscape'), keys.escape],
    [t('shortcutsTitle'), keys.shortcuts],
  ]
  return (
    <Modal open={open} onClose={onClose} title={t('shortcutsTitle')} closeLabel={t('close')}>
      <dl className={css.sheetList}>
        {rows.map(([label, combination]) => (
          <div key={label} className={css.sheetRow}>
            <dt>{label}</dt>
            <dd>{combination.length > 0 && <ShortcutKeys keys={combination} />}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}
