/** Folded Conversation Views, the plugin center while reachable, and creation; the left sidebar shows creation inline. */
import {
  IconAppsAddOutlineRegular, IconCheckOutlineRegular, IconPlusOutlineRegular, MenuItemButton,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './EntryMenu.module.css'

/** Navigation region whose entry actions host one registration; the left sidebar shows them as rows, the others in a More menu. */
export type EntryRegion = 'sidebar' | 'conversation' | 'rightbar'

/** Region identity and footer actions injected into each registration. */
export interface EntryMenuInjected {
  /** Region of this registration; selects the Creator prompt. */
  readonly region: EntryRegion
  readonly hooks: {
    /** Whether the Plugins page navigation service is present; the plugin center row shows only while it is. */
    readonly pluginNavigation: HostObservable<boolean>
  }
  /** Open the plugin center. */
  readonly browsePlugins: () => void
  /** Start a Creator draft with this region's prompt without sending it. */
  readonly createPlugin: () => void
}

// The two menu owners declare the same fields; the conversation slot names them.
type EntryMenuContentProps = PropsRuntime<'conversation.session.header.views.actions'>
  & PropsLocale<'entryCustomization'> & InjectFace<EntryMenuInjected>

type SidebarEntryActionsProps = PropsRuntime<'sidebar.panellist.actions'>
  & PropsLocale<'entryCustomization'> & InjectFace<EntryMenuInjected>

/**
 * Render the left sidebar's Creator row after its panel rows.
 * @param props - The sidebar's row component, injected actions, and localized copy.
 * @returns The Creator row.
 */
export function SidebarEntryActions({ ActionRow, createPlugin, t }: SidebarEntryActionsProps) {
  return <ActionRow label={t('create')} renderIcon={size => <IconPlusOutlineRegular size={size} />} onSelect={createPlugin} />
}

/**
 * Render folded Conversation Views, followed by the plugin center and Creator actions.
 * @param props - Owner dismissal callback, injected actions, and localized copy.
 * @returns Menu rows for the region's More menu.
 */
export function EntryMenuContent({
  entries, onOpen, region, onDismiss, usePluginNavigation, browsePlugins, createPlugin, t,
}: EntryMenuContentProps) {
  const moreEntries = region === 'conversation' ? entries : []
  const browsable = usePluginNavigation(present => present)
  return <>
    {moreEntries.map(entry => (
      <MenuItemButton key={entry.id} current={entry.active === true} onSelect={() => { onDismiss(); onOpen(entry.id) }}>
        <span className={css.entryName}>
          <span className={css.entryTitle}>{entry.label}</span>
          {entry.active === true && <IconCheckOutlineRegular size={16} className={css.activeMark} />}
        </span>
      </MenuItemButton>
    ))}
    {browsable && <MenuItemButton separatorBefore={moreEntries.length > 0} icon={<IconAppsAddOutlineRegular size={16} />}
      onSelect={() => { onDismiss(); browsePlugins() }}>
      {t('install')}
    </MenuItemButton>}
    <MenuItemButton icon={<IconPlusOutlineRegular size={16} />} separatorBefore={!browsable && moreEntries.length > 0}
      onSelect={() => { onDismiss(); createPlugin() }}>
      {t('create')}
    </MenuItemButton>
  </>
}
