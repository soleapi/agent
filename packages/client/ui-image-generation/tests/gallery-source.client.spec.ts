/** All gallery views share one listing subscription, including reconnect and terminal failure. */
import { Context } from '@deepseek-ai/cordis'
import type { RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import type { GalleryImage } from '@deepseek-ai/dsh-image-generation/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { galleryFileUrl, observeGallery } from '../src/client/gallery-source.ts'

const IMAGE: GalleryImage = { id: 'img_a_0123abcd', createdAt: 1, prompt: 'p', model: 'm', family: 'gemini', mediaType: 'image/webp', bytes: 1 }

function fixture(failure?: unknown) {
  const release = Promise.withResolvers<undefined>(), accept = vi.fn(), follow = vi.fn()
  let options!: RemoteStreamOptions<GalleryImage[]>
  const stream = {
    async *[Symbol.asyncIterator]() {
      yield { value: [IMAGE], accept }
      await release.promise
      if (failure !== undefined) throw failure
    },
    dispose: async () => { release.resolve(undefined) },
  }
  // Only the Gateway-owned transport is replaced; the snapshot publication remains real.
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('remote', { imageGeneration: { follow }, $stream: (value: typeof options) => { options = value; return stream } })
  const mirror = observeGallery(ctx)
  return { mirror, options, follow, accept, release }
}

it('publishes each accepted listing and marks carrier loss', async () => {
  const b = fixture()
  expect(b.mirror.state.getSnapshot()).toEqual({ images: null, connected: false })
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot()).toEqual({ images: [IMAGE], connected: true }) })
  expect(b.accept).toHaveBeenCalledOnce()
  const signal = new AbortController().signal
  b.options.open(signal)
  expect(b.follow).toHaveBeenCalledWith(signal)
  expect(b.options.ended(true)).toBeInstanceOf(RemoteStreamCarrierError)
  b.options.carrierFailed?.(new RemoteStreamCarrierError('connection lost'))
  expect(b.mirror.state.getSnapshot()).toEqual({ images: [IMAGE], connected: false })
  await b.mirror.dispose()
})

it('keeps the last listing visible after a terminal stream failure', async () => {
  const b = fixture(new Error('invalid listing'))
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot().connected).toBe(true) })
  b.release.resolve(undefined)
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot()).toEqual({ images: [IMAGE], connected: false }) })
  await b.mirror.dispose()
})

it('does not publish a disconnection caused by its own disposal', async () => {
  const b = fixture(new Error('disposed'))
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot().connected).toBe(true) })
  await b.mirror.dispose()
  expect(b.mirror.state.getSnapshot().connected).toBe(true)
})

it('resolves image URLs under the document base path', () => {
  expect(galleryFileUrl('img_a', 'app://dsh/index.html')).toBe('app://dsh/api/image-generation/file?id=img_a')
  expect(galleryFileUrl('a&b', 'https://h/prefix/')).toBe('https://h/prefix/api/image-generation/file?id=a%26b')
})
