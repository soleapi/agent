/** Shared account picture with an initial or icon fallback for missing or unavailable images. */
import { IconUserOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountAvatarSnapshot } from './account-avatar.ts'
import css from './AccountAvatar.module.css'

/**
 * Render a decorative round avatar at the size the caller's box gives it.
 * @param props - shared browser load outcome, rendered-image failure reporter, and the display name whose first
 *   character replaces a missing picture; without a name the default icon shows.
 * @returns picture, initial, or the default account icon.
 */
export function AccountAvatar({ avatar, avatarFailed, name }: {
  avatar: AccountAvatarSnapshot | undefined
  avatarFailed: (snapshot: AccountAvatarSnapshot) => void
  name?: string | null | undefined
}) {
  if (avatar?.status === 'ready') {
    return <img className={css.image} src={avatar.url} alt="" referrerPolicy="no-referrer"
      onError={() => { avatarFailed(avatar) }} />
  }
  const initial = name === undefined || name === null ? undefined : Array.from(name.trim())[0]
  return <span className={css.fallback} aria-hidden="true">
    {initial === undefined ? <IconUserOutlineMedium size={16} /> : initial.toUpperCase()}
  </span>
}
