/** SoleAPI catalog and protocol routing for the soleapi-agent profile. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-fs'
// Type-only: `settings.update` and the Loader's `loader/volatile-update` event.
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { WebError, type WebSearchProvider, type WebSearchRequest } from '@deepseek-ai/dsh-web'
import { LlmAdapter, LlmError, resolveImageAttachmentAccess, type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo, type PreparedAdapterCall, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type PiAiModelProfile, type PiAiProviderProfile, type PiAiReasoningEfforts } from '@deepseek-ai/dsh-llm-pi-ai'
import { authContextFrom, credentialStoreFrom } from '@deepseek-ai/dsh-llm-pi-ai/auth'
import { catalogAnthropicThinking, catalogReasoningEfforts, resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/config'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { chooseSearchModel, parseSearchResponse, searchRequest, type SearchTarget } from './web-search.ts'

/** Cordis name of the desktop integration plugin. */
export const name = 'soleapi'
/** Host services required for credentials and model registration. */
export const inject = ['credentials', 'deepseekAccount', 'llm']

/** Deployment choices for the SoleAPI data plane. */
export interface Config {
  /** SoleAPI origin that issued the stored credential; the account's endpoint choice decides where requests go. */
  origin: string
  /** Interval between successful catalog reloads. */
  catalogRefreshMs?: number
  /** Deadline for catalog requests. */
  requestTimeoutMs?: number
  /** Optional SoleAPI provider group identifiers to use for the catalog and inference. */
  groups?: string[]
  /**
   * Provider group each model's requests are pinned to, by model id; a model without one, or whose group the catalog no
   * longer lists, is routed by the site. `setModelRoute` writes this field through Settings without remounting.
   */
  modelGroups?: Record<string, string>
  /**
   * Catalog model that runs `web_search` when the calling turn's model cannot search; empty falls back to the site
   * default model, then to the first catalog model whose site entry marks web search available.
   */
  searchModel?: string
  /** Output token budget of one search answer. */
  searchMaxOutputTokens?: number
  /** Upper bound on native searches the model may run for one query. */
  searchMaxSearches?: number
}

/** The deployment choices after `Config` applied its defaults; `modelGroups` follows Settings writes. */
export interface ResolvedConfig {
  /** SoleAPI origin that issued the stored credential. */
  origin: string
  /** Interval between successful catalog reloads. */
  catalogRefreshMs: number
  /** Deadline for catalog requests. */
  requestTimeoutMs: number
  /** SoleAPI provider group identifiers the catalog and inference use; empty leaves the account's groups. */
  groups: string[]
  /** Provider group each model's requests are pinned to, by model id, as Settings last wrote it. */
  modelGroups: Volatile<Record<string, string>>
  /** Catalog model that runs `web_search` when the calling turn's model cannot search; empty falls back to the site default. */
  searchModel: string
  /** Output token budget of one search answer. */
  searchMaxOutputTokens: number
  /** Upper bound on native searches the model may run for one query. */
  searchMaxSearches: number
}

/** Validation of the SoleAPI deployment choices. */
export const Config: Schema<Config, ResolvedConfig> = Schema.object({
  origin: Schema.string().required(),
  catalogRefreshMs: Schema.number().min(1_000).max(86_400_000).default(600_000),
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(15_000),
  groups: Schema.array(Schema.string()).default([]),
  modelGroups: Schema.dict(Schema.string()).default({}).volatile(),
  searchModel: Schema.string().default(''),
  searchMaxOutputTokens: Schema.number().min(256).max(32_768).step(1).default(4_096),
  searchMaxSearches: Schema.number().min(1).max(10).step(1).default(3),
})

