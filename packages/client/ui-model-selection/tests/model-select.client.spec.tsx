// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RemoteError, responsiveHooks, SlotTestRuntime, type ResponsiveHookOptions } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { TeamProjection } from '@deepseek-ai/dsh-agent-team/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect as ModelSelectSlot } from '../src/client/ModelSelect.tsx'
import css from '../src/client/ModelSelect.module.css'
import { modelVendor } from '../src/client/vendor.ts'
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'

type Props = ComponentProps<typeof ModelSelect>

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

/** A route pin the fixture never expects. */
const noRoute = vi.fn(async () => ({ ok: true as const, value: undefined }))

/**
 * The seat with the Session's team projection bound: absent unless `team` says whether teamwork is on.
 * @param props - the seat's props, and whether teamwork is on.
 * @returns the seat.
 */
function ModelSelect({ team, ...props }: Omit<ComponentProps<typeof ModelSelectSlot>, 'useProjection'> & { team?: boolean }) {
  const projection: TeamProjection | undefined = team === undefined ? undefined : { enabled: team, tasks: [] }
  const useProjection = (_key: 'agentTeam', select?: (value: TeamProjection | undefined) => unknown) =>
    select === undefined ? projection : select(projection)
  return <ModelSelectSlot {...props} useProjection={useProjection} />
}

// The seat's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: Props['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const renderLabel: Props['renderSlot'] = (name, owner, options) => {
  if (name === 'conversation.input.model.teamIcon' && 'size' in owner && typeof owner.size === 'number') {
    return <svg data-icon="dsw-icon-agents-outline-regular" width={owner.size} height={owner.size} />
  }
  return options?.fallback ?? null
}

/** Session options a plugin contributes: a switch and a plain menu row. */
const renderOptions: Props['renderSlot'] = (name, _owner, options) => name === 'conversation.input.model.options'
  ? <><button type="button" role="switch" aria-checked="false">Team mode</button><button type="button" role="menuitem">Settings</button></>
  : options?.fallback ?? null

const resolveText: Props['resolveText'] = text => typeof text === 'string' ? text : text.en

const reasoning = {
  efforts: [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max', description: 'Largest budget' },
  ],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-v4-flash',
        name: 'DeepSeek-V4-Flash',
        description: 'Fast catalog description',
        reasoning,
      }],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

function modelGroups(count: number): ModelDirectoryState['groups'] {
  const group = state().groups[0]!
  return [{ ...group, models: [
    ...group.models,
    ...Array.from({ length: Math.max(0, count - 1) }, (_, index) => ({
      id: `model-${index + 2}`, name: `Model ${index + 2}`,
    })),
  ].slice(0, count) }]
}

/** The fixture's model with reasoning beside one without. */
function twoModels(): ModelDirectoryState['groups'] {
  return [{ id: 'deepseek-official', name: 'DeepSeek', models: [
    { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
    { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
  ] }]
}

/** Every panel section: two models, effort levels and a group on the current one. */
function fullGroups(): ModelDirectoryState['groups'] {
  return [{ id: 'deepseek-official', name: 'DeepSeek', models: [
    { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning, routes: [{ id: 'g1', name: 'Fast', detail: '×0.8' }] },
    { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
  ] }]
}

const accepted = async (): Promise<RemoteResult<void>> => ({ ok: true, value: undefined })

/**
 * Render the seat with fixture defaults.
 * @param props - props replacing the defaults.
 * @param hooks - responsive hook answers.
 * @returns the render result with the directory and verbs in use.
 */
function renderSelect(props: Partial<Props> = {}, hooks: ResponsiveHookOptions = {}) {
  const directory = props.directory ?? createSnapshotStore(state())
  const select = props.select ?? vi.fn<Props['select']>(accepted)
  const load = props.load ?? vi.fn()
  const view = render(<ModelSelect setRoute={noRoute} renderSlot={renderLabel} locked={false} available
    resolveText={resolveText} t={t} {...responsiveHooks(hooks)} {...props} directory={directory} select={select} load={load} />)
  return { ...view, directory, select, load }
}

/** A select that moves the directory's current selection, as the Host does on success. */
function movingSelect(
  directory: SnapshotStore<ModelDirectoryState>,
  landed: (selection: ModelSelection) => ModelSelection = selection => selection,
) {
  return vi.fn(async (selection: ModelSelection): Promise<RemoteResult<void>> => {
    directory.update((snapshot) => { snapshot.current = landed(selection) })
    return { ok: true, value: undefined }
  })
}

/** A select that holds its submission pending, as the directory does, until the test settles it. */
function holdSelect(directory: SnapshotStore<ModelDirectoryState>) {
  const queue: (() => void)[] = []
  const select = vi.fn((selection: ModelSelection) => {
    directory.update((snapshot) => { snapshot.status = 'selecting'; snapshot.pending = selection })
    return new Promise<RemoteResult<void>>((resolve) => {
      queue.push(() => {
        directory.update((snapshot) => { snapshot.status = 'ready'; snapshot.pending = null; snapshot.current = selection })
        resolve({ ok: true, value: undefined })
      })
    })
  })
  const settle = async (): Promise<void> => { await act(async () => { queue.shift()?.() }) }
  return { select, settle }
}

const trigger = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
const modelRows = (): HTMLElement[] => screen.queryAllByRole('menuitemradio')
const rowLabels = (): (string | null | undefined)[] => modelRows().map(row => row.querySelector('[data-model-id]')?.textContent)
const spinners = (): NodeListOf<Element> => document.querySelectorAll('[data-state="ongoing"]')

const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
})

afterEach(cleanup)

describe('ModelSelect label slot', () => {
  it('distinguishes identical model names and ids by provider in the trigger and rows, and restores labels on unload', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-label')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    const groups = ['trusted', 'external'].map(id => ({
      id, name: `${id} gateway`, models: [{ id: 'same-model', name: 'Same model' }],
    }))
    const directory = createSnapshotStore(state({ groups, current: { provider: 'trusted', model: 'same-model' } }))
    const select = movingSelect(directory)
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
      'conversation.input.model.options': { kind: 'list', scope: 'session' },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect setRoute={noRoute} {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()}
        resolveText={resolveText} select={select} t={t} renderSlot={renderSlot} />
    </SessionProvider>)
    runtime.renderRoot()
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 Same model')
    expect(trigger().textContent).toBe('Same model')
    const placements = new Set<string>()
    const plugin = await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ provider, model, placement, selected }) => {
        placements.add(placement)
        return <span data-testid={`${placement}-${provider.id}`} data-selected={selected} title={provider.name}>
          {provider.id}: {model.name}
        </span>
      }))
    } })
    expect(screen.getByTestId('trigger-trusted').textContent).toBe('trusted: Same model')
    expect(screen.getByTestId('trigger-trusted').title).toBe('trusted gateway')
    expect(trigger().querySelector('div')).toBeNull()
    fireEvent.click(trigger())
    expect(screen.getByTestId('option-trusted').getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId('option-external').getAttribute('data-selected')).toBe('false')
    expect([...placements].sort()).toEqual(['option', 'trigger'])
    const external = screen.getByRole('menuitemradio', { name: 'external: Same model' })
    expect(external.querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    expect(external.querySelector('div')).toBeNull()
    fireEvent.click(external)
    await waitFor(() => { expect(screen.getByTestId('trigger-external')).toBeTruthy() })
    expect(select).toHaveBeenCalledWith({ provider: 'external', model: 'same-model' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
    await act(async () => { await plugin.dispose() })
    expect(runtime.slots.entries('conversation.input.model.label')).toHaveLength(0)
    expect(trigger().textContent).toBe('Same model')
    expect(trigger().querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    fireEvent.click(trigger())
    expect(rowLabels()).toEqual(['Same model', 'Same model'])
  })

  it('does not decorate loading or missing selections with a stale provider', () => {
    const directory = createSnapshotStore(state({ groups: [], status: 'loading' }))
    const renderSlot = vi.fn(() => null)
    renderSelect({ directory, renderSlot })
    expect(renderSlot).not.toHaveBeenCalled()
    expect(document.querySelector('[data-provider-id]')).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('button', { name: '请选择模型' })).toBeTruthy()
    expect(renderSlot).not.toHaveBeenCalled()
  })
})

