// @vitest-environment jsdom
/** The artifact tab type, its body and title, the tool cards, and the library page follow Client plugin disposal. */
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { makeTranslate, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { expect, it, vi } from 'vitest'
import { ArtifactTab, ArtifactTabTitle, type ArtifactTabInjected } from '../src/client/ArtifactTab.tsx'
import { ArtifactToolCard, type ArtifactToolCardInjected, type ArtifactToolCardProps } from '../src/client/ArtifactToolCard.tsx'
import { en } from '../src/client/locales.ts'
import { themeSource } from './view-fixture.client.ts'
import { apply, inject } from '../src/client/index.ts'
import { LibraryIcon } from '../src/client/LibraryIcon.tsx'
import { LibraryPage, type LibraryInjected } from '../src/client/LibraryPage.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import type { ArtifactId, ArtifactRecord } from '@deepseek-ai/dsh-artifacts/types'
import { LiveBuilds } from '../src/client/build/live.ts'
import { artifactAddress, callAddress } from '../src/client/address.ts'
import { LIBRARY_PANEL } from '../src/client/mount.ts'
import { Config, apply as hostApply } from '../src/index.ts'

const disposeLibrary = vi.fn(async () => {})
// The listing of the plugin loaded last.
let library = createSnapshotStore<LibrarySnapshot>({ artifacts: [], connected: true })

vi.mock('../src/client/library-source.ts', async original => ({
  ...await original<object>(),
  observeLibrary: () => {
    library = createSnapshotStore<LibrarySnapshot>({ artifacts: [], connected: true })
    return { state: library, dispose: disposeLibrary }
  },
}))

type Outcome = { ok: true; value: unknown } | { ok: false; error: { message: string } }

async function fixture() {
  const ctx = new Context()
  // A Service root lets `ctx.remote.artifacts` resolve the provided `remote.artifacts` namespace.
  const status: ((sessionId: string, running: boolean) => void)[] = []
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    $on(_event: 'api-session/status', listener: (sessionId: string, running: boolean) => void): () => void {
      status.push(listener)
      return () => { status.splice(status.indexOf(listener), 1) }
    }
  }
  new Remote()
  const ok = (value: unknown) => vi.fn(async (..._args: unknown[]): Promise<Outcome> => ({ ok: true, value }))
  const remote = {
    snapshot: ok({ files: [] }), versions: ok([]), storage: ok({ k: 'v' }), writeStorage: ok(1), pin: ok({}), delete: ok(undefined),
    comments: ok([]), addComment: ok({ id: 'c_1' }), resolveComments: ok([]), reportProblems: ok(undefined), publish: ok({ version: 2 }),
    restore: ok({ version: 3 }), ask: ok('answer'), layout: ok([]), arrangeBoards: ok([{ board: 'b', x: 1, y: 2 }]),
    boardDefaults: ok({ width: 1280, height: 800, gap: 80 }),
  }
  ctx.provide('remote.artifacts', remote)
  const unregister = vi.fn()
  const register = vi.fn((_definition: { readonly canOpen: (address: string) => boolean; readonly title: () => string }) => unregister)
  ctx.provide('sidebarRightTabs', { register } as never)
  const openResource = vi.fn()
  const openTabs = createSnapshotStore<readonly { sessionId: string; tabId: string; kind: string; contentId: string }[]>([])
  const mounted = createSnapshotStore<string | undefined>('s')
  ctx.provide('sidebarRight', { openResource, openTabs, mounted } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  // The plugin waits for the theme service, whose owner publishes the `useTheme` prop its components read.
  ctx.provide('theme', {} as never)
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'tool.call.toolview': { kind: 'keyed', scope: 'root' },
    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'root' },
    'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  return { ctx, remote, register, unregister, openResource, openTabs, mounted, status }
}

function entry(ctx: Context, slot: string, component: object) {
  return ctx.slots.entries(slot as 'main').find(item => item.component === component)
}