const provider = 'soleapi'
const record = credentialKey('soleapi-agent', 'account')
// `auto` resolves to the default model the site designates for this account; the name must not suggest per-request routing.
const automaticModel: LlmModelInfo = { provider, id: 'auto', name: 'SoleAPI Default', inputModalities: ['text'] }
const protocol = z.enum(['messages', 'responses', 'gemini'])
const decimal = z.string().regex(/^\d+(?:\.\d+)?$/)
const catalog = z.object({
  /** Site-designated default (admin choice, else the lowest input price); null only for an empty catalog. */
  defaultModel: z.string().min(1).nullable(),
  models: z.array(z.object({
    id: z.string().min(1),
    name: z.string(),
    protocol,
    contextWindow: z.number().int().positive().nullable(),
    maxOutputTokens: z.number().int().positive().nullable(),
    /** `webSearch: false` marks a model whose native search tool the gateway cannot serve; absent means available. */
    capabilities: z.object({ image: z.boolean().optional(), reasoning: z.boolean().optional(), webSearch: z.boolean().optional() }),
    /** Reasoning levels the site configured, in the gateway's words, weakest first; empty when unconfigured. */
    reasoningLevels: z.array(z.string()).default([]),
    /** Provider groups that can serve this model for the account, cheapest multiplier first. */
    groups: z.array(z.object({ id: z.string().min(1), name: z.string(), multiplier: decimal })),
  })),
})
type Model = z.infer<typeof catalog>['models'][number]

const api = {
  messages: 'anthropic-messages',
  responses: 'openai-responses',
  gemini: 'google-generative-ai',
} satisfies Record<Model['protocol'], string>

// Installed pi-ai catalog holding each protocol's vendor models: their reasoning levels and wire spellings.
const vendor = {
  messages: 'anthropic',
  responses: 'openai',
  gemini: 'google',
} satisfies Record<Model['protocol'], string>

// The gateway's reasoning words as pi-ai thinking levels: its "none" is pi-ai's "off".
const thinkingLevel = {
  none: 'off',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
} as const
const isGatewayLevel = (word: string): word is keyof typeof thinkingLevel => Object.hasOwn(thinkingLevel, word)

// What "off" sends when the vendor catalog has no spelling for it: Responses takes effort "none", the others omit reasoning.
const offWire = {
  messages: null,
  responses: 'none',
  gemini: null,
} satisfies Record<Model['protocol'], string | null>

// The site's levels win, spelled as the vendor catalog spells them where it knows the model. Without them, the vendor
// catalog's own levels apply; a model it does not list gets levels every protocol accepts, and no "off" that would send
// a value the model may reject. pi-ai refuses levels offering nothing beyond "off", so such a list counts as unconfigured.
function reasoningEfforts(model: Model): PiAiReasoningEfforts {
  const unusable = unusableLevels(model)
  const known = catalogReasoningEfforts(vendor[model.protocol], model.id)
  const levels = model.reasoningLevels.filter(isGatewayLevel).map(word => thinkingLevel[word]).filter(level => !unusable.includes(level))
  if (!levels.some(level => level !== 'off')) {
    return known === undefined
      ? { low: 'low', medium: 'medium', high: 'high' }
      : Object.fromEntries(Object.entries(known).filter(([level]) => !unusable.includes(level)))
  }
  return Object.fromEntries(levels.map((level) => {
    const wire = known?.[level]
    return [level, wire !== undefined ? wire : level === 'off' ? offWire[model.protocol] : level]
  }))
}

/**
 * Whether a Claude model takes an effort level rather than a token budget, which cannot tell `xhigh` or `max` from
 * `high`. Claude takes levels from version 4.6 on; the version decides for models newer than the installed catalog.
 */
function takesEffortLevel(id: string): boolean {
  const known = catalogAnthropicThinking(id)
  if (known !== undefined) return known.forceAdaptiveThinking
  const [, major, minor] = /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? []
  return Number(major) > 4 || Number(major) === 4 && Number(minor) >= 6
}

/**
 * Levels a Messages model cannot tell apart from another one: effort names start at `low`, and a token budget is the
 * same for `xhigh` and `max` as for `high`.
 */
function unusableLevels(model: Model): readonly string[] {
  if (model.protocol !== 'messages') return []
  return takesEffortLevel(model.id) ? ['minimal'] : ['xhigh', 'max']
}

/** The group a model's requests are pinned to, while the catalog still lists it for the model. */
function pinnedGroup(model: Model, pins: Readonly<Record<string, string>>): Model['groups'][number] | undefined {
  const id = pins[model.id]
  return id === undefined ? undefined : model.groups.find(group => group.id === id)
}

// The multiplier sits beside the name when one group serves the model: the only one, or the pinned one.
function display(model: Model, pinned: Model['groups'][number] | undefined): string {
  const name = model.name || model.id
  const [only, ...others] = model.groups
  const shown = pinned ?? (others.length === 0 ? only : undefined)
  return shown === undefined ? name : `${name} ×${shown.multiplier}`
}