describe('ModelSelect catalog badges', () => {
  const BADGE = { text: { en: 'New', zh: '新' }, tone: 'info' } as const
  const badged = () => state({
    current: { provider: 'deepseek-official', model: 'deepseek-flash' },
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: BADGE },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
        { id: 'gateway-flash', name: 'Gateway Flash ×0.8', badge: BADGE },
      ],
    }],
  })
  const chinese: Props['resolveText'] = text => typeof text === 'string' ? text : text.zh ?? text.en

  it('places the badge before the trigger name and after row names, beside a row multiplier', () => {
    renderSelect({ directory: createSnapshotStore(badged()), resolveText: chinese })
    const button = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' })
    expect(button.textContent).toBe('新 DeepSeek-V4.1-Flash')
    expect(within(button).getByText('新').getAttribute('data-tone')).toBe('info')
    fireEvent.click(button)
    expect(rowLabels()).toEqual(['DeepSeek-V4.1-Flash 新', 'DeepSeek-V4-Pro', 'Gateway Flash ×0.8 新'])
    const gateway = screen.getByRole('menuitemradio', { name: 'Gateway Flash ×0.8 新' })
    expect(gateway.querySelector(`.${css.multiplier}`)?.textContent).toBe('×0.8')
  })

  it('hands the badge to a label contribution, which replaces the default rendering', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-badge')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect setRoute={noRoute} locked={false} available directory={createSnapshotStore(badged())} load={vi.fn()}
        resolveText={chinese}
        select={vi.fn()} t={t} renderSlot={renderSlot} {...responsiveHooks()} />
    </SessionProvider>)
    runtime.renderRoot()
    await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ model }) => <span>{model.name} [{model.badge?.tone ?? 'none'}]</span>))
    } })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' }).textContent).toBe('DeepSeek-V4.1-Flash [info]')
    expect(screen.queryByText('新')).toBeNull()
  })
})

describe('ModelSelect trigger', () => {
  it('names the model and effort, and toggles a dialog panel that reloads the catalog', async () => {
    const { load } = renderSelect()
    const button = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High' })
    expect(button).toBe(trigger())
    expect(button.textContent).toBe('DeepSeek-V4-FlashHigh')
    expect(button.title).toBe('DeepSeek-V4-Flash · High')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
    expect(load).not.toHaveBeenCalled()
    const chevron = button.querySelector(`.${css.chevron}`)!
    expect(chevron.getAttribute('class')?.split(' ')).not.toContain(css.chevronOpen)
    fireEvent.click(button)
    const panel = screen.getByRole('dialog', { name: '模型与推理等级' })
    expect(panel.hasAttribute('data-model-menu')).toBe(true)
    expect(button.querySelector(`.${css.chevron}`)?.getAttribute('class')?.split(' ')).toContain(css.chevronOpen)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe(panel.id)
    expect(load).toHaveBeenCalledTimes(1)
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(button) })
    fireEvent.click(button)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('names a retained effort beside a model without effort levels', () => {
    renderSelect({ directory: createSnapshotStore(state({
      groups: twoModels(), current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' }, retainedEffort: 'Max',
    })) })
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Pro，推理等级 Max')
    expect(trigger().textContent).toBe('DeepSeek-V4-ProMax')
  })

  it('disables the trigger while the composer is locked', () => {
    renderSelect({ locked: true })
    expect(trigger().disabled).toBe(true)
  })

  it('renders no Agent-bound control for an addressed subagent session', () => {
    const { load } = renderSelect({ available: false })
    expect(screen.queryByRole('button')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it.each([null, state().current])('shows loading until the catalog and Session projection are both ready (%j)', async (current) => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({ current, routable: null, groups: [], status: 'loading' }))
    renderSelect({ directory })
    expect(screen.getByRole('button', { name: '正在加载模型…' }).textContent).toContain('正在加载模型…')
    fireEvent.click(trigger())
    expect(screen.getByText(zh['status.loading'])).toBeTruthy()
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true')
    act(() => { directory.set(state()) })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High' })).toBeTruthy()
    })
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('false')
  })

  it.each(['model', 'provider'])('hides the saved id and effort when the selected %s disappears', (removed) => {
    const directory = createSnapshotStore(state({ retainedEffort: 'High' }))
    renderSelect({ directory })
    expect(trigger().textContent).toContain('DeepSeek-V4-Flash')
    act(() => { directory.update((snapshot) => {
      snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
      snapshot.routable = false
    }) })
    expect(screen.getByRole('button', { name: '请选择模型' }).textContent).toBe('请选择模型')
    expect(directory.getSnapshot().current).toEqual(state().current)
    fireEvent.click(trigger())
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens model choices without exposing a saved model absent from the catalog', () => {
    const directory = createSnapshotStore(state({ current: { provider: 'deepseek-official', model: 'removed-model' } }))
    const { select } = renderSelect({ directory })
    expect(screen.getByRole('button', { name: '请选择模型' }).textContent).toBe('请选择模型')
    fireEvent.click(trigger())
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'removed-model' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByText('Fast catalog description')).toBeNull()
    expect(select).not.toHaveBeenCalled()
    expect(directory.getSnapshot().current).toEqual({ provider: 'deepseek-official', model: 'removed-model' })
  })

  it('restores the account model name after login without changing the saved route', () => {
    const groups = [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash', reasoning },
    ] }]
    const selected = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
    const directory = createSnapshotStore(state({ current: selected, groups, retainedEffort: 'High' }))
    renderSelect({ directory })
    expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
    act(() => { directory.update((snapshot) => { snapshot.groups = []; snapshot.routable = false }) })
    expect(screen.getByRole('button', { name: '请选择模型' }).textContent).toBe('请选择模型')
    act(() => { directory.update((snapshot) => { snapshot.groups = groups; snapshot.routable = true }) })
    expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
    expect(directory.getSnapshot().current).toEqual(selected)
  })
})

