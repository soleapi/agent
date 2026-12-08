// @vitest-environment jsdom
/** A view's live call: its draft frames over the published ones, the boards waiting for their frame, and the camera. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CallText } from '../src/client/build/draft.ts'
import { createBuildAnimation, LiveBuilds, type CallReport } from '../src/client/build/live.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import type { DraftFrameProps } from '../src/client/DraftFrame.tsx'
import type { FrameHub } from '../src/client/frame/bridge.ts'
import { useLiveCall, useLiveCanvas, type LiveCanvas, type LiveCanvasInput } from '../src/client/LiveCanvas.tsx'
import { fakeClock, fakeLink, unit } from './build-fixture.client.ts'
import { t } from './view-fixture.client.ts'

const frames = vi.hoisted(() => [] as DraftFrameProps[])
vi.mock('../src/client/DraftFrame.tsx', () => ({
  DraftFrame: (props: DraftFrameProps) => {
    frames.push(props)
    return <div data-draft={props.board.id} />
  },
}))

afterEach(() => {
  cleanup()
  frames.length = 0
  vi.useRealTimers()
})

function text(fields: Partial<CallText> = {}): CallText {
  return {
    toolName: 'artifact_create', title: 'Site', artifact: undefined, written: new Map([['index.html', '<h1>Hi</h1>']]),
    writing: 'index.html', boards: [], filesEnded: false, edits: false, ...fields,
  }
}

function report(callId: string, fields: Partial<CallReport> = {}): CallReport {
  return { callId, sessionId: 's', phase: 'running', text: text(), ...fields }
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

type ViewInput = Omit<LiveCanvasInput, 'call' | 'builds' | 't'>

/** A canvas that shows what the hook returns: each draft board's layer and label extra, the overlay, and the button. */
function Canvas({ builds, callId, id, view, out }: {
  builds: LiveBuilds | undefined
  callId: string | undefined
  id?: string | undefined
  view: ViewInput
  out: { current: LiveCanvas | undefined }
}) {
  const call = useLiveCall(builds, callId, id)
  const live = useLiveCanvas(call === undefined || builds === undefined ? undefined : { ...view, builds, call, t })
  out.current = live
  if (live === undefined) return null
  const boards: readonly ArtifactBoard[] = live.draft.boards
  return (
    <div>
      {boards.map(board => <section key={board.id} data-board={board.id}>{live.labelExtra(board)}{live.layer(board)}</section>)}
      {live.overlay}
      {live.resume}
    </div>
  )
}

function view(fields: Partial<ViewInput> = {}): ViewInput {
  return {
    base: undefined, published: false, shown: new Set(), loaded: new Set(), hub: {} as FrameHub, theme: 'light',
    boxes: () => new Map([['main', { x: 0, y: 0, width: 1280, height: 800 }]]), zoom: () => 0.5, onPageSize: vi.fn(),
    fit: vi.fn(), ...fields,
  }
}