it('registers every contribution and withdraws them on disposal', async () => {
  hostApply(new Context(), Config({}))
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin(
      { inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }),
    )
    await fiber
    expect(entry(b.ctx, 'main', LibraryPage)).toMatchObject({ options: { key: LIBRARY_PANEL }, locale: 'artifacts' })
    const icon = entry(b.ctx, 'sidebar.panellist', LibraryIcon)
    expect(icon).toMatchObject({ options: { id: LIBRARY_PANEL, order: 35 }, locale: 'artifacts' })
    expect(resolveSlotLabel(icon?.options.label)).toBe('Artifacts')
    expect(b.ctx.slots.entries('tool.call.toolview').filter(item => item.component === ArtifactToolCard).map(item => item.options.key).sort())
      .toEqual(['artifact_create', 'artifact_edit'])
    expect(entry(b.ctx, 'sidebar.right.pane.tab', ArtifactTab)).toBeDefined()
    expect(entry(b.ctx, 'sidebar.right.pane.tab.title', ArtifactTabTitle)).toBeDefined()
    expect(b.register).toHaveBeenCalledWith(expect.objectContaining({ kind: 'artifact', patterns: ['dsh-resource://artifact/**'], keepMounted: true }))
    const definition = b.register.mock.calls[0]![0]
    expect(definition.canOpen('dsh-resource://artifact/art_k1_0123abcd')).toBe(true)
    expect(definition.canOpen('dsh-resource://artifact/nope')).toBe(false)
    expect(definition.canOpen('dsh-resource://artifact/call/call_1')).toBe(true)
    expect(definition.title()).toBe('Artifact')
    await fiber.dispose()
    expect(entry(b.ctx, 'main', LibraryPage)).toBeUndefined()
    expect(entry(b.ctx, 'sidebar.panellist', LibraryIcon)).toBeUndefined()
    expect(entry(b.ctx, 'tool.call.toolview', ArtifactToolCard)).toBeUndefined()
    expect(entry(b.ctx, 'sidebar.right.pane.tab', ArtifactTab)).toBeUndefined()
    expect(b.unregister).toHaveBeenCalled()
    expect(disposeLibrary).toHaveBeenCalled()
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('opens artifacts beside the conversation, unwraps Remote results, and reports action outcomes', async () => {
  const b = await fixture()
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  try {
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const card: Partial<ArtifactToolCardInjected> | undefined = entry(b.ctx, 'tool.call.toolview', ArtifactToolCard)?.inject?.()
    card!.open!('art_k1_0123abcd')
    expect(b.openResource).toHaveBeenCalledWith('dsh-resource://artifact/art_k1_0123abcd')
    // A running creation opens its canvas, which then shows the artifact it published.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
    const builds = card!.builds!
    const text = { toolName: 'artifact_create', title: 'T', artifact: undefined, written: new Map([['index.html', '<h1>']]), writing: 'index.html', boards: [], filesEnded: false, edits: false }
    builds.report({ callId: 'call_1', sessionId: 's', phase: 'running', written: false, text })
    expect(b.openResource).toHaveBeenLastCalledWith('dsh-resource://artifact/call/call_1', {})
    await vi.waitFor(() => { expect(builds.boardDefaults()).toEqual({ width: 1280, height: 800, gap: 80 }) })
    builds.streamBoard(builds.call('call_1')!, { id: 'main', name: 'T', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0, text: '<h1>', scriptBuilt: false }, true)
    expect(builds.settings().unitLimit).toBeGreaterThan(0)
    builds.report({ callId: 'call_1', sessionId: 's', phase: 'published', written: true, text, published: { id: 'art_k1_0123abcd', version: 1 } })
    card!.open!('art_k1_0123abcd')
    expect(b.openResource).toHaveBeenLastCalledWith('dsh-resource://artifact/call/call_1')
    vi.unstubAllGlobals()
    const tabInjected: Partial<ArtifactTabInjected> | undefined = entry(b.ctx, 'sidebar.right.pane.tab', ArtifactTab)?.inject?.()
    const data = tabInjected!.data!
    await expect(data.storage('a')).resolves.toEqual({ k: 'v' })
    await expect(data.versions('a')).resolves.toEqual([])
    await data.snapshot('a', 2)
    expect(b.remote.snapshot).toHaveBeenCalledWith('a', 2)
    b.remote.storage.mockResolvedValueOnce({ ok: false, error: { message: 'gone' } })
    await expect(data.storage('a')).rejects.toThrow('gone')
    data.openLink('https://example.com/')
    data.openLink('javascript:alert(1)')
    expect(opened.mock.calls).toEqual([['https://example.com/', '_blank', 'noopener,noreferrer']])
    expect(entry(b.ctx, 'sidebar.right.pane.tab.title', ArtifactTabTitle)!.inject!()).toEqual({ hooks: expect.objectContaining({ library: expect.anything() as object }) as object, data: expect.anything() as object, builds: expect.any(LiveBuilds) as object })
    const channel = { port: undefined as MessagePort | undefined }
    const target = { postMessage: (_message: object, _origin: string, transfer: MessagePort[]) => { channel.port = transfer[0] } }
    const link = data.hub.connect('a', target as Pick<Window, 'postMessage'> as Window, 'n', { mode: 'interactive', handlers: { onDiagnostic: vi.fn(), onOpenLink: vi.fn(), onAsk: vi.fn(), onPageSize: vi.fn(), onInput: vi.fn() } })
    channel.port!.postMessage({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'v' }] })
    await vi.waitFor(() => { expect(b.remote.writeStorage).toHaveBeenCalledWith('a', [{ key: 'k', value: 'v' }]) })
    link.disconnect()
    channel.port!.close()
    await expect(data.comments('a')).resolves.toEqual([])
    const anchor = { x: 1, y: 2 }
    await data.addComment('a', { version: 1, board: 'b', text: 'x', anchor })
    expect(b.remote.addComment).toHaveBeenCalledWith('a', { version: 1, board: 'b', text: 'x', anchor })
    await data.resolveComments('a', ['c_1'], true)
    expect(b.remote.resolveComments).toHaveBeenCalledWith('a', ['c_1'], true)
    await expect(data.layout('a')).resolves.toEqual([])
    await expect(data.arrangeBoards('a', [{ board: 'b', x: 1, y: 2 }])).resolves.toEqual([{ board: 'b', x: 1, y: 2 }])
    expect(b.remote.arrangeBoards).toHaveBeenCalledWith('a', [{ board: 'b', x: 1, y: 2 }])
    await expect(data.publish('a', 1, { note: 'n' })).resolves.toEqual({ version: 2 })
    await expect(data.restore('a', 1, 2)).resolves.toEqual({ version: 3 })
    await expect(data.ask('a', 'hi')).resolves.toBe('answer')
    data.reportProblems('a', 1, 'b', [{ level: 'error', message: 'm' }])
    b.remote.reportProblems.mockRejectedValueOnce(new Error('carrier lost'))
    data.reportProblems('a', 1, 'b', [])
    await vi.waitFor(() => { expect(b.remote.reportProblems).toHaveBeenCalledTimes(2) })
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const revoke = vi.fn()
      URL.createObjectURL = vi.fn(() => 'blob:zip')
      URL.revokeObjectURL = revoke
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe('a.zip')
        expect(this.href).toBe('blob:zip')
      })
      data.download('a.zip', new Blob(['z']))
      expect(click).toHaveBeenCalled()
      expect(revoke).not.toHaveBeenCalled()
      vi.advanceTimersByTime(60_000)
      expect(revoke).toHaveBeenCalledWith('blob:zip')
      click.mockRestore()
    } finally {
      vi.useRealTimers()
    }
    const page: Partial<LibraryInjected> | undefined = entry(b.ctx, 'main', LibraryPage)?.inject?.()
    expect(page!.hooks!.thumbnailLoads.getSnapshot()).toBe(2)
    expect(page!.hooks!.liveThumbnails.getSnapshot()).toBe(6)
    expect(page!.openSession).toBeUndefined()
    expect(page!.startChat).toBeUndefined()
    await expect(page!.pin!('a', true)).resolves.toBe(true)
    await expect(page!.remove!('a')).resolves.toBe(true)
    b.remote.pin.mockRejectedValueOnce(new Error('carrier lost'))
    b.remote.delete.mockRejectedValueOnce(new Error('carrier lost'))
    await expect(page!.pin!('a', true)).resolves.toBe(false)
    await expect(page!.remove!('a')).resolves.toBe(false)
    const openSession = vi.fn()
    const startSession = vi.fn()
    b.ctx.provide('uiWorkspace', { openSession, startSession } as never)
    const withNavigation: Partial<LibraryInjected> | undefined = entry(b.ctx, 'main', LibraryPage)?.inject?.()
    withNavigation!.openSession!('session-1')
    expect(openSession).toHaveBeenCalledWith('session-1')
    withNavigation!.startChat!('Keep going')
    expect(startSession).toHaveBeenCalledWith(undefined, { prompt: 'Keep going', whenDraftExists: 'append' })
  } finally {
    opened.mockRestore()
    await b.ctx.fiber.dispose()
  }
})

