/** Artifacts Client configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Library page and board limits; the browser receives them through its synced Config. */
export interface ArtifactsUiConfig {
  /**
   * Most library thumbnails of pages that load their live miniature at once; the rest wait for a free slot. 0 keeps
   * every page thumbnail on its placeholder tile, so no page runs in the library.
   */
  thumbnailLoads: Volatile<number>
  /**
   * Most library thumbnails of pages that show their live miniature at once, loaded or loading; cards in view take
   * slots before cards outside it, the cards nearest the view get the free slots, and the rest keep their placeholder
   * tile. 0 keeps every page thumbnail on its placeholder.
   */
  liveThumbnails: Volatile<number>
  /**
   * Tallest an html or markdown board grows to on the canvas so its whole page shows, in CSS pixels; a longer page
   * scrolls inside the board at this height.
   */
  pageHeightLimit: Volatile<number>
  /** Shortest time between two updates of a draft board's page while its call streams, in milliseconds. */
  buildUpdateInterval: Volatile<number>
  /** Most build units of one board; smaller units past it are drawn with the unit they are inside. */
  buildUnitLimit: Volatile<number>
  /** Animation seconds per real second of the build animation at its normal pace. */
  buildSpeed: Volatile<number>
  /** Largest factor the build animation's pace rises to while it catches up with a streaming call. */
  buildCatchUpLimit: Volatile<number>
  /** Seconds of drawing waiting beyond which the build animation speeds up. */
  buildLagSeconds: Volatile<number>
  /** Seconds within which the build animation finishes once its call completes. */
  buildFinishSeconds: Volatile<number>
  /** Seconds a replay of a published page's build lasts at most. */
  buildReplaySeconds: Volatile<number>
  /** Quiet time after a replayed page's last change before its replay starts, in milliseconds. */
  buildSettleMs: Volatile<number>
  /** Longest a replayed page stays hidden without showing any unit, in milliseconds. */
  buildHoldLimitMs: Volatile<number>
}
