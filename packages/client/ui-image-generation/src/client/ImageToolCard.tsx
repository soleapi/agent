/** Transcript card of one `generate_image` call: progress while it runs, then the generated images. */
import { useCallback, useState } from 'react'
import { ImageLightbox, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { NS } from './locales.ts'
import css from './ImageToolCard.module.css'

/** Image URLs the card reads. */
export interface ImageToolCardInjected {
  /** URL of one stored gallery image. */
  readonly fileUrl: (id: string) => string
}

/** Registration shares of the card. */
export type ImageToolCardProps = ToolCallViewProps & PropsLocale<typeof NS> & InjectFace<ImageToolCardInjected>

/** Gallery images a settled call's presentation metadata names. */
interface CardImage { readonly id: string; readonly width?: number; readonly height?: number }

/**
 * Read the presentation metadata `generate_image` records: the model and each image's gallery id and size.
 * @param meta - the result's recorded presentation metadata.
 * @returns the model and images, or undefined for metadata of another form.
 */
export function cardMeta(meta: unknown): { model: string; images: CardImage[] } | undefined {
  if (typeof meta !== 'object' || meta === null || !('model' in meta) || !('images' in meta)) return undefined
  const { model, images } = meta
  if (typeof model !== 'string' || !Array.isArray(images)) return undefined
  const parsed: CardImage[] = []
  for (const image of images as unknown[]) {
    if (typeof image !== 'object' || image === null || !('id' in image) || typeof image.id !== 'string') return undefined
    const width = 'width' in image && typeof image.width === 'number' ? image.width : undefined
    const height = 'height' in image && typeof image.height === 'number' ? image.height : undefined
    parsed.push({ id: image.id, ...width === undefined || height === undefined ? {} : { width, height } })
  }
  return { model, images: parsed }
}

/**
 * Show a running call as shimmering progress, a failed call as its reason, and a settled call as a row of its images
 * that open in a lightbox. Images deleted from the gallery no longer load.
 * @param props - the tool call at its current stage, image URLs, and copy.
 * @returns the card.
 */
export function ImageToolCard(props: ImageToolCardProps) {
  const { t, fileUrl } = props
  const [viewing, setViewing] = useState<string | null>(null)
  const closeViewer = useCallback((): void => { setViewing(null) }, [])
  if (props.phase !== 'result') return <div className={css.card}><TextShimmer active>{t('generating')}</TextShimmer></div>
  const { block } = props
  const meta = block.isError ? undefined : cardMeta(block.meta)
  if (meta === undefined) {
    const reason = block.error?.reason ?? block.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    return <div className={css.card}><p className={css.title}>{t('failed')}</p>{reason !== '' && <p className={css.reason}>{reason}</p>}</div>
  }
  return (
    <div className={css.card}>
      <p className={css.title}>{t('generated', { count: meta.images.length, model: meta.model })}</p>
      <div className={css.images}>
        {meta.images.map(image => (
          <button key={image.id} type="button" className={css.image} onClick={() => { setViewing(image.id) }} aria-label={t('preview')}
            style={image.width !== undefined && image.height !== undefined ? { aspectRatio: `${String(image.width)} / ${String(image.height)}` } : undefined}>
            <img src={fileUrl(image.id)} alt="" loading="lazy" decoding="async" />
          </button>
        ))}
      </div>
      {viewing !== null && <ImageLightbox src={fileUrl(viewing)} alt="" labels={{ dialog: t('preview'), close: t('close') }}
        onClose={closeViewer} />}
    </div>
  )
}
