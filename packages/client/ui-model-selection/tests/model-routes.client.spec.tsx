// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RemoteError, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'

const t: ComponentProps<typeof ModelSelect>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key] ?? (commonZh as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const ROUTES = [{ id: 'g1', name: 'Fast', detail: '×0.8' }, { id: 'g2', name: 'Stable', detail: '×1.2' }]

function state(route?: string): ModelDirectoryState {
  return {
    current: { provider: 'soleapi', model: 'opus' },
    routable: true,
    groups: [{
      id: 'soleapi',
      name: 'SoleAPI',
      models: [
        { id: 'opus', name: 'Claude Opus', routes: ROUTES, ...route === undefined ? {} : { route } },
        { id: 'minimax', name: 'MiniMax ×0.6' },
        { id: 'sonnet', name: 'Claude Sonnet', routes: ROUTES },
      ],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type SetRoute = ComponentProps<typeof ModelSelect>['setRoute']

function setup(route?: string, setRoute = vi.fn<SetRoute>(async () => ({ ok: true, value: undefined }))) {
  const directory = createSnapshotStore(state(route))
  const select = vi.fn(async (selection: ModelSelection) => {
    directory.update((snapshot) => { snapshot.current = selection })
    return { ok: true as const, value: undefined }
  })
  render(<ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()} select={select}
    setRoute={setRoute}
    resolveText={text => typeof text === 'string' ? text : text.en} t={t} renderSlot={(_name, _owner, options) => options?.fallback ?? null} />)
  fireEvent.click(screen.getByRole('button', { name: /^选择模型/ }))
  return { directory, select, setRoute }
}

const rest = (): void => { act(() => { vi.advanceTimersByTime(300) }) }

it('shows the pinned group in the root menu and pins another from its pane', async () => {
  const { setRoute, select } = setup('g2')
  const row = screen.getByRole('menuitem', { name: /^分组/ })
  expect(row.textContent).toContain('Stable')
  fireEvent.click(row)
  const pane = within(screen.getByRole('menu', { name: 'Claude Opus 的分组' }))
  expect(pane.getAllByRole('menuitemradio').map(option => [option.textContent, option.getAttribute('aria-checked')])).toEqual([
    ['智能调度自动选择分组', 'false'], ['Fast×0.8', 'false'], ['Stable×1.2', 'true'],
  ])
  fireEvent.click(pane.getByRole('menuitemradio', { name: /^智能调度/ }))
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  expect(setRoute).toHaveBeenCalledWith('soleapi', 'opus', null)
  // The model is already in use, so nothing else is selected.
  expect(select).not.toHaveBeenCalled()
})

it('offers no group row for a model without groups to choose between', () => {
  const directory = createSnapshotStore({ ...state(), current: { provider: 'soleapi', model: 'minimax' } })
  render(<ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()} select={vi.fn()}
    setRoute={vi.fn()}
    resolveText={text => typeof text === 'string' ? text : text.en} t={t} renderSlot={(_name, _owner, options) => options?.fallback ?? null} />)
  fireEvent.click(screen.getByRole('button', { name: /^选择模型/ }))
  expect(screen.queryByRole('menuitem', { name: /^分组/ })).toBeNull()
})

it('opens a group flyout beside a hovered model row, and pinning a group there selects the model', async () => {
  const { setRoute, select } = setup()
  fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
  const sonnet = screen.getByRole('menuitemradio', { name: /Claude Sonnet/ })
  expect(sonnet.getAttribute('aria-haspopup')).toBe('menu')
  expect(screen.getByRole('menuitemradio', { name: /MiniMax/ }).hasAttribute('aria-haspopup')).toBe(false)
  fireEvent.mouseEnter(sonnet)
  rest()
  const flyout = within(screen.getByRole('menu', { name: 'Claude Sonnet 的分组' }))
  expect(sonnet.getAttribute('aria-expanded')).toBe('true')
  expect(flyout.getByRole('menuitemradio', { name: /^智能调度/ }).getAttribute('aria-checked')).toBe('true')
  // Passing to a row without groups closes the flyout once the pointer rests.
  fireEvent.mouseEnter(screen.getByRole('menuitemradio', { name: /MiniMax/ }))
  rest()
  expect(screen.queryByRole('menu', { name: 'Claude Sonnet 的分组' })).toBeNull()
  fireEvent.mouseEnter(sonnet)
  rest()
  fireEvent.click(within(screen.getByRole('menu', { name: 'Claude Sonnet 的分组' })).getByRole('menuitemradio', { name: /^Fast/ }))
  await waitFor(() => { expect(select).toHaveBeenCalledWith({ provider: 'soleapi', model: 'sonnet' }) })
  expect(setRoute).toHaveBeenCalledWith('soleapi', 'sonnet', 'g1')
})

it('opens the flyout from the keyboard and returns to the row', () => {
  setup('g1')
  fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
  const opus = screen.getByRole('menuitemradio', { name: /Claude Opus/ })
  opus.focus()
  fireEvent.keyDown(opus, { key: 'ArrowRight' })
  const flyout = screen.getByRole('menu', { name: 'Claude Opus 的分组' })
  expect(document.activeElement?.textContent).toBe('Fast×0.8')
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('Stable×1.2')
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('智能调度自动选择分组')
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowLeft' })
  expect(flyout.isConnected).toBe(false)
  expect(document.activeElement).toBe(opus)
})

it('reports a refused group and keeps the selection', async () => {
  const setRoute = vi.fn<SetRoute>(async () => ({
    ok: false, error: new RemoteError('session/model-route-failed', 'refused', { provider: 'soleapi', model: 'opus', reason: 'refused' }),
  }))
  const { select } = setup(undefined, setRoute)
  fireEvent.click(screen.getByRole('menuitem', { name: /^分组/ }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /^Fast/ }))
  await waitFor(() => { expect(screen.getByText('无法切换分组：refused')).toBeTruthy() })
  expect(select).not.toHaveBeenCalled()
})
