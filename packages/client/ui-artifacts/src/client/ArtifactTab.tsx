/** Right sidebar tab of one artifact, or of the canvas a running creation opened, and its title. */
import { useEffect, useMemo, useState } from 'react'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime, SessionIdOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { parseArtifactAddress, parseCallAddress } from './address.ts'
import { ArtifactView } from './ArtifactView.tsx'
import type { LiveBuilds, LiveCall } from './build/live.ts'
import type { ArtifactData } from './data.ts'
import type { LibrarySnapshot } from './library-source.ts'
import { useLiveCall } from './LiveCanvas.tsx'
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
  /** The live calls of this Client; absent where no build plays. */
  readonly builds?: LiveBuilds | undefined
}

/**
 * The artifact a call created, for a call canvas whose call this Client no longer knows, as after a reload: the
 * artifact of the tab's session whose first version the call wrote.
 * @param callId - the call the tab's address names; undefined for an artifact address.
 * @param known - whether the call is live, so its published artifact is known without a search.
 * @param sessionId - the tab's session.
 * @param artifacts - the library listing, or null before it arrives.
 * @param data - data access.
 * @returns the artifact id, undefined while searching, or null when no artifact of the session came from the call.
 */
function useCallArtifact(
  callId: string | undefined, known: boolean, sessionId: string, artifacts: readonly ArtifactRecord[] | null | undefined,
  data: ArtifactData,
): string | null | undefined {
  const [found, setFound] = useState<{ readonly callId: string; readonly id: string | null } | undefined>(undefined)
  const searching = callId !== undefined && !known && artifacts !== null && artifacts !== undefined
  const candidates = searching ? artifacts.filter(artifact => artifact.sessionId === sessionId).map(artifact => artifact.id).join(' ') : ''
  useEffect(() => {
    if (!searching) return undefined
    const stale = new AbortController()
    void (async () => {
      for (const id of candidates === '' ? [] : candidates.split(' ')) {
        const versions = await data.versions(id).catch((_error: unknown) => [])
        if (stale.signal.aborted) return
        if (versions.some(entry => entry.version === 1 && entry.author.kind === 'agent' && entry.author.callId === callId)) {
          setFound({ callId, id })
          return
        }
      }
      setFound({ callId, id: null })
    })()
    return () => { stale.abort() }
  }, [searching, candidates, callId, data])
  return found !== undefined && found.callId === callId ? found.id : undefined
}

/** What a tab's address shows: the call a call canvas names, its live call, and the artifact. */
interface TabArtifact {
  /** The call a call canvas address names; undefined for an artifact address. */
  readonly callId: string | undefined
  readonly live: LiveCall | undefined
  /** The artifact the call created when the call is not live: undefined while searching, null when none. */
  readonly created: string | null | undefined
  /** The artifact the tab shows, once known. */
  readonly id: string | undefined
}

/**
 * Resolve the artifact a tab shows: the one an artifact address names, or for a call canvas the one its live call
 * published, else the one the call created; the tab's body and title share this resolution.
 * @param address - the tab's address.
 * @param builds - the live calls; absent where no build plays.
 * @param sessionId - the tab's session.
 * @param artifacts - the library listing, or null before it arrives.
 * @param data - data access.
 * @returns the call, its live call, and the artifact.
 */
function useTabArtifact(
  address: string, builds: LiveBuilds | undefined, sessionId: string, artifacts: readonly ArtifactRecord[] | null | undefined,
  data: ArtifactData,
): TabArtifact {
  const callId = parseCallAddress(address)
  const live = useLiveCall(builds, callId, undefined)
  const created = useCallArtifact(callId, live !== undefined, sessionId, artifacts, data)
  const id = callId === undefined ? parseArtifactAddress(address) : live?.published?.id ?? created ?? undefined
  return { callId, live, created, id }
}

/** Registration shares of the tab body. */
export type ArtifactTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & InjectFace<ArtifactTabInjected>

/**
 * Show the artifact the tab's address names, following its newest version, comment count, and board positions, with its
 * pages following the application's light or dark theme. Comment and fix requests go to this tab's session composer,
 * and a docked tab can move itself to a floating panel. A call canvas address shows the live call's canvas, then the
 * artifact it published; when this Client no longer knows the call, the tab shows the artifact the call created.
 * @param props - tab navigation and actions, the session, library mirror, application theme, data access, hand-off,
 *   live calls, and copy.
 * @returns the artifact view, or the missing state for an unknown address.
 */
export function ArtifactTab(
  { useTabInfo, useLibrary, usePageHeightLimit, useTheme, data, discuss, builds, sessionId, t }: ArtifactTabProps,
) {
  const pageHeightLimit = usePageHeightLimit(value => value) ?? ABSENT_PAGE_HEIGHT_LIMIT
  const theme = useTheme(snapshot => snapshot.active.colorScheme)
  const { tab, panel } = useTabInfo()
  const { actions, navigation: { address } } = tab
  const artifacts = useLibrary(snapshot => snapshot.artifacts)
  const { callId, live, created, id } = useTabArtifact(address, builds, sessionId, artifacts, data)
  const head = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.head)
  const openComments = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.openComments)
  const layoutRevision = useLibrary(snapshot => snapshot.artifacts?.find(artifact => artifact.id === id)?.layoutRevision)
  const floating = panel.isFloating
  const popOut = useMemo(() => floating ? undefined : (): void => {
    actions.openResource(address, { destination: 'float' })
    actions.close()
  }, [floating, actions, address])
  const discussHere = useMemo(
    () => discuss === undefined ? undefined : (prompt: string): void => { discuss(sessionId, prompt) },
    [discuss, sessionId],
  )
  if (callId === undefined ? id === undefined : live === undefined && created !== undefined && id === undefined) {
    return <ViewStatus state="missing" t={t} />
  }
  if (id === undefined && live === undefined) return <ViewStatus state="loading" t={t} />
  return (
    <ArtifactView key={callId === undefined ? id : address} id={id} builds={builds} callId={live === undefined ? undefined : callId}
      head={head} openComments={openComments} layoutRevision={layoutRevision} data={data}
      pageHeightLimit={pageHeightLimit} theme={theme} t={t} popOut={popOut}
      discuss={discussHere} />
  )
}

/** Registration shares of the tab title. */
export type ArtifactTabTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'>
  & InjectFace<Pick<ArtifactTabInjected, 'data' | 'builds'> & { readonly hooks: Pick<ArtifactTabInjected['hooks'], 'library'> }>

/**
 * Title the tab with the artifact's newest title. A call canvas takes its call's title until the library lists the
 * artifact the call published, and resolves its artifact as the tab's body does, so it keeps the artifact's title once
 * the call is no longer live.
 * @param props - tab navigation, the session, the library mirror, data access, and live calls.
 * @returns the title text.
 */
export function ArtifactTabTitle({ useTabInfo, useLibrary, data, builds, sessionId }: ArtifactTabTitleProps) {
  const tab = useTabInfo().tab
  const artifacts = useLibrary(snapshot => snapshot.artifacts)
  const { live, id } = useTabArtifact(tab.navigation.address, builds, sessionId, artifacts, data)
  const title = artifacts?.find(artifact => artifact.id === id)?.title
  return <>{title ?? live?.text.title ?? tab.title}</>
}
