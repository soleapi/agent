// @vitest-environment jsdom
/** A view shows a live call: a creation's canvas before its artifact exists, and the replay of a published version. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ArtifactBoard, ArtifactSnapshot } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PaneId, SidebarRightTabActions, SidebarRightTabInfo, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ArtifactTab, ArtifactTabTitle, type ArtifactTabProps, type ArtifactTabTitleProps } from '../src/client/ArtifactTab.tsx'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import type { CallText } from '../src/client/build/draft.ts'
import { createBuildAnimation, LiveBuilds, type CallReport } from '../src/client/build/live.ts'
import type { BuildSession } from '../src/client/build/session.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import type { DraftFrameProps } from '../src/client/DraftFrame.tsx'
import type { FrameLink } from '../src/client/frame/bridge.ts'
import { en } from '../src/client/locales.ts'
import { fakeClock } from './build-fixture.client.ts'
import { fakeData, hello, ID, LIMIT, snapshot, t, themeSource } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))
const drafts = vi.hoisted(() => [] as DraftFrameProps[])
vi.mock('../src/client/DraftFrame.tsx', () => ({
  DraftFrame: (props: DraftFrameProps) => {
    drafts.push(props)
    return <div data-draft={props.board.id} />
  },
}))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
  window.matchMedia = (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) as MediaQueryList
})
afterEach(() => {
  cleanup()
  drafts.length = 0
})

const SCRIPTED = '<div id="root"></div><script>render()</script>'
const HOME: ArtifactBoard = { id: 'home', name: 'Home', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }

function text(fields: Partial<CallText> = {}): CallText {
  return {
    toolName: 'artifact_create', title: 'Site', artifact: undefined, written: new Map([['index.html', SCRIPTED]]),
    writing: 'index.html', boards: [], filesEnded: true, edits: false, ...fields,
  }
}

function report(callId: string, fields: Partial<CallReport> = {}): CallReport {
  return { callId, sessionId: 's', phase: 'running', written: false, text: text(), ...fields }
}

async function registry() {
  const time = fakeClock()
  const builds = new LiveBuilds({
    openCall: vi.fn(), settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(createSnapshotStore<unknown>(true)),
    defaults: async () => ({ width: 1280, height: 800, gap: 80 }), clock: time.clock, reducedMotion: () => false, palette: BUILD_PALETTE,
  })
  builds.boardDefaults()
  await vi.waitFor(() => { expect(builds.boardDefaults()).toBeDefined() })
  return { builds, ...time }
}

/** A version the given call wrote. */
function by(callId: string, version: number, files: Record<string, string>): ArtifactSnapshot {
  const base = snapshot(version, [HOME], files)
  return { ...base, version: { ...base.version, author: { kind: 'agent', sessionId: 's', callId } } }
}

/** Connect a board's frame, as its runtime does once it parses, and finish its load. */
async function connect(title: string): Promise<void> {
  const frame = await screen.findByTitle(title)
  act(() => { hello(frame); fireEvent.load(frame) })
}

