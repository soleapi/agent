// @vitest-environment jsdom
/** The endpoint row lists what the site publishes and follows the accepted Host setting, including failed saves. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AccountEndpoint } from '@deepseek-ai/dsh-deepseek-account/types'
import type { ComponentProps } from 'react'
import { EndpointRow, type AccountSettings } from '../src/client/EndpointRow.tsx'
import { en } from '../src/client/locales.ts'

const PUBLISHED: AccountEndpoint[] = [
  { name: 'API 端点', url: 'https://api.example.test' },
  { name: '直连端点', url: 'https://direct.example.test' },
]

afterEach(cleanup)

async function mount(options: {
  form?: Partial<ConfigFormSnapshot<AccountSettings>>
  list?: () => Promise<readonly AccountEndpoint[]>
} = {}) {
  const form = createSnapshotStore<ConfigFormSnapshot<AccountSettings>>({
    status: 'ready', value: { endpoint: '' }, base: {}, user: {}, revision: 0, writable: true, ...options.form,
  })
  const selectEndpoint = vi.fn(async (endpoint: string) => {
    form.update((state) => { state.value = { endpoint } })
    return true
  })
  const props = {
    useEndpoint: bindSnapshotSelector(form), selectEndpoint, t: (key: keyof typeof en) => en[key],
    listEndpoints: options.list ?? (async () => PUBLISHED),
  } as ComponentProps<typeof EndpointRow>
  const view = render(<EndpointRow {...props} />)
  await act(async () => {})
  return { selectEndpoint, view, button: () => screen.getByRole('button', { name: en.endpointTitle }) }
}

it('offers the published endpoints under their own names and shows the site default until one is chosen', async () => {
  const { selectEndpoint, button } = await mount()
  expect(button().textContent).toBe('API 端点 · api.example.test')
  fireEvent.click(button())
  expect(screen.getAllByRole('menuitem').map(item => item.textContent))
    .toEqual(['API 端点 · api.example.test', '直连端点 · direct.example.test'])
  fireEvent.click(screen.getByText('直连端点 · direct.example.test'))
  await waitFor(() => { expect(button().textContent).toBe('直连端点 · direct.example.test') })
  expect(selectEndpoint).toHaveBeenCalledWith('https://direct.example.test')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows the site default when the chosen endpoint is no longer published', async () => {
  const { button } = await mount({ form: { value: { endpoint: 'https://retired.example.test' } } })
  expect(button().textContent).toBe('API 端点 · api.example.test')
})

it('shows nothing when the site publishes no endpoint', async () => {
  const { view } = await mount({ list: async () => [] })
  expect(view.container.textContent).toBe('')
})

it.each(['refused', 'rejected'] as const)('keeps the accepted endpoint and reports a %s save', async (failure) => {
  const { selectEndpoint, button } = await mount()
  if (failure === 'refused') selectEndpoint.mockResolvedValue(false)
  else selectEndpoint.mockRejectedValue(new Error('Disconnected'))
  fireEvent.click(button())
  fireEvent.click(screen.getByText('直连端点 · direct.example.test'))
  expect((await screen.findByRole('alert')).textContent).toBe(en.endpointFailed)
  expect(button().textContent).toBe('API 端点 · api.example.test')
})

it('reports an unreadable list, and cannot change while it loads or the setting is read-only', async () => {
  const failed = await mount({ list: () => Promise.reject(new Error('Disconnected')) })
  expect(screen.getByRole('alert').textContent).toBe(en.endpointListFailed)
  expect(failed.button().hasAttribute('disabled')).toBe(true)
  cleanup()
  const loading = await mount({ list: () => new Promise(() => {}) })
  expect(loading.button().textContent).toBe(en.loading)
  expect(loading.button().hasAttribute('disabled')).toBe(true)
  cleanup()
  expect((await mount({ form: { writable: false } })).button().hasAttribute('disabled')).toBe(true)
})