describe('ModelSelect team mode', () => {
  it('keeps the compact Models icon when teamwork is enabled without an icon contribution', () => {
    renderSelect({ team: true, renderSlot: (_name, _owner, options) => options?.fallback ?? null })
    const button = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })
    expect(button.querySelector('[data-icon="dsw-icon-data-outline-regular"]')?.getAttribute('width')).toBe('16')
    expect(button.textContent).toBe('DeepSeek-V4-FlashHigh')
  })

  it('shows the Team icon beside the effort while keeping the effort editable in the panel', async () => {
    const directory = createSnapshotStore(state())
    const select = movingSelect(directory)
    const props: Props = { ...responsiveHooks(), setRoute: noRoute, renderSlot: renderLabel, locked: false, available: true,
      directory, load: vi.fn(), resolveText, select, t }
    const view = render(<ModelSelect {...props} team />)
    const button = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })
    expect(button.title).toBe('DeepSeek-V4-Flash · High · Team')
    expect(button.textContent).toBe('DeepSeek-V4-FlashHigh')
    expect(button.querySelectorAll('[data-icon="dsw-icon-agents-outline-regular"]')).toHaveLength(2)
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    await act(async () => {})
    expect(button.textContent).toBe('DeepSeek-V4-FlashMax')
    expect(button.title).toBe('DeepSeek-V4-Flash · Max · Team')
    view.rerender(<ModelSelect {...props} team={false} />)
    expect(button.textContent).toBe('DeepSeek-V4-FlashMax')
    expect(button.title).toBe('DeepSeek-V4-Flash · Max')
    expect(select).toHaveBeenCalledExactlyOnceWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
  })

  it.each(['model', 'provider'])('keeps Team beside the fallback while the selected %s is absent and restores it when the catalog returns', (removed) => {
    const directory = createSnapshotStore(state())
    renderSelect({ directory, team: true })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })).toBeTruthy()
    act(() => {
      directory.update((snapshot) => {
        snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
        snapshot.routable = false
      })
    })
    const fallback = screen.getByRole('button', { name: '请选择模型 · Team' })
    expect(fallback.textContent).toBe('请选择模型')
    expect(fallback.title).toBe('请选择模型 · Team')
    expect(fallback.querySelector('[data-icon="dsw-icon-agents-outline-regular"]')).not.toBeNull()
    act(() => { directory.set(state()) })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash · High · Team' })).toBeTruthy()
  })

  it('shows Team beside the fallback only after the model directory finishes loading', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups: [], status: 'loading' }))
    renderSelect({ directory, team: true })
    const loading = screen.getByRole('button', { name: '正在加载模型…' })
    expect(loading.textContent).toBe('正在加载模型…')
    act(() => { directory.set(state({ current: null, groups: [], routable: false })) })
    const fallback = screen.getByRole('button', { name: '请选择模型 · Team' })
    expect(fallback.textContent).toBe('请选择模型')
  })
})

