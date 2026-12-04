/** The Remote namespace, gallery page, sidebar entry, and tool card follow Client plugin disposal. */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, vi } from 'vitest'
import { GALLERY_PANEL, inject, mountImageGeneration } from '../src/client/mount.ts'
import { GalleryIcon } from '../src/client/GalleryIcon.tsx'
import { GalleryPage, type GalleryInjected } from '../src/client/GalleryPage.tsx'
import { ImageToolCard } from '../src/client/ImageToolCard.tsx'
import { apply as hostApply } from '../src/index.ts'

const REMOTE: TypertRemoteContribution = { package: '@deepseek-ai/dsh-image-generation', descriptors: [] }
const disposeGallery = vi.fn(async () => {})

vi.mock('../src/client/gallery-source.ts', async original => ({
  ...await original<object>(),
  observeGallery: () => ({ state: createSnapshotStore({ images: [], connected: true }), dispose: disposeGallery }),
}))
vi.stubGlobal('document', { baseURI: 'https://host.example/app/' })

async function fixture(removeResult: () => Promise<{ ok: boolean }>) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  const remove = vi.fn(removeResult)
  ctx.provide('remote.imageGeneration', { remove })
  ctx.provide('locale', new LocaleRuntime(ctx))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'tool.call.toolview': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  return { ctx, unmount, remove }
}

function pageActions(ctx: Context): GalleryInjected {
  return ctx.slots.entries('main').find(item => item.component === GalleryPage)!.inject!() as unknown as GalleryInjected
}

it('registers the page, the sidebar entry, and the tool card, and withdraws them with the Remote', async () => {
  hostApply()
  const b = await fixture(async () => ({ ok: true }))
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountImageGeneration(ctx, REMOTE) })
    await fiber
    expect(b.ctx.slots.entries('main').find(item => item.component === GalleryPage)).toMatchObject({ options: { key: GALLERY_PANEL }, locale: 'image-generation' })
    const entry = b.ctx.slots.entries('sidebar.panellist').find(item => item.component === GalleryIcon)
    expect(entry).toMatchObject({ options: { id: GALLERY_PANEL, order: 30 }, locale: 'image-generation' })
    expect(resolveSlotLabel(entry?.options.label)).toBe('Gallery')
    const card = b.ctx.slots.entries('tool.call.toolview').find(item => item.component === ImageToolCard)
    expect(card).toMatchObject({ options: { key: 'generate_image' }, locale: 'image-generation' })
    expect(card!.inject!()).toMatchObject({ fileUrl: expect.any(Function) as unknown })
    await fiber.dispose()
    expect(b.ctx.slots.entries('main').some(item => item.component === GalleryPage)).toBe(false)
    expect(b.ctx.slots.entries('sidebar.panellist').some(item => item.component === GalleryIcon)).toBe(false)
    expect(b.ctx.slots.entries('tool.call.toolview').some(item => item.component === ImageToolCard)).toBe(false)
    expect(disposeGallery).toHaveBeenCalled()
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('resolves image URLs against the document base and reports deletion outcomes', async () => {
  const b = await fixture(async () => ({ ok: true }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountImageGeneration(ctx, REMOTE) })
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
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountImageGeneration(ctx, REMOTE) })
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

it('withdraws the Remote when the UI fails to register', async () => {
  const b = await fixture(async () => ({ ok: true }))
  try {
    vi.spyOn(b.ctx.slots, 'inject').mockImplementationOnce(() => { throw new Error('slot failed') })
    await expect(b.ctx.plugin({ inject: [...inject], apply: ctx => mountImageGeneration(ctx, REMOTE) })).rejects.toThrow('slot failed')
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally {
    await b.ctx.fiber.dispose()
  }
})