describe('a creation before its artifact exists', () => {
  it('shows the drafts on a canvas of their own, then the published boards on the same canvas, replayed', async () => {
    const { builds } = await registry()
    builds.report(report('c', { text: text({ title: undefined }) }))
    const { data, connect: hubConnect } = fakeData({ 1: by('c', 1, { 'index.html': SCRIPTED }) })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={undefined} head={undefined} callId="c" builds={builds} data={data} t={t} />)
    expect(screen.getByText(en.buildCreating)).toBeTruthy()
    expect(document.querySelector('[data-draft="main"]')).not.toBeNull()
    expect(data.snapshot).not.toHaveBeenCalled()
    expect(data.comments).not.toHaveBeenCalled()
    // The call's canvas has the move and hand tools, the shortcut sheet, and a board menu that does nothing.
    fireEvent.click(screen.getByRole('button', { name: en.toolHand }))
    fireEvent.keyDown(document.querySelector('[data-board="main"]')!, { key: 'c' })
    fireEvent.keyDown(document.querySelector('[data-board="main"]')!, { key: 'v' })
    // A draft page that grows grows its board.
    act(() => { drafts.at(-1)!.onPageSize?.({ height: 2000, viewport: 800 }) })
    expect(document.querySelector<HTMLElement>('[data-board="main"]')!.style.height).toBe('2000px')
    fireEvent.contextMenu(document.querySelector('[data-board="main"]')!, { clientX: 100, clientY: 100 })
    fireEvent.click(screen.getByRole('menuitem', { name: en.menuShowFill }))
    for (const open of [
      () => { fireEvent.contextMenu(screen.getByRole('group', { name: en.canvasLabel }), { clientX: 990, clientY: 590 }) },
      () => { fireEvent.click(screen.getByRole('button', { name: /^Zoom/u })) },
    ]) {
      open()
      fireEvent.click(screen.getByRole('menuitem', { name: en.shortcutsTitle }))
      expect(screen.getByRole('dialog')).toBeTruthy()
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    }
    act(() => { builds.report(report('c', { phase: 'published', published: { id: ID, version: 1 } })) })
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} callId="c" builds={builds} data={data} t={t} />)
    await connect('Home')
    // The published page replays: its frame holds and reports its units to the replay session.
    const handle = hubConnect.mock.calls.at(-1)![4]
    expect(handle).toBeDefined()
    expect(builds.call('c')!.replay).toBeDefined()
    expect(builds.call('c')!.replayed).toBe(true)
  })

  it('plays a live edit\'s animation while its view still loads, at full zoom', async () => {
    const { builds, advance } = await registry()
    const { data } = fakeData({ 1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }) })
    vi.mocked(data.snapshot).mockImplementation(() => new Promise(() => {}))
    builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: ID, written: new Map([['index.html', '<h1>Hello</h1>']]) }) }))
    render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    const call = builds.call('e')!
    const handle = builds.streamBoard(call, { ...HOME, text: '<h1>Hello</h1>', scriptBuilt: false }, false).handle
    act(() => {
      handle.onUnits({ units: [{ id: '0:h1', kind: 'heading', x: 0, y: 0, width: 400, height: 40, text: 5, digest: '00000000' }], removed: [] })
      advance(500)
    })
    expect(call.zoom()).toBe(1)
    expect(document.querySelector('[data-board]')).toBeNull()
  })

  it('shows only the loading status without a call to show', async () => {
    const { builds } = await registry()
    const { data } = fakeData({ 1: by('c', 1, { 'index.html': SCRIPTED }) })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={undefined} head={undefined} builds={builds} data={data} t={t} />)
    expect(document.querySelector('[data-board]')).toBeNull()
    // A loaded view whose artifact is no longer named shows the loading status too.
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await screen.findByTitle('Home')
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={undefined} head={undefined} builds={builds} data={data} t={t} />)
    expect(document.querySelector('[data-board]')).toBeNull()
  })
})