it('shows a creation and every later edit of its artifact, in this turn or a later one, in one tab', async () => {
  const b = await fixture()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const card: Partial<ArtifactToolCardInjected> | undefined = entry(b.ctx, 'tool.call.toolview', ArtifactToolCard)?.inject?.()
    const builds = card!.builds!
    const id = 'art_k1_0123abcd'
    const text = (toolName: string, artifact?: string) => ({
      toolName, title: 'T', artifact, written: new Map([['index.html', '<h1>']]), writing: 'index.html', boards: [], filesEnded: true, edits: false,
    })
    // The sidebar keeps the tab each open settles on.
    b.openResource.mockImplementation((address: string, options: { replaceTab?: string } = {}) => {
      const tabs = b.openTabs.getSnapshot().filter(tab => tab.tabId !== options.replaceTab)
      if (!tabs.some(tab => tab.contentId === address)) tabs.push({ sessionId: 's', tabId: `t${String(b.openResource.mock.calls.length)}`, kind: 'artifact', contentId: address })
      b.openTabs.set(tabs)
    })
    const run = (callId: string, toolName: string, artifact?: string): void => {
      builds.report({ callId, sessionId: 's', phase: 'running', written: true, text: text(toolName, artifact) })
      builds.report({ callId, sessionId: 's', phase: 'published', written: true, text: text(toolName, artifact), published: { id, version: 1 } })
      card!.open!(id)
    }
    run('create', 'artifact_create')
    run('edit_1', 'artifact_edit', id)
    run('edit_2', 'artifact_edit', id)
    // The turn ends; an edit in the next turn shows in the same tab.
    for (const listener of b.status) listener('s', false)
    expect(builds.call('edit_2')!.turnOver).toBe(true)
    expect(builds.call('create')!.turnOver).toBe(true)
    for (const listener of b.status) listener('other', false)
    for (const listener of b.status) listener('s', true)
    run('edit_3', 'artifact_edit', id)
    expect(new Set(b.openResource.mock.calls.map(([address]) => String(address)))).toEqual(new Set([callAddress('create')]))
    expect(b.openTabs.getSnapshot()).toHaveLength(1)
    // A tab the user opened at the artifact's own address takes the artifact's next calls.
    b.openTabs.set([{ sessionId: 's', tabId: 'odd', kind: 'artifact', contentId: 'elsewhere' }, { sessionId: 's', tabId: 'mine', kind: 'artifact', contentId: artifactAddress(id) }])
    builds.report({ callId: 'edit_4', sessionId: 's', phase: 'running', written: false, text: text('artifact_edit', id) })
    expect(b.openResource).toHaveBeenLastCalledWith(artifactAddress(id))
    // With the tab closed, an edit opens nothing; opening the artifact from its card opens one tab.
    b.openTabs.set([])
    const opens = b.openResource.mock.calls.length
    builds.report({ callId: 'edit_5', sessionId: 's', phase: 'running', written: false, text: text('artifact_edit', id) })
    expect(b.openResource).toHaveBeenCalledTimes(opens)
    card!.open!(id)
    expect(b.openResource).toHaveBeenLastCalledWith(callAddress('create'))
    // A creation retried after a failed one takes its canvas.
    b.openTabs.set([{ sessionId: 's', tabId: 'failed', kind: 'artifact', contentId: callAddress('broken') }, { sessionId: 'other', tabId: 'x', kind: 'artifact', contentId: callAddress('x') }])
    builds.report({ callId: 'broken', sessionId: 's', phase: 'running', written: false, text: text('artifact_create') })
    builds.report({ callId: 'broken', sessionId: 's', phase: 'failed', written: false, text: text('artifact_create') })
    builds.report({ callId: 'retry', sessionId: 's', phase: 'running', written: false, text: text('artifact_create') })
    expect(b.openResource).toHaveBeenLastCalledWith(callAddress('retry'), { replaceTab: 'failed' })
    // A creation of a retried model request takes the canvas of the call the broken request left, whose card unmounted.
    b.openTabs.set([{ sessionId: 's', tabId: 'cut', kind: 'artifact', contentId: callAddress('cut') }])
    const unwatch = builds.watch('cut')
    builds.report({ callId: 'cut', sessionId: 's', turn: 5, phase: 'running', written: false, text: text('artifact_create') })
    unwatch()
    builds.report({ callId: 'again', sessionId: 's', turn: 5, phase: 'running', written: false, text: text('artifact_create') })
    expect(b.openResource).toHaveBeenLastCalledWith(callAddress('again'), { replaceTab: 'cut' })
    expect(builds.call('cut')).toBeUndefined()
    expect(b.openTabs.getSnapshot().map(tab => tab.contentId)).toEqual([callAddress('again')])
  } finally {
    vi.unstubAllGlobals()
    await b.ctx.fiber.dispose()
  }
})