describe('ModelSelect panel', () => {
  it('shows search, the model list, effort levels, the group, and session options in that order', () => {
    const [group] = fullGroups()
    const models = [...group!.models, ...modelGroups(5)[0]!.models.slice(1, 4)]
    renderSelect({ directory: createSnapshotStore(state({ groups: [{ ...group!, models }] })), renderSlot: renderOptions })
    fireEvent.click(trigger())
    const panel = screen.getByRole('dialog', { name: '模型与推理等级' })
    const sections = [
      within(panel).getByRole('searchbox', { name: '搜索模型…' }),
      within(panel).getByRole('menu', { name: '模型' }),
      within(panel).getByRole('region', { name: '推理等级' }),
      within(panel).getByRole('button', { name: /^分组/ }),
      within(panel).getByRole('menu', { name: '会话选项' }),
    ]
    for (let index = 1; index < sections.length; index++) {
      expect(sections[index - 1]!.compareDocumentPosition(sections[index]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    expect(within(sections[2]!).getByRole('radiogroup', { name: '推理等级' })).toBeTruthy()
    expect([...sections[4]!.querySelectorAll('button')].map(row => row.textContent)).toEqual(['Team mode', 'Settings'])
    expect(within(sections[1]!).getAllByRole('menuitemradio')).toHaveLength(5)
  })

  it('heads a single provider\'s models with a hidden section label', () => {
    renderSelect()
    fireEvent.click(trigger())
    expect(screen.getByText('模型').getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('sets each provider\'s models under its heading when there are several providers', () => {
    const groups = [...twoModels(), { id: 'gateway', name: 'Gateway', models: [{ id: 'mystery', name: 'Mystery' }] }]
    renderSelect({ directory: createSnapshotStore(state({ groups })) })
    fireEvent.click(trigger())
    expect(screen.queryByText('模型')).toBeNull()
    expect(within(screen.getByRole('group', { name: 'DeepSeek' })).getAllByRole('menuitemradio').map(row => row.title))
      .toEqual(['DeepSeek-V4-Flash', 'DeepSeek-V4-Pro'])
    expect(within(screen.getByRole('group', { name: 'Gateway' })).getAllByRole('menuitemradio').map(row => row.title))
      .toEqual(['Mystery'])
  })

  it('decorates rows with company tiles, split multipliers, and company names outside the accessible name', () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'gateway', model: 'minimax' },
      groups: [{ id: 'gateway', name: 'Gateway', models: [
        { id: 'claude-opus', name: 'Claude Opus' },
        { id: 'minimax', name: 'MiniMax ×0.6' },
        { id: 'mystery', name: 'mystery 2' },
        { id: 'symbols', name: '***' },
      ] }],
    }))
    renderSelect({ directory })
    // The trigger keeps the whole display name.
    expect(trigger().textContent).toBe('MiniMax ×0.6')
    expect(trigger().querySelector(`.${css.multiplier}`)).toBeNull()
    fireEvent.click(trigger())
    const tile = (row: HTMLElement) => row.querySelector<HTMLElement>(`.${css.tile}`)!
    const check = (row: HTMLElement) => row.querySelector<HTMLElement>(`.${css.check}`)!
    const vendor = (row: HTMLElement) => row.querySelector<HTMLElement>(`.${css.vendor}`)

    const claude = screen.getByRole('menuitemradio', { name: 'Claude Opus' })
    expect(tile(claude).textContent).toBe('')
    expect(tile(claude).querySelector('path')?.getAttribute('d')).toBe(modelVendor({ id: 'claude', name: '' })?.mark)
    expect(tile(claude).getAttribute('aria-hidden')).toBe('true')
    expect(tile(claude).style.getPropertyValue('--dsh-model-tile')).toBe('#d97757')
    expect(vendor(claude)?.textContent).toBe('Anthropic')
    expect(vendor(claude)?.getAttribute('aria-hidden')).toBe('true')
    expect(claude.className.split(' ')).not.toContain(css.selected)
    expect(check(claude).querySelector('svg')).toBeNull()

    const minimax = screen.getByRole('menuitemradio', { name: 'MiniMax ×0.6' })
    expect(tile(minimax).querySelector('path')?.getAttribute('d')).toBe(modelVendor({ id: 'minimax', name: '' })?.mark)
    expect(vendor(minimax)?.textContent).toBe('MiniMax')
    expect(minimax.querySelector('[data-model-id="minimax"]')?.textContent).toBe('MiniMax ×0.6')
    expect(minimax.querySelector(`.${css.multiplier}`)?.textContent).toBe('×0.6')
    expect(minimax.className.split(' ')).toContain(css.selected)
    expect(check(minimax).querySelector('svg')).not.toBeNull()

    const mystery = screen.getByRole('menuitemradio', { name: 'mystery 2' })
    expect(tile(mystery).textContent).toBe('M')
    expect(tile(mystery).querySelector('svg')).toBeNull()
    expect(tile(mystery).style.getPropertyValue('--dsh-model-tile')).toBe('')
    expect(vendor(mystery)).toBeNull()
    expect(tile(screen.getByRole('menuitemradio', { name: '***' })).textContent).toBe('')
  })
})

describe('ModelSelect model choice', () => {
  it('spins on the trigger and the chosen row until the selection lands, then closes to the trigger without a ring after a keyboard choice', async () => {
    const directory = createSnapshotStore(state({ groups: twoModels() }))
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    render(<button type="button">Outside</button>)
    fireEvent.click(trigger())
    const pro = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' })
    fireEvent.click(pro)
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    expect(document.activeElement).toBe(trigger())
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
    expect(trigger().getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true')
    // The spinner takes the chevron's place.
    expect(trigger().querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger().querySelector(`.${css.chevron}`)).toBeNull()
    expect(pro.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(spinners()).toHaveLength(2)
    expect([...modelRows(), ...screen.getAllByRole('radio')].every(row => row.hasAttribute('disabled'))).toBe(true)

    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(spinners()).toHaveLength(0)
    expect(trigger().querySelector(`.${css.chevron}`)).not.toBeNull()
    expect(trigger().getAttribute('aria-busy')).toBe('false')
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Pro')
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
    act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
    act(() => { trigger().focus() })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
  })

  it('keeps the trigger spinner after the panel closes mid-selection', async () => {
    const directory = createSnapshotStore(state({ groups: twoModels() }))
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(spinners()).toHaveLength(1)
    expect(trigger().querySelector('[data-state="ongoing"]')).not.toBeNull()
    await settle()
    expect(spinners()).toHaveLength(0)
  })

  it('keeps the panel open on the new model after a pointer choice', async () => {
    const directory = createSnapshotStore(state({ groups: twoModels() }))
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    const pro = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' })
    fireEvent.click(pro, { detail: 1 })
    expect(pro.querySelector('[data-state="ongoing"]')).not.toBeNull()
    await settle()
    expect(screen.getByRole('dialog')).not.toBeNull()
    expect(pro.getAttribute('aria-checked')).toBe('true')
    // The row that made the choice takes the keyboard back once it is enabled again.
    expect(document.activeElement).toBe(pro)
  })

  it('leaves the keyboard in the search field after a pointer choice', async () => {
    const directory = createSnapshotStore(state({ groups: modelGroups(5) }))
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Model 2' }), { detail: 1 })
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
  })

  it('stays open when the pointer chooses the model in use', () => {
    const { select } = renderSelect({ directory: createSnapshotStore(state({ groups: twoModels() })) })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { detail: 1 })
    expect(screen.getByRole('dialog')).not.toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('closes at once when the keyboard chooses the model in use', async () => {
    const { select } = renderSelect({ directory: createSnapshotStore(state({ groups: twoModels() })) })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(select).not.toHaveBeenCalled()
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
  })

  it.each([false, true])('announces rejected selections with ownership guidance only for held writers (%s)', async (sessionInUse) => {
    const groups = twoModels()
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    const select = vi.fn(async () => {
      const error = sessionInUse
        ? new RemoteError('session/writer-held', 'writer held', { sessionId: brandString<SessionId>('owned') })
        : new RemoteError('session/model-unavailable', 'session already contains images', {
          provider: 'deepseek-official', model: 'deepseek-v4-pro',
        })
      directory.set(state({ groups, status: 'error', error: 'unrelated catalog refresh' }))
      return { ok: false as const, error }
    })
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    const toast = await screen.findByRole('alert')
    expect(document.activeElement).toBe(trigger())
    expect(toast.textContent).toBe(sessionInUse
      ? zh['error.sessionInUse']
      : '模型操作失败：session/model-unavailable: session already contains images')
    // The selection failure does not render the in-panel load strip (no Retry).
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    // The panel stays open and keyboard-reachable.
    fireEvent.keyDown(trigger(), { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
  })

  it('dismisses a failure toast once it fades', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => { vi.useRealTimers() })
    const select = vi.fn(async () => ({
      ok: false as const,
      error: new RemoteError('session/writer-held', 'writer held', { sessionId: brandString<SessionId>('owned') }),
    }))
    renderSelect({ directory: createSnapshotStore(state({ groups: twoModels() })), select })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    await screen.findByRole('alert')
    // Flush the toast's mount effect, which starts its lifetime timer.
    await act(async () => {})
    act(() => { vi.advanceTimersByTime(4000) })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('centers a failure toast over the composer card', async () => {
    const card = document.createElement('div')
    card.setAttribute('data-composer-card', '')
    document.body.append(card)
    onTestFinished(() => { card.remove() })
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      x: 100, y: 0, left: 100, top: 0, right: 400, bottom: 40, width: 300, height: 40, toJSON: () => ({}),
    })
    const select = vi.fn(async () => ({
      ok: false as const,
      error: new RemoteError('session/writer-held', 'writer held', { sessionId: brandString<SessionId>('owned') }),
    }))
    render(<ModelSelect setRoute={noRoute} renderSlot={renderLabel} locked={false} available resolveText={resolveText} t={t}
      {...responsiveHooks()} directory={createSnapshotStore(state({ groups: twoModels() }))} select={select} load={vi.fn()} />,
    { container: card })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    expect((await screen.findByRole('alert')).style.left).toBe('250px')
  })

  it('leaves the panel open when the Session cannot select a model', async () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: twoModels() })), select: vi.fn<Props['select']>(async () => undefined) })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    await act(async () => {})
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops a selection that settles after the seat unmounts', async () => {
    let resolve!: (result: RemoteResult<void>) => void
    const select = vi.fn<Props['select']>(() => new Promise((done) => { resolve = done }))
    const { unmount } = renderSelect({ directory: createSnapshotStore(state({ groups: twoModels() })), select })
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }))
    unmount()
    await act(async () => { resolve({ ok: true, value: undefined }) })
    expect(document.querySelector('[data-model-menu]')).toBeNull()
    expect(document.querySelector('button[aria-haspopup="dialog"]')).toBeNull()
  })
})

