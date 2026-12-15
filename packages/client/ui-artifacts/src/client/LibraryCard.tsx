/** One library card and the per-artifact action menu the card and the open artifact's header share. */
import { useCallback, useState } from 'react'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import {
  Button, IconEllipsisOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, IconRightUpOutlineRegular, IconTrashOutlineRegular,
  Menu, MenuItemButton, Tooltip, relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import { LibraryThumbnail } from './LibraryThumbnail.tsx'
import type { NS } from './locales.ts'
import { useMenuTooltip } from './menu-tooltip.ts'
import type { PreviewCache, ThumbnailSlots } from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Hover delay of the library's tooltips, in milliseconds. */
const TOOLTIP_DELAY_MS = 500

/**
 * Say how long ago a moment was in the reader's language, in the buckets the application's other lists use.
 * @param at - the moment, in epoch milliseconds.
 * @param now - the current time, in epoch milliseconds.
 * @param locale - BCP 47 language tag of the copy.
 * @returns the relative time, such as "3 minutes ago" or "now".
 */
export function relativeLabel(at: number, now: number, locale: string): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const { unit, n } = relativeTime(at, now)
  switch (unit) {
    case 'now': return format.format(0, 'second')
    case 'minutes': return format.format(-n, 'minute')
    case 'hours': return format.format(-n, 'hour')
    case 'days': return format.format(-n, 'day')
    case 'months': return format.format(-n, 'month')
    case 'years': return format.format(-n, 'year')
  }
}

/**
 * Last segment of a folder path, for a short workspace label.
 * @param path - absolute folder path with `/` or `\` separators.
 * @returns the folder's name, or the path itself when it has no named segment, as for `/`.
 */
export function folderName(path: string): string {
  return path.split(/[\\/]/u).findLast(part => part !== '') ?? path
}

/** Inputs of the action menu. */
export interface ArtifactMenuProps extends PropsLocale<typeof NS> {
  readonly pinned: boolean
  /** Accessible name of the trigger. */
  readonly label: string
  /** Extra class of the trigger button. */
  readonly className?: string | undefined
  readonly onPin: () => void
  readonly onDelete: () => void
  /** Show the conversation that created the artifact; absent when it is unknown or cannot be shown. */
  readonly onOpenConversation: (() => void) | undefined
}

/**
 * Offer an artifact's actions behind one icon button: opening its conversation when known, pinning or unpinning it,
 * and deleting it. The button's tooltip is hidden while the menu is open and after a keyboard close, as `useMenuTooltip`
 * describes.
 * @param props - the artifact's pin state, the actions, the trigger's name and class, and copy.
 * @returns the menu with its button.
 */
export function ArtifactMenu({ pinned, label, className, onPin, onDelete, onOpenConversation, t }: ArtifactMenuProps) {
  const [open, setOpen] = useState(false)
  const tooltip = useMenuTooltip(open)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const run = (action: () => void) => (): void => { setOpen(false); action() }
  return (
    <Menu open={open} onClose={close} portal autoFocus align="end" anchor={(
      <Tooltip label={t('more')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal disabled={tooltip.disabled}>
        <Button size="sm" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open}
          onPointerLeave={tooltip.onPointerLeave} onBlur={tooltip.onBlur} onClick={toggle}>
          <IconEllipsisOutlineRegular size={16} />
        </Button>
      </Tooltip>
    )}>
      {onOpenConversation !== undefined && (
        <MenuItemButton icon={<IconRightUpOutlineRegular size={14} />} onSelect={run(onOpenConversation)}>{t('openConversation')}</MenuItemButton>
      )}
      <MenuItemButton icon={pinned ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />} onSelect={run(onPin)}>
        {pinned ? t('unpin') : t('pin')}
      </MenuItemButton>
      <MenuItemButton separatorBefore danger icon={<IconTrashOutlineRegular size={14} />} onSelect={run(onDelete)}>{t('delete')}</MenuItemButton>
    </Menu>
  )
}

/** Inputs of one library card. */
export interface LibraryCardProps extends PropsLocale<typeof NS> {
  readonly artifact: ArtifactRecord
  /** Current time in epoch milliseconds, which the relative change time counts from. */
  readonly now: number
  /** Whether the card names its workspace, as when the library holds more than one. */
  readonly showWorkspace: boolean
  /** Formats the full change time the time's tooltip shows. */
  readonly dateFormat: Intl.DateTimeFormat
  readonly previews: PreviewCache
  readonly slots: { readonly live: ThumbnailSlots; readonly loads: ThumbnailSlots }
  /** Whether the library shows, so a page thumbnail may run its live miniature. */
  readonly live: boolean
  readonly hub: FrameHub
  readonly theme: FrameTheme
  readonly onOpen: () => void
  readonly onPin: () => void
  readonly onDelete: () => void
  /** Show the conversation that created the artifact; absent when it is unknown or cannot be shown. */
  readonly onOpenConversation: (() => void) | undefined
}

/**
 * Render one artifact as a card: its thumbnail, then a button that opens it, carrying a pin icon when pinned, the
 * title, the board count when above one, how long ago it changed with the full time in a tooltip, and,
 * when asked, its workspace folder's name with the full path in a tooltip. The action menu's button beside it shows
 * while the pointer is over the card or focus is inside it, and on devices without hover.
 * @param props - the artifact, the time, display choices, the thumbnail's shared state, actions, and copy.
 * @returns the card's list item.
 */
export function LibraryCard(props: LibraryCardProps) {
  const {
    artifact, now, showWorkspace, dateFormat, previews, slots, live, hub, theme, onOpen, onPin, onDelete, onOpenConversation, t,
  } = props
  const locale = t('intlLocale')
  return (
    <li className={css.card}>
      <LibraryThumbnail artifact={artifact} previews={previews} slots={slots} live={live} hub={hub} theme={theme} t={t} />
      <div className={css.cardInfo}>
        <button type="button" className={css.cardMain} onClick={onOpen}>
          <span className={css.title}>
            {artifact.pinned && <span className={css.pinned} role="img" aria-label={t('pinned')}><IconPinFillRegular size={12} /></span>}
            <span className={css.titleText}>{artifact.title}</span>
          </span>
          <span className={css.detail}>
            {artifact.boards > 1 ? `${t('boards', { count: artifact.boards })} · ` : ''}
            <Tooltip label={dateFormat.format(artifact.updatedAt)} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal>
              <span className={css.hint}>{relativeLabel(artifact.updatedAt, now, locale)}</span>
            </Tooltip>
          </span>
          {showWorkspace && artifact.workspace !== undefined && (
            <span className={css.path}>
              <Tooltip label={artifact.workspace} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal>
                <span className={css.hint}>{folderName(artifact.workspace)}</span>
              </Tooltip>
            </span>
          )}
        </button>
        <ArtifactMenu pinned={artifact.pinned} label={t('cardMore', { title: artifact.title })} className={css.cardMore}
          onPin={onPin} onDelete={onDelete} onOpenConversation={onOpenConversation} t={t} />
      </div>
    </li>
  )
}
