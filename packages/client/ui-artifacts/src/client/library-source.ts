/** One reconnecting mirror of the Host artifact library shared by every artifact view. */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteStreamCarrierError } from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-artifacts/remote'
import type { ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** Library listing with its connection state; `artifacts` is null until the first listing arrives. */
export interface LibrarySnapshot {
  readonly artifacts: readonly ArtifactRecord[] | null
  readonly connected: boolean
}

/**
 * Follow the Host library once per Client plugin, reconnecting after carrier failures.
 * @param ctx - owner of the mounted `artifacts` Remote namespace.
 * @returns the shared snapshot store and its cleanup.
 */
export function observeLibrary(ctx: Context): { state: SnapshotStore<LibrarySnapshot>; dispose: () => Promise<void> } {
  const state = createSnapshotStore<LibrarySnapshot>({ artifacts: null, connected: false })
  let disposed = false
  const disconnect = (): void => { if (!disposed) state.set({ ...state.getSnapshot(), connected: false }) }
  const stream = ctx.remote.$stream<ArtifactRecord[]>({
    name: 'Artifact library', open: signal => ctx.remote.artifacts.follow(signal),
    ended: () => new RemoteStreamCarrierError('Artifact library stream ended'), carrierFailed: disconnect,
  })
  const observing = (async () => {
    try {
      for await (const item of stream) {
        state.set({ artifacts: item.value, connected: true })
        item.accept()
      }
    } catch (_error) {
      // A terminal stream failure leaves the last listing visible and marks the library disconnected.
      disconnect()
    }
  })()
  return { state, dispose: async () => { disposed = true; await stream.dispose(); await observing } }
}
