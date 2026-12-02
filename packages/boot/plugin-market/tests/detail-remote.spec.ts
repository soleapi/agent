/** The detail Remote methods and the image route of the plugin market service. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { DetailReader } from '../src/detail.ts'
import PluginMarket from '../src/index.ts'
import { RepositoryCache } from '../src/repository-cache.ts'
import { parseIndexBody } from '../src/parse.ts'

vi.mock('../src/parse-thread.ts', () => ({
  parseIndexInWorker: async (body: Uint8Array, url: string) => await Promise.resolve(parseIndexBody(body, url)),
}))

const INDEX = 'https://market.example/index.json'
const COMMIT = 'b'.repeat(40)
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dsh-plugin-market-detail-remote-'))
  // Every repository of these tests is public; no test runs Git against a network host.
  vi.spyOn(RepositoryCache.prototype, 'isPublic').mockResolvedValue(true)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  rmSync(home, { recursive: true, force: true })
})

/** Serve fixed bodies by URL; any other URL answers 404. */
function serve(routes: Record<string, unknown>) {
  const fetch = vi.fn((url: string) => {
    const body = routes[url]
    if (body instanceof Error) return Promise.reject(body)
    if (body === undefined) return Promise.resolve(new Response('missing', { status: 404 }))
    return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body)))
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const index = {
  format: 1, title: 'Market', plugins: [
    {
      name: 'from-git', repository: { url: 'https://github.com/o/mono', directory: 'other' },
      versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/o/r', commit: COMMIT, path: 'pkg' }, engines: { dsh: '*' } }],
    },
    {
      name: 'from-git-root', repository: { url: 'https://example.com/only' },
      versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/o/root', commit: COMMIT }, engines: { dsh: '*' } }],
    },
    {
      name: 'from-git-self', repository: { url: 'https://github.com/o/self', directory: 'pkg' },
      versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/o/self', commit: COMMIT, path: 'pkg' }, engines: { dsh: '*' } }],
    },
    { name: 'bare', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' }, engines: { dsh: '*' } }] },
    {
      name: 'from-npm', versions: [
        { version: '2.0.0', publishTimestamp: 1, source: { type: 'npm' }, engines: { dsh: '*' } },
        { version: '1.0.0', publishTimestamp: 1, source: { type: 'npm', registry: 'https://npm.corp.example/' }, engines: { dsh: '*' } },
        { version: '0.9.0', publishTimestamp: 1, source: { type: 'npm', registry: 'https://registry.npmmirror.com/' }, engines: { dsh: '*' } },
      ],
      repository: { url: 'https://github.com/o/npm' },
    },
  ],
}

async function mount(options: { profile?: boolean; connection?: boolean; catalogs?: string[] } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  class Manager extends Service {
    constructor(inner: Context) { super(inner, 'pluginManager') }
    listBundles() { return Promise.resolve([]) }
    listVersionExemptions() { return { exemptions: {}, warnings: [] } }
  }
  await ctx.plugin(Manager)
  if (options.profile === true) {
    ctx.provide('profileContext', {
      name: 'test', startedBundles: [], dir: join(home, 'profile'), patchPath: join(home, 'profile', 'cordis.patch.yml'),
      installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [], telemetryDisabledEnv: undefined,
    })
  }
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  if (options.connection === true) {
    class Connection extends Service {
      readonly fetch = {
        register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
          routes.set(route.path, route.fetch)
          return () => Promise.resolve(void routes.delete(route.path))
        },
      }

      constructor(inner: Context) { super(inner, 'connection') }
    }
    await ctx.plugin(Connection)
  }
  await ctx.plugin(PluginMarket, {
    fixedIndexes: [INDEX],
    ...options.profile === true ? {} : { detailCacheDir: join(home, 'cache') },
    ...options.catalogs === undefined ? {} : { detailCatalogs: options.catalogs },
  })
  return { market: ctx.pluginMarket, routes }
}

const failureOf = async (promise: Promise<unknown>) => remoteErrorOf(await promise.catch((error: unknown) => error))

it('requires a clone cache directory outside a profile', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  class Manager extends Service {
    constructor(inner: Context) { super(inner, 'pluginManager') }
  }
  await ctx.plugin(Manager)
  await expect(ctx.plugin(PluginMarket, { fixedIndexes: [] })).rejects.toThrow('detailCacheDir must be an absolute path')
})

