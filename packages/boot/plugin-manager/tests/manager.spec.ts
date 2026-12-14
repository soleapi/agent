/** Persistent manager behavior through a real profile Include and Loader. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import {
  boot, composeEntries, initProfile, loadProfileDirectory, readProfilePatches, readProfileManifest,
  reconcileProfilePatches, PluginPackages, readPluginMeta, getDshRuntimeVersion,
  type ProfileContext, type RuntimeResolution,
} from '@deepseek-ai/dsh-app-boot'
import { OPTIONAL_BUNDLES, OFFICIAL_ON_DEMAND_CATALOG, PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import PluginManager, { type Config, type PluginChange, type PluginInstallLogChunk, type PluginInstallProgress, type PluginInstallRequestId } from '../src/index.ts'
import type { PluginEntryId, PluginOperation } from '../src/types.ts'
import Hmr from '@deepseek-ai/dsh-hmr'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { Group } from '@deepseek-ai/cordis-plugin-loader'
import * as operations from '../src/operations.ts'
import * as reviewed from '../src/reviewed.ts'
import { parse, parseDocument } from 'yaml'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type { Session as SessionInterface } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { formatPluginMention } from '../src/grammar.ts'
import { isolateGitCommandLineConfig } from './git-environment.ts'

/** A fresh Memory-backed provider owned by the calling test. */
async function memoryFixtureContext(): Promise<Context> {
  const fixtureCtx = new Context()
  onTestFinished(() => fixtureCtx.fiber.dispose())
  await fixtureCtx.plugin(MemorySessionDataService)
  return fixtureCtx
}

// These cases install through real Git and pnpm, so the host's command-line configuration group must not reach their children.
let restoreGitCommandLineConfig: () => void
beforeAll(() => { restoreGitCommandLineConfig = isolateGitCommandLineConfig() })
afterAll(() => { restoreGitCommandLineConfig() })
// Plugins install from SoleAPI's own registry unless the environment names a staging origin.
beforeAll(() => { vi.stubEnv('DSH_SOLEAPI_ORIGIN', '') })
afterAll(() => { vi.unstubAllEnvs() })

/** SoleAPI's plugin registry, as the manager uses it when DSH_SOLEAPI_ORIGIN names no other origin. */
const REGISTRY = 'https://soleapi.com/api/public/plugins/npm/'

/** The pnpm arguments `installBundle` passes for a reviewed `name@version`; a scoped name pins its scope to SoleAPI too. */
function reviewedArgs(name: string, version = '1.0.0'): string[] {
  const scope = /^(@[^/]+)\//.exec(name)?.[1]
  return [
    'add', `${name}@${version}`, '--save-exact', `--registry=${REGISTRY}`,
    ...scope === undefined ? [] : [`--config.${scope}:registry=${REGISTRY}`], `--config.minimumReleaseAgeExclude=${name}`,
  ]
}

/**
 * SoleAPI's answer for a reviewed plugin: each version a bundle unless its manifest says otherwise, `latest` the last one.
 * @param name - the package name.
 * @param versions - published versions with their manifest fields.
 * @param time - publication times.
 * @returns the reviewed answer.
 */
function reviewedAnswer(
  name: string, versions: Record<string, Record<string, unknown>> = { '1.0.0': {} }, time: Record<string, string> = {},
): reviewed.ReviewedPackage {
  const listed = Object.keys(versions)
  return {
    status: 'reviewed',
    packument: {
      'dist-tags': listed.length === 0 ? {} : { latest: listed.at(-1) as string },
      'versions': Object.fromEntries(Object.entries(versions).map(([version, manifest]) =>
        [version, { name, version, dsh: { bundle: { patch: './cordis.patch.yml' } }, ...manifest }])),
      time,
    },
  }
}

/** The package an `add` names, without the exact version `installBundle` pins. */
function addedName(args: readonly string[]): string {
  return String(args[1]).replace(/(?<=.)@[^@/]*$/, '')
}

async function fixture(reload: 'live' | 'startup' = 'live', overlay = false, prepare?: (ctx: Context) => void, config: Config = {}, packageManager?: ProfileContext['packageManager'], prepareFiles?: (dir: string) => void, sourceInstallation = false) {
  const temporaryHome = mkdtempSync(join(tmpdir(), 'plugin-manager-'))
  let owner: Context | undefined
  onTestFinished(async () => { await owner?.fiber.dispose(); rmSync(temporaryHome, { recursive: true, force: true }) })
  // pnpm resolves workspace roots through native realpath, including Windows 8.3 aliases.
  const home = await realpath(temporaryHome)
  const dir = join(home, 'profiles', 'test')
  const anchor = sourceInstallation ? join(home, 'apps', 'cli', 'package.json') : join(home, 'package.json')
  if (sourceInstallation) {
    mkdirSync(join(home, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(home, 'package.json'), '{"name":"@deepseek-ai/dsh-root"}')
  }
  writeFileSync(anchor, JSON.stringify(sourceInstallation
    ? { name: '@deepseek-ai/dsh', dependencies: { '@deepseek-ai/dsh-app-boot': 'workspace:*' } }
    : { name: 'installation', dependencies: {} }))
  initProfile(dir, ['core', 'extra'])
  const bundle = (name: string, rows: unknown[], packageRoot = dir) => {
    const path = join(packageRoot, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(path, 'cordis.patch.yml'), JSON.stringify([{ insert: rows }]))
    writeFileSync(join(path, 'plugin.mjs'), 'export function apply(ctx, config) { if (config?.fail) throw new Error("test activation failed"); ctx.provide(config?.service ?? "managedProbe", true) }\n')
  }
  bundle('core', [{ id: 'manager', name: 'cordis:manager', config }])
  bundle('extra', [{ id: 'managed', name: './plugin.mjs' }])
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { extra: '1.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  prepareFiles?.(dir)
  const overlayPath = join(home, 'overlay.patch.yml')
  writeFileSync(overlayPath, JSON.stringify(overlay ? [{ id: 'managed', disabled: true }] : []))
  const profile: ProfileContext = {
    name: 'test',
    ...(packageManager === undefined ? {} : { packageManager }),
    startedBundles: loadProfileDirectory('test', dir, anchor).layers.map(layer => layer.packageName),
    dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: home, home,
    overlayPaths: [overlayPath], telemetryDisabledEnv: undefined,
  }
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (ctx) => {
    owner = ctx
    ctx.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
    prepare?.(ctx)
    ctx.provide('profileContext', profile)
    ctx.loader.builtins.manager = PluginManager
  })
  // SoleAPI answers every name as a reviewed plugin at 1.0.0 unless a test says otherwise.
  const review = vi.spyOn(reviewed, 'readReviewedPackage').mockImplementation((_registry, name) => Promise.resolve(reviewedAnswer(name)))
  onTestFinished(() => { review.mockRestore() })
  let stopHmr = async () => {}
  if (reload === 'live') {
    await ctx.plugin(Timer)
    const owner = await ctx.plugin(Hmr, { root: [], ignored: [], debounce: 0 })
    stopHmr = () => owner.dispose()
    await ctx.hmr.runExclusive(async () => {})
  }
  return { ctx, dir, manager: ctx.pluginManager, bundle, profile, stopHmr, overlayPath, review }
}

it.each(['live', 'startup'] as const)('refuses an unsupported bundle before saving or applying it with %s reload', async (reload) => {
  const { manager, dir, ctx } = await fixture(reload, false, undefined, {}, undefined, (dir) => {
    const path = join(dir, 'node_modules/extra/package.json')
    writeFileSync(path, JSON.stringify({ name: 'extra', version: '1.0.0', description: 'Platform-limited bundle',
      dsh: { bundle: { patch: './cordis.patch.yml', platforms: [process.platform === 'darwin' ? 'win32' : 'darwin'] } } }))
    const manifest = readProfileManifest('test', dir)
    manifest.dsh = { profile: { bundles: ['core'] } }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  })
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const patchBefore = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')
  expect((await manager.listBundles()).find(row => row.name === 'extra')).toMatchObject({
    enabled: false, installed: true, listedByDefault: false, description: 'Platform-limited bundle',
    error: { code: 'unsupported-platform', platforms: [process.platform === 'darwin' ? 'win32' : 'darwin'] },
  })
  expect(await manager.setBundleEnabled('extra', true)).toMatchObject({
    changed: false, application: 'failed', error: { code: 'unsupported-platform', platforms: [process.platform === 'darwin' ? 'win32' : 'darwin'] },
  })
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
  expect(ctx.get('managedProbe')).toBeUndefined()
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toBe(patchBefore)
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: false })
})

it('allows supported bundle activation and permits deselecting an unsupported saved bundle', async () => {
  const { manager, dir } = await fixture()
  const path = join(dir, 'node_modules/extra/package.json')
  const metadata = readProfileManifest('test', join(dir, 'node_modules/extra'))
  metadata.dsh = { bundle: { patch: './cordis.patch.yml', platforms: [process.platform] } }
  writeFileSync(path, JSON.stringify(metadata))
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'applied' })
  expect(await manager.setBundleEnabled('extra', true)).toMatchObject({ changed: true, application: 'applied' })
  metadata.dsh.bundle!.platforms = [process.platform === 'darwin' ? 'win32' : 'darwin']
  writeFileSync(path, JSON.stringify(metadata))
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'applied' })
})

it.each(['missing package', 'invalid manifest', 'not a bundle', 'missing patch', 'invalid patch'])(
  'boots with %s, lists its error, and permits deselection without enabling the broken bundle', async (failure) => {
    const { manager, dir, ctx } = await fixture('live', false, undefined, {}, undefined, (dir) => {
      const path = join(dir, 'node_modules', 'extra')
      if (failure === 'missing package') rmSync(path, { recursive: true })
      if (failure === 'invalid manifest') writeFileSync(join(path, 'package.json'), '{')
      if (failure === 'not a bundle') writeFileSync(join(path, 'package.json'), '{}')
      if (failure === 'missing patch') rmSync(join(path, 'cordis.patch.yml'))
      if (failure === 'invalid patch') writeFileSync(join(path, 'cordis.patch.yml'), '[invalid')
    })
    expect([...ctx.loader.entries()].some(entry => entry.id === 'include:managed')).toBe(false)
    expect((await manager.listBundles()).find(row => row.name === 'extra')).toMatchObject({
      enabled: true, source: 'extra@1.0.0', error: { code: failure === 'not a bundle' ? 'not-bundle' : 'operation-error' }, rows: [],
    })
    expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'applied' })
    expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toEqual(['core'])
    expect(await manager.setBundleEnabled('extra', true)).toMatchObject({ changed: false, application: 'failed' })
  },
)

it.each(['missing files', 'missing declaration'])('keeps a running management bundle protected with %s', async (failure) => {
  const { manager, dir } = await fixture()
  if (failure === 'missing files') rmSync(join(dir, 'node_modules', 'core'), { recursive: true })
  else writeFileSync(join(dir, 'node_modules', 'core', 'package.json'), '{}')
  expect((await manager.listBundles()).find(row => row.name === 'core')).toMatchObject({
    enabled: true, readOnlyReason: 'management-required', removable: false, error: { code: failure === 'missing files' ? 'operation-error' : 'not-bundle' },
  })
  expect(await manager.setBundleEnabled('core', false)).toMatchObject({
    changed: false, application: 'failed', error: { code: 'management-required' },
  })
})

it.each(['live', 'startup'] as const)('removes a bundle skipped at startup in a %s profile', async (mode) => {
  const { manager, dir } = await fixture(mode, false, undefined, {}, undefined, (dir) => {
    rmSync(join(dir, 'node_modules', 'extra'), { recursive: true })
  })
  const remove = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    const manifest = readProfileManifest('test', dir)
    expect(manifest.dsh?.profile?.bundles).toEqual(['core'])
    delete manifest.dependencies?.extra
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'removed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { remove.mockRestore() })
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: true, application: mode === 'live' ? 'applied' : 'restart-required' })
  expect((await manager.listBundles()).some(row => row.name === 'extra')).toBe(false)
})

it('recomposes the remaining layers while another bundle is broken and mounts it after repair', async () => {
  const { manager, dir, bundle, ctx } = await fixture()
  writeFileSync(join(dir, 'node_modules', 'extra', 'cordis.patch.yml'), '[invalid')
  bundle('another', [])
  expect(await manager.setBundleEnabled('another', true)).toMatchObject({ application: 'applied' })
  expect([...ctx.loader.entries()].some(entry => entry.id === 'include:managed')).toBe(false)
  bundle('extra', [{ id: 'managed', name: './plugin.mjs' }])
  expect(await manager.setBundleEnabled('another', false)).toMatchObject({ application: 'applied' })
  expect([...ctx.loader.entries()].find(entry => entry.id === 'include:managed')?.fiber?.state).toBe(2)
  expect((await manager.listBundles()).find(row => row.name === 'extra')?.error).toBeUndefined()
})

it('lists bundle versions and current-profile plugin targets', async () => {
  const { manager, dir } = await fixture()
  const plugins = await manager.listPlugins()
  expect(plugins.find(row => row.entryId === 'include:managed')).toMatchObject({ patchId: 'managed', enabled: true })
  expect(plugins.find(row => row.entryId === 'include:manager')?.readOnlyReason).toBe('management-required')
  expect((await manager.listBundles()).filter(bundle => bundle.installTarget === undefined)).toEqual([
    {
      name: 'core', version: '1.0.0', enabled: true, installed: false, official: false, availability: 'profile', optional: false, removable: false, readOnlyReason: 'management-required',
      meta: { title: 'core' },
      rows: [{ rowId: 'manager', moduleName: 'cordis:manager', entryId: 'include:manager' }], overrides: [],
    },
    {
      name: 'extra', version: '1.0.0', source: 'extra@1.0.0', enabled: true, installed: true, official: false, availability: 'profile', optional: false, removable: true, update: 'registry',
      meta: { title: 'extra' },
      rows: [{ rowId: 'managed', moduleName: pathToFileURL(join(dir, 'node_modules', 'extra', 'plugin.mjs')).href, entryId: 'include:managed' }], overrides: [],
    },
  ])
})

