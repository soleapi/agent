// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ComponentProps, ReactNode } from 'react'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate, responsiveHooks, type ResponsiveHookOptions } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { en } from '../src/client/locales.ts'

type Props = ComponentProps<typeof ModelSelect>

/** A route pin the fixture never expects. */
const noRoute = vi.fn(async () => ({ ok: true as const, value: undefined }))

beforeEach(() => {
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
})

afterEach(cleanup)

function fixtureModels(count: number): ModelDirectoryState['groups'] {
  return [{ id: 'fixture', name: 'Fixture', models: Array.from({ length: count }, (_, index) => ({
    id: index === 0 ? 'fixture' : `fixture-${index}`, name: index === 0 ? 'Fixture' : `Fixture ${index}`,
  })) }]
}

/**
 * Render the seat with one option row that opens the fixture's detail pane, and open the panel.
 * @param options - whether the pane focuses its switch, extra option content, and responsive hooks.
 * @returns the trigger, the pane controls a plugin received, and the directory.
 */
function setup(options: { autoFocus?: boolean; extraOption?: ReactNode; hooks?: ResponsiveHookOptions } = {}) {
  const { autoFocus = true, extraOption, hooks } = options
  const directory = createSnapshotStore<ModelDirectoryState>({
    current: { provider: 'fixture', model: 'fixture' }, routable: true,
    groups: fixtureModels(1),
    failures: [], status: 'ready', pending: null, error: null,
  })
  const change = vi.fn()
  const select = vi.fn()
  const received: { options?: OwnerOf<'conversation.input.model.options'>; pane?: OwnerOf<'conversation.input.model.pane'> } = {}
  const renderSlot: Props['renderSlot'] = (name, owner, slotOptions) => {
    if (name === 'conversation.input.model.options') {
      const controls = owner as object as OwnerOf<'conversation.input.model.options'>
      received.options = controls
      return <><button type="button" role="menuitem" data-model-menu-pane="fixture" disabled={controls.locked}
        onClick={() => { controls.openPane({ key: 'fixture', title: 'Fixture settings' }) }}>Fixture settings</button>{extraOption}</>
    }
    if (name === 'conversation.input.model.pane') {
      const controls = owner as object as OwnerOf<'conversation.input.model.pane'>
      received.pane = controls
      expect(slotOptions?.entryKey).toBe('fixture')
      return <><button type="button" role="switch" aria-checked="false" disabled={controls.locked}
        autoFocus={autoFocus} onClick={change}>Fixture setting</button>
      <button type="button" role="menuitem">Fixture reset</button><p>Fixture explanation</p></>
    }
    return slotOptions?.fallback ?? null
  }
  render(<ModelSelect setRoute={noRoute} {...responsiveHooks(hooks)}
    useProjection={(_key: string, selector?: (value: undefined) => unknown) => selector?.(undefined)}
    locked={false} available directory={directory} load={vi.fn()} select={select}
    resolveText={text => typeof text === 'string' ? text : text.en} t={makeTranslate(en)} renderSlot={renderSlot} />)
  const trigger = screen.getByRole('button', { name: /^Select model/ })
  fireEvent.click(trigger)
  return { trigger, change, select, directory, received }
}

const openPane = (): void => { fireEvent.click(screen.getByRole('menuitem', { name: 'Fixture settings' })) }

it('renders session options in their own section with the panel controls', () => {
  const { received } = setup()
  const section = screen.getByRole('menu', { name: 'Session options' })
  expect(section.contains(screen.getByRole('menuitem', { name: 'Fixture settings' }))).toBe(true)
  expect(received.options).toMatchObject({ locked: false })
  expect(received.options?.openPane).toBeTypeOf('function')
})

it('dispatches a keyed pane and returns focus to its invoking option on Escape', () => {
  const { trigger, change, select } = setup()
  openPane()
  const toggle = screen.getByRole('switch')
  expect(document.activeElement).toBe(toggle)
  const surface = screen.getByRole('dialog', { name: 'Fixture settings' })
  expect(surface.tabIndex).toBe(-1)
  expect(screen.queryByRole('menu', { name: 'Session options' })).toBeNull()
  fireEvent.blur(toggle, { relatedTarget: null })
  expect(screen.getByText('Fixture explanation')).toBeTruthy()
  // Explanation text keeps its default press so it stays selectable.
  expect(fireEvent.mouseDown(screen.getByText('Fixture explanation'))).toBe(true)
  expect(fireEvent.keyDown(toggle, { key: 'Escape' })).toBe(false)
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  expect(screen.getByRole('dialog', { name: 'Model and reasoning effort' })).toBeTruthy()
  expect(screen.queryByRole('switch')).toBeNull()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(change).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
})

it('returns to the main panel on Shift+Tab, onto the invoking option', () => {
  setup()
  openPane()
  expect(fireEvent.keyDown(screen.getByRole('switch'), { key: 'Tab', shiftKey: true })).toBe(false)
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  expect(screen.getByRole('dialog', { name: 'Model and reasoning effort' })).toBeTruthy()
})

