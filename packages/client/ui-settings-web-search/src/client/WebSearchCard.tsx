/**
 * The web search and fetch page: a fixed list naming who runs each capability.
 * Search runs on SoleAPI and fetch runs on the local HTTP fetcher, as the
 * shipped composition pins them; the page offers no choice.
 */

import type { ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { IconGlobeOutlineRegular, IconSearchOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WebSearchSettingsLocaleKey } from './locales.ts'
import styles from './WebSearchCard.module.css'

/** Props the renderer binds for the web search and fetch page. */
export type WebSearchCardProps =
  PropsRuntime<'plugins.item'>
  & PropsLocale<'settings.webSearch'>

/** One capability row: its glyph and the dictionary keys of its name, provider, and explanation. */
interface CapabilityRow {
  readonly id: 'search' | 'fetch'
  readonly icon: ReactNode
  readonly name: WebSearchSettingsLocaleKey
  readonly provider: WebSearchSettingsLocaleKey
  readonly detail: WebSearchSettingsLocaleKey
}

const ROWS: readonly CapabilityRow[] = [
  { id: 'search', icon: <IconSearchOutlineRegular size={16} />, name: 'searchName', provider: 'searchProvider', detail: 'searchDetail' },
  { id: 'fetch', icon: <IconGlobeOutlineRegular size={16} />, name: 'fetchName', provider: 'fetchProvider', detail: 'fetchDetail' },
]

/**
 * Render the page's one-liner or its capability list, as the Plugins page asks.
 * @param props - the view asked for and the locale copy.
 * @returns the one-liner, or the list.
 */
export function WebSearchCard(props: WebSearchCardProps) {
  const { t } = props
  if (props.view === 'summary') return t('description')
  return (
    <ul className={styles.list}>
      {ROWS.map(row => (
        <li key={row.id} className={styles.row} aria-labelledby={`plugin-config-web-${row.id}-name`}>
          <span className={styles.glyph} aria-hidden="true">{row.icon}</span>
          <div className={styles.text}>
            <span id={`plugin-config-web-${row.id}-name`} className={styles.name}>{t(row.name)}</span>
            <p className={styles.detail}>{t(row.detail)}</p>
          </div>
          <Tag tone="neutral" className={styles.provider}>{t(row.provider)}</Tag>
        </li>
      ))}
    </ul>
  )
}