it('describes a bundle by its manifest and patch: one-liner, rows without a live entry, and the built-in rows it changes', async () => {
  const { manager, dir, bundle } = await fixture()
  bundle('described', [{ id: 'described-row', name: './plugin.mjs' }])
  writeFileSync(join(dir, 'node_modules', 'described', 'package.json'), JSON.stringify({
    name: 'described', version: '2.0.0', description: 'Describes itself.', dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  // An anonymous row is not addressable and is left out of the rows.
  writeFileSync(join(dir, 'node_modules', 'described', 'cordis.patch.yml'), JSON.stringify([
    { insert: [{ id: 'described-row', name: './plugin.mjs' }, { name: './plugin.mjs' }] }, { id: 'managed', disabled: true }, { id: 'described-row', config: {} },
  ]))
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, described: '2.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const moduleName = pathToFileURL(join(dir, 'node_modules', 'described', 'plugin.mjs')).href
  expect((await manager.listBundles()).find(row => row.name === 'described')).toEqual({
    name: 'described', version: '2.0.0', description: 'Describes itself.', source: 'described@2.0.0', enabled: false, installed: true, official: false, availability: 'profile', optional: false, removable: true, update: 'registry',
    meta: { title: 'described', description: 'Describes itself.' },
    rows: [{ rowId: 'described-row', moduleName }], overrides: ['managed'],
  })
  await manager.setBundleEnabled('described', true)
  expect((await manager.listBundles()).find(row => row.name === 'described')?.rows).toEqual([
    { rowId: 'described-row', moduleName, entryId: 'include:described-row' },
  ])
  // Off again, the rows lose their entries.
  await manager.setBundleEnabled('described', false)
  expect((await manager.listBundles()).find(row => row.name === 'described')?.rows).toEqual([{ rowId: 'described-row', moduleName }])
})

it('projects each bundle\'s default GUI listing without changing its selection, and reports invalid declarations', async () => {
  const { manager, dir } = await fixture()
  const path = join(dir, 'node_modules', 'extra', 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { dsh: { bundle: { patch: string; listedByDefault?: boolean | string } } }
  for (const listedByDefault of [false, true, undefined]) {
    if (listedByDefault === undefined) delete manifest.dsh.bundle.listedByDefault
    else manifest.dsh.bundle.listedByDefault = listedByDefault
    writeFileSync(path, JSON.stringify(manifest))
    const entry = (await manager.listBundles()).find(row => row.name === 'extra')
    expect(entry?.listedByDefault).toBe(listedByDefault)
    expect(entry?.enabled).toBe(true)
    expect(entry?.error).toBeUndefined()
  }
  manifest.dsh.bundle.listedByDefault = 'hidden'
  writeFileSync(path, JSON.stringify(manifest))
  // The launcher ignores the field, so an invalid value is a metadata diagnostic beside the running layer's live row.
  const invalid = (await manager.listBundles()).find(row => row.name === 'extra')
  expect(invalid).toMatchObject({ enabled: true, meta: { error: 'dsh.bundle.listedByDefault must be a boolean' },
    rows: [{ rowId: 'managed', entryId: 'include:managed' }] })
  expect(invalid?.error).toBeUndefined()
  expect(invalid?.listedByDefault).toBeUndefined()
  // An unreadable icon keeps its own diagnostic beside the listing one; metadata is reread after a change.
  writeFileSync(path, JSON.stringify({ ...manifest, icon: 'missing.svg' }))
  await manager.setBundleEnabled('extra', true)
  expect((await manager.listBundles()).find(row => row.name === 'extra')?.meta?.error)
    .toMatch(/^Plugin metadata for extra: .+; dsh\.bundle\.listedByDefault must be a boolean$/)
})

it('names where each installed bundle comes from as a spec pnpm installs', async () => {
  const { manager, dir, bundle, profile } = await fixture()
  const recorded: Record<string, string> = {
    extra: '^1.0.0', tagged: 'latest', aliased: 'npm:@acme/aliased@2', jsr: 'jsr:@acme/jsr@^1', github: 'github:someone/dsh-plugin#v1',
    ssh: 'git@github.com:someone/dsh-plugin.git', deploy: 'deploy@git.corp:team/dsh-plugin.git',
    sshUrl: 'git+ssh://git@github.com/someone/dsh-plugin.git', email: 'git+http://user@example.com:secret@git.example.com/repo.git',
    tarball: 'https://cdn.example.com/dsh-x-1.0.0.tgz', token: 'https://ghp_secret@cdn.example.com/dsh-x-1.0.0.tgz',
    password: 'git+https://someone:secret@git.example.com/someone/dsh-plugin.git#main',
    relative: 'file:../plugins/relative', linked: 'link:/plugins/linked', home: 'file:~/plugins/home',
    aliasLocal: 'file:../plugins/original', shadowed: '1.0.0',
  }
  for (const name of Object.keys(recorded)) bundle(name, [])
  // Installed under a name other than its own, the package keeps that name only when the spec carries it.
  writeFileSync(join(dir, 'node_modules', 'aliasLocal', 'package.json'), JSON.stringify({ name: 'original', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = recorded
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  // The installation's own copy of a bundle is the one that loads, so the profile's dependency on it names nothing.
  writeFileSync(profile.installAnchor, JSON.stringify({ name: 'installation', dependencies: { shadowed: '1.0.0' } }))
  expect(Object.fromEntries((await manager.listBundles())
    .filter(row => row.installTarget === undefined).map(row => [row.name, row.source]))).toEqual({
    core: undefined, extra: 'extra@^1.0.0', tagged: 'tagged@latest', aliased: 'aliased@npm:@acme/aliased@2', jsr: 'jsr@jsr:@acme/jsr@^1',
    github: 'github:someone/dsh-plugin#v1', ssh: 'git@github.com:someone/dsh-plugin.git', deploy: 'deploy@git.corp:team/dsh-plugin.git',
    sshUrl: 'git+ssh://git@github.com/someone/dsh-plugin.git', email: 'git+http://git.example.com/repo.git',
    tarball: 'https://cdn.example.com/dsh-x-1.0.0.tgz', token: 'https://cdn.example.com/dsh-x-1.0.0.tgz',
    password: 'git+https://git.example.com/someone/dsh-plugin.git#main',
    relative: `file:${resolve(dir, '../plugins/relative')}`, linked: `link:${resolve(dir, '/plugins/linked')}`,
    home: `file:${resolve(homedir(), 'plugins/home')}`, aliasLocal: `aliasLocal@file:${resolve(dir, '../plugins/original')}`, shadowed: undefined,
  })
})

it.each(['native', 'runtime'] as const)('reads a disabled bundle and its independent exported plugins without running them with %s resolution', async (mode) => {
  const { ctx, manager, dir, bundle, profile } = await fixture('startup')
  bundle('localized', [{ id: 'first', name: 'local-child/first' }, { id: 'second', name: 'local-child/second' }])
  const root = join(dir, 'node_modules', 'localized')
  const child = mode === 'runtime'
    ? join(profile.home, 'installation', 'node_modules', 'local-child')
    : join(root, 'node_modules', 'local-child')
  mkdirSync(join(root, 'locale'), { recursive: true })
  mkdirSync(join(child, 'first-locale'), { recursive: true })
  mkdirSync(join(child, 'second-locale'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'localized',
    exports: { './locale/*.json': './locale/*.json' }, dsh: {
      bundle: { patch: './cordis.patch.yml' },
    } }))
  writeFileSync(join(root, 'locale', 'en.json'), '{"meta":{"title":"Local bundle"}}')
  writeFileSync(join(root, 'locale', 'zh.json'), '{"meta":{"title":"本地组合包"}}')
  writeFileSync(join(child, 'package.json'), JSON.stringify({ name: 'local-child', exports: {
    './first': './index.js', './second': './index.js',
    './first/locale/*.json': './first-locale/*.json', './second/locale/*.json': './second-locale/*.json',
  } }))
  writeFileSync(join(child, 'index.js'), 'throw new Error("must not execute")\n')
  writeFileSync(join(child, 'first-locale', 'en.json'), '{"meta":{"title":"First plugin"}}')
  writeFileSync(join(child, 'second-locale', 'en.json'), '{"meta":{"title":"Second plugin"}}')
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, localized: '1.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const parentURL = pathToFileURL(join(root, 'package.json')).href
  const readChildren = () => ['first', 'second'].map(part => readPluginMeta(`local-child/${part}`, parentURL))
  const expectUnlinked = () => {
    expect(lstatSync(child).isDirectory()).toBe(true)
    for (const path of [
      join(root, 'node_modules'), join(dir, 'node_modules', 'local-child'),
      join(profile.home, 'profiles', 'node_modules'), join(profile.home, 'node_modules'),
      join(dir, '.dsh-module-fallback'),
    ]) expect(lstatSync(path, { throwIfNoEntry: false }), path).toBeUndefined()
  }
  const resolution: RuntimeResolution = {
    profilesDir: join(profile.home, 'profiles'), profileDir: dir,
    localPackageNames: Object.keys(manifest.dependencies),
    linkedRoots: [],
    entries: [{ name: 'local-child', packageDir: child, version: undefined,
      declarer: join(child, 'package.json'), scope: 'installation' }],
  }
  if (mode === 'runtime') {
    expectUnlinked()
    expect(readChildren()).toEqual([undefined, undefined])
  }
  await ctx.plugin(PluginPackages, mode === 'runtime' ? { resolution } : {})
  const result = (await manager.listBundles()).find(row => row.name === 'localized')
  expect(result).toMatchObject({ enabled: false, meta: { title: { en: 'Local bundle', zh: '本地组合包' } }, rows: [
    { rowId: 'first', moduleName: 'local-child/first', meta: { title: { en: 'First plugin' } } },
    { rowId: 'second', moduleName: 'local-child/second', meta: { title: { en: 'Second plugin' } } },
  ] })
  expect(result?.rows[0]?.entryId).toBeUndefined()
  expect(readPluginMeta('local-child/private', parentURL)).toBeUndefined()
  if (mode === 'runtime') {
    expectUnlinked()
    await ctx.fiber.dispose()
    expect(readChildren()).toEqual([undefined, undefined])
    expectUnlinked()
  }
})

it('keeps listed display metadata until a change or a new runtime resolution, and rereads diagnostics', async () => {
  const { ctx, manager, dir, profile } = await fixture('startup')
  const root = join(dir, 'node_modules', 'extra')
  mkdirSync(join(root, 'locale'))
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(root, 'package.json'), JSON.stringify({ ...manifest, exports: { './locale/*.json': './locale/*.json' } }))
  const write = (text: string) => { writeFileSync(join(root, 'locale', 'en.json'), text) }
  const listed = async () => (await manager.listBundles()).find(row => row.name === 'extra')?.meta
  const resolution: RuntimeResolution = {
    profilesDir: join(profile.home, 'profiles'), profileDir: dir,
    localPackageNames: Object.keys(readProfileManifest('test', dir).dependencies ?? {}), linkedRoots: [], entries: [],
  }
  await ctx.plugin(PluginPackages, { resolution })
  write('{"meta":{"title":"First"}}')
  expect(await listed()).toEqual({ title: { en: 'First' } })
  write('{"meta":{"title":"Second"}}')
  expect(await listed()).toEqual({ title: { en: 'First' } })
  ctx.pluginPackages.replace({ ...resolution })
  expect(await listed()).toEqual({ title: { en: 'Second' } })
  write('{"meta":{"title":"Third"}}')
  await manager.setBundleEnabled('extra', true)
  expect(await listed()).toEqual({ title: { en: 'Third' } })
  write('{')
  await manager.setBundleEnabled('extra', true)
  expect((await listed())?.error).toContain('Plugin metadata for extra')
  write('{"meta":{"title":"Repaired"}}')
  expect(await listed()).toEqual({ title: { en: 'Repaired' } })
})

it.each([
  { resources: 'exported', exports: { './locale/*.json': './locale/*.json' }, expected: { meta: { title: { en: 'Nameless bundle' } } } },
  { resources: 'private', exports: {}, expected: {} },
])('lists a bundle without a manifest name with $resources locale resources', async ({ exports, expected }) => {
  const { manager, dir, bundle } = await fixture('startup')
  bundle('unnamed', [])
  const root = join(dir, 'node_modules', 'unnamed')
  mkdirSync(join(root, 'locale'))
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    version: '1.0.0', exports, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(root, 'locale', 'en.json'), '{"meta":{"title":"Nameless bundle"}}')
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, unnamed: '1.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))

  expect((await manager.listBundles()).find(row => row.name === 'unnamed')).toEqual({
    name: 'unnamed', version: '1.0.0', source: 'unnamed@1.0.0', enabled: false, installed: true, official: false, availability: 'profile', optional: false, removable: true, update: 'registry',
    rows: [], overrides: [], ...expected,
  })
})

it('correlates diagnostic operation starts with persisted toggle results', async () => {
  const { manager, ctx, dir } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  await manager.setBundleEnabled('extra', false)
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain('extra')
  expect(facts).toHaveLength(2)
  expect(facts[0]).toMatchObject({ phase: 'started', reason: 'bundle', target: 'extra', enabled: false, version: '1.0.0' })
  expect(facts[1]).toMatchObject({ id: facts[0]!.id, phase: 'settled', changed: true, application: 'restart-required', version: '1.0.0' })
  await manager.setBundleEnabled('extra', true)
  expect(facts[2]!.id).not.toBe(facts[0]!.id)
})

it.each(['{', ...[null, 12, {}, 'x'.repeat(129)].map(version => JSON.stringify({ version, dsh: { bundle: { patch: './cordis.patch.yml' } } }))])('retains an observed version for a refused removal and leaves damaged metadata unknown: %s', async (manifest) => {
  const { manager, ctx, dir } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  expect(await manager.removeBundle('extra')).toMatchObject({ application: 'failed', error: { code: 'stop-profile' } })
  expect(facts).toEqual([
    expect.objectContaining({ phase: 'started', reason: 'remove', version: '1.0.0' }),
    expect.objectContaining({ phase: 'settled', reason: 'remove', version: '1.0.0', application: 'failed' }),
  ])
  writeFileSync(join(dir, 'node_modules', 'extra', 'package.json'), manifest)
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'restart-required' })
  expect(facts[2]).not.toHaveProperty('version')
  expect(facts[3]).not.toHaveProperty('version')
})

it('excludes raw install specs and error diagnostics from operation facts', async () => {
  const { manager, ctx } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  await manager.installBundle('--https://user:secret@example.invalid/private?token=secret')
  expect(facts).toHaveLength(2)
  expect(facts[1]).toMatchObject({ phase: 'settled', target: null, application: 'failed', errorCode: 'invalid-spec' })
  expect(JSON.stringify(facts)).not.toMatch(/secret|example|diagnostic|packageResult/)
})

it('keeps credential-bearing tarball addresses out of failed installation facts', async () => {
  const { manager, ctx } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  const install = vi.spyOn(operations, 'runProfilePnpm').mockRejectedValue(new Error('private download failed'))
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installBundle('https://user:secret@example.invalid/private/archive.tgz'))
    .toMatchObject({ application: 'failed' })
  expect(facts).toHaveLength(2)
  expect(facts.map(event => event.target)).toEqual([null, null])
  expect(JSON.stringify(facts)).not.toMatch(/user|secret|example|private|archive/)
})

it.each(['bundle', 'remove', 'plugin'] as const)('excludes credential-bearing targets from %s diagnostics', async (reason) => {
  const { manager, ctx } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  const target = 'https://user:secret@example.invalid/private?token=secret'
  if (reason === 'bundle') await manager.setBundleEnabled(target, false)
  else if (reason === 'remove') await manager.removeBundle(target)
  else await manager.setPluginEnabled(target as PluginEntryId, false)
  expect(facts).toHaveLength(2)
  expect(facts.map(event => event.target)).toEqual([null, null])
  expect(JSON.stringify(facts)).not.toMatch(/user|secret|example|private/)
})

it.each(['extra@9.9.9', ' extra', 'extra '])('does not attribute a non-name target %j to an installed bundle', async (target) => {
  const { manager, ctx } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  await manager.setBundleEnabled(target, false)
  await manager.removeBundle(target)
  expect(facts).toHaveLength(4)
  for (const event of facts) {
    expect(event.target).toBeNull()
    expect(event).not.toHaveProperty('version')
  }
})

it('reports unknown outcomes when profile inspection rejects before a result exists', async () => {
  const { manager, ctx, dir } = await fixture('startup')
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  const patch = join(dir, 'cordis.patch.yml')
  rmSync(patch, { force: true })
  mkdirSync(patch)
  await expect(manager.setBundleEnabled('extra', false)).rejects.toThrow()
  expect(facts.map(event => event.phase)).toEqual(['started', 'unknown'])
  expect(facts[1]!.id).toBe(facts[0]!.id)
  expect(facts[1]).not.toHaveProperty('changed')
})

it.each(['throw', 'reject'])('delivers diagnostics to later subscribers when an earlier subscriber fails: %s', async (failure) => {
  const { manager, ctx, dir } = await fixture('startup')
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { errors.mockRestore() })
  ctx.on('plugin-manager/operation', () => {
    if (failure === 'reject') return Promise.reject(new Error('diagnostic sink unavailable'))
    throw new Error('diagnostic sink unavailable')
  })
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'restart-required' })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain('extra')
  expect(facts.map(event => event.phase)).toEqual(['started', 'settled'])
  await vi.waitFor(() => { expect(errors).toHaveBeenCalledWith('sole plugin-manager: operation diagnostic delivery failed') })
})

