/**
 * Appearance preference row registered into the General section item slot:
 * title + three option cards, each a mini window preview of its palette over
 * its label and a radio mark.
 * Registered by this package — the theme feature owns its own settings
 * surface. Selection follows the persisted preference, never the resolved
 * active theme.
 */
import clsx from 'clsx'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemePreference } from '../theme-settings.ts'
import type { ThemeKey } from './locales.ts'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { createAppearanceRowStore } from './settings-store.ts'
import css from './AppearanceRow.module.css'

/** Injected business face: the preference write (t rides the standard locale seat). */
export interface AppearanceRowInjected {
  /** Switch the theme preference. */
  setTheme: (id: ThemePreference) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type AppearanceRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createAppearanceRowStore>>
  & PropsLocale<'settings.theme'> & AppearanceRowInjected

/** Option order: Light, Dark, System. */
const OPTIONS: readonly { id: ThemePreference; labelKey: ThemeKey }[] = [
  { id: 'light', labelKey: 'appearance.light' },
  { id: 'dark', labelKey: 'appearance.dark' },
  { id: 'system', labelKey: 'appearance.system' },
]

/**
 * Render the Appearance row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function AppearanceRow({ t, setTheme, useStore }: AppearanceRowComponentProps) {
  const preference = useStore(s => s.preference)
  return (
    <div className={css.group}>
      <div className={css.title}>{t('appearance.title')}</div>
      <div className={css.optionRow}>
        {OPTIONS.map(({ id, labelKey }) => (
          <button
            key={id}
            type="button"
            className={clsx(css.option, preference === id && css.selected)}
            aria-pressed={preference === id}
            onClick={() => { setTheme(id) }}
          >
            <span className={css.preview} data-preview={id} aria-hidden="true">
              <span className={css.previewSide} />
              <span className={css.previewBody}>
                <span className={css.previewLine} />
                <span className={css.previewLine} />
                <span className={css.previewAccent} />
              </span>
            </span>
            <span className={css.optionFoot}>
              <span className={css.optionLabel}>{t(labelKey)}</span>
              <span className={css.radio} aria-hidden="true" />
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
