/** Official-format image requests, their responses, and the public catalog selection. */
import { describe, expect, it, vi } from 'vitest'
import { imageModelsOf, ImageModelCatalog } from '../src/catalog.ts'
import { ImageGenerationError } from '../src/error.ts'
import { generate, openaiSize, type GatewayFetch, type ImageRequest } from '../src/gateway.ts'
import { dimensionsOf, mediaTypeOf } from '../src/image-bytes.ts'
import type { ImageModel } from '../src/types.ts'
import { png } from './fixtures.ts'

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const GPT: ImageModel = { id: 'gpt-image-2', name: 'GPT Image 2', family: 'openai', edits: true }
const GEMINI: ImageModel = { id: 'gemini-3.1-flash-image', name: 'Gemini', family: 'gemini', edits: true }

function recorder(...responses: Response[]) {
  const calls: { path: string; body: string | FormData }[] = []
  const fetch = vi.fn<GatewayFetch>(async (path, init) => {
    calls.push({ path, body: init.body })
    const response = responses.shift()
    if (response === undefined) throw new Error('unexpected request')
    return await Promise.resolve(response)
  })
  return { calls, fetch }
}

const request = (overrides: Partial<ImageRequest>): ImageRequest => ({ model: GPT, prompt: 'a cat', count: 1, references: [], ...overrides })
const never = (): Promise<Uint8Array> => Promise.reject(new Error('no download expected'))

