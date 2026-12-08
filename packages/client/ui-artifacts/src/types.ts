/** Artifacts Client configuration shared by the Host and Client faces; types only. */
import type { Volatile } from '@deepseek-ai/cordis'

/** Library page limits; the browser receives them through its synced Config. */
export interface ArtifactsUiConfig {
  /**
   * Most library thumbnails of pages that load their live miniature at once; the rest wait for a free slot. 0 keeps
   * every page thumbnail on its text placeholder, so no page runs in the library.
   */
  thumbnailLoads: Volatile<number>
}
