/** Brand-neutral spinning ring for the running Chat status. */
import css from './ChatView.module.css'

/**
 * Render the decorative running icon; CSS owns the rotation and holds it still under reduced motion.
 * @returns the ring, coloured by the running status text.
 */
export function RunningSpinner() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <svg className={css.runningSpinner} width="100%" height="100%" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity={0.25} strokeWidth={1.5} />
        <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
      </svg>
    </span>
  )
}