describe('ModelSelect reasoning effort', () => {
  it('lists effort names without descriptions as one radio group on the level in use', () => {
    renderSelect()
    fireEvent.click(trigger())
    const group = screen.getByRole('radiogroup', { name: '推理等级' })
    expect(screen.getByRole('region', { name: '推理等级' }).contains(group)).toBe(true)
    const radios = within(group).getAllByRole('radio')
    expect(radios.map(radio => radio.textContent)).toEqual(['Low', 'High', 'Max'])
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(radios.map(radio => radio.tabIndex)).toEqual([-1, 0, -1])
    expect(radios.map(radio => radio.getAttribute('data-model-menu-effort'))).toEqual(['effort:low', 'effort:high', 'effort:max'])
    expect(screen.queryByText('Largest budget')).toBeNull()
  })

  it('submits an effort with the current model, keeps the panel open, and focuses the new level', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = movingSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' })
    await act(async () => {})
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Flash，推理等级 Max')
    const max = screen.getByRole('radio', { name: 'Max' })
    expect(max.getAttribute('aria-checked')).toBe('true')
    expect(max.tabIndex).toBe(0)
    expect(document.activeElement).toBe(max)
  })

  it('spins on the chosen level only, holds the keyboard on the trigger, then hands it to that level', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    act(() => { screen.getByRole('radio', { name: 'High' }).focus() })
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    expect(document.activeElement).toBe(trigger())
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
    const radios = screen.getAllByRole('radio')
    expect(radios.every(radio => radio.hasAttribute('disabled'))).toBe(true)
    expect(radios.filter(radio => radio.querySelector('[data-state="ongoing"]') !== null).map(radio => radio.textContent)).toEqual(['Max'])
    expect(radios.map(radio => radio.getAttribute('aria-busy'))).toEqual([null, null, 'true'])
    await settle()
    const max = screen.getByRole('radio', { name: 'Max' })
    expect(max.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(max)
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
  })

  it('keeps the search field focused while an effort chosen from it saves', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups: modelGroups(5) }))
    const { select, settle } = holdSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(trigger())
    const search = screen.getByRole<HTMLInputElement>('searchbox')
    expect(document.activeElement).toBe(search)
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    expect(document.activeElement).toBe(search)
    expect(search.readOnly).toBe(true)
    await settle()
    expect(document.activeElement).toBe(search)
    expect(search.readOnly).toBe(false)
  })

  it('leaves focus outside the panel where it was', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    renderSelect({ directory, select: movingSelect(directory) })
    fireEvent.click(trigger())
    act(() => { trigger().focus() })
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    await act(async () => {})
    expect(screen.getByRole('radio', { name: 'Max' }).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(trigger())
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
  })

  it('hands the keyboard to the trigger when the saved effort checks no listed level', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    renderSelect({ directory, select: movingSelect(directory, selection => ({ ...selection, reasoningEffort: 'unlisted' })) })
    fireEvent.click(trigger())
    act(() => { screen.getByRole('radio', { name: 'High' }).focus() })
    fireEvent.click(screen.getByRole('radio', { name: 'Max' }))
    await act(async () => {})
    expect(screen.getAllByRole('radio').map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(document.activeElement).toBe(trigger())
  })

  it('ignores the level already in use', () => {
    const { select } = renderSelect()
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('radio', { name: 'High' }))
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('offers the provider default only when the adapter configures no model default, and submits it without an effort', async () => {
    const directory = createSnapshotStore(state({
      groups: [{ id: 'provider', name: 'Provider', models: [{
        id: 'model', name: 'Model', reasoning: { efforts: [{ id: 'standard', name: 'Standard' }] },
      }] }],
      current: { provider: 'provider', model: 'model' },
    }))
    const select = movingSelect(directory)
    renderSelect({ directory, select })
    fireEvent.click(screen.getByRole('button', { name: '选择模型，当前 Model，推理等级 Default' }))
    const radios = screen.getAllByRole('radio')
    expect(radios.map(radio => radio.textContent)).toEqual(['Default', 'Standard'])
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(radios.map(radio => radio.getAttribute('data-model-menu-effort'))).toEqual(['provider-default', 'effort:standard'])
    fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    await act(async () => {})
    expect(select.mock.lastCall?.[0]).toStrictEqual({ provider: 'provider', model: 'model', reasoningEffort: 'standard' })
    fireEvent.click(screen.getByRole('radio', { name: 'Default' }))
    await act(async () => {})
    expect(select.mock.lastCall?.[0]).toStrictEqual({ provider: 'provider', model: 'model' })
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 Model，推理等级 Default')
  })

  const withOff = (provider: string, defaultEffort: string): ModelDirectoryState['groups'] => [{
    id: provider,
    name: 'Provider',
    models: [{
      id: 'model',
      name: 'Model',
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort,
      },
    }],
  }]

  it.each([
    { provider: 'deepseek-official', defaultEffort: 'high', levels: ['Low', 'High'] },
    { provider: 'deepseek-account', defaultEffort: 'high', levels: ['Low', 'High'] },
    { provider: 'deepseek-official', defaultEffort: 'off', levels: ['Off', 'Low', 'High'] },
    { provider: 'gateway', defaultEffort: 'high', levels: ['Off', 'Low', 'High'] },
  ])('lists $levels for $provider with the model default $defaultEffort', ({ provider, defaultEffort, levels }) => {
    renderSelect({ directory: createSnapshotStore(state({
      groups: withOff(provider, defaultEffort), current: { provider, model: 'model' },
    })) })
    fireEvent.click(trigger())
    expect(screen.getAllByRole('radio').map(radio => radio.textContent)).toEqual(levels)
  })

  it('names a saved off selection on a DeepSeek route without listing it', () => {
    renderSelect({ directory: createSnapshotStore(state({
      groups: withOff('deepseek-official', 'high'),
      current: { provider: 'deepseek-official', model: 'model', reasoningEffort: 'off' },
    })) })
    fireEvent.click(screen.getByRole('button', { name: '选择模型，当前 Model，推理等级 Off' }))
    const radios = screen.getAllByRole('radio')
    expect(radios.map(radio => radio.textContent)).toEqual(['Low', 'High'])
    expect(radios.map(radio => radio.getAttribute('aria-checked'))).toEqual(['false', 'false'])
    // With no level checked, the first one takes the group's tab stop.
    expect(radios.map(radio => radio.tabIndex)).toEqual([0, -1])
  })

  it('names a saved effort the catalog does not list by its id', () => {
    renderSelect({ directory: createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'turbo' },
    })) })
    expect(trigger().getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Flash，推理等级 turbo')
  })

  it('explains a model that lists no effort levels', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{
      id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning: { efforts: [], defaultEffort: 'high' },
    }] }] })) })
    fireEvent.click(trigger())
    expect(within(screen.getByRole('region', { name: '推理等级' })).getByText(zh['empty.efforts'])).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })

  it('←/→ move between levels, wrapping, without choosing one', () => {
    const { select } = renderSelect()
    fireEvent.click(trigger())
    const [low, high, max] = screen.getAllByRole('radio')
    act(() => { high!.focus() })
    expect(fireEvent.keyDown(high!, { key: 'ArrowRight' })).toBe(false)
    expect(document.activeElement).toBe(max)
    fireEvent.keyDown(max!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(low)
    fireEvent.keyDown(low!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(max)
    const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
    act(() => { row.focus() })
    expect(fireEvent.keyDown(row, { key: 'ArrowLeft' })).toBe(true)
    expect(document.activeElement).toBe(row)
    expect(select).not.toHaveBeenCalled()
  })
})