function describe(model: Model): PiAiModelProfile {
  return {
    id: model.id,
    name: model.name || model.id,
    ...(model.contextWindow === null ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxOutputTokens === null ? {} : { maxTokens: model.maxOutputTokens }),
    input: model.capabilities.image === true ? ['text', 'image'] : ['text'],
    reasoningEfforts: model.capabilities.reasoning === true ? reasoningEfforts(model) : false,
    ...(model.protocol === 'messages' && takesEffortLevel(model.id)
      ? { compat: { forceAdaptiveThinking: true, supportsTemperature: catalogAnthropicThinking(model.id)?.supportsTemperature ?? false } }
      : {}),
  }
}

/** A catalog generation binds model metadata to the SDK's protocol dispatch. */
interface Snapshot {
  /** Endpoint the catalog came from and `transport` sends to; a later switch starts a new generation. */
  readonly endpoint: string
  readonly models: ReadonlyMap<string, Model>
  readonly defaultModel: string | null
  readonly transport: PiAiAdapter
  readonly expires: number
  readonly revoked: AbortSignal
}

class SoleapiAdapter extends LlmAdapter {
  private snapshot: Snapshot | undefined
  private generation = 0
  private pending: Promise<Snapshot | undefined> | undefined
  private readonly lifetime = new AbortController()
  private readonly groupHeader: Record<string, string>

  constructor(
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly origin: string,
    /** The Loader entry Settings writes `modelGroups` to; absent when the plugin is not mounted from a profile entry. */
    private readonly entryId: string | undefined,
  ) {
    super()
    this.groupHeader = config.groups.length === 0 ? {} : { 'x-soleapi-groups': config.groups.join(',') }
  }

  /** The pinned group of each model, as Settings last wrote it. */
  private pins(): Readonly<Record<string, string>> {
    return this.config.modelGroups.get()
  }

  /** The group header for one model's requests: its pinned group while the catalog lists it, else the configured groups. */
  private routeHeader(id: string | undefined): Record<string, string> {
    const model = id === undefined ? undefined : this.snapshot?.models.get(id)
    const pinned = model === undefined ? undefined : pinnedGroup(model, this.pins())
    return pinned === undefined ? this.groupHeader : { 'x-soleapi-groups': pinned.id }
  }

  close(): void {
    this.lifetime.abort()
  }

  /** Drop the catalog after the account or its endpoint changed, and read it again. */
  catalogChanged(): void {
    this.generation++
    this.snapshot = undefined
    this.pending = undefined
    this.ctx.emit('llm/models-updated', provider)
    void this.refresh().catch(() => {
      // A later picker read retries a catalog request that could not complete.
    })
  }

  override providerInfo(): { id: string; name: string } {
    return { id: provider, name: 'SoleAPI' }
  }

  private async credential(endpoint = this.origin) {
    return this.ctx.deepseekAccount.resolveRequestCredential(endpoint)
  }

  private async streamTransport(endpoint: string, model: string) {
    const { fetch: fetchGateway, revoked } = await this.gateway(endpoint, model)
    // The SDK expects nonempty key input even when the gateway transport owns the Authorization header.
    return { apiKey: 'soleapi-agent', fetch: fetchGateway, revoked }
  }

