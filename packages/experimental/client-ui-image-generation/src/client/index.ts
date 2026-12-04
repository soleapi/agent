/** Browser entry of the image gallery page, its sidebar entry, and the `generate_image` transcript card. */
import type { Context } from '@deepseek-ai/cordis'
import imageRemote from '@deepseek-ai/dsh-image-generation/remote'
import { mountImageGeneration } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Activate the image generation Client contribution.
 * @param ctx - Client runtime.
 * @returns complete UI and Remote disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return await mountImageGeneration(ctx, imageRemote)
}
