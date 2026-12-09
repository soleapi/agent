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
  /**
   * Animation seconds per real second of the build animation. It keeps this pace after its calls end and while it
   * replays a published page, so the drawing may finish well after the agent.
   */
  buildSpeed: Volatile<number>
  /** Largest factor the build animation's pace rises to while more than `buildLagSeconds` of drawing wait. */
  buildCatchUpLimit: Volatile<number>
  /** Seconds of drawing waiting beyond which the build animation speeds up. */
  buildLagSeconds: Volatile<number>
  /**
   * Quiet time after a page's last change before its units are planned, in milliseconds; a live call's page starts
   * settling once the call is written.
   */
  buildSettleMs: Volatile<number>
  /**
   * Longest a page waits for its first unit report before its units are planned, in milliseconds; a replayed page
   * stays hidden meanwhile.
   */
  buildHoldLimitMs: Volatile<number>
  /**
   * Longest a written call's page waits for files it links that the artifact does not have yet, such as a stylesheet a
   * later call writes, in milliseconds; the end of the turn also ends the wait, and the page is then drawn without them.
   */
  buildLinkWaitMs: Volatile<number>
}