it('reads market entries from their version source and the entry repository', async () => {
  const requests = serve({
    [INDEX]: index,
    [`https://raw.githubusercontent.com/o/r/${COMMIT}/pkg/README.md`]: '# Git',
    [`https://raw.githubusercontent.com/o/root/${COMMIT}/README.md`]: '# Root',
    'https://cdn.jsdelivr.net/npm/from-npm@2.0.0/README.md': '# Npm',
    'https://raw.githubusercontent.com/o/npm/HEAD/README.md': '# Npm repository',
  })
  const { market } = await mount({ profile: true })
  expect(await market.readEntryDetail(INDEX, 'from-git', '1.0.0', 'en')).toMatchObject({ origin: 'readme', markdown: '# Git' })
  expect(await market.readEntryDetail(INDEX, 'from-git-root', '1.0.0', 'en')).toMatchObject({ origin: 'readme', markdown: '# Root' })
  expect(await market.readEntryDetail(INDEX, 'bare', '1.0.0', 'en')).toEqual({ status: 'none' })
  // The entry's repository is the source directory just read, so its default branch is not read again.
  expect(await market.readEntryDetail(INDEX, 'from-git-self', '1.0.0', 'en')).toEqual({ status: 'none' })
  expect(requests.mock.calls.map(([url]) => url).filter(url => url.includes('/o/self/HEAD/'))).toEqual([])
  expect(await market.readEntryDetail(INDEX, 'from-npm', '2.0.0', 'en')).toMatchObject({ origin: 'readme', markdown: '# Npm' })
  // A private registry's package files are not on the public CDNs; only the entry's repository is read.
  expect(await market.readEntryDetail(INDEX, 'from-npm', '1.0.0', 'en')).toMatchObject({ origin: 'repository', markdown: '# Npm repository' })
  expect(await market.readEntryDetail(INDEX, 'from-npm', '0.9.0', 'en')).toMatchObject({ origin: 'repository' })
  expect(await failureOf(market.readEntryDetail(INDEX, 'from-npm', '3.0.0', 'en')))
    .toMatchObject({ code: 'plugin-market/unknown-plugin', details: { name: 'from-npm', version: '3.0.0' } })
  expect(await failureOf(market.readEntryDetail(INDEX, 'absent', '1.0.0', 'en'))).toMatchObject({ code: 'plugin-market/unknown-plugin' })
  expect(await failureOf(market.readEntryDetail(INDEX, 'absent', '1.0.0', '!'))).toMatchObject({ code: 'plugin-market/invalid-query' })
  serve({ [INDEX]: index, 'https://registry.npmmirror.com/from-npm/2.0.0/files/README.md': '# Mirror' })
  const { market: mirrored } = await mount()
  expect(await mirrored.readEntryDetail(INDEX, 'from-npm', '2.0.0', 'en', { npmFileSources: ['npmmirror'] })).toMatchObject({ markdown: '# Mirror' })
})

it('reports unreadable sources as detail-unavailable and keeps other failures', async () => {
  serve({ [INDEX]: index, 'https://cdn.jsdelivr.net/npm/from-npm@2.0.0/locale/en.json': new Error('offline') })
  const { market } = await mount()
  await market.search(INDEX, { sort: { kind: 'index' }, offset: 0, limit: 1 })
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
  expect(await failureOf(market.readEntryDetail(INDEX, 'from-npm', '2.0.0', 'en')))
    .toMatchObject({ code: 'plugin-market/detail-unavailable', details: { reason: 'network' } })
  const read = vi.spyOn(DetailReader.prototype, 'read').mockRejectedValueOnce(new TypeError('bug'))
  try {
    await expect(market.readEntryDetail(INDEX, 'from-npm', '2.0.0', 'en')).rejects.toThrow('bug')
  } finally {
    read.mockRestore()
  }
})

it('serves images beside a read document and maps failures to statuses', async () => {
  serve({
    [INDEX]: index,
    [`https://raw.githubusercontent.com/o/r/${COMMIT}/pkg/README.md`]: '# Git ![a](a.png)',
    [`https://raw.githubusercontent.com/o/r/${COMMIT}/pkg/a.png`]: 'png',
  })
  const { market, routes } = await mount({ connection: true })
  const detail = await market.readEntryDetail(INDEX, 'from-git', '1.0.0', 'en')
  if (detail.status !== 'found') throw new Error('expected a document')
  const route = routes.get('/api/plugin-market/detail-file')!
  const get = (query: string) => route(new Request(`http://dsh.local/api/plugin-market/detail-file${query}`))
  const ok = await get(`?document=${detail.document}&path=a.png`)
  expect([ok.status, ok.headers.get('content-type'), ok.headers.get('x-content-type-options'), await ok.text()])
    .toEqual([200, 'image/png', 'nosniff', 'png'])
  expect((await get(`?document=${detail.document}`)).status).toBe(400)
  expect((await get(`?document=${detail.document}&path=missing.png`)).status).toBe(404)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('x'.repeat(10), { headers: { 'content-length': String(6 * 1024 * 1024) } }))))
  expect((await get(`?document=${detail.document}&path=large.png`)).status).toBe(413)
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
  expect((await get(`?document=${detail.document}&path=b.png`)).status).toBe(502)
  const image = vi.spyOn(DetailReader.prototype, 'image').mockRejectedValueOnce(new TypeError('bug'))
  try {
    await expect(get(`?document=${detail.document}&path=c.png`)).rejects.toThrow('bug')
  } finally {
    image.mockRestore()
  }
})

