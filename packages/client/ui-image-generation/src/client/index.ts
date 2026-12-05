/** Browser entry of the image gallery page, its sidebar entry, and the `generate_image` transcript card. */
import type { Context } from '@deepseek-ai/cordis'
import { registerImageGenerationUi } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the image generation Client contribution.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: Context): void {
  registerImageGenerationUi(ctx)
}
