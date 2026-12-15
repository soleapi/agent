/** Header controls of the artifact view: the history menu, the comment button, and the overflow menu. */
import { useCallback, useState } from 'react'
import type { ArtifactAuthor, ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import {
  Button, IconClockOutlineRegular, IconDownloadOutlineRegular, IconEllipsisOutlineRegular, IconPlayOutlineRegular,
  IconRefreshOutlineRegular, IconRightUpOutlineRegular, Menu, MenuItemButton, Tag, Tooltip, relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { entryOf, historyEntries, type HistoryEntry } from './history.ts'
import type { NS } from './locales.ts'
import { useMenuTooltip } from './menu-tooltip.ts'
import css from './ArtifactView.module.css'

/** Hover delay of the header tooltips, in milliseconds. */
const TOOLTIP_DELAY_MS = 500

/**
 * Name who made a version.
 * @param author - the version's author.
 * @param t - artifact copy.
 * @returns "by the agent", "edited by you", or "restored by you".
 */
export function authorLabel(author: ArtifactAuthor, t: TranslateNS<typeof NS>): string {
  switch (author.kind) {
    case 'user': return t('byUser')
    case 'restore': return t('byRestore')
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

/**
 * Sum up a change's notes.
 * @param notes - the notes, oldest first.
 * @param t - artifact copy.
 * @returns the first note, the first two joined, or the first two and how many more there are; undefined without notes.
 */
export function notesSummary(notes: readonly string[], t: TranslateNS<typeof NS>): string | undefined {
  const [first, second] = notes
  if (first === undefined) return undefined
  if (second === undefined) return first
  const two = t('notesTwo', { first, second })
  return notes.length === 2 ? two : t('notesMore', { notes: two, count: notes.length - 2 })
}

/**
 * Name a change that has no note.
 * @param author - author of the change's newest version.
 * @param t - artifact copy.
 * @returns "Changes by the agent", "Your edit", or "Restored version".
 */
export function changeLabel(author: ArtifactAuthor, t: TranslateNS<typeof NS>): string {
  switch (author.kind) {
    case 'user': return t('changeByUser')
    case 'restore': return t('changeRestore')
    case 'agent': return t('changeByAgent')
  }
}

/** Inputs of the history menu. */
export interface HistoryMenuProps extends PropsLocale<typeof NS> {
  /** The artifact's versions, in any order. */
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
 * Show a History button whose menu lists the artifact's changes newest first (see {@link historyEntries}), each with
 * its notes, its author, and how long ago it was made, and the newest marked. Choosing a change shows its newest
 * version, and choosing the newest change follows the newest version again; while an older change is shown, the menu
 * ends with restoring it as the newest. No version number shows. The button's tooltip is hidden while the menu is open
 * and after a keyboard close, as `useMenuTooltip` describes.
 * @param props - versions, the shown and newest version, actions, and copy.
 * @returns the menu with its button.
 */
export function HistoryMenu({ history, version, head, disabled, onPick, onRestore, t }: HistoryMenuProps) {
  const [open, setOpen] = useState(false)
  const tooltip = useMenuTooltip(open)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const pick = useCallback((entry: HistoryEntry): void => {
    setOpen(false)
    onPick(entry.version === head ? undefined : entry.version)
  }, [onPick, head])
  const restore = useCallback((): void => { setOpen(false); onRestore?.() }, [onRestore])
  const now = Date.now()
  const entries = historyEntries(history)
  const current = entryOf(entries, version)
  return (
    <Menu open={open} onClose={close} portal autoFocus maxVisibleRows={8} listClassName={css.versionList} anchor={(
      <Tooltip label={t('versionsTooltip')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal disabled={tooltip.disabled}>
        <Button size="sm" className={css.versionButton} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
          onPointerLeave={tooltip.onPointerLeave} onBlur={tooltip.onBlur}
          onClick={toggle}>
          <IconClockOutlineRegular size={14} />
          <span>{t('history')}</span>
        </Button>
      </Tooltip>
    )}>
      {entries.map((entry, index) => (
        <HistoryRow key={entry.version} entry={entry} current={entry === current} latest={index === 0} now={now} onPick={pick} t={t} />
      ))}
      {onRestore !== undefined && (
        <MenuItemButton separatorBefore onSelect={restore}>{t('restore')}</MenuItemButton>
      )}
    </Menu>
  )
}

interface HistoryRowProps extends PropsLocale<typeof NS> {
  readonly entry: HistoryEntry
  readonly current: boolean
  /** Whether the row is the newest change. */
  readonly latest: boolean
  readonly now: number
  readonly onPick: (entry: HistoryEntry) => void
}

function HistoryRow({ entry, current, latest, now, onPick, t }: HistoryRowProps) {
  const select = useCallback((): void => { onPick(entry) }, [onPick, entry])
  return (
    <MenuItemButton current={current} onSelect={select}>
      <span className={css.versionEntry}>
        <span className={css.versionTitle}>
          <span className={css.versionNotes}>{notesSummary(entry.notes, t) ?? changeLabel(entry.author, t)}</span>
          {latest && <Tag tone="neutral">{t('latest')}</Tag>}
        </span>
        <span className={css.versionMeta}>{authorLabel(entry.author, t)} · {timeAgo(entry.createdAt, now, t)}</span>
      </span>
    </MenuItemButton>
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
  /** Replay the build of the version on screen; absent where no replay can start now. */
  readonly onReplay?: (() => void) | undefined
}

/**
 * Collect the view's less frequent actions, replaying the build, reloading the pages, downloading the version, and
 * popping the view out, behind one icon button, whose tooltip is hidden while the menu is open and after a keyboard close, as
 * `useMenuTooltip` describes.
 * @param props - the actions and copy.
 * @returns the menu with its button.
 */
export function MoreMenu({ onReload, onDownload, onPopOut, onReplay, t }: MoreMenuProps) {
  const [open, setOpen] = useState(false)
  const tooltip = useMenuTooltip(open)
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(value => !value) }, [])
  const run = (action: () => void) => (): void => { setOpen(false); action() }
  return (
    <Menu open={open} onClose={close} portal autoFocus align="end" anchor={(
      <Tooltip label={t('more')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal disabled={tooltip.disabled}>
        <Button size="sm" className={css.iconButton} aria-label={t('more')} aria-haspopup="menu" aria-expanded={open}
          onPointerLeave={tooltip.onPointerLeave} onBlur={tooltip.onBlur}
          onClick={toggle}>
          <IconEllipsisOutlineRegular size={16} />
        </Button>
      </Tooltip>
    )}>
      {onReplay !== undefined && (
        <MenuItemButton icon={<IconPlayOutlineRegular size={14} />} onSelect={run(onReplay)}>{t('replayBuild')}</MenuItemButton>
      )}
      <MenuItemButton icon={<IconRefreshOutlineRegular size={14} />} onSelect={run(onReload)}>{t('reload')}</MenuItemButton>
      <MenuItemButton icon={<IconDownloadOutlineRegular size={14} />} onSelect={run(onDownload)}>{t('download')}</MenuItemButton>
      {onPopOut !== undefined && (
        <MenuItemButton icon={<IconRightUpOutlineRegular size={14} />} onSelect={run(onPopOut)}>{t('popOut')}</MenuItemButton>
      )}
    </Menu>
  )
}
