/** Comment pins and point capture on a board, and the list of an artifact's comments. */
import { useCallback, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { ArtifactBoard, ArtifactComment } from '@deepseek-ai/dsh-artifacts/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import { timeAgo } from './Toolbar.tsx'
import css from './ArtifactView.module.css'

/**
 * Point a click on a layer over a board hit, in the board's CSS pixels whatever the canvas scale.
 * @param event - the click on a layer as large as the board.
 * @returns the point from the board's top-left corner.
 */
export function boardPoint(event: ReactMouseEvent<HTMLElement>): { readonly x: number; readonly y: number } {
  const rect = event.currentTarget.getBoundingClientRect()
  // The canvas scales the board with a transform; the layout width undoes that scale.
  const scale = rect.width === 0 ? 1 : event.currentTarget.offsetWidth / rect.width
  return { x: (event.clientX - rect.left) * scale, y: (event.clientY - rect.top) * scale }
}

/** Inputs of one board's surface. */
export interface BoardSurfaceProps extends PropsLocale<typeof NS> {
  readonly board: ArtifactBoard
  /** Open comments on this board from any version, numbered as in the list. */
  readonly pins: readonly { readonly comment: ArtifactComment; readonly number: number }[]
  /** Whether a click on the board places a comment instead of reaching the page. */
  readonly commenting: boolean
  /** A point the user clicked, in the board's CSS pixels. */
  readonly onPick: (board: ArtifactBoard, x: number, y: number) => void
  readonly onPin: (comment: ArtifactComment) => void
  readonly children: ReactNode
}

/**
 * Board content under its comment pins. While commenting, a transparent layer above the content takes the click, so
 * the page never sees it, and reports the point in the board's own pixels whatever the canvas scale.
 * @param props - the board, its pins, the mode, callbacks, and the content.
 * @returns the surface.
 */
export function BoardSurface({ board, pins, commenting, onPick, onPin, children, t }: BoardSurfaceProps) {
  return (
    <div className={css.surface}>
      {children}
      {pins.map(({ comment, number }) => (
        <button key={comment.id} type="button" className={css.pin} data-pin="" style={{ left: comment.anchor.x, top: comment.anchor.y }}
          aria-label={t('pinLabel', { number, text: comment.text })} onClick={() => { onPin(comment) }}>{number}</button>
      ))}
      {commenting && (
        <div className={css.capture} role="button" tabIndex={-1} aria-label={t('commentHere', { board: board.name })}
          onClick={(event) => {
            const point = boardPoint(event)
            onPick(board, point.x, point.y)
          }} />
      )}
    </div>
  )
}

/** Inputs of the comment list. */
export interface CommentListProps extends PropsLocale<typeof NS> {
  readonly comments: readonly ArtifactComment[]
  readonly boards: readonly ArtifactBoard[]
  /** Comment the user picked from a pin. */
  readonly focused: string | undefined
  readonly onResolve: (comment: ArtifactComment, resolved: boolean) => void
  /** Ask the agent to address the open comments; absent where no conversation can take the request. */
  readonly onSend?: (() => void) | undefined
}

/**
 * Open comments, newest version first, then resolved comments behind a toggle, with resolve and reopen actions and
 * the request to the agent.
 * @param props - comments, the boards for names, the focused comment, callbacks, and copy.
 * @returns the list.
 */
export function CommentList({ comments, boards, focused, onResolve, onSend, t }: CommentListProps) {
  const [showResolved, setShowResolved] = useState(false)
  const toggleResolved = useCallback((): void => { setShowResolved(value => !value) }, [])
  const open = comments.filter(comment => !comment.resolved)
  const resolved = comments.filter(comment => comment.resolved)
  const name = (id: string): string => boards.find(board => board.id === id)?.name ?? id
  const now = Date.now()
  const item = (comment: ArtifactComment, number: number | undefined) => (
    <CommentItem key={comment.id} comment={comment} number={number} focused={comment.id === focused}
      boardName={name(comment.board)} now={now} onResolve={onResolve} t={t} />
  )
  return (
    <aside className={css.comments} aria-label={t('commentsTitle')}>
      {open.length === 0 ? <p className={css.empty}>{t('commentsEmpty')}</p> : <ol className={css.commentList}>{open.map((comment, index) => item(comment, index + 1))}</ol>}
      {onSend !== undefined && open.length > 0 && (
        <Button size="sm" variant="primary" className={css.send} onClick={onSend}>{t('sendComments', { count: open.length })}</Button>
      )}
      {resolved.length > 0 && (
        <>
          <Button size="sm" variant="ghost" aria-expanded={showResolved} onClick={toggleResolved}>
            {t('resolvedToggle', { count: resolved.length })}
          </Button>
          {showResolved && <ol className={css.commentList}>{resolved.map(comment => item(comment, undefined))}</ol>}
        </>
      )}
    </aside>
  )
}

interface CommentItemProps extends PropsLocale<typeof NS> {
  readonly comment: ArtifactComment
  /** Position among the open comments; absent for a resolved comment. */
  readonly number: number | undefined
  readonly focused: boolean
  readonly boardName: string
  readonly now: number
  readonly onResolve: (comment: ArtifactComment, resolved: boolean) => void
}

function CommentItem({ comment, number, focused, boardName, now, onResolve, t }: CommentItemProps) {
  const toggle = useCallback((): void => { onResolve(comment, !comment.resolved) }, [onResolve, comment])
  return (
    <li className={css.comment} data-focused={focused || undefined} data-resolved={comment.resolved || undefined}>
      <div className={css.commentHead}>
        {number !== undefined && <span className={css.commentNumber}>{number}</span>}
        <span>{boardName} · {timeAgo(comment.createdAt, now, t)}</span>
        <Button size="sm" variant="ghost" onClick={toggle}>
          {comment.resolved ? t('reopen') : t('resolve')}
        </Button>
      </div>
      <p className={css.commentText}>{comment.text}</p>
      {comment.anchor.selector !== undefined && (
        <p className={css.commentTarget}>{comment.anchor.snippet === undefined ? comment.anchor.selector : `${comment.anchor.selector} · ${comment.anchor.snippet}`}</p>
      )}
    </li>
  )
}
