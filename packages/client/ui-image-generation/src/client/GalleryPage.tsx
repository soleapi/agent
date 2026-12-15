/** The image gallery page: every locally stored generated image, newest first, and the default model choice. */
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  Button, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconPlusOutlineRegular, IconRightUpOutlineRegular,
  IconTrashOutlineRegular, ImageLightbox, Modal, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { GalleryImage } from '@deepseek-ai/dsh-image-generation/types'
import { DefaultModelMenu } from './DefaultModelMenu.tsx'
import type { DefaultModelSnapshot } from './default-model.ts'
import type { GallerySnapshot } from './gallery-source.ts'
import type { NS } from './locales.ts'
import { useMasonry } from './masonry.ts'
import css from './GalleryPage.module.css'

/** Gallery listing, the default model setting, and the actions the page offers on them. */
export interface GalleryInjected {
  readonly hooks: { readonly gallery: HostObservable<GallerySnapshot>; readonly defaultModel: HostObservable<DefaultModelSnapshot> }
  /** URL of one stored image. */
  readonly fileUrl: (id: string) => string
  /** Delete one image; resolves whether the Host deleted it. */
  readonly remove: (id: string) => Promise<boolean>
  /** Copy text to the clipboard; resolves whether it was copied. */
  readonly copy: (text: string) => Promise<boolean>
  /** Show the conversation that generated an image, when the workspace navigation is present. */
  readonly openSession: ((sessionId: string) => void) | undefined
  /** Start a conversation with a drawing request in its composer. */
  readonly startDrawing: () => void
  /** Load the image model list once; a failed load is retried. */
  readonly loadModels: () => void
  /** Write the default model; resolves whether the Host accepted it. */
  readonly selectModel: (id: string) => Promise<boolean>
}

/** Registration shares of the gallery page. */
export type GalleryPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<GalleryInjected>

const EXTENSIONS: Readonly<Record<GalleryImage['mediaType'], string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
}

/**
 * Render the gallery: a skeleton until the first listing, an empty state, or a masonry of image cards at their own
 * aspect ratios with their prompt, model, time, and actions. Selecting an image opens it in a lightbox; the header
 * chooses the default model.
 * @param props - gallery listing, default model setting, actions, and copy.
 * @returns the page.
 */
