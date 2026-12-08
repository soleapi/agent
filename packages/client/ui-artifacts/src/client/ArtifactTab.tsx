/** Right sidebar tab of one artifact and its title. */
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, SessionIdOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { parseArtifactAddress } from './address.ts'
import { ArtifactView } from './ArtifactView.tsx'
import type { ArtifactData } from './data.ts'
import type { LibrarySnapshot } from './library-source.ts'
import type { NS } from './locales.ts'
import css from './ArtifactView.module.css'

/** Library mirror, data access, and the conversation hand-off the tab uses. */
export interface ArtifactTabInjected {
  readonly hooks: { readonly library: HostObservable<LibrarySnapshot> }
  readonly data: ArtifactData
  /** Add a request to a session's composer; undefined while no conversation input is available. */
  readonly discuss: ((sessionId: SessionIdOf, prompt: string) => void) | undefined
}

/** Registration shares of the tab body. */
export type ArtifactTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<ArtifactTabInjected>

/**
 * Show the artifact the tab's address names, following its newest version, comment count, and board positions. Comment
 * and fix requests go to this tab's session composer, and a docked tab can move itself to a floating panel.
 * @param props - tab navigation and actions, the session, library mirror, data access, hand-off, and copy.
 * @returns the artifact view, or the missing state for an unknown address.
 */
export function ArtifactTab({ useTabInfo, useLibrary, data, discuss, sessionId, t }: ArtifactTabProps) {
  const { tab, panel } = useTabInfo()
  const { actions, navigation: { address } } = tab
  const id = parseArtifactAddress(address)
  const head = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.head)
  const openComments = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.openComments)
  const layoutRevision = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.layoutRevision)
  if (id === undefined) return <div className={css.status} role="status">{t('missing')}</div>
  const popOut = panel.isFloating ? undefined : () => {
    actions.openResource(address, { destination: 'float' })
    actions.close()
  }
  return (
    <ArtifactView key={id} id={id} head={head} openComments={openComments} layoutRevision={layoutRevision} data={data} t={t} popOut={popOut}
      discuss={discuss === undefined ? undefined : (prompt) => { discuss(sessionId, prompt) }} />
  )
}

/** Registration shares of the tab title. */
export type ArtifactTabTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & InjectFace<Pick<ArtifactTabInjected, 'hooks'>>

/**
 * Title the tab with the artifact's newest title.
 * @param props - tab navigation and the library mirror.
 * @returns the title text.
 */
export function ArtifactTabTitle({ useTabInfo, useLibrary }: ArtifactTabTitleProps) {
  const tab = useTabInfo().tab
  const id = parseArtifactAddress(tab.navigation.address)
  const title = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.title)
  return <>{title ?? tab.title}</>
}
