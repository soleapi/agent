// @vitest-environment jsdom
/**
 * A board's frame never shows a blank board between two documents: the document shown so far stays over the next one
 * until the next one loaded, ended its hold, painted, and nothing defers it.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ArtifactFrame, type ArtifactFrameProps, type InteractiveFrameAccess } from '../src/client/ArtifactFrame.tsx'
import type { BuildBoardHandle } from '../src/client/build/session.ts'
import type { FrameLink } from '../src/client/frame/bridge.ts'
import type { FrameSources } from '../src/client/frame/sources.ts'
import { board, fakeData, hello, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

/** Sources the spec settles by hand for files whose entry names `slow`; all others are ready at once. */
const slow = vi.hoisted(() => ({ settle: undefined as (() => void) | undefined }))
vi.mock('../src/client/frame/sources.ts', async (original) => {
  const actual = await original<typeof import('../src/client/frame/sources.ts')>()
  return {
    ...actual,
    prepareFrameSources: (input: Parameters<typeof actual.prepareFrameSources>[0]) => {
      if (!(input.files.get('index.html') ?? '').includes('slow')) return actual.prepareFrameSources(input)
      return new Promise<FrameSources>((resolve) => { slow.settle = () => { resolve(actual.prepareFrameSources(input)) } })
    },
  }
})

/** Display frames waiting to run. */
let frames: FrameRequestCallback[] = []

beforeEach(() => {
  let next = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); next += 1; return next })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => { frames = [] })
  // jsdom implements no object URLs.
  URL.createObjectURL = vi.fn(() => `blob:${String(Math.random())}`)
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  cleanup()
  frames = []
  vi.restoreAllMocks()
})

/** Run the waiting display frames, once. */
function paint(): void {
  const due = frames
  frames = []
  act(() => { for (const callback of due) callback(0) })
}

function setup() {
  const fake = fakeData({})
  const onLoaded = vi.fn()
  const access: InteractiveFrameAccess = {
    mode: 'interactive', onDiagnostics: vi.fn(), onOpenLink: vi.fn(), onAsk: vi.fn(), onLink: vi.fn(), onPageSize: vi.fn(),
    onInput: vi.fn(), onLoaded,
  }
  const props: ArtifactFrameProps = {
    artifact: 'art', board: { ...board('home', 'html', 'index.html'), kind: 'html' }, files: new Map([['index.html', '<h1>One</h1>']]),
    hub: fake.data.hub, access, inert: false, theme: 'light', viewport: 'board', t,
  }
  return { ...fake, onLoaded, props }
}

const current = (): HTMLIFrameElement => document.querySelector<HTMLIFrameElement>('iframe[data-artifact-board]')!
const outgoing = (): HTMLIFrameElement | null => document.querySelector<HTMLIFrameElement>('iframe[data-outgoing]')

/** Connect and load the board's current frame. */
function open(): HTMLIFrameElement {
  const frame = current()
  act(() => { hello(frame); fireEvent.load(frame) })
  return frame
}

function handle(): BuildBoardHandle & { readonly attached: () => FrameLink | undefined } {
  let link: FrameLink | undefined
  return {
    board: 'home', onUnits: vi.fn(), onMalformed: vi.fn(), lacking: vi.fn(), compare: vi.fn(),
    attach: (next) => { link = next },
    attached: () => link,
  }
}

it('keeps the shown page over the next version\'s until that one loaded and painted, without moving its frame', () => {
  const { props, onLoaded } = setup()
  const view = render(<ArtifactFrame {...props} />)
  const first = open()
  // The first document shows at once; it counts as shown once it painted.
  expect(onLoaded).not.toHaveBeenCalled()
  paint()
  paint()
  expect(onLoaded).toHaveBeenCalledTimes(1)
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>Two</h1>']])} />)
  // The earlier frame stays in the document, the same element, over the new one.
  expect(outgoing()).toBe(first)
  expect(first.getAttribute('aria-hidden')).toBe('true')
  const second = open()
  expect(second).not.toBe(first)
  paint()
  expect(outgoing()).toBe(first)
  paint()
  expect(outgoing()).toBeNull()
  expect(onLoaded).toHaveBeenCalledTimes(2)
})

