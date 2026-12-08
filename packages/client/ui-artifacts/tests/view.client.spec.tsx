// @vitest-environment jsdom
/** The artifact view loads a version, renders its boards, follows the newest version, and surfaces page problems. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PaneId, SidebarRightTabActions, SidebarRightTabInfo, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactFrame } from '../src/client/ArtifactFrame.tsx'
import { ArtifactTab, ArtifactTabTitle, type ArtifactTabProps, type ArtifactTabTitleProps } from '../src/client/ArtifactTab.tsx'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import { en } from '../src/client/locales.ts'
import { board, fakeData, hello, ID, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

it('shows one html board in a sandbox without navigation or storage access and reports its problems and link requests', async () => {
  const { data, handlers, connect, openLink } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<script src="gone.js"></script><p>hi</p>' }) })
  render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  expect(screen.getByRole('status').textContent).toBe(en.loading)
  const frame = await screen.findByTitle('MAIN')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
  expect(frame.getAttribute('src')).toBe('blob:frame')
  await waitFor(() => { expect(screen.getByRole('button', { name: '0 errors, 1 warnings' })).toBeTruthy() })
  act(() => { hello(frame); fireEvent.load(frame) })
  expect(connect).toHaveBeenCalledWith(ID, expect.anything(), expect.any(String), expect.anything())
  act(() => {
    handlers[0]!.onDiagnostic({ level: 'error', message: 'boom', line: 3 })
    handlers[0]!.onOpenLink('https://example.com/')
  })
  fireEvent.click(screen.getByRole('button', { name: '1 errors, 1 warnings' }))
  expect(screen.getByText('boom (3)')).toBeTruthy()
  expect(screen.getByText('Missing files: gone.js')).toBeTruthy()
  expect(screen.getByText('The page wants to open https://example.com/')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.openLink }))
  expect(openLink).toHaveBeenCalledWith('https://example.com/')
  act(() => { handlers[0]!.onOpenLink('https://other.example/') })
  fireEvent.click(screen.getByRole('button', { name: en.dismiss }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  act(() => { fireEvent.load(frame) })
  expect(screen.getByRole('alert').textContent).toBe(en.navigated)
  fireEvent.click(screen.getByRole('button', { name: en.reload }))
  expect(await screen.findByTitle('MAIN')).toBeTruthy()
})

it('lays several boards on a canvas, renders Markdown boards, and shows the code of each file', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('phone', 'svg', 'c.svg'), board('doc', 'markdown', 'notes.md', 500), board('page', 'html', 'p.html', 1000)], { 'c.svg': '<svg/>', 'p.html': '<p>p</p>', 'notes.md': '# Notes', 'x.css': 'a```b', 'rows.csv': 'a,b' }, 'user') })
  render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  expect(await screen.findByRole('toolbar', { name: en.viewLabel })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Notes' })).toBeTruthy()
  expect(screen.getByText('v1 · edited by you')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  const file = screen.getByRole('combobox', { name: en.fileLabel })
  expect(file).toHaveProperty('value', 'c.svg')
  fireEvent.change(file, { target: { value: 'x.css' } })
  expect(screen.getByText('a```b')).toBeTruthy()
  fireEvent.change(file, { target: { value: 'rows.csv' } })
  expect(screen.getByText('a,b')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.preview }))
  HTMLElement.prototype.setPointerCapture = () => {}
  const canvas = document.querySelector<HTMLElement>('section[aria-label="PAGE"]')!.parentElement!.parentElement!
  fireEvent.pointerDown(canvas, { button: 0, pointerId: 1 })
  expect(document.querySelector<HTMLIFrameElement>('iframe[data-artifact-board="page"]')!.style.pointerEvents).toBe('none')
})

it('follows the newest version until the user picks another, and reports a missing artifact', async () => {
  const versions = {
    1: snapshot(1, [board('main', 'markdown', 'a.md')], { 'a.md': 'first' }),
    2: snapshot(2, [board('main', 'markdown', 'a.md')], { 'a.md': 'second', 'only-2.md': 'extra' }),
  }
  const { data } = fakeData(versions)
  const view = render(<ArtifactView id={ID} head={2} data={data} t={t} />)
  view.rerender(<ArtifactView id={ID} head={1} data={data} t={t} />)
  expect(await screen.findByText('first')).toBeTruthy()
  view.rerender(<ArtifactView id={ID} head={2} data={data} t={t} />)
  expect(await screen.findByText('second')).toBeTruthy()
  const select = screen.getByRole('combobox', { name: en.versionLabel })
  expect([...select.querySelectorAll('option')].map(option => option.textContent)).toEqual(['Version 2 (latest) · Rename', 'Version 1'])
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.change(screen.getByRole('combobox', { name: en.fileLabel }), { target: { value: 'only-2.md' } })
  expect(screen.getByText('extra')).toBeTruthy()
  fireEvent.change(select, { target: { value: '1' } })
  await waitFor(() => { expect(screen.getByRole('combobox', { name: en.fileLabel })).toHaveProperty('value', 'a.md') })
  fireEvent.click(screen.getByRole('tab', { name: en.preview }))
  expect(await screen.findByText('first')).toBeTruthy()
  fireEvent.change(select, { target: { value: '2' } })
  expect(await screen.findByText('second')).toBeTruthy()
  view.rerender(<ArtifactView id={ID} head={3} data={data} t={t} />)
  expect(await screen.findByText(en.missing)).toBeTruthy()
})

it('does not load again when the library first reports the version the view already shows', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'markdown', 'a.md')], { 'a.md': 'first' }) })
  const view = render(<ArtifactView id={ID} head={undefined} data={data} t={t} />)
  expect(await screen.findByText('first')).toBeTruthy()
  view.rerender(<ArtifactView id={ID} head={1} data={data} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en.reload }))
  await waitFor(() => { expect(data.snapshot).toHaveBeenCalledTimes(2) })
  expect(vi.mocked(data.snapshot).mock.calls).toEqual([[ID, undefined], [ID, 1]])
})

it('treats a version without files as missing and an absent Markdown entry as an empty document', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'markdown', 'a.md')], {}) })
  render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  expect(await screen.findByText(en.missing)).toBeTruthy()
  cleanup()
  const other = fakeData({ 1: snapshot(1, [board('main', 'markdown', 'a.md')], { 'b.md': 'b' }) })
  render(<ArtifactView id={ID} head={1} data={other.data} t={t} />)
  expect(await screen.findByRole('tab', { name: en.code })).toBeTruthy()
  expect(document.querySelector('[role="tabpanel"]')!.textContent).toBe('')
})

it('hands the channel only to the frame\'s own document holding the nonce, and stops a frame that never asks', async () => {
  const { data, connect } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<p>hi</p>' }) })
  render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  act(() => {
    hello(frame, 'guessed')
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-hello', nonce: 'nonce-fixed' }, source: window }))
    window.dispatchEvent(new MessageEvent('message', { data: null, source: (frame as HTMLIFrameElement).contentWindow }))
  })
  expect(connect).not.toHaveBeenCalled()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    act(() => { fireEvent.load(frame) })
    act(() => { vi.advanceTimersByTime(999) })
    expect(screen.queryByText(en.navigated)).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
  } finally {
    vi.useRealTimers()
  }
  expect(screen.getByText(en.navigated)).toBeTruthy()
  act(() => { hello(frame) })
  expect(connect).not.toHaveBeenCalled()
})

it('connects a frame whose document asks for its channel before React runs passive effects, and keeps its early problems', async () => {
  const { data, connect, handlers } = fakeData({})
  const container = document.body.appendChild(document.createElement('div'))
  // Outside act, React runs passive effects in a later task, as in the browser; the frame's request arrives earlier.
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }
  const actEnvironment = environment.IS_REACT_ACT_ENVIRONMENT
  environment.IS_REACT_ACT_ENVIRONMENT = false
  const root = createRoot(container)
  try {
    const asked = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        const frame = container.querySelector('iframe')
        if (frame === null) return
        observer.disconnect()
        hello(frame)
        handlers[0]?.onDiagnostic({ level: 'error', message: 'early' })
        resolve()
      })
      observer.observe(container, { childList: true, subtree: true })
    })
    const effects = vi.fn()
    root.render(
      <ArtifactFrame artifact={ID} board={{ ...board('main', 'html', 'index.html'), kind: 'html' }} files={new Map([['index.html', '<p>hi</p>']])}
        hub={data.hub} inert={false} t={t} access={{ mode: 'interactive', onDiagnostics: effects, onOpenLink: vi.fn(), onAsk: vi.fn(), onLink: vi.fn() }} />,
    )
    await asked
    expect(connect).toHaveBeenCalledTimes(1)
    expect(effects.mock.calls).toEqual([['main', [{ level: 'error', message: 'early' }]]])
    // The effect that reports the document's own problems runs later and keeps the page's.
    await vi.waitFor(() => { expect(effects).toHaveBeenCalledTimes(2) })
    expect(effects).toHaveBeenLastCalledWith('main', [{ level: 'error', message: 'early' }])
  } finally {
    root.unmount()
    container.remove()
    environment.IS_REACT_ACT_ENVIRONMENT = actEnvironment
  }
})

it('keeps the first channel when the document asks again, and closes it when the frame goes away', async () => {
  const { data, connect, disconnect } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<p>hi</p>' }) })
  const view = render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  act(() => { hello(frame); hello(frame); fireEvent.load(frame) })
  expect(connect).toHaveBeenCalledTimes(1)
  view.unmount()
  expect(disconnect).toHaveBeenCalled()
})

it('hands the channel to a frame whose document asks after it loaded', async () => {
  const { data, connect } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<p>hi</p>' }) })
  render(<ArtifactView id={ID} head={1} data={data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  act(() => { fireEvent.load(frame); hello(frame) })
  expect(connect).toHaveBeenCalledTimes(1)
  // A frame removed from the document has no window to hand the channel to.
  Object.defineProperty(frame, 'contentWindow', { value: null })
  act(() => { hello(frame) })
  expect(connect).toHaveBeenCalledTimes(1)
})

it('titles and fills the sidebar tab from the library', async () => {
  const open = { id: 'c_00000000', version: 1, board: 'main', text: 'Bigger', anchor: { x: 1, y: 1 }, resolved: false, createdAt: 1 }
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'markdown', 'a.md')], { 'a.md': 'body' }) }, [open])
  const library = createSnapshotStore<LibrarySnapshot>({ artifacts: [snapshot(1, [], {}).artifact], connected: true })
  const useLibrary = <T,>(select: (value: LibrarySnapshot) => T): T => select(library.getSnapshot())
  const openResource = vi.fn()
  const close = vi.fn()
  const actions = { openResource, close } as Partial<SidebarRightTabActions> as SidebarRightTabActions
  // The tab reads only its panel's floating state and its own navigation and actions.
  const tabInfo = (address: string, isFloating = false) => (): SidebarRightTabInfo =>
    ({ panel: { id: 'pane' as PaneId, isFloating }, tab: { id: 'tab' as TabId, kind: 'artifact', contentId: 'content', title: 'Artifact', visible: true, signal: new AbortController().signal, navigation: { address, params: undefined, revision: 1 }, actions } }) as Partial<SidebarRightTabInfo> as SidebarRightTabInfo
  const discuss = vi.fn()
  render(<ArtifactTab {...{ useTabInfo: tabInfo(`dsh-resource://artifact/${ID}`), useLibrary, data, discuss, sessionId: 's1' as SessionId, t } as Partial<ArtifactTabProps> as ArtifactTabProps} />)
  expect(await screen.findByText('body')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.popOut }))
  expect(openResource).toHaveBeenCalledWith(`dsh-resource://artifact/${ID}`, { destination: 'float' })
  expect(close).toHaveBeenCalled()
  fireEvent.click(await screen.findByRole('button', { name: 'Comments (1)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Ask the agent to address 1' }))
  expect(discuss).toHaveBeenCalledWith('s1', t('discussComments', { count: 1, title: 'Todo', id: ID }))
  cleanup()
  render(<ArtifactTab {...{ useTabInfo: tabInfo(`dsh-resource://artifact/${ID}`, true), useLibrary, data, discuss: undefined, sessionId: 's1' as SessionId, t } as Partial<ArtifactTabProps> as ArtifactTabProps} />)
  expect(await screen.findByText('body')).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.popOut })).toBeNull()
  cleanup()
  render(<ArtifactTab {...{ useTabInfo: tabInfo('dsh-resource://artifact/x'), useLibrary, data, t } as Partial<ArtifactTabProps> as ArtifactTabProps} />)
  expect(screen.getByText(en.missing)).toBeTruthy()
  cleanup()
  render(<ArtifactTabTitle {...{ useTabInfo: tabInfo(`dsh-resource://artifact/${ID}`), useLibrary } as Partial<ArtifactTabTitleProps> as ArtifactTabTitleProps} />)
  expect(screen.getByText('Todo')).toBeTruthy()
  cleanup()
  render(<ArtifactTabTitle {...{ useTabInfo: tabInfo('dsh-resource://artifact/x'), useLibrary } as Partial<ArtifactTabTitleProps> as ArtifactTabTitleProps} />)
  expect(screen.getByText('Artifact')).toBeTruthy()
})
