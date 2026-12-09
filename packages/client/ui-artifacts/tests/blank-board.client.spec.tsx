// @vitest-environment jsdom
/**
 * A board that showed a page never shows a blank or held document afterwards: through a creation, an edit's replay,
 * the wait for the next call, Skip animation, and the canvas mounted again after filling the panel or the code tab.
 * The view runs with the real live calls, canvas, draft frames, and published frames over a hub whose links record
 * what the build sent each document, so a held page is one built for a replay whose link got no reveal and no end.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ArtifactBoard, ArtifactSnapshot } from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import type { CallText } from '../src/client/build/draft.ts'
import { createBuildAnimation, LiveBuilds, type CallReport } from '../src/client/build/live.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import type { BuildUnit } from '../src/client/build/units.ts'
import type { FrameBuildHandlers, FrameLink } from '../src/client/frame/bridge.ts'
import { en } from '../src/client/locales.ts'
import { fakeClock, unit } from './build-fixture.client.ts'
import { fakeData, hello, ID, LIMIT, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

/** Display frames of the browser, which published frames wait for before they take over. */
let paints: FrameRequestCallback[] = []

beforeEach(() => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { paints.push(callback); return paints.length })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  let urls = 0
  URL.createObjectURL = vi.fn(() => { urls += 1; return `blob:${String(urls)}` })
  URL.revokeObjectURL = vi.fn()
  HTMLElement.prototype.setPointerCapture = () => {}
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 })
  window.matchMedia = () => ({ matches: false }) as Partial<MediaQueryList> as MediaQueryList
})
afterEach(() => {
  cleanup()
  paints = []
  vi.restoreAllMocks()
})

const PAGE = '<h1>Inkwell</h1><p>Hero</p>'
const DESKTOP: ArtifactBoard = { id: 'desktop', name: 'Desktop', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }
const PHONE: ArtifactBoard = { id: 'phone', name: 'Phone', kind: 'html', entry: 'index.html', width: 390, height: 800, x: 1360, y: 0 }
const BOARDS = ['desktop', 'phone'] as const
const HERO = [unit('0:h1', 0), unit('1:p', 40)]
const FEATURES = [...HERO, unit('2:p', 80)]

function text(fields: Partial<CallText> = {}): CallText {
  return {
    toolName: 'artifact_create', title: 'Inkwell', artifact: undefined, written: new Map([['index.html', PAGE]]),
    writing: 'index.html', boards: [DESKTOP, PHONE], filesEnded: true, edits: false, ...fields,
  }
}

/** An edit by `old_text` and `new_text`, which drafts nothing and is replayed once published. */
const REPLACE = text({ toolName: 'artifact_edit', artifact: ID, written: new Map(), writing: undefined, boards: [], edits: true })

/** An edit that writes the page whole, which draws its draft. */
function rewrite(html: string): CallText {
  return text({ toolName: 'artifact_edit', artifact: ID, written: new Map([['index.html', html]]), boards: [] })
}

function report(callId: string, fields: Partial<CallReport> = {}): CallReport {
  return { callId, sessionId: 's', phase: 'running', written: false, text: text(), ...fields }
}

function by(callId: string, version: number, html: string): ArtifactSnapshot {
  const base = snapshot(version, [DESKTOP, PHONE], { 'index.html': html })
  return { ...base, version: { ...base.version, author: { kind: 'agent', sessionId: 's', callId } } }
}

/** A document the hub connected: its frame, its link, the build handlers it reports to, and its kind. */
interface Connected {
  readonly frame: HTMLIFrameElement
  readonly link: FrameLink
  readonly handlers: FrameBuildHandlers | undefined
  /** A published page built held for a replay. */
  readonly held: boolean
  readonly draft: boolean
}

