/** All artifact views share one library subscription, including reconnect and terminal failure. */
import { Context } from '@deepseek-ai/cordis'
import type { RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import type { ArtifactId, ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { observeLibrary } from '../src/client/library-source.ts'

const ITEM: ArtifactRecord = {
  id: 'art_k1_0123abcd' as ArtifactId, title: 'Todo', boards: 1, kinds: ['html'], head: 1, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1, layoutRevision: 0,
}

function fixture(failure?: unknown) {
  const release = Promise.withResolvers<undefined>(), accept = vi.fn(), follow = vi.fn()
  let options!: RemoteStreamOptions<ArtifactRecord[]>
  const stream = {
    async *[Symbol.asyncIterator]() {
      yield { value: [ITEM], accept }
      await release.promise
      if (failure !== undefined) throw failure
    },
    dispose: async () => { release.resolve(undefined) },
  }
  // Only the Gateway-owned transport is replaced; the snapshot publication remains real.
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('remote', { artifacts: { follow }, $stream: (value: typeof options) => { options = value; return stream } })
  const mirror = observeLibrary(ctx)
  return { mirror, options, follow, accept, release }
}

it('publishes each accepted listing and marks carrier loss', async () => {
  const b = fixture()
  expect(b.mirror.state.getSnapshot()).toEqual({ artifacts: null, connected: false })
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot()).toEqual({ artifacts: [ITEM], connected: true }) })
  expect(b.accept).toHaveBeenCalledOnce()
  const signal = new AbortController().signal
  b.options.open(signal)
  expect(b.follow).toHaveBeenCalledWith(signal)
  expect(b.options.ended(true)).toBeInstanceOf(RemoteStreamCarrierError)
  b.options.carrierFailed?.(new RemoteStreamCarrierError('connection lost'))
  expect(b.mirror.state.getSnapshot()).toEqual({ artifacts: [ITEM], connected: false })
  await b.mirror.dispose()
})

it('keeps the last listing visible after a terminal stream failure', async () => {
  const b = fixture(new Error('invalid listing'))
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot().connected).toBe(true) })
  b.release.resolve(undefined)
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot()).toEqual({ artifacts: [ITEM], connected: false }) })
  await b.mirror.dispose()
})

it('does not publish a disconnection caused by its own disposal', async () => {
  const b = fixture(new Error('disposed'))
  await vi.waitFor(() => { expect(b.mirror.state.getSnapshot().connected).toBe(true) })
  await b.mirror.dispose()
  expect(b.mirror.state.getSnapshot().connected).toBe(true)
})
