/** General settings row choosing the SoleAPI endpoint model requests are sent to. */
import { useCallback, useEffect, useState } from 'react'
import { Menu, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountEndpoint } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './EndpointRow.module.css'

/** Live fields of the account plugin's Host entry. */
export interface AccountSettings {
  /** URL of the selected endpoint; empty follows the site's default. */
  endpoint: string
}

/** Accepted endpoint and its writer. */
export interface EndpointRowInjected {
  hooks: { endpoint: HostObservable<ConfigFormSnapshot<AccountSettings>> }
  /** @returns the endpoints the site publishes, its default first; rejects when the list cannot be read. */
  listEndpoints: () => Promise<readonly AccountEndpoint[]>
  /** @param url - requested endpoint. @returns whether the Host accepted it; transport failures reject. */
  selectEndpoint: (url: string) => Promise<boolean>
}

/** Composed endpoint row props. */
export type EndpointRowProps =
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings.account'> & InjectFace<EndpointRowInjected>

const label = ({ name, url }: AccountEndpoint): string => `${name} · ${new URL(url).host}`

/**
 * Render the choice between the endpoints the site publishes; a failed save keeps the accepted endpoint and says so.
 * @param props - accepted endpoint, list reader, writer, and localized copy.
 * @returns the General settings row, or nothing when the site publishes no endpoint to choose.
 */
export function EndpointRow({ useEndpoint, listEndpoints, selectEndpoint, t }: EndpointRowProps) {
  const { value, status, writable } = useEndpoint(snapshot => snapshot)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [endpoints, setEndpoints] = useState<readonly AccountEndpoint[] | 'failed'>()
  useEffect(() => {
    let shown = true
    listEndpoints().then(
      (list) => { if (shown) setEndpoints(list) },
      (_error: unknown) => { if (shown) setEndpoints('failed') },
    )
    return () => { shown = false }
  }, [listEndpoints])
  const close = useCallback((): void => { setOpen(false) }, [])
  const toggle = useCallback((): void => { setOpen(current => !current) }, [])
  const choose = useCallback((id: string): void => {
    setOpen(false)
    setFailed(false)
    setBusy(true)
    void selectEndpoint(id)
      .then((accepted) => { setFailed(!accepted) }, () => { setFailed(true) })
      .finally(() => { setBusy(false) })
  }, [selectEndpoint])
  const list = endpoints === undefined || endpoints === 'failed' ? [] : endpoints
  if (endpoints !== undefined && endpoints !== 'failed' && list.length === 0) return null
  // The Host follows the site's default the same way.
  const selected = list.find(entry => entry.url === value?.endpoint) ?? list[0]
  return <div className={css.row} role="group" aria-label={t('endpointTitle')}>
    <div className={css.text}>
      <div className={css.title}>{t('endpointTitle')}</div>
      <div className={css.description}>{t('endpointDescription')}</div>
      {failed && <div className={css.error} role="alert">{t('endpointFailed')}</div>}
      {endpoints === 'failed' && <div className={css.error} role="alert">{t('endpointListFailed')}</div>}
    </div>
    <Menu open={open} onClose={close} portal align="end" selectedId={selected?.url ?? ''}
      items={list.map(entry => ({ id: entry.url, label: label(entry) }))}
      onSelect={choose}
      anchor={<button type="button" className={css.selector} disabled={busy || selected === undefined || status !== 'ready' || !writable}
        aria-busy={busy} aria-label={t('endpointTitle')} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        {selected === undefined ? t(endpoints === 'failed' ? 'endpointUnavailable' : 'loading') : label(selected)}
        <IconChevronDownOutlineRegular className={css.chevron} />
      </button>} />
  </div>
}
