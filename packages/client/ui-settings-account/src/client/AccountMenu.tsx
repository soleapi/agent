/** Sidebar account entry, its menu, and the locally authoritative sign-out action. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button, Toast, Menu, MenuItemButton, IconChevronsUpDownOutlineRegular, IconEllipsisOutlineMedium,
  IconPaperPlaneOutlineRegular, IconSettingsOutlineRegular, IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSectionInjected } from './AccountSection.tsx'
import { SignOutDialog } from './SignOutDialog.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import { LogoutIcon } from './LogoutIcon.tsx'
import { AccountAvatar } from './AccountAvatar.tsx'
import { UsageIcon } from './icons.tsx'
import { formatBalance } from './formatBalance.ts'
import { lowBalance } from './usage.ts'
import css from './AccountMenu.module.css'

/** Account entry composed by the settings shell. */
export type AccountMenuProps = PropsRuntime<'settings.launcher'> & PropsLocale<'settings.account'> & InjectFace<AccountSectionInjected>

/** Section id the account page registers in Settings. */
const ACCOUNT_SECTION = 'account'

/**
 * Signed in, the entry shows the avatar, name, and wallet balance, and warns below the configured threshold; its
 * menu opens the account page, Settings, and feedback, and signs out. Signed out, a card offers sign-in.
 * @param props - sidebar geometry, settings navigation, and account operations.
 * @returns the account entry.
 */
