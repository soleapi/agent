/** Resolve the Desktop update channel and its GitHub Releases feed. */

/** Directory name of one supported Desktop release target. */
export type DesktopAutoUpdateTarget = 'mac-arm64' | 'mac-x64' | 'win-x64' | 'win-arm64'

/** Public updater URL for one release target. */
export interface DesktopAutoUpdateConfig {
  readonly channel: 'nightly' | 'stable'
  readonly target: DesktopAutoUpdateTarget
  readonly origin: string
  readonly publicUrl: string
  readonly keyPrefix: string
}

/**
 * Resolve one supported platform and architecture to its update directory.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Update target directory.
 */
export function resolveDesktopAutoUpdateTarget(
  platform: NodeJS.Platform,
  arch: string,
): DesktopAutoUpdateTarget

/**
 * Return the electron-builder channel metadata filename for an application version.
 * @param version - Desktop semantic version.
 * @param platform - Target platform.
 * @param channel - Selected channel; omitted means nightly.
 * @returns Channel metadata filename emitted for the target.
 */
export function desktopUpdateMetadataFilename(
  version: string,
  platform: NodeJS.Platform,
  channel?: 'nightly' | 'stable',
): string

/**
 * Resolve the GitHub Releases feed for one release target.
 * @param env - Packaging environment; `SOLEAPI_AGENT_RELEASE_REPOSITORY` overrides `soleapi/agent`.
 * @param platform - Target Node.js platform.
 * @param arch - Target Node.js architecture.
 * @returns Resolved updater configuration.
 * @throws When the repository is neither `soleapi/agent` nor an `owner/soleapi-agent` fork.
 */
export function resolveDesktopAutoUpdateConfig(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
): DesktopAutoUpdateConfig

/**
 * Resolve the packaged update channel, defaulting omitted local settings to nightly.
 * @param env Packaging settings.
 * @returns Validated channel.
 */
export function resolveDesktopUpdateChannel(env: NodeJS.ProcessEnv): 'nightly' | 'stable'