describe('ModelSelect opening focus', () => {
  it.each([0, 1, 4, 5])('shows search only above four models and opens on the value in use (%i models)', (count) => {
    const current = { provider: 'deepseek-official', model: count > 1 ? 'model-2' : 'deepseek-v4-flash' }
    renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(count), current })) })
    fireEvent.click(trigger())
    const rows = modelRows()
    expect(rows).toHaveLength(count)
    if (count > 4) {
      const search = screen.getByRole('searchbox')
      expect(search).toBeInstanceOf(HTMLInputElement)
      expect(document.activeElement).toBe(search)
      expect(search.getAttribute('aria-activedescendant')).toBe(rows[1]!.id)
      expect(rows.every(row => row.tabIndex === -1)).toBe(true)
      return
    }
    expect(screen.queryByRole('searchbox')).toBeNull()
    if (count === 0) {
      expect(document.activeElement).toBe(trigger())
      expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
      return
    }
    const checked = rows[count > 1 ? 1 : 0]
    expect(document.activeElement).toBe(checked)
    // The row the keyboard is on is the list's only tab stop.
    expect(rows.map(row => row.tabIndex)).toEqual(rows.map(row => row === checked ? 0 : -1))
  })

  it.each([0, 1, 4, 5])('opens an unselected %i-model catalog on search or its first row', (count) => {
    renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(count), current: null })) })
    fireEvent.click(screen.getByRole('button', { name: '请选择模型' }))
    const rows = modelRows()
    expect(rows).toHaveLength(count)
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(document.activeElement).toBe(count > 4 ? screen.getByRole('searchbox') : rows[0] ?? trigger())
    if (count <= 4) expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('opens on the first session option when the catalog lists no models', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: [] })), renderSlot: renderOptions })
    fireEvent.click(trigger())
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Team mode' }))
  })

  it('keeps the keyboard on the trigger while a selection in flight disables every row', () => {
    renderSelect({ directory: createSnapshotStore(state({
      status: 'selecting', pending: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' },
    })) })
    fireEvent.click(trigger())
    expect(modelRows().every(row => row.hasAttribute('disabled'))).toBe(true)
    expect(document.activeElement).toBe(trigger())
  })

  it.each([1, 5])('keeps search from taking focus on a mobile device with %i models', (count) => {
    renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(count) })) }, { mobile: true })
    fireEvent.click(trigger())
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
    expect(screen.queryAllByRole('searchbox')).toHaveLength(count > 4 ? 1 : 0)
  })

  it.each([true, false])('clears search and re-enters focus across 5 → 4 → 5 models (checked: %s)', (checked) => {
    const current = { provider: 'deepseek-official', model: checked ? 'model-3' : 'removed' }
    const directory = createSnapshotStore(state({ groups: modelGroups(5), current }))
    renderSelect({ directory })
    fireEvent.click(trigger())
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'Model 5' } })
    expect(modelRows()).toHaveLength(1)
    expect(document.activeElement).toBe(search)

    act(() => { directory.set(state({ groups: modelGroups(4), current })) })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    const rows = modelRows()
    expect(rows).toHaveLength(4)
    expect(document.activeElement).toBe(rows[checked ? 2 : 0])

    act(() => { directory.set(state({ groups: modelGroups(5), current })) })
    const restored = screen.getByRole('searchbox')
    expect(restored.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(restored)
    expect(modelRows()).toHaveLength(5)
    expect(restored.getAttribute('aria-activedescendant')).toBe(modelRows()[checked ? 2 : 0]!.id)
  })
})