export function AccountMenu({
  subscribeSessionExpired, wide, settingsShortcut, openSettings, settingsOpen,
  useAccount, useTheme, signOut, hasRunningAccountTasks, refreshAccount,
  contactUs, showLogin, start, cancel, avatarFailed, lowBalanceCredits, t,
}: AccountMenuProps) {
  // The entry outlives the panel, so a false-to-true edge is one Settings entry:
  // re-renders, section switches and tab switches inside one open must not read again.
  const settingsWasOpen = useRef(false)
  useEffect(() => {
    if (settingsOpen && !settingsWasOpen.current) void refreshAccount()
    settingsWasOpen.current = settingsOpen
  }, [refreshAccount, settingsOpen])
  const account = useAccount(state => state)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const signedIn = account.view?.status === 'credential-stored'
  const [expiryNotice, setExpiryNotice] = useState(false)
  useEffect(() => subscribeSessionExpired?.(() => { setExpiryNotice(true) }), [subscribeSessionExpired])
  const profile = account.details?.profile?.status === 'ready' ? account.details.profile.value : undefined
  const name = profile?.name ?? profile?.contact ?? null
  const label = name ?? (account.details?.profile === undefined ? '' : t('signedIn'))
  const wallet = account.details?.balance?.status === 'ready' ? account.details.balance.value[0] : undefined
  const low = wallet !== undefined && lowBalance(wallet.balance, lowBalanceCredits)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [signOutImpact, setSignOutImpact] = useState<boolean | 'unknown'>()
  const requestSignOut = useCallback(async (): Promise<void> => {
    setBusy(true)
    try { setSignOutImpact(await hasRunningAccountTasks()); setOpen(false) }
    catch (_error) { setSignOutImpact('unknown'); setOpen(false) }
    finally { setBusy(false) }
  }, [hasRunningAccountTasks])
  // The plugin's start publishes `loginFailed` before it rejects, so the dialog owns the report.
  const beginSignIn = useCallback((): void => { setOpen(false); void start().catch(() => undefined) }, [start])
  const openSection = useCallback((section?: string): void => {
    setOpen(false); trigger.current?.focus(); openSettings(section)
  }, [openSettings])
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectSignedOutItem = useCallback((id: string): void => {
    if (id === 'settings') openSection()
    else if (id === 'contact') { setOpen(false); contactUs() }
    else beginSignIn()
  }, [beginSignIn, contactUs, openSection])
  const openAccountSection = useCallback((): void => { openSection(ACCOUNT_SECTION) }, [openSection])
  const openSettingsSection = useCallback((): void => { openSection() }, [openSection])
  const contact = useCallback((): void => { setOpen(false); contactUs() }, [contactUs])
  const selectSignOut = useCallback((): void => { void requestSignOut() }, [requestSignOut])
  const dismissExpiryNotice = useCallback((): void => { setExpiryNotice(false) }, [])
  const closeSignIn = useCallback((): void => { showLogin(false) }, [showLogin])
  const closeSignOut = useCallback((): void => { setSignOutImpact(undefined) }, [])
  const shortcut = settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }
  const dialogs = <>
    {expiryNotice && <Toast text={t('sessionExpired')} onDone={dismissExpiryNotice} />}
    {account.loginVisible && <SignInDialog account={account} colorScheme={colorScheme}
      start={start} cancel={cancel} t={t}
      close={closeSignIn} />}
    {signedIn && signOutImpact !== undefined && <SignOutDialog running={signOutImpact} signOut={signOut}
      close={closeSignOut} t={t} />}
  </>

  if (!signedIn) {
    const menu = (anchor: ReactNode) => <Menu open={open} side="top" portal autoFocus className={css.anchor}
      listClassName={css.list} anchor={anchor}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />, ...shortcut },
        { id: 'contact', label: t('contactUs'), icon: <IconPaperPlaneOutlineRegular size={14} /> },
        { id: 'signin', label: t('signInSoleapi'), icon: <IconUserOutlineRegular size={14} /> },
      ]}
      onClose={closeMenu}
      onSelect={selectSignedOutItem} />
    const more = <button ref={trigger} type="button" className={css.more} aria-label={t('menu')} aria-haspopup="menu"
      aria-expanded={open} onClick={() => { setOpen(value => !value) }}><IconEllipsisOutlineMedium size={14} /></button>
    return <div className={css.root}>
      {wide
        ? <section className={css.signedOutCard} aria-label={t('signedOutTitle')}>
          <div className={css.signedOutHeader}>
            <span className={css.signedOutTitle}>{t('signedOutTitle')}</span>
            {menu(more)}
          </div>
          <span className={css.signedOutDescription}>{t('signedOutDescription')}</span>
          <Button variant="primary" className={css.signInButton} disabled={account.view === undefined}
            onClick={beginSignIn}>{t('signInSoleapi')}</Button>
        </section>
        : menu(<button ref={trigger} type="button" className={css.trigger} data-collapsed="true" aria-label={t('menu')}
          aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          <IconEllipsisOutlineMedium size={14} />
        </button>)}
      {dialogs}
    </div>
  }

  const balanceText = wallet === undefined ? undefined : `${formatBalance(wallet.balance, '')} ${t('credits')}`
  return <div className={css.root}>
    <Menu open={open} side="top" portal autoFocus className={css.anchor} listClassName={css.list}
      anchor={<button ref={trigger} type="button" className={css.trigger} data-collapsed={!wide} data-open={open}
        aria-label={balanceText === undefined ? label || t('menu') : t('collapsedLabel', { name: label, balance: balanceText })}
        aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <span className={css.avatar} data-avatar-status={account.avatar?.status} data-low={low}>
          <AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} name={name} />
        </span>
        {wide && <>
          <span className={css.identity}>
            <span className={css.name}>{label}</span>
            {balanceText !== undefined && <span className={css.balanceLine}>
              <span className={css.balance} data-low={low}>{balanceText}</span>
              {low && <span className={css.lowBadge}>{t('lowBalance')}</span>}
            </span>}
          </span>
          <IconChevronsUpDownOutlineRegular size={16} className={css.chevron} />
        </>}
      </button>}
      onClose={closeMenu}>
      <div className={css.menuHeader}>
        <span className={css.menuAvatar}><AccountAvatar avatar={account.avatar} avatarFailed={avatarFailed} name={name} /></span>
        <span className={css.menuIdentity}>
          <span className={css.menuName}>{label}</span>
          {profile?.contact !== null && profile?.contact !== undefined && <span className={css.menuContact}>{profile.contact}</span>}
        </span>
      </div>
      <MenuItemButton separatorBefore icon={<UsageIcon />} onSelect={openAccountSection}>
        {t('accountAndUsage')}
      </MenuItemButton>
      <MenuItemButton icon={<IconSettingsOutlineRegular size={14} />} {...shortcut} onSelect={openSettingsSection}>
        {t('settings')}
      </MenuItemButton>
      <MenuItemButton icon={<IconPaperPlaneOutlineRegular size={14} />} onSelect={contact}>
        {t('contactUs')}
      </MenuItemButton>
      <MenuItemButton separatorBefore icon={<LogoutIcon />} disabled={busy} onSelect={selectSignOut}>
        {t('signOut')}
      </MenuItemButton>
    </Menu>
    {dialogs}
  </div>
}
