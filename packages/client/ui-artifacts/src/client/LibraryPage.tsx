/** The Artifacts library page: every artifact on this computer, filterable by kind and workspace, and one open artifact. */
import { useEffect, useMemo, useState } from 'react'
import type { ArtifactRecord, BoardKind } from '@deepseek-ai/dsh-artifacts/types'
import { Button, Input, Modal, SegmentedControl, StateDot, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { ArtifactView } from './ArtifactView.tsx'
import type { ArtifactData } from './data.ts'
import type { LibrarySnapshot } from './library-source.ts'
import { LibraryThumbnail } from './LibraryThumbnail.tsx'
import type { NS } from './locales.ts'
import { ABSENT_PAGE_HEIGHT_LIMIT } from './page-height.ts'
import { PreviewCache, ThumbnailSlots } from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Thumbnail loading slots while the Host sends no `thumbnailLoads`; the Config default. */
const ABSENT_THUMBNAIL_LOADS = 4
/** Live page miniatures while the Host sends no `liveThumbnails`; the Config default. */
const ABSENT_LIVE_THUMBNAILS = 8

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
 * Order the library: pinned first, then newest change first.
 * @param artifacts - the Host listing.
 * @returns the ordered list.
 */
export function libraryOrder(artifacts: readonly ArtifactRecord[]): ArtifactRecord[] {
  return [...artifacts].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)
}

/**
 * Render the library: a filter bar, the artifact cards with their thumbnails, and an empty or no-match state; selecting
 * a card shows the artifact in place with its actions. Thumbnail previews and loading slots are shared by every card
 * while the page is mounted. Thumbnails and the open artifact follow the application's light or dark theme.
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
  const [deleting, setDeleting] = useState<ArtifactRecord | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const time = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }), [])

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

  const openedSession = open?.sessionId
  const confirmRemove = (target: ArtifactRecord): void => {
    setDeleting(null)
    void remove(target.id).then((ok) => {
      if (!ok) setToast(t('deleteFailed'))
      else if (openId === target.id) setOpenId(null)
    })
  }

  const actions = (artifact: ArtifactRecord) => (
    <>
      <Button size="sm" variant="ghost" onClick={() => { void pin(artifact.id, !artifact.pinned) }}>{artifact.pinned ? t('unpin') : t('pin')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { setDeleting(artifact) }}>{t('delete')}</Button>
    </>
  )

  return (
    <div className={css.page}>
      {open === undefined ? (
        <>
          <header className={css.header}>
            <h1 className={css.heading}>{t('panel')}</h1>
            <div className={css.search}>
              <Input type="search" value={query} placeholder={t('search')} aria-label={t('search')} onChange={(event) => { setQuery(event.target.value) }} />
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
                  <li key={artifact.id} className={css.card}>
                    <LibraryThumbnail artifact={artifact} previews={previews} slots={slots} hub={data.hub} theme={theme} t={t} />
                    <button type="button" className={css.cardMain} onClick={() => { setOpenId(artifact.id) }}>
                      <span className={css.title}>{artifact.pinned && <span className={css.pinned} aria-label={t('pin')}>● </span>}{artifact.title}</span>
                      <span className={css.detail}>
                        {t('versionShort', { version: artifact.head })}
                        {artifact.boards > 1 ? ` · ${t('boards', { count: artifact.boards })}` : ''}
                        {` · ${time.format(artifact.updatedAt)}`}
                      </span>
                      {artifact.workspace !== undefined && <span className={css.path}>{artifact.workspace}</span>}
                    </button>
                    <div className={css.cardActions}>{actions(artifact)}</div>
                  </li>
                ))}
              </ul>
            )}
        </>
      ) : (
        <div className={css.detailPage}>
          <header className={css.header}>
            <Button size="sm" variant="ghost" onClick={() => { setOpenId(null) }}>←</Button>
            <h1 className={css.heading}>{open.title}</h1>
            <span className={css.spacer} />
            {openSession !== undefined && openedSession !== undefined && (
              <Button size="sm" variant="ghost" onClick={() => { openSession(openedSession) }}>{t('openConversation')}</Button>
            )}
            {startChat !== undefined && (
              <Button size="sm" variant="ghost" onClick={() => { startChat(t('continuePrompt', { title: open.title, id: open.id })) }}>{t('continueChat')}</Button>
            )}
            {actions(open)}
          </header>
          <div className={css.viewer}>
            <ArtifactView key={open.id} id={open.id} head={open.head} openComments={open.openComments} layoutRevision={open.layoutRevision}
              data={data} pageHeightLimit={pageHeightLimit} theme={theme} t={t} discuss={startChat} />
          </div>
        </div>
      )}
      {deleting !== null && (
        <Modal open title={t('deleteTitle', { title: deleting.title })} description={t('deleteBody')} closeLabel={t('close')}
          onClose={() => { setDeleting(null) }} footer={(
            <div className={css.confirmActions}>
              <Button variant="outline" onClick={() => { setDeleting(null) }}>{t('cancel')}</Button>
              <Button variant="outline" className={css.danger} onClick={() => { confirmRemove(deleting) }}>{t('delete')}</Button>
            </div>
          )} />
      )}
      {toast !== null && <Toast text={toast} onDone={() => { setToast(null) }} />}
    </div>
  )
}
