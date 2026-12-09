// @vitest-environment jsdom
/** A draft frame loads once, connects on its own hello, and sends the page's text at most once per interval. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BuildBoardHandle } from '../src/client/build/session.ts'
import type { DraftBoard } from '../src/client/build/draft.ts'
import { DraftFrame } from '../src/client/DraftFrame.tsx'
import type { FrameHub, FrameLink } from '../src/client/frame/bridge.ts'
import { hello, NONCE } from './view-fixture.client.ts'

const failing = vi.hoisted(() => ({ fonts: false, libraries: false }))
vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))
vi.mock('../src/client/frame/fonts/font-inter.ts', () => ({
  get default() {
    if (failing.fonts) throw new Error('offline')
    return '@font-face{font-family:"Inter"}'
  },
}))
vi.mock('../src/client/frame/libraries/library-tailwind.ts', () => ({
  get default() {
    if (failing.libraries) throw new Error('offline')
    return { modules: {}, scripts: { tailwindcss: 'tw()' } }
  },
}))

const BOARD: DraftBoard = { id: 'home', name: 'Home', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0, text: '<h1>Hi', scriptBuilt: false }

function fixture() {
  const link: FrameLink = {
    disconnect: vi.fn(), inspect: vi.fn(async () => undefined), theme: vi.fn(), viewport: vi.fn(),
    draft: vi.fn(), skeleton: vi.fn(), reveal: vi.fn(), endBuild: vi.fn(), scan: vi.fn(async () => undefined),
  }
  const connect = vi.fn((..._args: Parameters<FrameHub['connect']>) => link)
  const hub = { connect } as Pick<FrameHub, 'connect'> as FrameHub
  const handle: BuildBoardHandle = { board: 'main', attach: vi.fn(), onUnits: vi.fn(), onMalformed: vi.fn(), lacking: vi.fn() }
  return { link, connect, hub, handle }
}

const createObjectURL = vi.fn((_blob: Blob) => 'blob:draft')
const revokeObjectURL = vi.fn((_url: string) => {})

beforeEach(() => {
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL
  failing.fonts = false
  failing.libraries = false
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const settle = async (): Promise<void> => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

it('loads one sandboxed frame without pointer input and connects on its own hello only', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { link, connect, hub, handle } = fixture()
  const props = { artifact: 'call_1', board: BOARD, files: new Map([['index.html', '<h1>Hi']]), hub, handle, theme: 'light' as const, interval: 150, build: { unitLimit: 400, minSize: 6 }, onPageSize: vi.fn() }
  const { onPageSize } = props
  const view = render(<DraftFrame {...props} />)
  const frame = view.container.querySelector('iframe')!
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
  expect(frame.getAttribute('src')).toBe('blob:draft')
  expect(frame.style.pointerEvents).toBe('none')
  expect(frame.tabIndex).toBe(-1)
  expect(frame.hasAttribute('data-draft')).toBe(true)
  const blob = createObjectURL.mock.calls[0]![0]
  const html = await blob.text()
  expect(html).toContain("script-src 'nonce-nonce-fixed'")
  act(() => {
    hello(frame, 'guessed')
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-hello', nonce: NONCE }, source: window }))
  })
  expect(connect).not.toHaveBeenCalled()
  act(() => { hello(frame) })
  act(() => { hello(frame) })
  expect(connect).toHaveBeenCalledTimes(1)
  const [artifact, target, nonce, access, handlers] = connect.mock.calls[0]!
  expect([artifact, target === frame.contentWindow, nonce, access]).toEqual(['call_1', true, NONCE, { mode: 'read-only' }])
  expect([handlers?.onUnits, handlers?.onMalformed]).toEqual([handle.onUnits, handle.onMalformed])
  // Page sizes reach the size handler of the newest render, and none is required.
  handlers?.onPageSize?.({ height: 900, viewport: 800 })
  expect(onPageSize).toHaveBeenCalledWith({ height: 900, viewport: 800 })
  view.rerender(<DraftFrame {...props} onPageSize={undefined} />)
  handlers?.onPageSize?.({ height: 950, viewport: 800 })
  expect(onPageSize).toHaveBeenCalledTimes(1)
  view.rerender(<DraftFrame {...props} />)
  expect(handle.attach).toHaveBeenCalledWith(link)
  expect(link.theme).toHaveBeenCalledWith('light')
  expect(link.draft).toHaveBeenCalledWith({ html: '<h1>Hi', styles: {}, fonts: '', scripts: {} })
  view.rerender(<DraftFrame {...props} theme="dark" />)
  expect(link.theme).toHaveBeenLastCalledWith('dark')
  // A new text within the interval waits for it; the newest text then goes at once.
  view.rerender(<DraftFrame {...props} board={{ ...BOARD, text: '<h1>Hi the' }} />)
  view.rerender(<DraftFrame {...props} board={{ ...BOARD, text: '<h1>Hi there' }} />)
  expect(link.draft).toHaveBeenCalledTimes(1)
  act(() => { vi.advanceTimersByTime(200) })
  expect(link.draft).toHaveBeenCalledTimes(2)
  expect(link.draft).toHaveBeenLastCalledWith({ html: '<h1>Hi there', styles: {}, fonts: '', scripts: {} })
  vi.useRealTimers()
  view.unmount()
  expect(link.disconnect).toHaveBeenCalledTimes(1)
  expect(handle.attach).toHaveBeenLastCalledWith(undefined)
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:draft')
})

it('sends the page\'s stylesheets, the bundled fonts its files name, and the style libraries it names', async () => {
  const { link, hub, handle } = fixture()
  const board = { ...BOARD, text: '<script src="tailwindcss"></script><script src="app.js"></script><script>x</script><h1 class="p-4">Hi' }
  const files = new Map([['index.html', board.text], ['app.css', 'h1{font-family:Inter}'], ['notes.md', 'x']])
  const view = render(<DraftFrame artifact="call_1" board={board} files={files} hub={hub} handle={handle} theme="light" interval={0} build={{ unitLimit: 400, minSize: 6 }} />)
  act(() => { hello(view.container.querySelector('iframe')!) })
  await settle()
  await settle()
  expect(link.draft).toHaveBeenLastCalledWith({ html: board.text, styles: { 'app.css': 'h1{font-family:Inter}' }, fonts: '@font-face{font-family:"Inter"}', scripts: { tailwindcss: 'tw()' } })
})

it('drafts the page without fonts or libraries that fail to load, and ignores loads that finish after it closes', async () => {
  failing.fonts = true
  failing.libraries = true
  const { link, hub, handle } = fixture()
  const board = { ...BOARD, text: '<script src="tailwindcss"></script><h1>Hi' }
  const files = new Map([['app.css', 'h1{font-family:Inter}']])
  const props = { artifact: 'call_1', board, files, hub, handle, theme: 'light' as const, interval: 0, build: { unitLimit: 400, minSize: 6 } }
  const view = render(<DraftFrame {...props} />)
  act(() => { hello(view.container.querySelector('iframe')!) })
  await settle()
  expect(link.draft).toHaveBeenLastCalledWith({ html: board.text, styles: { 'app.css': 'h1{font-family:Inter}' }, fonts: '', scripts: {} })
  failing.fonts = false
  failing.libraries = false
  const late = render(<DraftFrame {...props} />)
  late.unmount()
  await settle()
  view.unmount()
})