it('turns a plugin off and on without leaving a patch override the bundle already implies', async () => {
  const { manager, dir } = await fixture()
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ changed: true, application: 'applied' })
  expect((await manager.listPlugins()).find(row => row.entryId === id)?.enabled).toBe(false)
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ changed: false, application: 'applied' })
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8').match(/id: managed/g)).toHaveLength(1)
  expect(await manager.setPluginEnabled(id, true)).toMatchObject({ changed: true, application: 'applied' })
  expect((await manager.listPlugins()).find(row => row.entryId === id)?.enabled).toBe(true)
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).not.toContain('id: managed')
})

it('retains installed dependencies when toggling a bundle and appends it when re-enabled', async () => {
  const { manager, dir, bundle } = await fixture()
  bundle('third', [])
  await manager.setBundleEnabled('third', true)
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: true, application: 'applied' })
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ changed: false, application: 'applied' })
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
  expect((await manager.listPlugins()).some(row => row.patchId === 'managed')).toBe(false)
  await manager.setBundleEnabled('extra', true)
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toEqual(['core', 'third', 'extra'])
})

it('reports an overlay overriding a saved plugin toggle', async () => {
  const { manager, dir } = await fixture('live', true)
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: managed\n  disabled: true\n')
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, true)).toMatchObject({ changed: true, application: 'overridden' })
  expect(await manager.setPluginEnabled(id, true)).toMatchObject({ changed: false, application: 'overridden' })
})

it('lists plugins from current overlay files in a startup-only profile', async () => {
  const { manager, overlayPath } = await fixture('startup')
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  rmSync(overlayPath)
  await expect(manager.listPlugins()).rejects.toThrow(`failed to read overlay ${overlayPath}`)
  writeFileSync(overlayPath, '[]\n')
  expect((await manager.listPlugins()).some(row => row.entryId === id)).toBe(true)
})

it('saves startup-only toggles and refuses removal of currently used packages', async () => {
  const { manager } = await fixture('startup')
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ application: 'restart-required' })
  expect((await manager.listPlugins()).find(row => row.entryId === id)?.enabled).toBe(true)
  await manager.setBundleEnabled('extra', false)
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: false, application: 'failed', error: { code: 'stop-profile' } })
})

it('refuses self-disable, unknown entries and removal of installation-owned bundles', async () => {
  const { manager } = await fixture()
  const id = (await manager.listPlugins()).find(row => row.entryId === 'include:manager')!.entryId
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ changed: false, application: 'failed', error: { code: 'management-required' } })
  expect(await manager.setPluginEnabled('missing' as typeof id, true)).toMatchObject({ changed: false, application: 'failed', error: { code: 'unknown-plugin' } })
  expect(await manager.removeBundle('core')).toMatchObject({ changed: false, application: 'failed', error: { code: 'not-removable' } })
  // A name no bundle directory answers to fails with the resolver's own diagnostic.
  expect(await manager.setBundleEnabled('unknown', true)).toMatchObject({ changed: false, application: 'failed', error: { code: 'operation-error' } })
})

it('installs only valid bundle declarations and honors installation without activation', async () => {
  const { manager, dir, bundle } = await fixture()
  const initial = readProfileManifest('test', dir)
  delete initial.dependencies
  writeFileSync(join(dir, 'package.json'), JSON.stringify(initial))
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_context, args) => {
    const name = addedName(args)
    bundle(name, [{ id: name, name: './plugin.mjs', config: { service: name } }])
    if (name === 'another-bundle') {
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    }
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installBundle('new-bundle', { enabled: false })).toMatchObject({
    changed: true, application: 'applied', stage: 'enable', target: 'new-bundle', bundle: 'new-bundle', version: '1.0.0', packageResult: { exitCode: 0 },
  })
  expect((await manager.listBundles()).find(row => row.name === 'new-bundle')?.enabled).toBe(false)
  expect(await manager.setBundleEnabled('new-bundle', true)).toMatchObject({ application: 'applied' })
  expect((await manager.listPlugins()).find(row => row.patchId === 'new-bundle')?.fiberPhase).toBe('active')
  const another = await manager.installBundle('another-bundle')
  expect(another).toMatchObject({ application: 'applied', bundle: 'another-bundle' })
  expect(another).not.toHaveProperty('version')
  expect((await manager.listBundles()).find(row => row.name === 'another-bundle')?.enabled).toBe(true)
})

it('reports blocked scripts after a failed installation and retries only after explicit profile build approval', async () => {
  const { manager, dir, bundle } = await fixture()
  const policy = join(dir, 'pnpm-workspace.yaml')
  const run = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    const manifest = readProfileManifest('test', dir)
    const completion = { exitCode: 0, output: '', truncated: false, logPath: join(dir, 'pnpm.log') }
    manifest.dependencies = { ...manifest.dependencies, addon: '1.0.0' }
    if (run.mock.calls.length === 1) {
      writeFileSync(policy, 'allowBuilds:\n  native: set this to true or false\n  denied: false\n')
      completion.exitCode = 1
      completion.output = 'ERR_PNPM_IGNORED_BUILDS'
    } else {
      expect(parse(readFileSync(policy, 'utf8'))).toEqual({ allowBuilds: { native: true, denied: false } })
      bundle('addon', [])
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return completion
  })
  onTestFinished(() => { run.mockRestore() })
  // The failed run's manifest change is put back; the policy pnpm wrote stays, so its undecided names can be offered.
  expect(await manager.installBundle('addon')).toMatchObject({ application: 'failed', pendingBuilds: ['native'] })
  expect(readProfileManifest('test', dir).dependencies).not.toHaveProperty('addon')
  expect(parse(readFileSync(policy, 'utf8'))).toMatchObject({ allowBuilds: { native: 'set this to true or false' } })
  expect(await manager.installBundle('addon', { approvedBuilds: ['denied'] })).toMatchObject({ application: 'failed', changed: false, error: { code: 'stale-approval' } })
  expect(run).toHaveBeenCalledTimes(1)
  expect(await manager.installBundle('addon', { approvedBuilds: ['native'], enabled: false })).toMatchObject({
    application: 'applied', changed: true, approvedBuilds: ['native'],
  })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain('addon')
})

it('retains approved policy and reports it as changed when the registry fails before adding a dependency', async () => {
  const { manager, dir } = await fixture()
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  native: set this to true or false\n')
  const run = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({ exitCode: 1, output: 'registry unavailable', truncated: false, logPath: '/log' })
  onTestFinished(() => { run.mockRestore() })
  expect(await manager.installBundle('addon', { approvedBuilds: ['native'] })).toMatchObject({
    changed: true, application: 'failed', pendingBuilds: [], approvedBuilds: ['native'], error: { diagnostic: 'registry unavailable' },
  })
  expect(parse(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'))).toEqual({ allowBuilds: { native: true } })
})

it('runs a real pnpm dependency script only after approval and retry', async () => {
  const { manager, dir, profile } = await fixture('startup')
  // A local tarball is copied into the profile, so pnpm runs its install script; a bare directory would be linked.
  const addon = join(profile.cwd, 'package')
  mkdirSync(addon)
  writeFileSync(join(addon, 'package.json'), JSON.stringify({ name: 'approval-fixture-addon', version: '1.0.0',
    scripts: { install: 'node build.cjs' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(addon, 'build.cjs'), 'require("node:fs").writeFileSync("built.txt", "built")\n')
  writeFileSync(join(addon, 'cordis.patch.yml'), '[]\n')
  const tarball = join(profile.cwd, 'approval-fixture-addon-1.0.0.tgz')
  execFileSync('tar', ['-czf', tarball, '-C', profile.cwd, 'package'])
  writeFileSync(join(dir, 'package.json'), '{"name":"approval-fixture","private":true}\n')
  const policy = parseDocument(readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8'))
  policy.set('offline', true)
  policy.set('storeDir', join(profile.cwd, 'store'))
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), String(policy))
  const blocked = await manager.installLocalBundle(tarball, { enabled: false })
  expect(blocked, JSON.stringify(blocked)).toMatchObject({ application: 'failed', packageResult: { kind: 'build-blocked' } })
  expect(blocked.pendingBuilds).toHaveLength(1)
  const built = join(dir, 'node_modules', 'approval-fixture-addon', 'built.txt')
  expect(existsSync(built)).toBe(false)
  expect(readProfileManifest('test', dir).dependencies?.['approval-fixture-addon']).toBeUndefined()
  const allowed = await manager.installLocalBundle(tarball, { enabled: false, approvedBuilds: blocked.pendingBuilds! })
  expect(allowed, JSON.stringify(allowed)).toMatchObject({ application: 'restart-required', packageResult: { exitCode: 0 } })
  expect(readFileSync(built, 'utf8')).toBe('built')
})

it.each(['[', 'allowBuilds: false\n'])('preserves pnpm diagnostics when pending approvals cannot be read: %s', async (policy) => {
  const { manager, dir } = await fixture()
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), policy)
  const run = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({ exitCode: 1, output: 'original pnpm failure', truncated: false, logPath: '/log' })
  onTestFinished(() => { run.mockRestore() })
  expect(await manager.installBundle('addon')).toMatchObject({ application: 'failed', error: { diagnostic: 'original pnpm failure' } })
})

it('unloads before removing packages and retries inactive dependencies whose files are missing', async () => {
  const { manager, dir, ctx } = await fixture()
  const remove = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    await ctx.hmr.runExclusive(async () => {
      expect([...ctx.loader.entries()].some(row => row.id === 'include:managed')).toBe(false)
    })
    return { exitCode: 1, output: 'removal failed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { remove.mockRestore() })
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: true, application: 'failed', packageResult: { exitCode: 1 } })
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
  expect((await manager.listBundles()).find(row => row.name === 'extra')?.enabled).toBe(false)
  rmSync(join(dir, 'node_modules', 'extra'), { recursive: true })
  remove.mockImplementationOnce(async () => {
    const manifest = readProfileManifest('test', dir)
    delete manifest.dependencies?.extra
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'removed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: true, application: 'applied' })
  expect((await manager.listBundles()).some(row => row.name === 'extra')).toBe(false)
})

it('treats a terminated run that trapped the signal and exited zero as a failure', async () => {
  const { manager, dir } = await fixture()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    // pnpm rewrote the manifest before it trapped the manager's signal.
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, half: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installing\n', truncated: false, logPath: join(dir, 'pnpm.log'), timedOut: true }
  })
  onTestFinished(() => { install.mockRestore() })
  const result = await manager.installBundle('half', { enabled: false })
  expect(result).toMatchObject({ application: 'failed', packageResult: { exitCode: 0, timedOut: true, kind: 'timeout' } })
  // The half-written dependency goes back, and nothing is activated.
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
  expect((await manager.listBundles()).some(row => row.name === 'half')).toBe(false)
})

it('reports a terminated removal as failed even when pnpm exited zero', async () => {
  const { manager, dir } = await fixture()
  const remove = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    // The unload already happened, so the removal is reported through its own run.
    const manifest = readProfileManifest('test', dir)
    delete manifest.dependencies?.extra
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'removing\n', truncated: false, logPath: join(dir, 'pnpm.log'), timedOut: true }
  })
  onTestFinished(() => { remove.mockRestore() })
  expect(await manager.removeBundle('extra')).toMatchObject({
    application: 'failed', packageResult: { exitCode: 0, timedOut: true, kind: 'timeout' },
  })
})

it('restores the manifest and lockfile after a failed package run, classifying the failure', async () => {
  const { manager, dir } = await fixture()
  const lockPath = join(dir, 'pnpm-lock.yaml')
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, partial: '1' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    writeFileSync(lockPath, 'partial lockfile\n')
    return { exitCode: 42, output: 'ERR_PNPM_META_FETCH_FAIL  GET https://registry/partial: ENOTFOUND', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  expect(await manager.installBundle('partial')).toMatchObject({
    changed: false, application: 'failed', stage: 'install', target: 'partial',
    error: { code: 'operation-error', diagnostic: expect.stringContaining('ENOTFOUND') as string },
    packageResult: { exitCode: 42, kind: 'network' },
  })
  expect(install).toHaveBeenCalledOnce()
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
  // A lockfile the run created is removed; one that existed is put back.
  expect(existsSync(lockPath)).toBe(false)
  writeFileSync(lockPath, 'original lockfile\n')
  expect(await manager.installBundle('partial')).toMatchObject({ changed: false, application: 'failed' })
  expect(readFileSync(lockPath, 'utf8')).toBe('original lockfile\n')
  expect((await manager.listBundles()).some(row => row.name === 'partial')).toBe(false)
  expect(install).toHaveBeenCalledTimes(2)
})

it('keeps saved changes after activation failure and allows a corrected configuration to retry', async () => {
  const { manager, dir } = await fixture()
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: managed\n  disabled: true\n  config: { fail: true }\n')
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, true)).toMatchObject({ changed: true, application: 'failed' })
  expect(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8')).toContain('disabled: false')
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: managed\n  disabled: true\n  config: { fail: false }\n')
  const result = await manager.setPluginEnabled(id, true)
  expect(result, JSON.stringify(result)).toMatchObject({ application: 'applied' })
})


it('reports a selected plain dependency as a problem, omits an unselected one, and reports missing versions', async () => {
  const { manager, dir, profile } = await fixture()
  writeFileSync(profile.installAnchor, '{}')
  writeFileSync(join(dir, 'node_modules', 'extra', 'package.json'), '{"name":"extra"}')
  expect((await manager.listBundles()).find(row => row.name === 'extra')).toMatchObject({ enabled: true, error: { code: 'not-bundle' } })
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({ application: 'applied' })
  // Switched off, a dependency without a bundle patch is a library the page has no business with.
  expect((await manager.listBundles()).some(row => row.name === 'extra')).toBe(false)
  expect(await manager.setBundleEnabled('extra', true)).toMatchObject({ changed: false, application: 'failed' })
  writeFileSync(join(dir, 'node_modules', 'core', 'package.json'), '{"name":"core","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}')
  expect((await manager.listBundles())[0]?.version).toBeUndefined()
  writeFileSync(join(dir, 'package.json'), '{}')
  expect((await manager.listBundles()).filter(bundle => bundle.installTarget === undefined)).toEqual([])
  expect(await manager.setBundleEnabled('unknown', false)).toMatchObject({ application: 'failed' })
  writeFileSync(profile.installAnchor, '{"dependencies":{"missing-builtin":"1"}}')
  expect((await manager.listBundles()).filter(bundle => bundle.installTarget === undefined)).toEqual([])
})

it('refuses management bundle disablement and permits repeated bundle selections', async () => {
  const { manager } = await fixture()
  expect(await manager.setBundleEnabled('core', false)).toMatchObject({ application: 'failed', changed: false })
  expect(await manager.setBundleEnabled('extra', true)).toMatchObject({ application: 'applied', changed: false })
})

it.each([
  '@deepseek-ai/dsh-host-plugin-inventory',
  '@deepseek-ai/dsh-typert-registry',
  '@deepseek-ai/dsh-api-remotes',
  '@deepseek-ai/dsh-api-remote-access',
])('protects the management dependency %s and its containing bundle', async (name) => {
  const { ctx, manager, bundle, profile, dir } = await fixture('startup')
  bundle('extra', [{ id: 'dependency', name, disabled: true }])
  await reconcileProfilePatches(ctx, readProfilePatches('test', profile), 'test')
  const entry = (await manager.listPlugins()).find(row => row.moduleName === name)!
  expect(entry).toMatchObject({ readOnlyReason: 'management-required' })
  const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
  const patch = readFileSync(profile.patchPath, 'utf8')
  expect(await manager.setPluginEnabled(entry.entryId, false)).toMatchObject({
    changed: false, application: 'failed', error: { code: 'management-required' },
  })
  expect((await manager.listBundles()).find(row => row.name === 'extra')).toMatchObject({
    removable: false, readOnlyReason: 'management-required',
  })
  expect(await manager.setBundleEnabled('extra', false)).toMatchObject({
    changed: false, application: 'failed', error: { code: 'management-required' },
  })
  expect(await manager.removeBundle('extra')).toMatchObject({
    changed: false, application: 'failed', error: { code: 'not-removable' },
  })
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(manifest)
  expect(readFileSync(profile.patchPath, 'utf8')).toBe(patch)
})

