/** Current-profile plugin and bundle management over shared sole plugin operations. */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { Context } from '@deepseek-ai/cordis'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import z from '@deepseek-ai/schemastery'
import semver from 'semver'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { TypertRemoteService, Remote, RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { detailImageResponse, NPM_FILE_SOURCES } from '@deepseek-ai/dsh-plugin-detail'
import type { NpmFileSource } from '@deepseek-ai/dsh-plugin-detail/types'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type {} from '@deepseek-ai/dsh-client-connection'
import { readBundleDocument, readBundleImage, type BundleDetailOptions } from './bundle-detail.ts'
import { pluginEntryId, readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import {
  readPluginMeta, readProfileManifest, resolveBundleDir, loadOverlayPatches, composeEntries,
  readProfilePatches, bundlePatchPaths,
  evaluatePluginCompatibility, readProfileCompatibility, readProfileVersionExemptions,
  setProfileVersionExemption, validatePluginVersionExemption, PROFILE_COMPATIBILITY_FILENAME,
  getDshRuntimeVersion, ResolutionRestartRequired,
  assertBundlePlatform, UnsupportedBundlePlatformError,
} from '@deepseek-ai/dsh-app-boot'
import { OPTIONAL_BUNDLES, OFFICIAL_ON_DEMAND_CATALOG, PROFILE_TEMPLATES, PROTECTED_PLUGINS } from '@deepseek-ai/dsh-official-bundles'
import type {} from '@deepseek-ai/dsh-hmr'
import type { ProfileContext, ProfileManifest, RuntimeResolution } from '@deepseek-ai/dsh-app-boot'
import type { PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'
import { bundleManifest, runProfilePnpm, saveManifest } from './operations.ts'
import { classifyInstallFailure } from './install-failure.ts'
import { officialBundleInstallTarget } from './official-install-target.ts'
import { dependencySpec, InvalidInstallSpecError, parseInstallSpec, type ParsedInstallSpec } from './install-spec.ts'
import { pluginRegistry } from './registry.ts'
import { installArguments, resolveInstallTarget, type InstallTargetRefusal } from './install-target.ts'
import { readReviewedPackage } from './reviewed.ts'
import { flatten, writePluginEnabled } from './patch.ts'
import { incompatiblePlugin, ManagementFailure } from './failure.ts'
import { PluginManagerError, readProfileState } from './error.ts'
import { installPluginReference } from './plugin-reference.ts'
import { approveBuilds, recordPendingBuilds } from './build-approval.ts'
import { newerVersions, versionFacts } from './versions.ts'
import type {
  BundleDetail, BundleInfo, BundleRowInfo, ChangeResult, InstallBundleOptions, ListBundlesOptions, ManagementError,
  PackageResult, PluginChange, PluginEntryId, PluginInfo, PluginInstallCancellation, PluginInstallProgress, PluginInstallRequestId,
  PluginSpecInspection, PluginUpdateResult, PluginUpdateStep, PluginVersion, PluginVersionList, UpdateBundleOptions,
  PluginOperation, PluginOperationId,
} from './types.ts'
export type * from './types.ts'
export { classifyInstallFailure, type InstallFailureFacts } from './install-failure.ts'
export { PluginManagerError, type PluginManagerErrorCode } from './error.ts'
export { InvalidInstallSpecError, parseInstallSpec, type ParsedInstallSpec } from './install-spec.ts'
export type { InstallTarget, InstallTargetRefusal } from './install-target.ts'

/** Bundles some shipped profile template selects. */
const TEMPLATE_BUNDLES: ReadonlySet<string> = new Set(Object.values(PROFILE_TEMPLATES).flatMap(template => template.bundles))

/** The pnpm executable and limits for diagnostics and plugin registry requests. Plugins install only from SoleAPI's plugin registry. */
export interface Config {
  /** The pnpm executable name or path; resolved through `PATH` like the `sole plugin` command. */
  pnpmCommand?: string
  /** Maximum retained package-operation diagnostic bytes. */
  outputBytes?: number
  /** Maximum time to wait for another process's profile package operation. */
  lockWaitMs?: number
  /** Bound on one plugin registry request: an inspection, a version listing, or the check before an installation, in milliseconds. */
  inspectTimeoutMs?: number
  /** Maximum time one captured package run may print nothing before the manager terminates it, in milliseconds. */
  idleTimeoutMs?: number
  /** How many of the newest versions above the installed one a version listing reads and returns. */
  versionListLimit?: number
  /** Largest bundle detail document, and largest locale file read for one, in bytes. */
  detailMaxBytes?: number
  /** Largest image served beside a bundle detail document, in bytes. */
  detailImageMaxBytes?: number
  /** Deadline of one npm file CDN request for an offered bundle's detail document. */
  detailFetchTimeoutMs?: number
  /** npm file CDNs that offered bundles are read from, in order; a read's `npmFileSources` moves the CDNs it names first. */
  detailNpmFileSources?: NpmFileSource[]
}

/** The Fetch route serving images beside bundle detail documents. */
const DETAIL_FILE_PATH = '/api/plugin-manager/detail-file'

/** The profile files an installation writes and a failed or cancelled one restores. */
const RESTORED_FILES = ['package.json', 'pnpm-lock.yaml'] as const

/** Preserve the exact observed diagnostic, including non-Error failures. */
function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error) }

/** An expected refusal keeps its code; anything else becomes an operation error carrying its exact diagnostic. */
function managementError(error: unknown): ManagementError {
  if (error instanceof UnsupportedBundlePlatformError) return { code: 'unsupported-platform', platforms: [...error.platforms] }
  if (!(error instanceof ManagementFailure)) return { code: 'operation-error', diagnostic: messageOf(error) }
  return { code: error.code, ...error.incompatible === undefined ? {} : { incompatible: error.incompatible } }
}

/** The caller stopped an installation; its files are restored before this is thrown. */
class InstallCancelledError extends Error {
  constructor() {
    super('Installation cancelled')
    this.name = 'InstallCancelledError'
  }
}

/** One installation the manager owns until its call settles. */
interface InstallControl {
  readonly abort: AbortController
  /** `applying` once pnpm has exited and the bundle is being selected and loaded, which cannot be stopped. */
  phase: 'installing' | 'applying'
  /** The active install's result, shared with clients recovering a lost response. */
  result: Promise<ChangeResult | null>
}

/** The fields of the sole installation's own manifest the manager reads. */
interface InstallationManifest {
  dependencies?: Record<string, string>
}

function refused(problem: Extract<PluginSpecInspection, { status: 'refused' }>['problem'], reason: string): PluginSpecInspection {
  return { status: 'refused', problem, reason }
}

/** The management refusal for an installation request nothing can install: SoleAPI's answer, or the request's form. */
function targetFailure(refusal: InstallTargetRefusal): Error {
  switch (refusal.problem) {
    case 'invalid-spec': return new ManagementFailure('invalid-spec')
    case 'not-reviewed':
    case 'not-found': return new ManagementFailure('not-reviewed')
    case 'network':
    case 'unknown': return new Error(refusal.reason)
    /* v8 ignore next -- InstallTargetRefusal['problem'] is a closed union */
    default: return assertNever(refusal.problem)
  }
}

/** An installed bundle an update can replace, with its installed version. */
interface UpdateTarget<B> {
  readonly bundle: B
  readonly installed: string
}

/**
 * Why an update cannot replace a listed bundle, or what it replaces.
 * @param bundle The listed bundle, or undefined for a name the inventory does not list.
 * @param name The package name, for the refusal.
 * @returns The bundle and its installed version; or the refusal's diagnostic.
 */
function updateRefusal<B extends Pick<BundleInfo, 'name' | 'installed' | 'availability' | 'official' | 'version' | 'source' | 'readOnlyReason'>>(
  bundle: B | undefined, name: string,
): UpdateTarget<B> | string {
  if (bundle === undefined || !bundle.installed || bundle.availability !== 'profile' || bundle.official || bundle.source === undefined) {
    return `${name} is not a third-party package installed in this profile`
  }
  // A management bundle cannot be removed, so it cannot be replaced either.
  if (bundle.readOnlyReason !== undefined) return `${bundle.name} carries plugin management and cannot be removed`
  const installed = bundle.version
  if (installed === undefined || semver.valid(installed) === null) return `${bundle.name} declares no semver version`
  const parsed = parsedForRegistry(bundle.source)
  // A protocol in the saved range, such as an `npm:` alias, names another package than the dependency.
  if (parsed.kind !== 'registry' || parsed.name !== bundle.name || parsed.range?.includes(':') === true) {
    return `${bundle.name} is not installed from a registry under its own name`
  }
  return { bundle, installed }
}

/** What applying the saved profile reports into a change result. */
type Reload = Pick<ChangeResult, 'warnings' | 'restartReason'>

/** The bundles a profile manifest selects. */
function bundleSelection(manifest: ProfileManifest): readonly string[] {
  return manifest.dsh?.profile?.bundles ?? []
}

/** The package name a local directory declares, or `undefined` without a readable manifest. */
function packageName(dir: string): string | undefined {
  try {
    return readProfileManifest('sole', dir).name
  } catch (_error) {
    // pnpm reports the unreadable directory itself.
    return undefined
  }
}

/** The spec's form; a form the parser refuses reads as a registry name that matches nothing installed. */
function parsedForRegistry(spec: string): ParsedInstallSpec {
  try {
    return parseInstallSpec(spec)
  } catch (error) {
    /* v8 ignore next -- parseInstallSpec throws nothing but its own refusal */
    if (!(error instanceof InvalidInstallSpecError)) throw error
    return { kind: 'registry', spec, name: spec }
  }
}

/** Only registry package names are retained before installation resolves its target. */
function installOperationTarget(spec: string): string | null {
  let parsed: ParsedInstallSpec
  try { parsed = parseInstallSpec(spec) }
  catch (_error) { return null /* Invalid specs remain private; installation owns their refusal. */ }
  return parsed.kind === 'registry' ? parsed.name : null
}

/** Exemption facts use canonical package identity, never the raw request or installed version. */
function exemptionOperationIdentity(packageVersion: string, runtimeVersion: string): Pick<PluginOperation, 'target' | 'version'> {
  try { validatePluginVersionExemption(packageVersion, runtimeVersion) }
  catch (_error) { return { target: null } /* The operation still owns validation failure reporting. */ }
  const separator = packageVersion.lastIndexOf('@')
  return { target: installOperationTarget(packageVersion.slice(0, separator)),
    version: diagnosticVersion(packageVersion.slice(separator + 1)) }
}

/** Unusable file metadata must not discard the rest of an operation record. */
function diagnosticVersion(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 128 ? value : undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Persistent management of the current profile's composition and packages. */
    pluginManager: PluginManager
  }
}

