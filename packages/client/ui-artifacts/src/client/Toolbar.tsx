/** Header controls of the artifact view: the version menu, the comment button, and the overflow menu. */
import { useState } from 'react'
import type { ArtifactAuthor, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import {
  Button, IconChevronDownOutlineRegular, IconDownloadOutlineRegular, IconEllipsisOutlineRegular, IconRefreshOutlineRegular,
  IconRightUpOutlineRegular, Menu, MenuItemButton, Tag, Tooltip, relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { useMenuTooltip } from './menu-tooltip.ts'
import css from './ArtifactView.module.css'

/** Hover delay of the header tooltips, in milliseconds. */
const TOOLTIP_DELAY_MS = 500

/**
 * Name who made a version.
 * @param author - the version's author.
 * @param t - artifact copy.
 * @returns "by the agent", "edited by you", or "restored from vN".
 */
export function authorLabel(author: ArtifactAuthor, t: TranslateNS<typeof NS>): string {
  switch (author.kind) {
    case 'user': return t('byUser')
    case 'restore': return t('byRestore', { version: author.from })
    case 'agent': return t('byAgent')
  }
}

/**
 * Say how long ago a moment was, in the buckets the application's other lists use.
 * @param at - the moment, in epoch milliseconds.
 * @param now - the current time, in epoch milliseconds.
 * @param t - artifact copy.
 * @returns the relative time.
 */
export function timeAgo(at: number, now: number, t: TranslateNS<typeof NS>): string {
  const { unit, n } = relativeTime(at, now)
  switch (unit) {
    case 'now': return t('timeNow')
    case 'minutes': return t('timeMinutes', { n })
    case 'hours': return t('timeHours', { n })
    case 'days': return t('timeDays', { n })
    case 'months': return t('timeMonths', { n })
    case 'years': return t('timeYears', { n })
  }
}

/**
 * Summarize the problems the pages reported.
 * @param errors - error count.
 * @param warnings - warning count.
 * @param t - artifact copy.
 * @returns "No problems", or the non-zero counts such as "2 errors, 1 warning".
 */
export function problemSummary(errors: number, warnings: number, t: TranslateNS<typeof NS>): string {
  const parts = [
    errors === 0 ? undefined : errors === 1 ? t('errorsOne') : t('errorsMany', { count: errors }),
    warnings === 0 ? undefined : warnings === 1 ? t('warningsOne') : t('warningsMany', { count: warnings }),
  ].filter(part => part !== undefined)
  const [first, second] = parts
  if (first === undefined) return t('healthy')
  return second === undefined ? first : t('problemsJoin', { first, second })
}

/** Inputs of the version menu. */
export interface VersionMenuProps extends PropsLocale<typeof NS> {
  /** The artifact's versions, oldest first. */
  readonly history: readonly ArtifactVersionSummary[]
  /** Version the view shows. */
  readonly version: number
  /** Newest version the library reports. */
  readonly head: number | undefined
  /** Whether the menu cannot change the version, as while a file is edited. */
  readonly disabled: boolean
  /** Show a version; undefined follows the newest. */
  readonly onPick: (version: number | undefined) => void
  /** Restore the shown version as the newest; absent while the shown version is the newest or cannot be restored. */
  readonly onRestore: (() => void) | undefined
}

/**
 * Show the shown version's number, marked when it is the newest, as a button whose menu lists every version newest
 * first with its note, its author, and how long ago it was made. Choosing a version shows it, and choosing the newest
 * follows the newest again; while an older version is shown, the menu ends with restoring it as the newest. The
 * button's tooltip is hidden while the menu is open and after a keyboard close, as `useMenuTooltip` describes.
 * @param props - versions, the shown and newest version, actions, and copy.
 * @returns the menu with its button.
 */
export function VersionMenu({ history, version, head, disabled, onPick, onRestore, t }: VersionMenuProps) {
  const [open, setOpen] = useState(false)
  const tooltip = useMenuTooltip(open)
  const latest = version === head
  const close = (): void => { setOpen(false) }
  const now = Date.now()
  return (
    <Menu open={open} onClose={close} portal autoFocus maxVisibleRows={8} listClassName={css.versionList} anchor={(
      <Tooltip label={t('versionsTooltip')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal disabled={tooltip.disabled}>
        <Button size="sm" className={css.versionButton} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
          onPointerLeave={tooltip.onPointerLeave} onBlur={tooltip.onBlur}
          aria-label={latest ? t('versionLatest', { version }) : t('versionOption', { version })}
          onClick={() => { setOpen(value => !value) }}>
          <span>{t('versionShort', { version })}</span>
          {latest && <Tag tone="neutral">{t('latest')}</Tag>}
          <IconChevronDownOutlineRegular size={12} />
        </Button>
      </Tooltip>
    )}>
      {[...history].reverse().map(entry => (
        <MenuItemButton key={entry.version} current={entry.version === version}
          onSelect={() => { close(); onPick(entry.version === head ? undefined : entry.version) }}>
          <span className={css.versionEntry}>
            <span className={css.versionTitle}>
              {t('versionShort', { version: entry.version })}
              {entry.version === head && <Tag tone="neutral">{t('latest')}</Tag>}
            </span>
            {entry.note !== undefined && <span className={css.versionLine}>{entry.note}</span>}
            <span className={css.versionMeta}>{authorLabel(entry.author, t)} · {timeAgo(entry.createdAt, now, t)}</span>
          </span>
        </MenuItemButton>
      ))}
      {onRestore !== undefined && (
        <MenuItemButton separatorBefore onSelect={() => { close(); onRestore() }}>{t('restore')}</MenuItemButton>
      )}
    </Menu>
  )
}

/** Inputs of the comment button. */
export interface CommentButtonProps extends PropsLocale<typeof NS> {
  /** Whether the comment list is open. */
  readonly active: boolean
  /** Open comment count shown on the badge. */
  readonly open: number
  readonly onToggle: () => void
}

/**
 * Open or close the comment list with an icon button that carries the open comment count as a badge. Placing comments
 * is the Comment tool of the canvas tools bar.
 * @param props - whether the list is open, the count, the toggle, and copy.
 * @returns the button with its tooltip.
 */
export function CommentButton({ active, open, onToggle, t }: CommentButtonProps) {
  return (
    <Tooltip label={t('commentsTitle')} shortcutKeys={active ? ['Esc'] : undefined} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal>
      <Button size="sm" className={css.iconButton} aria-pressed={active} aria-label={t('commentButton', { count: open })}
        data-active={active || undefined} onClick={onToggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
            stroke="currentColor" strokeLinejoin="round" />
        </svg>
        {open > 0 && <span className={css.badge} aria-hidden="true">{open > 99 ? '99+' : open}</span>}
      </Button>
    </Tooltip>
  )
}

/** Inputs of the overflow menu. */
export interface MoreMenuProps extends PropsLocale<typeof NS> {
  readonly onReload: () => void
  readonly onDownload: () => void
  /** Move the view to a floating window; absent where the view cannot move. */
  readonly onPopOut: (() => void) | undefined
}

/**
 * Collect the view's less frequent actions, reloading the pages, downloading the version, and popping the view out,
 * behind one icon button, whose tooltip is hidden while the menu is open and after a keyboard close, as
 * `useMenuTooltip` describes.
 * @param props - the actions and copy.
 * @returns the menu with its button.
 */
export function MoreMenu({ onReload, onDownload, onPopOut, t }: MoreMenuProps) {
  const [open, setOpen] = useState(false)
  const tooltip = useMenuTooltip(open)
  const run = (action: () => void) => (): void => { setOpen(false); action() }
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} portal autoFocus align="end" anchor={(
      <Tooltip label={t('more')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal disabled={tooltip.disabled}>
        <Button size="sm" className={css.iconButton} aria-label={t('more')} aria-haspopup="menu" aria-expanded={open}
          onPointerLeave={tooltip.onPointerLeave} onBlur={tooltip.onBlur}
          onClick={() => { setOpen(value => !value) }}>
          <IconEllipsisOutlineRegular size={16} />
        </Button>
      </Tooltip>
    )}>
      <MenuItemButton icon={<IconRefreshOutlineRegular size={14} />} onSelect={run(onReload)}>{t('reload')}</MenuItemButton>
      <MenuItemButton icon={<IconDownloadOutlineRegular size={14} />} onSelect={run(onDownload)}>{t('download')}</MenuItemButton>
      {onPopOut !== undefined && (
        <MenuItemButton icon={<IconRightUpOutlineRegular size={14} />} onSelect={run(onPopOut)}>{t('popOut')}</MenuItemButton>
      )}
    </Menu>
  )
}
