/** Browser entry of the artifact panel, the artifact tool cards, and the Artifacts library page. */
import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { ArtifactsUiConfig } from '../types.ts'
import { registerArtifactsUi } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the artifacts Client contribution.
 * @param ctx - Client Context with the declared `inject` services available.
 * @param config - Host-synced library and board limits.
 */
export function apply(ctx: Context, config: SyncedConfig<ArtifactsUiConfig>): void {
  registerArtifactsUi(ctx, config)
}