async function setup(versions: Record<number, ArtifactSnapshot>) {
  const time = fakeClock()
  const builds = new LiveBuilds({
    openCall: vi.fn(), settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(createSnapshotStore<unknown>(true)),
    defaults: async () => ({ width: 1280, height: 800, gap: 80 }), clock: time.clock, reducedMotion: () => false, palette: BUILD_PALETTE,
  })
  builds.boardDefaults()
  await vi.waitFor(() => { expect(builds.boardDefaults()).toBeDefined() })
  const fake = fakeData(versions)
  const connected: Connected[] = []
  /** Record the documents connected since the last call. */
  const wire = (): void => {
    for (const [index, [, target, , access, handlers]] of fake.connect.mock.calls.entries()) {
      const link = fake.connect.mock.results[index]!.value as FrameLink
      if (connected.some(item => item.link === link)) continue
      const frame = [...document.querySelectorAll('iframe')].find(item => item.contentWindow === target)!
      connected.push({ frame, link, handlers, held: access.mode === 'interactive' && handlers !== undefined, draft: access.mode === 'read-only' })
    }
  }
  /** Let `ms` pass in display frames of the build clock and the browser. */
  const step = (ms: number): void => {
    act(() => {
      for (let at = 0; at < ms; at += 16) {
        time.advance(16)
        const due = paints
        paints = []
        for (const callback of due) callback(0)
      }
    })
    wire()
  }
  /** Connect every frame not connected yet, as its runtime does while it parses, and finish a published frame's load. */
  const open = (): void => {
    for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[data-artifact-board]')) {
      if (frame.dataset.opened !== undefined) continue
      frame.dataset.opened = ''
      act(() => {
        hello(frame)
        if (frame.dataset.draft === undefined) fireEvent.load(frame)
      })
    }
    wire()
  }
  /** Report units from every connected draft frame, or from every connected published page built held. */
  const report = (draft: boolean, units: readonly BuildUnit[]): void => {
    for (const item of connected.filter(entry => entry.draft === draft && entry.handlers !== undefined)) {
      act(() => { item.handlers!.onUnits({ units, removed: [] }) })
    }
  }
  /** Whether the link of a document built held got neither a reveal nor the build's end. */
  const holds = (frame: HTMLIFrameElement): boolean => {
    const item = connected.find(entry => entry.frame === frame)
    if (item === undefined) return true
    return item.held && vi.mocked(item.link.reveal).mock.calls.length === 0 && vi.mocked(item.link.endBuild).mock.calls.length === 0
  }
  /**
   * What a board shows on top: a visible draft layer's page, or else the published document on screen, which is the
   * one kept over a newer one while that one waits. Each is described by what keeps it from showing a page.
   */
  const shows = (board: string): string => {
    // A board on the canvas is a section; the board filling the panel is the only board in the document.
    const frames = [...(document.querySelector(`[data-board="${board}"]`) ?? document).querySelectorAll('iframe')]
    const draft = frames.find((frame) => {
      const layer = frame.parentElement!
      return frame.dataset.draft !== undefined && layer.dataset.waiting === undefined && layer.dataset.under === undefined
        && layer.dataset.fading === undefined
    })
    if (draft !== undefined) return draft.parentElement!.dataset.held !== undefined ? 'covered draft' : holds(draft) ? 'unconnected draft' : 'draft'
    const published = frames.find(frame => frame.dataset.outgoing !== undefined) ?? frames.find(frame => frame.dataset.draft === undefined)
    if (published === undefined) return 'nothing'
    if (published.style.visibility === 'hidden') return 'hidden page'
    return holds(published) ? 'held page' : 'page'
  }
  const pages = (): string[] => BOARDS.map(shows)
  return { builds, ...fake, step, open, report, shows, pages, connected }
}

it('keeps both boards on their pages from a creation through an edit\'s replay, the wait for the next call, Skip, and the canvas mounted again', async () => {
  const { builds, data, step, open, report: units, pages, shows, connected } = await setup({
    1: by('c', 1, PAGE),
    2: by('e1', 2, `${PAGE}<p>Features</p>`),
  })
  builds.report(report('c'))
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={undefined} head={undefined} callId="c" builds={builds} data={data} t={t} />)
  open()
  units(true, HERO)
  act(() => { builds.report(report('c', { written: true })) })
  step(4000)
  expect(pages()).toEqual(['draft', 'draft'])
  act(() => { builds.report(report('c', { phase: 'published', written: true, published: { id: ID, version: 1 } })) })
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} callId="c" builds={builds} data={data} t={t} />)
  await screen.findAllByTitle('Desktop')
  open()
  step(400)
  expect(pages()).toEqual(['page', 'page'])

  // The next section is an edit by text replacement: the published page answers the scan, and the edited version replays.
  for (const item of connected) vi.mocked(item.link.scan).mockResolvedValue(HERO)
  act(() => { builds.report(report('e1', { text: REPLACE })) })
  act(() => { builds.report(report('e1', { text: REPLACE, written: true, phase: 'published', published: { id: ID, version: 2 } })) })
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} callId="c" builds={builds} data={data} t={t} />)
  await vi.waitFor(() => { expect(document.querySelectorAll('iframe[data-outgoing]')).toHaveLength(2) })
  open()
  expect(pages()).toEqual(['page', 'page'])
  units(false, FEATURES)
  step(500)
  expect(pages()).toEqual(['page', 'page'])

  // The model writes the next call, which joins the drawing, so the cursors wait for its units.
  act(() => { builds.report(report('e2', { text: REPLACE })) })
  step(20_000)
  expect(screen.getByRole('button', { name: en.buildSkip })).toBeTruthy()
  expect(pages()).toEqual(['page', 'page'])

  // Filling the panel and returning to the canvas mounts the frames again, after the replay ended.
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  open()
  expect(shows('desktop')).toBe('page')
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  open()
  expect(pages()).toEqual(['page', 'page'])
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  fireEvent.click(screen.getByRole('tab', { name: en.preview }))
  open()
  expect(pages()).toEqual(['page', 'page'])
  fireEvent.click(screen.getByRole('button', { name: en.buildSkip }))
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  open()
  expect(pages()).toEqual(['page', 'page'])
})

