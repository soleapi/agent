/** Resolve the Desktop update channel and its GitHub Releases feed. */

import { valid } from 'semver'

/** Repository whose releases serve the update feed when `SOLEAPI_AGENT_RELEASE_REPOSITORY` is unset. */
const DEFAULT_RELEASE_REPOSITORY = 'soleapi/agent'

const UPDATE_TARGETS = new Set(['mac-arm64', 'mac-x64', 'win-x64', 'win-arm64'])

/**
 * Resolve the channel embedded in the installer; omitted local settings retain nightly.
 * @param {NodeJS.ProcessEnv} env Packaging settings.
 * @returns {'nightly' | 'stable'} Validated channel.
 */
export function resolveDesktopUpdateChannel(env) {
  const channel = env.DSH_DESKTOP_UPDATE_CHANNEL || 'nightly'
  if (channel !== 'nightly' && channel !== 'stable') throw new Error('desktop auto-update: invalid update channel')
  return channel
}

/**
 * Resolve one supported platform and architecture to its update directory.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {'mac-arm64' | 'mac-x64' | 'win-x64' | 'win-arm64'} Update target directory.
 */
export function resolveDesktopAutoUpdateTarget(platform, arch) {
  const os = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : platform
  const target = `${os}-${arch}`
  if (!UPDATE_TARGETS.has(target)) {
    throw new Error(`desktop auto-update: unsupported target ${target}`)
  }
  return target
}

/**
 * Return the electron-builder channel metadata filename for an application version.
 * @param {string} version - Desktop semantic version.
 * @param {NodeJS.Platform} platform - Target platform.
 * @param {'nightly' | 'stable'} channel - Selected channel; omitted means nightly.
 * @returns {string} Channel metadata filename emitted for the target.
 */
export function desktopUpdateMetadataFilename(version, platform, channel = 'nightly') {
  if (valid(version) === null) {
    throw new Error(`desktop auto-update: invalid Desktop version ${JSON.stringify(version)}`)
  }
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new Error(`desktop auto-update: unsupported metadata platform ${platform}`)
  }
  resolveDesktopUpdateChannel({ DSH_DESKTOP_UPDATE_CHANNEL: channel })
  return `${channel}${platform === 'darwin' ? '-mac' : ''}.yml`
}

/**
 * Resolve the GitHub Releases feed for one release target: `<repository>/releases/download/agent-<channel>-<target>/`.
 * @param {NodeJS.ProcessEnv} env - Packaging environment; `SOLEAPI_AGENT_RELEASE_REPOSITORY` overrides `soleapi/agent`.
 * @param {NodeJS.Platform} platform - Target Node.js platform.
 * @param {string} arch - Target Node.js architecture.
 * @returns {{ channel: 'nightly' | 'stable', target: 'mac-arm64' | 'mac-x64' | 'win-x64' | 'win-arm64', origin: string, publicUrl: string, keyPrefix: string }} Resolved updater configuration.
 * @throws {Error} When the repository is neither `soleapi/agent` nor an `owner/soleapi-agent` fork.
 */
export function resolveDesktopAutoUpdateConfig(env, platform, arch) {
  const channel = resolveDesktopUpdateChannel(env)
  const target = resolveDesktopAutoUpdateTarget(platform, arch)
  const repository = env.SOLEAPI_AGENT_RELEASE_REPOSITORY ?? DEFAULT_RELEASE_REPOSITORY
  if (repository !== DEFAULT_RELEASE_REPOSITORY && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/soleapi-agent$/u.test(repository)) {
    throw new Error('soleapi-agent packaging: use soleapi/agent or a GitHub repository in owner/soleapi-agent form')
  }
  const origin = 'https://github.com'
  const keyPrefix = `${repository}/releases/download/agent-${channel}-${target}`
  return { channel, target, origin, keyPrefix, publicUrl: `${origin}/${keyPrefix}/` }
}