describe('ModelSelect keyboard', () => {
  function mountFull() {
    const view = renderSelect({ directory: createSnapshotStore(state({ groups: fullGroups() })), renderSlot: renderOptions })
    fireEvent.click(trigger())
    return view
  }

  it('Escape closes the panel back to the trigger', async () => {
    mountFull()
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
  })

  it('↑/↓ walk every panel row, wrapping, and enter from the trigger at either end', () => {
    const { select } = mountFull()
    const rows = [
      screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }),
      screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' }),
      ...screen.getAllByRole('radio'),
      screen.getByRole('button', { name: /^分组/ }),
      screen.getByRole('switch', { name: 'Team mode' }),
      screen.getByRole('menuitem', { name: 'Settings' }),
    ]
    act(() => { trigger().focus() })
    // false = preventDefault ran.
    expect(fireEvent.keyDown(trigger(), { key: 'ArrowUp' })).toBe(false)
    expect(document.activeElement).toBe(rows.at(-1))
    act(() => { trigger().focus() })
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[0])
    for (const next of [...rows.slice(1), rows[0]]) {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(next)
    }
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows.at(-1))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })

  it('Tab and Shift+Tab cycle the panel\'s tab stops, wrapping, without choosing anything', () => {
    const { select } = mountFull()
    const stops = [
      screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }),
      screen.getByRole('radio', { name: 'High' }),
      screen.getByRole('button', { name: /^分组/ }),
      screen.getByRole('switch', { name: 'Team mode' }),
      screen.getByRole('menuitem', { name: 'Settings' }),
    ]
    act(() => { trigger().focus() })
    expect(fireEvent.keyDown(trigger(), { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(stops[0])
    for (const next of [...stops.slice(1), stops[0]]) {
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab' })).toBe(false)
      expect(document.activeElement).toBe(next)
    }
    fireEvent.keyDown(stops[0]!, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(stops.at(-1))
    act(() => { trigger().focus() })
    fireEvent.keyDown(trigger(), { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(stops.at(-1))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByRole('menu', { name: /的分组$/ })).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('moves the list\'s tab stop to the row the keyboard last focused', () => {
    mountFull()
    const pro = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Pro' })
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(pro)
    expect(pro.tabIndex).toBe(0)
    expect(pro.hasAttribute('data-highlighted')).toBe(true)
    act(() => { trigger().focus() })
    fireEvent.keyDown(trigger(), { key: 'Tab' })
    expect(document.activeElement).toBe(pro)
  })

  it('a closed panel leaves Tab native, and composition and other keys keep their defaults', () => {
    mountFull()
    const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
    expect(fireEvent.keyDown(row, { key: 'ArrowDown', isComposing: true })).toBe(true)
    expect(document.activeElement).toBe(row)
    expect(fireEvent.keyDown(row, { key: 'Enter' })).toBe(true)
    fireEvent.keyDown(row, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fireEvent.keyDown(trigger(), { key: 'Tab' })).toBe(true)
  })

  it('keeps the panel navigable without rows and retries a failed load', () => {
    const { load } = renderSelect({ directory: createSnapshotStore(state({ groups: [], status: 'error', error: 'catalog down' })) })
    fireEvent.click(trigger())
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    expect(screen.getByText('模型操作失败：catalog down')).toBeTruthy()
    expect(fireEvent.keyDown(trigger(), { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(trigger())
    const retry = screen.getByRole('button', { name: '重试' })
    fireEvent.keyDown(trigger(), { key: 'Tab' })
    expect(document.activeElement).toBe(retry)
    // From a control that is not a row, ↓ enters the rows; there are none.
    fireEvent.keyDown(retry, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(retry)
    expect(fireEvent.mouseDown(retry)).toBe(false)
    fireEvent.click(retry)
    expect(load).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(retry, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps Tab inside a panel that has no tab stops', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: [] })) })
    fireEvent.click(trigger())
    expect(fireEvent.keyDown(trigger(), { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(trigger())
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('names per-provider load failures, localizing the account, and retries them', () => {
    const { load } = renderSelect({ directory: createSnapshotStore(state({ failures: [
      { id: 'deepseek-account', name: 'DeepSeek Account', message: 'expired' },
      { id: 'gateway', name: 'Gateway', message: 'down' },
    ] })) })
    fireEvent.click(trigger())
    expect(screen.getByText('DeepSeek 账号 加载失败：expired')).toBeTruthy()
    expect(screen.getByText('Gateway 加载失败：down')).toBeTruthy()
    const retries = screen.getAllByRole('button', { name: '重试' })
    expect(retries).toHaveLength(2)
    fireEvent.click(retries[1]!)
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('ModelSelect search', () => {
  it('clears search when reopening an unselected large catalog', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(5), current: null })) })
    fireEvent.click(screen.getByRole('button', { name: '请选择模型' }))
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    expect(screen.getByText('模型').getAttribute('aria-hidden')).toBe('true')
    fireEvent.change(search, { target: { value: 'zzzz' } })
    // Without matches the list and its section label leave; the empty result remains.
    expect(screen.queryByText('模型')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(zh['search.empty'])
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger())
    expect(screen.getByRole('searchbox').getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    expect(modelRows()).toHaveLength(5)
  })

  it('hides empty provider headings and announces an empty catalog', () => {
    const directory = createSnapshotStore(state({ groups: [
      ...state().groups, { id: 'empty', name: 'Empty Provider', models: [] },
    ] }))
    renderSelect({ directory })
    fireEvent.click(trigger())
    expect(screen.queryByRole('group', { name: 'Empty Provider' })).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    expect(screen.getByRole('status').closest('[role="menu"]')).toBeNull()
  })

  it('returns focus silently after Enter accepts the current model, without suppressing later focus', async () => {
    const { select } = renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(5) })) })
    render(<button type="button">Outside</button>)
    fireEvent.click(trigger())
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
    act(() => { trigger().focus() })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(false)
  })

  it('keeps typing focus while arrows wrap across groups and Enter accepts the highlight', async () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'beta' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }] },
        { id: 'other', name: 'Other', models: [
          { id: 'delta', name: 'Delta' }, { id: 'epsilon', name: 'Epsilon' }, { id: 'gamma', name: 'Gamma' },
        ] },
      ],
    }))
    const { select } = renderSelect({ directory })
    fireEvent.click(trigger())
    const search = screen.getByRole('searchbox')
    const [alpha, beta, delta, epsilon, gamma] = modelRows()
    expect(search.getAttribute('aria-activedescendant')).toBe(beta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(delta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(epsilon!.id)
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(alpha!.id)
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(gamma!.hasAttribute('data-highlighted')).toBe(true)
    expect(gamma!.className.split(' ')).toContain(css.optionActive)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(scrollIntoView.mock.instances.at(-1)).toBe(gamma)
    expect(fireEvent.keyDown(search, { key: 'ArrowLeft' })).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'ArrowRight' })).toBe(true)
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    // Tab keeps the keyboard inside the panel; the search field is its only stop here.
    expect(fireEvent.keyDown(search, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'alp' } })
    expect(search.getAttribute('aria-activedescendant')).toBe(screen.getByRole('menuitemradio', { name: 'Alpha' }).id)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    expect(search.hasAttribute('aria-activedescendant')).toBe(false)
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).not.toHaveBeenCalled()
    const clear = screen.getByRole('button', { name: '清除搜索' })
    expect(clear.tabIndex).toBe(-1)
    fireEvent.click(clear)
    const restored = modelRows()
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[0]!.id)
    fireEvent.mouseMove(restored[4]!)
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[4]!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gamma' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    await waitFor(() => { expect(document.activeElement).toBe(trigger()) })
    expect(trigger().hasAttribute('data-selection-focus')).toBe(true)
  })

  it('filters model names fuzzily, hides empty groups, clears on reopening, and selects a result', async () => {
    const directory = createSnapshotStore(state({ groups: [
      ...modelGroups(4),
      { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
    ] }))
    const { select } = renderSelect({ directory })
    fireEvent.click(trigger())
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    expect(search.closest('[role="menu"]')).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })).toBe(true)
    fireEvent.change(search, { target: { value: '  GMFL  ' } })
    expect(rowLabels()).toEqual(['Gemini Flash'])
    expect(screen.getByRole('searchbox')).toBe(search)
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('group', { name: 'DeepSeek' })).toBeNull()
    expect(trigger().textContent).toContain('DeepSeek-V4-Flash')
    fireEvent.change(search, { target: { value: 'zzzz' } })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('没有匹配的模型。')
    expect(status.closest('[role="menu"]')).toBeNull()
    expect(screen.queryByRole('menu', { name: '模型' })).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(search.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    expect(modelRows()).toHaveLength(5)
    fireEvent.change(search, { target: { value: 'gmfl' } })
    fireEvent.keyDown(search, { key: 'Escape' })
    fireEvent.click(trigger())
    const reopened = screen.getByRole('searchbox')
    expect(reopened.getAttribute('value')).toBe('')
    fireEvent.change(reopened, { target: { value: 'gmfl' } })
    const row = screen.getByRole('menuitemradio', { name: 'Gemini Flash' })
    expect(screen.getByRole('menu', { name: '模型' }).contains(row)).toBe(true)
    fireEvent.keyDown(reopened, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(reopened)
    expect(reopened.getAttribute('aria-activedescendant')).toBe(row.id)
    fireEvent.keyDown(reopened, { key: 'Enter' })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gemini' })
  })

  it('holds the highlight and ignores Enter while a selection is pending', () => {
    const directory = createSnapshotStore(state({ groups: modelGroups(5) }))
    const { select } = renderSelect({ directory })
    fireEvent.click(trigger())
    const search = screen.getByRole<HTMLInputElement>('searchbox')
    const rows = modelRows()
    act(() => { directory.update((snapshot) => { snapshot.pending = { provider: 'deepseek-official', model: 'model-3' } }) })
    expect(search.readOnly).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    fireEvent.mouseMove(rows[3]!)
    expect(search.getAttribute('aria-activedescendant')).toBe(rows[0]!.id)
    expect(fireEvent.keyDown(search, { key: 'Enter' })).toBe(false)
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /^选择模型/ }).querySelector('[data-state="ongoing"]')).not.toBeNull()
  })

  it('focuses the row under the pointer when the catalog shows no search', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: modelGroups(4) })) })
    fireEvent.click(trigger())
    const row = screen.getByRole('menuitemradio', { name: 'Model 3' })
    fireEvent.mouseMove(row)
    expect(document.activeElement).toBe(row)
    expect(row.hasAttribute('data-highlighted')).toBe(true)
    expect(scrollIntoView.mock.instances.at(-1)).toBe(row)
  })
})

