/**
 * Asking SoleAPI's plugin registry whether a package name is a plugin it reviewed. The registry answers a reviewed,
 * listed plugin with its package document, and redirects every other name to a public registry so that plugin
 * dependencies install; a redirect therefore means "not a reviewed plugin", and the request never follows one.
 * @module @deepseek-ai/dsh-plugin-manager/reviewed
 */
import semver from 'semver'

/** The parts of a package document the manager reads: versions with their manifests, publication times, and dist-tags. */
export interface Packument {
  readonly 'dist-tags': Readonly<Record<string, string>>
  readonly versions: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  readonly time: Readonly<Record<string, string>>
}

/** Why a name cannot be installed as a plugin. */
export type ReviewRefusal = 'not-reviewed' | 'not-found' | 'network' | 'unknown'

/** The registry's answer for one name. */
export type ReviewedPackage =
  | { readonly status: 'reviewed'; readonly packument: Packument }
  | { readonly status: 'refused'; readonly problem: ReviewRefusal; readonly reason: string }

/** Bounds of one registry request. */
export interface ReviewOptions {
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}

/** A JSON object, or undefined for anything else. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** The string-valued entries of a JSON object. */
function stringsOf(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(recordOf(value) ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

/**
 * Read a reviewed plugin's package document from the plugin registry without following redirects.
 * @param registry - the plugin registry, as {@link pluginRegistry} returns it.
 * @param name - the package name.
 * @param options - the request's deadline and cancellation.
 * @returns the package document; or `not-reviewed` for a name the registry redirects, `not-found` for one it does not
 * offer now (an unlisted or withdrawn plugin), `network` when it cannot be reached in time, `unknown` for any other answer.
 */
export async function readReviewedPackage(registry: string, name: string, options: ReviewOptions): Promise<ReviewedPackage> {
  const url = registry + name.replace('/', '%2f')
  let response: Response
  try {
    response = await fetch(url, {
      redirect: 'manual', headers: { accept: 'application/json' },
      signal: AbortSignal.any([AbortSignal.timeout(options.timeoutMs), ...options.signal === undefined ? [] : [options.signal]]),
    })
  } catch (error) {
    return { status: 'refused', problem: 'network', reason: `${url}: ${String(error)}` }
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    return { status: 'refused', problem: 'not-reviewed', reason: `${name} is not a plugin reviewed on SoleAPI` }
  }
  if (response.status === 404) {
    await response.body?.cancel()
    return { status: 'refused', problem: 'not-found', reason: `SoleAPI does not offer ${name} now` }
  }
  if (!response.ok) {
    await response.body?.cancel()
    return { status: 'refused', problem: response.status >= 500 ? 'network' : 'unknown', reason: `${url} answered HTTP ${String(response.status)}` }
  }
  let document: unknown
  try { document = await response.json() }
  catch (error) {
    return { status: 'refused', problem: 'unknown', reason: `${url} answered an unreadable package document: ${String(error)}` }
  }
  const fields = recordOf(document)
  const versions = Object.fromEntries(Object.entries(recordOf(fields?.versions) ?? {})
    .flatMap(([version, manifest]) => { const record = recordOf(manifest); return record === undefined ? [] : [[version, record]] }))
  return { status: 'reviewed', packument: { 'dist-tags': stringsOf(fields?.['dist-tags']), versions, time: stringsOf(fields?.time) } }
}

/**
 * The version a request names in a package document: the `latest` tag when none is named, a tag's version, an exact
 * version, or the highest version a range accepts.
 * @param packument - the package document.
 * @param requested - the version, tag, or range after `@`, when the spec names one.
 * @returns the version, or undefined when the document holds none the request names.
 */
export function selectVersion(packument: Packument, requested: string | undefined): string | undefined {
  const versions = Object.keys(packument.versions)
  const tagged = packument['dist-tags'][requested ?? 'latest']
  if (tagged !== undefined) return versions.includes(tagged) ? tagged : undefined
  if (requested === undefined || semver.validRange(requested) === null) return undefined
  return semver.maxSatisfying(versions, requested) ?? undefined
}