describe('a published version', () => {
  it('answers scans when no live call published it, and replays nothing for a call that drew no script-built page', async () => {
    const { builds } = await registry()
    builds.report(report('c', { text: text({ written: new Map([['index.html', '<h1>Hi</h1>']]) }) }))
    const { data, connect: hubConnect } = fakeData({ 1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }) })
    render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} callId="c" builds={builds} data={data} t={t} />)
    await connect('Home')
    expect(hubConnect.mock.calls.at(-1)).toHaveLength(4)
    expect(builds.call('c')!.replayed).toBe(true)
    expect(builds.call('c')!.replay).toBeUndefined()
    // The background menu turns the animation off.
    fireEvent.contextMenu(screen.getByRole('group', { name: en.canvasLabel }), { clientX: 900, clientY: 500 })
    fireEvent.click(screen.getByRole('menuitem', { name: en.buildAnimation }))
    expect(builds.animation.enabled()).toBe(false)
  })

  it('compares an edit that rewrites a page whole with the page on screen', async () => {
    const { builds } = await registry()
    const { data, connect: hubConnect } = fakeData({ 1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }) })
    render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await connect('Home')
    const link = hubConnect.mock.results.at(-1)!.value as FrameLink
    act(() => {
      builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: ID, written: new Map([['index.html', '<h1>Hello</h1>']]) }) }))
    })
    expect(document.querySelector('[data-draft="home"]')).not.toBeNull()
    expect(link.scan).toHaveBeenCalled()
  })

  it('replays the units an edit changed, against the units the frame showed before', async () => {
    const { builds } = await registry()
    const { data, connect: hubConnect } = fakeData({
      1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }),
      2: by('e', 2, { 'index.html': '<h1>Hello</h1>' }),
    })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await connect('Home')
    const link = hubConnect.mock.results.at(-1)!.value as FrameLink
    vi.mocked(link.scan).mockResolvedValue([{ id: '0:h1', kind: 'heading', x: 0, y: 0, width: 100, height: 40, text: 2, digest: '00000000' }])
    act(() => { builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: ID, written: new Map(), writing: undefined, edits: true }) })) })
    expect(document.querySelector('[data-draft="home"]')).toBeNull()
    act(() => { builds.report(report('e', { phase: 'published', text: text({ toolName: 'artifact_edit', artifact: ID, written: new Map(), writing: undefined, edits: true }), published: { id: ID, version: 2 } })) })
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} builds={builds} data={data} t={t} />)
    await vi.waitFor(() => { expect(builds.call('e')!.replayed).toBe(true) })
    expect(link.scan).toHaveBeenCalled()
    expect(builds.call('e')!.replay).toBeDefined()
    await connect('Home')
    expect(hubConnect.mock.calls.at(-1)![4]).toBeDefined()
  })

  it('drops a replay whose load went stale while the frames were scanned', async () => {
    const { builds } = await registry()
    const { data, connect: hubConnect } = fakeData({
      1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }),
      2: by('e', 2, { 'index.html': '<h1>Hello</h1>' }),
      3: by('x', 3, { 'index.html': '<h1>Later</h1>' }),
    })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await connect('Home')
    let answer: (units: undefined) => void = () => {}
    const link = hubConnect.mock.results.at(-1)!.value as FrameLink
    vi.mocked(link.scan).mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    const edit = text({ toolName: 'artifact_edit', artifact: ID, written: new Map(), writing: undefined, edits: true })
    act(() => { builds.report(report('e', { text: edit })) })
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} builds={builds} data={data} t={t} />)
    await vi.waitFor(() => { expect(link.scan).toHaveBeenCalled() })
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={3} builds={builds} data={data} t={t} />)
    await act(async () => { answer(undefined) })
    await screen.findByTitle('Home')
    expect(builds.call('e')!.replayed).toBe(false)
  })
})