it('shows a call that runs across a reload in the canvas tab restored for its artifact, opening no second tab', async () => {
  const b = await fixture()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const injected: Partial<ArtifactToolCardInjected> = entry(b.ctx, 'tool.call.toolview', ArtifactToolCard)!.inject!()
    const id = 'art_k1_0123abcd'
    // The sidebar keeps the tab each open settles on.
    b.openResource.mockImplementation((address: string) => {
      const tabs = b.openTabs.getSnapshot()
      if (!tabs.some(tab => tab.contentId === address)) b.openTabs.set([...tabs, { sessionId: 's', tabId: `t${String(tabs.length)}`, kind: 'artifact', contentId: address }])
    })
    // The page reloaded: the sidebar restored the canvas the artifact's creation opened, a call this Client no longer knows.
    const restored = { sessionId: 's', tabId: 'restored', kind: 'artifact', contentId: callAddress('create') }
    b.openTabs.set([restored])
    b.remote.versions.mockResolvedValue({ ok: true, value: [
      { version: 1, author: { kind: 'agent', sessionId: 's', callId: 'create' }, createdAt: 1 },
      { version: 4, author: { kind: 'agent', sessionId: 's', callId: 'edit_4' }, createdAt: 4 },
    ] })
    // The transcript shows the edit still being written; its card reports it, naming the artifact.
    const args = new PartialArguments()
    args.append(`{"id":"${id}","base_version":4,"edits":[{"path":"index.html","old_text":"Hero","new_text":"Hero!"}`)
    const card = (stage: object) => createElement(ArtifactToolCard, {
      t: makeTranslate(en), useTheme: themeSource('light'), ...injected, toolName: 'artifact_edit', callId: 'edit_5', sessionId: 's', ...stage,
    } as Partial<ArtifactToolCardProps> as ArtifactToolCardProps)
    const shown = render(card({ phase: 'preparing', block: { seq: 1, args, turn: 3 } }))
    await vi.waitFor(() => { expect(b.openResource).toHaveBeenCalledTimes(1) })
    expect(b.openResource).toHaveBeenLastCalledWith(callAddress('create'))
    // The edit publishes; the card opens its artifact once, in the restored tab.
    const meta = { id, version: 5, title: 'Quillmoor', boards: [{ id: 'desktop', name: 'Desktop', kind: 'html' }], turn: 3 }
    shown.rerender(card({ phase: 'result', block: { seq: 2, isError: false, content: [], meta } }))
    await vi.waitFor(() => { expect(b.openResource).toHaveBeenCalledTimes(2) })
    expect(b.openResource).toHaveBeenLastCalledWith(callAddress('create'))
    expect(b.openTabs.getSnapshot()).toEqual([restored])
    // The artifact's history was read once for both.
    expect(b.remote.versions).toHaveBeenCalledTimes(1)
  } finally {
    cleanup()
    vi.unstubAllGlobals()
    await b.ctx.fiber.dispose()
  }
})