/** Manage profile files and apply their declared reload lifecycle. */
export class PluginManager extends TypertRemoteService {
  static inject = ['loader', 'profileContext']
  static Config: z<Config> = z.object({
    pnpmCommand: z.string().default('pnpm'),
    outputBytes: z.number().step(1).min(1).default(16384),
    lockWaitMs: z.number().step(1).min(0).default(120000),
    inspectTimeoutMs: z.number().step(1).min(1000).default(20000),
    idleTimeoutMs: z.number().step(1).min(1000).default(600000),
    versionListLimit: z.number().step(1).min(1).default(20),
    detailMaxBytes: z.natural().min(1).default(1024 * 1024),
    detailImageMaxBytes: z.natural().min(1).default(5 * 1024 * 1024),
    detailFetchTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(15000),
    detailNpmFileSources: z.array(z.union(NPM_FILE_SOURCES)).min(1).default([...NPM_FILE_SOURCES]),
  })
  /** Management bundles remain protected if their files become unreadable. */
  private readonly managementBundles = new Set<string>()
  private readonly ownerEntryId: string | undefined
  private readonly packageOperations = new Set<Promise<unknown>>()
  private readonly profile: ProfileContext
  private readonly outputBytes: number
  private readonly lockWaitMs: number
  private readonly inspectTimeoutMs: number
  private readonly idleTimeoutMs: number
  private readonly pnpmCommand: string
  private readonly versionListLimit: number
  /** SoleAPI's plugin registry, the only one installations, listings, and removals use. */
  private readonly registry: string
  private readonly ownerContext: Context
  private readonly abort = new AbortController()
  /** Installations by request id, from their call until it settles. */
  private readonly installs = new Map<PluginInstallRequestId, InstallControl>()
  private readonly detail: BundleDetailOptions
  /**
   * Display metadata by module specifier and resolution base, for the runtime resolution in {@link metasResolution}.
   * Every change and every newly published resolution clears it, so a reinstall that keeps the version is reread; a
   * diagnostic is never kept.
   */
  private readonly metas = new Map<string, PluginLocalizedMeta | undefined>()
  private metasResolution: RuntimeResolution | undefined

