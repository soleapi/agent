// @vitest-environment jsdom
/** A view's live calls: their draft frames over the published ones, the boards waiting for their frame, and the camera. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CallText } from '../src/client/build/draft.ts'
import { createBuildAnimation, LiveBuilds, type CallReport } from '../src/client/build/live.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import type { DraftFrameProps } from '../src/client/DraftFrame.tsx'
import type { FrameHub } from '../src/client/frame/bridge.ts'
import { useLiveCalls, useLiveCanvas, type LiveCanvas, type LiveCanvasInput } from '../src/client/LiveCanvas.tsx'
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

type ViewInput = Omit<LiveCanvasInput, 'live' | 'builds' | 't'>

/** A canvas that shows what the hook returns: each draft board's layer and label extra, the overlay, and the buttons. */
function Canvas({ builds, callId, id, view, out, published }: {
  builds: LiveBuilds | undefined
  callId: string | undefined
  id?: string | undefined
  view: ViewInput
  out: { current: LiveCanvas | undefined }
  /** The published boards on the canvas, in place of the view's call's drafts. */
  published?: readonly ArtifactBoard[] | undefined
}) {
  const calls = useLiveCalls(builds, callId, id)
  const live = useLiveCanvas(calls === undefined || builds === undefined ? undefined : { ...view, builds, live: calls, t })
  out.current = live
  if (live === undefined) return null
  const boards: readonly ArtifactBoard[] = published ?? live.draft.boards
  return (
    <div>
      {boards.map(board => <section key={board.id} data-board={board.id}>{live.labelExtra(board)}{live.layer(board)}</section>)}
      {live.overlay}
      {live.controls}
      {live.placeholder}
    </div>
  )
}

function view(fields: Partial<ViewInput> = {}): ViewInput {
  return {
    base: undefined, version: undefined, shown: new Set(), loaded: new Set(), hub: {} as FrameHub, theme: 'light',
    boxes: () => new Map([['main', { x: 0, y: 0, width: 1280, height: 800 }]]), zoom: () => 0.5, onPageSize: vi.fn(),
    fit: vi.fn(), scan: vi.fn(async () => undefined), ...fields,
  }
}