it('opens an artifact whose creator no restored canvas shows at its own address, reading an unreadable history again', async () => {
  const b = await fixture()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
  try {
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const card: Partial<ArtifactToolCardInjected> | undefined = entry(b.ctx, 'tool.call.toolview', ArtifactToolCard)?.inject?.()
    const id = 'art_k1_0123abcd'
    const restored = [{ sessionId: 's', tabId: 'restored', kind: 'artifact', contentId: callAddress('create') }]
    b.openTabs.set(restored)
    // A history that cannot be read finds no tab, so the artifact opens at its own address.
    b.remote.versions.mockResolvedValueOnce({ ok: false, error: { message: 'offline' } })
    card!.open!(id)
    await vi.waitFor(() => { expect(b.openResource).toHaveBeenCalledWith(artifactAddress(id)) })
    // The next search reads the history again; a first version the agent did not write names no canvas.
    b.remote.versions.mockResolvedValueOnce({ ok: true, value: [{ version: 1, author: { kind: 'user' }, createdAt: 1 }] })
    card!.open!(id)
    await vi.waitFor(() => { expect(b.openResource).toHaveBeenCalledTimes(2) })
    expect(b.openResource).toHaveBeenLastCalledWith(artifactAddress(id))
    expect(b.remote.versions).toHaveBeenCalledTimes(2)
    // A running edit of an artifact no tab shows opens nothing.
    const text = { toolName: 'artifact_edit', title: undefined, artifact: id, written: new Map(), writing: undefined, boards: [], filesEnded: false, edits: true }
    card!.builds!.report({ callId: 'edit_5', sessionId: 's', phase: 'running', written: false, text })
    await act(async () => {})
    expect(b.openResource).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
    await b.ctx.fiber.dispose()
  }
})

