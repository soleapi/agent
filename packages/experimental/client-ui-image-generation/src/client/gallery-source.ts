/** One reconnecting mirror of the Host gallery shared by every gallery view. */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GalleryImage } from '@deepseek-ai/dsh-image-generation/types'
import type {} from '@deepseek-ai/dsh-image-generation/remote'

/** Gallery listing with its connection state; `images` is null until the first listing arrives. */
export interface GallerySnapshot {
  readonly images: readonly GalleryImage[] | null
  readonly connected: boolean
}

/**
 * Follow the Host gallery once per Client plugin, reconnecting after carrier failures.
 * @param ctx - owner of the mounted `imageGeneration` Remote namespace.
 * @returns the shared snapshot store and its cleanup.
 */
export function observeGallery(ctx: Context): { state: SnapshotStore<GallerySnapshot>; dispose: () => Promise<void> } {
  const state = createSnapshotStore<GallerySnapshot>({ images: null, connected: false })
  let disposed = false
  const disconnect = (): void => { if (!disposed) state.set({ ...state.getSnapshot(), connected: false }) }
  const stream = ctx.remote.$stream<GalleryImage[]>({
    name: 'Image gallery', open: signal => ctx.remote.imageGeneration.follow(signal),
    ended: () => new RemoteStreamCarrierError('Image gallery stream ended'), carrierFailed: disconnect,
  })
  const observing = (async () => {
    try {
      for await (const item of stream) {
        state.set({ images: item.value, connected: true })
        item.accept()
      }
    } catch (_error) {
      // A terminal stream failure leaves the last listing visible and marks the gallery disconnected.
      disconnect()
    }
  })()
  return { state, dispose: async () => { disposed = true; await stream.dispose(); await observing } }
}

/**
 * URL of one stored image on the authenticated API origin.
 * @param id - gallery id.
 * @param base - document base URL, so deployment prefixes and the Desktop scheme are kept.
 * @returns the image URL.
 */
export function galleryFileUrl(id: string, base: string): string {
  return new URL(`api/image-generation/file?id=${encodeURIComponent(id)}`, base).href
}
