/**
 * Image generation through the SoleAPI gateway in the official OpenAI Images and Gemini `generateContent` formats,
 * with a local gallery. The `generate_image` and `list_image_models` tools are added for an Agent after the bundled
 * `image-generation` skill loads; each generated image is stored in the gallery directory and, when the calling model
 * accepts images, attached to the tool result. The `imageGeneration` Remote namespace follows and deletes gallery
 * images and lists the image models, and `GET /api/image-generation/file?id=` serves image bytes to owner Peers. The
 * default model is a live setting in this plugin's settings namespace, edited from the gallery page.
 * @module @deepseek-ai/dsh-image-generation
 */
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-deepseek-account'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-settings'
import { BUNDLED_SKILL_RANK, type SkillCandidate, type SkillDefinition, type SkillProvider } from '@deepseek-ai/dsh-skill'
import { defineTool, ToolContextUnavailableError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import { ImageModelCatalog, imageModelsOf } from './catalog.ts'
import { ImageGenerationError, type ImageErrorCode } from './error.ts'
import { Gallery, isGalleryId } from './gallery.ts'
import { ASPECT_RATIOS, RESOLUTIONS, generate, type AspectRatio, type GatewayFetch, type ImageRequest,
  type ReferenceImage, type Resolution } from './gateway.ts'
import { mediaTypeOf } from './image-bytes.ts'
import type { GalleryImage, ImageModel } from './types.ts'

export type * from './types.ts'
export { IMAGE_ERROR_CODES, ImageGenerationError, type ImageErrorCode } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Image generation tools, gallery, and its Remote namespace. */
    imageGeneration: ImageGeneration
  }
}

/** Path of the Fetch route serving gallery image bytes. */
export const GALLERY_FILE_PATH = '/api/image-generation/file'

/** Deployment settings of the image tools and gallery, after schema defaults have been applied. */
export interface ResolvedConfig {
  /** SoleAPI origin serving the public model catalog; gateway requests go to the endpoint the account selected for it. */
  origin: string
  /** Absolute gallery directory. */
  root: string
  /** Model id used when a call names none; read at each call, so an edit applies to the next call. */
  defaultModel: Volatile<string>
  /** Skill names whose successful loading adds the image tools from the following step. */
  activationSkills: string[]
  /** Deadline of one generation request, including the response body. */
  requestTimeoutMs: number
  /** How long a read of the public model catalog answers later calls. */
  catalogTtlMs: number
  /** Maximum images one call generates. */
  maxImagesPerCall: number
  /** Maximum reference images of one call. */
  maxReferenceImages: number
  /** Maximum bytes of one reference image. */
  maxImageBytes: number
}

/** Deployment settings as written in cordis.yml: every field with a default may be omitted. */
export type Config = Pick<ResolvedConfig, 'origin' | 'root'> & { defaultModel: string } & Partial<Omit<ResolvedConfig, 'defaultModel'>>

const SKILL_NAME = 'image-generation'
const TOOL_NAMES: readonly string[] = ['generate_image', 'list_image_models']
const SKILL_URL = new URL('../assets/image-generation/SKILL.md', import.meta.url)
const SKILL_BASE = { kind: 'directory', path: fileURLToPath(new URL('../assets/image-generation/', import.meta.url)) } as const
const SKILL: SkillCandidate = {
  name: SKILL_NAME,
  description: 'Generate or edit images with GPT and Gemini image models through SoleAPI, and keep them in the local gallery. Load first to enable generate_image and list_image_models whenever the user asks to draw, generate, design, illustrate, or edit a picture.',
  invocation: { modelInvocable: true, userInvocable: true },
  provider: SKILL_NAME,
  source: 'bundled',
  resourceBase: SKILL_BASE,
  rank: BUNDLED_SKILL_RANK,
  locator: SKILL_URL,
}

const IMAGE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" }

/**
 * Failures of a request the chosen model received: a refused or failed
 * request, a timeout, or a response without an image. None of them means the
 * model is unavailable (that is `IMAGE_MODEL_UNKNOWN`, read from the catalog
 * before the request), so each carries {@link KEEP_MODEL} as its next step.
 */
const KEEP_MODEL_CODES: ReadonlySet<ImageErrorCode> = new Set(['IMAGE_REQUEST_FAILED', 'IMAGE_TIMEOUT', 'IMAGE_NO_IMAGE'])

