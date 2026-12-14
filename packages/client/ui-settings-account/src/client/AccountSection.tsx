/** Account settings page: identity, wallet, token activity, usage overview, and top models. */
import { useCallback, useState } from 'react'
import { Button, IconRightUpOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountDetails, AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
import type { PropsRuntime, PropsLocale, InjectFace, HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'
import { AccountAvatar } from './AccountAvatar.tsx'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import { authorizeUrlWithTheme } from './authorize-url.ts'
import { SignOutDialog } from './SignOutDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { TokenActivity, TopModels, UsageOverview, WalletCard, usageToday } from './UsagePanels.tsx'
import css from './AccountSection.module.css'

/** Safe account snapshot shared by the settings page and the sidebar entry. */
export interface AccountSnapshot {
  /** Latest Host state, absent until the stream responds. */
  view: AccountView | undefined
  /** Sanitized profile and balance query outcomes, absent while loading. */
  details: Partial<AccountDetails> | undefined
  /** Shared picture load; absent until a profile supplies a picture or after sign-out. */
  avatar: AccountAvatarSnapshot | undefined
  /** Whether the state stream failed. */
  failed: boolean
  /** Explicitly opened account dialog. */
  loginVisible?: boolean
  /** Latest explicit start request failed before a Host state was available. */
  loginFailed?: boolean
}

/** Host operations injected into the Cordis-free account components. */
export interface AccountSectionInjected {
  /** @param snapshot - picture attempt whose rendered image failed; superseded attempts are ignored. */
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  /** Subscribe to live credential-expiry notifications.
   * @param listener - callback after the current credential is removed.
   * @returns listener cleanup.
   */
  subscribeSessionExpired?: (listener: () => void) => () => void
  /** Wallet balance in Credits below which the sidebar entry warns that the balance is running out. */
  lowBalanceCredits: number

  /** Account stream owned by the Host plus the renderer's theme and locale, observed through framework hooks. */
  hooks: {
    account: HostObservable<AccountSnapshot>
    /** Palette the site login pages follow. */
    theme: HostObservable<ThemeSnapshot>
    /** UI language that dates and numbers follow. */
    locale: HostObservable<LocaleSnapshot>
  }
  /**
   * Retry a failed avatar and read the profile and balances. The sidebar entry calls it on each Settings entry.
   * @returns after the account queries settle; image loading completes independently.
   */
  refreshAccount: () => Promise<void>
  /** Open the site's contact page. */
  contactUs: () => void
  /** Open or dismiss the login dialog. */
  showLogin: (visible: boolean) => void
  /** @returns after the login attempt is created. */
  start: () => Promise<void>
  /** @param id - attempt to cancel. @returns after cancellation or an already-admitted commit. */
  cancel: (id: SignInAttemptId) => Promise<void>
  /** @returns whether a running task currently uses the account token. */
  hasRunningAccountTasks: () => Promise<boolean>
  /** @returns after local account credentials are removed. */
  signOut: () => Promise<void>
}
/** Composed account section props. */
export type AccountSectionProps =
  PropsRuntime<'settings.section'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/**
 * Signed in, the page shows identity, the wallet, token activity when the site reports daily usage, the usage
 * overview, and the 30-day top models; signed out, it offers sign-in.
 * @param props - localized copy, account subscription, and account operations.
 * @returns account settings UI.
 */
export function AccountSection({
  t, useAccount, useTheme, useLocale, start, cancel, avatarFailed, signOut, hasRunningAccountTasks,
}: AccountSectionProps) {
  const { view: state, details, avatar, failed: streamFailed } = useAccount(value => value)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const locale = useLocale(snapshot => snapshot.active)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const profile = details?.profile?.status === 'ready' ? details.profile.value : undefined
  const wallet = details?.balance?.status === 'ready' ? details.balance.value[0] : undefined
  const usage = details?.balance?.status === 'ready' ? details.balance.soleapiUsage : undefined
  const attempt = state?.attempt
  const active = attempt !== null && attempt !== undefined
    && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(attempt.phase)
  const expiration = state?.expiresAt
  const expiresSoon = expiration !== undefined && expiration * 1000 - Date.now() < 3 * 86_400_000
  const signedIn = state?.status === 'credential-stored'
  const run = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try { await action() } catch { setFailed(true) } finally { setBusy(false) }
  }, [])
  const requestSignOut = async () => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()) }
    catch (_error) { setSignOutImpact('unknown') }
    finally { setBusy(false) }
  }
  const attemptId = attempt?.id
  const openSignIn = useCallback((): void => { void run(start) }, [run, start])
  const cancelAttempt = useCallback((): void => {
    if (attemptId !== undefined) void run(() => cancel(attemptId))
  }, [attemptId, cancel, run])
  const closeSignOut = useCallback((): void => { setSignOutImpact(undefined) }, [])
  if (!signedIn && !active) return (
    <section className={css.signedOut} aria-label={t('nav')}>
      <div className={css.signedOutCopy}>
        <span className={css.signedOutTitle}>{t('signedOutTitle')}</span>
        <span className={css.signedOutDescription} role="status">
          {failed || streamFailed ? t('failed') : t('signedOutDescription')}
        </span>
      </div>
      <Button variant="primary" disabled={busy || state === undefined}
        onClick={openSignIn}>{t('signInSoleapi')}</Button>
    </section>
  )
  const name = profile?.name ?? profile?.contact ?? null
  const status = failed || streamFailed || attempt?.phase === 'failed' ? t('failed')
    : attempt?.phase === 'expired' ? t('expired')
      : active ? t(attempt.phase === 'initializing' ? 'initializing' : attempt.phase === 'waiting-browser' ? 'waiting' : 'completing')
        : undefined
  const today = usageToday(usage, new Date())
  return (
    <section className={css.section} aria-label={t('nav')}>
      <header className={css.identity}>
        <span className={css.avatar} data-avatar-status={signedIn ? avatar?.status : undefined}>
          <AccountAvatar avatar={signedIn ? avatar : undefined} avatarFailed={avatarFailed} name={name} />
        </span>
        <div className={css.identityCopy}>
          <div className={css.identityName}>
            <span className={css.name}>{name ?? t(details?.profile === undefined ? 'loading' : 'signedIn')}</span>
            {signedIn && <span className={css.badge} data-tone="ok">{t('signedInBadge')}</span>}
          </div>
          {status !== undefined
            ? <span className={css.contact} role="status">{status}</span>
            : profile?.contact !== null && profile?.contact !== undefined && <span className={css.contact}>{profile.contact}</span>}
        </div>
        {signedIn && <>
          <a className={css.outlineButton} href={state.links.consoleUrl} target="_blank" rel="noopener noreferrer">
            {t('manageAccount')}<IconRightUpOutlineRegular size={12} />
          </a>
          <button type="button" className={css.dangerButton} disabled={busy} onClick={() => { void requestSignOut() }}>
            <LogoutIcon />{t('signOut')}
          </button>
        </>}
      </header>

      {active && <div className={css.actions}>
        {attempt.authorizeUrl && <a className={css.outlineButton} href={authorizeUrlWithTheme(attempt.authorizeUrl, colorScheme)}
          target="_blank" rel="noreferrer">{t('open')}</a>}
        <Button variant="outline" disabled={busy || attempt.phase === 'committing'}
          onClick={cancelAttempt}>{t('cancel')}</Button>
      </div>}

      {expiresSoon && <p className={css.notice} role="status">{t('expiresSoon')}</p>}

      {signedIn && (wallet !== undefined
        ? <WalletCard balance={wallet.balance} usage={usage} links={state.links} t={t} />
        : <div className={css.card} role="status">
          {details?.balance === undefined
            ? <span className={css.muted}>{t('loading')}</span>
            : <a className={css.inlineLink} href={state.links.usageUrl} target="_blank" rel="noreferrer">{t('balanceUnavailable')}</a>}
        </div>)}
      {usage?.daily !== undefined && <TokenActivity daily={usage.daily} today={today} locale={locale} t={t} />}
      {usage !== undefined && <UsageOverview usage={usage} locale={locale} t={t} />}
      {usage !== undefined && <TopModels period={usage.last30d} t={t} />}

      {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
        close={closeSignOut} t={t} />}
    </section>
  )
}
