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
}