describe('replaying the build', () => {
  const PAGE = '<h1>Hi</h1><p>Body</p>'
  const unit = (id: string, y: number) => ({ id, kind: 'paragraph' as const, x: 0, y, width: 400, height: 30, text: 20, digest: '00000000' })

  it('replays every unit of the version on screen from a blank board, with the cursors, the camera, and Skip animation', async () => {
    const { builds, advance } = await registry()
    const { data, connect: hubConnect } = fakeData({ 1: by('x', 1, { 'index.html': PAGE }) })
    render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await connect('Home')
    // The overflow menu offers it as well as the tools bar.
    fireEvent.click(screen.getByRole('button', { name: en.more }))
    expect(screen.getByRole('menuitem', { name: en.replayBuild })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    const replay = screen.getByRole('button', { name: en.replayBuild })
    fireEvent.mouseDown(replay)
    fireEvent.click(replay)
    // The page is rebuilt held for the replay, while the page shown so far stays over it.
    expect(screen.queryByRole('button', { name: en.replayBuild })).toBeNull()
    expect(screen.getByRole('button', { name: en.buildSkip })).toBeTruthy()
    await connect('Home')
    const call = hubConnect.mock.calls.at(-1)!
    const handlers = call[4]!
    const link = hubConnect.mock.results.at(-1)!.value as FrameLink
    act(() => {
      handlers.onUnits({ units: [unit('0:h1', 0), unit('1:p', 40)], removed: [] })
      advance(500)
    })
    // Every unit is drawn: none shows at once, so the first reveal only ends the page's hold.
    expect(vi.mocked(link.reveal).mock.calls[0]![0]).toEqual([])
    expect(document.querySelector('[data-build-overlay]')).not.toBeNull()
    act(() => { advance(1000) })
    // Moving the view stops the camera; Follow resumes it.
    fireEvent.pointerDown(screen.getByRole('group', { name: en.canvasLabel }), { button: 1, clientX: 10, clientY: 10, pointerId: 1 })
    fireEvent.pointerMove(screen.getByRole('group', { name: en.canvasLabel }), { buttons: 4, clientX: 40, clientY: 40, pointerId: 1 })
    fireEvent.pointerUp(screen.getByRole('group', { name: en.canvasLabel }), { button: 1, clientX: 40, clientY: 40, pointerId: 1 })
    const follow = screen.queryByRole('button', { name: en.buildFollow })
    if (follow !== null) fireEvent.click(follow)
    fireEvent.click(screen.getByRole('button', { name: en.buildSkip }))
    expect(link.endBuild).toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: en.buildSkip })).toBeNull()
    expect(screen.getByRole('button', { name: en.replayBuild })).toBeTruthy()
    // Replayed again from the overflow menu.
    fireEvent.click(screen.getByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.replayBuild }))
    expect(screen.getByRole('button', { name: en.buildSkip })).toBeTruthy()
    // Turning the animation off ends the replay and takes the button away.
    act(() => { builds.setAnimation(false) })
    expect(screen.queryByRole('button', { name: en.buildSkip })).toBeNull()
    expect(screen.queryByRole('button', { name: en.replayBuild })).toBeNull()
  })

  it('offers no replay where no build animates, on a version without pages, or outside the canvas', async () => {
    const { builds } = await registry()
    const { data } = fakeData({ 1: by('x', 1, { 'index.html': PAGE }) })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
    await screen.findByTitle('Home')
    expect(screen.queryByRole('button', { name: en.replayBuild })).toBeNull()
    view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    expect(screen.getByRole('button', { name: en.replayBuild })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
    expect(screen.queryByRole('button', { name: en.replayBuild })).toBeNull()
    cleanup()
    const reduced = new LiveBuilds({
      openCall: vi.fn(), settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(createSnapshotStore<unknown>(true)),
      defaults: async () => ({ width: 1280, height: 800, gap: 80 }), clock: fakeClock().clock, reducedMotion: () => true,
      palette: BUILD_PALETTE,
    })
    render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={reduced} data={data} t={t} />)
    await screen.findByTitle('Home')
    expect(screen.queryByRole('button', { name: en.replayBuild })).toBeNull()
  })

  it('ends a replay when the view closes', async () => {
    const { builds } = await registry()
    const { data } = fakeData({ 1: by('x', 1, { 'index.html': PAGE }) })
    const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
    await connect('Home')
    const started: BuildSession[] = []
    const rebuild = builds.rebuild.bind(builds)
    builds.rebuild = (zoom) => {
      const session = rebuild(zoom)
      started.push(session)
      return session
    }
    fireEvent.click(screen.getByRole('button', { name: en.replayBuild }))
    view.unmount()
    expect(started.map(session => session.finished)).toEqual([true])
  })
})

