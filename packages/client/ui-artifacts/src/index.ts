/** Host Loader entry declaring the library page and board limits; the artifact panel and library belong to the Client. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ArtifactsUiConfig } from './types.ts'

/** Library page and board limits and build animation settings; the browser receives them through its synced Config. */
export type Config = ArtifactsUiConfig

/** Library page and board limits and build animation settings, synced to the browser. */
export const Config = z.object({
  thumbnailLoads: z.natural().max(16).default(4).volatile(),
  liveThumbnails: z.natural().max(32).default(12).volatile(),
  pageHeightLimit: z.natural().min(1000).max(100_000).default(20_000).volatile(),
  buildUpdateInterval: z.natural().min(16).max(2000).default(150).volatile(),
  buildUnitLimit: z.natural().min(20).max(2000).default(400).volatile(),
  buildSpeed: z.number().step(0.01).min(0.25).max(4).default(1.4).volatile(),
  buildCatchUpLimit: z.number().step(0.01).min(1).max(10).default(1.5).volatile(),
  buildLagSeconds: z.number().step(0.01).min(0.5).max(600).default(60).volatile(),
  buildFinishSeconds: z.number().step(0.01).min(1).max(600).default(15).volatile(),
  buildCursorLimit: z.natural().min(1).max(12).default(6).volatile(),
  buildSettleMs: z.natural().min(50).max(5000).default(400).volatile(),
  buildHoldLimitMs: z.natural().min(100).max(10_000).default(2000).volatile(),
  buildLinkWaitMs: z.natural().min(1000).max(600_000).default(120_000).volatile(),
})

/**
 * Register the browser plugin without Host behavior; the Loader validates the entry's Config, and the browser face
 * receives its volatile fields.
 * @param _ctx - Host context; unused.
 * @param _config - validated Config; unused on the Host.
 */
export function apply(_ctx: Context, _config: Config): void {}
