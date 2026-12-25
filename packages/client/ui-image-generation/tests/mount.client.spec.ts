/** The gallery page, sidebar entry, and tool card follow Client plugin disposal, and the page reaches the default model setting. */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { expect, it, vi } from 'vitest'
import { GALLERY_PANEL } from '../src/client/mount.ts'
import { apply, inject } from '../src/client/index.ts'
import { GalleryIcon } from '../src/client/GalleryIcon.tsx'
import { GalleryPage, type GalleryInjected } from '../src/client/GalleryPage.tsx'
import { ImageToolCard } from '../src/client/ImageToolCard.tsx'
import { apply as hostApply } from '../src/index.ts'

const disposeGallery = vi.fn(async () => {})

vi.mock('../src/client/gallery-source.ts', async original => ({
  ...await original<object>(),
  observeGallery: () => ({ state: createSnapshotStore({ images: [], connected: true }), dispose: disposeGallery }),
}))
vi.stubGlobal('document', { baseURI: 'https://host.example/app/' })

const MODELS = [{ id: 'gpt-image-2', name: 'GPT Image 2', family: 'openai', edits: true }]

async function fixture(removeResult: () => Promise<{ ok: boolean }>) {
  const ctx = new Context()
  // A Service root lets `ctx.remote.imageGeneration` resolve the provided `remote.imageGeneration` namespace.
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
  }
  new Remote()
  const remove = vi.fn(removeResult)
  type Listing = { ok: true; value: typeof MODELS } | { ok: false; error: { message: string } }
  const models = vi.fn(async (): Promise<Listing> => ({ ok: true, value: MODELS }))
  ctx.provide('remote:imageGeneration', { delete: remove, models })
  const settings = createSnapshotStore({ status: 'ready', value: { defaultModel: 'gpt-image-2' }, base: undefined, user: undefined, writable: true, revision: 7 })
  const mutate = vi.fn(async () => true)
  const forms = vi.fn(() => ({
    getSnapshot: () => settings.getSnapshot(), subscribe: (listener: () => void) => settings.subscribe(listener), mutate,
  }))
  ctx.provide('configForms', { get: forms })
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'tool.call.toolview': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  return { ctx, remove, models, forms, mutate }
}

function pageActions(ctx: Context): GalleryInjected {
  return ctx.slots.entries('main').find(item => item.component === GalleryPage)!.inject!() as unknown as GalleryInjected
}

it('registers the page, the sidebar entry, and the tool card, and withdraws them on disposal', async () => {
  hostApply()
  const b = await fixture(async () => ({ ok: true }))
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber
    expect(b.ctx.slots.entries('main').find(item => item.component === GalleryPage)).toMatchObject({ options: { key: GALLERY_PANEL }, locale: 'image-generation' })
    const entry = b.ctx.slots.entries('sidebar.panellist').find(item => item.component === GalleryIcon)
    expect(entry).toMatchObject({ options: { id: GALLERY_PANEL, order: 30 }, locale: 'image-generation' })
    expect(resolveSlotLabel(entry?.options.label)).toBe('My gallery')
    const card = b.ctx.slots.entries('tool.call.toolview').find(item => item.component === ImageToolCard)
    expect(card).toMatchObject({ options: { key: 'generate_image' }, locale: 'image-generation' })
    expect(card!.inject!()).toMatchObject({ fileUrl: expect.any(Function) as unknown })
    await fiber.dispose()
    expect(b.ctx.slots.entries('main').some(item => item.component === GalleryPage)).toBe(false)
    expect(b.ctx.slots.entries('sidebar.panellist').some(item => item.component === GalleryIcon)).toBe(false)
    expect(b.ctx.slots.entries('tool.call.toolview').some(item => item.component === ImageToolCard)).toBe(false)
    expect(disposeGallery).toHaveBeenCalled()
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('resolves image URLs against the document base and reports deletion outcomes', async () => {
  const b = await fixture(async () => ({ ok: true }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply })
    const actions = pageActions(b.ctx)
    expect(actions.fileUrl('img_a b')).toBe('https://host.example/app/api/image-generation/file?id=img_a%20b')
    await expect(actions.remove('img_a')).resolves.toBe(true)
    b.remove.mockRejectedValueOnce(new Error('carrier lost'))
    await expect(actions.remove('img_a')).resolves.toBe(false)
    await expect(actions.copy('a prompt')).resolves.toEqual(expect.any(Boolean))
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('offers the conversation link and drawing entry only through the workspace navigation', async () => {
  const b = await fixture(async () => ({ ok: true }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply })
    expect(pageActions(b.ctx).openSession).toBeUndefined()
    expect(() => { pageActions(b.ctx).startDrawing() }).not.toThrow()
    const openSession = vi.fn(), startSession = vi.fn()
    b.ctx.provide('uiWorkspace', { openSession, startSession } as never)
    const actions = pageActions(b.ctx)
    actions.openSession!('session-1')
    expect(openSession).toHaveBeenCalledWith('session-1')
    actions.startDrawing()
    expect(startSession).toHaveBeenCalledWith(undefined, { prompt: 'Draw an image: ', whenDraftExists: 'append' })
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('reads the default model from the plugin settings namespace, loads the models through the Remote, and writes a choice', async () => {
  const b = await fixture(async () => ({ ok: true }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply })
    expect(b.forms).toHaveBeenCalledWith('image-generation')
    const actions = pageActions(b.ctx)
    expect(actions.hooks.defaultModel.getSnapshot()).toMatchObject({ current: 'gpt-image-2', editable: true })
    actions.loadModels()
    await vi.waitFor(() => { expect(actions.hooks.defaultModel.getSnapshot().catalog).toEqual({ status: 'ready', models: MODELS }) })
    await expect(actions.selectModel('gemini-3.1-flash-image')).resolves.toBe(true)
    expect(b.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['defaultModel'], value: 'gemini-3.1-flash-image' }], 7)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('reports an unreadable model list as a failed catalog', async () => {
  const b = await fixture(async () => ({ ok: true }))
  b.models.mockResolvedValueOnce({ ok: false, error: { message: 'catalog down' } })
  try {
    await b.ctx.plugin({ inject: [...inject], apply })
    const actions = pageActions(b.ctx)
    actions.loadModels()
    await vi.waitFor(() => { expect(actions.hooks.defaultModel.getSnapshot().catalog).toEqual({ status: 'failed' }) })
  } finally {
    await b.ctx.fiber.dispose()
  }
})
