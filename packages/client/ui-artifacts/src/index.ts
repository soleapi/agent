/** Host Loader entry declaring the library page and board limits; the artifact panel and library belong to the Client. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ArtifactsUiConfig } from './types.ts'

/** Library page and board limits; the browser receives them through its synced Config. */
export type Config = ArtifactsUiConfig

/** Library page and board limits synced to the browser. */
export const Config = z.object({
  thumbnailLoads: z.natural().max(16).default(4).volatile(),
  liveThumbnails: z.natural().max(32).default(12).volatile(),
  pageHeightLimit: z.natural().min(1000).max(100_000).default(20_000).volatile(),
})

/**
 * Register the browser plugin without Host behavior; the Loader validates the entry's Config, and the browser face
 * receives its volatile fields.
 * @param _ctx - Host context; unused.
 * @param _config - validated Config; unused on the Host.
 */
export function apply(_ctx: Context, _config: Config): void {}
