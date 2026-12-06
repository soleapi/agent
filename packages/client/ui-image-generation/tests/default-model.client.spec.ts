/** The default model controller reads the setting, loads the model list once, and writes a choice. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsFormScope, SettingsFormScopeSnapshot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ImageModel } from '@deepseek-ai/dsh-image-generation/types'
import { expect, it, vi } from 'vitest'
import { DefaultModelController, type ImageGenerationSettings } from '../src/client/default-model.ts'

const MODELS: ImageModel[] = [{ id: 'gpt-image-2', name: 'GPT Image 2', family: 'openai', edits: true }]

function form(initial: Partial<SettingsFormScopeSnapshot<ImageGenerationSettings>> = {}) {
  const store = createSnapshotStore<SettingsFormScopeSnapshot<ImageGenerationSettings>>({
    status: 'ready', value: { defaultModel: 'gpt-image-2' }, base: undefined, user: undefined, writable: true, revision: 3, ...initial,
  })
  const mutate = vi.fn(async (_ops: unknown, _revision?: number) => true)
  const scope: SettingsFormScope<ImageGenerationSettings> = {
    getSnapshot: () => store.getSnapshot(), subscribe: listener => store.subscribe(listener), mutate,
  }
  const set = (next: Partial<SettingsFormScopeSnapshot<ImageGenerationSettings>>): void => {
    store.set({ ...store.getSnapshot(), ...next })
  }
  return { scope, mutate, set }
}

it('shows the setting only while the Host serves it, and allows writes only while it is writable', () => {
  const settings = form({ status: 'loading', value: undefined })
  const controller = new DefaultModelController(settings.scope, async () => MODELS)
  expect(controller.state.getSnapshot()).toEqual({ current: undefined, editable: false, catalog: { status: 'idle' } })
  settings.set({ status: 'ready', value: { defaultModel: 'gpt-image-2' } })
  expect(controller.state.getSnapshot()).toMatchObject({ current: 'gpt-image-2', editable: true })
  settings.set({ writable: false })
  expect(controller.state.getSnapshot()).toMatchObject({ current: 'gpt-image-2', editable: false })
})

it('loads the model list once and retries a failed load', async () => {
  const list = vi.fn<() => Promise<readonly ImageModel[]>>().mockRejectedValueOnce(new Error('catalog down')).mockResolvedValue(MODELS)
  const controller = new DefaultModelController(form().scope, list)
  controller.loadModels()
  expect(controller.state.getSnapshot().catalog).toEqual({ status: 'loading' })
  controller.loadModels()
  await vi.waitFor(() => { expect(controller.state.getSnapshot().catalog).toEqual({ status: 'failed' }) })
  controller.loadModels()
  await vi.waitFor(() => { expect(controller.state.getSnapshot().catalog).toEqual({ status: 'ready', models: MODELS }) })
  controller.loadModels()
  expect(list).toHaveBeenCalledTimes(2)
})

it('writes a new choice fenced by the shown revision and blocks further choices while it runs', async () => {
  const settings = form()
  const write = Promise.withResolvers<boolean>()
  settings.mutate.mockReturnValueOnce(write.promise)
  const controller = new DefaultModelController(settings.scope, async () => MODELS)
  const saving = controller.select('gemini-3.1-flash-image')
  expect(settings.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['defaultModel'], value: 'gemini-3.1-flash-image' }], 3)
  expect(controller.state.getSnapshot().editable).toBe(false)
  await expect(controller.select('gpt-image-2.5-flare')).resolves.toBe(false)
  write.resolve(true)
  await expect(saving).resolves.toBe(true)
  expect(controller.state.getSnapshot().editable).toBe(true)
  expect(settings.mutate).toHaveBeenCalledOnce()
})

it('skips the write for the current choice and reports a refused write', async () => {
  const settings = form()
  const controller = new DefaultModelController(settings.scope, async () => MODELS)
  await expect(controller.select('gpt-image-2')).resolves.toBe(true)
  expect(settings.mutate).not.toHaveBeenCalled()
  settings.mutate.mockResolvedValueOnce(false)
  await expect(controller.select('other')).resolves.toBe(false)
})

it('stops publishing after disposal, including a late model list', async () => {
  const settings = form()
  const list = Promise.withResolvers<readonly ImageModel[]>()
  const controller = new DefaultModelController(settings.scope, () => list.promise)
  controller.loadModels()
  controller.dispose()
  settings.set({ value: { defaultModel: 'other' } })
  list.resolve(MODELS)
  await list.promise
  await Promise.resolve()
  expect(controller.state.getSnapshot()).toEqual({ current: 'gpt-image-2', editable: true, catalog: { status: 'loading' } })
})
