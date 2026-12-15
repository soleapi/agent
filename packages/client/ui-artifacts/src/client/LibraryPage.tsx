/** The Artifacts library page: every artifact on this computer, filterable by kind and workspace, and one open artifact. */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import type { ArtifactRecord, BoardKind } from '@deepseek-ai/dsh-artifacts/types'
import { Button, Input, Modal, SegmentedControl, StateDot, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { ArtifactView } from './ArtifactView.tsx'
import type { ArtifactData } from './data.ts'
import { DetailHeader } from './DetailHeader.tsx'
import { LibraryCard, type LibraryCardProps } from './LibraryCard.tsx'
import type { LibrarySnapshot } from './library-source.ts'
import type { NS } from './locales.ts'
import { ABSENT_PAGE_HEIGHT_LIMIT } from './page-height.ts'
import { PreviewCache, ThumbnailSlots } from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Thumbnail loading slots while the Host sends no `thumbnailLoads`; the Config default. */
const ABSENT_THUMBNAIL_LOADS = 4
/** Live page miniatures while the Host sends no `liveThumbnails`; the Config default. */
const ABSENT_LIVE_THUMBNAILS = 12
/** How often the cards' relative change times are counted again, in milliseconds. */
const CLOCK_MS = 60_000

/** Library mirror and the actions the page offers. */
export interface LibraryInjected {
  readonly hooks: {
    readonly library: HostObservable<LibrarySnapshot>
    /** Most page thumbnails that load their live miniature at once; undefined while the Host sends none. */
    readonly thumbnailLoads: HostObservable<number | undefined>
    /** Most page thumbnails that show a live miniature at once; undefined while the Host sends none. */
    readonly liveThumbnails: HostObservable<number | undefined>
    /** Tallest an html or markdown board grows to on the canvas; undefined while the Host sends none. */
    readonly pageHeightLimit: HostObservable<number | undefined>
  }
  readonly data: ArtifactData
  /** Pin or unpin one artifact; resolves whether the Host accepted it. */
  readonly pin: (id: string, pinned: boolean) => Promise<boolean>
  /** Move one artifact to the trash; resolves whether the Host deleted it. */
  readonly remove: (id: string) => Promise<boolean>
  /** Show the conversation that created an artifact, when the workspace navigation is present. */
  readonly openSession: ((sessionId: string) => void) | undefined
  /** Start a conversation with a prompt in its composer, when the workspace navigation is present. */
  readonly startChat: ((prompt: string) => void) | undefined
}

/** Registration shares of the library page. */
export type LibraryPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<LibraryInjected>

type KindFilter = 'all' | BoardKind

/**
 * Follow whether the document is shown.
 * @param listener - called when the document is hidden or shown again.
 * @returns the unsubscriber.
 */
function onVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}

/**
 * Order the library: pinned first, then newest change first.
 * @param artifacts - the Host listing.
 * @returns the ordered list.
 */
