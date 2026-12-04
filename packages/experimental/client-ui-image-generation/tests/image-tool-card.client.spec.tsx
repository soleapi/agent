// @vitest-environment jsdom
/** The `generate_image` transcript card follows the call from progress to images or failure. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it } from 'vitest'
import { cardMeta, ImageToolCard, type ImageToolCardProps } from '../src/client/ImageToolCard.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const fileUrl = (id: string): string => `https://h/f?id=${id}`

function show(props: object) {
  render(<ImageToolCard {...{ t: makeTranslate(zh), fileUrl, ...props } as unknown as ImageToolCardProps} />)
}

it('reads recorded presentation metadata and rejects other forms', () => {
  expect(cardMeta({ model: 'm', images: [{ id: 'a', width: 2, height: 3 }, { id: 'b', width: 2 }] }))
    .toEqual({ model: 'm', images: [{ id: 'a', width: 2, height: 3 }, { id: 'b' }] })
  expect(cardMeta(undefined)).toBeUndefined()
  expect(cardMeta({ model: 1, images: [] })).toBeUndefined()
  expect(cardMeta({ model: 'm', images: [{ id: 3 }] })).toBeUndefined()
  expect(cardMeta({ model: 'm', images: [null] })).toBeUndefined()
})

it('shows progress while the call runs', () => {
  show({ phase: 'start' })
  expect(screen.getAllByText(zh.generating).length).toBeGreaterThan(0)
})

it('shows each generated image at its recorded proportions and opens it in the lightbox', () => {
  show({ phase: 'result', block: { isError: false, content: [], meta: { model: 'gpt-image-2.6-sunburst',
    images: [{ id: 'img_a', width: 1536, height: 1024 }, { id: 'img_b' }] } } })
  expect(screen.getByText('已用 gpt-image-2.6-sunburst 生成 2 张图片')).toBeTruthy()
  const buttons = screen.getAllByRole('button', { name: zh.preview })
  expect(buttons[0]!.style.aspectRatio).toBe('1536 / 1024')
  expect(buttons[1]!.style.aspectRatio).toBe('')
  expect(buttons[0]!.querySelector('img')!.getAttribute('src')).toBe('https://h/f?id=img_a')
  fireEvent.click(buttons[1]!)
  expect(screen.getByRole('dialog', { name: zh.preview })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh.close }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows the failure reason of a failed call', () => {
  show({ phase: 'result', block: { isError: true, error: { reason: 'Sign in to SoleAPI' }, content: [], meta: undefined } })
  expect(screen.getByText(zh.failed)).toBeTruthy()
  expect(screen.getByText('Sign in to SoleAPI')).toBeTruthy()
  cleanup()
  show({ phase: 'result', block: { isError: true, content: [{ type: 'text', text: 'quota exceeded' }, { type: 'image' }] } })
  expect(screen.getByText('quota exceeded')).toBeTruthy()
  cleanup()
  show({ phase: 'result', block: { isError: true, content: [] } })
  expect(document.querySelectorAll('p')).toHaveLength(1)
})