/** The model-facing next step of a failed request: another image model is not the fix. */
const KEEP_MODEL = 'A failed request is not a reason to change models: do not retry with a different image model. '
  + 'Tell the user what failed, and switch models only if they ask.'

const GENERATE_PARAMETERS = {
  prompt: { type: 'string', required: true, description: 'What to draw, or how to change the reference images. Be specific about subject, style, composition, and any text to render.' },
  model: {
    type: 'string',
    description: 'Image model id from list_image_models; omit for the default model. Set it only when the user names a model, '
      + 'or after a call reports that the model is not available. Never switch models because a request failed.',
  },
  aspect_ratio: { type: 'string', enum: ASPECT_RATIOS, description: 'Omit to let the model choose. GPT models accept 1:1, 3:2, 2:3, 16:9, 9:16.' },
  resolution: { type: 'string', enum: RESOLUTIONS, description: 'Output resolution; omit for the model default.' },
  count: { type: 'integer', description: 'Number of images, default 1.' },
  reference_images: {
    type: 'array', items: { type: 'string' },
    description: 'Images to edit or draw from: gallery ids returned by generate_image, or paths of PNG, JPEG, WebP, or GIF files.',
  },
} as const

const GENERATE_OUTPUT = {
  type: 'object', additionalProperties: false,
  properties: {
    model: { type: 'string', required: true },
    prompt: { type: 'string', required: true },
    text: { type: 'string', description: 'Text the model returned beside the images.' },
    images: { type: 'array', required: true, items: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', required: true, description: 'Gallery id.' },
        path: { type: 'string', required: true, description: 'Absolute path of the stored image.' },
        mediaType: { type: 'string', required: true },
        bytes: { type: 'integer', required: true },
        width: { type: 'integer' },
        height: { type: 'integer' },
        attachment: { type: 'object', additionalProperties: false, properties: {
          attachmentId: { type: 'string', required: true },
          mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], required: true },
          bytes: { type: 'integer', required: true },
          width: { type: 'integer', required: true },
          height: { type: 'integer', required: true },
        } },
      },
    } },
  },
} as const

/** Arguments of one `generate_image` call, as its parameter schema admits them. */
interface GenerateImageArgs {
  prompt: string
  model?: string
  aspect_ratio?: AspectRatio
  resolution?: Resolution
  count?: number
  reference_images?: string[]
}

/** Canonical result of one `generate_image` call. */
interface GenerateImageValue {
  model: string
  prompt: string
  text?: string
  images: {
    id: string
    path: string
    mediaType: string
    bytes: number
    width?: number
    height?: number
    /** The copy attached for the calling model; absent when that model does not accept images. */
    attachment?: Pick<ImageAttachmentRef, 'mediaType' | 'bytes' | 'width' | 'height'> & { attachmentId: string }
  }[]
}

/** Image tools, the gallery, and the `imageGeneration` Remote namespace. */
export default class ImageGeneration extends TypertRemoteService {
  static inject = ['tools', 'agents', 'skills', 'deepseekAccount', 'fs', 'workingDirectory']
  static Config: z<Config, ResolvedConfig> = z.object({
    origin: z.string().required(),
    root: z.string().required(),
    defaultModel: z.string().min(1).required().volatile(),
    activationSkills: z.array(z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).min(1).default([SKILL_NAME]),
    requestTimeoutMs: z.natural().min(1000).max(2_147_483_647).default(600_000),
    catalogTtlMs: z.natural().default(600_000),
    maxImagesPerCall: z.natural().min(1).max(10).default(4),
    maxReferenceImages: z.natural().min(1).max(16).default(5),
    maxImageBytes: z.natural().min(1).default(50 * 1024 * 1024),
  })

