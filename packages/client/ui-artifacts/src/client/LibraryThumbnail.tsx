/** Visual thumbnail of one library card: the first board of the artifact's newest version, loaded when it scrolls into view. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactFrame } from './ArtifactFrame.tsx'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { NS } from './locales.ts'
import { thumbnailScale, viewDistance, type PreviewCache, type ThumbnailPreview, type ThumbnailSlots } from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Distance outside the scrolled view at which a thumbnail starts loading, so it is ready when it scrolls in. */
const VIEW_MARGIN = '200px'

/** Inputs of one thumbnail. */
export interface LibraryThumbnailProps extends PropsLocale<typeof NS> {
  readonly artifact: Pick<ArtifactRecord, 'id' | 'head' | 'kinds'>
  /** Previews shared by the library's cards. */
  readonly previews: PreviewCache
  /** Slots shared by the library's page miniatures: one per mounted miniature, and one per miniature while it loads. */
  readonly slots: { readonly live: ThumbnailSlots; readonly loads: ThumbnailSlots }
  readonly hub: FrameHub
  /** Resolved application theme, which a page miniature follows. */
  readonly theme: FrameTheme
}

/**
 * Show the artifact's kinds as a text placeholder, then, once the card is near the view, the preview of its first
 * board: an SVG as an image, a Markdown excerpt styled as a page, or a page as a scaled, read-only live miniature once
 * it holds a live slot and, while it loads, a loading slot. A page card without a live slot keeps the placeholder. The
 * miniature unmounts when the card leaves the loading margin around the view, which frees its slot for the nearest
 * waiting card, or when a waiting card nearer the view takes its live slot. The placeholder returns when a preview
 * cannot be read or shown. The whole thumbnail is hidden from assistive technology and cannot take focus.
 * @param props - artifact, shared previews and slots, the frame hub, the application theme, and copy.
 * @returns the thumbnail.
 */
export function LibraryThumbnail({ artifact, previews, slots, hub, theme, t }: LibraryThumbnailProps) {
  const { id, head, kinds } = artifact
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  // The thumbnail's element while it is near the view.
  const [near, setNear] = useState<HTMLDivElement | undefined>(undefined)
  const [shown, setShown] = useState<{ readonly head: number; readonly preview: ThumbnailPreview } | undefined>(undefined)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (box === null) return
    // Without the observer every thumbnail counts as near the view; the slots still bound the live and loading miniatures.
    if (typeof IntersectionObserver === 'undefined') { setNear(box); return }
    // The library scrolls inside its own page element, whose clip only `scrollMargin` widens.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setNear(entry.isIntersecting ? box : undefined)
    }, { rootMargin: VIEW_MARGIN, scrollMargin: VIEW_MARGIN })
    // A card entering or leaving the visible area itself changes which cards are nearest it, so the live slots move
    // from cards scrolled out of view to nearer waiting ones; cards within the loading margin keep theirs otherwise.
    const edge = new IntersectionObserver(() => { slots.live.rebalance() })
    observer.observe(box)
    edge.observe(box)
    return () => {
      observer.disconnect()
      edge.disconnect()
    }
  }, [box, slots])

  useEffect(() => {
    if (near === undefined) return
    const stale = new AbortController()
    previews.get(id, head).then(
      (preview) => { if (!stale.signal.aborted) { setShown({ head, preview }); setFailed(false) } },
      (_error: unknown) => {
        // An unreadable version keeps the placeholder; the library listing stays authoritative.
        if (!stale.signal.aborted) setFailed(true)
      },
    )
    return () => { stale.abort() }
  }, [previews, id, head, near])

  const preview = failed ? undefined : shown?.preview
  return (
    <div ref={setBox} className={css.thumb} data-kind={kinds[0]} aria-hidden="true" inert>
      {preview?.kind !== 'svg' && preview?.kind !== 'markdown' && (
        <span className={css.thumbLabel}>{kinds.map(kind => kind.toUpperCase()).join(' · ')}</span>
      )}
      {preview?.kind === 'svg' && (
        <img className={css.thumbImage} src={preview.url} alt="" draggable={false} onError={() => { setFailed(true) }} />
      )}
      {preview?.kind === 'markdown' && (
        <div className={css.thumbPage}>
          {preview.heading !== undefined && <p className={css.thumbHeading}>{preview.heading}</p>}
          {preview.lines.map((line, index) => <p key={index} className={css.thumbLine}>{line}</p>)}
        </div>
      )}
      {preview?.kind === 'html' && near !== undefined && (
        <Miniature key={shown?.head} artifact={id} preview={preview} slots={slots} box={near} hub={hub} theme={theme} t={t} />
      )}
    </div>
  )
}

/** Inputs of one page miniature. */
interface MiniatureProps extends PropsLocale<typeof NS> {
  readonly artifact: string
  readonly preview: ThumbnailPreview & { readonly kind: 'html' }
  readonly slots: LibraryThumbnailProps['slots']
  /** The thumbnail element, whose distance from the view orders the slots. */
  readonly box: HTMLElement
  readonly hub: FrameHub
  /** Resolved application theme, which a page miniature follows. */
  readonly theme: FrameTheme
}

/** Releases of a miniature's slots. */
interface MiniatureSlots {
  /** Free the loading slot, or withdraw its request. */
  readonly loaded: () => void
  /** Free both slots, or withdraw their requests. */
  readonly all: () => void
}

/**
 * Wait for a live slot, then for a loading slot, then render the board in a read-only frame at its full size scaled
 * into the thumbnail. The loading slot is released when the document loads; both are released when the frame stops or
 * the miniature unmounts. A live slot moves to a waiting card nearer the view when cards cross the view's edge. A slot
 * taken back by a lowered limit or a nearer card removes the frame until a slot is free again. The frame stays hidden
 * until its document loads.
 */
function Miniature({ artifact, preview, slots, box, hub, theme, t }: MiniatureProps) {
  const [state, setState] = useState<'waiting' | 'loading' | 'loaded' | 'stopped'>('waiting')
  const release = useRef<MiniatureSlots | undefined>(undefined)
  const distance = useCallback(
    () => viewDistance(box.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }),
    [box],
  )

  useEffect(() => {
    let releaseLoad: (() => void) | undefined
    const loaded = (): void => {
      releaseLoad?.()
      releaseLoad = undefined
    }
    const waitAgain = (): void => {
      loaded()
      setState('waiting')
    }
    const releaseLive = slots.live.request({
      distance,
      start: () => { releaseLoad = slots.loads.request({ distance, start: () => { setState('loading') }, stop: () => { setState('waiting') } }) },
      stop: waitAgain,
    })
    const all = (): void => { loaded(); releaseLive() }
    release.current = { loaded, all }
    return all
  }, [slots, distance])

  if (state === 'waiting' || state === 'stopped') return null
  const { board, files } = preview
  return (
    <div className={css.thumbFrame} data-loaded={state === 'loaded' || undefined} style={{
      width: board.width, height: board.height, transform: `translate(-50%, -50%) scale(${String(thumbnailScale(board))})`,
    }}>
      <ArtifactFrame artifact={artifact} board={board} files={files} hub={hub} inert theme={theme} viewport="board" t={t} access={{
        mode: 'read-only',
        onLoaded: () => { release.current?.loaded(); setState('loaded') },
        onStopped: () => { release.current?.all(); setState('stopped') },
      }} />
    </div>
  )
}
