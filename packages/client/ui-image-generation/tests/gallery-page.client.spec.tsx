// @vitest-environment jsdom
/** The gallery page lists stored images and offers their actions. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GalleryImage } from '@deepseek-ai/dsh-image-generation/types'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { GalleryPage, type GalleryPageProps } from '../src/client/GalleryPage.tsx'
import type { GallerySnapshot } from '../src/client/gallery-source.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const IMAGE: GalleryImage = {
  id: 'img_abc_0123abcd', createdAt: Date.UTC(2026, 11, 4), prompt: 'a red fox in snow', model: 'gpt-image-2.6-sunburst',
  family: 'openai', mediaType: 'image/png', bytes: 10, width: 1024, height: 1024, sessionId: 'session-1',
}

function fixture(remove = vi.fn(async () => true), navigation = true) {
  const openSession = navigation ? vi.fn() : undefined
  const state = createSnapshotStore<GallerySnapshot>({ images: null, connected: false })
  const copy = vi.fn(async (_text: string) => true), startDrawing = vi.fn()
  const props = { t: makeTranslate(zh), useGallery: bindSnapshotSelector(state), fileUrl: (id: string) => `https://h/f?id=${id}`,
    remove, copy, openSession, startDrawing } as unknown as GalleryPageProps
  render(<GalleryPage {...props} />)
  return { copy, remove, openSession, startDrawing,
    publish(images: GalleryImage[] | null, connected = true) { act(() => { state.set({ images, connected }) }) } }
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
  expect(screen.getByText(IMAGE.model)).toBeTruthy()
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
