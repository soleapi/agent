/** Visual thumbnail of one library card: the first board of the artifact's newest version, loaded when it scrolls into view. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactFrame } from './ArtifactFrame.tsx'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { NS } from './locales.ts'
import {
  THUMBNAIL_BOX, thumbnailFill, titleInitial, viewDistance, type PreviewCache, type ThumbnailPreview, type ThumbnailSlots,
} from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Distance outside the scrolled view at which a thumbnail starts loading, so it is ready when it scrolls in. */
const VIEW_MARGIN = '200px'

/** Inputs of one thumbnail. */
export interface LibraryThumbnailProps extends PropsLocale<typeof NS> {
  readonly artifact: Pick<ArtifactRecord, 'id' | 'title' | 'head' | 'kinds'>
  /** Previews shared by the library's cards. */
  readonly previews: PreviewCache
  /** Slots shared by the library's page miniatures: one per mounted miniature, and one per miniature while it loads. */
  readonly slots: { readonly live: ThumbnailSlots; readonly loads: ThumbnailSlots }
  /** Whether the library shows; a hidden library runs no live miniature and keeps the placeholder. */
  readonly live: boolean
  readonly hub: FrameHub
  /** Resolved application theme, which a page miniature follows. */
  readonly theme: FrameTheme
}

/**
 * Show a placeholder tile, the title's first letter (a window glyph for a blank title) on a surface tinted by the
 * first kind the artifact lists, then, once the card is near the view, the preview of its first board: an SVG as an
 * image contained and centred, a Markdown excerpt styled as a page, or a page as a read-only live miniature that fills
 * the thumbnail from its top edge once it holds a live slot and, while it loads, a loading slot. A page card without a
 * live slot keeps the placeholder. The miniature unmounts when the card leaves the loading margin around the view,
 * which frees its slot for the nearest waiting card, when a waiting card nearer the view takes its live slot, or while
 * the library is not shown, after which it starts again. The
 * placeholder returns when a preview cannot be read or shown. A card the list moves, as when the library reorders after
 * a pin or a change, starts its miniature again: moving a frame in the document reloads it, which the frame treats as a
 * navigation and stops. The whole thumbnail is hidden from assistive technology and cannot take focus.
 * @param props - artifact, shared previews and slots, the frame hub, the application theme, and copy.
 * @returns the thumbnail.
 */
export function LibraryThumbnail({ artifact, previews, slots, live, hub, theme, t }: LibraryThumbnailProps) {
  const { id, title, head, kinds } = artifact
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  // The thumbnail's element while it is near the view.
  const [near, setNear] = useState<HTMLDivElement | undefined>(undefined)
  const [shown, setShown] = useState<{ readonly head: number; readonly preview: ThumbnailPreview } | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  // Times the card was moved within its list, which remounts the miniature with a new frame.
  const [moves, setMoves] = useState(0)

  useEffect(() => {
    if (box === null) return
    const list = box.closest('ul')
    if (list === null) return
    // A card the list moves is removed and inserted again; only the insertion of this thumbnail's own card is its move.
    const observer = new MutationObserver((records) => {
      if (records.some(record => [...record.addedNodes].some(node => node.contains(box)))) setMoves(count => count + 1)
    })
    observer.observe(list, { childList: true })
    return () => { observer.disconnect() }
  }, [box])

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
      {preview?.kind === 'html' && near !== undefined && live && (
        <Miniature key={`${String(shown?.head)}:${String(moves)}`} artifact={id} preview={preview} slots={slots} box={near} hub={hub} theme={theme} t={t} />
      )}
      {preview?.kind !== 'svg' && preview?.kind !== 'markdown' && <Placeholder title={title} />}
      {preview?.kind === 'svg' && (
        <img className={css.thumbImage} src={preview.url} alt="" draggable={false} onError={() => { setFailed(true) }} />
      )}
      {preview?.kind === 'markdown' && (
        <div className={css.thumbPage}>
          {preview.heading !== undefined && <p className={css.thumbHeading}>{preview.heading}</p>}
          {preview.lines.map((line, index) => <p key={index} className={css.thumbLine}>{line}</p>)}
        </div>
      )}
    </div>
  )
}

/** Title initial, or a glyph of the thumbnail's kind for a blank title, on the thumbnail's tinted surface. */
function Placeholder({ title }: { readonly title: string }) {
  const initial = titleInitial(title)
  return (
    <span className={css.thumbTile}>
      {initial ?? (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M3 8h14" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )}
    </span>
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
 * Wait for a live slot, then for a loading slot, then render the board in a read-only frame at its full size, scaled
 * to fill the thumbnail's measured size from the board's top edge (the narrowest column's size until measured). The
 * loading slot is released when the document loads; both are released when the frame stops or the miniature unmounts.
 * A live slot moves to a waiting card nearer the view when cards cross the view's edge. A slot taken back by a lowered
 * limit or a nearer card removes the frame until a slot is free again. The frame stays hidden until its document loads.
 */
function Miniature({ artifact, preview, slots, box, hub, theme, t }: MiniatureProps) {
  const [state, setState] = useState<'waiting' | 'loading' | 'loaded' | 'stopped'>('waiting')
  const [size, setSize] = useState<{ readonly width: number; readonly height: number }>(THUMBNAIL_BOX)
  const release = useRef<MiniatureSlots | undefined>(undefined)
  const distance = useCallback(
    () => viewDistance(box.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }),
    [box],
  )

  useEffect(() => {
    const measure = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = box
      // A thumbnail not laid out yet keeps the assumed size.
      if (width > 0 && height > 0) setSize(known => known.width === width && known.height === height ? known : { width, height })
    })
    measure.observe(box)
    return () => { measure.disconnect() }
  }, [box])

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
  const { scale, left } = thumbnailFill(board, size)
  return (
    <div className={css.thumbFrame} data-loaded={state === 'loaded' || undefined} style={{
      width: board.width, height: board.height, transform: `translateX(${String(left)}px) scale(${String(scale)})`,
    }}>
      <ArtifactFrame artifact={artifact} board={board} files={files} hub={hub} inert theme={theme} viewport="board" t={t} access={{
        mode: 'read-only',
        onLoaded: () => { release.current?.loaded(); setState('loaded') },
        onStopped: () => { release.current?.all(); setState('stopped') },
      }} />
    </div>
  )
}
