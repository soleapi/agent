// @vitest-environment jsdom
/** Entry action rows: the plugin center and Creator in the conversation and right-sidebar menus, and Creator in the left sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { useState } from 'react'
import { makeTranslate, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarActionRowProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { EntryMenuContent } from '../src/client/EntryMenuContent.tsx'
import { en } from '../src/client/locales.ts'
import { apply, inject } from '../src/client/index.ts'

type MenuSeats = 'conversation.session.header.views.actions' | 'sidebar.right.tab.guide.actions'
const MENU_SEATS = ['conversation.session.header.views.actions', 'sidebar.right.tab.guide.actions'] as const
const runtimes = new Set<SlotTestRuntime>()
afterEach(async () => {
  try { for (const runtime of runtimes) await runtime.dispose() }
  finally { runtimes.clear(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() }
})

type ContentProps = ComponentProps<typeof EntryMenuContent>
const unused = (): never => { throw new Error('The menu rows read no framework hooks') }

function content(overrides: Partial<ContentProps> = {}) {
  const callbacks = {
    onOpen: vi.fn<ContentProps['onOpen']>(), onPinnedChange: vi.fn<ContentProps['onPinnedChange']>(),
    onDismiss: vi.fn<ContentProps['onDismiss']>(), browsePlugins: vi.fn<ContentProps['browsePlugins']>(),
    createPlugin: vi.fn<ContentProps['createPlugin']>(),
  }
  const props = {
    entries: [{ id: 'notes', label: 'Notes', pinned: true }, { id: 'tasks', label: 'Tasks', pinned: false }],
    region: 'conversation', t: makeTranslate(en),
    usePluginNavigation: <T,>(select: (present: boolean) => T): T => select(true),
    usePanelInfo: unused, useSessions: unused, useSessionStatus: unused, useSessionRetainInfo: unused,
    useResource: unused, useWorkspaces: unused,
    ...callbacks,
    ...overrides,
  } as ContentProps
  const view = render(<div role="menu"><EntryMenuContent {...props} /></div>)
  return { view, props, ...callbacks }
}

describe('More menu rows', () => {
  it.each(['rightbar'] as const)('shows only discovery and creation in %s regardless of entries', (region) => {
    const b = content({ region, entries: [
      { id: 'notes', label: 'Notes', pinned: true, active: true },
      { id: 'tasks', label: 'Tasks', pinned: false },
    ] })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Plugin center', 'Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Plugin center' }))
    expect(b.browsePlugins).toHaveBeenCalledExactlyOnceWith()
    expect(b.onDismiss.mock.invocationCallOrder[0]).toBeLessThan(b.browsePlugins.mock.invocationCallOrder[0]!)
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.createPlugin).toHaveBeenCalledExactlyOnceWith()
    expect(b.onDismiss.mock.invocationCallOrder[1]).toBeLessThan(b.createPlugin.mock.invocationCallOrder[0]!)
    expect(b.onOpen).not.toHaveBeenCalled()
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })

  it.each([true, false])('opens folded Views and marks the active View with plugin navigation present=%s', (browsable) => {
    const b = content({ region: 'conversation',
      usePluginNavigation: select => select(browsable),
      entries: [
        { id: 'notes', label: 'Notes', pinned: true, active: true },
        { id: 'tasks', label: 'Tasks', pinned: true, active: false },
      ],
    })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent))
      .toEqual(['Notes', 'Tasks', ...(browsable ? ['Plugin center'] : []), 'Create your plugin'])
    const currentRow = b.view.getByRole('menuitem', { name: 'Notes' })
    expect(currentRow.getAttribute('aria-current')).toBe('page')
    expect(currentRow.querySelector('svg')?.previousElementSibling?.textContent).toBe('Notes')
    expect(b.view.getByRole('menuitem', { name: 'Tasks' }).hasAttribute('aria-current')).toBe(false)
    expect(b.view.getAllByRole('separator')).toHaveLength(1)
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Tasks' }))
    expect(b.onOpen).toHaveBeenCalledExactlyOnceWith('tasks')
    expect(b.onDismiss.mock.invocationCallOrder[0]).toBeLessThan(b.onOpen.mock.invocationCallOrder[0]!)
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })

  it.each([true, false])('keeps actions unseparated for an empty roster with plugin navigation present=%s', (browsable) => {
    const b = content({ region: 'conversation', entries: [], usePluginNavigation: select => select(browsable) })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent))
      .toEqual([...(browsable ? ['Plugin center'] : []), 'Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
  })

  it.each(['conversation', 'rightbar'] as const)('keeps only creation in %s without plugin navigation', (region) => {
    const b = content({ region, entries: [], usePluginNavigation: select => select(false) })
    expect(b.view.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Create your plugin'])
    expect(b.view.queryByRole('separator')).toBeNull()
    fireEvent.click(b.view.getByRole('menuitem', { name: 'Create your plugin' }))
    expect(b.createPlugin).toHaveBeenCalledExactlyOnceWith()
    expect(b.onOpen).not.toHaveBeenCalled()
    expect(b.onPinnedChange).not.toHaveBeenCalled()
  })
})

function SidebarActionRow({ label, renderIcon, onSelect }: SidebarActionRowProps) {
  return <button type="button" onClick={onSelect}>{renderIcon(16)}{label}</button>
}

function Frame({ renderSlot }: PropsRenderSlots<MenuSeats | 'sidebar.panellist.actions'>) {
  const [opened, setOpened] = useState('')
  return <>
    <nav aria-label="sidebar.panellist.actions">
      {renderSlot('sidebar.panellist.actions', { wide: true, ActionRow: SidebarActionRow })}
    </nav>
    {MENU_SEATS.map(seat => <div key={seat} role="menu" aria-label={seat}>
      {renderSlot(seat, {
        entries: [],
        onOpen: (id) => { setOpened(`${seat}:${id}`) },
        onPinnedChange: () => {},
        onDismiss: () => {},
      })}
    </div>)}
    <output data-testid="opened">{opened}</output>
  </>
}

async function bench(
  language: 'en' | 'zh' = 'en',
  { navigation = true }: { navigation?: boolean } = {},
) {
  const runtime = await SlotTestRuntime.create()
  runtimes.add(runtime)
  const openCenter = vi.fn(), startSession = vi.fn()
  await runtime.mount({
    inject: ['slots'],
    apply(ctx: Context) {
      const locale = new LocaleRuntime(ctx)
      locale.setLocale(language)
      ctx.provide('locale', locale)
      ctx.slots.installLocale(locale)
      if (navigation) ctx.provide('pluginNavigation', { openCenter } as never)
      ctx.provide('uiWorkspace', { startSession } as never)
    },
  })
  await runtime.root.declare({
    'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
    'conversation.session.header.views.actions': { kind: 'list', scope: 'root' },
    'sidebar.right.tab.guide.actions': { kind: 'list', scope: 'root' },
  }, Frame)
  const plugin = await runtime.mount({ inject: [...inject], apply })
  const view = runtime.renderRoot()
  return { runtime, openCenter, startSession, plugin, view }
}

describe('entry action registrations', () => {
  it('shows the plugin center only while the Plugins page navigation is present', async () => {
    const b = await bench('en', { navigation: false })
    const menu = () => within(b.view.getByRole('menu', { name: 'sidebar.right.tab.guide.actions' }))
    expect(menu().queryByRole('menuitem', { name: 'Plugin center' })).toBeNull()
    expect(menu().getByRole('menuitem', { name: 'Create your plugin' })).toBeTruthy()
    const injected = b.runtime.slots.entries('sidebar.right.tab.guide.actions')[0]!.inject!() as { browsePlugins: () => void }
    expect(() => { injected.browsePlugins() }).not.toThrow()

    const navigation = await b.runtime.mount({
      inject: [],
      apply(ctx: Context) { ctx.provide('pluginNavigation', { openCenter: b.openCenter } as never) },
    })
    await act(async () => { await Promise.resolve() })
    fireEvent.click(menu().getByRole('menuitem', { name: 'Plugin center' }))
    expect(b.openCenter).toHaveBeenCalledExactlyOnceWith()

    await navigation.dispose()
    await act(async () => { await Promise.resolve() })
    expect(menu().queryByRole('menuitem', { name: 'Plugin center' })).toBeNull()
  })

  it('registers the sidebar Creator row and one menu row set per region, and removes all of them when the plugin unloads', async () => {
    const b = await bench()
    const sidebar = () => within(b.view.getByRole('navigation', { name: 'sidebar.panellist.actions' }))
    expect(sidebar().getAllByRole('button').map(row => row.textContent)).toEqual(['Create your plugin'])
    for (const seat of MENU_SEATS) {
      expect(b.runtime.slots.entries(seat).map(entry => entry.options.id)).toEqual(['entry-customization'])
      expect(within(b.view.getByRole('menu', { name: seat })).getAllByRole('menuitem').map(row => row.textContent))
        .toEqual(['Plugin center', 'Create your plugin'])
    }
    await b.plugin.dispose()
    expect(sidebar().queryByRole('button')).toBeNull()
    for (const seat of MENU_SEATS) {
      expect(b.runtime.slots.entries(seat)).toEqual([])
      expect(within(b.view.getByRole('menu', { name: seat })).queryByRole('menuitem')).toBeNull()
    }
  })

  it.each([
    ['en', 'sidebar.panellist.actions', 'Create a DSH plugin with a left sidebar entry.'],
    ['en', 'conversation.session.header.views.actions', 'Create a DSH conversation view plugin.'],
    ['en', 'sidebar.right.tab.guide.actions', 'Create a DSH plugin with a right sidebar entry.'],
    ['zh', 'sidebar.panellist.actions', '创建一个带左侧栏入口的 DSH 插件。'],
    ['zh', 'conversation.session.header.views.actions', '创建一个 DSH 会话视图插件。'],
    ['zh', 'sidebar.right.tab.guide.actions', '创建一个带右侧栏入口的 DSH 插件。'],
  ] as const)('starts an unsent %s Creator draft from %s', async (language, seat, prompt) => {
    const b = await bench(language)
    const name = language === 'zh' ? '创建你的插件' : 'Create your plugin'
    fireEvent.click(seat === 'sidebar.panellist.actions'
      ? within(b.view.getByRole('navigation', { name: seat })).getByRole('button', { name })
      : within(b.view.getByRole('menu', { name: seat })).getByRole('menuitem', { name }))
    expect(b.startSession).toHaveBeenCalledExactlyOnceWith(undefined, {
      agentPreset: 'cordis', prompt, whenDraftExists: 'append',
    })
  })
})