describe('a call canvas tab', () => {
  const CALL = 'dsh-resource://artifact/call/c'
  const tabInfo = (address: string) => (): SidebarRightTabInfo =>
    ({ panel: { id: 'pane' as PaneId, isFloating: false }, tab: { id: 'tab' as TabId, kind: 'artifact', contentId: 'content', title: 'Artifact', visible: true, signal: new AbortController().signal, navigation: { address, params: undefined, revision: 1 }, actions: {} as SidebarRightTabActions } }) as Partial<SidebarRightTabInfo> as SidebarRightTabInfo
  const library = (artifacts: LibrarySnapshot['artifacts']) => <T,>(select: (value: LibrarySnapshot) => T): T => select({ artifacts, connected: true })
  const usePageHeightLimit = <T,>(select: (value: number | undefined) => T): T => select(undefined)
  function tab(address: string, artifacts: LibrarySnapshot['artifacts'], data: ArtifactTabProps['data'], builds?: LiveBuilds) {
    const props = { useTabInfo: tabInfo(address), useLibrary: library(artifacts), usePageHeightLimit, useTheme: themeSource('light'), data, builds, sessionId: 's' as SessionId, t }
    return render(<>
      <ArtifactTab {...props as Partial<ArtifactTabProps> as ArtifactTabProps} />
      <h6><ArtifactTabTitle {...props as Partial<ArtifactTabTitleProps> as ArtifactTabTitleProps} /></h6>
    </>)
  }
  const title = (): string | null => document.querySelector('h6')!.textContent

  it('shows a live call\'s canvas titled by the call, then the artifact it published titled by the library', async () => {
    const { builds } = await registry()
    builds.report(report('c'))
    const { data } = fakeData({ 1: by('c', 1, { 'index.html': SCRIPTED }) })
    const shown = tab(CALL, null, data, builds)
    expect(document.querySelector('[data-draft="main"]')).not.toBeNull()
    expect(title()).toBe('Site')
    act(() => { builds.report(report('c', { phase: 'published', published: { id: ID, version: 1 } })) })
    shown.unmount()
    tab(CALL, [{ ...snapshot(1, [], {}).artifact, title: 'Published', sessionId: 's' }], data, builds)
    await screen.findByTitle('Home')
    expect(title()).toBe('Published')
  })

  it('keeps the artifact\'s title while the call runs, after it publishes, and once the call is no longer live', async () => {
    const { builds } = await registry()
    builds.report(report('c', { text: text({ title: 'Tidewell 落地页' }) }))
    const { data } = fakeData({ 1: by('c', 1, { 'index.html': SCRIPTED }) })
    const titled = (artifacts: LibrarySnapshot['artifacts'], live: LiveBuilds | undefined) => {
      const props = { useTabInfo: tabInfo(CALL), useLibrary: library(artifacts), data, builds: live, sessionId: 's' as SessionId }
      return <h6><ArtifactTabTitle {...props as Partial<ArtifactTabTitleProps> as ArtifactTabTitleProps} /></h6>
    }
    const shown = render(titled(null, builds))
    expect(title()).toBe('Tidewell 落地页')
    // Published before the library lists it, then listed.
    act(() => { builds.report(report('c', { phase: 'published', written: true, text: text({ title: 'Tidewell 落地页' }), published: { id: ID, version: 1 } })) })
    expect(title()).toBe('Tidewell 落地页')
    const listed = [{ ...snapshot(1, [], {}, 'agent', 'Tidewell 落地页').artifact, sessionId: 's' }]
    shown.rerender(titled(listed, builds))
    expect(title()).toBe('Tidewell 落地页')
    // A Client that no longer knows the call, as after a reload, finds the artifact the call created.
    shown.rerender(titled(listed, undefined))
    await vi.waitFor(() => { expect(title()).toBe('Tidewell 落地页') })
  })

  it('finds the artifact a call no longer live created among the session\'s artifacts', async () => {
    const { data } = fakeData({ 1: by('c', 1, { 'index.html': '<h1>Hi</h1>' }) })
    const failing = vi.fn(async () => { throw new Error('offline') })
    const record = (id: string, sessionId = 's') => ({ ...snapshot(1, [], {}).artifact, id: id as typeof ID, sessionId })
    tab(CALL, [record('art_k1_broken00'), record('art_k1_other000', 'other'), record(ID)], { ...data, versions: async (id: string) => id === ID ? await data.versions(id) : await failing() })
    await screen.findByTitle('Home')
    // The title names the artifact the call created, as the body found it.
    expect(title()).toBe('Todo')
    cleanup()
    tab('dsh-resource://artifact/call/unknown', [record(ID)], data)
    expect(await screen.findByText(en.missing)).toBeTruthy()
    expect(title()).toBe('Artifact')
    cleanup()
    tab(CALL, [], data)
    expect(await screen.findByText(en.missing)).toBeTruthy()
    cleanup()
    tab(CALL, null, data)
    expect(screen.queryByText(en.missing)).toBeNull()
    // A search that goes stale stops.
    let answer: () => void = () => {}
    const view = tab(CALL, [record(ID)], { ...data, versions: () => new Promise((resolve) => { answer = () => { resolve([]) } }) })
    view.unmount()
    await act(async () => { answer() })
  })
})