  /** Gallery the tools save to. */
  readonly gallery: Gallery
  private readonly origin: string
  private readonly catalog: ImageModelCatalog
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly config: ResolvedConfig) {
    super(ctx, 'imageGeneration', { namespace: 'imageGeneration' })
    const origin = new URL(config.origin)
    if (origin.username !== '' || origin.password !== ''
      || !(origin.protocol === 'https:' || (origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname)))) {
      throw new Error('image-generation: origin must be https, or http on localhost')
    }
    if (!isAbsolute(config.root)) throw new Error('image-generation: root must be an absolute path')
    this.origin = origin.origin
    this.gallery = new Gallery(config.root)
    this.catalog = new ImageModelCatalog(() => this.readCatalog(), config.catalogTtlMs)
    ctx.effect(() => () => { this.lifetime.abort(new Error('Image generation disposed')) }, 'image-generation: lifetime')
    ctx.skills.registerProvider(() => skillProvider)
    // The gallery page edits the default model, so the settings service generates no page of its own.
    ctx.inject(['settings'], (scope) => { scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber)) })
    this.registerTools(ctx)
    ctx.inject(['connection'], (scope) => {
      scope.effect(() => scope.connection.fetch.register({
        path: GALLERY_FILE_PATH, methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: request => this.serveFile(request),
      }), `image-generation: ${GALLERY_FILE_PATH}`)
    })
  }

  /**
   * Follow the gallery: the current listing, then a new listing after each change.
   * @param signal - Client observation lifetime.
   * @returns complete listings, newest image first.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<GalleryImage[]> {
    let changed = Promise.withResolvers<void>()
    const unsubscribe = this.gallery.onChange(() => { changed.resolve() })
    const aborted = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    try {
      yield await this.gallery.list()
      for (;;) {
        await Promise.race([changed.promise, aborted])
        if (signal.aborted) return
        // Replaced before listing, so a change during the listing produces one more listing.
        changed = Promise.withResolvers<void>()
        yield await this.gallery.list()
      }
    } finally {
      unsubscribe()
    }
  }

  /**
   * Delete one gallery image.
   * @param id - gallery id.
   * @returns after the image left the gallery.
   */
  @Remote
  async delete(id: string): Promise<void> {
    if (!await this.gallery.remove(id)) throw new RemoteError('image-generation/not-found', `No gallery image ${id}`, { id })
  }

  /**
   * List the image models SoleAPI offers, for choosing the default model.
   * @returns image models in catalog order.
   */
  @Remote
  async models(): Promise<ImageModel[]> {
    try { return [...await this.catalog.list()] }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('image-generation/catalog-unavailable', reason, { reason }, { cause: error })
    }
  }

  private registerTools(ctx: Context): void {
    const skills = new Set(this.config.activationSkills)
    const tools = new AgentToolRegistry()
    const add = (agent: Agent): void => { tools.set(agent, TOOL_NAMES) }
    ctx.on('tools/result', (exec, result) => {
      if (exec.agent === undefined || exec.name !== 'skill' || result.isError) return
      const args = exec.arguments
      if (typeof args === 'object' && args !== null && 'name' in args && typeof args.name === 'string' && skills.has(args.name)) add(exec.agent)
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'skill-invocation' || !skills.has(event.data.source.name)) return
      const agent = ctx.agents.get(session.id)
      if (agent?.session === session) add(agent)
    })
    // A resumed or forked Agent whose request header already declares the tools keeps them.
    const restore = (agent: Agent): void => {
      const declared: unknown = agent.session.requestHeader()?.tools
      if (Array.isArray(declared) && declared.some((tool: unknown) => typeof tool === 'object' && tool !== null
        && 'name' in tool && typeof tool.name === 'string' && TOOL_NAMES.includes(tool.name))) add(agent)
    }
    ctx.on('agent/created', ({ agent }) => { restore(agent) })
    ctx.effect(() => tools.register(defineTool({
      name: 'generate_image',
      description: 'Generate images from a prompt, or edit reference images, with a SoleAPI image model. Images are saved to the user\'s gallery.',
      parameters: GENERATE_PARAMETERS,
      output: {
        schema: GENERATE_OUTPUT,
        render: (_args, value: GenerateImageValue) => renderImages(value),
        presentationMeta: (_args, value: GenerateImageValue) => ({
          model: value.model,
          images: value.images.map(image => ({
            id: image.id,
            ...image.width === undefined || image.height === undefined ? {} : { width: image.width, height: image.height },
          })),
        }),
      },
      isConcurrencySafe: () => true,
      execute: async (args, exec) => await this.generateForTool(ctx, args, exec),
      presentCall: args => ({ card: 'generic', title: `Generate image: ${args.prompt}`, kind: 'other' }),
    })), 'image-generation.generate_image')
    ctx.effect(() => tools.register(defineTool({
      name: 'list_image_models',
      description: 'List the image models available for generate_image, and which accept reference images.',
      parameters: {},
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          defaultModel: { type: 'string', required: true },
          models: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            id: { type: 'string', required: true }, name: { type: 'string', required: true },
            family: { type: 'string', enum: ['openai', 'gemini'], required: true }, edits: { type: 'boolean', required: true },
          } } },
        } },
        render: (_args, value: { defaultModel: string; models: readonly ImageModel[] }) => [{ type: 'text', text: [
          `Default model: ${value.defaultModel}`,
          ...value.models.map(model => `- ${model.id} (${model.name}, ${model.family === 'openai' ? 'GPT' : 'Gemini'}${model.edits ? ', accepts reference images' : ''})`),
        ].join('\n') }],
      },
      isConcurrencySafe: () => true,
      execute: async () => ({ defaultModel: this.config.defaultModel.get(), models: [...await this.modelsForTool()] }),
      presentCall: () => ({ card: 'generic', title: 'List image models', kind: 'read' }),
    })), 'image-generation.list_image_models')
    // Including after registration lets a name conflict fail this plugin at load.
    ctx.tools.include(tools)
    // Agents created before this plugin loaded receive no creation event.
    for (const agent of ctx.agents.list()) restore(agent)
  }

  private async modelsForTool(): Promise<readonly ImageModel[]> {
    try { return await this.catalog.list() }
    catch (error) {
      throw new ImageGenerationError(`Cannot read the SoleAPI image model list: ${error instanceof Error ? error.message : String(error)}`, 'IMAGE_CATALOG_UNAVAILABLE', { cause: error })
    }
  }

  private async generateForTool(
    ctx: Context, args: GenerateImageArgs, exec: ToolExecution,
  ): Promise<GenerateImageValue> {
    const { agent, signal } = exec
    if (agent === undefined) throw new ToolContextUnavailableError('generate_image runs only in an Agent step')
    const prompt = args.prompt.trim()
    if (prompt === '') throw new ImageGenerationError('prompt must not be empty', 'IMAGE_INVALID_REQUEST')
    const count = args.count ?? 1
    if (!Number.isInteger(count) || count < 1 || count > this.config.maxImagesPerCall) {
      throw new ImageGenerationError(`count must be from 1 to ${String(this.config.maxImagesPerCall)}`, 'IMAGE_INVALID_REQUEST')
    }
    const sources = args.reference_images ?? []
    if (sources.length > this.config.maxReferenceImages) {
      throw new ImageGenerationError(`At most ${String(this.config.maxReferenceImages)} reference images are accepted`, 'IMAGE_INVALID_REQUEST')
    }
    const modelId = args.model ?? this.config.defaultModel.get()
    const models = await this.modelsForTool()
    const model = models.find(candidate => candidate.id === modelId)
    if (model === undefined) {
      throw new ImageGenerationError(`"${modelId}" is not an available image model. Available: ${models.map(candidate => candidate.id).join(', ')}`, 'IMAGE_MODEL_UNKNOWN')
    }
    if (sources.length > 0 && !model.edits) {
      throw new ImageGenerationError(`${model.id} does not accept reference images. Models that do: ${models.filter(candidate => candidate.edits).map(candidate => candidate.id).join(', ')}`, 'IMAGE_INVALID_REQUEST')
    }
    const references = await this.readReferences(ctx, agent, sources, signal)
    const request: ImageRequest = {
      model, prompt, count, references,
      ...args.aspect_ratio === undefined ? {} : { aspectRatio: args.aspect_ratio },
      ...args.resolution === undefined ? {} : { resolution: args.resolution },
    }
    let result
    try { result = await generate(request, this.gateway(), signal) }
    catch (error) { throw this.classify(error, signal) }
    const visible = await acceptsImages(ctx, agent, signal)
    const attachments = visible ? ctx.get('attachments') : undefined
    const images: GenerateImageValue['images'][number][] = []
    for (const generated of result.images) {
      const image = await this.gallery.save(generated.bytes, generated.mediaType, {
        prompt, model: model.id, family: model.family, sessionId: agent.session.id,
        ...request.aspectRatio === undefined ? {} : { aspectRatio: request.aspectRatio },
        ...request.resolution === undefined ? {} : { resolution: request.resolution },
        ...references.length === 0 ? {} : { references: references.length },
      })
      let attachment: GenerateImageValue['images'][number]['attachment']
      if (attachments !== undefined) {
        const ref = await attachments.saveImage({ data: generated.bytes, mediaType: generated.mediaType, name: `${image.id}.${generated.mediaType.slice(6)}` })
        attachment = { attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height }
      }
      images.push({
        id: image.id, path: this.gallery.fileOf(image), mediaType: image.mediaType, bytes: image.bytes,
        ...image.width === undefined ? {} : { width: image.width },
        ...image.height === undefined ? {} : { height: image.height },
        ...attachment === undefined ? {} : { attachment },
      })
    }
    return { model: model.id, prompt, images, ...result.text === '' ? {} : { text: result.text } }
  }

  /** Read reference images: gallery ids from the gallery, anything else as a file path in the Agent's workspace. */
  private async readReferences(ctx: Context, agent: Agent, sources: readonly string[], signal: AbortSignal): Promise<ReferenceImage[]> {
    const references: ReferenceImage[] = []
    for (const source of sources) {
      if (isGalleryId(source)) {
        const stored = await this.gallery.read(source)
        if (stored === undefined) throw new ImageGenerationError(`No gallery image ${source}`, 'IMAGE_REFERENCE_UNREADABLE')
        references.push({ bytes: stored.bytes, mediaType: stored.image.mediaType, name: `${source}.${stored.image.mediaType.slice(6)}` })
        continue
      }
      let bytes: Uint8Array
      try {
        const cwd = await ctx.workingDirectory.ensure(agent, signal)
        const target = await ctx.fs.resolve(source, { cwd, signal })
        bytes = await ctx.fs.readBytes(target, signal, this.config.maxImageBytes)
      } catch (error) {
        signal.throwIfAborted()
        throw new ImageGenerationError(`Cannot read reference image "${source}": ${error instanceof Error ? error.message : String(error)}`, 'IMAGE_REFERENCE_UNREADABLE', { cause: error })
      }
      const mediaType = mediaTypeOf(bytes)
      if (mediaType === undefined) throw new ImageGenerationError(`"${source}" is not a PNG, JPEG, WebP, or GIF image`, 'IMAGE_REFERENCE_UNREADABLE')
      references.push({ bytes, mediaType, name: source.split(/[\\/]/u).pop() ?? 'image' })
    }
    return references
  }

  /** Gateway transport: the signed-in credential, the request deadline, and invalidation of a rejected grant. */
  private gateway(): GatewayFetch {
    return async (path, init, signal) => {
      const url = new URL(path, await this.ctx.deepseekAccount.endpointFor(this.origin))
      const credential = await this.ctx.deepseekAccount.resolveRequestCredential(url.href)
      if (credential === undefined || credential.revoked.aborted) throw signInRequired()
      const response = await fetch(url, {
        method: init.method, body: init.body, redirect: 'error',
        headers: { ...credential.headers, 'user-agent': 'soleapi-agent', ...typeof init.body === 'string' ? { 'content-type': 'application/json' } : {} },
        signal: AbortSignal.any([signal, credential.revoked, this.lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)]),
      })
      if (response.status === 401) {
        if (response.headers.get('x-soleapi-auth-status') === 'invalid_grant') await credential.reject()
        throw signInRequired()
      }
      return response
    }
  }

  /**
   * Map transport failures to tool failures, and add {@link KEEP_MODEL} to every failure of a request the model
   * received; the caller's own cancellation passes through.
   */
  private classify(error: unknown, signal: AbortSignal): unknown {
    if (signal.aborted) return error
    const failure = this.failureOf(error)
    if (!KEEP_MODEL_CODES.has(failure.code)) return failure
    return new ImageGenerationError(`${failure.message} ${KEEP_MODEL}`, failure.code, { cause: failure })
  }

  private failureOf(error: unknown): ImageGenerationError {
    if (error instanceof ImageGenerationError) return error
    if (error instanceof Error && error.name === 'TimeoutError') {
      return new ImageGenerationError(`The image request exceeded ${String(Math.round(this.config.requestTimeoutMs / 1000))} seconds.`, 'IMAGE_TIMEOUT', { cause: error })
    }
    return new ImageGenerationError(`The image request failed: ${error instanceof Error ? error.message : String(error)}`, 'IMAGE_REQUEST_FAILED', { cause: error })
  }

  private async readCatalog(): Promise<readonly ImageModel[]> {
    const response = await fetch(new URL('/api/public/models?locale=en', this.origin), {
      redirect: 'error', headers: { 'user-agent': 'soleapi-agent' },
      signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30_000)]),
    })
    if (!response.ok) throw new Error(`SoleAPI model catalog returned ${String(response.status)}`)
    return imageModelsOf(await response.json())
  }

  /** Answer `GET ${GALLERY_FILE_PATH}?id=<gallery id>` with the stored image. */
  private async serveFile(request: Request): Promise<Response> {
    const id = new URL(request.url).searchParams.get('id')
    const fail = (status: number, text: string): Response =>
      new Response(request.method === 'HEAD' ? null : text, { status, headers: { ...IMAGE_HEADERS, 'Cache-Control': 'private, no-store' } })
    if (id === null || !isGalleryId(id)) return fail(400, 'invalid id')
    const stored = await this.gallery.read(id)
    if (stored === undefined) return fail(404, 'not found')
    // A gallery id names one immutable image.
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(stored.bytes), { headers: {
      ...IMAGE_HEADERS, 'Content-Type': stored.image.mediaType, 'Content-Length': String(stored.bytes.byteLength),
      'Cache-Control': 'private, max-age=31536000, immutable',
    } })
  }
}