it('opens the tab of an artifact made while its session was off screen once the user arrives there, and not again once closed', async () => {
  const b = await fixture()
  try {
    const created = 'art_k1_0123abcd'
    const edited = 'art_k2_0123abcd'
    const hidden = 'art_k3_0123abcd'
    const late = 'art_k4_0123abcd'
    // The Host's reading record of `s`: turn 2 ended while the user was in another session.
    let reading = { sessionId: 's', readTurn: 1, completedTurn: 2, failed: false, manualUnread: false }
    b.ctx.provide('uiSession.sessionStatus', {
      readingReady: createSnapshotStore(true), readingOf: (sessionId: string) => sessionId === 's' ? reading : undefined,
    } as never)
    b.mounted.set('other')
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const record = (id: string): ArtifactRecord => ({
      id: id as ArtifactId, title: id, boards: 1, kinds: ['html'], head: 1, sessionId: 's', pinned: false, openComments: 0,
      createdAt: 1, updatedAt: 1, layoutRevision: 0,
    })
    const agent = (callId: string, turn: number) => ({ kind: 'agent', sessionId: 's', callId, turn })
    const histories = new Map<unknown, readonly object[]>([
      [created, [{ version: 1, author: agent('c_created', 2), createdAt: 10 }]],
      [edited, [{ version: 1, author: agent('c_edited', 1), createdAt: 1 }, { version: 2, author: agent('e_edited', 2), createdAt: 20 }]],
      [hidden, [{ version: 1, author: agent('c_hidden', 1), createdAt: 1 }, { version: 2, author: agent('e_hidden', 2), createdAt: 30 }]],
      [late, [{ version: 1, author: agent('c_late', 3), createdAt: 40 }]],
    ])
    let creatorRead: ((value: Outcome) => void) | undefined
    let lateReads = 0
    b.remote.versions.mockImplementation(async (id: unknown) => {
      if (id === late && ++lateReads === 2) return await new Promise<Outcome>((resolve) => { creatorRead = resolve })
      return { ok: true, value: histories.get(id) ?? [] }
    })
    library.set({ artifacts: [record(created), record(edited), record(hidden)], connected: true })
    // The sidebar keeps the tab each open settles on.
    b.openResource.mockImplementation((address: string) => {
      const tabs = b.openTabs.getSnapshot()
      if (!tabs.some(tab => tab.contentId === address)) b.openTabs.set([...tabs, { sessionId: 's', tabId: address, kind: 'artifact', contentId: address }])
    })
    b.openTabs.set([{ sessionId: 's', tabId: 'edited', kind: 'artifact', contentId: artifactAddress(edited) }])
    b.mounted.set('s')
    // The edited artifact shows in its tab, the hidden one opens none, and the created one opens selected.
    await vi.waitFor(() => { expect(b.openResource).toHaveBeenCalledTimes(2) })
    expect(b.openResource.mock.calls).toEqual([[artifactAddress(edited)], [artifactAddress(created)]])
    // The user closes the new tab, leaves, and comes back before the Host records the turn as seen.
    b.openTabs.set(b.openTabs.getSnapshot().filter(tab => tab.contentId !== artifactAddress(created)))
    b.mounted.set('other')
    b.mounted.set('s')
    await act(async () => {})
    expect(b.openResource).toHaveBeenCalledTimes(2)
    expect(b.remote.versions).toHaveBeenCalledTimes(3)
    // A later turn ends unseen; the user leaves while a canvas restored after a reload is searched for its artifact.
    b.mounted.set('other')
    reading = { ...reading, readTurn: 2, completedTurn: 3 }
    library.set({ artifacts: [record(created), record(edited), record(hidden), record(late)], connected: true })
    b.openTabs.set([...b.openTabs.getSnapshot(), { sessionId: 's', tabId: 'restored', kind: 'artifact', contentId: callAddress('gone') }])
    b.mounted.set('s')
    await vi.waitFor(() => { expect(creatorRead).toBeDefined() })
    b.mounted.set('other')
    creatorRead!({ ok: true, value: histories.get(late)! })
    await act(async () => {})
    expect(b.openResource).toHaveBeenCalledTimes(2)
  } finally {
    await b.ctx.fiber.dispose()
  }
})