it('ends the hold of a page mounted again while its replay draws, before anything was revealed', async () => {
  const { builds, data, step, open, report: units, pages } = await setup({
    1: by('c', 1, PAGE),
    2: by('e1', 2, `${PAGE}<p>Features</p>`),
  })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
  await screen.findAllByTitle('Desktop')
  open()
  step(100)
  act(() => { builds.report(report('e1', { text: REPLACE })) })
  act(() => { builds.report(report('e1', { text: REPLACE, written: true, phase: 'published', published: { id: ID, version: 2 } })) })
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} builds={builds} data={data} t={t} />)
  await vi.waitFor(() => { expect(document.querySelectorAll('iframe[data-outgoing]')).toHaveLength(2) })
  open()
  // No scan answered, so every unit replays and none shows at once.
  units(false, FEATURES)
  step(420)
  expect(builds.call('e1')!.replay!.finished).toBe(false)
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  open()
  expect(pages()).toEqual(['page', 'page'])
})

it('keeps a board on its published page when the canvas mounts again while the next call\'s draft waits to be written', async () => {
  const { builds, data, step, open, pages } = await setup({ 1: by('c', 1, PAGE) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
  await screen.findAllByTitle('Desktop')
  open()
  step(100)
  expect(pages()).toEqual(['page', 'page'])
  act(() => { builds.report(report('e1', { text: rewrite(`${PAGE}<p>Feat`) })) })
  open()
  step(100)
  expect(pages()).toEqual(['page', 'page'])
  fireEvent.click(screen.getByRole('tab', { name: en.viewFill }))
  fireEvent.click(screen.getByRole('tab', { name: en.viewCanvas }))
  open()
  step(100)
  expect(pages()).toEqual(['page', 'page'])
})

it('keeps a finished call\'s draft over its board until the version it published shows, after a later call becomes the view\'s call', async () => {
  const { builds, data, step, open, report: units, pages } = await setup({
    1: by('c', 1, PAGE),
    2: by('e1', 2, `${PAGE}<p>Features</p>`),
  })
  const view = render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} builds={builds} data={data} t={t} />)
  await screen.findAllByTitle('Desktop')
  open()
  step(100)
  const edit = rewrite(`${PAGE}<p>Features</p>`)
  act(() => { builds.report(report('e1', { text: edit })) })
  open()
  units(true, FEATURES)
  act(() => { builds.report(report('e1', { text: edit, written: true })) })
  step(8000)
  expect(builds.call('e1')!.stream!.finished).toBe(true)
  expect(pages()).toEqual(['draft', 'draft'])
  act(() => { builds.report(report('e1', { text: edit, written: true, phase: 'published', published: { id: ID, version: 2 } })) })
  view.rerender(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={2} builds={builds} data={data} t={t} />)
  await vi.waitFor(() => { expect(document.querySelectorAll('iframe[data-outgoing]')).toHaveLength(2) })
  // No call is live once the edit's drawing ended and its version loaded; its drafts stay until that version shows.
  expect(pages()).toEqual(['draft', 'draft'])
  // The next call enters before the published version's frames loaded.
  act(() => { builds.report(report('e2', { text: REPLACE })) })
  expect(pages()).toEqual(['draft', 'draft'])
  open()
  step(100)
  expect(pages()).toEqual(['page', 'page'])
})
