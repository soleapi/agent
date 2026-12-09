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
   * replays a published page; more cursors, not a faster pace, end the drawing in `buildFinishSeconds`.
   */
  buildSpeed: Volatile<number>
  /** Largest factor the build animation's pace rises to while more than `buildLagSeconds` of drawing wait. */
  buildCatchUpLimit: Volatile<number>
  /** Seconds of drawing waiting beyond which the build animation speeds up. */
  buildLagSeconds: Volatile<number>
  /**
   * Animation seconds after units arrive on a board by which its drawing should end. Each role gets as many cursors of
   * the normal pace as its waiting work needs to end by then, up to `buildCursorLimit`; a role with less work ends
   * sooner. A call's page arrives as the agent finishes writing it, so its drawing ends about this long after the call,
   * and a replay takes about this long. Fifteen, about 11 seconds at the default `buildSpeed`, ends a page soon after
   * the reply while each part is still drawn at the normal pace.
   */
  buildFinishSeconds: Volatile<number>
  /**
   * Most cursors of one role, such as Copy, drawing one board: its lead and its helpers; 1 keeps one cursor per role.
   * Six let one role draw 90 animation seconds of work in the default `buildFinishSeconds`, about the copy of a long
   * text-heavy landing page, while a section's cursor labels stay readable; past it the drawing runs late, and the pace
   * catches up as `buildLagSeconds` describes.
   */
  buildCursorLimit: Volatile<number>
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
