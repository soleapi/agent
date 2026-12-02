/**
 * What an installation request may install: a plugin SoleAPI reviewed, at an exact version from SoleAPI's plugin
 * registry, or an Official bundle the running installation offers. The plugin manager's Remote operations and the
 * `sole plugin` command both resolve requests here, so neither can install from another source.
 * @module @deepseek-ai/dsh-plugin-manager/install-target
 */
import { OFFICIAL_ON_DEMAND_CATALOG } from '@deepseek-ai/dsh-official-bundles'
import { InvalidInstallSpecError, parseInstallSpec } from './install-spec.ts'
import { officialBundleInstallTarget } from './official-install-target.ts'
import { readReviewedPackage, selectVersion, type Packument, type ReviewRefusal } from './reviewed.ts'

/** One resolved installation: the package, its exact version, and the spec pnpm adds. */
export interface InstallTarget {
  readonly name: string
  readonly version: string
  /** `name@version`, or a same-checkout `link:` for an Official bundle of a source installation. */
  readonly spec: string
  /** The reviewed package document, absent for an Official bundle. */
  readonly packument?: Packument
}

/** Why a request installs nothing: `invalid-spec` for anything but a package name with an optional version. */
export type InstallTargetRefusal = { readonly problem: 'invalid-spec' | ReviewRefusal; readonly reason: string }

/** Where a resolution reads from. */
export interface InstallTargetOptions {
  /** The plugin registry. */
  readonly registry: string
  /** The running installation's DSH package.json, which decides Official install targets. */
  readonly installAnchor: string
  /** The running DSH version Official bundles follow. */
  readonly runtimeVersion: string
  /** Bound on the registry request, in milliseconds. */
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}

/**
 * Resolve an installation request. An Official catalog entry is matched by its offered spec or by its package name,
 * with no version or its offered one. Any other request must be a package name, optionally followed by a version, tag,
 * or range, that SoleAPI's plugin registry serves as a reviewed plugin; it resolves to one exact version there.
 * Git URLs, tarballs, local paths, and protocol aliases are refused.
 * @param request - the spec as the person or model gave it.
 * @param options - the registry, installation, and request bounds.
 * @returns the target, or why nothing installs.
 * @throws when the running installation cannot offer an Official bundle it lists (an incomplete source checkout).
 */
export async function resolveInstallTarget(
  request: string, options: InstallTargetOptions,
): Promise<{ readonly target: InstallTarget } | { readonly refused: InstallTargetRefusal }> {
  const spec = request.trim()
  const official = officialTarget(spec, options)
  if (official !== undefined) return { target: official }
  let parsed
  try { parsed = parseInstallSpec(spec) }
  catch (error) {
    /* v8 ignore next -- parseInstallSpec throws nothing but its own refusal */
    if (!(error instanceof InvalidInstallSpecError)) throw error
    return { refused: { problem: 'invalid-spec', reason: error.reason } }
  }
  if (parsed.kind !== 'registry' || parsed.range?.includes(':') === true) {
    return { refused: { problem: 'invalid-spec', reason: 'plugins install only by package name, from the plugins SoleAPI reviewed' } }
  }
  const answer = await readReviewedPackage(options.registry, parsed.name, options)
  if (answer.status === 'refused') return { refused: { problem: answer.problem, reason: answer.reason } }
  const version = selectVersion(answer.packument, parsed.range)
  if (version === undefined) {
    return { refused: { problem: 'not-found', reason: `SoleAPI offers no version of ${parsed.name} matching ${parsed.range ?? 'latest'}` } }
  }
  return { target: { name: parsed.name, version, spec: `${parsed.name}@${version}`, packument: answer.packument } }
}

/** The Official catalog entry a request names, at the version the running installation offers. */
function officialTarget(spec: string, options: InstallTargetOptions): InstallTarget | undefined {
  for (const entry of OFFICIAL_ON_DEMAND_CATALOG) {
    const name = entry.packageName
    // A source installation offers a `link:` spec that names no package, so every entry is compared with it.
    if (spec !== name && !spec.startsWith(`${name}@`) && !spec.startsWith('link:')) continue
    const offered = officialBundleInstallTarget(name, options.installAnchor, options.runtimeVersion)
    if (spec === name || spec === offered.spec || spec === `${name}@${offered.version}`) return { name, ...offered }
  }
  return undefined
}

/**
 * The pnpm arguments that add a target: its exact spec, saved exactly, from the plugin registry. A scoped target's
 * scope is pinned to the plugin registry too, because an `@scope:registry` line in the user's `.npmrc` would otherwise
 * take precedence over `--registry` and fetch another package under the reviewed name. The target itself is exempt
 * from pnpm's `minimumReleaseAge`, because SoleAPI reviewed that exact version; its dependencies are not.
 * @param target - the resolved target.
 * @param registry - the plugin registry.
 * @returns the arguments after the pnpm command.
 */
export function installArguments(target: InstallTarget, registry: string): string[] {
  const scope = /^(@[^/]+)\//.exec(target.name)?.[1]
  return [
    'add', target.spec, '--save-exact', `--registry=${registry}`,
    ...scope === undefined ? [] : [`--config.${scope}:registry=${registry}`],
    `--config.minimumReleaseAgeExclude=${target.name}`,
  ]
}
