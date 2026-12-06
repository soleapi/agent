/** The default image model setting and the model list it is chosen from. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImageModel } from '@deepseek-ai/dsh-image-generation/types'

/** Settings namespace of the image generation plugin: its Loader entry id in the shipped bundle. */
export const IMAGE_GENERATION_NS = 'image-generation'

/** Fields of the settings namespace the gallery edits. */
export interface ImageGenerationSettings {
  defaultModel: string
}

/** Image model list as the picker shows it. */
export type ImageModelList =
  | { readonly status: 'idle' | 'loading' | 'failed' }
  | { readonly status: 'ready'; readonly models: readonly ImageModel[] }

/** Default model choice; `current` is undefined while the Host does not serve the setting. */
export interface DefaultModelSnapshot {
  readonly current: string | undefined
  /** Whether a choice can be written now: the setting is served and writable, and no write is running. */
  readonly editable: boolean
  readonly catalog: ImageModelList
}

/** Reads the setting, loads the model list once on request, and writes a chosen model. */
export class DefaultModelController {
  /** Snapshot the picker renders. */
  readonly state: SnapshotStore<DefaultModelSnapshot>
  private catalog: ImageModelList = { status: 'idle' }
  private saving = false
  private disposed = false
  private readonly unsubscribe: () => void

  /**
   * @param form - the plugin's settings form.
   * @param listModels - reads the Host model list; rejects when it cannot be read.
   */
  constructor(
    private readonly form: SettingsFormScope<ImageGenerationSettings>,
    private readonly listModels: () => Promise<readonly ImageModel[]>,
  ) {
    this.state = createSnapshotStore(this.snapshot())
    this.unsubscribe = form.subscribe(() => { this.publish() })
  }

  /** Load the model list unless it is loading or loaded; a failed load is retried. */
  loadModels(): void {
    if (this.catalog.status === 'loading' || this.catalog.status === 'ready') return
    this.catalog = { status: 'loading' }
    this.publish()
    void this.listModels().then(
      (models) => { this.catalog = { status: 'ready', models } },
      (_error: unknown) => {
        // The picker offers a retry; the error itself carries nothing the user can act on.
        this.catalog = { status: 'failed' }
      },
    ).finally(() => { this.publish() })
  }

  /**
   * Write `id` as the default model, fenced by the revision the picker showed.
   * @param id - image model id.
   * @returns whether the Host accepted the write; true without a write when `id` is already the default.
   */
  async select(id: string): Promise<boolean> {
    const snapshot = this.form.getSnapshot()
    if (!this.snapshot().editable) return false
    if (snapshot.value?.defaultModel === id) return true
    this.saving = true
    this.publish()
    try {
      return await this.form.mutate([{ op: 'set', path: ['defaultModel'], value: id }], snapshot.revision)
    } finally {
      this.saving = false
      this.publish()
    }
  }

  /** Stop following the settings form; later settlements change nothing. */
  dispose(): void {
    this.disposed = true
    this.unsubscribe()
  }

  private snapshot(): DefaultModelSnapshot {
    const form = this.form.getSnapshot()
    const current = form.status === 'ready' ? form.value?.defaultModel : undefined
    return { current, editable: current !== undefined && form.writable && !this.saving, catalog: this.catalog }
  }

  private publish(): void {
    if (!this.disposed) this.state.set(this.snapshot())
  }
}
