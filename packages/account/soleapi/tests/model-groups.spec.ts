/** Model group pins: catalog routes, the Settings write, and the group header each request carries. */
import { Context, Service } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile, type Volatile } from '@deepseek-ai/cosmokit'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { WebSearchProvider } from '@deepseek-ai/dsh-web'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as soleapi from '../src/index.ts'

const ORIGIN = 'https://soleapi.example'

const CATALOG = {
  defaultModel: 'opus',
  models: [
    {
      id: 'opus', name: 'Claude Opus', protocol: 'messages', contextWindow: null, maxOutputTokens: null, capabilities: {},
      groups: [{ id: 'g1', name: 'Fast', multiplier: '0.8' }, { id: 'g2', name: 'Stable', multiplier: '1.2' }],
    },
    {
      id: 'minimax', name: 'MiniMax', protocol: 'messages', contextWindow: null, maxOutputTokens: null, capabilities: {},
      groups: [{ id: 'g3', name: 'Cheap', multiplier: '0.6' }],
    },
  ],
}

afterEach(() => { vi.unstubAllGlobals() })

async function mount(modelGroups: Record<string, string> = {}) {
  const endpoint = { origin: ORIGIN }
  const requests: { url: string; groups: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    requests.push({ url, groups: new Headers(init?.headers).get('x-soleapi-groups') })
    if (url.endsWith('/v1/agent/models')) return Response.json(CATALOG)
    return Response.json({ content: [{ type: 'text', text: 'answer' }] })
  }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  class Account extends Service {
    constructor(inner: Context) { super(inner, 'deepseekAccount') }
    endpointFor() { return Promise.resolve(endpoint.origin) }
    resolveRequestCredential(url: string) {
      expect([ORIGIN, endpoint.origin]).toContain(new URL(url).origin)
      return Promise.resolve({ headers: { authorization: 'Bearer sole_oat_test' }, revoked: new AbortController().signal, reject: async () => {} })
    }
  }
  let pins: Volatile<Record<string, string>> | undefined
  const update = vi.fn(async (_ns: string, patch: { modelGroups: Record<string, string> }) => {
    // Settings commits the patch to the Loader, which writes the plugin's volatile field.
    if (pins !== undefined) updateVolatile(pins, createVolatile(patch.modelGroups))
  })
  class Settings extends Service {
    constructor(inner: Context) { super(inner, 'settings') }
    update(ns: string, patch: { modelGroups: Record<string, string> }) { return update(ns, patch) }
  }
  let search: WebSearchProvider | undefined
  class Web extends Service {
    constructor(inner: Context) { super(inner, 'web') }
    registerSearchProvider(provider: WebSearchProvider) {
      search = provider
      return () => {}
    }
  }
  await ctx.plugin(Account)
  await ctx.plugin(Settings)
  await ctx.plugin(Web)
  class Credentials extends Service {
    constructor(inner: Context) { super(inner, 'credentials') }
  }
  await ctx.plugin(Credentials)
  await ctx.plugin({
    name: 'soleapi',
    inject: soleapi.inject,
    Config: soleapi.Config,
    apply: (inner: Context, config: soleapi.ResolvedConfig) => {
      Object.defineProperty(inner.fiber, 'entry', { value: { options: { id: 'soleapi' } } })
      pins = config.modelGroups
      soleapi.apply(inner, config)
    },
  }, { origin: ORIGIN, modelGroups })
  const searchGroups = async (model: string) => {
    await search!.search({ query: 'q', llm: { provider: 'soleapi', model } })
    return requests.at(-1)!.groups
  }
  return { ctx, update, requests, searchGroups, endpoint }
}

it('lists groups to choose between and pins one through Settings, renaming the model and routing its requests', async () => {
  const { ctx, update, searchGroups } = await mount()
  const listed = await ctx.llm.listModels('soleapi')
  expect(listed).toEqual([
    {
      provider: 'soleapi', id: 'opus', name: 'Claude Opus', inputModalities: ['text'],
      routes: [{ id: 'g1', name: 'Fast', detail: '×0.8' }, { id: 'g2', name: 'Stable', detail: '×1.2' }],
    },
    // A single group leaves nothing to choose and keeps its multiplier beside the name.
    { provider: 'soleapi', id: 'minimax', name: 'MiniMax ×0.6', inputModalities: ['text'] },
  ])
  expect(await searchGroups('opus')).toBeNull()
  const updated = vi.fn()
  ctx.on('llm/models-updated', updated)
  await ctx.llm.setModelRoute('soleapi', 'opus', 'g2')
  expect(update).toHaveBeenCalledWith('soleapi', { modelGroups: { opus: 'g2' } })
  expect(updated).toHaveBeenCalledWith('soleapi')
  expect((await ctx.llm.listModels('soleapi'))[0]).toMatchObject({ name: 'Claude Opus ×1.2', route: 'g2' })
  expect(await searchGroups('opus')).toBe('g2')
  await ctx.llm.setModelRoute('soleapi', 'opus', null)
  expect(update).toHaveBeenLastCalledWith('soleapi', { modelGroups: {} })
  expect(await searchGroups('opus')).toBeNull()
})

it('refuses an unknown model or group, and ignores a pin whose group the catalog no longer lists', async () => {
  const { ctx, update, searchGroups } = await mount({ opus: 'retired' })
  await expect(ctx.llm.setModelRoute('soleapi', 'missing', null)).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  await expect(ctx.llm.setModelRoute('soleapi', 'opus', 'g3')).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
  expect(update).not.toHaveBeenCalled()
  const [opus] = await ctx.llm.listModels('soleapi')
  expect(opus?.route).toBeUndefined()
  expect(opus?.name).toBe('Claude Opus')
  expect(await searchGroups('opus')).toBeNull()
})

it('announces a pin edited in the settings document', async () => {
  const { ctx } = await mount()
  const updated = vi.fn()
  ctx.on('llm/models-updated', updated)
  ctx.emit('loader/volatile-update', [['searchModel']])
  expect(updated).not.toHaveBeenCalled()
  ctx.emit('loader/volatile-update', [['modelGroups']])
  expect(updated).toHaveBeenCalledWith('soleapi')
})

it('reads the catalog and sends requests at the endpoint selected in Settings, without a restart', async () => {
  const { ctx, requests, searchGroups, endpoint } = await mount()
  await searchGroups('opus')
  expect(requests.every(request => request.url.startsWith(`${ORIGIN}/`))).toBe(true)
  requests.length = 0
  endpoint.origin = 'https://direct.example'
  const updated = vi.fn()
  ctx.on('llm/models-updated', updated)
  ctx.emit('deepseek-account/endpoint-updated')
  expect(updated).toHaveBeenCalledWith('soleapi')
  await searchGroups('opus')
  try {
    for await (const _chunk of ctx.llm.stream({
      provider: 'soleapi', model: 'opus',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    })) { /* The fixture answers without a stream; only the destination matters. */ }
  } catch { /* The unreadable answer may also reject the stream; the request is already recorded. */ }
  expect([...new Set(requests.map(request => new URL(request.url).pathname))].sort()).toEqual(['/v1/agent/models', '/v1/messages'])
  expect(requests.every(request => request.url.startsWith('https://direct.example/'))).toBe(true)
})