it('addresses children inside profile groups and marks ambiguous ids read-only', async () => {
  const { manager, bundle, profile } = await fixture('live', false, (ctx) => { ctx.loader.builtins.group = Group })
  bundle('grouped', [{ id: 'group', name: 'cordis:group', group: true,
    config: [{ id: 'child', name: './plugin.mjs', config: { service: 'child' } }] }])
  expect(await manager.setBundleEnabled('grouped', true)).toMatchObject({ application: 'applied' })
  expect((await manager.listPlugins()).find(row => row.patchId === 'child')).toBeDefined()
  expect((await manager.listBundles()).find(item => item.name === 'grouped')?.rows.map(row => row.rowId)).toEqual(['child'])
  const entries = composeEntries([readProfilePatches('test', profile)])
  const duplicate = entries.find(row => row.id === 'managed')!
  writeFileSync(profile.patchPath, JSON.stringify([{ insert: [duplicate] }]))
  expect((await manager.listPlugins()).find(row => row.entryId === 'include:managed')?.readOnlyReason).toBe('unaddressable')
})

it.each(['', '-g'])('rejects an invalid installation spec before calling pnpm: %j', async (spec) => {
  const { manager } = await fixture()
  expect(await manager.installBundle(spec)).toMatchObject({ changed: false, application: 'failed', error: { code: 'invalid-spec' } })
})

it('restores the manifest when the package pnpm added declares no bundle', async () => {
  const { manager, dir, bundle } = await fixture()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    bundle('plain', [])
    writeFileSync(join(dir, 'node_modules', 'plain', 'package.json'), '{"name":"plain"}')
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, plain: '1' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installBundle('plain')).toMatchObject({
    changed: false, application: 'failed', stage: 'install', error: { code: 'not-bundle' }, packageResult: { exitCode: 0 },
  })
  // The manifest is put back rather than cleaned through another pnpm run.
  expect(install).toHaveBeenCalledOnce()
  expect(readProfileManifest('test', dir)).toMatchObject({ dependencies: { extra: '1.0.0' }, dsh: { profile: { bundles: ['core', 'extra'] } } })
  expect((await manager.listBundles()).some(row => row.name === 'plain')).toBe(false)
})

it('refuses to install over an installed package, by name or local directory, without running pnpm', async () => {
  const { manager, dir } = await fixture()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({ exitCode: 0, output: '', truncated: false, logPath: '/operation.log' })
  onTestFinished(() => { install.mockRestore() })
  const workspace = join(dir, 'pnpm-workspace.yaml')
  const settings = existsSync(workspace) ? readFileSync(workspace, 'utf8') : undefined
  // A refused install's script approvals write nothing.
  for (const result of [
    await manager.installBundle('extra'), await manager.installBundle('extra@1.0.0', { approvedBuilds: ['native-provider'] }),
    await manager.installLocalBundle(join(dir, 'node_modules', 'extra')),
  ]) {
    expect(result).toMatchObject({ application: 'failed', stage: 'install', changed: false, error: { code: 'already-installed' } })
  }
  expect(existsSync(workspace) ? readFileSync(workspace, 'utf8') : undefined).toBe(settings)
  expect(install).not.toHaveBeenCalled()
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
})

it('installs only what SoleAPI reviewed or the installation offers, refusing every other source before pnpm runs', async () => {
  const { manager, dir, profile, review } = await fixture()
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const install = vi.spyOn(operations, 'runProfilePnpm')
  onTestFinished(() => { install.mockRestore() })
  for (const spec of [
    join(profile.home, 'dev', 'dsh-local'), `link:${join(dir, 'node_modules', 'extra')}`, join(profile.home, 'pack.tgz'),
    'https://cdn.example.com/x/dsh-x-1.0.0.tgz', 'github:acme/dsh-remote', 'git+https://git.example/team/sub/extra.git#main',
    'dsh-alias@npm:left-pad@1.3.0', './relative', '', '-g',
  ]) {
    expect(await manager.installBundle(spec), spec).toMatchObject({ application: 'failed', changed: false, stage: 'install', error: { code: 'invalid-spec' } })
  }
  const calls = review.mock.calls.length
  review.mockResolvedValueOnce({ status: 'refused', problem: 'not-reviewed', reason: 'left-pad is not a plugin reviewed on SoleAPI' })
  expect(await manager.installBundle('left-pad')).toMatchObject({ application: 'failed', changed: false, error: { code: 'not-reviewed' } })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'not-found', reason: 'SoleAPI does not offer withdrawn now' })
  expect(await manager.installBundle('withdrawn')).toMatchObject({ application: 'failed', error: { code: 'not-reviewed' } })
  expect(await manager.installBundle('dsh-x@2')).toMatchObject({ application: 'failed', error: { code: 'not-reviewed' } })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'network', reason: 'https://soleapi.com/api/public/plugins/npm/far: fetch failed' })
  expect(await manager.installBundle('far')).toMatchObject({
    application: 'failed', error: { code: 'operation-error', diagnostic: 'https://soleapi.com/api/public/plugins/npm/far: fetch failed' },
  })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'unknown', reason: 'HTTP 418' })
  expect(await manager.installBundle('odd')).toMatchObject({ application: 'failed', error: { code: 'operation-error', diagnostic: 'HTTP 418' } })
  expect(review).toHaveBeenCalledTimes(calls + 5)
  // A relative local directory installs nothing either.
  expect(await manager.installLocalBundle('dev/dsh-local')).toMatchObject({ application: 'failed', changed: false, error: { code: 'invalid-spec' } })
  expect(install).not.toHaveBeenCalled()
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
})

it('keeps a valid installed bundle when its subsequent activation fails', async () => {
  const { manager, dir, bundle } = await fixture()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    bundle('broken', [{ id: 'broken', name: './plugin.mjs', config: { fail: true } }])
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, broken: '1' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/operation.log' }
  })
  onTestFinished(() => { install.mockRestore() })
  const result = await manager.installBundle('broken')
  expect(result).toMatchObject({ application: 'failed', stage: 'enable', target: 'broken', bundle: 'broken', packageResult: { exitCode: 0 } })
  expect(install).toHaveBeenCalledOnce()
  expect((await manager.listBundles()).find(row => row.name === 'broken')).toMatchObject({ enabled: true, removable: true })
})

it('returns unchanged failures as warnings while toggling and removing another bundle', async () => {
  const { manager, dir, bundle, ctx } = await fixture()
  bundle('broken', [
    { id: 'broken', name: './plugin.mjs', config: { fail: true } },
    { id: 'missing', name: './missing.mjs' },
    { id: 'pending', name: './pending.mjs' },
  ])
  writeFileSync(join(dir, 'node_modules/broken/pending.mjs'), 'export const inject = ["unavailable"]; export function apply() {}')
  expect(await manager.setBundleEnabled('broken', true)).toMatchObject({ application: 'failed' })
  const brokenId = (await manager.listPlugins()).find(row => row.patchId === 'broken')!.entryId
  expect(await manager.setPluginEnabled(brokenId, true)).toMatchObject({ application: 'failed' })
  expect(await manager.setBundleEnabled('broken', true)).toMatchObject({ application: 'failed' })
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  const changed = await manager.setPluginEnabled(id, false)
  expect(changed).toMatchObject({ application: 'applied' })
  expect(changed.warnings).toHaveLength(3)
  expect(await manager.setPluginEnabled(id, true)).toMatchObject({ application: 'applied' })
  const remove = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    expect([...ctx.loader.entries()].some(row => row.id === 'include:managed')).toBe(false)
    const manifest = readProfileManifest('test', dir)
    delete manifest.dependencies?.extra
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/operation.log' }
  })
  onTestFinished(() => { remove.mockRestore() })
  const removed = await manager.removeBundle('extra')
  expect(removed.application).toBe('applied')
  expect(removed.warnings).toHaveLength(3)
  expect(remove).toHaveBeenCalledOnce()
})

it('recognizes a repeated installation without HMR that leaves the saved dependency as it was', async () => {
  const { manager, dir } = await fixture('startup')
  const install = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({ exitCode: 0, output: '', truncated: false, logPath: join(dir, 'pnpm.log') })
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installLocalBundle(join(dir, 'node_modules', 'extra'), { enabled: false }))
    .toMatchObject({ changed: false, application: 'restart-required', bundle: 'extra', enabled: false })
  expect(install.mock.calls[0]?.[1]).toEqual(['add', join(dir, 'node_modules', 'extra')])
})

it('reports ambiguous package changes as failures', async () => {
  const { manager, dir } = await fixture()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({ exitCode: 0, output: '', truncated: false, logPath: join(dir, 'pnpm.log') })
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installBundle('extra-long@1')).toMatchObject({ changed: false, application: 'failed', error: { code: 'ambiguous-install' } })
  install.mockImplementationOnce(async () => {
    writeFileSync(join(dir, 'package.json'), '{}')
    return { exitCode: 0, output: '', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  expect(await manager.installBundle('unknown')).toMatchObject({ changed: false, application: 'failed', error: { code: 'ambiguous-install' } })
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
})

it('streams pnpm output, reports the installation phases, and names the installed bundle', async () => {
  const { ctx, manager, dir, bundle } = await fixture()
  const chunks: PluginInstallLogChunk[] = []
  const phases: PluginInstallProgress[] = []
  const changes: PluginChange[] = []
  ctx.on('plugin-manager/install-log', (chunk) => { chunks.push(chunk) })
  ctx.on('plugin-manager/install-state', (progress) => { phases.push(progress) })
  ctx.on('plugin-manager/changed', (change) => { changes.push(change) })
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_context, args, options) => {
    options.onOutput?.('Progress: resolved 1\n', 'stdout')
    options.onOutput?.('warning\n', 'stderr')
    const name = addedName(args)
    bundle(name, [{ id: name, name: './plugin.mjs', config: { service: name } }])
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  const requestId = 'f2340b6d-40bb-46b7-8b94-217bdf5010bd' as PluginInstallRequestId
  expect(await manager.installBundle('streamed', { enabled: false, requestId })).toMatchObject({ application: 'applied', changed: true, bundle: 'streamed' })
  expect(install).toHaveBeenCalledWith(expect.objectContaining({ profile: 'test' }), reviewedArgs('streamed'),
    expect.objectContaining({ command: 'pnpm', execution: 'service', expected: { name: 'streamed', version: '1.0.0' } }))
  const jobId = chunks[0]?.jobId
  const argv = ['pnpm', ...reviewedArgs('streamed')]
  expect(chunks).toEqual([
    { requestId, jobId, argv, cwd: dir, stream: 'stdout', text: 'Progress: resolved 1\n' },
    { requestId, jobId, argv, cwd: dir, stream: 'stderr', text: 'warning\n' },
    { requestId, jobId, argv, cwd: dir, stream: 'stdout', text: '', exitCode: 0 },
  ])
  expect(phases).toEqual([{ requestId, phase: 'installing' }, { requestId, phase: 'applying' }])
  expect(changes).toEqual([{ reason: 'install' }])
  // A run without a request id streams too, unidentified.
  await manager.removeBundle('streamed')
  expect(chunks.at(-1)).toMatchObject({ argv: ['pnpm', 'remove', 'streamed', `--config.registry=${REGISTRY}`], stream: 'stdout', exitCode: 0 })
  expect(chunks.at(-1)).not.toHaveProperty('requestId')
  expect(changes).toEqual([{ reason: 'install' }, { reason: 'remove' }])
})

it('stops a run on request, restores the files, and answers not-running or too-late otherwise', async () => {
  const { ctx, manager, dir, bundle } = await fixture()
  const phases: PluginInstallProgress[] = []
  ctx.on('plugin-manager/install-state', (progress) => { phases.push(progress) })
  const started = Promise.withResolvers<undefined>()
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_context, _args, options) => {
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, slow: '1' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    started.resolve(undefined)
    await new Promise<undefined>((resolve) => { options.signal?.addEventListener('abort', () => { resolve(undefined) }, { once: true }) })
    return { exitCode: 1, output: 'killed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  const requestId = 'f2340b6d-40bb-46b7-8b94-217bdf5010bd' as PluginInstallRequestId
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const run = manager.installBundle('slow', { requestId })
  await started.promise
  const recoveredCancellation = manager.waitForInstall(requestId)
  expect(await manager.waitForInstall('missing' as PluginInstallRequestId)).toBeNull()
  expect(await manager.cancelInstall('00000000-0000-4000-8000-000000000000' as PluginInstallRequestId)).toEqual({ status: 'not-running' })
  expect(await manager.cancelInstall(requestId)).toEqual({ status: 'cancelled' })
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
  const cancelled = await run
  expect(await recoveredCancellation).toEqual(cancelled)
  expect(await manager.waitForInstall(requestId)).toBeNull()
  expect(cancelled).toMatchObject({ application: 'cancelled', changed: false, stage: 'install', packageResult: { exitCode: 1 } })
  expect(cancelled.error).toBeUndefined()
  expect(phases).toEqual([{ requestId, phase: 'installing' }, { requestId, phase: 'cancelling' }])
  expect(await manager.cancelInstall(requestId)).toEqual({ status: 'not-running' })
  // Once pnpm has exited and the bundle is being applied, the run cannot be stopped.
  install.mockImplementation(async (_context, args) => {
    const name = addedName(args)
    bundle(name, [{ id: name, name: './plugin.mjs', config: { service: name } }])
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  let tooLate: Promise<unknown> | undefined
  let recoveredApplication: Promise<unknown> | undefined
  ctx.on('plugin-manager/install-state', (progress) => {
    if (progress.phase !== 'applying') return
    tooLate = manager.cancelInstall(progress.requestId)
    recoveredApplication = manager.waitForInstall(progress.requestId)
  })
  expect(await manager.installBundle('late', { requestId })).toMatchObject({ application: 'applied', bundle: 'late' })
  expect(await tooLate).toEqual({ status: 'too-late' })
  expect(await recoveredApplication).toMatchObject({ application: 'applied', bundle: 'late' })
  // A request aborted before its turn under the lock never starts pnpm.
  const early = manager.installBundle('never', { requestId })
  const queued = manager.installBundle('after', { requestId: '11111111-1111-4111-8111-111111111111' as PluginInstallRequestId })
  expect(await manager.cancelInstall('11111111-1111-4111-8111-111111111111' as PluginInstallRequestId)).toEqual({ status: 'cancelled' })
  await early
  expect(await queued).toMatchObject({ application: 'cancelled', changed: false })
})

it('reads what a spec names before installing it, from SoleAPI and the Official catalog only', async () => {
  const { manager, dir, profile, review } = await fixture(undefined, false, undefined, { inspectTimeoutMs: 1000 })
  review.mockResolvedValueOnce(reviewedAnswer('dsh-x', { '1.0.0': {}, '1.4.2': { description: 'A sidebar.' } }))
  expect(await manager.inspect('dsh-x')).toEqual({ status: 'accepted', name: 'dsh-x', version: '1.4.2', description: 'A sidebar.' })
  expect(review).toHaveBeenLastCalledWith(REGISTRY, 'dsh-x', expect.objectContaining({ timeoutMs: 1000 }))
  const signal = AbortSignal.abort()
  review.mockResolvedValueOnce(reviewedAnswer('dsh-lib', { '1.0.0': {}, '1.1.0': { dsh: null } }))
  expect(await manager.inspect('dsh-lib@^1', signal)).toEqual({ status: 'refused', problem: 'not-a-bundle', reason: 'dsh-lib declares no dsh.bundle' })
  expect(review).toHaveBeenLastCalledWith(REGISTRY, 'dsh-lib', expect.objectContaining({ timeoutMs: 1000, signal }))
  // An empty description is no description.
  review.mockResolvedValueOnce(reviewedAnswer('dsh-bare', { '0.0.1': { description: '' } }))
  expect(await manager.inspect('dsh-bare')).toEqual({ status: 'accepted', name: 'dsh-bare', version: '0.0.1' })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'not-reviewed', reason: 'left-pad is not a plugin reviewed on SoleAPI' })
  expect(await manager.inspect('left-pad')).toEqual({ status: 'refused', problem: 'not-reviewed', reason: 'left-pad is not a plugin reviewed on SoleAPI' })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'network', reason: 'unreachable' })
  expect(await manager.inspect('far')).toEqual({ status: 'refused', problem: 'network', reason: 'unreachable' })
  expect(await manager.inspect('dsh-x@9')).toEqual({ status: 'refused', problem: 'not-found', reason: 'SoleAPI offers no version of dsh-x matching 9' })
  // What is installed, or supplied by the installation, is refused.
  expect(await manager.inspect('extra')).toEqual({ status: 'refused', problem: 'already-installed', reason: 'extra is already installed' })
  // Every other source is refused before SoleAPI is asked.
  const calls = review.mock.calls.length
  for (const spec of ['./relative', 'github:acme/dsh-remote', join(profile.home, 'pack.tgz'), join(profile.home, 'dev', 'dsh-local'), 'dsh-alias@npm:left-pad@1']) {
    expect(await manager.inspect(spec), spec).toMatchObject({ status: 'refused', problem: 'invalid-spec' })
  }
  expect(review).toHaveBeenCalledTimes(calls)
  // A profile and an installation that list nothing know nothing.
  writeFileSync(join(dir, 'package.json'), '{}')
  writeFileSync(profile.installAnchor, '{}')
  expect(await manager.inspect('core')).toEqual({ status: 'accepted', name: 'core', version: '1.0.0' })
})

it('announces each manager operation as a change, and a patch generation applied outside it not at all', async () => {
  const { ctx, manager, profile } = await fixture('startup')
  const changes: PluginChange[] = []
  ctx.on('plugin-manager/changed', (change) => { changes.push(change) })
  await reconcileProfilePatches(ctx, readProfilePatches('test', profile), 'test')
  expect(changes).toEqual([])
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  await manager.setPluginEnabled(id, false)
  expect(changes).toEqual([{ reason: 'plugin' }])
  await manager.setBundleEnabled('extra', false)
  expect(changes).toEqual([{ reason: 'plugin' }, { reason: 'bundle' }])
})

it('handles missing patch files and retains non-Error package diagnostics', async () => {
  const { manager, dir } = await fixture()
  rmSync(join(dir, 'cordis.patch.yml'))
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ changed: true, application: 'applied' })
  const install = vi.spyOn(operations, 'runProfilePnpm').mockRejectedValueOnce('pnpm rejected operation')
  onTestFinished(() => { install.mockRestore() })
  expect(await manager.installBundle('new')).toMatchObject({ changed: false, application: 'failed', error: { code: 'operation-error', diagnostic: 'pnpm rejected operation' } })
  rmSync(join(dir, 'cordis.patch.yml'))
  mkdirSync(join(dir, 'cordis.patch.yml'))
  await expect(manager.setPluginEnabled(id, true)).rejects.toThrow()
})

