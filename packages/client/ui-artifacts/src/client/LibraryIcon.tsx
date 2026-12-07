/** Sidebar glyph of the Artifacts library entry. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render a window-with-code glyph at the size the sidebar asks for, in the stroke style of the sidebar's other
 * outline icons; the sidebar owns the accessible label.
 * @param props - the sidebar's icon share: the requested edge.
 * @returns decorative library icon.
 */
export function LibraryIcon({ size }: Pick<PropsRuntime<'sidebar.panellist'>, 'size'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      <path d="M2.5 5.5H13.5" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      <path d="M6.5 8L5 9.5L6.5 11M9.5 8L11 9.5L9.5 11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
