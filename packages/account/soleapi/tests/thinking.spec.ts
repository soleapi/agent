/** The reasoning setting a Claude model's request carries to the SoleAPI gateway. */
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createUserMessage, type ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as soleapi from '../src/index.ts'

const ORIGIN = 'https://soleapi.example'
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']

afterEach(() => { vi.unstubAllGlobals() })

/** Mount SoleAPI with one catalog model; `body` is the last model request the gateway received. */
async function mount(model: string, reasoningLevels: string[] = LEVELS, protocol = 'messages') {
  let body: Record<string, unknown> | undefined
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/v1/agent/models')) {
      return Response.json({ defaultModel: model, models: [{
        id: model, name: model, protocol, contextWindow: 200_000, maxOutputTokens: 64_000,
        capabilities: { reasoning: true }, reasoningLevels, groups: [],
      }] })
    }
    body = await new Request(input, init).json() as Record<string, unknown>
    return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'stop here' } }, { status: 400 })
  }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  class Account extends Service {
    constructor(inner: Context) { super(inner, 'deepseekAccount') }
    endpointFor(site: string) { return Promise.resolve(site) }
    resolveRequestCredential() {
      return Promise.resolve({ headers: { authorization: 'Bearer sole_oat_test' }, revoked: new AbortController().signal, reject: async () => {} })
    }
  }
  class Settings extends Service { constructor(inner: Context) { super(inner, 'settings') } }
  class Credentials extends Service { constructor(inner: Context) { super(inner, 'credentials') } }
  class Web extends Service {
    constructor(inner: Context) { super(inner, 'web') }
    registerSearchProvider() { return () => {} }
  }
  for (const service of [Account, Settings, Credentials, Web]) await ctx.plugin(service)
  await ctx.plugin(soleapi, { origin: ORIGIN })
  return { ctx, body: () => body }
}

/** The levels the model picker offers for `model`. */
async function offered(...args: Parameters<typeof mount>): Promise<string[]> {
  const { ctx } = await mount(...args)
  await ctx.llm.listModels('soleapi')
  const info = await ctx.llm.resolveModelInfo('soleapi', args[0])
  return info.reasoning?.efforts.map(effort => effort.id) ?? []
}

/** Send one message to `model` at `effort` and return the request body the gateway receives. */
async function sent(model: string, effort: string): Promise<Record<string, unknown>> {
  const { ctx, body: received } = await mount(model)
  try {
    for await (const _chunk of ctx.llm.stream({
      provider: 'soleapi', model, reasoningEffort: brandString<ReasoningEffortId>(effort),
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })],
    })) { /* The stub ends every request with an error. */ }
  } catch { /* A refused request may also reject the stream; the body is already captured. */ }
  const body = received()
  if (body === undefined) throw new Error('no model request was sent')
  return body
}

it.each([
  ['claude-opus-5-5', 'high'], ['claude-opus-5-5', 'xhigh'], ['claude-opus-5-5', 'max'], ['claude-opus-4-6', 'max'],
  // Newer than the installed catalog.
  ['claude-opus-5-6', 'xhigh'], ['claude-sonnet-6', 'low'], ['claude-haiku-4-9-20270101', 'medium'],
])('sends %s the chosen level %s by name', async (model, effort) => {
  const body = await sent(model, effort)
  expect(body.thinking).toMatchObject({ type: 'adaptive' })
  expect(body.output_config).toEqual({ effort })
})

it.each(['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-opus-4-20250514', 'claude-3-7-sonnet-20250219', 'MiniMax-M3'])(
  'sends %s, which takes no levels, a token budget', async (model) => {
    const body = await sent(model, 'high')
    expect(body.thinking).toMatchObject({ type: 'enabled', budget_tokens: 16_384 })
    expect(body).not.toHaveProperty('output_config')
  })

it.each<[string, string[], string, string[]]>([
  // A token budget is the same for these two as for high.
  ['claude-haiku-4-5', ['low', 'medium', 'high', 'xhigh', 'max'], 'messages', ['low', 'medium', 'high']],
  ['MiniMax-M3', ['xhigh', 'max'], 'messages', ['low', 'medium', 'high']],
  // Claude's effort names start at low.
  ['claude-opus-5-6', ['minimal', 'low', 'high', 'max'], 'messages', ['low', 'high', 'max']],
  ['claude-opus-5', [], 'messages', ['off', 'low', 'medium', 'high', 'xhigh', 'max']],
  ['gpt-9', ['minimal', 'high', 'max'], 'responses', ['minimal', 'high', 'max']],
])('offers %s only levels that differ (site levels %j, %s)', async (model, levels, protocol, expected) => {
  expect(await offered(model, levels, protocol)).toEqual(expected)
})