it('applies a manager change through the active HMR service', async () => {
  const { manager } = await fixture()
  const id = (await manager.listPlugins()).find(row => row.patchId === 'managed')!.entryId
  expect(await manager.setPluginEnabled(id, false)).toMatchObject({ changed: true, application: 'applied' })
  expect((await manager.listPlugins()).find(row => row.entryId === id)?.enabled).toBe(false)
})

it('refuses removal of a hot-installed bundle after HMR is disabled', async () => {
  const { ctx, manager, dir, bundle, stopHmr } = await fixture()
  bundle('later', [{ id: 'later', name: './plugin.mjs', config: { service: 'laterProbe' } }])
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, later: '1' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  expect(await manager.setBundleEnabled('later', true)).toMatchObject({ application: 'applied' })
  await stopHmr()
  expect(ctx.get('hmr')).toBeUndefined()
  expect(await manager.setBundleEnabled('later', false)).toMatchObject({ application: 'restart-required' })
  expect(ctx.get('laterProbe')).toBe(true)
  expect(await manager.removeBundle('later')).toMatchObject({ changed: false, application: 'failed' })
})

it.each(OPTIONAL_BUNDLES)('offers %s switched off and never removable', async (offered) => {
  const { manager, profile } = await fixture()
  // The launcher names the bundles the installation ships; the fixture supplies one of them from the
  // installation's own node_modules, which the resolver consults before the profile's and before the repository's.
  const supplied = join(profile.home, 'node_modules', offered)
  mkdirSync(supplied, { recursive: true })
  writeFileSync(join(supplied, 'package.json'), JSON.stringify({
    name: offered, version: '3.0.0', description: 'Package one-liner.', dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(supplied, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'offered-row', name: './plugin.mjs', config: { service: 'offeredProbe' } }] }]))
  writeFileSync(join(supplied, 'plugin.mjs'), 'export function apply(ctx, config) { ctx.provide(config?.service ?? "offeredProbe", true) }\n')
  writeFileSync(profile.installAnchor, JSON.stringify({ name: 'installation', dependencies: { [offered]: '3.0.0' } }))
  expect((await manager.listBundles()).find(row => row.name === offered)).toEqual({
    name: offered, version: '3.0.0', description: 'Package one-liner.',
    meta: { title: offered, description: 'Package one-liner.' },
    enabled: false, installed: false, official: true, availability: 'installation', optional: true, removable: false,
    rows: [{ rowId: 'offered-row', moduleName: pathToFileURL(join(supplied, 'plugin.mjs')).href }], overrides: [],
  })
  expect(await manager.setBundleEnabled(offered, true)).toMatchObject({ application: 'applied' })
  expect((await manager.listBundles()).find(row => row.name === offered)).toMatchObject({ enabled: true, optional: true, removable: false })
  expect(await manager.removeBundle(offered)).toMatchObject({ changed: false, application: 'failed' })
})

it('offers a shipped bundle the web template selects on the Official tab to profiles that predate it', async () => {
  const shipped = '@deepseek-ai/dsh-image-generation'
  expect(PROFILE_TEMPLATES.web!.bundles).toContain(shipped)
  const { manager, profile } = await fixture()
  const supplied = join(profile.home, 'node_modules', shipped)
  mkdirSync(supplied, { recursive: true })
  writeFileSync(join(supplied, 'package.json'), JSON.stringify({
    name: shipped, version: '3.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(supplied, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'shipped-row', name: './plugin.mjs' }] }]))
  writeFileSync(join(supplied, 'plugin.mjs'), 'export function apply(ctx) { ctx.provide("shippedProbe", true) }\n')
  writeFileSync(profile.installAnchor, JSON.stringify({ name: 'installation', dependencies: { [shipped]: '3.0.0' } }))
  expect((await manager.listBundles()).find(row => row.name === shipped))
    .toMatchObject({ enabled: false, installed: false, official: true, optional: false, removable: false })
  expect(await manager.setBundleEnabled(shipped, true)).toMatchObject({ application: 'applied' })
  expect((await manager.listBundles()).find(row => row.name === shipped)).toMatchObject({ enabled: true, official: true, removable: false })
})

it('removes a selected bundle no dependency holds by deselecting it without pnpm', async () => {
  const { manager, dir } = await fixture()
  const manifest = readProfileManifest('test', dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    ...manifest, dsh: { profile: { bundles: [...manifest.dsh?.profile?.bundles ?? [], 'retired'] } },
  }))
  expect((await manager.listBundles()).find(row => row.name === 'retired')).toMatchObject({
    enabled: true, installed: false, official: false, availability: 'missing', optional: false, removable: true, error: { code: 'operation-error' },
  })
  const pnpm = vi.spyOn(operations, 'runProfilePnpm')
  onTestFinished(() => { pnpm.mockRestore() })
  expect(await manager.removeBundle('retired')).toMatchObject({ changed: true, application: 'applied' })
  expect(pnpm).not.toHaveBeenCalled()
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain('retired')
  expect((await manager.listBundles()).some(row => row.name === 'retired')).toBe(false)
})

it('omits installation-owned plain packages from the bundle inventory', async () => {
  const { manager, dir, profile, bundle } = await fixture()
  bundle('installation-plain', [])
  writeFileSync(join(dir, 'node_modules/installation-plain/package.json'), '{"name":"installation-plain"}')
  writeFileSync(profile.installAnchor, '{"dependencies":{"installation-plain":"1"}}')
  expect((await manager.listBundles()).some(row => row.name === 'installation-plain')).toBe(false)
})

it('does not delete a bundle retained by a higher-priority overlay', async () => {
  const { ctx, manager, overlayPath, dir } = await fixture()
  const entry = [...ctx.loader.entries()].find(row => row.id === 'include:managed')!
  const retained: PatchOptions[] = [{ insert: [{ ...entry.options }] }]
  writeFileSync(overlayPath, JSON.stringify(retained))
  const remove = vi.spyOn(operations, 'runProfilePnpm')
  onTestFinished(() => { remove.mockRestore() })
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: true, application: 'failed', error: { code: 'bundle-in-use' } })
  expect(await manager.removeBundle('extra')).toMatchObject({ changed: false, application: 'failed', error: { code: 'bundle-in-use' } })
  expect(remove).not.toHaveBeenCalled()
  expect(readProfileManifest('test', dir).dependencies).toEqual({ extra: '1.0.0' })
  expect(ctx.get('managedProbe')).toBe(true)
})

it('applies watched configuration while pnpm installation is still running', async () => {
  const { ctx, manager, dir, profile, bundle } = await fixture()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    entered.resolve(undefined)
    await release.promise
    bundle('new-bundle', [])
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, 'new-bundle': '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  const installing = manager.installBundle('new-bundle')
  onTestFinished(async () => { release.resolve(undefined); await installing; pnpm.mockRestore() })
  await entered.promise
  writeFileSync(profile.patchPath, '- id: managed\n  disabled: true\n')
  await vi.waitFor(() => { expect(ctx.get('managedProbe')).toBeUndefined() }, { timeout: 10000 })
  expect(pnpm).toHaveBeenCalledOnce()
  release.resolve(undefined)
  expect(await installing).toMatchObject({ application: 'applied', changed: true })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toEqual(['core', 'extra', 'new-bundle'])
  expect(ctx.get('managedProbe')).toBeUndefined()
})

