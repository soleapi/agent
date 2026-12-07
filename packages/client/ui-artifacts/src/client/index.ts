/** Browser entry of the artifact panel, the artifact tool cards, and the Artifacts library page. */
import type { Context } from '@deepseek-ai/cordis'
import { registerArtifactsUi } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the artifacts Client contribution.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: Context): void {
  registerArtifactsUi(ctx)
}
