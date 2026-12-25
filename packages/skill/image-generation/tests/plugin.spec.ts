/** Skill admission, generation through a stubbed gateway, the live default model, Remote methods, and the file route, in an Agent loop. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service, type Fiber } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import ImageGeneration, { GALLERY_FILE_PATH } from '../src/index.ts'
import { png } from './fixtures.ts'

const ORIGIN = 'https://soleapi.example'
/** Endpoint the account selected for {@link ORIGIN}: gateway requests go here, the public catalog stays on the site. */
const ENDPOINT = 'https://api.soleapi.example'
const TOOLS = ['generate_image', 'list_image_models']
const CATALOG = { code: 0, data: { list: [
  { canonicalName: 'gpt-image-2.6-sunburst', displayName: 'GPT-Image-2.6 Sunburst', providerFamily: 'openai',
    protocols: [{ source: 'openai', taskType: 'image', path: '/v1/images/generations' }, { source: 'openai', taskType: 'image', path: '/v1/images/edits' }] },
  { canonicalName: 'gemini-3.1-flash-image', displayName: 'Gemini 3.1 Flash Image', charges: { image_output: {} },
    protocols: [{ source: 'google', taskType: 'conversation', path: '/v1beta/models/{model}:generateContent' }] },
] } }

afterEach(() => { vi.unstubAllGlobals() })

function call(name: string, args: object = {}): StreamChunk[] {
  const block = { type: 'tool-call' as const, id: brandString<ToolCallId>(`call-${randomUUID()}`), name, arguments: JSON.stringify(args) }
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments },
    { type: 'block-end', index: 0, block },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

const done: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'Done' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  constructor(readonly script: StreamChunk[][]) { super() }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const next = this.script.shift()
    if (next === undefined) throw new Error('image test script exhausted')
    yield* next
  }
}

const urlOf = (input: string | URL | Request): string => input instanceof Request ? input.url : input.toString()

interface GatewayCall { readonly url: string; readonly authorization: string | null; readonly body: unknown }

interface HarnessOptions {
  readonly signedIn?: boolean
  readonly gateway?: (url: string) => Response
  readonly catalog?: () => Response
}

async function harness(script: StreamChunk[][], options: HarnessOptions = {}) {
  const calls: GatewayCall[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input)
    if (url === `${ORIGIN}/api/public/models?locale=en`) return options.catalog?.() ?? Response.json(CATALOG)
    calls.push({ url, authorization: new Headers(init?.headers).get('authorization'), body: init?.body })
    return options.gateway?.(url) ?? Response.json({ data: [{ b64_json: Buffer.from(png(16, 9)).toString('base64') }] })
  }))
  const ctx = new Context()
  const root = await mkdtemp(join(tmpdir(), 'image-generation-'))
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: 'native' } })
  const loop = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(ToolSkill)
  const reject = vi.fn(async () => {})
  class Account extends Service {
    constructor(inner: Context) { super(inner, 'deepseekAccount') }
    endpointFor(site: string) { return Promise.resolve(site === ORIGIN ? ENDPOINT : site) }
    resolveRequestCredential(url: string) {
      expect(url.startsWith(ENDPOINT)).toBe(true)
      return Promise.resolve(options.signedIn === false ? undefined
        : { headers: { authorization: 'Bearer sole_oat_test' }, revoked: new AbortController().signal, reject })
    }
  }
  await ctx.plugin(Account)
  const routes: ConnectionFetchRoute[] = []
  class Connection extends Service {
    readonly fetch = { register: (route: ConnectionFetchRoute) => { routes.push(route); return async () => {} } }
    constructor(inner: Context) { super(inner, 'connection') }
  }
  await ctx.plugin(Connection)
  const configure = vi.fn((_policy: { auto?: boolean }, _owner: unknown) => () => {})
  ctx.provide('settings', { configure } as never)
  const live = await liveConfig(ctx, ImageGeneration, { origin: ORIGIN, root: join(root, 'gallery'), defaultModel: 'gpt-image-2.6-sunburst' })
  const adapter = new ScriptedAdapter(script)
  ctx.llm.registerAdapter(['fixture'], adapter)
  const agent = await loop.create(brandString<SessionId>(`image-${randomUUID()}`), { provider: 'fixture', model: 'fixture' }, { cwd: root })
  return { ctx, agent, adapter, calls, routes, reject, root, live, configure }
}

async function turn(agent: Agent): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Draw' }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

const declared = (request: GenerateOptions | undefined): string[] =>
  request?.tools?.map(tool => tool.name).filter(name => TOOLS.includes(name)).sort() ?? []

/** Text of the tool results in the last request, in order. */
function results(request: GenerateOptions | undefined): string[] {
  return request?.messages.flatMap(message => message.role === 'tool'
    ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []) ?? []
}