it('keeps the shown page over a held page until its build first reveals units, or ends', () => {
  const { props } = setup()
  const view = render(<ArtifactFrame {...props} />)
  open()
  paint()
  paint()
  const limits = { unitLimit: 400, minSize: 8 }
  const replay = handle()
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>Two</h1>']])} build={{ mode: 'page', handle: replay, ...limits }} />)
  open()
  paint()
  paint()
  // Loaded but still held, the page shows nothing yet.
  expect(outgoing()).not.toBeNull()
  act(() => { replay.attached()!.reveal([]) })
  paint()
  paint()
  expect(outgoing()).toBeNull()
  // A build that ends without a reveal also shows its page.
  const ended = handle()
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>Three</h1>']])} build={{ mode: 'page', handle: ended, ...limits }} />)
  open()
  expect(outgoing()).not.toBeNull()
  act(() => { ended.attached()!.endBuild() })
  paint()
  paint()
  expect(outgoing()).toBeNull()
})

it('keeps the shown page while deferred, and keeps a first page on screen while deferred', () => {
  const { props, onLoaded } = setup()
  const view = render(<ArtifactFrame {...props} defer />)
  open()
  paint()
  paint()
  // Nothing was shown before it, as in a frame mounted again, so the deferred page is on screen, uncounted.
  expect(current().style.visibility).toBe('')
  expect(onLoaded).not.toHaveBeenCalled()
  view.rerender(<ArtifactFrame {...props} />)
  expect(onLoaded).toHaveBeenCalledTimes(1)
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>Two</h1>']])} defer />)
  open()
  paint()
  paint()
  expect(outgoing()).not.toBeNull()
  // A version that replaces a waiting one keeps the page shown before both.
  const shown = outgoing()
  const third = new Map([['index.html', '<h1>Three</h1>']])
  view.rerender(<ArtifactFrame {...props} files={third} defer />)
  expect(outgoing()).toBe(shown)
  open()
  paint()
  paint()
  view.rerender(<ArtifactFrame {...props} files={third} />)
  expect(outgoing()).toBeNull()
  expect(onLoaded).toHaveBeenCalledTimes(2)
})

it('keeps a first page on screen while deferred over a held next version until that one shows', () => {
  const { props, onLoaded } = setup()
  const view = render(<ArtifactFrame {...props} defer />)
  const first = open()
  paint()
  paint()
  const next = { ...props, files: new Map([['index.html', '<h1>Two</h1>']]), build: { mode: 'page', handle: handle(), unitLimit: 400, minSize: 8 } } as const
  view.rerender(<ArtifactFrame {...next} defer />)
  expect(outgoing()).toBe(first)
  open()
  act(() => { next.build.handle.attached()!.endBuild() })
  paint()
  paint()
  expect(outgoing()).toBe(first)
  view.rerender(<ArtifactFrame {...next} />)
  expect(outgoing()).toBeNull()
  expect(onLoaded).toHaveBeenCalledTimes(1)
})

it('replaces a first page that is still loading with the next one', () => {
  const { props } = setup()
  const view = render(<ArtifactFrame {...props} defer />)
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>Two</h1>']])} defer />)
  expect(outgoing()).toBeNull()
})

it('keeps showing its page while the next version\'s files are prepared', async () => {
  const { props } = setup()
  const view = render(<ArtifactFrame {...props} />)
  const first = open()
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<h1>slow</h1>']])} />)
  expect(current()).toBe(first)
  expect(document.querySelector('[role="status"]')).toBeNull()
  await act(async () => { slow.settle!() })
  expect(current()).not.toBe(first)
})

it('stops waiting for the paint when the frame goes', () => {
  const { props } = setup()
  const view = render(<ArtifactFrame {...props} />)
  open()
  paint()
  view.unmount()
  expect(frames).toEqual([])
})

it('reports a preview\'s first load at once, with no page swap', () => {
  const { props } = setup()
  const onLoaded = vi.fn()
  render(<ArtifactFrame {...props} access={{ mode: 'read-only', onLoaded, onStopped: vi.fn() }} />)
  const frame = document.querySelector<HTMLIFrameElement>('iframe')!
  act(() => { hello(frame); fireEvent.load(frame) })
  expect(onLoaded).toHaveBeenCalledTimes(1)
  paint()
  paint()
  expect(onLoaded).toHaveBeenCalledTimes(1)
})