const skillProvider: SkillProvider = {
  name: SKILL_NAME,
  list: () => Promise.resolve([SKILL]),
  async get(): Promise<SkillDefinition> {
    return {
      name: SKILL.name, description: SKILL.description, invocation: SKILL.invocation, provider: SKILL.provider,
      source: SKILL.source, resourceBase: SKILL_BASE, content: await readFile(SKILL_URL, 'utf8'),
    }
  },
}

function signInRequired(): ImageGenerationError {
  return new ImageGenerationError('Not signed in to SoleAPI, or the sign-in expired. Ask the user to sign in to SoleAPI, then retry.', 'IMAGE_SIGN_IN_REQUIRED')
}

/** Whether the calling model route declares image input; an unresolvable route counts as text-only. */
async function acceptsImages(ctx: Context, agent: Agent, signal: AbortSignal): Promise<boolean> {
  const llm = ctx.get('llm')
  const header = agent.session.requestHeader()?.config
  const model = header?.model ?? agent.options.model
  const provider = header?.provider ?? agent.options.provider
  if (llm === undefined || provider === undefined || model === undefined) return false
  try { return (await llm.resolveModelInfo(provider, model, signal)).inputModalities?.includes('image') === true }
  catch (_unresolved) {
    signal.throwIfAborted()
    // The images stay in the gallery; the model only misses seeing them.
    return false
  }
}

/** Model-facing result: a summary naming each gallery id, then each attached image. */
function renderImages(value: GenerateImageValue): ContentBlock[] {
  const count = value.images.length
  const blocks: ContentBlock[] = [{ type: 'text', text: [
    `Generated ${String(count)} image${count === 1 ? '' : 's'} with ${value.model} and saved ${count === 1 ? 'it' : 'them'} to the user's gallery. The conversation does not display ${count === 1 ? 'it' : 'them'} automatically: show ${count === 1 ? 'it' : 'each one'} in your reply as ![description](</path>) using the path below.`,
    ...value.images.map(image => `- ${image.id}: ${image.path}${image.width === undefined ? '' : ` (${String(image.width)}x${String(image.height)})`}`),
    'Pass a gallery id in reference_images to edit an image.',
    ...value.text === undefined ? [] : [`Model note: ${value.text}`],
  ].join('\n') }]
  for (const image of value.images) {
    if (image.attachment === undefined) continue
    blocks.push({ type: 'image', attachment: {
      attachmentId: brandString<AttachmentId>(image.attachment.attachmentId), mediaType: image.attachment.mediaType,
      bytes: image.attachment.bytes, width: image.attachment.width, height: image.attachment.height,
    } })
  }
  return blocks
}