it('hands comment requests to the conversation composer of the tab\'s session while one is present', async () => {
  const b = await fixture()
  try {
    await b.ctx.plugin({ inject: [...inject], apply }, syncedConfig({ thumbnailLoads: 2, liveThumbnails: 6, pageHeightLimit: 5000 }))
    const tab = (): Partial<ArtifactTabInjected> => entry(b.ctx, 'sidebar.right.pane.tab', ArtifactTab)?.inject?.() ?? {}
    expect(tab().discuss).toBeUndefined()
    const focus = vi.fn()
    const requestDraftInitialization = vi.fn((_binding: object, _request: object) => 'applied')
    const input = { requestDraftInitialization, for: vi.fn(() => ({ focus })) }
    b.ctx.provide('conversation', { input } as never)
    const { discuss } = tab()
    discuss!('s1' as never, 'Fix it')
    expect(requestDraftInitialization).not.toHaveBeenCalled()
    const binding = { ctx: b.ctx }
    const sessionBinding = vi.fn((_id: string) => binding)
    b.ctx.provide('sessions', { binding: sessionBinding } as never)
    discuss!('s1' as never, 'Fix it')
    expect(sessionBinding).toHaveBeenCalledWith('s1')
    expect(requestDraftInitialization).toHaveBeenCalledWith(binding, { prompt: 'Fix it', whenDraftExists: 'append' })
    expect(input.for).toHaveBeenCalledWith(b.ctx)
    expect(focus).toHaveBeenCalledTimes(1)
    requestDraftInitialization.mockReturnValueOnce('deferred')
    discuss!('s1' as never, 'Again')
    expect(focus).toHaveBeenCalledTimes(1)
  } finally {
    await b.ctx.fiber.dispose()
  }
})
