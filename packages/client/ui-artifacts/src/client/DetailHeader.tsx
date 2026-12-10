/** One-row header of an artifact opened from the library. */
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { Button, IconChevronLeftOutlineRegular, IconNewChatOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactMenu } from './LibraryCard.tsx'
import type { NS } from './locales.ts'
import css from './LibraryPage.module.css'

/** Hover delay of the header's tooltips, in milliseconds. */
const TOOLTIP_DELAY_MS = 500

/** Inputs of the header. */
export interface DetailHeaderProps extends PropsLocale<typeof NS> {
  readonly artifact: Pick<ArtifactRecord, 'title' | 'pinned'>
  readonly onBack: () => void
  /** Continue working on the artifact in a new conversation; absent where no conversation can start. */
  readonly onContinue: (() => void) | undefined
  readonly onPin: () => void
  readonly onDelete: () => void
  /** Show the conversation that created the artifact; absent when it is unknown or cannot be shown. */
  readonly onOpenConversation: (() => void) | undefined
}

/**
 * Lay the open artifact's header out on one row at any width: an icon button back to the library, the title cut with
 * an ellipsis and shown whole in a tooltip when cut, the button that continues in a conversation, and the action menu
 * with opening the conversation, pinning, and deleting. Below 480px of width the continue button shows only its icon,
 * keeps its label as its accessible name, and shows the label in a tooltip.
 * @param props - the artifact's title and pin state, the actions, and copy.
 * @returns the header.
 */
export function DetailHeader({ artifact, onBack, onContinue, onPin, onDelete, onOpenConversation, t }: DetailHeaderProps) {
  return (
    <header className={css.detailHeader}>
      <Tooltip label={t('back')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal>
        <Button size="sm" className={css.headerIcon} aria-label={t('back')} onClick={onBack}>
          <IconChevronLeftOutlineRegular size={16} />
        </Button>
      </Tooltip>
      <Tooltip label={artifact.title} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal onlyWhenClipped>
        <h1 className={css.detailTitle}>{artifact.title}</h1>
      </Tooltip>
      {onContinue !== undefined && (
        <Tooltip label={t('continueChat')} side="bottom" delayMs={TOOLTIP_DELAY_MS} portal onlyWhenClipped>
          <Button size="sm" variant="outline" className={css.continue} icon={<IconNewChatOutlineRegular size={16} />} onClick={onContinue}>
            <span className={css.continueLabel}>{t('continueChat')}</span>
          </Button>
        </Tooltip>
      )}
      <ArtifactMenu pinned={artifact.pinned} label={t('more')} className={css.headerIcon} onPin={onPin} onDelete={onDelete}
        onOpenConversation={onOpenConversation} t={t} />
    </header>
  )
}