describe('creation', () => {
  it('draws the board while the call streams, covers its draft until it is written, and crossfades to the published board', async () => {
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
    const { link, revealed } = fakeLink()
    act(() => {
      frames.at(-1)!.handle.attach(link)
      frames.at(-1)!.handle.onUnits({ units: [unit('0:p', 0)], removed: [] })
      advance(1500)
    })
    expect(out.current!.pending.size).toBe(0)
    // The board shows the file being written over its covered draft, and no unit is drawn yet.
    expect(shown.container.querySelector('[data-board="main"] [data-held]')?.textContent).toBe('Writing index.html…')
    expect(link.reveal).not.toHaveBeenCalled()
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
    expect([call.stream!.finished, revealed()]).toEqual([true, ['0:p']])
    expect(shown.container.querySelector('[data-held]')).toBeNull()
    expect(input.fit).toHaveBeenCalledTimes(1)
    expect(out.current!.follow).toBeUndefined()
    expect(shown.container.querySelector('[data-build-overlay]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Skip animation' })).toBeNull()
    // The draft stays until its version shows and the published board loads, then fades out.
    shown.rerender(<Canvas builds={builds} callId="c" view={{ ...input, shown: new Set(['main']), loaded: new Set(['main']) }} out={out} />)
    expect(shown.container.querySelector('[data-fading]')).toBeNull()
    const published = view({ ...input, version: 1, shown: new Set(['main']) })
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
    expect(out.current!.controls).toBeNull()
    expect(input.fit).not.toHaveBeenCalled()
    expect(out.current!.follow).toBeUndefined()
    // A failed call's drafts stay on its own canvas.
    const failed = render(<Canvas builds={builds} callId="c" view={view({ version: 1 })} out={out} />)
    expect(failed.container.querySelector('[data-fading]')).toBeNull()
    failed.unmount()
    // A board the published version lacks retires at once.
    act(() => {
      builds.report(report('p'))
    })
    const shown = render(<Canvas builds={builds} callId="p" view={view({ version: 2 })} out={out} />)
    act(() => {
      builds.report(report('p', { phase: 'published', published: { id: 'art_p', version: 2 } }))
      advance(8000)
    })
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
    // Another call shown in the same view retires its own drafts.
    act(() => {
      builds.report(report('d'))
      builds.report(report('d', { phase: 'published', published: { id: 'art_d', version: 3 } }))
      advance(8000)
    })
    shown.rerender(<Canvas builds={builds} callId="d" view={view({ version: 3 })} out={out} />)
    expect(builds.call('d')!.streamBoards.size).toBe(1)
    // A call published before a view showed it draws its board's frame first.
    expect(shown.container.querySelector('[data-fading]')).toBeNull()
    act(() => { advance(8000) })
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
  })

  it('says the call is being written until it names a board, then draws the named boards covered', async () => {
    const { builds, advance } = await registry()
    builds.report(report('c', { text: text({ written: new Map(), writing: undefined }) }))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const shown = render(<Canvas builds={builds} callId="c" view={view()} out={out} />)
    expect([out.current!.draft.boards, screen.getByRole('status').textContent]).toEqual([[], 'Writing…'])
    act(() => { builds.report(report('c', { text: text({ written: new Map([['styles.css', 'h1{']]), writing: 'styles.css' }) })) })
    expect(screen.getByRole('status').textContent).toBe('Writing styles.css…')
    // Boards named before their entry is written show at once, each covered.
    const boards = [{ id: 'desktop', entry: 'index.html' }, { id: 'phone', entry: 'phone.html', width: 390, height: 844 }]
    act(() => { builds.report(report('c', { text: text({ written: new Map(), writing: undefined, boards }) })) })
    act(() => { advance(3000) })
    expect([screen.queryByRole('status'), [...builds.call('c')!.streamBoards.keys()], out.current!.pending.size]).toEqual([null, ['desktop', 'phone'], 0])
    expect([...shown.container.querySelectorAll('[data-held]')].map(layer => layer.textContent)).toEqual(['Writing…', 'Writing…'])
    act(() => { builds.report(report('c', { text: text({ written: new Map([['styles.css', 'h1{']]), writing: 'styles.css', boards }) })) })
    expect([...shown.container.querySelectorAll('[data-held]')].map(layer => layer.textContent)).toEqual(['Writing styles.css…', 'Writing styles.css…'])
    // No writing state once the call ended, or for an edit.
    act(() => { builds.report(report('f', { text: text({ written: new Map(), writing: undefined }) })) })
    shown.rerender(<Canvas builds={builds} callId="f" view={view()} out={out} />)
    expect(screen.getByRole('status').textContent).toBe('Writing…')
    act(() => { builds.report(report('f', { phase: 'failed' })) })
    expect(screen.queryByRole('status')).toBeNull()
    act(() => { builds.report(report('e', { text: text({ toolName: 'artifact_edit', artifact: 'art_e', written: new Map(), writing: undefined }) })) })
    shown.rerender(<Canvas builds={builds} callId={undefined} id="art_e" view={view()} out={out} />)
    expect(screen.queryByRole('status')).toBeNull()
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

describe('calls in a row', () => {
  const main: ArtifactBoard = { id: 'main', name: 'Site', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }

  /** A creation drawing six units, published as version 1, then an edit that writes the same page whole. */
  async function twoCalls(scan: LiveCanvasInput['scan'] = vi.fn(async () => undefined)) {
    const { builds, advance } = await registry()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    builds.report(report('a'))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const base = { boards: [main], files: new Map([['index.html', '<h1>Hi</h1>']]) }
    const shown = render(<Canvas builds={builds} callId="a" id="art_a" view={view()} out={out} />)
    const first = fakeLink()
    act(() => {
      frames.at(-1)!.handle.attach(first.link)
      frames.at(-1)!.handle.onUnits({ units: Array.from({ length: 6 }, (_value, index) => unit(`${String(index)}:p`, index * 40)), removed: [] })
      advance(1000)
      builds.report(report('a', { phase: 'published', published: { id: 'art_a', version: 1 } }))
    })
    const onScreen = view({ base, version: 1, shown: new Set(['main']), loaded: new Set(['main']), scan })
    shown.rerender(<Canvas builds={builds} callId="a" id="art_a" view={onScreen} out={out} />)
    act(() => { advance(500) })
    act(() => {
      builds.report(report('b', { text: text({ toolName: 'artifact_edit', artifact: 'art_a', written: new Map([['index.html', '<h1>Hello</h1>']]) }) }))
    })
    return { builds, advance, out, shown, first, onScreen }
  }

  it('draws the later call\'s section once it is written and the earlier call finished, keeping the board meanwhile', async () => {
    const { builds, advance, out, shown, first, onScreen } = await twoCalls()
    const a = builds.call('a')!
    const b = builds.call('b')!
    // The edit joined the drawing of its artifact as soon as it named it.
    expect(b.stream!.stage).toBe(a.stream!.stage)
    const layers = (): (string | null)[][] => [...shown.container.querySelectorAll('[data-board="main"] > div')]
      .map(layer => [layer.getAttribute('data-waiting'), layer.getAttribute('data-held')])
    expect(layers()).toEqual([[null, null], ['true', 'true']])
    expect(b.streamBoards.get('main')!.board).toBe('main')
    const second = fakeLink()
    act(() => {
      frames.findLast(props => props.artifact === 'b')!.handle.attach(second.link)
      frames.findLast(props => props.artifact === 'b')!.handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40)], removed: [] })
    })
    // While the edit is written, the creation keeps drawing; the creation's draft keeps hiding what it has not drawn.
    act(() => { advance(2000) })
    expect([first.revealed().length < 6, second.revealed()]).toEqual([true, []])
    expect(screen.getByRole('button', { name: 'Skip animation' })).toBeDefined()
    while (!a.stream!.finished) act(() => { advance(100) })
    expect(first.revealed()).toHaveLength(6)
    // The board keeps showing the creation's drawing while the edit is still written; the edit's draft stays hidden.
    act(() => { advance(2000) })
    expect([layers(), second.revealed()]).toEqual([[[null, null], ['true', 'true']], []])
    act(() => {
      builds.report(report('b', { written: true, text: b.text }))
      advance(500)
    })
    // Once written and planned, the edit's draft paints under the creation's drawing for two display frames, then
    // shows, and the same cursors draw its units.
    expect(layers()).toEqual([[null, null], [null, null]])
    act(() => { advance(50) })
    expect(layers()).toEqual([[null, null]])
    act(() => {
      builds.report(report('b', { phase: 'published', published: { id: 'art_a', version: 2 }, text: b.text }))
      advance(10_000)
    })
    expect(second.revealed()).toEqual(['0:p', '1:p'])
    shown.rerender(<Canvas builds={builds} callId="a" id="art_a" view={{ ...onScreen, version: 2 }} out={out} />)
    expect(shown.container.querySelector('[data-fading]')).not.toBeNull()
  })

  it('never covers a board that showed a page with a held draft, and keeps its published page until the draft is ready', async () => {
    const { builds, advance, shown, out, onScreen } = await twoCalls()
    const b = builds.call('b')!
    while (!builds.call('a')!.stream!.finished) act(() => { advance(100) })
    act(() => {
      builds.report(report('b', { phase: 'published', published: { id: 'art_a', version: 2 }, text: b.text }))
    })
    shown.rerender(<Canvas builds={builds} callId="a" id="art_a" view={{ ...onScreen, version: 2, loaded: new Set() }} out={out} />)
    // The held draft stays hidden, with no white cover over the page the board showed, and the published frame keeps
    // the page it showed before its next document.
    const held = shown.container.querySelector('[data-held]')!
    expect(held.getAttribute('data-waiting')).toBe('true')
    expect(out.current!.defer('main')).toBe(true)
    act(() => { advance(2100) })
    // Planned, the draft paints for two display frames before the published frame may take the new document.
    expect(shown.container.querySelector('[data-held]')).toBeNull()
    act(() => { advance(100) })
    expect(out.current!.defer('main')).toBe(false)
  })

  it('keeps the earlier call\'s drawing on the board until the later call\'s draft painted the unchanged parts', async () => {
    const scan = vi.fn(async () => [unit('0:p', 0)])
    const { builds, advance, shown } = await twoCalls(scan)
    await act(async () => {})
    // The edit rewrites the published page whole, so it compares its draft with that page.
    expect(scan).toHaveBeenCalledWith('main')
    const a = builds.call('a')!
    const b = builds.call('b')!
    const second = fakeLink()
    act(() => {
      frames.findLast(props => props.artifact === 'b')!.handle.attach(second.link)
      frames.findLast(props => props.artifact === 'b')!.handle.onUnits({ units: [unit('0:p', 0), unit('1:p', 40)], removed: [] })
    })
    while (!a.stream!.finished) act(() => { advance(100) })
    const layers = (): (string | null)[][] => [...shown.container.querySelectorAll('[data-board="main"] > div')]
      .map(layer => [layer.getAttribute('data-waiting'), layer.getAttribute('data-under')])
    // The creation finished drawing, yet its drawing stays shown over the edit's hidden, held draft.
    expect(layers()).toEqual([[null, null], ['true', null]])
    act(() => {
      builds.report(report('b', { written: true, text: b.text }))
      advance(416)
    })
    // Planned, the edit's draft shows the unchanged part at once and paints under the creation's drawing.
    expect([layers(), second.revealed()]).toEqual([[[null, null], [null, 'true']], ['0:p']])
    act(() => { advance(50) })
    // Painted, it takes the board over, and the cursors draw only the changed part.
    expect(layers()).toEqual([[null, null]])
    act(() => { advance(10_000) })
    expect(second.revealed()).toEqual(['0:p', '1:p'])
  })

  it('holds a page that links a stylesheet the artifact lacks until a later call writes it, then draws its styled units', async () => {
    const { builds, advance } = await registry()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const page = '<link rel="stylesheet" href="styles.css"><h1>Hi</h1>'
    builds.report(report('a', { text: text({ written: new Map([['index.html', page]]) }) }))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const shown = render(<Canvas builds={builds} callId="a" id="art_a" view={view()} out={out} />)
    const a = builds.call('a')!
    const { link, revealed } = fakeLink()
    act(() => {
      frames.at(-1)!.handle.attach(link)
      frames.at(-1)!.handle.onUnits({ units: [unit('0:h1', 0)], removed: [] })
      builds.report(report('a', { written: true, text: a.text }))
    })
    act(() => { advance(5000) })
    // Written, but its stylesheet is missing: the board stays covered and nothing of the page is drawn.
    expect([a.stream!.waiting('main'), revealed()]).toEqual([true, []])
    expect(shown.container.querySelector('[data-held]')).not.toBeNull()
    const base = { boards: [main], files: new Map([['index.html', page]]) }
    act(() => { builds.report(report('a', { phase: 'published', written: true, text: a.text, published: { id: 'art_a', version: 1 } })) })
    const onScreen = view({ base, version: 1, shown: new Set(['main']), loaded: new Set(['main']) })
    shown.rerender(<Canvas builds={builds} callId="a" id="art_a" view={onScreen} out={out} published={[main]} />)
    // The next call writes the stylesheet; the cover names it while it is written.
    act(() => {
      builds.report(report('b', { text: text({ toolName: 'artifact_edit', artifact: 'art_a', written: new Map([['styles.css', 'h1{font-size:64px}']]), writing: 'styles.css' }) }))
      advance(3000)
    })
    expect(shown.container.querySelector('[data-held]')?.textContent).toBe('Writing styles.css…')
    expect(frames.findLast(props => props.artifact === 'a')!.files.has('styles.css')).toBe(false)
    expect(revealed()).toEqual([])
    act(() => { builds.report(report('b', { written: true, text: builds.call('b')!.text })) })
    // Its completion gives the held page the stylesheet; the page reflows, and its styled units are drawn.
    expect(frames.findLast(props => props.artifact === 'a')!.files.get('styles.css')).toBe('h1{font-size:64px}')
    const styled = { ...unit('0:h1', 0), height: 80 }
    const rects: number[] = []
    act(() => {
      frames.findLast(props => props.artifact === 'a')!.handle.onUnits({ units: [styled], removed: [] })
      for (let step = 0; step < 400 && revealed().length === 0; step++) {
        advance(16)
        for (const item of a.stream!.stage.current?.units ?? []) if (item.id !== '#board') rects.push(item.rect.height)
      }
    })
    // The box is dragged to the styled height, 80, with the drag's small overshoot, never to the unstyled 30.
    expect(revealed()).toEqual(['0:h1'])
    expect(Math.max(...rects)).toBeGreaterThanOrEqual(80)
    expect(Math.max(...rects)).toBeLessThan(84)
  })

  it('names the file being written over a script-built page whose frame cannot report its units', async () => {
    const { builds } = await registry()
    builds.report(report('a', { text: text({ written: new Map([['index.html', '<div id="root"></div><script src="app.js"></script>']]), writing: 'app.js' }) }))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    const shown = render(<Canvas builds={builds} callId="a" view={view()} out={out} />)
    expect(shown.container.querySelector('[data-held]')?.textContent).toBe('Writing app.js…')
    act(() => { frames.at(-1)!.handle.onMalformed() })
    expect(builds.call('a')!.stream!.waiting('main')).toBe(false)
    shown.rerender(<Canvas builds={builds} callId="a" view={view()} out={out} />)
    expect(shown.container.querySelector('[data-held]')).toBeNull()
    expect(shown.container.textContent).toContain('Writing app.js…')
  })

  it('draws a page whose linked stylesheet never comes once its turn ends', async () => {
    const { builds, advance } = await registry()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    builds.report(report('a', { text: text({ written: new Map([['index.html', '<link rel="stylesheet" href="styles.css"><h1>Hi</h1>']]) }) }))
    const out: { current: LiveCanvas | undefined } = { current: undefined }
    render(<Canvas builds={builds} callId="a" view={view()} out={out} />)
    const a = builds.call('a')!
    const { link, revealed } = fakeLink()
    act(() => {
      frames.at(-1)!.handle.attach(link)
      frames.at(-1)!.handle.onUnits({ units: [unit('0:h1', 0)], removed: [] })
      builds.report(report('a', { written: true, text: a.text }))
    })
    act(() => { advance(3000) })
    expect(revealed()).toEqual([])
    act(() => {
      builds.endTurn('s')
      advance(8000)
    })
    expect(revealed()).toEqual(['0:h1'])
  })

  it('skips every animation of the artifact at once', async () => {
    const { builds, out, shown, first } = await twoCalls()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Skip animation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }))
    expect(builds.call('a')!.stream!.finished).toBe(true)
    expect(builds.call('b')!.stream!.finished).toBe(true)
    expect(first.link.endBuild).toHaveBeenCalledTimes(1)
    expect(out.current!.controls).toBeNull()
    expect(shown.container.querySelector('[data-build-overlay]')).toBeNull()
  })
})
