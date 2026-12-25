/** The site's endpoint list: selection, refresh, credential destinations, and use while the site is unreachable. */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { DeepSeekAccount, type Config } from '../src/index.ts'

const SITE = 'https://soleapi.example'
const API = { name: 'API 端点', url: 'https://api.soleapi.example' }
const DIRECT = { name: '直连端点', url: 'https://direct.soleapi.example' }

afterEach(() => { vi.restoreAllMocks() })

/** Stub the site; `list` is what it publishes, or undefined while it is unreachable. */
function site(list: { name: string; url: string }[] | undefined) {
  const state = { list, status: 200 }
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(input).toEqual(new URL('/api/public/access-endpoints', SITE))
    if (state.list === undefined) throw new TypeError('fetch failed')
    return Response.json({ code: 200, message: 'OK', data: { list: state.list } }, { status: state.status })
  })
  return { state, fetch }
}

/** Storage double: `held` is the document on disk. */
function storage(held: { value: unknown }, set?: () => Promise<void>) {
  return class extends Service {
    constructor(inner: Context) { super(inner, 'storageDomain') }
    open(spec: { global: { initial: unknown } }) {
      return Promise.resolve({
        close: async () => {},
        global: {
          get: () => held.value ?? spec.global.initial,
          set: set ?? (async (value: unknown) => { held.value = value }),
        },
      })
    }
  }
}

async function account(config: Partial<Config> = {}, store?: ReturnType<typeof storage>) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-account-endpoints-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(home, { recursive: true, force: true }) })
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.credentials.modifyRecord(credentialKey('soleapi-agent', 'account'), () => Promise.resolve({ kind: 'grant', payload: {
    version: 1, token: 'fixture-token', issuer: SITE,
    soleapi: { expiresAt: Math.floor(Date.now() / 1000) + 86_400, profile: { name: 'Ada', email: 'ada@example.test' } },
  } }))
  if (store !== undefined) await ctx.plugin(store)
  await ctx.plugin(DeepSeekAccount, { platformOrigin: SITE, ...config })
  // The storage injection opens its domain after the account mounts.
  await new Promise(resolve => setTimeout(resolve, 0))
  const updated = vi.fn()
  ctx.on('deepseek-account/endpoint-updated', updated)
  return { ctx, account: ctx.deepseekAccount, updated }
}

it('follows the first published endpoint until Settings names another published one', async () => {
  site([API, DIRECT])
  expect(await (await account()).account.endpointFor(SITE)).toBe(API.url)
  expect(await (await account({ endpoint: DIRECT.url })).account.endpointFor(SITE)).toBe(DIRECT.url)
  expect(await (await account({ endpoint: 'https://retired.example' })).account.endpointFor(SITE)).toBe(API.url)
  // A provider configured for another site is not this account's to route.
  expect(await (await account()).account.endpointFor('https://other.example')).toBe('https://other.example')
  expect(await (await account()).account.listEndpoints()).toEqual([API, DIRECT])
})

it('uses the site itself when it publishes nothing', async () => {
  site([])
  const { account: mounted } = await account()
  expect(await mounted.endpointFor(SITE)).toBe(SITE)
  expect(await mounted.listEndpoints()).toEqual([])
})

it('releases the credential only to the site and the endpoints it published', async () => {
  const { state } = site([API, { name: 'Plain', url: 'http://plain.example' }, { name: 'Broken', url: 'nope' }])
  const { account: mounted } = await account({ endpointRefreshMs: 1_000 })
  const token = async (url: string) => (await mounted.resolveRequestCredential(`${url}/v1/messages`))?.headers.authorization
  expect(await token(API.url)).toBeUndefined()
  expect(await mounted.listEndpoints()).toEqual([API])
  expect(await token(API.url)).toBe('Bearer fixture-token')
  expect(await token(SITE)).toBe('Bearer fixture-token')
  for (const other of ['http://plain.example', DIRECT.url, `${API.url}.evil.example`]) expect(await token(other)).toBeUndefined()
  // A request already going to an endpoint the site drops keeps its credential.
  state.list = [DIRECT]
  await mounted.listEndpoints()
  expect(await token(API.url)).toBe('Bearer fixture-token')
  expect(await token(DIRECT.url)).toBe('Bearer fixture-token')
})

it('reads an old list again in the background and announces only a changed one', async () => {
  const { state, fetch } = site([API])
  const { account: mounted, updated } = await account({ endpointRefreshMs: 1_000 })
  await mounted.endpointFor(SITE)
  await mounted.endpointFor(SITE)
  expect(fetch).toHaveBeenCalledTimes(1)
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + 5_000)
  expect(await mounted.endpointFor(SITE)).toBe(API.url)
  await mounted.listEndpoints()
  expect(updated).not.toHaveBeenCalled()
  state.list = [DIRECT, API]
  await mounted.listEndpoints()
  expect(updated).toHaveBeenCalledTimes(1)
  expect(await mounted.endpointFor(SITE)).toBe(DIRECT.url)
})

it('announces a new selection, and no other live setting', async () => {
  site([API])
  const { ctx, updated } = await account()
  ctx.emit('loader/volatile-update', [['other']])
  expect(updated).not.toHaveBeenCalled()
  ctx.emit('loader/volatile-update', [['endpoint']])
  expect(updated).toHaveBeenCalledTimes(1)
})

it('reports a list that was never read, and falls back to the site', async () => {
  const { state } = site(undefined)
  const { account: mounted } = await account()
  expect(await mounted.endpointFor(SITE)).toBe(SITE)
  await expect(mounted.listEndpoints()).rejects.toMatchObject({ code: 'network' })
  state.list = [API]
  state.status = 503
  await expect(mounted.listEndpoints()).rejects.toMatchObject({ code: 'network' })
})

it('keeps the chosen endpoint working after a restart while the site is unreachable', async () => {
  const held: { value: unknown } = { value: undefined }
  const { state } = site([API, DIRECT])
  await (await account({}, storage(held))).account.listEndpoints()
  expect(held.value).toEqual({ site: SITE, list: [API, DIRECT] })
  state.list = undefined
  const { account: restarted } = await account({ endpoint: DIRECT.url }, storage(held))
  expect(await restarted.endpointFor(SITE)).toBe(DIRECT.url)
  expect(await restarted.listEndpoints()).toEqual([API, DIRECT])
  expect(await restarted.resolveRequestCredential(`${DIRECT.url}/v1/messages`)).toBeDefined()
  // Another site's list is not this one's.
  held.value = { site: 'https://staging.example', list: [DIRECT] }
  expect(await (await account({}, storage(held))).account.endpointFor(SITE)).toBe(SITE)
})

it('works from memory when the list cannot be saved', async () => {
  site([API])
  const { account: mounted } = await account({}, storage({ value: undefined }, () => Promise.reject(new Error('disk full'))))
  expect(await mounted.endpointFor(SITE)).toBe(API.url)
})