export function GalleryPage(props: GalleryPageProps) {
  const { useGallery, useDefaultModel, fileUrl, remove, copy, openSession, startDrawing, loadModels, selectModel, t } = props
  const { images, connected } = useGallery(snapshot => snapshot)
  const defaultModel = useDefaultModel(snapshot => snapshot)
  const gridRef = useRef<HTMLUListElement>(null)
  useMasonry(gridRef, images)
  const [viewing, setViewing] = useState<GalleryImage | null>(null)
  const [deleting, setDeleting] = useState<GalleryImage | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const time = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }), [])

  const sessionLink = (sessionId: string | undefined) => openSession === undefined || sessionId === undefined ? undefined
    : () => { openSession(sessionId) }

  const confirmRemove = useCallback(async (image: GalleryImage): Promise<void> => {
    setBusy(true)
    const removed = await remove(image.id)
    setBusy(false)
    setDeleting(null)
    if (!removed) setToast(t('removeFailed'))
  }, [remove, t])
  const chooseModel = useCallback((id: string): void => {
    void selectModel(id).then((saved) => { if (!saved) setToast(t('defaultModelFailed')) })
  }, [selectModel, t])
  const closeViewer = useCallback((): void => { setViewing(null) }, [])
  const closeDelete = useCallback((): void => { if (!busy) setDeleting(null) }, [busy])
  const cancelDelete = useCallback((): void => { setDeleting(null) }, [])
  const confirmDelete = useCallback((): void => { if (deleting !== null) void confirmRemove(deleting) }, [deleting, confirmRemove])
  const dismissToast = useCallback((): void => { setToast(null) }, [])

  return (
    <div className={css.page}>
      <header className={css.pageBar}>
        <div className={css.pageHeading}>
          <h1>{t('title')}</h1>
          <div className={css.headerActions}>
            {images !== null && images.length > 0 && <span className={css.count}>{t('count', { count: images.length })}</span>}
            <DefaultModelMenu state={defaultModel} loadModels={loadModels} t={t}
              select={chooseModel} />
            <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={16} />} onClick={startDrawing}>{t('newImage')}</Button>
          </div>
        </div>
      </header>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          {!connected && images !== null && <p className={css.notice} role="status">{t('disconnected')}</p>}
          {images === null && <div className={css.grid} aria-busy="true">
            {Array.from({ length: 8 }, (_, index) => <div key={index} className={css.skeleton} />)}
          </div>}
          {images?.length === 0 && <div className={css.empty}>
            <h2>{t('emptyTitle')}</h2>
            <p>{t('emptyBody')}</p>
            <Button variant="outline" size="sm" onClick={startDrawing}>{t('newImage')}</Button>
          </div>}
          {images !== null && images.length > 0 && <ul ref={gridRef} className={css.masonry}>
            {images.map(image => (
              <li key={image.id} className={css.card}>
                <button type="button" className={css.thumb} onClick={() => { setViewing(image) }} aria-label={t('preview')}
                  style={image.width !== undefined && image.height !== undefined ? { aspectRatio: `${String(image.width)} / ${String(image.height)}` } : undefined}>
                  <img src={fileUrl(image.id)} alt={image.prompt} loading="lazy" decoding="async" />
                </button>
                <div className={css.caption}>
                  <p className={css.prompt} title={image.prompt}>{image.prompt}</p>
                  <p className={css.meta}>
                    <span>{image.model}</span>
                    <span aria-hidden="true">·</span>
                    <time dateTime={new Date(image.createdAt).toISOString()}>{time.format(image.createdAt)}</time>
                  </p>
                </div>
                <div className={css.actions}>
                  <Tooltip label={t('copyPrompt')} side="top">
                    <button type="button" className={css.action} aria-label={t('copyPrompt')}
                      onClick={() => { void copy(image.prompt).then((copied) => { if (copied) setToast(t('copied')) }) }}>
                      <IconCopyOutlineRegular size={16} />
                    </button>
                  </Tooltip>
                  <Tooltip label={t('download')} side="top">
                    <a className={css.action} href={fileUrl(image.id)} download={`${image.id}.${EXTENSIONS[image.mediaType]}`} aria-label={t('download')}>
                      <IconDownloadOutlineRegular size={16} />
                    </a>
                  </Tooltip>
                  {sessionLink(image.sessionId) !== undefined && <Tooltip label={t('openSession')} side="top">
                    <button type="button" className={css.action} aria-label={t('openSession')} onClick={sessionLink(image.sessionId)}>
                      <IconRightUpOutlineRegular size={16} />
                    </button>
                  </Tooltip>}
                  <Tooltip label={t('remove')} side="top">
                    <button type="button" className={css.action} aria-label={t('remove')} onClick={() => { setDeleting(image) }}>
                      <IconTrashOutlineRegular size={16} />
                    </button>
                  </Tooltip>
                </div>
              </li>
            ))}
          </ul>}
        </div>
      </div>
      {viewing !== null && <ImageLightbox src={fileUrl(viewing.id)} alt={viewing.prompt}
        labels={{ dialog: t('preview'), close: t('close') }} onClose={closeViewer} />}
      {deleting !== null && <Modal open title={t('removeTitle')} description={t('removeBody')} closeLabel={t('close')}
        onClose={closeDelete}
        footer={<div className={css.confirmActions}>
          <Button variant="outline" disabled={busy} onClick={cancelDelete}>{t('cancel')}</Button>
          <Button variant="outline" className={css.danger} disabled={busy} onClick={confirmDelete}>{t('remove')}</Button>
        </div>} />}
      {toast !== null && <Toast text={toast} onDone={dismissToast} />}
    </div>
  )
}
