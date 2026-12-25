// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteError, responsiveHooks, type ResponsiveHookOptions } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ComponentProps } from 'react'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import css from '../src/client/ModelSelect.module.css'
import { zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'

type Props = ComponentProps<typeof ModelSelect>

/** The Session's team projection for a session without teamwork. */
const noTeam: Props['useProjection'] = (_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)

type SetRoute = Props['setRoute']

const t: Props['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key] ?? (commonZh as Record<string, string>)[key] ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const ROUTES = [{ id: 'g1', name: 'Fast', detail: '×0.8' }, { id: 'g2', name: 'Stable', detail: '×1.2' }, { id: 'g3', name: 'Plain' }]

function state(route?: string, extraModels = 0): ModelDirectoryState {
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
        { id: 'haiku', name: 'Claude Haiku', routes: [] },
        ...Array.from({ length: extraModels }, (_, index) => ({ id: `extra-${index}`, name: `Extra ${index}` })),
      ],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  }
}

beforeEach(() => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
})

afterEach(cleanup)

const renderLabel: Props['renderSlot'] = (_name, _owner, options) => options?.fallback ?? null

/**
 * Render the seat over the routed catalog and open its panel.
 * @param options - the pinned route, the pin verb, extra models, the slot renderer, and responsive hooks.
 * @returns the directory and the verbs in use.
 */
function setup(options: {
  route?: string
  setRoute?: SetRoute
  extraModels?: number
  renderSlot?: Props['renderSlot']
  hooks?: ResponsiveHookOptions
} = {}) {
  const directory = createSnapshotStore(state(options.route, options.extraModels))
  const setRoute = options.setRoute ?? vi.fn<SetRoute>(async () => ({ ok: true, value: undefined }))
  const select = vi.fn(async (selection: ModelSelection): Promise<RemoteResult<void>> => {
    directory.update((snapshot) => { snapshot.current = selection })
    return { ok: true, value: undefined }
  })
  render(<ModelSelect {...responsiveHooks(options.hooks)} useProjection={noTeam} locked={false} available directory={directory}
    load={vi.fn()} select={select} setRoute={setRoute}
    resolveText={text => typeof text === 'string' ? text : text.en} t={t} renderSlot={options.renderSlot ?? renderLabel} />)
  fireEvent.click(trigger())
  return { directory, select, setRoute }
}

/** A pin the test settles by hand. */
function heldRoute(result: RemoteResult<void> = { ok: true, value: undefined }) {
  let finish!: () => void
  const setRoute = vi.fn<SetRoute>(() => new Promise((resolve) => { finish = () => { resolve(result) } }))
  return { setRoute, settle: async () => { await act(async () => { finish() }) } }
}

const trigger = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
const groupRow = (): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name: /^分组/ })
const sideMenu = (): HTMLElement | null => screen.queryByRole('menu', { name: 'Claude Opus 的分组' })
const pointerClick = (element: Element): void => { fireEvent.click(element, { detail: 1 }) }
const keyboardClick = (element: Element): void => { fireEvent.click(element, { detail: 0 }) }
const routeRows = (): [string | null, string | null][] =>
  within(sideMenu()!).getAllByRole('menuitemradio').map(row => [row.textContent, row.getAttribute('aria-checked')])

it('shows the group in use on its row and opens its choices in a menu beside the panel', () => {
  setup({ route: 'g2' })
  const row = groupRow()
  expect(row.textContent).toBe('分组Stable · ×1.2')
  expect(row.getAttribute('aria-haspopup')).toBe('menu')
  expect(row.getAttribute('aria-expanded')).toBe('false')
  expect(row.hasAttribute('aria-controls')).toBe(false)
  expect(row.className.split(' ')).not.toContain(css.routeToggleOpen)
  const focused = document.activeElement
  pointerClick(row)
  const menu = sideMenu()!
  expect(screen.getByRole('dialog').contains(menu)).toBe(false)
  expect(menu.className.split(' ')).toContain(css.flyout)
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(row.getAttribute('aria-controls')).toBe(menu.id)
  expect(row.className.split(' ')).toContain(css.routeToggleOpen)
  // A pointer opens the menu without moving the keyboard.
  expect(document.activeElement).toBe(focused)
  expect(routeRows()).toEqual([
    ['智能调度自动选择分组', 'false'], ['Fast×0.8', 'false'], ['Stable×1.2', 'true'], ['Plain', 'false'],
  ])
  expect(within(menu).getAllByRole('menuitemradio').map(option => option.tabIndex)).toEqual([-1, -1, 0, -1])
  pointerClick(row)
  expect(sideMenu()).toBeNull()
  expect(row.getAttribute('aria-expanded')).toBe('false')
})