describe('ModelSelect presses', () => {
  it('anchors the body portal with CSS and closes only on truly-outside presses', () => {
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    onTestFinished(() => { measure.mockRestore() })
    const { container } = renderSelect({}, { portal: Portal })
    fireEvent.click(trigger())
    const panel = screen.getByRole('dialog')
    // Outside the composer subtree — column overflow clips cannot crop it.
    expect(container.contains(panel)).toBe(false)
    expect(document.body.contains(panel)).toBe(true)
    const anchor = trigger().style.getPropertyValue('--dsh-model-anchor')
    expect(anchor).toMatch(/^--dsh-model-/)
    expect(panel.style.getPropertyValue('--dsh-model-anchor')).toBe(anchor)
    expect(panel.style.left).toBe('')
    expect(panel.style.top).toBe('')
    expect(measure).not.toHaveBeenCalled()
    // Presses inside the trigger subtree or the portaled panel keep it open and focus where it is.
    expect(fireEvent.mouseDown(panel)).toBe(false)
    expect(fireEvent.mouseDown(trigger())).toBe(false)
    fireEvent.blur(trigger(), { relatedTarget: panel })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on an outside touch press that dispatches no mousedown', () => {
    renderSelect()
    fireEvent.click(trigger())
    fireEvent.pointerDown(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps focus and the panel open when non-focusable panel content is pressed', () => {
    renderSelect({ directory: createSnapshotStore(state({ groups: [
      ...modelGroups(4), { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
    ] })) })
    fireEvent.click(trigger())
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(document.querySelector<HTMLElement>('[data-menu-group-heading]')!)).toBe(false)
    expect(fireEvent.mouseDown(screen.getByRole('menu', { name: '模型' }))).toBe(false)
    expect(fireEvent.mouseDown(screen.getByText('推理等级'))).toBe(false)
    expect(fireEvent.mouseDown(screen.getByRole('menuitemradio', { name: 'Gemini Flash' }).firstElementChild!)).toBe(false)
    // Text inputs keep their default so the caret can still be placed.
    expect(fireEvent.mouseDown(screen.getByRole('searchbox'))).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('keeps presses and search acceptance working on a page of another window', () => {
    // A script-isolated plugin runs in its own window while its panel belongs to the page.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    onTestFinished(() => { frame.remove() })
    const page = frame.contentDocument!
    expect(page.defaultView!.Element).not.toBe(Element)
    // jsdom implements no scrolling; the page's elements need the same stub as this window's.
    Object.defineProperty(page.defaultView!.Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    const select = vi.fn<Props['select']>(accepted)
    render(<ModelSelect setRoute={noRoute} {...responsiveHooks({ portal: createDocumentPortal(page) })} renderSlot={renderLabel}
      locked={false} available
      directory={createSnapshotStore(state({ groups: [
        ...modelGroups(4), { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
      ] }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t}
    />, { container: page.body.appendChild(page.createElement('div')) })
    const view = within(page.body)
    fireEvent.click(view.getByRole('button', { name: /选择模型/ }))
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(page.querySelector<HTMLElement>('[data-menu-group-heading]')!)).toBe(false)
    const search = view.getByRole('searchbox')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-2' })
  })

  it('closes when focus leaves the panel', () => {
    renderSelect()
    render(<button type="button">Outside</button>)
    fireEvent.click(trigger())
    const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
    fireEvent.blur(row, { relatedTarget: trigger() })
    expect(screen.getByRole('dialog')).toBeTruthy()
    act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger())
    fireEvent.blur(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { relatedTarget: null })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('observes the provider headings inside the model list while the panel is open', () => {
    const observed: { root: Element | Document | null | undefined; targets: Element[]; disconnected: boolean }[] = []
    vi.stubGlobal('IntersectionObserver', class {
      readonly record: (typeof observed)[number]
      constructor(_callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = { root: options?.root, targets: [], disconnected: false }
        observed.push(this.record)
      }
      observe(target: Element): void { this.record.targets.push(target) }
      disconnect(): void { this.record.disconnected = true }
    })
    vi.stubGlobal('ResizeObserver', class {
      observe(): void {}
      disconnect(): void {}
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    renderSelect({ directory: createSnapshotStore(state({ groups: [
      ...twoModels(), { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
    ] })) })
    fireEvent.click(trigger())
    const list = screen.getByRole('menu', { name: '模型' })
    expect(observed.length).toBeGreaterThan(0)
    expect(observed.every(record => record.root === list)).toBe(true)
    expect(observed[0]!.targets).toEqual([...list.querySelectorAll('[data-menu-group-start]')])
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(observed.every(record => record.disconnected)).toBe(true)
  })
})

it('hides the inherited effort until a listed model is selected', async () => {
  renderSelect({ directory: createSnapshotStore<ModelDirectoryState>(state({ current: null, routable: false, retainedEffort: 'High' })) })
  const button = screen.getByRole('button', { name: '请选择模型' })
  expect(button.hasAttribute('disabled')).toBe(false)
  await expect(`${button.textContent}\n`).toMatchFileSnapshot('./expected/unselected-model.txt')
  expect(button.textContent).not.toContain('High')
  fireEvent.click(button)
  expect(screen.queryByRole('radiogroup')).toBeNull()
  expect(screen.queryByRole('searchbox')).toBeNull()
  const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
  expect(document.activeElement).toBe(row)
  fireEvent.keyDown(row, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(button)
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
})

it('places account and official models before third-party models', async () => {
  const groups = ['custom', 'deepseek-official', 'deepseek-account', 'another'].map(id => ({
    id, name: id, models: [1, 2].map(index => ({ id: `${id}-${index}`, name: `${id}-${index}` })),
  }))
  renderSelect({ directory: createSnapshotStore<ModelDirectoryState>(state({ current: null, groups })) })
  fireEvent.click(screen.getByRole('button', { name: '请选择模型' }))
  const names = rowLabels()
  expect(names).toEqual([
    'deepseek-account-1', 'deepseek-account-2', 'deepseek-official-1', 'deepseek-official-2',
    'custom-1', 'custom-2', 'another-1', 'another-2',
  ])
  expect(groups.map(group => group.id)).toEqual(['custom', 'deepseek-official', 'deepseek-account', 'another'])
  await expect(`${names.join('\n')}\n`).toMatchFileSnapshot('./expected/account-first.txt')
})

it.each([en, zh])('localizes the account group while preserving external names', (copy) => {
  const groups = ['deepseek-account', 'custom'].map(id => ({
    id, name: id === 'deepseek-account' ? 'DeepSeek Account' : 'My Gateway',
    models: [{ id: 'model', name: 'Model' }],
  }))
  renderSelect({
    directory: createSnapshotStore(state({ current: null, groups })),
    t: key => key in copy ? copy[key as keyof typeof copy] : key,
  })
  fireEvent.click(screen.getByRole('button', { name: copy['trigger.selectAria'] }))
  expect(screen.getByRole('group', { name: copy['provider.account'] })).toBeTruthy()
  expect(screen.getByRole('group', { name: 'My Gateway' })).toBeTruthy()
})

it('dismisses contributed options with focus on the trigger before opening another overlay', () => {
  const renderSlot = vi.fn((_name: string, _owner: object) => null)
  renderSelect({ renderSlot })
  fireEvent.click(trigger())
  const options = renderSlot.mock.calls.find(call => call[0] === 'conversation.input.model.options')
  if (options?.[0] !== 'conversation.input.model.options') throw new Error('Missing model options')
  act(() => {
    screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }).focus()
    ;(options[1] as OwnerOf<'conversation.input.model.options'>).dismiss()
    expect(document.activeElement).toBe(trigger())
  })
  expect(screen.queryByRole('dialog')).toBeNull()
})