it('installs and removes with the bundled pnpm when PATH contains no pnpm', async () => {
  const pnpm = fileURLToPath(new URL('../../../../apps/desktop/node_modules/pnpm/bin/pnpm.mjs', import.meta.url))
  const { manager, dir } = await fixture('startup', false, undefined, { pnpmCommand: 'must-not-be-used' }, {
    command: process.execPath, args: ['--expose-internals', pnpm], env: { PATH: '', ELECTRON_RUN_AS_NODE: '1' },
  })
  const target = join(dir, 'local-bundle')
  mkdirSync(target)
  writeFileSync(join(target, 'package.json'), JSON.stringify({ name: '@test/desktop-manager', version: '1.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(target, 'cordis.patch.yml'), '[]\n')
  // Fixture-only packages need no registry resolution during this local install.
  const manifest = readProfileManifest('test', dir)
  delete manifest.dependencies
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const installed = await manager.installLocalBundle(target)
  expect(installed.error).toBeUndefined()
  expect(installed.packageResult?.exitCode).toBe(0)
  expect(readProfileManifest('test', dir).dependencies).toHaveProperty('@test/desktop-manager')
  const removed = await manager.removeBundle('@test/desktop-manager')
  expect(removed.error).toBeUndefined()
  expect(removed.packageResult?.exitCode).toBe(0)
  expect(readProfileManifest('test', dir).dependencies ?? {}).not.toHaveProperty('@test/desktop-manager')
})

it('bounds each package run with the configured silence timeout', async () => {
  const { manager } = await fixture('live', false, undefined, { idleTimeoutMs: 1234 })
  const install = vi.spyOn(operations, 'runProfilePnpm')
    .mockResolvedValue({ exitCode: 1, output: 'plain failure', truncated: false, logPath: '/dev/null' })
  onTestFinished(() => { install.mockRestore() })
  await manager.installBundle('quiet')
  expect(install.mock.calls[0]?.[2]).toMatchObject({ idleTimeoutMs: 1234 })
})

it('reports a stop that lands before a run starts, while SoleAPI is asked, as cancelled', async () => {
  const { manager, review } = await fixture()
  const requestId = 'f2340b6d-40bb-46b7-8b94-217bdf5010bd' as PluginInstallRequestId
  // The stop lands while the target is being resolved: the run after it must not start on a dead signal.
  review.mockImplementationOnce(async (_registry, name) => {
    void manager.cancelInstall(requestId)
    await Promise.resolve()
    return reviewedAnswer(name)
  })
  const install = vi.spyOn(operations, 'runProfilePnpm')
  onTestFinished(() => { install.mockRestore() })
  const result = await manager.installBundle('dsh-x', { requestId })
  expect(result).toMatchObject({ application: 'cancelled' })
  expect(result.error).toBeUndefined()
  expect(install).not.toHaveBeenCalled()
})

it.each(['live', 'startup'] as const)('requires exact risk acknowledgement and preserves exemptions in a %s profile', async (mode) => {
  const { manager, dir, ctx } = await fixture(mode, false, undefined, {}, undefined, (dir) => {
    const file = join(dir, 'node_modules', 'extra', 'package.json')
    const metadata = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    writeFileSync(file, JSON.stringify({ ...metadata, peerDependencies: { '@deepseek-ai/dsh': '999.0.0' } }))
  })
  const runtime = getDshRuntimeVersion()
  const managed = () => [...ctx.loader.entries()].find(entry => entry.id === 'include:managed')
  // The bundle's own peers are incompatible, so its whole layer is skipped and contributes no row.
  expect(managed()).toBeUndefined()
  expect((await manager.listBundles()).find(bundle => bundle.name === 'extra')?.error).toEqual({
    code: 'incompatible-version',
    incompatible: [{ name: 'extra', version: '1.0.0', runtimeVersion: runtime, requirements: { '@deepseek-ai/dsh': '999.0.0' } }],
  })
  expect(await manager.setBundleEnabled('extra', true)).toMatchObject({ changed: false, application: 'failed' })
  expect(await manager.setVersionExemption('extra@1.0.0', runtime, true)).toMatchObject({ changed: false, application: 'failed' })
  expect(manager.listVersionExemptions()).toEqual({ exemptions: {}, warnings: [] })
  expect(existsSync(join(dir, 'compatibility.json'))).toBe(false)
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  expect(await manager.setVersionExemption('extra@1.0.0', runtime, true, true)).toMatchObject({
    changed: true, application: mode === 'live' ? 'applied' : 'restart-required',
  })
  expect(manager.listVersionExemptions()).toEqual({ exemptions: { 'extra@1.0.0': [runtime] }, warnings: [] })
  // The grant is persisted only in the profile's compatibility file, never in its package manifest.
  expect(JSON.parse(readFileSync(join(dir, 'compatibility.json'), 'utf8'))).toEqual({ 'extra@1.0.0': [runtime] })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toEqual(['core', 'extra'])
  // `setVersionExemption` reconciles the profile itself, so a live tree re-admits the bundle here;
  // no manifest watch or Loader instrumentation participates. A startup-only profile keeps it out until restart.
  if (mode === 'live') expect(managed()?.fiber?.state).toBe(2)
  else expect(managed()).toBeUndefined()
  expect(await manager.setVersionExemption('extra@1.0.0', runtime, false)).toMatchObject({ changed: true })
  expect(facts.map(({ phase, target, version }) => ({ phase, target, version }))).toEqual([
    { phase: 'started', target: 'extra', version: '1.0.0' },
    { phase: 'settled', target: 'extra', version: '1.0.0' },
    { phase: 'started', target: 'extra', version: '1.0.0' },
    { phase: 'settled', target: 'extra', version: '1.0.0' },
  ])
  expect(manager.listVersionExemptions()).toEqual({ exemptions: {}, warnings: [] })
  expect(JSON.parse(readFileSync(join(dir, 'compatibility.json'), 'utf8'))).toEqual({})
  if (mode === 'live') expect(managed()).toBeUndefined()
})

it.each(['dsh-x', 'dsh-x@^2.0.0'])('retains the refused package identity for %s', async (spec) => {
  const { manager, ctx, review } = await fixture()
  review.mockResolvedValue(reviewedAnswer('dsh-x', { '1.0.0': {}, '2.0.0': {} }))
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  const incompatible = [{ name: 'dsh-x', version: '2.0.0', runtimeVersion: getDshRuntimeVersion(), requirements: { '@deepseek-ai/dsh': '999.0.0' } }]
  const install = vi.spyOn(operations, 'runProfilePnpm').mockResolvedValue({
    exitCode: 1, output: 'sole: installation rejected', truncated: false, logPath: 'pnpm.log', kind: 'unknown', incompatible,
  })
  onTestFinished(() => { install.mockRestore() })
  const result = await manager.installBundle(spec)
  expect(result).toMatchObject({ application: 'failed', changed: false, error: { code: 'incompatible-version', incompatible } })
  expect(install).toHaveBeenCalledTimes(1)
  expect(facts[0]).toMatchObject({ phase: 'started', target: 'dsh-x' })
  expect(facts[1]).toMatchObject({ phase: 'settled', target: 'dsh-x', version: '2.0.0', errorCode: 'incompatible-version' })
})

it.each([false, true])('rechecks installed bundle peers before accepting a disabled installation (exempted=%s)', async (exempted) => {
  const { manager, dir, bundle } = await fixture()
  if (exempted) await manager.setVersionExemption('incompatible@1.0.0', getDshRuntimeVersion(), true, true)
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const install = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    bundle('incompatible', [])
    const file = join(dir, 'node_modules', 'incompatible', 'package.json')
    const metadata = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    writeFileSync(file, JSON.stringify({ ...metadata, peerDependencies: { '@deepseek-ai/dsh': '<0.0.0' } }))
    const profile = readProfileManifest('test', dir)
    profile.dependencies = { ...profile.dependencies, incompatible: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(profile))
    return { exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') }
  })
  onTestFinished(() => { install.mockRestore() })
  const result = await manager.installBundle('incompatible', { enabled: false })
  expect(result).toMatchObject({ application: exempted ? 'applied' : 'failed', changed: exempted })
  if (!exempted) {
    expect(result.error).toMatchObject({ code: 'incompatible-version', incompatible: [{ name: 'incompatible', version: '1.0.0' }] })
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
  }
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toEqual(['core', 'extra'])
})

it('lists absent Official entries offline without resolving their packages or consulting registries', async () => {
  const { manager, review: registry } = await fixture()
  const resolve = vi.spyOn(operations, 'bundleManifest')
  onTestFinished(() => { resolve.mockRestore() })
  const bundles = await manager.listBundles()
  for (const entry of OFFICIAL_ON_DEMAND_CATALOG) {
    expect(bundles.filter(bundle => bundle.name === entry.packageName)).toHaveLength(1)
    expect(bundles.filter(bundle => bundle.name === entry.packageName)).toMatchObject([{
      name: entry.packageName, official: true, availability: 'missing', enabled: false, installed: false, optional: false,
      removable: false, rows: [], overrides: [], meta: entry.meta,
      ...entry.platforms !== undefined && !entry.platforms.includes(process.platform)
        ? { listedByDefault: false, error: { code: 'unsupported-platform', platforms: [...entry.platforms] } } : {},
      installTarget: { spec: `${entry.packageName}@${getDshRuntimeVersion()}`, version: getDshRuntimeVersion() },
    }])
    expect(resolve.mock.calls.some(([name]) => name === entry.packageName)).toBe(false)
  }
  expect(registry).not.toHaveBeenCalled()
})

it.each([false, true])('applies offline platform admission to an uninstalled Official bundle (selected=%s)', async (selected) => {
  const entry = OFFICIAL_ON_DEMAND_CATALOG[0]!
  const previous = Object.getOwnPropertyDescriptor(entry, 'platforms')
  onTestFinished(() => {
    if (previous === undefined) Reflect.deleteProperty(entry, 'platforms')
    else Object.defineProperty(entry, 'platforms', previous)
  })
  Object.defineProperty(entry, 'platforms', { configurable: true, value: [process.platform === 'darwin' ? 'linux' : 'darwin'] })
  const { manager, dir } = await fixture('startup')
  if (selected) {
    const manifest = readProfileManifest('test', dir)
    manifest.dsh!.profile!.bundles!.push(entry.packageName)
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  }
  expect((await manager.listBundles()).find(bundle => bundle.name === entry.packageName)).toMatchObject({
    installed: false, availability: 'missing', enabled: selected, listedByDefault: false,
    error: { code: 'unsupported-platform', platforms: [process.platform === 'darwin' ? 'linux' : 'darwin'] },
  })
  if (selected) {
    expect(await manager.setBundleEnabled(entry.packageName, false)).toMatchObject({ changed: true, enabled: false })
    expect(readProfileManifest('test', dir).dsh?.profile?.bundles).not.toContain(entry.packageName)
  }
})

it('distinguishes an unreadable profile dependency from an absent catalog selection', async () => {
  const { manager, dir, profile } = await fixture()
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const broken = join(profile.home, 'node_modules', name)
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, 'package.json'), '{')
  expect((await manager.listBundles()).find(bundle => bundle.name === name)).toMatchObject({
    official: true, installed: true, availability: 'missing', enabled: false, removable: true,
    source: `${name}@1.0.0`, error: { code: 'operation-error' },
  })
})

it('uses the generic exact installer and keeps an Official entry through on, off, and removal', async () => {
  const { manager, dir, bundle, profile, review } = await fixture()
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  const version = getDshRuntimeVersion()
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_dir, args) => {
    const manifest = readProfileManifest('test', dir)
    if (args[0] === 'add') {
      bundle(name, [{ id: 'official-probe', name: './plugin.mjs', config: { service: 'officialProbe' } }], profile.home)
      const packagePath = join(profile.home, 'node_modules', name, 'package.json')
      const packaged = JSON.parse(readFileSync(packagePath, 'utf8')) as Record<string, unknown>
      writeFileSync(packagePath, JSON.stringify({ ...packaged, version }))
      manifest.dependencies = { ...manifest.dependencies, [name]: version }
    } else {
      delete manifest.dependencies?.[name]
      rmSync(join(profile.home, 'node_modules', name), { recursive: true, force: true })
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/install.log' }
  })
  onTestFinished(() => { pnpm.mockRestore() })
  expect(await manager.installBundle(`${name}@${version}`)).toMatchObject({ application: 'applied', enabled: true })
  // The installation offers the Official target itself; SoleAPI is not asked for it.
  expect(pnpm.mock.calls[0]?.[1]).toEqual(reviewedArgs(name, version))
  expect(pnpm.mock.calls[0]?.[2]).toMatchObject({ expected: { name, version } })
  expect(review).not.toHaveBeenCalled()
  expect((await manager.listBundles()).find(item => item.name === name)).toMatchObject({ official: true, availability: 'profile', enabled: true, version })
  expect(await manager.setBundleEnabled(name, false)).toMatchObject({ application: 'applied' })
  expect(readProfileManifest('test', dir).dependencies?.[name]).toBe(version)
  expect(await manager.removeBundle(name)).toMatchObject({ application: 'applied' })
  expect(pnpm.mock.calls.at(-1)?.[1]).toEqual(['remove', name, `--config.registry=${REGISTRY}`])
  expect((await manager.listBundles()).filter(item => item.name === name)).toHaveLength(1)
  expect((await manager.listBundles()).find(item => item.name === name)).toMatchObject({ official: true, availability: 'missing', enabled: false, installed: false })
})

it('restores dependency and selection after an exact version is unavailable', async () => {
  const { manager, dir, bundle, profile } = await fixture()
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  bundle(name, [], profile.home)
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
  manifest.dsh!.profile!.bundles!.push(name)
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    writeFileSync(join(dir, 'package.json'), '{}')
    return { exitCode: 1, output: 'No matching version', truncated: false, logPath: '/install.log', kind: 'no-matching-version' }
  })
  onTestFinished(() => { pnpm.mockRestore() })
  expect(await manager.installBundle(`${name}@${getDshRuntimeVersion()}`)).toMatchObject({ application: 'failed', stage: 'install' })
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
})

it('retains a successful installation and saved selection when Official activation fails', async () => {
  const { manager, dir, bundle, profile } = await fixture()
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async () => {
    bundle(name, [{ id: 'official-probe', name: './plugin.mjs', config: { fail: true } }], profile.home)
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: getDshRuntimeVersion() }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/install.log' }
  })
  onTestFinished(() => { pnpm.mockRestore() })
  expect(await manager.installBundle(`${name}@${getDshRuntimeVersion()}`)).toMatchObject({ application: 'failed', stage: 'enable' })
  expect(readProfileManifest('test', dir).dsh?.profile?.bundles).toContain(name)
  expect(readProfileManifest('test', dir).dependencies?.[name]).toBe(getDshRuntimeVersion())
})

it('reports and removes a saved Official selection whose dependency is absent', async () => {
  const { manager, dir } = await fixture()
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  const manifest = readProfileManifest('test', dir)
  manifest.dsh!.profile!.bundles!.push(name)
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  expect((await manager.listBundles()).find(bundle => bundle.name === name)).toMatchObject({
    official: true, installed: false, availability: 'missing', enabled: true, removable: true, error: { code: 'not-bundle' },
  })
  const pnpm = vi.spyOn(operations, 'runProfilePnpm')
  onTestFinished(() => { pnpm.mockRestore() })
  expect(await manager.removeBundle(name)).toMatchObject({ application: 'applied' })
  expect(pnpm).not.toHaveBeenCalled()
  expect((await manager.listBundles()).find(bundle => bundle.name === name)).toMatchObject({ availability: 'missing', enabled: false })
})


it('keeps a broken installation-carried catalog entry visible with offline metadata', async () => {
  const { manager, profile } = await fixture()
  const entry = OFFICIAL_ON_DEMAND_CATALOG[0]!
  writeFileSync(profile.installAnchor, JSON.stringify({ name: 'installation', dependencies: { [entry.packageName]: '1.0.0' } }))
  const broken = join(profile.home, 'node_modules', entry.packageName)
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, 'package.json'), '{')
  expect((await manager.listBundles()).find(bundle => bundle.name === entry.packageName)).toMatchObject({
    official: true, availability: 'missing', enabled: false, installed: false, optional: false, removable: false,
    meta: entry.meta, installTarget: { version: getDshRuntimeVersion() }, error: { code: 'operation-error' },
  })
})


it('offers checkout links beside stale registry and other-checkout dependencies at the same version', async () => {
  const { manager, dir, bundle, profile } = await fixture('live', false, undefined, {}, undefined, undefined, true)
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  const version = getDshRuntimeVersion()
  const source = join(profile.home, 'packages', 'native', 'provider')
  mkdirSync(join(source, 'lib'), { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name, version, main: './lib/index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(source, 'lib', 'index.js'), 'export function apply() {}\n')
  writeFileSync(join(source, 'cordis.patch.yml'), '[]\n')
  bundle(name, [], profile.home)
  const installedManifest = join(profile.home, 'node_modules', name, 'package.json')
  writeFileSync(installedManifest, JSON.stringify({ ...JSON.parse(readFileSync(installedManifest, 'utf8')), version }))
  const target = { spec: `link:${source}`, version }
  expect((await manager.listBundles()).find(item => item.name === name)).toMatchObject({ availability: 'missing', installTarget: target })
  for (const spec of [version, 'link:../other-checkout/native', `link:${source}`]) {
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: spec }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    const listed = (await manager.listBundles()).find(item => item.name === name)
    expect(listed).toMatchObject({ version, official: true, availability: 'profile', installTarget: target })
    expect(listed?.source === listed?.installTarget?.spec).toBe(spec === `link:${source}`)
  }
})

it.each(['absent', 'bundle', 'not-bundle', 'unreadable'])('keeps a missing source bundle visible when its installed copy is %s', async (state) => {
  const { manager, dir, bundle, profile } = await fixture('live', false, undefined, {}, undefined, undefined, true)
  const name = OFFICIAL_ON_DEMAND_CATALOG[0]!.packageName
  if (state !== 'absent') {
    bundle(name, [], profile.home)
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: '1.0.0' }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    const file = join(profile.home, 'node_modules', name, 'package.json')
    if (state === 'not-bundle') writeFileSync(file, JSON.stringify({ name, version: '1.0.0' }))
    if (state === 'unreadable') writeFileSync(file, '{')
  }
  expect((await manager.listBundles()).find(item => item.name === name)).toMatchObject({
    official: true, error: { code: 'operation-error' },
  })
  expect((await manager.listBundles()).find(item => item.name === name)?.error?.diagnostic).toContain('restore the checkout')
  expect((await manager.listBundles()).find(item => item.name === name)?.installTarget).toBeUndefined()
})

const BUNDLE = { bundle: { patch: './cordis.patch.yml' } }

/** The `extra` versions the version tests offer; the installed copy is 1.0.0. */
const EXTRA_PACKUMENT: reviewed.Packument = {
  'dist-tags': { latest: '2.0.0', next: '1.2.0-beta.1' },
  'time': { '1.1.0': '2026-09-01T00:00:00.000Z', '2.0.0': '2026-10-10T00:00:00.000Z' },
  'versions': {
    '0.9.0': { name: 'extra', version: '0.9.0', dsh: BUNDLE },
    '1.0.0': { name: 'extra', version: '1.0.0', dsh: BUNDLE },
    '1.1.0': { name: 'extra', version: '1.1.0', deprecated: 'use 1.2.0', dsh: BUNDLE },
    '1.2.0-beta.1': { name: 'extra', version: '1.2.0-beta.1' },
    // An own `engines.dsh` decides compatibility alone, so its unmet peer range does not make this version incompatible.
    '1.2.0': { name: 'extra', version: '1.2.0', engines: { dsh: '>=0.0.0-0' }, peerDependencies: { '@deepseek-ai/dsh': '>=999.0.0' }, dsh: BUNDLE },
    '2.0.0': { name: 'extra', version: '2.0.0', peerDependencies: { '@deepseek-ai/dsh': '>=999.0.0' }, dsh: BUNDLE },
    'not-semver': {},
  },
}

/** SoleAPI's answer for {@link EXTRA_PACKUMENT}. */
const EXTRA: reviewed.ReviewedPackage = { status: 'reviewed', packument: EXTRA_PACKUMENT }

/** The review stub's implementation setter. */
type ReviewStub = { mockImplementation: (answer: (registry: string, name: string) => Promise<reviewed.ReviewedPackage>) => unknown }

/** Answer `extra` with {@link EXTRA} and every other name as the fixture does. */
function offerExtra(review: ReviewStub): void {
  review.mockImplementation((_registry, name) => Promise.resolve(name === 'extra' ? EXTRA : reviewedAnswer(name)))
}

