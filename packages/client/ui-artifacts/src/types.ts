/** Artifacts Client configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Library page limits; the browser receives them through its synced Config. */
export interface ArtifactsUiConfig {
  /**
   * Most library thumbnails of pages that load their live miniature at once; the rest wait for a free slot. 0 keeps
   * every page thumbnail on its text placeholder, so no page runs in the library.
   */
  thumbnailLoads: Volatile<number>
  /**
   * Most library thumbnails of pages that show their live miniature at once, loaded or loading; the cards nearest the
   * view get the free slots and the rest keep their text placeholder. 0 keeps every page thumbnail on its placeholder.
   */
  liveThumbnails: Volatile<number>
}