it('names automatic routing while no group is pinned, and a pinned group without its detail', () => {
  const { directory } = setup()
  expect(groupRow().textContent).toBe('分组智能调度 · 自动选择分组')
  pointerClick(groupRow())
  expect(routeRows()[0]).toEqual(['智能调度自动选择分组', 'true'])
  act(() => { directory.set(state('g3')) })
  expect(groupRow().textContent).toBe('分组Plain')
})

it.each(['minimax', 'haiku'])('offers no group row for a model without groups to choose between (%s)', (model) => {
  render(<ModelSelect {...responsiveHooks()} useProjection={noTeam} locked={false} available
    directory={createSnapshotStore({ ...state(), current: { provider: 'soleapi', model } })} load={vi.fn()} select={vi.fn()}
    setRoute={vi.fn()} resolveText={text => typeof text === 'string' ? text : text.en} t={t} renderSlot={renderLabel} />)
  fireEvent.click(trigger())
  expect(screen.queryByRole('button', { name: /^分组/ })).toBeNull()
})

it('pins another group, keeps the panel open, and closes the menu once the pin lands', async () => {
  const { setRoute, settle } = heldRoute()
  const { select } = setup({ route: 'g2', setRoute })
  pointerClick(groupRow())
  const auto = within(sideMenu()!).getByRole('menuitemradio', { name: /^智能调度/ })
  fireEvent.click(auto)
  expect(setRoute).toHaveBeenCalledWith('soleapi', 'opus', null)
  // Every group row and the group row in the panel wait for the pin.
  expect(within(sideMenu()!).getAllByRole('menuitemradio').every(row => row.hasAttribute('disabled'))).toBe(true)
  expect(groupRow().disabled).toBe(true)
  expect(auto.querySelector('[data-state="ongoing"]')).not.toBeNull()
  expect(within(sideMenu()!).getByRole('menuitemradio', { name: /^Stable/ }).querySelector('[data-state="ongoing"]')).toBeNull()
  await settle()
  expect(sideMenu()).toBeNull()
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(groupRow().disabled).toBe(false)
  // The model is already in use, so nothing else is selected.
  expect(select).not.toHaveBeenCalled()
})

it('closes the group menu when the pointer chooses another model, and keeps the panel open', async () => {
  const { select } = setup({ route: 'g2' })
  pointerClick(groupRow())
  await act(async () => { pointerClick(screen.getByRole('menuitemradio', { name: /^MiniMax/ })) })
  expect(select).toHaveBeenCalledWith({ provider: 'soleapi', model: 'minimax' })
  expect(sideMenu()).toBeNull()
  expect(screen.getByRole('dialog')).not.toBeNull()
})

it('only closes the menu for the group already in use', () => {
  const { setRoute } = setup({ route: 'g2' })
  pointerClick(groupRow())
  fireEvent.click(within(sideMenu()!).getByRole('menuitemradio', { name: /^Stable/ }))
  expect(setRoute).not.toHaveBeenCalled()
  expect(sideMenu()).toBeNull()
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('reports a refused group, keeps the menu open, and keeps the selection', async () => {
  const setRoute = vi.fn<SetRoute>(async () => ({
    ok: false, error: new RemoteError('session/model-route-failed', 'refused', { provider: 'soleapi', model: 'opus', reason: 'refused' }),
  }))
  const { select } = setup({ setRoute })
  pointerClick(groupRow())
  fireEvent.click(screen.getByRole('menuitemradio', { name: /^Fast/ }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('无法切换分组：refused') })
  expect(sideMenu()).not.toBeNull()
  expect(within(sideMenu()!).getAllByRole('menuitemradio').every(row => !row.hasAttribute('disabled'))).toBe(true)
  expect(select).not.toHaveBeenCalled()
})

it('opens from the keyboard on the checked group, walks the menu, and returns to the group row', () => {
  setup({ route: 'g1' })
  const row = groupRow()
  act(() => { row.focus() })
  // false = preventDefault ran.
  expect(fireEvent.keyDown(row, { key: 'ArrowRight' })).toBe(false)
  const menu = sideMenu()!
  expect(document.activeElement?.textContent).toBe('Fast×0.8')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('Stable×1.2')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('Plain')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('智能调度自动选择分组')
  expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })).toBe(false)
  expect(document.activeElement?.textContent).toBe('Plain')
  // Other keys keep their defaults and leave the menu open.
  expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })).toBe(true)
  expect(menu.isConnected).toBe(true)
  expect(fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })).toBe(false)
  expect(menu.isConnected).toBe(false)
  expect(document.activeElement).toBe(row)
})

