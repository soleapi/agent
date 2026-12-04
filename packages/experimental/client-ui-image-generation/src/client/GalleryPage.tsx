/** The image gallery page: every locally stored generated image, newest first. */
import { useMemo, useState } from 'react'
import {
  Button, IconCopyOutlineRegular, IconDownloadOutlineRegular, IconPlusOutlineRegular, IconRightUpOutlineRegular,
  IconTrashOutlineRegular, ImageLightbox, Modal, Toast, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { GalleryImage } from '@deepseek-ai/dsh-image-generation/types'
import type { GallerySnapshot } from './gallery-source.ts'
import type { NS } from './locales.ts'
import css from './GalleryPage.module.css'

/** Gallery listing and the actions the page offers on it. */
export interface GalleryInjected {
  readonly hooks: { readonly gallery: HostObservable<GallerySnapshot> }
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
}

/** Registration shares of the gallery page. */
export type GalleryPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<GalleryInjected>

const EXTENSIONS: Readonly<Record<GalleryImage['mediaType'], string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
}

/**
 * Render the gallery: a skeleton until the first listing, an empty state, or a grid of image cards with their prompt,
 * model, time, and actions. Selecting an image opens it in a lightbox.
 * @param props - gallery listing, image actions, and copy.
 * @returns the page.
 */
export function GalleryPage({ useGallery, fileUrl, remove, copy, openSession, startDrawing, t }: GalleryPageProps) {
  const { images, connected } = useGallery(snapshot => snapshot)
  const [viewing, setViewing] = useState<GalleryImage | null>(null)
  const [deleting, setDeleting] = useState<GalleryImage | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const time = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }), [])

  const sessionLink = (sessionId: string | undefined) => openSession === undefined || sessionId === undefined ? undefined
    : () => { openSession(sessionId) }

  const confirmRemove = async (image: GalleryImage): Promise<void> => {
    setBusy(true)
    const removed = await remove(image.id)
    setBusy(false)
    setDeleting(null)
    if (!removed) setToast(t('removeFailed'))
  }

  return (
    <div className={css.page}>
      <header className={css.pageBar}>
        <div className={css.pageHeading}>
          <h1>{t('title')}</h1>
          <div className={css.headerActions}>
            {images !== null && images.length > 0 && <span className={css.count}>{t('count', { count: images.length })}</span>}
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
          {images !== null && images.length > 0 && <ul className={css.grid}>
            {images.map(image => (
              <li key={image.id} className={css.card}>
                <button type="button" className={css.thumb} onClick={() => { setViewing(image) }} aria-label={t('preview')}>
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
        labels={{ dialog: t('preview'), close: t('close') }} onClose={() => { setViewing(null) }} />}
      {deleting !== null && <Modal open title={t('removeTitle')} description={t('removeBody')} closeLabel={t('close')}
        onClose={() => { if (!busy) setDeleting(null) }}
        footer={<div className={css.confirmActions}>
          <Button variant="outline" disabled={busy} onClick={() => { setDeleting(null) }}>{t('cancel')}</Button>
          <Button variant="outline" className={css.danger} disabled={busy} onClick={() => { void confirmRemove(deleting) }}>{t('remove')}</Button>
        </div>} />}
      {toast !== null && <Toast text={toast} onDone={() => { setToast(null) }} />}
    </div>
  )
}