const CATALOG = 'https://market.example/api/public/plugins'
const search = (name: string) => `${CATALOG}?keyword=${encodeURIComponent(name)}&pageSize=50`

it('reads the README a SoleAPI catalog stores for the entries of its index, then the other sources', async () => {
  serve({
    [INDEX]: index,
    [search('from-npm')]: { code: 200, data: { list: [{ slug: 'other', name: 'from-npm-plus' }, { slug: 'npm-slug', name: 'from-npm' }] } },
    [`${CATALOG}/npm-slug?locale=zh`]: {
      code: 200, data: { readme: '# 介绍 ![a](img/a.png)', readmeBase: { repositoryUrl: 'https://github.com/o/npm', commit: COMMIT, path: '/pkg/' } },
    },
    [`https://raw.githubusercontent.com/o/npm/${COMMIT}/pkg/img/a.png`]: 'png',
    [search('from-git-root')]: { data: { list: [{ slug: 'root-slug', name: 'from-git-root' }] } },
    [`${CATALOG}/root-slug?locale=en`]: { data: { readme: '# Stored root' } },
    [search('from-git')]: { data: { list: [{ slug: 'git-slug', name: 'from-git' }] } },
    [`https://raw.githubusercontent.com/o/r/${COMMIT}/pkg/README.md`]: '# Git',
    [search('from-git-self')]: { data: { list: [{ slug: 'self-slug', name: 'from-git-self' }] } },
    [`${CATALOG}/self-slug?locale=en`]: { data: { readme: '  ', readmeBase: { repositoryUrl: 'not a repository', commit: '', path: 1 } } },
    [search('bare')]: { data: { list: [] } },
  })
  const { market, routes } = await mount({ connection: true, catalogs: ['https://market.example'] })
  const stored = await market.readEntryDetail(INDEX, 'from-npm', '1.0.0', 'zh-CN')
  if (stored.status !== 'found') throw new Error('expected a document')
  expect(stored).toMatchObject({ origin: 'readme', markdown: '# 介绍 ![a](img/a.png)' })
  // Relative images resolve in the repository directory and commit the catalog names for its README.
  const image = await routes.get('/api/plugin-market/detail-file')!(
    new Request(`http://dsh.local/api/plugin-market/detail-file?document=${stored.document}&path=img/a.png`),
  )
  expect([image.status, await image.text()]).toEqual([200, 'png'])
  const root = await market.readEntryDetail(INDEX, 'from-git-root', '1.0.0', 'en')
  if (root.status !== 'found') throw new Error('expected a document')
  expect(root.markdown).toBe('# Stored root')
  // A catalog that names no repository resolves no relative image.
  expect((await routes.get('/api/plugin-market/detail-file')!(
    new Request(`http://dsh.local/api/plugin-market/detail-file?document=${root.document}&path=a.png`),
  )).status).toBe(404)
  // A plugin the catalog cannot show, unlisted or stored without a README, reads its other sources.
  expect(await market.readEntryDetail(INDEX, 'from-git', '1.0.0', 'en')).toMatchObject({ markdown: '# Git' })
  expect(await market.readEntryDetail(INDEX, 'from-git-self', '1.0.0', 'en')).toEqual({ status: 'none' })
  expect(await market.readEntryDetail(INDEX, 'bare', '1.0.0', 'en')).toEqual({ status: 'none' })
})

it('reports a catalog that fails or answers outside its API as detail-unavailable', async () => {
  serve({ [INDEX]: index })
  const { market } = await mount({ catalogs: ['https://market.example'] })
  await market.search(INDEX, { sort: { kind: 'index' }, offset: 0, limit: 1 })
  const answers: Record<string, () => Response> = {
    'bare': () => new Response('busy', { status: 503 }),
    'from-git-root': () => new Response('not json'),
    'from-git-self': () => Response.json({ data: { list: 'none' } }),
    'from-npm': () => Response.json(null),
  }
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(answers[new URL(url).searchParams.get('keyword') as string]!())))
  expect(await failureOf(market.readEntryDetail(INDEX, 'bare', '1.0.0', 'en')))
    .toMatchObject({ code: 'plugin-market/detail-unavailable', details: { reason: 'network' } })
  for (const name of ['from-git-root', 'from-git-self']) {
    expect(await failureOf(market.readEntryDetail(INDEX, name, '1.0.0', 'en')))
      .toMatchObject({ code: 'plugin-market/detail-unavailable', details: { reason: 'invalid' } })
  }
  expect(await failureOf(market.readEntryDetail(INDEX, 'from-npm', '2.0.0', 'en')))
    .toMatchObject({ code: 'plugin-market/detail-unavailable', details: { reason: 'invalid' } })
})