describe('creation', () => {
  it('draws the draft while the call streams, follows it, and crossfades to the published board once it loaded', async () => {
    const { builds, advance } = await registry()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    builds.report(report('c'))
    const call = builds.call('c')!
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const input = view()
    const shown = render(<Canvas builds={builds} callId="c" view={input} out={out} />)
    expect([...call.streamBoards.keys()]).toEqual(['main'])
    expect([...out.current!.pending]).toEqual(['main'])
    // Before the first frame there is nothing to follow.
    expect(out.current!.follow!.goal({ width: 1000, height: 600 })).toBeUndefined()
    expect(frames.at(-1)!.board.id).toBe('main')
    // The draft's size reports go to the view until the published board loaded.
    frames.at(-1)!.onPageSize?.({ height: 900, viewport: 800 })
    expect(input.onPageSize).toHaveBeenCalledWith('main', 800, { height: 900, viewport: 800 })
    const { link } = fakeLink()
    act(() => {
      frames.at(-1)!.handle.attach(link)
      frames.at(-1)!.handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
      advance(1500)
    })
    expect(out.current!.pending.size).toBe(0)
    expect(shown.container.querySelector('[data-build-overlay]')).not.toBeNull()
    expect(out.current!.follow!.goal({ width: 1000, height: 600 })).toBeDefined()
    // The user takes the view over; the Follow button gives it back.
    act(() => { out.current!.follow!.release() })
    expect(out.current!.follow).toBeUndefined()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Follow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Follow' }))
    expect(out.current!.follow).toBeDefined()
    // A script-built page shows what is being written over its empty draft.
    act(() => {
      builds.report(report('c', { text: text({ written: new Map([['index.html', '<div id="root"></div><script src="app.js"></script>'], ['app.js', 'render()']]), writing: 'app.js' }) }))
    })
    expect(shown.container.textContent).toContain('app.js')
    act(() => {
      builds.report(report('c', { phase: 'published', published: { id: 'art_c', version: 1 } }))
      advance(8000)
    })
    expect(call.stream!.finished).toBe(true)
    expect(input.fit).toHaveBeenCalledTimes(1)
    expect(out.current!.follow).toBeUndefined()
    expect(shown.container.querySelector('[data-build-overlay]')).toBeNull()
    // The draft stays until the published board loads, then fades out.
    const published = view({ ...input, published: true, shown: new Set(['main']) })
    shown.rerender(<Canvas builds={builds} callId="c" view={published} out={out} />)
    expect(shown.container.querySelector('[data-fading]')).toBeNull()
    shown.rerender(<Canvas builds={builds} callId="c" view={{ ...published, loaded: new Set(['main']) }} out={out} />)
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
    expect(frames.at(-1)!.onPageSize).toBeUndefined()
    act(() => { vi.advanceTimersByTime(250) })
    expect(shown.container.querySelector('[data-draft]')).toBeNull()
    shown.rerender(<Canvas builds={undefined} callId="c" view={published} out={out} />)
    expect(out.current).toBeUndefined()
  })

  it('leaves the view alone when the user took it over before the animation ended', async () => {
    const { builds, advance } = await registry()
    builds.report(report('c'))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const input = view()
    render(<Canvas builds={builds} callId="c" view={input} out={out} />)
    act(() => { out.current!.follow!.release() })
    act(() => {
      builds.report(report('c', { phase: 'failed' }))
      advance(8000)
    })
    expect(out.current!.resume).toBeNull()
    expect(input.fit).not.toHaveBeenCalled()
    expect(out.current!.follow).toBeUndefined()
    // A board the published version lacks retires at once.
    const shown = render(<Canvas builds={builds} callId="c" view={view({ published: true })} out={out} />)
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
    // Another call shown in the same view retires its own drafts.
    act(() => {
      builds.report(report('d'))
      builds.report(report('d', { phase: 'failed' }))
      advance(8000)
    })
    shown.rerender(<Canvas builds={builds} callId="d" view={view({ published: true })} out={out} />)
    expect(builds.call('d')!.streamBoards.size).toBe(1)
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
  })

  it('draws nothing before the Host\'s board defaults arrive, and drafts no frame for a board the call has not written', async () => {
    const time = fakeClock()
    const builds = new LiveBuilds({
      openCall: vi.fn(), settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(createSnapshotStore<unknown>(true)),
      defaults: () => new Promise(() => {}), clock: time.clock, reducedMotion: () => false, palette: BUILD_PALETTE,
    })
    builds.report(report('c'))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    render(<Canvas builds={builds} callId="c" view={view()} out={out} />)
    expect(out.current!.draft.boards).toEqual([])
    expect(out.current!.layer({ id: 'main', name: 'Main', kind: 'html', entry: 'index.html', width: 1, height: 1, x: 0, y: 0 })).toBeNull()
    expect(builds.call('c')!.streamBoards.size).toBe(0)
  })
})

describe('edit', () => {
  it('shows the newest live edit of the artifact on screen, with no board waiting for its frame', async () => {
    const { builds } = await registry()
    const board: ArtifactBoard = { id: 'home', name: 'Home', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }
    builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: 'art_a' }) }))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const shown = render(<Canvas builds={builds} callId={undefined} id="art_a" out={out}
      view={view({ base: { boards: [board], files: new Map() }, shown: new Set(['home']) })} />)
    expect(out.current!.draft.boards.map(item => item.id)).toEqual(['home'])
    expect(out.current!.pending.size).toBe(0)
    expect(shown.container.querySelector('[data-board="home"] [data-draft]')).not.toBeNull()
    // Labels of a board outside the stream still get avatars.
    expect(out.current!.labelExtra({ ...board, id: 'other' })).not.toBeNull()
    shown.rerender(<Canvas builds={builds} callId={undefined} id={undefined} view={view()} out={out} />)
    expect(out.current).toBeUndefined()
  })
})
