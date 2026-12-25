/** Account settings registration and reconnecting Remote subscription. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { AccountUpdate, AccountDetails } from '@deepseek-ai/dsh-deepseek-account/types'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { BrowserLogin } from './browser-login.ts'
import { AccountMenu } from './AccountMenu.tsx'
import { EndpointRow, type AccountSettings, type EndpointRowInjected } from './EndpointRow.tsx'
import { AccountSection, type AccountSnapshot, type AccountSectionInjected } from './AccountSection.tsx'
import { en, ja, es, fr, de, ru, pt, zh, type AccountKey } from './locales.ts'
import { HeroGreeting, type HeroGreetingInjected } from './HeroGreeting.tsx'
import { AccountAvatarLoader } from './account-avatar.ts'
import { AccountDisplayConfig, ACCOUNT_CONFIG_GLOBAL } from '../account-config.ts'
export type { AccountSectionInjected, AccountSectionProps } from './AccountSection.tsx'
export type { AccountMenuProps } from './AccountMenu.tsx'
export type { AccountSnapshot } from './AccountSection.tsx'
export type { AccountKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'settings.account': AccountKey }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-plugin entry to the account sign-in dialog; present while this Peer may watch the account. */
    accountSignIn: {
      /** Show the sign-in dialog and start a browser attempt; call it from the user's click so the tab can preopen. */
      open(): void
    }
  }
}

/** Host settings entry of the account plugin. */
const ACCOUNT_NS = 'deepseek-account'

