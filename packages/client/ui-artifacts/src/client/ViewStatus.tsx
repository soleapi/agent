/** Centered loading and missing states of the artifact view and its boards. */
import { IconWarningTriangleOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Inputs of a view status. */
export interface ViewStatusProps extends PropsLocale<typeof NS> {
  /** `loading` while a version or a board's files are read; `missing` for an artifact that cannot be read. */
  readonly state: 'loading' | 'missing'
}

/**
 * Show the application's spinner and the loading text, or a warning glyph and the missing text, centered in the space
 * the view or board would take.
 * @param props - which state, and copy.
 * @returns the status.
 */
export function ViewStatus({ state, t }: ViewStatusProps) {
  return (
    <div className={css.status} role="status" data-state={state}>
      {state === 'loading' ? <StateDot state="ongoing" size={20} /> : <IconWarningTriangleOutlineRegular size={20} />}
      <span>{t(state)}</span>
    </div>
  )
}
