/** Visual thumbnail of one library card: the first board of the artifact's newest version, loaded when it scrolls into view. */
import { useEffect, useRef, useState } from 'react'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactFrame } from './ArtifactFrame.tsx'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { NS } from './locales.ts'
import { thumbnailScale, type LoadSlots, type PreviewCache, type ThumbnailPreview } from './thumbnail.ts'
import css from './LibraryPage.module.css'

/** Distance outside the scrolled view at which a thumbnail starts loading, so it is ready when it scrolls in. */
const VIEW_MARGIN = '200px'

/** Inputs of one thumbnail. */
export interface LibraryThumbnailProps extends PropsLocale<typeof NS> {
  readonly artifact: Pick<ArtifactRecord, 'id' | 'head' | 'kinds'>
  /** Previews shared by the library's cards. */
  readonly previews: PreviewCache
  /** Loading slots shared by the library's page miniatures. */
  readonly slots: LoadSlots
  readonly hub: FrameHub
  /** Resolved application theme, which a page miniature follows. */
  readonly theme: FrameTheme
}

/**
 * Show the artifact's kinds as a text placeholder, then, once the card is near the view, the preview of its first
 * board: an SVG as an image, a Markdown excerpt styled as a page, or a page as a scaled, read-only live miniature that
 * loads when a slot is free. The miniature unmounts when the card leaves the view, and the placeholder returns when a
 * preview cannot be read or shown. The whole thumbnail is hidden from assistive technology and cannot take focus.
 * @param props - artifact, shared previews and slots, the frame hub, the application theme, and copy.
 * @returns the thumbnail.
 */
export function LibraryThumbnail({ artifact, previews, slots, hub, theme, t }: LibraryThumbnailProps) {
  const { id, head, kinds } = artifact
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [shown, setShown] = useState<{ readonly head: number; readonly preview: ThumbnailPreview } | undefined>(undefined)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (box === null) return
    // Without the observer every thumbnail counts as visible; the slots still bound concurrent page loads.
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    // The library scrolls inside its own page element, whose clip only `scrollMargin` widens.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) setVisible(entry.isIntersecting)
    }, { rootMargin: VIEW_MARGIN, scrollMargin: VIEW_MARGIN })
    observer.observe(box)
    return () => { observer.disconnect() }
  }, [box])

  useEffect(() => {
    if (!visible) return
    const stale = new AbortController()
    previews.get(id, head).then(
      (preview) => { if (!stale.signal.aborted) { setShown({ head, preview }); setFailed(false) } },
      (_error: unknown) => {
        // An unreadable version keeps the placeholder; the library listing stays authoritative.
        if (!stale.signal.aborted) setFailed(true)
      },
    )
    return () => { stale.abort() }
  }, [previews, id, head, visible])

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
      {preview?.kind === 'html' && visible && (
        <Miniature key={shown?.head} artifact={id} preview={preview} slots={slots} hub={hub} theme={theme} t={t} />
      )}
    </div>
  )
}

/** Inputs of one page miniature. */
interface MiniatureProps extends PropsLocale<typeof NS> {
  readonly artifact: string
  readonly preview: ThumbnailPreview & { readonly kind: 'html' }
  readonly slots: LoadSlots
  readonly hub: FrameHub
  /** Resolved application theme, which a page miniature follows. */
  readonly theme: FrameTheme
}

/**
 * Wait for a loading slot, then render the board in a read-only frame at its full size scaled into the thumbnail. The
 * slot is released when the document loads, when the frame stops, or when the miniature unmounts; the frame stays
 * hidden until its document loads.
 */
function Miniature({ artifact, preview, slots, hub, theme, t }: MiniatureProps) {
  const [state, setState] = useState<'waiting' | 'loading' | 'loaded' | 'stopped'>('waiting')
  const release = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    const done = slots.request(() => { setState('loading') })
    release.current = done
    return done
  }, [slots])

  if (state === 'waiting' || state === 'stopped') return null
  const { board, files } = preview
  return (
    <div className={css.thumbFrame} data-loaded={state === 'loaded' || undefined} style={{
      width: board.width, height: board.height, transform: `translate(-50%, -50%) scale(${String(thumbnailScale(board))})`,
    }}>
      <ArtifactFrame artifact={artifact} board={board} files={files} hub={hub} inert theme={theme} t={t} access={{
        mode: 'read-only',
        onLoaded: () => { release.current?.(); setState('loaded') },
        onStopped: () => { release.current?.(); setState('stopped') },
      }} />
    </div>
  )
}