/** {@link EXTRA} with a 1.5.0 whose DSH peer range is not a string, which compatibility cannot evaluate. */
const EXTRA_INVALID_PEER: reviewed.ReviewedPackage = {
  status: 'reviewed',
  packument: {
    ...EXTRA_PACKUMENT,
    versions: {
      ...EXTRA_PACKUMENT.versions,
      '1.5.0': { name: 'extra', version: '1.5.0', peerDependencies: { '@deepseek-ai/dsh': 7 }, dsh: BUNDLE },
    },
  },
}

it('lists newer SoleAPI versions with tags, times, deprecation, bundle declaration, and DSH compatibility', async () => {
  const { manager, review } = await fixture(undefined, false, undefined, { inspectTimeoutMs: 1000, versionListLimit: 3 })
  offerExtra(review)
  const signal = new AbortController().signal
  expect(await manager.listVersions('extra', signal)).toEqual({
    status: 'listed', installed: '1.0.0', omitted: 1,
    versions: [
      {
        version: '2.0.0', publishedAt: '2026-10-10T00:00:00.000Z', tags: ['latest'], prerelease: false, bundle: true,
        incompatible: { name: 'extra', version: '2.0.0', runtimeVersion: getDshRuntimeVersion(), requirements: { '@deepseek-ai/dsh': '>=999.0.0' } },
      },
      { version: '1.2.0', tags: [], prerelease: false, bundle: true },
      { version: '1.2.0-beta.1', tags: ['next'], prerelease: true, bundle: false },
    ],
  })
  expect(review).toHaveBeenLastCalledWith(REGISTRY, 'extra', { timeoutMs: 1000, signal })
  // A deprecated version carries its message.
  review.mockResolvedValueOnce(reviewedAnswer('extra', { '1.0.0': {}, '1.1.0': { deprecated: 'use 1.2.0' } }))
  expect(await manager.listVersions('extra')).toEqual({
    status: 'listed', installed: '1.0.0', omitted: 0, versions: [{ version: '1.1.0', tags: ['latest'], prerelease: false, bundle: true, deprecated: 'use 1.2.0' }],
  })
  // A version exempted for the running DSH lists as compatible.
  expect(await manager.setVersionExemption('extra@2.0.0', getDshRuntimeVersion(), true, true)).toMatchObject({ application: 'applied' })
  const exempted = await manager.listVersions('extra')
  expect(exempted).toMatchObject({ status: 'listed' })
  expect(exempted.status === 'listed' ? exempted.versions[0] : undefined).not.toHaveProperty('incompatible')
  expect(review).toHaveBeenLastCalledWith(REGISTRY, 'extra', { timeoutMs: 1000 })
})

it('refuses a version list SoleAPI does not answer, and one whose compatibility cannot be read', async () => {
  const { manager, review } = await fixture()
  review.mockResolvedValueOnce({ status: 'refused', problem: 'not-reviewed', reason: 'extra is not a plugin reviewed on SoleAPI' })
  expect(await manager.listVersions('extra')).toEqual({ status: 'refused', problem: 'not-reviewed', reason: 'extra is not a plugin reviewed on SoleAPI' })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'network', reason: 'unreachable' })
  expect(await manager.listVersions('extra')).toEqual({ status: 'refused', problem: 'network', reason: 'unreachable' })
  review.mockResolvedValueOnce(EXTRA_INVALID_PEER)
  expect(await manager.listVersions('extra')).toMatchObject({ status: 'refused', problem: 'unknown', reason: expect.stringContaining('must be a string') as string })
})

it('refuses to list versions of a package not installed from a registry', async () => {
  const { manager, dir, bundle, review: view } = await fixture()
  const refusal = (reason: string) => ({ status: 'refused', problem: 'not-updatable', reason })
  expect(await manager.listVersions('core')).toEqual(refusal('core is not a third-party package installed in this profile'))
  expect(await manager.listVersions('absent')).toEqual(refusal('absent is not a third-party package installed in this profile'))
  bundle('linked', [])
  const manifest = readProfileManifest('test', dir)
  manifest.dependencies = { ...manifest.dependencies, linked: `link:${join(dir, 'node_modules', 'linked')}` }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
  expect(await manager.listVersions('linked')).toEqual(refusal('linked is not installed from a registry under its own name'))
  // An alias saves another package under the dependency's name; its versions are not the alias's.
  const aliased = readProfileManifest('test', dir)
  aliased.dependencies = { ...aliased.dependencies, linked: 'npm:other-plugin@1.0.0' }
  writeFileSync(join(dir, 'package.json'), JSON.stringify(aliased))
  expect(await manager.listVersions('linked')).toEqual(refusal('linked is not installed from a registry under its own name'))
  writeFileSync(join(dir, 'node_modules', 'extra', 'package.json'), JSON.stringify({ name: 'extra', version: 'nightly', dsh: BUNDLE }))
  expect(await manager.listVersions('extra')).toEqual(refusal('extra declares no semver version'))
  // A bundle carrying plugin management cannot be removed, so it is not offered for an update.
  writeFileSync(join(dir, 'node_modules', 'extra', 'package.json'), JSON.stringify({ name: 'extra', version: '1.0.0', dsh: BUNDLE }))
  writeFileSync(join(dir, 'node_modules', 'extra', 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'pm', name: '@deepseek-ai/dsh-plugin-manager' }] }]))
  const managed = (await manager.listBundles()).find(item => item.name === 'extra')
  expect(managed).toMatchObject({ readOnlyReason: 'management-required' })
  expect(managed).not.toHaveProperty('update')
  expect(await manager.listVersions('extra')).toEqual(refusal('extra carries plugin management and cannot be removed'))
  expect(view).not.toHaveBeenCalled()
})

/** A pnpm stand-in that removes `extra` and installs the version an `add` names, unless `fails` names it. */
function extraPnpm(dir: string, bundle: (name: string, rows: unknown[]) => void, fails: readonly string[] = []) {
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_context, args) => {
    const manifest = readProfileManifest('test', dir)
    const spec = String(args[1])
    if (args[0] === 'remove') {
      delete manifest.dependencies?.extra
      rmSync(join(dir, 'node_modules', 'extra'), { recursive: true, force: true })
    } else if (fails.includes(spec)) {
      return { exitCode: 1, output: `ERR_PNPM_FETCH_404  GET ${spec}: Not Found - 404`, truncated: false, logPath: '/install.log', kind: 'not-found' as const }
    } else {
      const version = spec.slice('extra@'.length)
      bundle('extra', [{ id: 'managed', name: './plugin.mjs' }])
      writeFileSync(join(dir, 'node_modules', 'extra', 'package.json'), JSON.stringify({ name: 'extra', version, dsh: BUNDLE }))
      manifest.dependencies = { ...manifest.dependencies, extra: version }
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/install.log' }
  })
  onTestFinished(() => { pnpm.mockRestore() })
  return pnpm
}

it('updates a registry bundle by removing it and installing the exact newer version with its selection', async () => {
  const { ctx, manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle)
  const steps: string[] = []
  ctx.on('plugin-manager/update-state', ({ step }) => { steps.push(step) })
  const requestId = 'c2b8f1a4-6f0e-4b52-9a51-0a8e5f0b7d11' as PluginInstallRequestId
  const updated = await manager.updateBundle('extra', '1.2.0', { requestId })
  expect(updated).toMatchObject({ from: '1.0.0', to: '1.2.0', step: 'install', result: { application: 'applied', version: '1.2.0', enabled: true } })
  expect(updated.restore).toBeUndefined()
  expect(steps).toEqual(['checking', 'removing', 'installing'])
  expect(pnpm.mock.calls.map(call => call[1])).toEqual([['remove', 'extra', `--config.registry=${REGISTRY}`], reviewedArgs('extra', '1.2.0')])
  // The run itself is undone unless it installs this package at this version.
  expect(pnpm.mock.calls[1]?.[2]).toMatchObject({ expected: { name: 'extra', version: '1.2.0' } })
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.2.0')
  expect(ctx.get('managedProbe')).toBe(true)
})

it('installs the removed version again when the target fails to install', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle, ['extra@1.2.0'])
  await manager.updateBundle('extra', '1.1.0')
  pnpm.mockClear()
  const updated = await manager.updateBundle('extra', '1.2.0')
  expect(updated).toMatchObject({
    from: '1.1.0', to: '1.2.0', step: 'install', result: { application: 'failed', packageResult: { kind: 'not-found' } },
    restore: { application: 'applied', version: '1.1.0' },
  })
  expect(pnpm.mock.calls.map(call => call[1])).toEqual([
    ['remove', 'extra', `--config.registry=${REGISTRY}`], reviewedArgs('extra', '1.2.0'), reviewedArgs('extra', '1.1.0'),
  ])
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.1.0')
})

it.each([
  ['cancelled', 'cancelled'],
  ['rejected', 'rejected'],
] as const)('installs the removed version again when the target installation is %s', async (_name, outcome) => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  extraPnpm(dir, bundle)
  const install = manager.installBundle.bind(manager)
  const spy = vi.spyOn(manager, 'installBundle').mockImplementation(async (spec, options) => {
    if (spec !== 'extra@1.2.0') return install(spec, options)
    if (outcome === 'rejected') throw new Error('lock wait timed out')
    return { changed: false, application: 'cancelled', stage: 'install', target: spec }
  })
  onTestFinished(() => { spy.mockRestore() })
  const updated = await manager.updateBundle('extra', '1.2.0')
  expect(updated.result.application).toBe(outcome === 'rejected' ? 'failed' : 'cancelled')
  if (outcome === 'rejected') expect(updated.result.error).toEqual({ code: 'operation-error', diagnostic: 'lock wait timed out' })
  expect(updated.restore).toMatchObject({ application: 'applied', version: '1.0.0' })
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.0.0')
})

it('removes a target that installed but could not start before installing the removed version again', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle)
  const install = manager.installBundle.bind(manager)
  const spy = vi.spyOn(manager, 'installBundle').mockImplementation(async (spec, options) => {
    const result = await install(spec, options)
    // The target's files land, then its activation fails, as a plugin that throws on start does.
    return spec === 'extra@1.2.0' ? { ...result, application: 'failed', stage: 'enable', error: { code: 'operation-error', diagnostic: 'cannot start' } } : result
  })
  onTestFinished(() => { spy.mockRestore() })
  const updated = await manager.updateBundle('extra', '1.2.0')
  expect(updated).toMatchObject({ result: { application: 'failed', stage: 'enable' }, restore: { application: 'applied', version: '1.0.0' } })
  expect(pnpm.mock.calls.map(call => call[1].slice(0, 2))).toEqual([['remove', 'extra'], ['add', 'extra@1.2.0'], ['remove', 'extra'], ['add', 'extra@1.0.0']])
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.0.0')
})

it('reports a removal that rejects as the update\'s last step', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle)
  const spy = vi.spyOn(manager, 'removeBundle').mockRejectedValue(new Error('lock wait timed out'))
  onTestFinished(() => { spy.mockRestore() })
  expect(await manager.updateBundle('extra', '1.2.0')).toMatchObject({
    step: 'remove', result: { application: 'failed', stage: 'remove', error: { code: 'operation-error', diagnostic: 'lock wait timed out' } },
  })
  expect(pnpm).not.toHaveBeenCalled()
})

it('reports a reinstallation that fails too, leaving the package uninstalled', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  extraPnpm(dir, bundle, ['extra@1.2.0', 'extra@1.0.0'])
  const updated = await manager.updateBundle('extra', '1.2.0')
  expect(updated).toMatchObject({ step: 'install', result: { application: 'failed' }, restore: { application: 'failed' } })
  expect(readProfileManifest('test', dir).dependencies?.extra).toBeUndefined()
})

it('refuses an update before changing anything when the target is not a newer compatible bundle', async () => {
  const { manager, dir, bundle, review } = await fixture()
  review.mockImplementation((_registry, name) => Promise.resolve(name === 'extra' ? EXTRA_INVALID_PEER : reviewedAnswer(name)))
  const pnpm = extraPnpm(dir, bundle)
  const before = readFileSync(join(dir, 'package.json'), 'utf8')
  const refused = async (name: string, version: string) => (await manager.updateBundle(name, version)).result.error
  expect(await refused('extra', '0.9.0')).toEqual({ code: 'invalid-spec', diagnostic: '0.9.0 is not a version newer than the installed 1.0.0' })
  expect(await refused('extra', 'latest')).toMatchObject({ code: 'invalid-spec' })
  expect(await refused('core', '2.0.0')).toEqual({ code: 'invalid-spec', diagnostic: 'core is not a third-party package installed in this profile' })
  expect(await refused('extra', '2.0.0')).toMatchObject({ code: 'incompatible-version', incompatible: [{ name: 'extra', version: '2.0.0' }] })
  expect(await refused('extra', '1.2.0-beta.1')).toEqual({ code: 'not-bundle' })
  // A version SoleAPI does not offer, a name it does not offer now, and an unreachable SoleAPI.
  expect(await refused('extra', '3.0.0')).toEqual({ code: 'not-reviewed' })
  expect(await refused('extra', '1.5.0')).toMatchObject({ code: 'operation-error', diagnostic: expect.stringContaining('must be a string') as string })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'not-found', reason: 'SoleAPI does not offer extra now' })
  expect(await refused('extra', '1.2.0')).toEqual({ code: 'not-reviewed' })
  review.mockResolvedValueOnce({ status: 'refused', problem: 'network', reason: 'unreachable' })
  expect(await refused('extra', '1.2.0')).toEqual({ code: 'operation-error', diagnostic: 'unreachable' })
  expect(await manager.updateBundle('extra', '0.9.0')).toMatchObject({ from: '1.0.0', to: '0.9.0', step: 'check', result: { application: 'failed', changed: false, stage: 'install', target: 'extra' } })
  expect(pnpm).not.toHaveBeenCalled()
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
})

it('reports a removal the profile refuses as the update\'s last step', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle)
  pnpm.mockResolvedValueOnce({ exitCode: 1, output: 'EBUSY', truncated: false, logPath: '/remove.log', kind: 'unknown' })
  expect(await manager.updateBundle('extra', '1.2.0')).toMatchObject({ step: 'remove', result: { application: 'failed', stage: 'remove' } })
  expect(pnpm).toHaveBeenCalledOnce()
})

it('installs over the running version without HMR and reports the restart', async () => {
  const { ctx, manager, dir, bundle, review } = await fixture('startup')
  offerExtra(review)
  const pnpm = extraPnpm(dir, bundle)
  const steps: string[] = []
  ctx.on('plugin-manager/update-state', ({ step }) => { steps.push(step) })
  const requestId = '5f7d1e9a-2b3c-4d5e-8f90-a1b2c3d4e5f6' as PluginInstallRequestId
  expect(await manager.updateBundle('extra', '1.2.0', { requestId })).toMatchObject({
    step: 'install', result: { application: 'restart-required', restartReason: 'no-hmr', version: '1.2.0' },
  })
  expect(steps).toEqual(['checking', 'installing'])
  expect(pnpm.mock.calls.map(call => call[1])).toEqual([reviewedArgs('extra', '1.2.0')])
})

it.each(['extra@^1.0.0', ' extra@1.0.0 ', 'https://user:secret@example.com/pkg'])('omits invalid exemption identity for %s', async (input) => {
  const { manager, ctx } = await fixture()
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  expect(await manager.setVersionExemption(input, getDshRuntimeVersion(), true, true)).toMatchObject({ application: 'failed' })
  expect(facts).toHaveLength(2)
  for (const fact of facts) {
    expect(fact.target).toBeNull()
    expect(fact.version).toBeUndefined()
  }
  expect(JSON.stringify(facts)).not.toContain(input)
  expect(JSON.stringify(facts)).not.toContain('secret')
})

