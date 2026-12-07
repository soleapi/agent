/** Transcript card of one `artifact_create` or `artifact_edit` call. */
import { useEffect, useRef } from 'react'
import { TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { NS } from './locales.ts'
import css from './ArtifactToolCard.module.css'

/** Panel access of the card. */
export interface ArtifactToolCardInjected {
  /** Show one artifact in the right sidebar of the card's session. */
  readonly open: (id: string) => void
}

/** Registration shares of the card. */
export type ArtifactToolCardProps = ToolCallViewProps & PropsLocale<typeof NS> & InjectFace<ArtifactToolCardInjected>

/** What a published call's presentation metadata names. */
export interface CardMeta {
  readonly id: string
  readonly version: number
  readonly title: string
  readonly boards: readonly { readonly id: string; readonly name: string; readonly kind: string }[]
}

/**
 * Read the presentation metadata the artifact tools record.
 * @param meta - the result's recorded presentation metadata.
 * @returns the published artifact, or undefined for metadata of another form.
 */
export function cardMeta(meta: unknown): CardMeta | undefined {
  if (typeof meta !== 'object' || meta === null || !('id' in meta) || !('version' in meta) || !('title' in meta) || !('boards' in meta)) return undefined
  const { id, version, title, boards } = meta
  if (typeof id !== 'string' || typeof version !== 'number' || typeof title !== 'string' || !Array.isArray(boards)) return undefined
  const parsed: CardMeta['boards'][number][] = []
  for (const board of boards as readonly unknown[]) {
    if (typeof board !== 'object' || board === null || !('id' in board) || !('name' in board) || !('kind' in board)) return undefined
    if (typeof board.id !== 'string' || typeof board.name !== 'string' || typeof board.kind !== 'string') return undefined
    parsed.push({ id: board.id, name: board.name, kind: board.kind })
  }
  return { id, version, title, boards: parsed }
}

/**
 * Show a running call as shimmering progress, a failed call as its reason, and a published version as a row that
 * opens the artifact beside the conversation. A creation the card watched finish opens the artifact once; a card
 * mounted on a settled call, such as a reloaded transcript, does not.
 * @param props - the tool call at its current stage, the panel opener, and copy.
 * @returns the card.
 */
export function ArtifactToolCard(props: ArtifactToolCardProps) {
  const { t, open } = props
  const editing = props.toolName === 'artifact_edit'
  const meta = props.phase === 'result' && !props.block.isError ? cardMeta(props.block.meta) : undefined
  const watched = useRef(props.phase !== 'result')
  const created = editing ? undefined : meta?.id
  useEffect(() => {
    if (created === undefined || !watched.current) return
    watched.current = false
    open(created)
  }, [created, open])
  if (props.phase !== 'result') return <div className={css.card}><TextShimmer active>{t(editing ? 'cardEditing' : 'cardCreating')}</TextShimmer></div>
  const { block } = props
  if (meta === undefined) {
    const reason = block.error?.reason ?? block.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    return <div className={css.card}><p className={css.failed}>{t('cardFailed')}</p>{reason !== '' && <p className={css.reason}>{reason}</p>}</div>
  }
  return (
    <div className={css.card}>
      <button type="button" className={css.row} onClick={() => { open(meta.id) }}>
        <span className={css.glyph} aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" />
            <path d="M2.5 5.5H13.5M6 8.5L4.75 9.75L6 11M10 8.5L11.25 9.75L10 11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className={css.text}>
          <span className={css.title}>{meta.title}</span>
          <span className={css.detail}>
            {meta.boards.length === 1 ? t('cardOneBoard', { version: meta.version }) : t('cardBoards', { version: meta.version, count: meta.boards.length })}
          </span>
        </span>
        <span className={css.open}>{t('open')}</span>
      </button>
    </div>
  )
}
