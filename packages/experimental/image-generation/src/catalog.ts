/** Image models read from the SoleAPI public model catalog. */
import { z } from 'zod'
import type { ImageModel } from './types.ts'

const protocol = z.object({
  source: z.string(),
  taskType: z.string(),
  path: z.string(),
})

const entry = z.object({
  canonicalName: z.string().min(1),
  displayName: z.string().optional(),
  providerFamily: z.string().optional(),
  available: z.boolean().optional(),
  charges: z.record(z.string(), z.unknown()).optional(),
  protocols: z.array(protocol).optional(),
})

const response = z.object({ data: z.object({ list: z.array(z.unknown()) }) })

const GENERATIONS = '/v1/images/generations'
const EDITS = '/v1/images/edits'

/**
 * Select the image-generation models of a public catalog response, as the SoleAPI playground selects them: an
 * OpenAI model that the Images API routes, or a Gemini model that bills image output and `generateContent` routes.
 * Unavailable models, other providers' Images API models, and malformed entries are left out.
 * @param body - parsed JSON of `GET /api/public/models`.
 * @returns image models in catalog order.
 * @throws when the response lacks the `data.list` array.
 */
export function imageModelsOf(body: unknown): ImageModel[] {
  const models: ImageModel[] = []
  for (const item of response.parse(body).data.list) {
    const parsed = entry.safeParse(item)
    if (!parsed.success || parsed.data.available === false) continue
    const { canonicalName: id, displayName, providerFamily, charges = {}, protocols = [] } = parsed.data
    const name = displayName ?? id
    const images = protocols.filter(route => route.source === 'openai' && route.taskType === 'image')
    if (providerFamily === 'openai' && images.some(route => route.path === GENERATIONS)) {
      models.push({ id, name, family: 'openai', edits: images.some(route => route.path === EDITS) })
      continue
    }
    const gemini = protocols.some(route => route.source === 'google' && route.path.endsWith(':generateContent'))
    if (gemini && Object.hasOwn(charges, 'image_output')) models.push({ id, name, family: 'gemini', edits: true })
  }
  return models
}

/** Cached image model list; concurrent reads share one request. */
export class ImageModelCatalog {
  private cached: { readonly models: readonly ImageModel[]; readonly expires: number } | undefined
  private pending: Promise<readonly ImageModel[]> | undefined

  /**
   * @param read - fetch and parse the catalog once.
   * @param ttlMs - how long a successful read answers later calls.
   */
  constructor(private readonly read: () => Promise<readonly ImageModel[]>, private readonly ttlMs: number) {}

  /**
   * Read the image models, from cache while it is fresh.
   * @returns image models in catalog order.
   */
  async list(): Promise<readonly ImageModel[]> {
    if (this.cached !== undefined && this.cached.expires > Date.now()) return this.cached.models
    this.pending ??= this.read().then((models) => {
      this.cached = { models, expires: Date.now() + this.ttlMs }
      return models
    }).finally(() => { this.pending = undefined })
    return await this.pending
  }
}