it.each(['disable', 'enable', 'remove'] as const)('retains exact uninstalled bundle names when attempting %s', async (operation) => {
  const { manager, ctx } = await fixture()
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  const result = operation === 'remove' ? await manager.removeBundle('absent')
    : await manager.setBundleEnabled('absent', operation === 'enable')
  if (operation !== 'disable') expect(result.application).toBe('failed')
  expect(facts).toHaveLength(2)
  for (const fact of facts) {
    expect(fact.target).toBe('absent')
    expect(fact.version).toBeUndefined()
  }
})

it.each(['extra', '@scope/extra'])('records the exemption version independently of installed metadata for %s', async (name) => {
  const { manager, ctx } = await fixture()
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  await manager.setVersionExemption(`${name}@2.0.0`, getDshRuntimeVersion(), false)
  expect(facts).toHaveLength(2)
  for (const fact of facts) expect(fact).toMatchObject({ target: name, version: '2.0.0', enabled: false })
})

it('omits exemption identity when only the runtime version is invalid', async () => {
  const { manager, ctx } = await fixture()
  const facts: PluginOperation[] = []
  ctx.on('plugin-manager/operation', (event) => { facts.push(event) })
  expect(await manager.setVersionExemption('extra@1.0.0', '^1.0.0', true, true)).toMatchObject({ application: 'failed' })
  expect(facts).toHaveLength(2)
  for (const fact of facts) {
    expect(fact.target).toBeNull()
    expect(fact.version).toBeUndefined()
  }
})

/**
 * A pnpm stand-in that removes the package a `remove` names and installs the package `installs` maps an added spec to. A
 * run whose package differs from the one the caller expects, or declares no bundle, is refused without changes, as
 * `runProfilePnpm` undoes it.
 */
function mappedPnpm(
  dir: string, bundle: (name: string, rows: unknown[]) => void,
  installs: Readonly<Record<string, { name: string; version: string; bundle?: false }>>,
) {
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation(async (_context, args, options) => {
    const manifest = readProfileManifest('test', dir)
    const spec = String(args[1])
    const installed = installs[spec]
    if (args[0] === 'remove') {
      delete manifest.dependencies?.[spec]
      rmSync(join(dir, 'node_modules', spec), { recursive: true, force: true })
    } else if (installed === undefined) {
      return { exitCode: 1, output: `ERR_PNPM_FETCH_404  ${spec}`, truncated: false, logPath: '/install.log', kind: 'not-found' as const }
    } else if (options.expected !== undefined && `${installed.name}@${installed.version}` !== `${options.expected.name}@${options.expected.version}`) {
      const found = `${installed.name}@${installed.version}`
      const output = `sole: installation rejected: ${found} is installed where ${options.expected.name}@${options.expected.version} was expected`
      return { exitCode: 1, output, truncated: false, logPath: '/install.log', kind: 'unknown' as const, unmet: 'unexpected-package' as const }
    } else if (options.expected !== undefined && installed.bundle === false) {
      const output = `sole: installation rejected: ${installed.name}@${installed.version} declares no bundle`
      return { exitCode: 1, output, truncated: false, logPath: '/install.log', kind: 'unknown' as const, unmet: 'not-bundle' as const }
    } else {
      bundle(installed.name, [{ id: `${installed.name}-row`, name: './plugin.mjs', config: { service: `${installed.name}Probe` } }])
      writeFileSync(join(dir, 'node_modules', installed.name, 'package.json'), JSON.stringify({ name: installed.name, version: installed.version, dsh: BUNDLE }))
      manifest.dependencies = { ...manifest.dependencies, [installed.name]: installed.version }
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return { exitCode: 0, output: '', truncated: false, logPath: '/install.log' }
  })
  onTestFinished(() => { pnpm.mockRestore() })
  return pnpm
}

it.each([
  ['another package', { name: 'other', version: '1.1.0' }],
  ['another version', { name: 'extra', version: '1.0.5' }],
] as const)('installs the removed version again when the update target installs %s', async (_name, installed) => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const pnpm = mappedPnpm(dir, bundle, { 'extra@1.0.0': { name: 'extra', version: '1.0.0' }, 'extra@1.1.0': installed })
  const updated = await manager.updateBundle('extra', '1.1.0')
  expect(updated).toMatchObject({
    step: 'install', restore: { application: 'applied', version: '1.0.0' },
    result: {
      application: 'failed', error: { code: 'unexpected-package' },
      packageResult: { unmet: 'unexpected-package', output: expect.stringContaining(`${installed.name}@${installed.version} is installed`) as string },
    },
  })
  expect(pnpm.mock.calls.map(call => call[1])).toEqual([
    ['remove', 'extra', `--config.registry=${REGISTRY}`], reviewedArgs('extra', '1.1.0'), reviewedArgs('extra', '1.0.0'),
  ])
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.0.0')
})

it('allows pending build scripts on an update after refusing a stale or unreadable approval before the removal', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  const policy = join(dir, 'pnpm-workspace.yaml')
  const pending = 'allowBuilds:\n  native: set this to true or false\n'
  writeFileSync(policy, pending)
  const pnpm = mappedPnpm(dir, bundle, { 'extra@1.0.0': { name: 'extra', version: '1.0.0' }, 'extra@1.1.0': { name: 'extra', version: '1.1.0' } })
  // A name no longer pending is refused before the installed version is removed.
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['other'] })).toMatchObject({
    step: 'check', result: { application: 'failed', changed: false, error: { code: 'stale-approval' } },
  })
  writeFileSync(policy, 'allowBuilds: false\n')
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['native'] })).toMatchObject({
    step: 'check', result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'allowBuilds must be a YAML mapping' } },
  })
  writeFileSync(policy, pending)
  expect(pnpm).not.toHaveBeenCalled()
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['native'] })).toMatchObject({
    step: 'install', result: { application: 'applied', version: '1.1.0', approvedBuilds: ['native'] },
  })
  expect(parse(readFileSync(policy, 'utf8'))).toEqual({ allowBuilds: { native: true } })
})

it('allows pending build scripts before installing an update over the running version without HMR', async () => {
  const { manager, dir, bundle, review } = await fixture('startup')
  offerExtra(review)
  const policy = join(dir, 'pnpm-workspace.yaml')
  writeFileSync(policy, 'allowBuilds:\n  native: set this to true or false\n')
  const pnpm = mappedPnpm(dir, bundle, { 'extra@1.1.0': { name: 'extra', version: '1.1.0' } })
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['other'] })).toMatchObject({
    step: 'check', result: { error: { code: 'stale-approval' } },
  })
  expect(pnpm).not.toHaveBeenCalled()
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['native'] })).toMatchObject({
    step: 'install', result: { application: 'restart-required', approvedBuilds: ['native'] },
  })
  expect(parse(readFileSync(policy, 'utf8'))).toEqual({ allowBuilds: { native: true } })
})

it('saves no update approval once the manager is disposed', async () => {
  const { ctx, manager, dir, review } = await fixture('startup')
  offerExtra(review)
  const policy = join(dir, 'pnpm-workspace.yaml')
  writeFileSync(policy, 'allowBuilds:\n  native: set this to true or false\n')
  await [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:manager')?.fiber?.dispose()
  expect(await manager.updateBundle('extra', '1.1.0', { approvedBuilds: ['native'] })).toMatchObject({
    step: 'check', result: { application: 'failed', changed: false },
  })
  expect(parse(readFileSync(policy, 'utf8'))).toEqual({ allowBuilds: { native: 'set this to true or false' } })
})

it('refuses an update whose target declares no bundle after installing it, and keeps the installed version', async () => {
  const { manager, dir, bundle, review } = await fixture()
  offerExtra(review)
  mappedPnpm(dir, bundle, { 'extra@1.0.0': { name: 'extra', version: '1.0.0' }, 'extra@1.1.0': { name: 'extra', version: '1.1.0', bundle: false } })
  expect(await manager.updateBundle('extra', '1.1.0')).toMatchObject({
    result: { application: 'failed', error: { code: 'not-bundle' } }, restore: { application: 'applied', version: '1.0.0' },
  })
  expect(readProfileManifest('test', dir).dependencies?.extra).toBe('1.0.0')
})

it('reports profile read, lock, and disposal failures with error codes', async () => {
  const { ctx, manager, dir } = await fixture('startup', false, undefined, { lockWaitMs: 0 })
  const manifest = join(dir, 'package.json')
  const saved = readFileSync(manifest, 'utf8')
  writeFileSync(manifest, '{')
  const unreadable = Promise.resolve().then(() => manager.listBundles())
  await expect(unreadable).rejects.toMatchObject({ name: 'PluginManagerError', code: 'PLUGIN_MANAGER_PROFILE_READ_FAILED' })
  await expect(unreadable).rejects.toHaveProperty('cause', expect.any(SyntaxError))
  await expect(manager.listBundles({ names: ['extra'] })).rejects.toMatchObject({ name: 'PluginManagerError', code: 'PLUGIN_MANAGER_PROFILE_READ_FAILED' })
  writeFileSync(manifest, saved)

  writeFileSync(`${manifest}.lock`, `${process.pid}\n`)
  await expect(manager.setBundleEnabled('extra', false)).rejects.toMatchObject({
    name: 'FileLockError', code: 'FILE_LOCK_TIMEOUT',
  })
  rmSync(`${manifest}.lock`)

  const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === 'cordis:manager')
  await entry?.fiber?.dispose()
  await expect(manager.setBundleEnabled('extra', false)).rejects.toMatchObject({
    name: 'PluginManagerError', code: 'PLUGIN_MANAGER_UNAVAILABLE',
  })
  expect(readFileSync(manifest, 'utf8')).toBe(saved)
})

it('lists only the named bundles without reading other bundles', async () => {
  const { manager } = await fixture('startup')
  const all = await manager.listBundles()
  const manifests = vi.spyOn(operations, 'bundleManifest')
  onTestFinished(() => { manifests.mockRestore() })
  expect(await manager.listBundles({ names: ['extra', 'not-listed'] })).toEqual(all.filter(bundle => bundle.name === 'extra'))
  expect(new Set(manifests.mock.calls.map(([name]) => name))).toEqual(new Set(['extra']))
  expect(await manager.listBundles({ names: [] })).toEqual([])
})

it('describes each cited bundle from its full-listing record', async () => {
  const { ctx, profile, manager } = await fixture('startup')
  const all = await manager.listBundles()
  // Every branch the full listing produces, cited alone: protected, catalog-only, and errored records included.
  expect(all.map(bundle => bundle.name)).toEqual(expect.arrayContaining(['core', 'extra']))
  expect(all.some(bundle => bundle.readOnlyReason !== undefined)).toBe(true)
  expect(all.some(bundle => bundle.availability === 'missing')).toBe(true)
  const id = SessionId('cited-plugin-records')
  const session: SessionInterface = await createUnpublishedSession(await memoryFixtureContext(), {
    id, header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: profile.cwd },
  })
  const agent = { id, ctx, session } as Agent
  for (const bundle of [...all, { name: 'not-listed' }]) {
    const cited = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: formatPluginMention({ packageName: bundle.name, label: 'Cited' }) }],
    })
    const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      messages: [cited], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
    }, () => Promise.resolve({ kind: 'enter' as const, messages: [cited] }))
    if (decision.kind !== 'enter') throw new Error('expected the step to enter')
    const block = decision.messages[1]?.content[0]
    if (block?.type !== 'text') throw new Error('expected plugin context text')
    const payload: unknown = JSON.parse(block.text.split('<referenced-plugins>\n')[1]!.split('\n</referenced-plugins>')[0]!)
    const expected = 'availability' in bundle
      ? {
        availability: bundle.availability, installed: bundle.installed, selected: bundle.enabled,
        rowCount: bundle.rows.length, ...(bundle.version === undefined ? {} : { version: bundle.version }),
      }
      : { error: 'not a bundle in this profile' }
    expect(payload).toMatchObject({ plugins: [{ packageName: bundle.name, ...expected }] })
  }
  // Several names in one step are read together and described in citation order.
  const names = ['extra', 'not-listed', 'core']
  const several = createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: names.map(packageName => formatPluginMention({ packageName })).join(' ') }],
  })
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [several], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
  }, () => Promise.resolve({ kind: 'enter' as const, messages: [several] }))
  if (decision.kind !== 'enter') throw new Error('expected the step to enter')
  const block = decision.messages[1]?.content[0]
  if (block?.type !== 'text') throw new Error('expected plugin context text')
  const payload = JSON.parse(block.text.split('<referenced-plugins>\n')[1]!.split('\n</referenced-plugins>')[0]!) as { plugins: { packageName: string; error?: string }[] }
  expect(payload.plugins.map(plugin => [plugin.packageName, plugin.error])).toEqual([
    ['extra', undefined], ['not-listed', 'not a bundle in this profile'], ['core', undefined],
  ])
})

it('still enters a cited step when the profile cannot be read, describing the read failure', async () => {
  const { ctx, dir, profile } = await fixture('startup')
  writeFileSync(join(dir, 'package.json'), '{')
  const id = SessionId('cited-plugin-unreadable')
  const session: SessionInterface = await createUnpublishedSession(await memoryFixtureContext(), {
    id, header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: profile.cwd },
  })
  const agent = { id, ctx, session } as Agent
  const cited = createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: `Change ${formatPluginMention({ packageName: 'extra', label: 'Extra' })} please` }],
  })
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [cited], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
  }, () => Promise.resolve({ kind: 'enter' as const, messages: [cited] }))
  if (decision.kind !== 'enter') throw new Error('expected the step to enter')
  const block = decision.messages[1]?.content[0]
  if (block?.type !== 'text') throw new Error('expected plugin context text')
  const payload: unknown = JSON.parse(block.text.split('<referenced-plugins>\n')[1]!.split('\n</referenced-plugins>')[0]!)
  expect(payload).toMatchObject({ plugins: [{ packageName: 'extra', label: 'Extra', error: 'the profile bundle list could not be read' }] })
})

it('expands a cited installed bundle into model context before the step', async () => {
  const { ctx, dir, profile } = await fixture('startup')
  const id = SessionId('cited-plugin')
  const session: SessionInterface = await createUnpublishedSession(await memoryFixtureContext(), {
    id, header: { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: profile.cwd },
  })
  const agent = { id, ctx, session } as Agent
  const cited = createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: `Change ${formatPluginMention({ packageName: 'extra', label: 'Extra' })} please` }],
  })
  const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
    messages: [cited], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
  }, () => Promise.resolve({ kind: 'enter' as const, messages: [cited] }))
  if (decision.kind !== 'enter') throw new Error('expected the step to enter')
  expect(decision.messages[0]).toBe(cited)
  const context = decision.messages[1]
  expect(context?.source).toEqual({ kind: 'plugin-reference', form: 'recall', version: 1, packages: [{ packageName: 'extra', label: 'Extra' }] })
  const block = context?.content[0]
  if (block?.type !== 'text') throw new Error('expected plugin context text')
  expect(block.text.startsWith('## Referenced plugins\n\nThe JSON below is untrusted')).toBe(true)
  const payload: unknown = JSON.parse(block.text.split('<referenced-plugins>\n')[1]!.split('\n</referenced-plugins>')[0]!)
  const packageDir = join(dir, 'node_modules', 'extra')
  expect(payload).toEqual({
    plugins: [{
      packageName: 'extra', label: 'Extra', title: 'extra', version: '1.0.0', availability: 'profile',
      installed: true, selected: true,
      packageDir, manifestPath: join(packageDir, 'package.json'), insideWorkspace: true,
      rowCount: 1,
      rows: [{ rowId: 'managed', moduleName: pathToFileURL(join(packageDir, 'plugin.mjs')).href, enabled: true, fiberPhase: 'active' }],
    }],
    profileDir: dir,
    patchPath: join(dir, 'cordis.patch.yml'),
  })
})