it.each(['Escape', 'Tab'])('%s in the menu closes it onto the group row and keeps the panel open', (key) => {
  setup({ route: 'g2' })
  const row = groupRow()
  act(() => { row.focus() })
  keyboardClick(row)
  expect(document.activeElement?.textContent).toBe('Stable×1.2')
  expect(fireEvent.keyDown(document.activeElement!, { key })).toBe(false)
  expect(sideMenu()).toBeNull()
  expect(document.activeElement).toBe(row)
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('opens on the first group when the pinned group is no longer listed', () => {
  setup({ route: 'gone' })
  expect(groupRow().textContent).toBe('分组智能调度 · 自动选择分组')
  act(() => { groupRow().focus() })
  keyboardClick(groupRow())
  expect(routeRows().map(([, checked]) => checked)).toEqual(['false', 'false', 'false', 'false'])
  expect(document.activeElement?.textContent).toBe('智能调度自动选择分组')
})

it('Escape with the keyboard outside the menu closes only the menu, then the panel', async () => {
  setup()
  pointerClick(groupRow())
  const focused = document.activeElement!
  expect(sideMenu()!.contains(focused)).toBe(false)
  expect(fireEvent.keyDown(focused, { key: 'Escape' })).toBe(false)
  expect(sideMenu()).toBeNull()
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.keyDown(focused, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
})

it('→ on the group row with its menu open keeps the default', () => {
  setup()
  pointerClick(groupRow())
  act(() => { groupRow().focus() })
  expect(fireEvent.keyDown(groupRow(), { key: 'ArrowRight' })).toBe(true)
  expect(sideMenu()).not.toBeNull()
  expect(document.activeElement).toBe(groupRow())
})

it('holds the keyboard on the trigger while a pin from the menu saves, then hands it to the group row', async () => {
  const { setRoute, settle } = heldRoute()
  setup({ setRoute })
  act(() => { groupRow().focus() })
  fireEvent.keyDown(groupRow(), { key: 'ArrowRight' })
  const fast = within(sideMenu()!).getByRole('menuitemradio', { name: /^Fast/ })
  act(() => { fast.focus() })
  fireEvent.click(fast)
  expect(document.activeElement).toBe(trigger())
  expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
  await settle()
  expect(sideMenu()).toBeNull()
  expect(document.activeElement).toBe(groupRow())
  expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
})

it('hands the keyboard to the group row after a refused pin from the menu', async () => {
  const { setRoute, settle } = heldRoute({
    ok: false, error: new RemoteError('session/model-route-failed', 'refused', { provider: 'soleapi', model: 'opus', reason: 'refused' }),
  })
  setup({ setRoute })
  act(() => { groupRow().focus() })
  keyboardClick(groupRow())
  expect(document.activeElement?.textContent).toBe('智能调度自动选择分组')
  fireEvent.click(within(sideMenu()!).getByRole('menuitemradio', { name: /^Fast/ }))
  expect(document.activeElement).toBe(trigger())
  await settle()
  expect(screen.getByRole('alert').textContent).toBe('无法切换分组：refused')
  expect(sideMenu()).not.toBeNull()
  expect(document.activeElement).toBe(groupRow())
})

it('hands the keyboard to the group row when the group in use is chosen from the menu', () => {
  const { setRoute } = setup({ route: 'g1' })
  act(() => { groupRow().focus() })
  keyboardClick(groupRow())
  fireEvent.click(document.activeElement!)
  expect(setRoute).not.toHaveBeenCalled()
  expect(sideMenu()).toBeNull()
  expect(document.activeElement).toBe(groupRow())
})

it('keeps the search field focused while a group chosen from it saves', async () => {
  const { setRoute, settle } = heldRoute()
  setup({ setRoute, extraModels: 1 })
  const search = screen.getByRole('searchbox')
  expect(document.activeElement).toBe(search)
  pointerClick(groupRow())
  expect(document.activeElement).toBe(search)
  fireEvent.click(within(sideMenu()!).getByRole('menuitemradio', { name: /^Fast/ }))
  expect(document.activeElement).toBe(search)
  await settle()
  expect(sideMenu()).toBeNull()
  expect(document.activeElement).toBe(search)
})

it('leaves focus outside the panel where it was when a group is chosen', async () => {
  const { setRoute, settle } = heldRoute()
  setup({ setRoute })
  pointerClick(groupRow())
  act(() => { trigger().focus() })
  fireEvent.click(within(sideMenu()!).getByRole('menuitemradio', { name: /^Fast/ }))
  await settle()
  expect(document.activeElement).toBe(trigger())
  expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
})

it.each([
  // Room above for the whole menu: it grows upward from the row's bottom edge.
  { panel: { left: 400, right: 700 }, row: 500, left: 706, top: 'auto', bottom: `${768 - 504}px`, maxHeight: 360 },
  // Less room above than the menu's height and more below: it grows downward from the row's top edge.
  { panel: { left: 500, right: 900 }, row: 200, left: 274, top: '156px', bottom: 'auto', maxHeight: 360 },
  // A row at the viewport top still leaves the menu 12px inside it.
  { panel: { left: 100, right: 900 }, row: 0, left: 12, top: '12px', bottom: 'auto', maxHeight: 360 },
])('places the menu on the side with room, level with the group row (panel right $panel.right, row $row)', (placement) => {
  const rect = (left: number, right: number, top: number, bottom: number): DOMRect => ({
    x: left, y: top, left, right, top, bottom, width: right - left, height: bottom - top, toJSON: () => ({}),
  })
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-model-menu')) return rect(placement.panel.left, placement.panel.right, 100, 600)
    if (this.dataset.modelMenuCell === 'route') return rect(placement.panel.left, placement.panel.right, placement.row - 40, placement.row)
    return rect(0, 0, 0, 0)
  })
  onTestFinished(() => { measure.mockRestore() })
  // The fixture assumes jsdom's 1024 × 768 viewport.
  expect([window.innerWidth, window.innerHeight]).toEqual([1024, 768])
  setup()
  pointerClick(groupRow())
  const { style } = sideMenu()!
  expect(style.left).toBe(`${placement.left}px`)
  expect(style.top).toBe(placement.top)
  expect(style.bottom).toBe(placement.bottom)
  expect(Number.parseFloat(style.maxHeight)).toBe(placement.maxHeight)
})

it('closes the menu with the panel and when a detail pane replaces the main one', () => {
  let openPane: OwnerOf<'conversation.input.model.options'>['openPane'] | undefined
  const renderSlot: Props['renderSlot'] = (name, owner, options) => {
    if (name === 'conversation.input.model.options') {
      openPane = (owner as object as OwnerOf<'conversation.input.model.options'>).openPane
      return <button type="button" role="menuitem" data-model-menu-pane="details">Details</button>
    }
    if (name === 'conversation.input.model.pane') return <p>Detail content</p>
    return options?.fallback ?? null
  }
  setup({ renderSlot })
  pointerClick(groupRow())
  expect(sideMenu()).not.toBeNull()
  fireEvent.click(trigger())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sideMenu()).toBeNull()
  fireEvent.click(trigger())
  expect(groupRow().getAttribute('aria-expanded')).toBe('false')
  expect(sideMenu()).toBeNull()
  pointerClick(groupRow())
  act(() => { openPane!({ key: 'details', title: 'Details' }) })
  expect(screen.getByText('Detail content')).toBeTruthy()
  expect(sideMenu()).toBeNull()
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Details' }), { key: 'Escape' })
  expect(groupRow().getAttribute('aria-expanded')).toBe('false')
  expect(sideMenu()).toBeNull()
})

it('treats the portaled menu as part of the panel for presses and focus', () => {
  setup({ hooks: { portal: createDocumentPortal(document) } })
  pointerClick(groupRow())
  const menu = sideMenu()!
  expect(screen.getByRole('dialog').contains(menu)).toBe(false)
  // false = preventDefault ran, so the press keeps focus where it is.
  expect(fireEvent.mouseDown(menu)).toBe(false)
  expect(fireEvent.pointerDown(menu)).toBe(true)
  const fast = within(menu).getByRole('menuitemradio', { name: /^Fast/ })
  expect(fireEvent.mouseDown(fast)).toBe(false)
  expect(sideMenu()).not.toBeNull()
  fireEvent.blur(screen.getByRole('menuitemradio', { name: 'Claude Opus' }), { relatedTarget: fast })
  expect(sideMenu()).not.toBeNull()
  act(() => { fast.focus() })
  fireEvent.keyDown(fast, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toBe('Stable×1.2')
  fireEvent.mouseDown(document.body)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sideMenu()).toBeNull()
})