/** Services required by account settings; `uiResponsive` owns the desktop introduction's `useMediaQuery` prop. */
export const inject = [
  'slots', 'locale', 'remote', 'remote:account', 'remote:models', 'theme', 'configForms', 'remoteAccess', 'uiResponsive',
]
/** Register account UI in Desktop and plain Web clients. @param ctx - client plugin context. */
export function apply(ctx: Context): void {
  const desktop = 'dshDesktop' in globalThis
  // The Host half publishes validated options; a page without them (a test harness) uses the defaults.
  const page = globalThis as typeof globalThis & { [ACCOUNT_CONFIG_GLOBAL]?: Partial<AccountDisplayConfig> }
  const display = AccountDisplayConfig(page[ACCOUNT_CONFIG_GLOBAL] ?? {})
  ctx.effect(() => ctx.locale.register('settings.account', { en, zh, ja, es, fr, de, ru, pt }), 'account: dictionaries')
  const t = ctx.locale.bind('settings.account')
  let snapshot: AccountSnapshot = { view: undefined, details: undefined, avatar: undefined, failed: false, loginVisible: false }
  // Desktop main opens the authorization page natively; a plain browser opens it in a tab it owns.
  const browser = new BrowserLogin(url => authorizeUrlWithTheme(url, ctx.theme.getTheme().active.colorScheme))
  ctx.effect(() => () => { browser.dispose() }, 'account: pending browser window')
  const listeners = new Set<() => void>()
  const publish = (value: AccountSnapshot) => { snapshot = value; for (const listener of listeners) listener() }
  const avatar = new AccountAvatarLoader((value) => { publish({ ...snapshot, avatar: value }) })
  ctx.effect(() => () => { avatar.dispose() }, 'account: profile picture lifetime')
  let revision = 0
  let refreshing: Promise<void> | undefined
  const refresh = (): Promise<void> => {
    if (snapshot.view?.status !== 'credential-stored') return Promise.resolve()
    if (refreshing !== undefined) return refreshing
    const generation = revision
    const read = async <K extends keyof AccountDetails>(field: K,
      query: () => Promise<AccountDetails[K] | null>) => {
      let value: AccountDetails[K] | null
      try { value = await query() }
      catch { value = { status: 'failed' } }
      if (value?.status === 'failed') console.error('[deepseek-account] account read failed', { field })
      if (generation === revision && value !== null) publish({ ...snapshot, details: { ...snapshot.details, [field]: value } })
    }
    const request = Promise.all([
      read('profile', async () => {
        const result = await ctx.remote.account.getProfile()
        if (!result.ok) throw new Error('account profile failed')
        if (generation === revision && result.value?.status === 'ready') avatar.setUrl(result.value.value.avatarUrl)
        return result.value
      }),
      read('balance', async () => {
        const result = await ctx.remote.account.getBalance()
        if (!result.ok) throw new Error('account balance failed')
        return result.value
      }),
    ]).then(() => undefined)
    refreshing = request
    void request.finally(() => { if (refreshing === request) refreshing = undefined })
    return request
  }
  ctx.effect(() => () => { revision++ }, 'account: details request lifetime')
  // The account stream, and the reads it starts, follow access to this host's account state.
  ctx.remoteAccess.whenAccess('account/watch', function* () {
    const stream = ctx.remote.$stream<AccountUpdate>({
      name: 'account', open: signal => ctx.remote.account.watch(signal), ended: () => new Error('account stream ended'),
      carrierFailed: () => { publish({ ...snapshot, failed: true }) },
    })
    // Read across closures: the disposer ends this grant while the frame loop awaits.
    const grant = { ended: false }
    // Revocation clears shared account state before another access grant can start.
    yield () => {
      grant.ended = true
      revision++
      refreshing = undefined
      avatar.reset()
      browser.dispose()
      const { loginFailed: _loginFailed, ...current } = snapshot
      publish({ ...current, view: undefined, details: undefined, avatar: undefined, failed: false, loginVisible: false })
      return stream.dispose()
    }
    void (async () => {
      for await (const frame of stream) {
        // A frame the stream delivered before the revocation is not this grant's to apply.
        if (grant.ended) return
        const view = frame.value.state
        revision++
        refreshing = undefined
        avatar.reset()
        const initialize = view.status === 'credential-stored' && view.attempt?.phase === 'succeeded'
          && snapshot.view?.attempt?.phase !== 'succeeded'
        publish({ ...snapshot, view, details: undefined, avatar: undefined, failed: false })
        browser.update(view)
        frame.accept()
        if (initialize) void (async () => {
          try {
            const initialized = await ctx.remote.models.initializeDefaultModel()
            if (!initialized.ok) console.error('[deepseek-account] default model initialization failed', { reason: 'refused' })
          } catch (_error) {
            console.error('[deepseek-account] default model initialization failed', { reason: 'disconnected' })
          }
        })()
        void refresh()
      }
    })().catch(() => {
      if (!grant.ended) publish({ ...snapshot, failed: true })
    })
  })
  ctx.effect(() => {
    const focused = (): void => { void refresh() }
    window.addEventListener('focus', focused)
    return () => { window.removeEventListener('focus', focused) }
  }, 'account: refresh when returning to the window')
  const operations: AccountSectionInjected = {
    avatarFailed: (value) => { avatar.failed(value) },
    lowBalanceCredits: display.lowBalanceCredits,
    subscribeSessionExpired: listener => ctx.remote.$on('deepseek-account/session-expired', listener),
    async refreshAccount() {
      avatar.retry()
      await refresh()
    },
    contactUs() {
      window.open(new URL('/contact', snapshot.view?.links.usageUrl ?? 'https://soleapi.com').href, '_blank', 'noopener,noreferrer')
    },
    showLogin(visible) { publish({ ...snapshot, loginVisible: visible }) },
    hooks: {
      account: {
        getSnapshot: () => snapshot,
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      },
      theme: {
        getSnapshot: () => ctx.theme.getTheme(),
        subscribe: listener => ctx.on('theme/change', listener),
      },
      locale: {
        getSnapshot: () => ctx.locale.getSnapshot(),
        subscribe: listener => ctx.locale.subscribe(listener),
      },
    },
    async start() {
      publish({ ...snapshot, loginVisible: true, loginFailed: false })
      const transport = (globalThis as typeof globalThis & {
        __DSH_TRANSPORT__?: { streamBaseUrl?: string }
      }).__DSH_TRANSPORT__
      const request = async () => {
        const result = await ctx.remote.account.startSignIn(
          desktop && transport?.streamBaseUrl !== undefined ? new URL(transport.streamBaseUrl).origin : window.location.origin,
          desktop ? 'desktop' : 'web')
        if (!result.ok) throw new Error('account start failed')
        return result.value
      }
      try {
        if (desktop) await request()
        else await browser.start(request, () => snapshot.view)
      } catch (error) {
        publish({ ...snapshot, loginFailed: true })
        throw error
      }
    },
    async cancel(id) { const result = await ctx.remote.account.cancelSignIn(id); if (!result.ok) throw new Error('account cancel failed') },
    async hasRunningAccountTasks() {
      const result = await ctx.remote.account.hasRunningAccountTasks()
      if (!result.ok) throw new Error('account task query failed')
      return result.value
    },
    async signOut() {
      const result = await ctx.remote.account.signOut()
      if (result.ok) return
      throw result.error
    },
  }
  const endpoint = ctx.configForms.get<AccountSettings>(ACCOUNT_NS)
  const endpointFace: EndpointRowInjected = {
    hooks: { endpoint },
    listEndpoints: async () => {
      const result = await ctx.remote.account.listEndpoints()
      if (!result.ok) throw new Error('account endpoints failed')
      return result.value
    },
    selectEndpoint: id => endpoint.set('endpoint', id),
  }
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('conversation.hero.headline', () => ctx.slots.register({
    name: 'conversation.hero.headline', id: 'account-greeting', locale: 'settings.account',
    inject: (): HeroGreetingInjected => ({ hooks: { account: operations.hooks.account } }),
  }, HeroGreeting)))
  ctx.effect(() => ctx.configForms.whileServed([ACCOUNT_NS], () => ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item', id: 'soleapi-endpoint', order: 50, locale: 'settings.account', inject: () => endpointFace,
  }, EndpointRow))), 'account: endpoint row')
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.launcher', () => ctx.slots.register({
    name: 'settings.launcher', locale: 'settings.account', inject: () => operations,
  }, AccountMenu)))
  ctx.remoteAccess.whenAccess('account/watch', () => ctx.slots.inject('settings.section', () => {
    let unregister: (() => void) | undefined
    const update = () => {
      if (snapshot.view?.status === 'credential-stored') {
        unregister ??= ctx.slots.register({
          name: 'settings.section', id: 'account', order: -10, label: () => t('nav'),
          locale: 'settings.account', inject: () => operations,
        }, AccountSection)
      } else {
        unregister?.()
        unregister = undefined
      }
    }
    listeners.add(update)
    update()
    return () => { listeners.delete(update); unregister?.() }
  }))
}