it('closes the panel on Tab from a detail pane without changing its setting', async () => {
  const { trigger, change } = setup()
  openPane()
  expect(fireEvent.keyDown(screen.getByRole('switch'), { key: 'Tab' })).toBe(false)
  await act(async () => {})
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)
  expect(change).not.toHaveBeenCalled()
})

it('walks a detail pane\'s rows with ↑/↓ and leaves its other keys alone', () => {
  setup()
  openPane()
  const toggle = screen.getByRole('switch')
  const reset = screen.getByRole('menuitem', { name: 'Fixture reset' })
  expect(fireEvent.keyDown(toggle, { key: 'ArrowDown' })).toBe(false)
  expect(document.activeElement).toBe(reset)
  fireEvent.keyDown(reset, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(toggle)
  fireEvent.keyDown(toggle, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(reset)
  expect(fireEvent.keyDown(reset, { key: 'Enter' })).toBe(true)
  expect(fireEvent.keyDown(reset, { key: 'ArrowRight' })).toBe(true)
  expect(document.activeElement).toBe(reset)
  expect(screen.getByRole('dialog', { name: 'Fixture settings' })).toBeTruthy()
})

it('keeps focus on the pane surface when the pane places none, so Escape still returns', () => {
  setup({ autoFocus: false })
  openPane()
  const surface = screen.getByRole('dialog', { name: 'Fixture settings' })
  expect(document.activeElement).toBe(surface)
  fireEvent.keyDown(surface, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
})

it('hands the keyboard to the trigger when the invoking option is disabled on return', () => {
  const { trigger, directory } = setup()
  openPane()
  act(() => { directory.update((state) => { state.pending = { provider: 'fixture', model: 'fixture' } }) })
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Fixture settings' }), { key: 'Escape' })
  expect(screen.getByRole('menuitem', { name: 'Fixture settings' }).hasAttribute('disabled')).toBe(true)
  expect(document.activeElement).toBe(trigger)
})

it('keeps a detail pane\'s focus when the catalog crosses the search threshold', () => {
  const { directory } = setup()
  openPane()
  const toggle = screen.getByRole('switch')
  act(() => { directory.update((state) => { state.groups = fixtureModels(5) }) })
  expect(document.activeElement).toBe(toggle)
  fireEvent.keyDown(toggle, { key: 'Escape' })
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Fixture settings' }))
  expect(screen.getByRole('searchbox')).toBeTruthy()
})

it('closes a detail pane on an outside touch press that dispatches no mousedown', () => {
  const { trigger } = setup()
  openPane()
  fireEvent.blur(screen.getByRole('switch'), { relatedTarget: null })
  fireEvent.pointerDown(screen.getByText('Fixture explanation'))
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  fireEvent.pointerDown(document.body)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('closes a detail pane when focus moves outside the panel', () => {
  const { trigger } = setup()
  render(<button type="button">Outside</button>)
  openPane()
  act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('keeps the default press on focusable plugin options that are not buttons', () => {
  const { trigger } = setup({ extraOption: <>
    <div tabIndex={0} data-testid="tabbable"><span>Tabbable option</span></div>
    <a href="#fixture">Fixture link</a>
    <span>Plain option text</span>
  </> })
  const tabbable = screen.getByTestId('tabbable')
  // true = default kept, so the browser can move focus to the control.
  expect(fireEvent.mouseDown(screen.getByText('Tabbable option'))).toBe(true)
  expect(fireEvent.mouseDown(screen.getByRole('link', { name: 'Fixture link' }))).toBe(true)
  // Non-focusable option content still keeps the current focus.
  expect(fireEvent.mouseDown(screen.getByText('Plain option text'))).toBe(false)
  act(() => { tabbable.focus() })
  expect(document.activeElement).toBe(tabbable)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
})

it('keeps the model-save lock on both option and detail controls', () => {
  const { directory, received } = setup()
  act(() => { directory.update((state) => { state.pending = { provider: 'fixture', model: 'fixture' } }) })
  expect(screen.getByRole('menuitem', { name: 'Fixture settings' }).hasAttribute('disabled')).toBe(true)
  expect(received.options?.locked).toBe(true)
  act(() => { directory.update((state) => { state.pending = null }) })
  openPane()
  act(() => { directory.update((state) => { state.pending = { provider: 'fixture', model: 'fixture' } }) })
  expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true)
  expect(received.pane?.locked).toBe(true)
})

it('announces an option\'s failure through the panel toast', async () => {
  const { received } = setup()
  act(() => { received.options!.reportFailure('Team mode could not start') })
  expect((await screen.findByRole('alert')).textContent).toBe('Team mode could not start')
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('dismisses the panel and focuses the trigger synchronously for an option opening another overlay', () => {
  const { trigger, received } = setup()
  act(() => {
    screen.getByRole('menuitem', { name: 'Fixture settings' }).focus()
    received.options!.dismiss()
    expect(document.activeElement).toBe(trigger)
  })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

it('keeps the keyboard on the trigger when the portal renders no panel', () => {
  const { trigger, received } = setup({ hooks: { portal: () => null } })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(fireEvent.keyDown(trigger, { key: 'ArrowDown' })).toBe(false)
  expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(false)
  act(() => { received.options!.openPane({ key: 'fixture', title: 'Fixture settings' }) })
  expect(document.activeElement).toBe(trigger)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
})