describe('image generation', () => {
  it('adds the tools after the skill loads and generates through the default GPT model', async () => {
    const { ctx, agent, adapter, calls, routes } = await harness([
      call('skill', { name: 'image-generation' }),
      call('generate_image', { prompt: 'a red fox', aspect_ratio: '16:9', resolution: '2K' }),
      done,
    ])
    await turn(agent)
    expect(declared(adapter.requests[0])).toEqual([])
    expect(declared(adapter.requests[1])).toEqual(TOOLS)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: `${ENDPOINT}/v1/images/generations`, authorization: 'Bearer sole_oat_test' })
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ model: 'gpt-image-2.6-sunburst', prompt: 'a red fox', n: 1, stream: true, size: '2560x1440' })
    const images = await ctx.imageGeneration.gallery.list()
    expect(images).toHaveLength(1)
    expect(images[0]).toMatchObject({ prompt: 'a red fox', model: 'gpt-image-2.6-sunburst', family: 'openai', width: 16, height: 9,
      aspectRatio: '16:9', resolution: '2K', sessionId: agent.session.id })
    expect(results(adapter.requests[2]).at(-1)).toContain(`- ${images[0]?.id}: `)
    const route = routes.find(candidate => candidate.path === GALLERY_FILE_PATH)
    const served = await route!.fetch(new Request(`http://host${GALLERY_FILE_PATH}?id=${images[0]!.id}`))
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png(16, 9))
    expect((await route!.fetch(new Request(`http://host${GALLERY_FILE_PATH}?id=../x`))).status).toBe(400)
    expect((await route!.fetch(new Request(`http://host${GALLERY_FILE_PATH}?id=img_zz_0000000a`))).status).toBe(404)
  })

  it('edits a gallery image and a workspace file through Gemini', async () => {
    const gemini = Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from(png(4, 4)).toString('base64') } }] } }] })
    const { ctx, agent, adapter, calls, root } = await harness([
      call('skill', { name: 'image-generation' }),
      call('generate_image', { prompt: 'first' }),
      done,
    ])
    await turn(agent)
    const [first] = await ctx.imageGeneration.gallery.list()
    await writeFile(join(root, 'photo.png'), png(3, 3))
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      calls.push({ url: urlOf(input), authorization: null, body: init?.body })
      return gemini.clone()
    })
    adapter.script.push(call('generate_image', { prompt: 'make it blue', model: 'gemini-3.1-flash-image', reference_images: [first!.id, 'photo.png'] }), done)
    await turn(agent)
    expect(calls.at(-1)?.url).toBe(`${ENDPOINT}/v1beta/models/gemini-3.1-flash-image:generateContent`)
    const parts = (JSON.parse(calls.at(-1)?.body as string) as { contents: { parts: object[] }[] }).contents[0]!.parts
    expect(parts).toEqual([
      { inlineData: { mimeType: 'image/png', data: Buffer.from(png(16, 9)).toString('base64') } },
      { inlineData: { mimeType: 'image/png', data: Buffer.from(png(3, 3)).toString('base64') } },
      { text: 'make it blue' },
    ])
    expect((await ctx.imageGeneration.gallery.list())[0]).toMatchObject({ prompt: 'make it blue', family: 'gemini', references: 2 })
  })

  it('reports sign-in, unknown models, and invalid arguments to the model', async () => {
    const { agent, adapter, calls } = await harness([
      call('skill', { name: 'image-generation' }),
      call('generate_image', { prompt: 'x', model: 'dall-e-9' }),
      call('generate_image', { prompt: 'x', count: 99 }),
      call('generate_image', { prompt: 'x', aspect_ratio: '4:3' }),
      call('generate_image', { prompt: 'x' }),
      done,
    ], { signedIn: false })
    await turn(agent)
    const texts = results(adapter.requests.at(-1)).join('\n')
    expect(texts).toContain('"dall-e-9" is not an available image model. Available: gpt-image-2.6-sunburst, gemini-3.1-flash-image')
    expect(texts).toContain('count must be from 1 to 4')
    expect(texts).toContain('GPT image models accept aspect ratios 1:1, 3:2, 2:3, 16:9, 9:16')
    expect(texts).toContain('Ask the user to sign in to SoleAPI')
    expect(texts).not.toContain('do not retry with a different image model')
    expect(calls).toHaveLength(0)
  })

  it('tells the model to keep its image model after a failed request, and lets an unknown model be replaced', async () => {
    const failures: (() => Response)[] = [
      () => new Response(JSON.stringify({ error: { message: 'insufficient balance' } }), { status: 402 }),
      () => { throw Object.assign(new Error('deadline'), { name: 'TimeoutError' }) },
      () => { throw new TypeError('network down') },
      () => Response.json({ data: [] }),
    ]
    const { agent, adapter } = await harness([
      call('skill', { name: 'image-generation' }),
      ...failures.map(() => call('generate_image', { prompt: 'x' })),
      call('generate_image', { prompt: 'x', model: 'dall-e-9' }),
      done,
    ], { gateway: () => failures.shift()!() })
    await turn(agent)
    const texts = results(adapter.requests.at(-1)).filter(text => text.includes('image') || text.includes('SoleAPI'))
    const keep = 'A failed request is not a reason to change models: do not retry with a different image model. '
      + 'Tell the user what failed, and switch models only if they ask.'
    for (const failure of ['SoleAPI returned 402: insufficient balance', 'The image request exceeded', 'The image request failed: network down', 'The model returned no image.']) {
      expect(texts.find(text => text.includes(failure))).toContain(keep)
    }
    const unknown = texts.find(text => text.includes('"dall-e-9" is not an available image model'))
    expect(unknown).toBeDefined()
    expect(unknown).not.toContain(keep)
  })

  it('invalidates a rejected grant', async () => {
    const response = new Response('{}', { status: 401, headers: { 'x-soleapi-auth-status': 'invalid_grant' } })
    const { agent, reject } = await harness([call('skill', { name: 'image-generation' }), call('generate_image', { prompt: 'x' }), done], { gateway: () => response })
    await turn(agent)
    expect(reject).toHaveBeenCalledOnce()
  })

  it('follows and deletes gallery images through the Remote methods', async () => {
    const { ctx, agent } = await harness([call('skill', { name: 'image-generation' }), call('generate_image', { prompt: 'x', count: 2 }), done],
      { gateway: () => Response.json({ data: [{ b64_json: Buffer.from(png(1, 1)).toString('base64') }, { b64_json: Buffer.from(png(2, 2)).toString('base64') }] }) })
    const lifetime = new AbortController()
    const follow = ctx.imageGeneration.follow(lifetime.signal)[Symbol.asyncIterator]()
    expect((await follow.next()).value).toEqual([])
    await turn(agent)
    const listing = (await follow.next()).value as { id: string }[]
    expect(listing.length).toBeGreaterThanOrEqual(1)
    const images = await ctx.imageGeneration.gallery.list()
    expect(images).toHaveLength(2)
    await ctx.imageGeneration.delete(images[0]!.id)
    await expect(ctx.imageGeneration.delete(images[0]!.id)).rejects.toMatchObject({ code: 'image-generation/not-found' })
    expect(await ctx.imageGeneration.gallery.list()).toHaveLength(1)
    lifetime.abort()
    await follow.return?.()
  })

  it('applies an edited default model to the next call and keeps its own fields off the generated settings pages', async () => {
    const { ctx, agent, adapter, calls, live, configure } = await harness([
      call('skill', { name: 'image-generation' }),
      call('generate_image', { prompt: 'first' }),
      done,
    ])
    const [policy, owner] = configure.mock.calls[0] as unknown[]
    expect(policy).toEqual({ auto: false })
    // The settings service keys page policies by the owner's own fiber; compare identities, since printing a Fiber walks Context proxies.
    expect(Object.is((owner as Fiber).ctx.fiber, live.fiber.ctx.fiber)).toBe(true)
    await turn(agent)
    expect(calls.at(-1)?.url).toBe(`${ENDPOINT}/v1/images/generations`)
    await live.update({ defaultModel: 'gemini-3.1-flash-image' })
    const gemini = Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from(png(2, 2)).toString('base64') } }] } }] })
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = urlOf(input)
      if (url === `${ORIGIN}/api/public/models?locale=en`) return Response.json(CATALOG)
      calls.push({ url, authorization: null, body: init?.body })
      return gemini.clone()
    })
    adapter.script.push(call('list_image_models'), call('generate_image', { prompt: 'second' }), done)
    await turn(agent)
    expect(results(adapter.requests.at(-2)).at(-1)).toContain('Default model: gemini-3.1-flash-image')
    expect(calls.at(-1)?.url).toBe(`${ENDPOINT}/v1beta/models/gemini-3.1-flash-image:generateContent`)
    expect((await ctx.imageGeneration.gallery.list())[0]).toMatchObject({ prompt: 'second', model: 'gemini-3.1-flash-image' })
  })

  it('lists the image models through the Remote method and reports an unreadable catalog', async () => {
    let failing = false
    const { ctx } = await harness([], { catalog: () => failing ? new Response('down', { status: 503 }) : Response.json(CATALOG) })
    expect((await ctx.imageGeneration.models()).map(model => model.id)).toEqual(['gpt-image-2.6-sunburst', 'gemini-3.1-flash-image'])
    failing = true
    const fresh = await harness([], { catalog: () => new Response('down', { status: 503 }) })
    await expect(fresh.ctx.imageGeneration.models()).rejects.toMatchObject({
      code: 'image-generation/catalog-unavailable', details: { reason: 'SoleAPI model catalog returned 503' },
    })
  })
})
