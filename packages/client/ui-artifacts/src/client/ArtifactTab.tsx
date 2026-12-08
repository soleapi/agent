/** Right sidebar tab of one artifact and its title. */
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, SessionIdOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { parseArtifactAddress } from './address.ts'
import { ArtifactView } from './ArtifactView.tsx'
import type { ArtifactData } from './data.ts'
import type { LibrarySnapshot } from './library-source.ts'
import type { NS } from './locales.ts'
import { ABSENT_PAGE_HEIGHT_LIMIT } from './page-height.ts'
import { ViewStatus } from './ViewStatus.tsx'

/** Library mirror, the board height limit, data access, and the conversation hand-off the tab uses. */
export interface ArtifactTabInjected {
  readonly hooks: {
    readonly library: HostObservable<LibrarySnapshot>
    /** Tallest an html or markdown board grows to on the canvas; undefined while the Host sends none. */
    readonly pageHeightLimit: HostObservable<number | undefined>
  }
  readonly data: ArtifactData
  /** Add a request to a session's composer; undefined while no conversation input is available. */
  readonly discuss: ((sessionId: SessionIdOf, prompt: string) => void) | undefined
}

/** Registration shares of the tab body. */
export type ArtifactTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<ArtifactTabInjected>

/**
 * Show the artifact the tab's address names, following its newest version, comment count, and board positions, with its
 * pages following the application's light or dark theme. Comment and fix requests go to this tab's session composer,
 * and a docked tab can move itself to a floating panel.
 * @param props - tab navigation and actions, the session, library mirror, application theme, data access, hand-off,
 *   and copy.
 * @returns the artifact view, or the missing state for an unknown address.
 */
export function ArtifactTab({ useTabInfo, useLibrary, usePageHeightLimit, useTheme, data, discuss, sessionId, t }: ArtifactTabProps) {
  const pageHeightLimit = usePageHeightLimit(value => value) ?? ABSENT_PAGE_HEIGHT_LIMIT
  const theme = useTheme(snapshot => snapshot.active.colorScheme)
  const { tab, panel } = useTabInfo()
  const { actions, navigation: { address } } = tab
  const id = parseArtifactAddress(address)
  const head = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.head)
  const openComments = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.openComments)
  const layoutRevision = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.layoutRevision)
  if (id === undefined) return <ViewStatus state="missing" t={t} />
  const popOut = panel.isFloating ? undefined : () => {
    actions.openResource(address, { destination: 'float' })
    actions.close()
  }
  return (
    <ArtifactView key={id} id={id} head={head} openComments={openComments} layoutRevision={layoutRevision} data={data}
      pageHeightLimit={pageHeightLimit} theme={theme} t={t} popOut={popOut}
      discuss={discuss === undefined ? undefined : (prompt) => { discuss(sessionId, prompt) }} />
  )
}

/** Registration shares of the tab title. */
export type ArtifactTabTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & InjectFace<{ readonly hooks: Pick<ArtifactTabInjected['hooks'], 'library'> }>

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
