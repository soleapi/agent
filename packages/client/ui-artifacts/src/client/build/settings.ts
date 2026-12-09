/** Settings of the build animation: the synced Config fields, the cursor palette, and the minimum unit size. */
import type { BuildPalette, BuildTiming } from './scheduler.ts'

/** The build animation's Config values, each the Config default while the Host sends none. */
export interface BuildSettings extends BuildTiming {
  /** Shortest time between two updates of a draft board's page, in milliseconds. */
  readonly updateInterval: number
  /** Most units of one board. */
  readonly unitLimit: number
  /**
   * Quiet time after a page's last change before its units are planned, in milliseconds; a live call's page starts
   * settling once the call is written.
   */
  readonly settleMs: number
  /**
   * Longest a page waits for its first unit report before its units are planned, in milliseconds; a replayed page
   * stays hidden meanwhile.
   */
  readonly holdLimitMs: number
  /**
   * Longest a written call's page waits for files it links that the artifact does not have yet, such as a stylesheet a
   * later call writes, in milliseconds; the end of the turn also ends the wait.
   */
  readonly linkWaitMs: number
}

/** Values while the Host sends no Config; the Config defaults. */
export const ABSENT_BUILD_SETTINGS: BuildSettings = {
  updateInterval: 150, unitLimit: 400, speed: 1.4, catchUpLimit: 1.5, lagSeconds: 60, finishSeconds: 15, cursorLimit: 6,
  settleMs: 400, holdLimitMs: 2000, linkWaitMs: 120_000,
}

/**
 * Eight distinct cursor hues, in the order cursors take them: blue, orange, green, pink, cyan, violet, amber, and red.
 * Each is legible as the background of white label text and as a dashed line over light and dark pages.
 */
export const BUILD_PALETTE: BuildPalette = ['#2563eb', '#ea580c', '#059669', '#db2777', '#0891b2', '#7c3aed', '#a16207', '#dc2626']

/** Elements smaller than this on both axes, in CSS pixels, are no build units: they are too small to draw a box for. */
export const MIN_UNIT_SIZE = 6

/** The synced Config fields of the build animation; the plugin's `SyncedConfig` has them. */
export type BuildConfig = Readonly<Record<
  'buildUpdateInterval' | 'buildUnitLimit' | 'buildSpeed' | 'buildCatchUpLimit' | 'buildLagSeconds' | 'buildFinishSeconds'
  | 'buildCursorLimit' | 'buildSettleMs' | 'buildHoldLimitMs' | 'buildLinkWaitMs',
  { readonly get: () => number | undefined }
>>

/**
 * Read the build animation's Config values now.
 * @param config - the plugin's synced Config.
 * @returns each value, or its default while the Host sends none.
 */
export function buildSettings(config: BuildConfig): BuildSettings {
  const absent = ABSENT_BUILD_SETTINGS
  return {
    updateInterval: config.buildUpdateInterval.get() ?? absent.updateInterval,
    unitLimit: config.buildUnitLimit.get() ?? absent.unitLimit,
    speed: config.buildSpeed.get() ?? absent.speed,
    catchUpLimit: config.buildCatchUpLimit.get() ?? absent.catchUpLimit,
    lagSeconds: config.buildLagSeconds.get() ?? absent.lagSeconds,
    finishSeconds: config.buildFinishSeconds.get() ?? absent.finishSeconds,
    cursorLimit: config.buildCursorLimit.get() ?? absent.cursorLimit,
    settleMs: config.buildSettleMs.get() ?? absent.settleMs,
    holdLimitMs: config.buildHoldLimitMs.get() ?? absent.holdLimitMs,
    linkWaitMs: config.buildLinkWaitMs.get() ?? absent.linkWaitMs,
  }
}