describe('public catalog', () => {
  const route = (source: string, taskType: string, path: string) => ({ source, taskType, path })
  const list = [
    { canonicalName: 'gpt-image-2', displayName: 'GPT-Image-2', providerFamily: 'openai', available: true,
      protocols: [route('openai', 'image', '/v1/images/generations'), route('openai', 'image', '/v1/images/edits')] },
    { canonicalName: 'gpt-gen-only', providerFamily: 'openai', protocols: [route('openai', 'image', '/v1/images/generations')] },
    { canonicalName: 'grok-imagine-image-2.0', providerFamily: 'xai', protocols: [route('openai', 'image', '/v1/images/generations')] },
    { canonicalName: 'gemini-3.1-flash-image', displayName: 'Gemini 3.1 Flash Image', charges: { image_output: {} },
      protocols: [route('google', 'conversation', '/v1beta/models/{model}:generateContent')] },
    { canonicalName: 'gemini-3-pro', charges: { prompt: {} }, protocols: [route('google', 'conversation', '/v1beta/models/{model}:generateContent')] },
    { canonicalName: 'gpt-image-retired', providerFamily: 'openai', available: false, protocols: [route('openai', 'image', '/v1/images/generations')] },
    { displayName: 'malformed' },
  ]

  it('selects GPT Images API models and Gemini image-output models', () => {
    expect(imageModelsOf({ code: 0, data: { list } })).toEqual([
      { id: 'gpt-image-2', name: 'GPT-Image-2', family: 'openai', edits: true },
      { id: 'gpt-gen-only', name: 'gpt-gen-only', family: 'openai', edits: false },
      { id: 'gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', family: 'gemini', edits: true },
    ])
  })

  it('rejects a response without a model list', () => {
    expect(() => imageModelsOf({ data: {} })).toThrow()
  })

  it('shares one read and caches it until the TTL passes', async () => {
    const read = vi.fn(() => Promise.resolve([GPT]))
    const catalog = new ImageModelCatalog(read, 60_000)
    await Promise.all([catalog.list(), catalog.list()])
    await catalog.list()
    expect(read).toHaveBeenCalledTimes(1)
    const expiring = new ImageModelCatalog(read, 0)
    await expiring.list(); await expiring.list()
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('GPT image requests', () => {
  it('maps aspect ratio and resolution to the playground size table', () => {
    expect(openaiSize(undefined, undefined)).toBeUndefined()
    expect(openaiSize('16:9', '2K')).toBe('2560x1440')
    expect(openaiSize('9:16', undefined)).toBe('864x1536')
    expect(openaiSize(undefined, '4K')).toBe('2880x2880')
    expect(() => openaiSize('4:3', '1K')).toThrow(ImageGenerationError)
  })

  it('sends a generation as JSON and decodes b64_json images', async () => {
    const image = png(4, 3)
    const { calls, fetch } = recorder(Response.json({ data: [{ b64_json: b64(image) }, { b64_json: b64(image) }] }))
    const result = await generate(request({ count: 2, aspectRatio: '3:2' }), fetch, never, AbortSignal.timeout(1000))
    expect(calls[0]?.path).toBe('/v1/images/generations')
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ model: 'gpt-image-2', prompt: 'a cat', n: 2, stream: true, size: '1536x1024' })
    expect(result.images).toHaveLength(2)
    expect(result.images[0]?.mediaType).toBe('image/png')
  })

  it('sends reference images as an edit form', async () => {
    const reference = png(2, 2)
    const { calls, fetch } = recorder(Response.json({ data: [{ b64_json: b64(png(1, 1)) }] }))
    await generate(request({ references: [{ bytes: reference, mediaType: 'image/png', name: 'ref.png' }] }), fetch, never, AbortSignal.timeout(1000))
    expect(calls[0]?.path).toBe('/v1/images/edits')
    const form = calls[0]?.body as FormData
    expect(form.get('model')).toBe('gpt-image-2')
    expect(form.get('n')).toBe('1')
    expect(form.get('stream')).toBe('true')
    expect(form.has('size')).toBe(false)
    const file = form.getAll('image[]')[0] as File
    expect(file.name).toBe('ref.png')
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(reference)
  })

  const stream = (text: string): Response => {
    const bytes = new TextEncoder().encode(text)
    // Split mid-event so the reader has to join chunks.
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.slice(0, 17)); controller.enqueue(bytes.slice(17)); controller.close()
    } })
    return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
  }

  it('reads completed images from an SSE stream and skips partial images', async () => {
    const image = png(5, 5)
    const sse = [
      ': keep-alive', '',
      'event: image_generation.partial_image', `data: ${JSON.stringify({ type: 'image_generation.partial_image', b64_json: b64(png(1, 1)) })}`, '',
      'event: image_generation.completed', `data: ${JSON.stringify({ type: 'image_generation.completed', b64_json: b64(image) })}`, '',
      'data: [DONE]', '', '',
    ].join('\n')
    const result = await generate(request({}), recorder(stream(sse)).fetch, never, AbortSignal.timeout(1000))
    expect(result.images).toHaveLength(1)
    expect(result.images[0]?.bytes).toEqual(image)
  })

  it('reports an error event and a stream without an image', async () => {
    const failing = `event: error\ndata: ${JSON.stringify({ type: 'error', error: { message: 'moderation_blocked' } })}\n\n`
    await expect(generate(request({}), recorder(stream(failing)).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_REQUEST_FAILED', message: 'SoleAPI returned an error: moderation_blocked' })
    await expect(generate(request({}), recorder(stream(': ping\n\ndata: [DONE]\n\n')).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_NO_IMAGE' })
  })

  it('downloads images returned as URLs', async () => {
    const image = png(1, 1)
    const { fetch } = recorder(Response.json({ data: [{ url: 'https://cdn.example/a.png' }] }))
    const download = vi.fn(() => Promise.resolve(image))
    const result = await generate(request({}), fetch, download, AbortSignal.timeout(1000))
    expect(download).toHaveBeenCalledWith('https://cdn.example/a.png', expect.any(AbortSignal))
    expect(result.images[0]?.bytes).toEqual(image)
  })

  it('reports the gateway error message and empty responses', async () => {
    await expect(generate(request({}), recorder(Response.json({ error: { message: 'insufficient balance' } }, { status: 402 })).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_REQUEST_FAILED', message: 'SoleAPI returned 402: insufficient balance' })
    await expect(generate(request({}), recorder(new Response('bad gateway', { status: 502 })).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_REQUEST_FAILED', message: 'SoleAPI returned 502: bad gateway' })
    await expect(generate(request({}), recorder(Response.json({ data: [] })).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_NO_IMAGE' })
    const unknown = Response.json({ data: [{ b64_json: b64(new Uint8Array([1, 2, 3])) }] })
    await expect(generate(request({}), recorder(unknown).fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_NO_IMAGE' })
  })
})

describe('Gemini image requests', () => {
  const answer = (parts: unknown[]) => Response.json({ candidates: [{ content: { parts } }] })

  it('sends generateContent with image output and image config, one request per image', async () => {
    const image = png(2, 2)
    const reply = () => answer([{ text: 'thinking', thought: true }, { text: 'Here it is' }, { inlineData: { mimeType: 'image/png', data: b64(image) } }])
    const { calls, fetch } = recorder(reply(), reply())
    const reference = png(1, 1)
    const result = await generate(request({ model: GEMINI, count: 2, aspectRatio: '21:9', resolution: '2K',
      references: [{ bytes: reference, mediaType: 'image/png', name: 'r.png' }] }), fetch, never, AbortSignal.timeout(1000))
    expect(calls.map(call => call.path)).toEqual(['/v1beta/models/gemini-3.1-flash-image:generateContent', '/v1beta/models/gemini-3.1-flash-image:generateContent'])
    expect(JSON.parse(calls[0]?.body as string)).toEqual({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: b64(reference) } }, { text: 'a cat' }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '21:9', imageSize: '2K' } },
    })
    expect(result.images).toHaveLength(2)
    expect(result.text).toBe('Here it is\nHere it is')
  })

  it('omits image config for automatic choices and reports a refusal text', async () => {
    const { calls, fetch } = recorder(answer([{ text: 'I cannot draw that.' }]))
    await expect(generate(request({ model: GEMINI }), fetch, never, AbortSignal.timeout(1000)))
      .rejects.toMatchObject({ code: 'IMAGE_NO_IMAGE', message: 'The model returned no image: I cannot draw that.' })
    expect((JSON.parse(calls[0]?.body as string) as { generationConfig: unknown }).generationConfig).toEqual({ responseModalities: ['IMAGE'] })
  })
})

describe('image headers', () => {
  it('identifies encodings and reads dimensions', () => {
    const image = png(640, 480)
    expect(mediaTypeOf(image)).toBe('image/png')
    expect(dimensionsOf(image, 'image/png')).toEqual({ width: 640, height: 480 })
    const gif = new Uint8Array([...Buffer.from('GIF89a'), 0x20, 0x00, 0x10, 0x00])
    expect(mediaTypeOf(gif)).toBe('image/gif')
    expect(dimensionsOf(gif, 'image/gif')).toEqual({ width: 32, height: 16 })
    const jpeg = new Uint8Array([
      0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x30, 0x00, 0x40, 0x03,
    ])
    expect(mediaTypeOf(jpeg)).toBe('image/jpeg')
    expect(dimensionsOf(jpeg, 'image/jpeg')).toEqual({ width: 64, height: 48 })
    const webp = new Uint8Array(30)
    webp.set(Buffer.from('RIFF'), 0); webp.set(Buffer.from('WEBP'), 8); webp.set(Buffer.from('VP8X'), 12)
    webp.set([99, 0, 0, 49, 0, 0], 24)
    expect(mediaTypeOf(webp)).toBe('image/webp')
    expect(dimensionsOf(webp, 'image/webp')).toEqual({ width: 100, height: 50 })
    expect(mediaTypeOf(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(dimensionsOf(new Uint8Array(8), 'image/png')).toBeUndefined()
  })
})