  constructor(ctx: Context, config: Config) {
    super(ctx, 'pluginManager')
    this.ownerEntryId = ctx.fiber.entry?.id
    this.ownerContext = ctx
    this.profile = ctx.profileContext
    for (const name of this.profile.startedBundles) this.protectsManager(name)
    this.outputBytes = (config as Required<Config>).outputBytes
    this.lockWaitMs = (config as Required<Config>).lockWaitMs
    this.inspectTimeoutMs = (config as Required<Config>).inspectTimeoutMs
    this.idleTimeoutMs = (config as Required<Config>).idleTimeoutMs
    this.pnpmCommand = (config as Required<Config>).pnpmCommand
    this.versionListLimit = (config as Required<Config>).versionListLimit
    this.registry = pluginRegistry(process.env.DSH_SOLEAPI_ORIGIN)
    const required = config as Required<Config>
    this.detail = {
      profile: this.profile, maxDocumentBytes: required.detailMaxBytes, maxImageBytes: required.detailImageMaxBytes,
      npmFileSources: required.detailNpmFileSources, timeoutMs: required.detailFetchTimeoutMs, lifetime: this.abort.signal,
    }
    ctx.effect(() => async () => {
      this.abort.abort()
      await Promise.allSettled([...this.packageOperations])
    }, 'plugin-manager: package cancellation')
    ctx.effect(() => installPluginReference(
      ctx,
      {
        listBundles: names => this.listBundles({ names }),
        readInventory: () => readPluginInventory(ctx, (specifier, parentURL) => this.metaOf(specifier, parentURL)),
        bundleDir: name => resolveBundleDir('dsh', name, this.profile.installAnchor, this.profile.dir),
        profile: this.profile,
      },
    ), 'plugin-manager: plugin references')
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => scope.connection.fetch.register({
        path: DETAIL_FILE_PATH, methods: ['GET'], requestBody: 'buffered', fetch: request => this.serveDetailFile(request),
      }), `plugin-manager: ${DETAIL_FILE_PATH}`)
    })
  }

  /**
   * Read a bundle's long description: the Markdown file its locale `meta.detail` names in `language`, otherwise its
   * README. An installed bundle is read from its directory without network access; an official bundle the installation
   * offers before it is installed is read from the npm file CDNs at its offered version. Nothing is cached.
   * @param name - the bundle's package name, as `listBundles()` lists it.
   * @param language - the display language, such as `zh-CN`; documents fall back through its prefixes to English.
   * @param options - `npmFileSources` names npm file CDNs to ask first for an offered bundle, in order, such as the one
   *   a Client measured as fastest; configured CDNs it omits follow, and CDNs that are not configured are not asked.
   * @returns the document with its origin and path, or `none`.
   * @throws {RemoteError} `plugin-manager/unknown-bundle`, `plugin-manager/invalid-language`, or
   *   `plugin-manager/detail-unavailable`.
   */
  @Remote
  async readBundleDetail(name: string, language: string, options?: { npmFileSources?: NpmFileSource[] }): Promise<BundleDetail> {
    return await readBundleDocument(await this.listedBundle(name), language, options?.npmFileSources ?? [], this.detail)
  }

  private async listedBundle(name: string): Promise<BundleInfo> {
    const [bundle] = await this.listBundles({ names: [name] })
    if (bundle === undefined) throw new RemoteError('plugin-manager/unknown-bundle', `No such bundle: ${name}`, { name })
    return bundle
  }

  /**
   * Answer `GET ${DETAIL_FILE_PATH}?bundle=<name>&document=<path>&path=<destination>[&sources=<cdn>,...]` with one image
   * beside a bundle document; `sources` names npm file CDNs to ask first for an offered bundle, as `readBundleDetail` does.
   */
  private async serveDetailFile(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams
    const [bundle, document, path] = [params.get('bundle'), params.get('document'), params.get('path')]
    // Images are read again on every request, so a reinstalled bundle shows its own.
    const cache = 'no-store'
    if (bundle === null || document === null || path === null) return detailImageResponse('invalid', cache)
    try {
      const image = await readBundleImage(await this.listedBundle(bundle), document, path, params.get('sources')?.split(',') ?? [], this.detail)
      return detailImageResponse(image, cache)
    } catch (error) {
      const failure = remoteErrorOf(error)
      if (failure?.code === 'plugin-manager/unknown-bundle') return detailImageResponse(undefined, cache)
      if (failure?.code === 'plugin-manager/detail-unavailable') return detailImageResponse(failure.details.reason, cache)
      throw error
    }
  }

  /** Read exact plugin-version exemptions saved in this profile.
   * @returns Accepted package-name@version keys with the runtime versions they may run on, and any
   * record or file problem the reader rejected, which the caller reports instead of failing.
   */
  @Remote
  listVersionExemptions(): { exemptions: Record<string, string[]>; warnings: string[] } {
    const { exemptions, warnings } = readProfileCompatibility(this.profile.dir)
    return { exemptions, warnings }
  }

  /** Grant or revoke one exact plugin/runtime exemption and reevaluate live plugins.
   * @param packageVersion Exact manifest package name followed by @ and its version; never an installation spec or alias.
   * @param runtimeVersion Exact current DSH version for grants; revocation may name a previous runtime.
   * @param enabled Whether to grant rather than revoke the exemption.
   * @param acceptRisk Required true for grants after the user accepts possible crashes and data loss.
   * @returns Saved and runtime outcomes. Startup-only profiles require restart.
   */
  @Remote
  setVersionExemption(packageVersion: string, runtimeVersion: string, enabled: boolean, acceptRisk?: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      await setProfileVersionExemption(this.profile.dir, packageVersion, runtimeVersion, enabled, acceptRisk === true)
      Object.assign(result, await this.reload())
    }), { stage: 'enable', target: packageVersion, enabled }, 'bundle', exemptionOperationIdentity(packageVersion, runtimeVersion))
  }

  /** Read current plugins, including why a row cannot be changed through the profile patch.
   * @returns Current runtime entries with persistent patch targets.
   * @throws {PluginManagerError} `PLUGIN_MANAGER_PROFILE_READ_FAILED` to in-process callers when the profile patches
   *   cannot be read; Remote callers receive `gateway/internal`.
   */
  @Remote
  async listPlugins(): Promise<PluginInfo[]> {
    const rows = readProfileState(() => flatten(composeEntries([readProfilePatches('sole', this.profile)])))
    const snapshot = await readPluginInventory(this.ctx, (specifier, parentURL) => this.metaOf(specifier, parentURL))
    return snapshot.entries.map((entry) => {
      const actual = [...this.ctx.loader.entries()].find(row => row.id === entry.entryId)
      const candidates = rows.filter(row => row.id === actual?.options.id)
      const candidate = candidates[0]
      if (PROTECTED_PLUGINS.has(entry.moduleName) || entry.entryId === this.ownerEntryId) {
        return { ...entry, readOnlyReason: 'management-required' as const }
      }
      if (candidate === undefined || candidates.length > 1 || candidate.name !== entry.moduleName
        || actual?.parent.tree.ctx.fiber.entry?.id !== 'include') {
        return { ...entry, readOnlyReason: 'unaddressable' as const }
      }
      return { ...entry, patchId: candidate.id }
    })
  }

  /** Read installed, installation-provided, and offline Official catalog bundles, plus selected non-bundle names.
   * A dependency without a bundle patch is listed, as a `not-bundle` problem, only while it is selected.
   * @param options - `names` limits the listing to those packages; absent, every bundle.
   * @returns Package versions, manifest descriptions, the installable spec of profile dependencies, rows, optional
   * display metadata, activation selections, whether the installation offers the bundle, and removal availability.
   * @throws {PluginManagerError} `PLUGIN_MANAGER_PROFILE_READ_FAILED` to in-process callers when a profile or
   *   installation manifest cannot be read; Remote callers receive `gateway/internal`.
   */
  @Remote
  listBundles(options?: ListBundlesOptions): Promise<BundleInfo[]> {
    // The profile reads throw synchronously; starting from a resolved promise reports that as a rejection.
    return Promise.resolve().then(() => this.listing(options?.names === undefined ? undefined : new Set(options.names)))
  }

  /** The `listBundles()` records, limited to `only` when given; each named record equals its full-listing record. */
  private listing(only?: ReadonlySet<string>): BundleInfo[] {
    return this.readBundles(only).map((bundle) => {
      const target = updateRefusal(bundle, bundle.name)
      return typeof target === 'string' ? bundle : { ...bundle, update: 'registry' as const }
    })
  }

  /**
   * Read display metadata through {@link metas}.
   * @param specifier - configured plugin module or bundle package name.
   * @param parentURL - resolution base of the Loader tree or bundle that names it.
   * @returns the display metadata or its diagnostic; undefined without `ctx.pluginPackages`, for a request that names
   *   no package, or when the package declares none.
   */
  private metaOf(specifier: string, parentURL: string): PluginLocalizedMeta | undefined {
    const packages = this.ctx.get('pluginPackages')
    if (packages === undefined) return undefined
    if (packages.resolution !== this.metasResolution) {
      this.metas.clear()
      this.metasResolution = packages.resolution
    }
    const key = JSON.stringify([specifier, parentURL])
    if (this.metas.has(key)) return this.metas.get(key)
    const meta = packages.metaOf(specifier, parentURL)
    if (meta?.error === undefined) this.metas.set(key, meta)
    return meta
  }

  /** The bundle inventory before update eligibility; each name is read independently of the others. */
  private readBundles(only?: ReadonlySet<string>): Omit<BundleInfo, 'update'>[] {
    const { manifest, exemptions, installation } = readProfileState(() => ({
      manifest: readProfileManifest('sole', this.profile.dir),
      exemptions: readProfileVersionExemptions(this.profile.dir),
      installation: JSON.parse(readFileSync(this.profile.installAnchor, 'utf8')) as InstallationManifest,
    }))
    const selected = bundleSelection(manifest)
    const recorded = manifest.dependencies ?? {}
    const dependencies = Object.keys(recorded)
    const catalog = new Map(OFFICIAL_ON_DEMAND_CATALOG.map(entry => [entry.packageName, entry]))
    const names = [...new Set([...selected, ...dependencies, ...Object.keys(installation.dependencies ?? {}), ...catalog.keys()])]
      .filter(name => only?.has(name) ?? true)
    const bundles: Omit<BundleInfo, 'update'>[] = []
    const runtimeVersion = getDshRuntimeVersion()
    for (const name of names) {
      const installed = dependencies.includes(name)
      const optional = OPTIONAL_BUNDLES.some(bundle => bundle === name)
      const enabled = selected.includes(name)
      const shipped = Object.hasOwn(installation.dependencies ?? {}, name)
      const offered = catalog.get(name)
      // A shipped bundle a template selects is official too: profiles created earlier can switch it on from the Official tab.
      const official = optional || offered !== undefined || (shipped && TEMPLATE_BUNDLES.has(name))
      let target: Pick<BundleInfo, 'installTarget'> = {}
      let targetError: ManagementError | undefined
      if (offered !== undefined) {
        try { target = { installTarget: officialBundleInstallTarget(name, this.profile.installAnchor, runtimeVersion) } }
        catch (error) { targetError = managementError(error) }
      }
      const catalogMeta = offered === undefined ? {} : { meta: offered.meta }
      if (offered !== undefined && !installed && !shipped) {
        let platformError: ManagementError | undefined
        try { assertBundlePlatform(offered.platforms, process.platform) }
        catch (error) { platformError = managementError(error) }
        const error = platformError ?? targetError ?? (enabled ? { code: 'not-bundle' as const } : undefined)
        bundles.push({ name, official, availability: 'missing', ...catalogMeta, ...target, enabled, installed, optional,
          ...platformError?.code === 'unsupported-platform' ? { listedByDefault: false } : {},
          removable: enabled, rows: [], overrides: [],
          ...error === undefined ? {} : { error } })
        continue
      }
      // Installation-owned copies remain protected even if a profile also declares their names.
      const owned = installed && !shipped
      const removable = owned || (enabled && !installed && !shipped)
      const sourceOf = (packageName?: string): { source?: string } =>
        owned ? { source: dependencySpec(name, recorded[name] as string, this.profile.dir, packageName) } : {}
      const readOnlyReason = this.protectsManager(name) ? 'management-required' as const : undefined
      let availability: BundleInfo['availability'] = 'missing'
      let version: string | undefined
      let listing: Pick<BundleInfo, 'listedByDefault'> = {}
      try {
        const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
        availability = shipped ? 'installation' : 'profile'
        if (info === undefined) {
          if (enabled || offered !== undefined) bundles.push({ name, official, availability, ...catalogMeta, ...target,
            ...sourceOf(), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : { readOnlyReason }), error: targetError ?? { code: 'not-bundle' }, rows: [], overrides: [] })
          continue
        }
        version = info.version
        const listedByDefault = info.dsh?.bundle?.listedByDefault
        // The launcher ignores this display field, so an invalid value is a metadata diagnostic, not a load error.
        const listingDiagnostic = listedByDefault === undefined || typeof listedByDefault === 'boolean'
          ? undefined
          : 'dsh.bundle.listedByDefault must be a boolean'
        if (typeof listedByDefault === 'boolean') listing = { listedByDefault }
        const compatibility = evaluatePluginCompatibility(info, exemptions)
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        const dir = resolveBundleDir('sole', name, this.profile.installAnchor, this.profile.dir)
        const [metaName, metaBase] = [info.name ?? name, pathToFileURL(join(dir, 'package.json')).href]
        const read: BundleInfo['meta'] = offered?.meta
          ?? (this.ctx.get('pluginPackages') === undefined ? readPluginMeta(metaName, metaBase) : this.metaOf(metaName, metaBase))
        const meta = listingDiagnostic === undefined
          ? read
          : { ...read, error: read?.error === undefined ? listingDiagnostic : `${read.error}; ${listingDiagnostic}` }
        let platformError: ManagementError | undefined
        try { assertBundlePlatform(info.dsh?.bundle?.platforms, process.platform) }
        catch (error) { platformError = managementError(error) }
        if (platformError?.code === 'unsupported-platform') listing = { listedByDefault: false }
        const error = platformError ?? targetError
        bundles.push({ name, official, availability, ...listing, ...target, ...(version === undefined ? {} : { version }),
          ...(info.description === undefined || info.description === '' ? {} : { description: info.description }),
          ...meta === undefined ? {} : { meta },
          ...sourceOf(info.name), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
          ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
          ...this.declaredRows(name, info),
          ...error === undefined ? {} : { error } })
      } catch (error) {
        if (enabled || installed || optional || offered !== undefined) {
          bundles.push({ name, official, availability, ...listing, ...catalogMeta, ...target, ...(version === undefined ? {} : { version }),
            ...sourceOf(), enabled, installed, optional, removable: removable && readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
            error: targetError ?? managementError(error), rows: [], overrides: [] })
        }
      }
    }
    return bundles
  }

  /** Read what a spec names before installing it: an Official bundle the installation offers, or a plugin SoleAPI reviewed.
   * @param spec A package name, optionally followed by `@` and a version, tag, or range.
   * @param signal Ends the registry request early.
   * @returns The exact version an installation of the spec installs, or why nothing would install.
   */
  @Remote
  async inspect(spec: string, signal?: AbortSignal): Promise<PluginSpecInspection> {
    const resolved = await this.resolveTarget(spec, signal)
    if ('refused' in resolved) return refused(resolved.refused.problem, resolved.refused.reason)
    const { name, version, packument } = resolved.target
    const manifest = readProfileManifest('sole', this.profile.dir)
    const installation = JSON.parse(readFileSync(this.profile.installAnchor, 'utf8')) as InstallationManifest
    const known = [
      ...bundleSelection(manifest), ...Object.keys(manifest.dependencies ?? {}), ...Object.keys(installation.dependencies ?? {}),
    ]
    if (known.includes(name)) return refused('already-installed', `${name} is already installed`)
    const published = packument?.versions[version]
    if (published !== undefined && !versionFacts(published, name, version).bundle) return refused('not-a-bundle', `${name} declares no dsh.bundle`)
    const description = published?.description
    return { status: 'accepted', name, version, ...typeof description === 'string' && description !== '' ? { description } : {} }
  }

  /** Read the versions SoleAPI offers newer than an installed plugin's version. Official bundles follow the DSH version and are not listed.
   * @param name Installed profile dependency name.
   * @param signal Ends the registry request early.
   * @returns At most `versionListLimit` newer versions, newest first, with their tags, deprecation, bundle declaration,
   * and DSH compatibility; or why no list could be read.
   */
  @Remote
  async listVersions(name: string, signal?: AbortSignal): Promise<PluginVersionList> {
    const target = updateRefusal(this.listing(new Set([name])).find(bundle => bundle.name === name), name)
    if (typeof target === 'string') return { status: 'refused', problem: 'not-updatable', reason: target }
    const answer = await readReviewedPackage(this.registry, name, {
      timeoutMs: this.inspectTimeoutMs, ...signal === undefined ? {} : { signal },
    })
    if (answer.status === 'refused') return { status: 'refused', problem: answer.problem, reason: answer.reason }
    const { packument } = answer
    const newer = newerVersions({ versions: Object.keys(packument.versions), time: packument.time, 'dist-tags': packument['dist-tags'] }, target.installed)
    const listed = newer.slice(0, this.versionListLimit)
    const exemptions = readProfileVersionExemptions(this.profile.dir)
    const versions: PluginVersion[] = []
    for (const published of listed) {
      const facts = versionFacts(packument.versions[published.version], name, published.version)
      let compatibility
      try { compatibility = evaluatePluginCompatibility(facts.manifest, exemptions) }
      catch (error) { return { status: 'refused', problem: 'unknown', reason: messageOf(error) } }
      versions.push({
        ...published, bundle: facts.bundle, ...facts.deprecated === undefined ? {} : { deprecated: facts.deprecated },
        ...compatibility === undefined || compatibility.exempted ? {} : { incompatible: incompatiblePlugin(compatibility) },
      })
    }
    return { status: 'listed', installed: target.installed, versions, omitted: newer.length - listed.length }
  }

  /**
   * Replace an installed plugin with a newer version SoleAPI offers. The target is checked first: SoleAPI must offer it,
   * it must declare a bundle and accept the running DSH version, or nothing changes. The target installation is undone,
   * profile files and modules included, before its bundle loads unless it installs `name` at `version`. With HMR the
   * installed version is removed, so its plugins stop, and the target is installed with the same selection; when that
   * installation fails or is cancelled, the removed version is installed again from SoleAPI, which fails when SoleAPI
   * no longer offers it. Without HMR the target is installed over the running version and the result reports the restart.
   * @param name Installed profile dependency name.
   * @param version Exact version newer than the installed one.
   * @param options The request id naming the progress and the target installation's logs and cancellation, and the
   * pending build scripts to allow, saved before anything is removed.
   * @returns The versions, the last step that ran with its result, and the reinstallation when one ran.
   */
  @Remote
  async updateBundle(name: string, version: string, options?: UpdateBundleOptions): Promise<PluginUpdateResult> {
    const requestId = options?.requestId
    const announce = (step: PluginUpdateStep): void => {
      if (requestId !== undefined) this.ownerContext.emit('plugin-manager/update-state', { requestId, step })
    }
    announce('checking')
    const target = updateRefusal(this.listing(new Set([name])).find(item => item.name === name), name)
    const from = typeof target === 'string' ? '' : target.installed
    const refusedBefore = (error: ManagementError): PluginUpdateResult => ({
      from, to: version, step: 'check',
      result: { changed: false, application: 'failed', stage: 'install', target: name, error },
    })
    if (typeof target === 'string') return refusedBefore({ code: 'invalid-spec', diagnostic: target })
    if (semver.valid(version) === null || !semver.gt(version, from)) {
      return refusedBefore({ code: 'invalid-spec', diagnostic: `${version} is not a version newer than the installed ${from}` })
    }
    const checked = await this.checkUpdate(name, version)
    if (checked !== undefined) return refusedBefore(checked)
    const { enabled } = target.bundle
    const approved = options?.approvedBuilds
    // The approval is saved before anything is removed: `pnpm remove` drops the undecided entries it would decide.
    const approve = async (): Promise<ManagementError | undefined> => {
      if (approved === undefined) return undefined
      try {
        await withFileLock(join(this.profile.dir, 'package.json'), async () => {
          // A manager disposed while the update was checked writes nothing.
          this.abort.signal.throwIfAborted()
          await approveBuilds(this.profile.dir, approved)
        }, { waitMs: this.lockWaitMs })
      }
      catch (error) { return managementError(error) }
      return undefined
    }
    // A lock timeout or disposal rejects instead of reporting; it reads as the failed step it is.
    const settled = (stage: ChangeResult['stage'], target: string, operation: Promise<ChangeResult>): Promise<ChangeResult> =>
      operation.catch((error: unknown) => ({ changed: false, application: 'failed', stage, target, error: managementError(error) }))
    const spec = `${name}@${version}`
    const installTarget = async (): Promise<ChangeResult> => {
      const result = await settled('install', spec, this.installBundle(spec, {
        enabled, ...requestId === undefined ? {} : { requestId },
      }))
      return approved === undefined ? result : { ...result, approvedBuilds: approved }
    }
    if (this.ownerContext.get('hmr') === undefined) {
      const refusal = await approve()
      if (refusal !== undefined) return refusedBefore(refusal)
      announce('installing')
      return { from, to: version, step: 'install', result: await installTarget() }
    }
    const refusal = await approve()
    if (refusal !== undefined) return refusedBefore(refusal)
    announce('removing')
    const removal = await settled('remove', name, this.removeBundle(name))
    if (removal.application === 'failed' || removal.application === 'cancelled') return { from, to: version, step: 'remove', result: removal }
    announce('installing')
    const result = await installTarget()
    if (result.application !== 'failed' && result.application !== 'cancelled') return { from, to: version, step: 'install', result }
    announce('restoring')
    // A target that installed but failed to start is still a dependency; it goes before the removed version returns.
    if (result.stage === 'enable') await settled('remove', name, this.removeBundle(name))
    // The reinstallation carries no request id, so cancelling the update cannot leave the package removed.
    const previous = `${name}@${from}`
    const restore = await settled('install', previous, this.installBundle(previous, { enabled }))
    return { from, to: version, step: 'install', result, restore }
  }

  /**
   * Check an update's target on SoleAPI's plugin registry before anything changes.
   * @param name The package name.
   * @param version The target version.
   * @returns Why the target cannot replace the bundle, or undefined when it can.
   */
  private async checkUpdate(name: string, version: string): Promise<ManagementError | undefined> {
    const answer = await readReviewedPackage(this.registry, name, { timeoutMs: this.inspectTimeoutMs, signal: this.abort.signal })
    if (answer.status === 'refused') {
      return answer.problem === 'network' || answer.problem === 'unknown'
        ? { code: 'operation-error', diagnostic: answer.reason }
        : { code: 'not-reviewed' }
    }
    const published = answer.packument.versions[version]
    if (published === undefined) return { code: 'not-reviewed' }
    const facts = versionFacts(published, name, version)
    if (!facts.bundle) return { code: 'not-bundle' }
    let compatibility
    try { compatibility = evaluatePluginCompatibility(facts.manifest, readProfileVersionExemptions(this.profile.dir)) }
    catch (error) { return { code: 'operation-error', diagnostic: messageOf(error) } }
    if (compatibility !== undefined && !compatibility.exempted) return { code: 'incompatible-version', incompatible: [incompatiblePlugin(compatibility)] }
    return undefined
  }

  /** Resolve an installation request against the Official catalog and SoleAPI's plugin registry. */
  private resolveTarget(spec: string, signal?: AbortSignal): ReturnType<typeof resolveInstallTarget> {
    return resolveInstallTarget(spec, {
      registry: this.registry, installAnchor: this.profile.installAnchor, runtimeVersion: getDshRuntimeVersion(),
      timeoutMs: this.inspectTimeoutMs, ...signal === undefined ? {} : { signal },
    })
  }

  /** Persist a plugin entry's desired enablement and apply it on live profiles.
   * @param id Loader entry identity returned by listPlugins.
   * @param enabled Whether the plugin should run.
   * @returns Saved and runtime outcomes, including higher-priority overrides.
   */
  @Remote
  setPluginEnabled(id: PluginEntryId, enabled: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      const row = (await this.listPlugins()).find(item => item.entryId === id)
      if (row === undefined) throw new ManagementFailure('unknown-plugin')
      if (row.readOnlyReason !== undefined) throw new ManagementFailure(row.readOnlyReason)
      await writePluginEnabled(this.profile, row.patchId, row.moduleName, enabled)
      Object.assign(result, await this.reload(enabled ? [row.patchId] : []))
      const current = (await this.listPlugins()).find(item => item.entryId === id)
      return current?.enabled !== enabled && this.ownerContext.get('hmr') !== undefined ? 'overridden' : undefined
    }), { stage: 'enable', target: id, enabled }, 'plugin')
  }

  /** Select or remove a bundle layer while retaining installed dependencies.
   * @param name Bundle package name.
   * @param enabled Whether the bundle contributes its patch layer.
   * @returns Persisted and runtime outcomes.
   */
  @Remote
  setBundleEnabled(name: string, enabled: boolean): Promise<ChangeResult> {
    return this.change(result => this.configure(async () => {
      await this.selectBundle(name, enabled)
      Object.assign(result, enabled ? await this.publishAndReload(this.bundleRows(name).map(row => row.id)) : await this.reload())
    }), { stage: 'enable', target: name, enabled }, 'bundle')
  }

  /**
   * Install a plugin SoleAPI reviewed, or an Official bundle the installation offers, using the same pnpm implementation
   * as sole plugin. The spec is a package name with an optional version, tag, or range; it resolves on SoleAPI's plugin
   * registry to one exact version, which pnpm installs from that registry and saves exactly. Git URLs, tarballs, local
   * paths, and names SoleAPI did not review are refused before pnpm runs. A run that fails, is cancelled, installs
   * another package or version, or adds a package without a bundle patch restores `package.json` and `pnpm-lock.yaml`
   * as they were; downloaded files can stay.
   * @param spec The package to install.
   * @param options Whether to activate the installed bundle (defaults to true), the request id a cancellation names, and
   * the pending build scripts to allow.
   * @returns Package-manager diagnostics and the observed activation outcome.
   */
  @Remote
  installBundle(spec: string, options?: InstallBundleOptions): Promise<ChangeResult> {
    return this.installPackage(spec, options, async (signal) => {
      const resolved = await this.resolveTarget(spec, signal)
      if ('refused' in resolved) throw targetFailure(resolved.refused)
      const { target } = resolved
      return { args: installArguments(target, this.registry), name: target.name, expected: { name: target.name, version: target.version } }
    })
  }

  /**
   * Install a bundle from a local package directory, for in-process callers that produced the directory themselves,
   * such as a plugin the person asked the agent to create. No Remote surface, tool, or command reaches this: what
   * people and models install goes through {@link installBundle}. Otherwise behaves as `installBundle`.
   * @param directory Absolute path of the package directory.
   * @param options As for `installBundle`.
   * @returns Package-manager diagnostics and the observed activation outcome.
   */
  installLocalBundle(directory: string, options?: InstallBundleOptions): Promise<ChangeResult> {
    return this.installPackage(directory, options, () => {
      if (!isAbsolute(directory)) throw new ManagementFailure('invalid-spec')
      const name = packageName(directory)
      return Promise.resolve({ args: ['add', directory], ...name === undefined ? {} : { name } })
    })
  }

  /**
   * Run one installation: plan it, run pnpm, check what it installed, and apply the bundle.
   * @param request The spec as requested, for the change record.
   * @param options Activation, request id, and build approvals.
   * @param plan Resolves the pnpm arguments, the package the run adds when known, and the package and version it must install.
   * @returns The change result.
   */
  private installPackage(
    request: string, options: InstallBundleOptions | undefined,
    plan: (signal: AbortSignal) => Promise<{ args: string[]; name?: string; expected?: { name: string; version: string } }>,
  ): Promise<ChangeResult> {
    const requestId = options?.requestId
    const control: InstallControl = { abort: new AbortController(), phase: 'installing', result: Promise.resolve(null) }
    const stopped = (): boolean => control.abort.signal.aborted || this.abort.signal.aborted
    if (requestId !== undefined) this.installs.set(requestId, control)
    const announce = (phase: PluginInstallProgress['phase']): void => {
      if (requestId !== undefined) this.ownerContext.emit('plugin-manager/install-state', { requestId, phase })
    }
    const result = this.change(async (result) => {
      if (stopped()) throw new InstallCancelledError()
      const planned = await plan(AbortSignal.any([this.abort.signal, control.abort.signal]))
      if (stopped()) throw new InstallCancelledError()
      const before = readProfileManifest('sole', this.profile.dir).dependencies ?? {}
      // With HMR, an installed package is removed before another version is installed, so its plugins stop first.
      if (this.ownerContext.get('hmr') !== undefined && planned.name !== undefined && Object.hasOwn(before, planned.name)) {
        throw new ManagementFailure('already-installed')
      }
      if (options?.approvedBuilds !== undefined) {
        await approveBuilds(this.profile.dir, options.approvedBuilds)
        result.approvedBuilds = options.approvedBuilds
      }
      const files = await this.readRestoredFiles()
      let name: string
      let version: string | undefined
      try {
        announce('installing')
        const run = await this.runPnpm(planned.args, control.abort.signal, requestId, planned.expected)
        result.packageResult = run
        if (stopped()) throw new InstallCancelledError()
        if (run.incompatible !== undefined) throw new ManagementFailure('incompatible-version', run.incompatible)
        // A run that installed another package, version, or no bundle where the caller expects one.
        if (run.unmet !== undefined) throw new ManagementFailure(run.unmet)
        // A terminated run reports no usable exit status, so neither its files nor its bundle are trusted, even when
        // pnpm trapped the signal and exited 0.
        if (run.exitCode !== 0 || run.timedOut === true) {
          // pnpm-workspace.yaml is not restored, so the names it left undecided, or reported as blocked, are offered for approval.
          try { result.pendingBuilds = await recordPendingBuilds(this.profile.dir, run.output) }
          catch (error) {
            this.ownerContext.logger.warn('Could not read pending build approvals after pnpm failed', error)
          }
          throw new Error(run.output)
        }
        const after = readProfileManifest('sole', this.profile.dir).dependencies ?? {}
        const installed = Object.keys(after).filter(name => before[name] !== after[name])
        // Without HMR a repeated installation can leave the saved dependency as it was.
        if (installed.length === 0 && planned.name !== undefined && Object.hasOwn(after, planned.name)) installed.push(planned.name)
        const target = installed[0]
        if (installed.length !== 1 || target === undefined) throw new ManagementFailure('ambiguous-install')
        name = target
        const dir = resolveBundleDir('sole', name, this.profile.installAnchor, this.profile.dir)
        const manifest = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
        if (manifest?.dsh?.bundle === undefined) throw new ManagementFailure('not-bundle')
        const compatibility = evaluatePluginCompatibility(manifest, readProfileVersionExemptions(this.profile.dir))
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        for (const file of bundlePatchPaths(dir, manifest.dsh.bundle)) loadOverlayPatches('sole', file)
        version = manifest.version
      } catch (error) {
        // pnpm has exited by now, so the files it rewrote go back as they were.
        await this.restoreFiles(files)
        throw error
      }
      control.phase = 'applying'
      announce('applying')
      result.bundle = name
      if (version !== undefined) result.version = version
      result.target = name
      result.stage = 'enable'
      return this.configure(async () => {
        if (options?.enabled !== false) await this.selectBundle(name, true)
        // Without HMR the replaced package's plugins keep running until the restart the result already reports.
        if (Object.hasOwn(before, name) && this.ownerContext.get('hmr') === undefined) return
        // A selected bundle's own rows must start.
        const selected = bundleSelection(readProfileManifest('sole', this.profile.dir)).includes(name)
        Object.assign(result, await this.publishAndReload(selected ? this.bundleRows(name).map(row => row.id) : []))
      })
    }, { stage: 'install', target: request, enabled: options?.enabled !== false }, 'install')
    control.result = result
    return result.finally(() => { if (requestId !== undefined) this.installs.delete(requestId) })
  }

  /** Recover the result of an active installation without cancelling it.
   * @param requestId The id supplied when installation started.
   * @returns The installation's outcome after it settles, or null if no active request has that id.
   * Completed results are not retained; null establishes neither success nor cancellation.
   */
  @Remote
  async waitForInstall(requestId: PluginInstallRequestId): Promise<ChangeResult | null> {
    return this.installs.get(requestId)?.result ?? null
  }

  /** Stop an installation this manager owns and wait until its files are back.
   * @param requestId The id the installation was started with.
   * @returns `cancelled` once the Git check or pnpm exited and the files are restored, `too-late` once the bundle is being
   * applied, `not-running` for any other id.
   */
  @Remote
  async cancelInstall(requestId: PluginInstallRequestId): Promise<PluginInstallCancellation> {
    const control = this.installs.get(requestId)
    if (control === undefined) return { status: 'not-running' }
    if (control.phase === 'applying') return { status: 'too-late' }
    this.ownerContext.emit('plugin-manager/install-state', { requestId, phase: 'cancelling' })
    control.abort.abort()
    /* v8 ignore next -- change() folds every failure into its result; only a lock or disposal error rejects */
    await control.result.then(() => undefined, () => undefined)
    return { status: 'cancelled' }
  }

  /** Unload and remove a profile-owned bundle dependency through sole plugin's pnpm path; a selected name no
   * dependency holds is only deselected.
   * @param name Installed dependency or selected bundle name.
   * @returns Removal diagnostics and the remaining profile state.
   */
  @Remote
  removeBundle(name: string): Promise<ChangeResult> {
    return this.change(async (result) => {
      const installed = await this.configure(async () => {
        const bundle = this.listing(new Set([name])).find(item => item.name === name)
        if (bundle === undefined || !bundle.removable) throw new ManagementFailure('not-removable')
        if (this.ownerContext.get('hmr') === undefined && (this.profile.startedBundles.includes(name)
          || (bundle.error === undefined && this.bundleRows(name).some(row => [...this.ctx.loader.entries()]
            .some(entry => entry.options.id === row.id && entry.fiber !== undefined))))) {
          throw new ManagementFailure('stop-profile')
        }
        const contributions = bundle.error === undefined ? this.bundleRows(name) : []
        if (bundle.enabled) {
          await this.selectBundle(name, false)
          Object.assign(result, await this.reload())
        }
        if ([...this.ctx.loader.entries()].some(entry => entry.fiber?.uid != null
          && contributions.some(row => row.id === entry.options.id && row.name === entry.options.name))) {
          throw new ManagementFailure('bundle-in-use')
        }
        return bundle.installed
      })
      if (!installed) return
      // `pnpm remove` takes no `--registry` option; the generic configuration flag sets the same setting, so pnpm
      // verifies the lockfile's tarball URLs against the plugin registry they were installed from.
      result.packageResult = await this.runPnpm(['remove', name, `--config.registry=${this.registry}`])
      if (result.packageResult.exitCode !== 0 || result.packageResult.timedOut === true) {
        throw new Error(result.packageResult.output)
      }
      Object.assign(result, await this.configure(() => this.publishAndReload()))
    }, { stage: 'remove', target: name }, 'remove')
  }

  /** The rows a bundle's patch inserts and the existing rows it changes; an unreadable patch throws. */
  private declaredRows(name: string, info: ProfileManifest): Pick<BundleInfo, 'rows' | 'overrides'> {
    const bundle = info.dsh?.bundle
    /* v8 ignore next -- bundleManifest answers only manifests that declare a patch */
    if (bundle === undefined) return { rows: [], overrides: [] }
    const dir = resolveBundleDir('sole', name, this.profile.installAnchor, this.profile.dir)
    const patches: PatchOptions[] = bundlePatchPaths(dir, bundle).flatMap(file => loadOverlayPatches('sole', file))
    // One entry per row id: the Loader keeps a single entry for an id, whichever layer declared it last.
    const live = new Map<string, { entryId: PluginEntryId; baseUrl: string | undefined }>()
    for (const entry of this.ctx.loader.entries()) {
      /* v8 ignore next -- the Loader gives every entry an id before it is listed */
      if (typeof entry.options.id === 'string') live.set(entry.options.id, {
        entryId: pluginEntryId(entry.id), baseUrl: entry.parent.tree.ctx.baseUrl,
      })
    }
    const rows: BundleRowInfo[] = []
    for (const row of flatten(composeEntries([patches.filter(item => item.insert !== undefined)]))) {
      // Group rows are containers without a plugin inventory entry; their children carry the switches.
      if (typeof row.id !== 'string' || typeof row.name !== 'string' || row.group === true) continue
      const active = live.get(row.id)
      const entryId = active?.entryId
      const base = active?.baseUrl ?? pathToFileURL(join(dir, 'package.json')).href
      const meta = this.metaOf(row.name, base)
      rows.push({ rowId: row.id, moduleName: row.name,
        ...entryId === undefined ? {} : { entryId }, ...meta === undefined ? {} : { meta } })
    }
    const declared = new Set(rows.map(row => row.rowId))
    const overrides = [...new Set(patches.flatMap(item =>
      item.insert === undefined && typeof item.id === 'string' && !declared.has(item.id) ? [item.id] : []))]
    return { rows, overrides }
  }

  /** Run one pnpm command in the profile, streaming its output as install-log chunks; `expected` is the package an `add` must install. */
  private async runPnpm(
    args: readonly string[], signal?: AbortSignal, requestId?: PluginInstallRequestId, expected?: { name: string; version: string },
  ): Promise<PackageResult> {
    const jobId = randomUUID()
    const argv = ['pnpm', ...args]
    const cwd = this.profile.dir
    const identity = requestId === undefined ? {} : { requestId }
    const task = runProfilePnpm({ ...this.profile, profile: this.profile.name }, args, {
      execution: 'service', ...this.profile.packageManager ?? { command: this.pnpmCommand },
      signal: signal === undefined ? this.abort.signal : AbortSignal.any([this.abort.signal, signal]),
      outputBytes: this.outputBytes, activateNewBundles: false, idleTimeoutMs: this.idleTimeoutMs,
      lookupTimeoutMs: this.inspectTimeoutMs, ...expected === undefined ? {} : { expected },
      onOutput: (text, stream) => {
        this.ownerContext.emit('plugin-manager/install-log', { ...identity, jobId, argv, cwd, stream, text })
      },
    })
    this.packageOperations.add(task)
    try {
      const result = await task
      this.ownerContext.emit('plugin-manager/install-log', {
        ...identity, jobId, argv, cwd, stream: 'stdout', text: '', exitCode: signal?.aborted === true ? null : result.exitCode,
      })
      // A terminated run keeps its own kind even when pnpm trapped the signal and exited 0.
      if (result.exitCode === 0 && result.timedOut !== true) return result
      return {
        ...result,
        kind: classifyInstallFailure({ log: result.output, ...result.timedOut === true ? { timedOut: true } : {} }),
      }
    } catch (error) {
      this.ownerContext.emit('plugin-manager/install-log', { ...identity, jobId, argv, cwd, stream: 'stderr', text: messageOf(error), exitCode: null })
      throw error
    } finally {
      this.packageOperations.delete(task)
    }
  }

  /** The profile files an installation may rewrite, as they are now; absent files read as undefined. */
  private async readRestoredFiles(): Promise<Map<string, string | undefined>> {
    const files = new Map<string, string | undefined>()
    for (const name of RESTORED_FILES) {
      const path = join(this.profile.dir, name)
      files.set(path, existsSync(path) ? await readFile(path, 'utf8') : undefined)
    }
    return files
  }

  /** Put the profile files back; pnpm has exited by the time this runs. */
  private async restoreFiles(files: Map<string, string | undefined>): Promise<void> {
    for (const [path, content] of files) {
      if (content === undefined) await rm(path, { force: true })
      else await writeFileAtomic(path, content, { mode: 0o600 })
    }
  }

  private async selectBundle(name: string, enabled: boolean): Promise<void> {
    const manifest = readProfileManifest('sole', this.profile.dir)
    const previous = bundleSelection(manifest)
    if (enabled || !previous.includes(name)) {
      const metadata = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
      if (metadata === undefined) throw new ManagementFailure('not-bundle')
      if (enabled) {
        assertBundlePlatform(metadata.dsh?.bundle?.platforms, process.platform)
        const compatibility = evaluatePluginCompatibility(metadata, readProfileVersionExemptions(this.profile.dir))
        if (compatibility !== undefined && !compatibility.exempted) throw new ManagementFailure('incompatible-version', [incompatiblePlugin(compatibility)])
        this.bundleRows(name)
      }
    }
    if (!enabled && previous.includes(name)) {
      if (this.protectsManager(name)) throw new ManagementFailure('management-required')
    }
    const bundles = enabled ? [...previous, ...previous.includes(name) ? [] : [name]] : previous.filter(item => item !== name)
    if (JSON.stringify(previous) === JSON.stringify(bundles)) return
    manifest.dsh = { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles } }
    await saveManifest(this.profile.dir, manifest)
    if (enabled) this.protectsManager(name)
  }

  private bundleRows(name: string): EntryOptions[] {
    const info = bundleManifest(name, this.profile.dir, this.profile.installAnchor)
    if (info?.dsh?.bundle === undefined) return []
    const dir = resolveBundleDir('sole', name, this.profile.installAnchor, this.profile.dir)
    return flatten(composeEntries([bundlePatchPaths(dir, info.dsh.bundle).flatMap(file => loadOverlayPatches('sole', file))]))
  }

  private protectsManager(name: string): boolean {
    if (this.managementBundles.has(name)) return true
    let rows: EntryOptions[]
    try { rows = this.bundleRows(name) } catch (_error) {
      // Unreadable bundles contribute no new rows; listBundles reports their diagnostics.
      return false
    }
    const protectedBundle = rows.some(row => PROTECTED_PLUGINS.has(row.name) || `include:${row.id}` === this.ownerEntryId)
    if (protectedBundle) this.managementBundles.add(name)
    return protectedBundle
  }

  private configure<T>(operation: () => Promise<T>): Promise<T> {
    const hmr = this.ownerContext.get('hmr')
    const apply = () => { this.abort.signal.throwIfAborted(); return operation() }
    return hmr === undefined ? apply() : hmr.runExclusive(apply)
  }

  /**
   * Publish the profile's runtime resolution without HMR, unless a deselected startup bundle still runs and needs the
   * current table. A publication that needs a restart waits for the restart the result already reports.
   */
  private async refreshPackages(): Promise<void> {
    const selected = bundleSelection(readProfileManifest('sole', this.profile.dir))
    if (this.profile.startedBundles.some(name => !selected.includes(name))) return
    try {
      const packages = this.ownerContext.get('pluginPackages')
      // A dropped mapping's bundle is not running: the guard above keeps the table while a deselected startup bundle runs.
      if (packages?.resolution !== undefined) await packages.refresh()
    } catch (error) {
      if (!(error instanceof ResolutionRestartRequired)) throw error
    }
  }

  /**
   * Apply a package change: without HMR, publish the runtime resolution when that is safe, then {@link reload}.
   * @param requiredIds Entry ids that must start.
   * @returns The reload's outcome.
   */
  private async publishAndReload(requiredIds: readonly string[] = []): Promise<Reload> {
    if (this.ownerContext.get('hmr') === undefined) await this.refreshPackages()
    return this.reload(requiredIds)
  }

  /**
   * Apply the saved profile; with HMR it recomposes live, including the runtime resolution.
   * @param requiredIds Entry ids that must start.
   * @returns Warnings about entries that were already inactive, and why the change waits for a restart, if it does.
   */
  private async reload(requiredIds: readonly string[] = []): Promise<Reload> {
    const hmr = this.ownerContext.get('hmr')
    if (hmr === undefined) {
      // Startup-only profiles recompose at restart; the saved patches still have to compose.
      composeEntries([readProfilePatches('sole', this.profile)])
      return { warnings: [] }
    }
    const { warnings, pending, restartReason } = await hmr.reconcileProfile(requiredIds)
    const restart = restartReason ?? pending[0]?.reason
    return restart === undefined ? { warnings } : { warnings, restartReason: restart }
  }

  private async change(
    operation: (result: ChangeResult) => Promise<ChangeResult['application'] | void>,
    request: Pick<ChangeResult, 'stage' | 'target' | 'enabled'>,
    reason: PluginChange['reason'],
    identity?: Pick<PluginOperation, 'target' | 'version'>,
  ): Promise<ChangeResult> {
    const id = randomUUID() as PluginOperationId
    const target = identity === undefined ? this.operationTarget(reason, request.target) : identity.target
    const version = identity === undefined ? this.operationVersion(reason, reason === 'plugin' ? request.target : target) : identity.version
    const facts = { id, reason, stage: request.stage,
      target,
      ...version === undefined ? {} : { version },
      ...request.enabled === undefined ? {} : { enabled: request.enabled } }
    this.reportOperation({ ...facts, time: new Date().toISOString(), phase: 'started' })
    let settled: ChangeResult
    try {
      settled = await withFileLock(join(this.profile.dir, 'package.json'), async () => {
        if (this.abort.signal.aborted) {
          throw new PluginManagerError('plugin-manager: the manager is disposed; retry after the Host reloads it', 'PLUGIN_MANAGER_UNAVAILABLE')
        }
        const before = this.diskState()
        const result: ChangeResult = { ...request, changed: false,
          ...this.ownerContext.get('hmr') !== undefined ? { application: 'applied' } : { application: 'restart-required', restartReason: 'no-hmr' } }
        try {
          const outcome = await operation(result)
          if (outcome !== undefined) result.application = outcome
          // A reload that waits for a restart leaves the change saved but not applied.
          else if (result.application === 'applied' && result.restartReason !== undefined) result.application = 'restart-required'
        } catch (error) {
          if (error instanceof InstallCancelledError) {
            result.application = 'cancelled'
          } else {
            result.application = 'failed'
            result.error = managementError(error)
          }
        }
        if (result.application !== 'restart-required') delete result.restartReason
        result.changed = before !== this.diskState()
        this.metas.clear()
        this.ownerContext.emit('plugin-manager/changed', { reason })
        return result
      }, { waitMs: this.lockWaitMs })
    } catch (error) {
      this.reportOperation({ ...facts, time: new Date().toISOString(), phase: 'unknown' })
      throw error
    }
    const refusedVersion = reason === 'install'
      ? settled.error?.incompatible?.find(plugin => plugin.name === facts.target)?.version
      : undefined
    const observedVersion = diagnosticVersion(settled.version ?? refusedVersion)
    this.reportOperation({ ...facts, time: new Date().toISOString(), phase: 'settled',
      stage: settled.stage, target: settled.bundle === undefined ? facts.target : installOperationTarget(settled.bundle),
      application: settled.application, changed: settled.changed,
      ...observedVersion === undefined ? {} : { version: observedVersion },
      ...settled.error === undefined ? {} : { errorCode: settled.error.code },
      ...settled.restartReason === undefined ? {} : { restartReason: settled.restartReason } })
    return settled
  }

  private reportOperation(operation: PluginOperation): void {
    void this.ownerContext.parallel('plugin-manager/operation', operation).catch((_error: unknown) => {
      // All subscribers run; diagnostic failures cannot change the management result.
      console.error('sole plugin-manager: operation diagnostic delivery failed')
    })
  }

  private operationTarget(reason: PluginChange['reason'], target: string): string | null {
    if (reason !== 'plugin') {
      const name = installOperationTarget(target)
      return reason === 'install' || name === target ? name : null
    }
    return target.length <= 256 && [...this.ctx.loader.entries()].some(entry => entry.id === target) ? target : null
  }

  /** Read the request-time package version without preventing recovery from damaged metadata. */
  private operationVersion(reason: PluginChange['reason'], target: string | null): string | undefined {
    if (reason === 'install' || target === null) return undefined
    try {
      if (reason !== 'plugin') return diagnosticVersion(bundleManifest(target, this.profile.dir, this.profile.installAnchor)?.version)
      const entry = [...this.ctx.loader.entries()].find(row => row.id === target)
      const source = entry?.parent.tree.ctx.baseUrl
      if (entry === undefined || source === undefined) return undefined
      return diagnosticVersion(this.ownerContext.get('pluginPackages')?.packageOf(entry.options.name, source)?.version)
    } catch (_error) {
      // Disabling or removing a broken package must not depend on diagnostic metadata being readable.
      return undefined
    }
  }

  private diskState(): string {
    return ['package.json', 'cordis.patch.yml', 'pnpm-workspace.yaml', PROFILE_COMPATIBILITY_FILENAME].map((file) => {
      try { return readFileSync(join(this.profile.dir, file), 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw error
      }
    }).join('\0')
  }
}

export default PluginManager
