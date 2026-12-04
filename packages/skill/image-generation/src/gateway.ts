/**
 * Image requests in the official OpenAI Images and Gemini `generateContent` formats, sent through the SoleAPI
 * gateway, and the images read from their responses.
 */
import { ImageGenerationError } from './error.ts'
import { mediaTypeOf } from './image-bytes.ts'
import { readEvents } from './sse.ts'
import type { GalleryMediaType, ImageModel } from './types.ts'

/** Aspect ratios the image tool accepts; each family accepts a subset. */
export const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '21:9'] as const
/** Output resolutions the image tool accepts. */
export const RESOLUTIONS = ['1K', '2K', '4K'] as const

/** One accepted aspect ratio. */
export type AspectRatio = typeof ASPECT_RATIOS[number]
/** One accepted resolution. */
export type Resolution = typeof RESOLUTIONS[number]

/** Pixel `size` of GPT image models by resolution and aspect ratio, as the SoleAPI playground sends it. */
const OPENAI_SIZES: Readonly<Record<Resolution, Partial<Record<AspectRatio, string>>>> = {
  '1K': { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536', '16:9': '1536x864', '9:16': '864x1536' },
  '2K': { '1:1': '1920x1920', '3:2': '2304x1536', '2:3': '1536x2304', '16:9': '2560x1440', '9:16': '1440x2560' },
  '4K': { '1:1': '2880x2880', '3:2': '3504x2336', '2:3': '2336x3504', '16:9': '3840x2160', '9:16': '2160x3840' },
}

/** Aspect ratios GPT image models accept. */
export const OPENAI_ASPECT_RATIOS: readonly AspectRatio[] = Object.keys(OPENAI_SIZES['1K']) as AspectRatio[]

/** One reference image sent with a request. */
export interface ReferenceImage {
  readonly bytes: Uint8Array
  readonly mediaType: GalleryMediaType
  /** File name sent in an OpenAI edit form. */
  readonly name: string
}

/** One validated image request. */
export interface ImageRequest {
  readonly model: ImageModel
  readonly prompt: string
  /** Omitted for the model's automatic choice. */
  readonly aspectRatio?: AspectRatio
  /** Omitted for the model's default resolution. */
  readonly resolution?: Resolution
  /** Images to generate, at least one. */
  readonly count: number
  /** Reference images; non-empty sends an OpenAI request as an edit. */
  readonly references: readonly ReferenceImage[]
}

/** One image read from a response. */
export interface GeneratedImage {
  readonly bytes: Uint8Array
  readonly mediaType: GalleryMediaType
}

/** Images of one request and any text the model returned beside them. */
export interface ImageResult {
  readonly images: readonly GeneratedImage[]
  readonly text: string
}

/**
 * Send one gateway request: `path` below the SoleAPI origin, with the signed-in credential.
 * @returns the gateway response, whatever its status.
 */
export type GatewayFetch = (path: string, init: { readonly method: 'POST'; readonly body: string | FormData }, signal: AbortSignal) => Promise<Response>

/** Download an image a provider returned as a URL. */
export type ImageDownload = (url: string, signal: AbortSignal) => Promise<Uint8Array>

/**
 * Pixel `size` of a GPT request: absent for the automatic choice; a resolution without an aspect ratio is square.
 * @throws ImageGenerationError for an aspect ratio GPT image models do not accept.
 */
export function openaiSize(aspectRatio: AspectRatio | undefined, resolution: Resolution | undefined): string | undefined {
  if (aspectRatio === undefined && resolution === undefined) return undefined
  const size = OPENAI_SIZES[resolution ?? '1K'][aspectRatio ?? '1:1']
  if (size === undefined) {
    throw new ImageGenerationError(`GPT image models accept aspect ratios ${OPENAI_ASPECT_RATIOS.join(', ')}; ${aspectRatio ?? ''} is not one of them.`, 'IMAGE_INVALID_REQUEST')
  }
  return size
}

/**
 * Generate the requested images through the model's official API.
 * @param request - validated request.
 * @param fetch - gateway transport carrying the credential and deadline.
 * @param download - reader for images returned as URLs.
 * @param signal - cancellation of the whole call.
 * @returns the images, in response order.
 * @throws ImageGenerationError when a response is refused or carries no image.
 */
export async function generate(
  request: ImageRequest, fetch: GatewayFetch, download: ImageDownload, signal: AbortSignal,
): Promise<ImageResult> {
  if (request.model.family === 'openai') return await generateOpenai(request, fetch, download, signal)
  // Gemini returns one image per request, so several images are several requests.
  const results = await Promise.all(Array.from({ length: request.count }, () => generateGemini(request, fetch, signal)))
  return { images: results.flatMap(result => result.images), text: results.map(result => result.text).filter(Boolean).join('\n') }
}

async function generateOpenai(
  request: ImageRequest, fetch: GatewayFetch, download: ImageDownload, signal: AbortSignal,
): Promise<ImageResult> {
  const size = openaiSize(request.aspectRatio, request.resolution)
  let response: Response
  // Streaming makes the gateway answer with headers at once, so a proxy deadline on the first byte
  // (Cloudflare's 524 after 100 seconds) does not cut off a slow generation.
  if (request.references.length === 0) {
    const body = { model: request.model.id, prompt: request.prompt, n: request.count, stream: true, ...size === undefined ? {} : { size } }
    response = await fetch('/v1/images/generations', { method: 'POST', body: JSON.stringify(body) }, signal)
  } else {
    const form = new FormData()
    form.set('model', request.model.id)
    form.set('prompt', request.prompt)
    form.set('n', String(request.count))
    form.set('stream', 'true')
    if (size !== undefined) form.set('size', size)
    for (const image of request.references) {
      form.append('image[]', new Blob([new Uint8Array(image.bytes)], { type: image.mediaType }), image.name)
    }
    response = await fetch('/v1/images/edits', { method: 'POST', body: form }, signal)
  }
  if (response.ok && response.body !== null && isEventStream(response)) return await readOpenaiStream(response.body)
  // A gateway that ignores `stream` answers with the ordinary JSON body.
  const body = await readJson(response)
  const data = isRecord(body) && Array.isArray(body.data) ? body.data : []
  const images: GeneratedImage[] = []
  for (const item of data) {
    if (!isRecord(item)) continue
    if (typeof item.b64_json === 'string') images.push(decoded(item.b64_json))
    else if (typeof item.url === 'string') images.push(identified(await download(item.url, signal)))
  }
  if (images.length === 0) throw new ImageGenerationError('The model returned no image.', 'IMAGE_NO_IMAGE')
  return { images, text: '' }
}

function isEventStream(response: Response): boolean {
  return response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream') === true
}

/**
 * Read the final images of an OpenAI image stream: `image_generation.completed` and `image_edit.completed`
 * events carry them; partial images are skipped.
 * @throws ImageGenerationError for an `error` event or a stream that ends without an image.
 */
async function readOpenaiStream(body: ReadableStream<Uint8Array>): Promise<ImageResult> {
  const images: GeneratedImage[] = []
  for await (const { event, data } of readEvents(body)) {
    if (data === '[DONE]') break
    let parsed: unknown
    try { parsed = JSON.parse(data) as unknown }
    catch (_notJson) {
      // Keep-alive or vendor events that are not JSON carry no image.
      continue
    }
    if (!isRecord(parsed)) continue
    const type = typeof parsed.type === 'string' ? parsed.type : event
    if (type === 'error' || isRecord(parsed.error)) {
      const error = isRecord(parsed.error) ? parsed.error : parsed
      const message = typeof error.message === 'string' ? error.message : 'the image stream reported an error'
      throw new ImageGenerationError(`SoleAPI returned an error: ${message}`, 'IMAGE_REQUEST_FAILED')
    }
    if (type.endsWith('.completed') && typeof parsed.b64_json === 'string') images.push(decoded(parsed.b64_json))
  }
  if (images.length === 0) throw new ImageGenerationError('The model returned no image.', 'IMAGE_NO_IMAGE')
  return { images, text: '' }
}

async function generateGemini(request: ImageRequest, fetch: GatewayFetch, signal: AbortSignal): Promise<ImageResult> {
  const imageConfig = {
    ...request.aspectRatio === undefined ? {} : { aspectRatio: request.aspectRatio },
    ...request.resolution === undefined ? {} : { imageSize: request.resolution },
  }
  const body = {
    contents: [{ role: 'user', parts: [
      ...request.references.map(image => ({ inlineData: { mimeType: image.mediaType, data: Buffer.from(image.bytes).toString('base64') } })),
      { text: request.prompt },
    ] }],
    generationConfig: { responseModalities: ['IMAGE'], ...Object.keys(imageConfig).length === 0 ? {} : { imageConfig } },
  }
  const response = await fetch(`/v1beta/models/${encodeURIComponent(request.model.id)}:generateContent`, { method: 'POST', body: JSON.stringify(body) }, signal)
  const parsed = await readJson(response)
  const images: GeneratedImage[] = []
  const text: string[] = []
  const candidates = isRecord(parsed) && Array.isArray(parsed.candidates) ? parsed.candidates : []
  for (const candidate of candidates) {
    const content = isRecord(candidate) && isRecord(candidate.content) ? candidate.content : undefined
    const parts = content !== undefined && Array.isArray(content.parts) ? content.parts : []
    for (const part of parts) {
      if (!isRecord(part)) continue
      if (typeof part.text === 'string' && part.thought !== true) text.push(part.text)
      const inline = isRecord(part.inlineData) ? part.inlineData : undefined
      if (inline !== undefined && typeof inline.data === 'string' && typeof inline.mimeType === 'string' && inline.mimeType.startsWith('image/')) {
        images.push(decoded(inline.data))
      }
    }
  }
  if (images.length === 0) {
    const reason = text.join('\n').trim()
    throw new ImageGenerationError(`The model returned no image${reason === '' ? '.' : `: ${reason}`}`, 'IMAGE_NO_IMAGE')
  }
  return { images, text: text.join('\n').trim() }
}

function decoded(base64: string): GeneratedImage {
  return identified(new Uint8Array(Buffer.from(base64, 'base64')))
}

function identified(bytes: Uint8Array): GeneratedImage {
  const mediaType = mediaTypeOf(bytes)
  if (mediaType === undefined) throw new ImageGenerationError('The model returned an image in an unsupported encoding.', 'IMAGE_NO_IMAGE')
  return { bytes, mediaType }
}

/** Parse a gateway response, turning a refusal into an error that carries the gateway's message. */
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  let body: unknown
  try { body = JSON.parse(text) as unknown }
  catch (_notJson) {
    // A non-JSON body is reported by its status and first characters below.
    body = undefined
  }
  if (!response.ok) {
    const message = isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string'
      ? body.error.message : text.slice(0, 300) || response.statusText
    throw new ImageGenerationError(`SoleAPI returned ${String(response.status)}: ${message}`, 'IMAGE_REQUEST_FAILED')
  }
  if (body === undefined) throw new ImageGenerationError('SoleAPI returned a response that is not JSON.', 'IMAGE_REQUEST_FAILED')
  return body
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
