/**
 * The one registry plugins install from, SoleAPI's reviewed plugin registry, and the public registries the GUI still
 * compares for reading plugin details from npm file CDNs. This module runs in the browser too, through the package's
 * `./registry` entry.
 * @module @deepseek-ai/dsh-plugin-manager/registry
 */

/** npm's own registry, one of the two public registries the GUI compares to choose an npm file CDN for plugin details. */
export const OFFICIAL_NPM_REGISTRY = 'https://registry.npmjs.org/'

/** Public npmmirror URL, the other registry that comparison asks. */
export const NPMMIRROR_REGISTRY = 'https://registry.npmmirror.com/'

/** The SoleAPI origin plugins install from when `DSH_SOLEAPI_ORIGIN` names none; the market's fixed index uses the same one. */
export const DEFAULT_SOLEAPI_ORIGIN = 'https://soleapi.com'

/** The path of SoleAPI's npm-compatible registry, which serves only plugins SoleAPI reviewed. */
const PLUGIN_REGISTRY_PATH = '/api/public/plugins/npm/'

/**
 * Parse a registry URL into the form pnpm compares registries in: lower-case host, trailing slash.
 * @param url - the registry as configured or requested.
 * @returns the normalized URL.
 * @throws {Error} for anything but an http(s) URL.
 */
export function normalizeRegistry(url: string): string {
  let parsed: URL | undefined
  try { parsed = new URL(url) }
  catch (_invalidUrl) { /* `parsed` stays undefined and the check below throws the registry error */ }
  if (parsed === undefined || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error(`a registry must be an http(s) URL: ${url}`)
  }
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
  return parsed.href
}

/**
 * The registry every plugin installation, version listing, and removal uses. No caller chooses another: installing
 * only what SoleAPI reviewed is a security invariant, and `DSH_SOLEAPI_ORIGIN` exists for SoleAPI's own staging hosts.
 * @param origin - the SoleAPI origin, such as `process.env.DSH_SOLEAPI_ORIGIN`; empty or absent means {@link DEFAULT_SOLEAPI_ORIGIN}.
 * @returns the registry URL in pnpm's comparison form.
 * @throws {Error} when the origin is not an http(s) URL.
 */
export function pluginRegistry(origin?: string): string {
  const base = origin === undefined || origin.trim() === '' ? DEFAULT_SOLEAPI_ORIGIN : origin.trim()
  return normalizeRegistry(base.replace(/\/+$/, '') + PLUGIN_REGISTRY_PATH)
}