export function libraryOrder(artifacts: readonly ArtifactRecord[]): ArtifactRecord[] {
  return [...artifacts].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

/**
 * Render the library: a filter bar, the artifact cards with their thumbnails, and an empty or no-match state; selecting
 * a card shows the artifact in place under a one-row header with its actions. Cards name their workspace folder only
 * while the library holds more than one workspace, and their relative change times are counted again every minute.
 * Pinning, opening the conversation, and deleting, after a confirmation, are in each card's and the header's action
 * menu. Thumbnail previews and loading slots are shared by every card while the page is mounted. No page miniature
 * runs while an artifact is open or the document is hidden, as in a background browser tab; they start again when the
 * library shows. Thumbnails and the
 * open artifact follow the application's light or dark theme.
 * @param props - library mirror, application theme, actions, and copy.
 * @returns the page.
 */
export function LibraryPage(props: LibraryPageProps) {
  const {
    useLibrary, useThumbnailLoads, useLiveThumbnails, usePageHeightLimit, useTheme, data, pin, remove, openSession, startChat, t,
  } = props
  const { artifacts, connected } = useLibrary(snapshot => snapshot)
  const theme = useTheme(snapshot => snapshot.active.colorScheme)
  const thumbnailLoads = useThumbnailLoads(value => value) ?? ABSENT_THUMBNAIL_LOADS
  const liveThumbnails = useLiveThumbnails(value => value) ?? ABSENT_LIVE_THUMBNAILS
  const pageHeightLimit = usePageHeightLimit(value => value) ?? ABSENT_PAGE_HEIGHT_LIMIT
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [workspace, setWorkspace] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  // Page miniatures run only while the library shows, so a hidden browser tab runs none.
  const visible = useSyncExternalStore(onVisibility, () => document.visibilityState === 'visible')
  const [deleting, setDeleting] = useState<ArtifactRecord | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const locale = t('intlLocale')
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const clock = setInterval(() => { setNow(Date.now()) }, CLOCK_MS)
    return () => { clearInterval(clock) }
  }, [])

  const ordered = useMemo(() => libraryOrder(artifacts ?? []), [artifacts])
  const workspaces = useMemo(() => [...new Set(ordered.flatMap(artifact => artifact.workspace ?? []))].sort(), [ordered])
  const index = useMemo(() => new TextSearchIndex(ordered, artifact => ({ fuzzy: [artifact.title], substring: [artifact.id] })), [ordered])
  const shown = useMemo(() => index.search(query).filter(artifact => (kind === 'all' || artifact.kinds.includes(kind))
    && (workspace === '' || artifact.workspace === workspace)), [index, query, kind, workspace])
  const open = openId === null ? undefined : ordered.find(artifact => artifact.id === openId)
  const previews = useMemo(() => new PreviewCache(data.snapshot), [data])
  const [slots] = useState(() => ({ live: new ThumbnailSlots(liveThumbnails), loads: new ThumbnailSlots(thumbnailLoads) }))
  useEffect(() => { slots.loads.setLimit(thumbnailLoads) }, [slots, thumbnailLoads])
  useEffect(() => { slots.live.setLimit(liveThumbnails) }, [slots, liveThumbnails])
  useEffect(() => { previews.retain(new Set(ordered.map(artifact => artifact.id))) }, [previews, ordered])

  const confirmRemove = useCallback((target: ArtifactRecord): void => {
    setDeleting(null)
    void remove(target.id).then((ok) => {
      if (!ok) setToast(t('deleteFailed'))
      else setOpenId(current => current === target.id ? null : current)
    })
  }, [remove, t])

  const togglePin = useCallback((artifact: ArtifactRecord): void => { void pin(artifact.id, !artifact.pinned) }, [pin])
  const searchChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.target.value) }, [])
  const closeDetail = useCallback((): void => { setOpenId(null) }, [])
  const pinOpen = useCallback((): void => { if (open !== undefined) togglePin(open) }, [open, togglePin])
  const deleteOpen = useCallback((): void => { if (open !== undefined) setDeleting(open) }, [open])
  const openSessionId = open?.sessionId
  const openConversation = useMemo(
    () => openSession === undefined || openSessionId === undefined ? undefined : (): void => { openSession(openSessionId) },
    [openSession, openSessionId],
  )
  const continueOpen = useMemo(
    () => startChat === undefined || open === undefined
      ? undefined
      : (): void => { startChat(t('continuePrompt', { title: open.title, id: open.id })) },
    [startChat, open, t],
  )
  const cancelDelete = useCallback((): void => { setDeleting(null) }, [])
  const confirmDelete = useCallback((): void => { if (deleting !== null) confirmRemove(deleting) }, [deleting, confirmRemove])
  const dismissToast = useCallback((): void => { setToast(null) }, [])

  return (
    <div className={css.page}>
      {open === undefined ? (
        <>
          <header className={css.header}>
            <h1 className={css.heading}>{t('panel')}</h1>
            <div className={css.search}>
              <Input type="search" value={query} placeholder={t('search')} aria-label={t('search')} onChange={searchChange} />
            </div>
            <SegmentedControl<KindFilter> id="artifacts-kind" value={kind} onChange={setKind} label={t('kindLabel')} options={[
              { value: 'all', label: t('filterAll') }, { value: 'html', label: t('kindHtml') },
              { value: 'svg', label: t('kindSvg') }, { value: 'markdown', label: t('kindMarkdown') },
            ]} />
            {workspaces.length > 1 && (
              <select className={css.select} aria-label={t('workspaceLabel')} value={workspace} onChange={(event) => { setWorkspace(event.target.value) }}>
                <option value="">{t('workspaceAll')}</option>
                {workspaces.map(path => <option key={path} value={path}>{path}</option>)}
              </select>
            )}
          </header>
          {!connected && artifacts !== null && <p className={css.notice} role="status">{t('disconnected')}</p>}
          {artifacts === null ? <div className={css.loading} role="status"><StateDot state="ongoing" size={20} /><span>{t('loading')}</span></div>
            : ordered.length === 0 ? (
              <div className={css.empty}><p className={css.emptyTitle}>{t('libraryEmpty')}</p><p>{t('libraryEmptyHint')}</p></div>
            ) : shown.length === 0 ? <p className={css.empty}>{t('libraryNoMatch')}</p> : (
              <ul className={css.grid}>
                {shown.map(artifact => (
                  <LibraryItem key={artifact.id} artifact={artifact} now={now} showWorkspace={workspaces.length > 1} dateFormat={dateFormat}
                    previews={previews} slots={slots} live={visible} hub={data.hub} theme={theme} t={t}
                    openId={setOpenId} togglePin={togglePin} askDelete={setDeleting} openSession={openSession} />
                ))}
              </ul>
            )}
        </>
      ) : (
        <div className={css.detailPage}>
          <DetailHeader artifact={open} t={t} onBack={closeDetail} onPin={pinOpen}
            onDelete={deleteOpen} onOpenConversation={openConversation} onContinue={continueOpen} />
          <div className={css.viewer}>
            <ArtifactView key={open.id} id={open.id} head={open.head} openComments={open.openComments} layoutRevision={open.layoutRevision}
              data={data} pageHeightLimit={pageHeightLimit} theme={theme} t={t} discuss={startChat} />
          </div>
        </div>
      )}
      {deleting !== null && (
        <Modal open title={t('deleteTitle', { title: deleting.title })} description={t('deleteBody')} closeLabel={t('close')}
          onClose={cancelDelete} footer={(
            <div className={css.confirmActions}>
              <Button variant="outline" onClick={cancelDelete}>{t('cancel')}</Button>
              <Button variant="outline" className={css.danger} onClick={confirmDelete}>{t('delete')}</Button>
            </div>
          )} />
      )}
      {toast !== null && <Toast text={toast} onDone={dismissToast} />}
    </div>
  )
}

/** Inputs of one library card: the card's own inputs, with its actions taken from the page's per-artifact callbacks. */
interface LibraryItemProps extends Omit<LibraryCardProps, 'onOpen' | 'onPin' | 'onDelete' | 'onOpenConversation'> {
  readonly openId: (id: string) => void
  readonly togglePin: (artifact: ArtifactRecord) => void
  readonly askDelete: (artifact: ArtifactRecord) => void
  readonly openSession: ((sessionId: string) => void) | undefined
}

function LibraryItem({ openId, togglePin, askDelete, openSession, ...card }: LibraryItemProps) {
  const { artifact } = card
  const { sessionId } = artifact
  const onOpen = useCallback((): void => { openId(artifact.id) }, [openId, artifact.id])
  const onPin = useCallback((): void => { togglePin(artifact) }, [togglePin, artifact])
  const onDelete = useCallback((): void => { askDelete(artifact) }, [askDelete, artifact])
  const onOpenConversation = useMemo(
    () => openSession === undefined || sessionId === undefined ? undefined : (): void => { openSession(sessionId) },
    [openSession, sessionId],
  )
  return <LibraryCard {...card} onOpen={onOpen} onPin={onPin} onDelete={onDelete} onOpenConversation={onOpenConversation} />
}