  /**
   * A fetch bound to the signed-in credential that only reaches one endpoint and invalidates a rejected grant.
   * @param endpoint - origin the requests are sent to.
   * @param model - the catalog model the requests run, whose pinned group they are sent to.
   */
  private async gateway(endpoint: string, model: string): Promise<{ fetch: typeof fetch; revoked: AbortSignal }> {
    const credential = await this.credential(endpoint)
    const authorization = credential?.headers.authorization
    if (credential === undefined || authorization === undefined || !authorization.startsWith('Bearer sole_oat_')) {
      throw new LlmError('Sign in to SoleAPI to run a model', 'ACCOUNT_SIGN_IN_REQUIRED')
    }
    const fetchGateway: typeof fetch = async (input, options) => {
      const request = input instanceof Request ? input : undefined
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin !== endpoint || url.username || url.password) {
        throw new LlmError('SoleAPI transport rejected the request destination', 'INVALID_CONFIG')
      }
      const headers = new Headers(options?.headers ?? request?.headers)
      headers.delete('x-api-key')
      headers.delete('x-goog-api-key')
      headers.set('authorization', authorization)
      headers.set('user-agent', 'soleapi-agent')
      for (const [key, value] of Object.entries(this.routeHeader(model))) headers.set(key, value)
      const signal = AbortSignal.any([credential.revoked, this.lifetime.signal, ...(options?.signal == null ? [] : [options.signal])])
      const response = await fetch(request ?? url, { ...options, headers, redirect: 'error', signal })
      if (response.status === 401 && response.headers.get('x-soleapi-auth-status') === 'invalid_grant') {
        await credential.reject()
      }
      return response
    }
    return { fetch: fetchGateway, revoked: credential.revoked }
  }

  /**
   * Whether a signed-in credential exists to send a search with. Reads only the local credential store.
   * @returns false while signed out.
   */
  async signedIn(): Promise<boolean> {
    const credential = await this.credential()
    return credential !== undefined && !credential.revoked.aborted
  }

  /**
   * Run one native web search on the calling turn's model when the site serves its search tool, otherwise on the
   * configured or first search-capable catalog model.
   * @param request - query and the calling turn's chat selection.
   * @param signal - tool-call cancellation.
   * @returns the model's answer and cited sources.
   */
  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<ReturnType<typeof parseSearchResponse>> {
    const current = await this.available()
    if (current === undefined) {
      if (!await this.signedIn()) throw new WebError('Sign in to SoleAPI to search the web', 'WEB_PROVIDER_UNAVAILABLE')
      throw new WebError('SoleAPI model catalog is unavailable', 'WEB_PROVIDER_FAILED')
    }
    const target = this.searchTarget(current, request.llm)
    const http = searchRequest(target, request.query, {
      maxOutputTokens: this.config.searchMaxOutputTokens, maxSearches: this.config.searchMaxSearches,
    })
    let fetchGateway: typeof fetch
    try {
      fetchGateway = (await this.gateway(current.endpoint, target.model)).fetch
    } catch (error) {
      throw new WebError('Sign in to SoleAPI to search the web', 'WEB_PROVIDER_UNAVAILABLE', { cause: error })
    }
    let response: Response
    try {
      response = await fetchGateway(new URL(http.path, current.endpoint), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...http.headers },
        body: JSON.stringify(http.body),
        ...signal === undefined ? {} : { signal },
      })
    } catch (error) {
      if (signal?.aborted) throw new WebError('SoleAPI search was cancelled', 'WEB_ABORTED', { cause: error })
      throw new WebError('SoleAPI search request failed', 'WEB_PROVIDER_FAILED', { cause: error })
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 500)
      throw new WebError(`SoleAPI search on ${target.model} failed with HTTP ${String(response.status)}${detail ? `: ${detail}` : ''}`,
        'WEB_PROVIDER_FAILED')
    }
    return parseSearchResponse(target.protocol, await response.json())
  }

  private searchTarget(current: Snapshot, llm: WebSearchRequest['llm']): SearchTarget {
    const siteDefault = current.defaultModel ?? undefined
    const requested = llm?.provider !== provider ? undefined : llm.model === automaticModel.id ? siteDefault : llm.model
    const target = chooseSearchModel(
      [...current.models.values()].map(model => ({ protocol: model.protocol, model: model.id, webSearch: model.capabilities.webSearch })),
      [requested, this.config.searchModel === '' ? undefined : this.config.searchModel, siteDefault],
    )
    if (target === undefined) throw new WebError('No SoleAPI model available to this account can search the web', 'WEB_PROVIDER_UNAVAILABLE')
    return target
  }

  refresh(): Promise<Snapshot | undefined> {
    if (this.lifetime.signal.aborted) return Promise.resolve(undefined)
    if (this.pending !== undefined) return this.pending
    const fresh = this.fetchCatalog().finally(() => {
      if (this.pending === fresh) this.pending = undefined
    })
    this.pending = fresh
    return fresh
  }

  private async fetchCatalog(): Promise<Snapshot | undefined> {
    const generation = this.generation
    const endpoint = await this.ctx.deepseekAccount.endpointFor(this.origin)
    const credential = await this.credential(endpoint)
    if (credential === undefined || credential.revoked.aborted) return undefined
    const previous = this.snapshot
    const signal = AbortSignal.any([credential.revoked, this.lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
    const response = await fetch(new URL('/v1/agent/models', endpoint), {
      headers: { ...credential.headers, ...this.groupHeader, 'user-agent': 'soleapi-agent' },
      redirect: 'error', signal,
    })
    if (response.status === 401 && response.headers.get('x-soleapi-auth-status') === 'invalid_grant') {
      await credential.reject()
      return undefined
    }
    if (!response.ok) throw new LlmError('SoleAPI model catalog is unavailable', 'HTTP_503')
    const parsed = catalog.safeParse(await response.json())
    if (!parsed.success) throw new LlmError('SoleAPI model catalog is invalid', 'MALFORMED_RESPONSE')
    if (signal.aborted || generation !== this.generation || this.snapshot !== previous) return this.snapshot
    const models = new Map(parsed.data.models.map(model => [model.id, model]))
    const routes: Record<string, PiAiProviderProfile> = {}
    for (const model of models.values()) {
      const route = routes[model.protocol] ??= {
        api: api[model.protocol],
        baseURL: endpoint + (model.protocol === 'messages' ? '' : model.protocol === 'gemini' ? '/v1beta' : '/v1'),
        models: [],
      }
      route.models?.push(describe(model))
    }
    const profiles = resolveProfiles(routes)
    const transport = new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: () => Promise.resolve(undefined),
      streamTransport: ({ model }) => this.streamTransport(endpoint, model),
      auth: { credentials: credentialStoreFrom(this.ctx), authContext: authContextFrom(this.ctx) },
      resolveAttachments: () => this.ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
        attachments, hostPath => this.ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
      ),
    })
    const snapshot = {
      endpoint, models, defaultModel: parsed.data.defaultModel, transport,
      expires: Date.now() + this.config.catalogRefreshMs, revoked: credential.revoked,
    }
    this.snapshot = snapshot
    if (JSON.stringify([...previous?.models.values() ?? []]) !== JSON.stringify([...models.values()])
      || previous?.defaultModel !== snapshot.defaultModel) {
      this.ctx.emit('llm/models-updated', provider)
    }
    return snapshot
  }

  private async available(): Promise<Snapshot | undefined> {
    const previous = this.snapshot
    if (previous !== undefined && !previous.revoked.aborted && previous.expires > Date.now()) return previous
    try {
      return await this.refresh()
    } catch {
      return previous?.revoked.aborted === false && this.snapshot === previous ? previous : undefined
    }
  }

  override async listModels(): Promise<readonly LlmModelInfo[]> {
    const current = await this.available()
    if (current === undefined) {
      const credential = await this.credential()
      return credential?.revoked.aborted === false ? [automaticModel] : []
    }
    const pins = this.pins()
    return [...current.models.values()].map((model) => {
      const pinned = pinnedGroup(model, pins)
      // A single group leaves nothing to choose.
      const routes = model.groups.length < 2 ? undefined : model.groups.map(group => ({ id: group.id, name: group.name, detail: `×${group.multiplier}` }))
      return {
        provider, id: model.id, name: display(model, pinned),
        inputModalities: model.capabilities.image === true ? ['text', 'image'] : ['text'],
        ...routes === undefined ? {} : { routes, ...pinned === undefined ? {} : { route: pinned.id } },
      } satisfies LlmModelInfo
    })
  }

  /**
   * Pin a catalog model's requests to one of its provider groups, or return it to site routing, and store the choice in
   * this plugin's `modelGroups` through Settings, in the local profile.
   * @param _provider - the soleapi provider route.
   * @param id - a catalog model id.
   * @param route - one of the model's provider group ids, or null for site routing.
   * @returns after Settings committed the choice.
   */
  override async setModelRoute(_provider: string, id: string, route: string | null): Promise<void> {
    const model = (await this.available())?.models.get(id)
    if (model === undefined) throw new LlmError(`This model is not available on SoleAPI: ${id}`, 'UNKNOWN_MODEL')
    if (route !== null && !model.groups.some(group => group.id === route)) {
      throw new LlmError(`SoleAPI does not serve ${id} through group ${route}`, 'INVALID_CONFIG')
    }
    const settings = this.ctx.get('settings')
    if (settings === undefined || this.entryId === undefined) {
      throw new LlmError('Choosing a SoleAPI group requires the settings service and a profile entry', 'INVALID_CONFIG')
    }
    const { [id]: _previous, ...others } = this.pins()
    await settings.update(this.entryId, { modelGroups: route === null ? others : { ...others, [id]: route } })
    this.ctx.emit('llm/models-updated', provider)
  }

  override imageRequestTarget(_provider: string, id: string, image: ImageAttachmentRef) {
    const current = this.snapshot
    const model = current?.models.get(id)
    return current === undefined || model === undefined
      ? super.imageRequestTarget(provider, id, image)
      : current.transport.imageRequestTarget(model.protocol, id, image)
  }

  override async resolveModel(route: string, id: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    if (id === automaticModel.id && this.snapshot === undefined) {
      signal?.throwIfAborted()
      return automaticModel
    }
    return (await this.prepareCall(route, id, signal)).model
  }

  override async prepareCall(_route: string, id: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    signal?.throwIfAborted()
    const current = await this.available()
    signal?.throwIfAborted()
    if (current === undefined) {
      if (await this.credential() === undefined) throw new LlmError('Sign in to SoleAPI to run a model', 'ACCOUNT_SIGN_IN_REQUIRED')
      throw new LlmError('SoleAPI model catalog is unavailable', 'HTTP_503')
    }
    const model = current.models.get(id === automaticModel.id ? current.defaultModel ?? '' : id)
    if (model === undefined) throw new LlmError('This model is not available on SoleAPI', 'UNKNOWN_MODEL')
    const prepared = await current.transport.prepareCall(model.protocol, model.id, signal)
    return {
      model: { ...prepared.model, provider, id },
      stream: options => prepared.stream({ ...options, provider: model.protocol, model: model.id }),
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const prepared = await this.prepareCall(options.provider, options.model, options.signal)
    yield* prepared.stream(options)
  }
}

