/** Sidebar glyph of the image gallery entry. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render a framed-landscape glyph at the size the sidebar asks for, in the stroke style of the sidebar's other
 * outline icons; the sidebar owns the accessible label.
 * @param props - the sidebar's icon share: the requested edge.
 * @returns decorative gallery icon.
 */
export function GalleryIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      <circle cx="5.75" cy="6" r="1.25" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      <path d="M2.5 12L6.5 8.5L9 10.5L11 8.5L13.5 11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
