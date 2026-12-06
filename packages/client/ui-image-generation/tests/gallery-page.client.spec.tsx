// @vitest-environment jsdom
/** The gallery page lists stored images as a masonry, offers their actions, and chooses the default model. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GalleryImage, ImageModel } from '@deepseek-ai/dsh-image-generation/types'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { GalleryPage, type GalleryPageProps } from '../src/client/GalleryPage.tsx'
import type { DefaultModelSnapshot } from '../src/client/default-model.ts'
import type { GallerySnapshot } from '../src/client/gallery-source.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const IMAGE: GalleryImage = {
  id: 'img_abc_0123abcd', createdAt: Date.UTC(2026, 11, 4), prompt: 'a red fox in snow', model: 'gpt-image-2.6-sunburst',
  family: 'openai', mediaType: 'image/png', bytes: 10, width: 1024, height: 1024, sessionId: 'session-1',
}

const MODELS: ImageModel[] = [
  { id: 'gpt-image-2.6-sunburst', name: 'GPT-Image-2.6 Sunburst', family: 'openai', edits: true },
  { id: 'gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', family: 'gemini', edits: true },
]

function fixture(remove = vi.fn(async () => true), navigation = true) {
  const openSession = navigation ? vi.fn() : undefined
  const state = createSnapshotStore<GallerySnapshot>({ images: null, connected: false })
  const model = createSnapshotStore<DefaultModelSnapshot>({ current: 'gpt-image-2.6-sunburst', editable: true, catalog: { status: 'idle' } })
  const copy = vi.fn(async (_text: string) => true), startDrawing = vi.fn()
  const loadModels = vi.fn(), selectModel = vi.fn(async (_id: string) => true)
  const props = { t: makeTranslate(zh), useGallery: bindSnapshotSelector(state), useDefaultModel: bindSnapshotSelector(model),
    fileUrl: (id: string) => `https://h/f?id=${id}`, remove, copy, openSession, startDrawing, loadModels, selectModel } as unknown as GalleryPageProps
  render(<GalleryPage {...props} />)
  return { copy, remove, openSession, startDrawing, loadModels, selectModel,
    publish(images: GalleryImage[] | null, connected = true) { act(() => { state.set({ images, connected }) }) },
    model(next: Partial<DefaultModelSnapshot>) { act(() => { model.set({ ...model.getSnapshot(), ...next }) }) } }
}

it('shows placeholders until the first listing, then the empty state with a drawing entry', () => {
  const b = fixture()
  expect(document.querySelector('[aria-busy="true"]')).not.toBeNull()
  b.publish([])
  expect(screen.getByText(zh.emptyTitle)).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: zh.newImage })[1]!)
  expect(b.startDrawing).toHaveBeenCalledOnce()
})

it('lists images with their prompt, model, and file URL, and reports a lost connection', () => {
  const b = fixture()
  b.publish([IMAGE], false)
  expect(screen.getByText(IMAGE.prompt)).toBeTruthy()
  expect(within(screen.getByRole('listitem')).getByText(IMAGE.model)).toBeTruthy()
  expect(screen.getByRole('img', { name: IMAGE.prompt }).getAttribute('src')).toBe('https://h/f?id=img_abc_0123abcd')
  expect(screen.getByRole('status').textContent).toBe(zh.disconnected)
  expect(screen.getByRole('link', { name: zh.download }).getAttribute('download')).toBe('img_abc_0123abcd.png')
})

it('copies the prompt and opens the generating conversation', async () => {
  const b = fixture()
  b.publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.copyPrompt }))
  expect(b.copy).toHaveBeenCalledWith(IMAGE.prompt)
  expect(await screen.findByText(zh.copied)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh.openSession }))
  expect(b.openSession).toHaveBeenCalledWith('session-1')
})

it('omits the conversation link without workspace navigation', () => {
  const b = fixture(undefined, false)
  b.publish([IMAGE])
  expect(screen.queryByRole('button', { name: zh.openSession })).toBeNull()
})

it('opens an image in the lightbox', () => {
  const b = fixture()
  b.publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.preview }))
  expect(screen.getByRole('dialog', { name: zh.preview })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh.close }))
  expect(screen.queryByRole('dialog', { name: zh.preview })).toBeNull()
})

it('keeps the image when the deletion is cancelled or dismissed', () => {
  const b = fixture()
  b.publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.remove }))
  fireEvent.click(screen.getByRole('button', { name: zh.cancel }))
  expect(screen.queryByText(zh.removeTitle)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.remove }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByText(zh.removeTitle)).toBeNull()
  expect(b.remove).not.toHaveBeenCalled()
})

it('dismisses its notice after the hold and stays silent when copying fails', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const b = fixture()
  b.publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.copyPrompt }))
  await act(async () => { await Promise.resolve() })
  expect(screen.getByText(zh.copied)).toBeTruthy()
  act(() => { vi.advanceTimersByTime(5000) })
  expect(screen.queryByText(zh.copied)).toBeNull()
  b.copy.mockResolvedValueOnce(false)
  fireEvent.click(screen.getByRole('button', { name: zh.copyPrompt }))
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByText(zh.copied)).toBeNull()
})

it('keeps the confirmation open while the deletion runs', async () => {
  const pending = Promise.withResolvers<boolean>()
  const b = fixture(vi.fn(() => pending.promise))
  b.publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.remove }))
  fireEvent.click(screen.getAllByRole('button', { name: zh.remove }).at(-1)!)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByText(zh.removeTitle)).toBeTruthy()
  await act(async () => { pending.resolve(true); await pending.promise })
  expect(screen.queryByText(zh.removeTitle)).toBeNull()
  expect(screen.queryByText(zh.removeFailed)).toBeNull()
})

it('deletes only after confirmation and reports a failed deletion', async () => {
  const remove = vi.fn(async () => false)
  fixture(remove).publish([IMAGE])
  fireEvent.click(screen.getByRole('button', { name: zh.remove }))
  expect(remove).not.toHaveBeenCalled()
  expect(screen.getByText(zh.removeTitle)).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: zh.remove }).at(-1)!)
  expect(remove).toHaveBeenCalledWith(IMAGE.id)
  expect(await screen.findByText(zh.removeFailed)).toBeTruthy()
  expect(screen.queryByText(zh.removeTitle)).toBeNull()
})

it('lays the images out as a masonry at their own aspect ratios', () => {
  const b = fixture()
  const tall: GalleryImage = { ...IMAGE, id: 'img_abc_0123abce', width: 1024, height: 1536 }
  const unsized: GalleryImage = { id: 'img_abc_0123abcf', createdAt: IMAGE.createdAt, prompt: 'unsized', model: IMAGE.model,
    family: 'openai', mediaType: 'image/png', bytes: 10 }
  b.publish([IMAGE, tall, unsized])
  const cards = screen.getAllByRole('listitem')
  expect(cards.map(card => card.style.gridRowEnd)).toEqual(['span 1', 'span 1', 'span 1'])
  const thumbs = cards.map(card => within(card).getByRole('button', { name: zh.preview }).style.aspectRatio)
  expect(thumbs).toEqual(['1024 / 1024', '1024 / 1536', ''])
})

it('loads the models and chooses the default model from the families', async () => {
  const b = fixture()
  expect(b.loadModels).toHaveBeenCalledOnce()
  const picker = screen.getByRole('button', { name: `${zh.defaultModel} gpt-image-2.6-sunburst` })
  fireEvent.click(picker)
  expect(within(screen.getByRole('menu')).getByRole('menuitem', { name: zh.modelsLoading }).hasAttribute('disabled')).toBe(true)
  fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Escape' })
  b.model({ catalog: { status: 'ready', models: MODELS } })
  expect(picker.textContent).toContain('GPT-Image-2.6 Sunburst')
  fireEvent.click(picker)
  const menu = within(screen.getByRole('menu'))
  expect(menu.getByText(zh.familyOpenai)).toBeTruthy()
  expect(menu.getByText(zh.familyGemini)).toBeTruthy()
  fireEvent.click(menu.getByRole('menuitem', { name: 'GPT-Image-2.6 Sunburst' }))
  expect(b.selectModel).not.toHaveBeenCalled()
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Gemini 3.1 Flash Image' }))
  expect(b.selectModel).toHaveBeenCalledWith('gemini-3.1-flash-image')
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByText(zh.defaultModelFailed)).toBeNull()
})

it('reports a refused choice, offers a retry, and keeps a default the catalog no longer offers', async () => {
  const b = fixture()
  b.selectModel.mockResolvedValueOnce(false)
  b.model({ current: 'gpt-image-retired', catalog: { status: 'ready', models: MODELS } })
  const picker = screen.getByRole('button', { name: `${zh.defaultModel} gpt-image-retired` })
  fireEvent.click(picker)
  expect(screen.getByText(zh.modelUnavailable)).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: 'gpt-image-retired' })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Gemini 3.1 Flash Image' }))
  expect(await screen.findByText(zh.defaultModelFailed)).toBeTruthy()
  b.model({ catalog: { status: 'failed' } })
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('menuitem', { name: zh.modelsRetry }))
  expect(b.loadModels).toHaveBeenCalledTimes(2)
})

it('hides the picker without the setting and closes it when writes stop', () => {
  const b = fixture()
  const picker = screen.getByRole('button', { name: `${zh.defaultModel} gpt-image-2.6-sunburst` })
  fireEvent.click(picker)
  expect(screen.getByRole('menu')).toBeTruthy()
  b.model({ editable: false })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(picker.hasAttribute('disabled')).toBe(true)
  b.model({ current: undefined })
  expect(screen.queryByRole('button', { name: /^默认模型/u })).toBeNull()
})

it('lists only the families the catalog offers', () => {
  const b = fixture()
  b.model({ catalog: { status: 'ready', models: [MODELS[0]!] } })
  fireEvent.click(screen.getByRole('button', { name: `${zh.defaultModel} GPT-Image-2.6 Sunburst` }))
  const menu = within(screen.getByRole('menu'))
  expect(menu.getByText(zh.familyOpenai)).toBeTruthy()
  expect(menu.queryByText(zh.familyGemini)).toBeNull()
})