/**
 * Register the sole public provider and refresh its catalog when the account changes.
 * @param ctx - profile context with account and inference services.
 * @param config - site and model catalog configuration.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  // Cordis resolves the config with `Config`; resolving again would detach `modelGroups` from Settings updates.
  const resolved = config
  const url = new URL(resolved.origin)
  if (url.origin !== resolved.origin || url.username || url.password ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) {
    throw new Error('soleapi: configure an HTTPS site origin or an HTTP loopback origin for development')
  }
  const adapter = new SoleapiAdapter(ctx, resolved, url.origin, ctx.fiber.entry?.options.id)
  const searchProvider: WebSearchProvider = {
    id: provider,
    title: 'SoleAPI',
    description: {
      en: 'Searches with the native web search of the current model, or of a search-capable model on your SoleAPI account. '
        + 'Each search is a billed model request.',
      zh: '使用当前模型自带的联网搜索；当前模型不支持时，改用账户中支持搜索的模型。每次搜索按一次模型请求计费。',
    },
    available: () => true,
    ready: () => adapter.signedIn(),
    search: (request, signal) => adapter.search(request, signal),
  }
  ctx.inject(['web'], (scoped) => {
    scoped.effect(() => scoped.web.registerSearchProvider(searchProvider), 'soleapi: web search provider')
  })
  ctx.effect(() => {
    const registration = ctx.llm.registerAdapter([provider], adapter)
    const interval = setInterval(() => {
      void adapter.refresh().catch(() => {
        // A rejected refresh leaves the previous catalog usable for this login.
      })
    }, resolved.catalogRefreshMs)
    interval.unref()
    return () => {
      clearInterval(interval)
      adapter.close()
      registration()
    }
  })
  ctx.on('credentials/record-updated', (key) => {
    if (key === record) adapter.catalogChanged()
  })
  ctx.on('deepseek-account/endpoint-updated', () => { adapter.catalogChanged() })
  // A pin edited in the settings document renames the model and changes its route.
  ctx.on('loader/volatile-update', (paths) => {
    if (paths.some(path => path[0] === 'modelGroups')) ctx.emit('llm/models-updated', provider)
  })
}
