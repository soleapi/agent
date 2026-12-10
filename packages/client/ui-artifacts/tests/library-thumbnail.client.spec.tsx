// @vitest-environment jsdom
/** Library cards show their first board as an image, an excerpt, or a read-only page miniature that loads lazily and in bounded numbers. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ArtifactId, ArtifactRecord, ArtifactSnapshot } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ArtifactFrame } from '../src/client/ArtifactFrame.tsx'
import { LibraryPage, type LibraryPageProps } from '../src/client/LibraryPage.tsx'
import type { LibrarySnapshot } from '../src/client/library-source.ts'
import { LibraryThumbnail } from '../src/client/LibraryThumbnail.tsx'
import { PreviewCache, ThumbnailSlots } from '../src/client/thumbnail.ts'
import { board, fakeData, hello, observers, snapshot, t, themeSource } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))
vi.mock('../src/client/frame/fonts/font-archivo.ts', () => ({ default: '/*! Archivo notice */@font-face{font-family:"Archivo"}' }))

/** IntersectionObserver stand-in whose targets the spec moves in and out of view. */
class Observer {
  static readonly all = new Set<Observer>()
  readonly targets = new Set<Element>()
  constructor(private readonly callback: IntersectionObserverCallback, readonly options?: IntersectionObserverInit) {}
  observe(target: Element): void { this.targets.add(target); Observer.all.add(this) }
  disconnect(): void { this.targets.clear(); Observer.all.delete(this) }
  /**
   * Report targets entering or leaving the observed area: with `edge`, only that of the observers of the visible area
   * itself, which take no margin; otherwise that of every observer.
   */
  static show(targets: readonly Element[], isIntersecting = true, edge = false): void {
    act(() => {
      for (const observer of [...Observer.all].filter(each => !edge || each.options === undefined)) {
        const entries = targets.filter(target => observer.targets.has(target))
          .map(target => ({ target, isIntersecting }) as IntersectionObserverEntry)
        if (entries.length > 0) observer.callback(entries, observer as Pick<Observer, 'disconnect'> as IntersectionObserver)
      }
    })
  }
}

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
})
beforeEach(() => {
  Observer.all.clear()
  vi.stubGlobal('IntersectionObserver', Observer)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Wait until a query finds its element, then let the effects of that render run. */
async function present<T>(query: () => T | null): Promise<T> {
  const element = await vi.waitFor(() => {
    const found = query()
    if (found === null) throw new Error('not rendered yet')
    return found
  })
  await act(async () => {})
  return element
}

function record(id: string, kind: ArtifactRecord['kinds'][number], head = 1): ArtifactRecord {
  return { id: id as ArtifactId, title: `Title ${id}`, boards: 1, kinds: [kind], head, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1, layoutRevision: 0 }
}

/** The placeholder tile of every card here: the first letter of "Title …". */
const TILE = 'T'

const PAGE = (version: number): ArtifactSnapshot => snapshot(version, [{ ...board('main', 'html', 'index.html'), width: 1280, height: 800 }],
  { 'index.html': `<script>localStorage.setItem('k', 'v'); window.dsh.ask('hi')</script><h1>v${String(version)}</h1>` })

/** Render the library over artifacts whose snapshots `versions` returns by id and version. */
/** Place each thumbnail the given distance below the window's top edge. */
function place(thumb: (id: string) => HTMLElement, tops: Readonly<Record<string, number>>): void {
  for (const [id, top] of Object.entries(tops)) {
    thumb(id).getBoundingClientRect = () => ({ top, bottom: top + 120, left: 0, right: 236 }) as DOMRect
  }
}

function show(
  artifacts: readonly ArtifactRecord[], versions: (id: string, version: number) => ArtifactSnapshot | Promise<ArtifactSnapshot>,
  loads?: number, live?: number,
) {
  const fake = fakeData({})
  const snapshotOf = vi.fn(async (id: string, version?: number) => versions(id, version ?? 0))
  const data = { ...fake.data, snapshot: snapshotOf }
  let limits = { loads, live }
  const props = (list: readonly ArtifactRecord[]): LibraryPageProps => {
    const state: LibrarySnapshot = { artifacts: list, connected: true }
    return {
      t, data, pin: vi.fn(), remove: vi.fn(), openSession: undefined, startChat: undefined,
      useLibrary: <T,>(select: (value: LibrarySnapshot) => T) => select(state),
      useThumbnailLoads: <T,>(select: (value: number | undefined) => T) => select(limits.loads),
      useLiveThumbnails: <T,>(select: (value: number | undefined) => T) => select(limits.live),
      usePageHeightLimit: <T,>(select: (value: number | undefined) => T) => select(undefined), useTheme: themeSource('light'),
    } as Partial<LibraryPageProps> as LibraryPageProps
  }
  const view = render(<LibraryPage {...props(artifacts)} />)
  const card = (id: string) => screen.getByText(`Title ${id}`).closest('li')!
  const thumb = (id: string) => card(id).querySelector<HTMLElement>('[aria-hidden="true"]')!
  const update = (list: readonly ArtifactRecord[]): void => { view.rerender(<LibraryPage {...props(list)} />) }
  const rerenderLimits = (nextLoads: number, nextLive: number): void => {
    limits = { loads: nextLoads, live: nextLive }
    view.rerender(<LibraryPage {...props(artifacts)} />)
  }
  return { ...fake, data, snapshotOf, card, thumb, update, rerenderLimits }
}

it('shows an SVG as an image, a Markdown document as an excerpt, and keeps the card a keyboard-reachable button', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>'
  const lib = show([record('art_svg', 'svg'), record('art_md', 'markdown')], id => id === 'art_svg'
    ? snapshot(1, [board('art', 'svg', 'art.svg')], { 'art.svg': svg })
    : snapshot(1, [board('doc', 'markdown', 'notes.md')], { 'notes.md': '# Release notes\n\n- Faster *search*\n- Dark mode' }))
  expect(lib.thumb('art_svg').textContent).toBe(TILE)
  expect(lib.snapshotOf).not.toHaveBeenCalled()
  const observer = [...Observer.all][0]!
  expect(observer.options).toEqual({ rootMargin: '200px', scrollMargin: '200px' })
  Observer.show([lib.thumb('art_svg'), lib.thumb('art_md')])
  const image = await present(() => lib.thumb('art_svg').querySelector('img'))
  expect(image.getAttribute('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  expect(image.getAttribute('alt')).toBe('')
  await vi.waitFor(() => { expect(lib.thumb('art_md').textContent).toBe('Release notesFaster searchDark mode') })
  for (const id of ['art_svg', 'art_md']) {
    const thumb = lib.thumb(id)
    expect(thumb.hasAttribute('inert')).toBe(true)
    const button = within(lib.card(id)).getByRole('button', { name: new RegExp(`^Title ${id}`, 'u') })
    expect(button.contains(thumb)).toBe(false)
    button.focus()
    expect(document.activeElement).toBe(button)
  }
  fireEvent.error(image)
  expect(lib.thumb('art_svg').textContent).toBe(TILE)
  expect(lib.thumb('art_svg').querySelector('img')).toBeNull()
})

it('renders a page as an inert, scaled, read-only miniature that reports nothing to the Host', async () => {
  const lib = show([record('art_page', 'html')], (_id, version) => PAGE(version))
  Observer.show([lib.thumb('art_page')])
  const frame = await present(() => lib.thumb('art_page').querySelector('iframe'))
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
  expect(frame.getAttribute('tabindex')).toBe('-1')
  expect(frame.getAttribute('data-read-only')).toBe('true')
  expect(frame.style.colorScheme).toBe('light')
  expect(frame.style.pointerEvents).toBe('none')
  const box = frame.parentElement!
  expect(box.style.width).toBe('1280px')
  expect(box.style.height).toBe('800px')
  // Until the thumbnail is measured, the narrowest column's thumbnail is assumed: the page fills its width exactly.
  expect(box.style.transform).toBe('translateX(0px) scale(0.184375)')
  const thumb = lib.thumb('art_page')
  const resize = (width: number, height: number): void => {
    Object.defineProperties(thumb, {
      clientWidth: { value: width, configurable: true }, clientHeight: { value: height, configurable: true },
    })
    act(() => { for (const observer of observers.filter(each => each.targets.has(thumb))) observer.callback() })
  }
  // A wider column scales the page up to fill the width, from its top edge, with the rest cropped below.
  resize(320, 200)
  expect(box.style.transform).toBe('translateX(0px) scale(0.25)')
  resize(320, 200)
  resize(0, 0)
  expect(box.style.transform).toBe('translateX(0px) scale(0.25)')
  expect(box.hasAttribute('data-loaded')).toBe(false)
  expect(lib.thumb('art_page').textContent).toBe(TILE)
  act(() => { hello(frame); fireEvent.load(frame) })
  expect(lib.connect).toHaveBeenCalledWith('art_page', expect.anything(), 'nonce-fixed', { mode: 'read-only' })
  expect(box.hasAttribute('data-loaded')).toBe(true)
  expect(lib.data.reportProblems).not.toHaveBeenCalled()
  expect(lib.snapshotOf.mock.calls).toEqual([['art_page', 1]])
})

it('gives a page miniature the bundled fonts its page names', async () => {
  const documents: Blob[] = []
  URL.createObjectURL = vi.fn((blob: Blob) => { documents.push(blob); return 'blob:frame' })
  const lib = show([record('art_page', 'html')], () => snapshot(1, [board('main', 'html', 'index.html')],
    { 'index.html': '<h1 style="font-family: Archivo, system-ui">Hi</h1>' }))
  Observer.show([lib.thumb('art_page')])
  await present(() => lib.thumb('art_page').querySelector('iframe'))
  const page = new DOMParser().parseFromString(await documents.at(-1)!.text(), 'text/html')
  expect(page.querySelector('style')?.textContent).toBe('/*! Archivo notice */@font-face{font-family:"Archivo"}')
  URL.createObjectURL = vi.fn(() => 'blob:frame')
})

it('mounts at most the configured number of page miniatures at once and frees a slot on load, stop, or leaving the view', async () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5']
  const lib = show(ids.map(id => record(id, 'html')), (_id, version) => PAGE(version), 2)
  const frames = () => ids.filter(id => lib.thumb(id).querySelector('iframe') !== null)
  Observer.show(ids.map(lib.thumb))
  await vi.waitFor(() => { expect(frames()).toEqual(['p1', 'p2']) })
  await act(async () => {})
  act(() => { fireEvent.load(lib.thumb('p1').querySelector('iframe')!) })
  expect(frames()).toEqual(['p1', 'p2', 'p3'])
  // A second load means the page navigated itself: the frame goes, the placeholder stays, and the slot frees.
  const p2 = lib.thumb('p2').querySelector('iframe')!
  act(() => { hello(p2); fireEvent.load(p2); fireEvent.load(p2) })
  expect(frames()).toEqual(['p1', 'p3', 'p4'])
  expect(lib.thumb('p2').textContent).toBe(TILE)
  expect(lib.disconnect).toHaveBeenCalledTimes(1)
  Observer.show([lib.thumb('p3')], false)
  expect(frames()).toEqual(['p1', 'p4', 'p5'])
  Observer.show([lib.thumb('p1'), lib.thumb('p4'), lib.thumb('p5')], false)
  Observer.show([lib.thumb('p3')])
  expect(frames()).toEqual(['p3'])
  expect(lib.snapshotOf).toHaveBeenCalledTimes(5)
})

it('keeps at most the configured number of loaded page miniatures and gives a freed slot to the nearest visible card', async () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5']
  const lib = show(ids.map(id => record(id, 'html')), (_id, version) => PAGE(version), 4, 2)
  const frames = () => ids.filter(id => lib.thumb(id).querySelector('iframe') !== null)
  // p5 sits just below the window, p3 and p4 farther below; the others are inside it.
  place(lib.thumb, { p1: 0, p2: 0, p3: 2000, p4: 1500, p5: window.innerHeight + 10 })
  Observer.show(ids.map(lib.thumb))
  await vi.waitFor(() => { expect(frames()).toEqual(['p1', 'p2']) })
  await act(async () => {})
  for (const id of ['p1', 'p2']) act(() => { fireEvent.load(lib.thumb(id).querySelector('iframe')!) })
  // Loading slots are free, but the live cap holds: the other cards keep their placeholder.
  expect(frames()).toEqual(['p1', 'p2'])
  expect(lib.thumb('p3').textContent).toBe(TILE)
  Observer.show([lib.thumb('p1')], false)
  expect(frames()).toEqual(['p2', 'p5'])
  Observer.show([lib.thumb('p2')], false)
  expect(frames()).toEqual(['p4', 'p5'])
  // A card that comes back inside the view takes the slot of the card farthest outside it at once.
  Observer.show([lib.thumb('p1')])
  await act(async () => {})
  expect(frames()).toEqual(['p1', 'p5'])
  Observer.show([lib.thumb('p4')], false)
  expect(frames()).toEqual(['p1', 'p5'])
})

it('gives cards in view their miniatures before cards near it whose previews were read first, and holds 12 by default', async () => {
  const below = Array.from({ length: 12 }, (_, index) => `b${String(index + 1)}`)
  const visible = ['v1', 'v2']
  const ids = [...visible, ...below]
  let readVisible = (): void => {}
  const visibleRead = new Promise<void>((resolve) => { readVisible = resolve })
  const lib = show(ids.map(id => record(id, 'html')), async (id, version) => {
    if (visible.includes(id)) await visibleRead
    return PAGE(version)
  }, 16)
  const frames = () => ids.filter(id => lib.thumb(id).querySelector('iframe') !== null)
  const tops: Record<string, number> = {}
  for (const id of visible) tops[id] = 0
  for (const [index, id] of below.entries()) tops[id] = window.innerHeight + 10 * (index + 1)
  place(lib.thumb, tops)
  Observer.show(ids.map(lib.thumb))
  // The cards below the view read their previews first and take all twelve live slots.
  await vi.waitFor(() => { expect(frames()).toEqual(below) })
  readVisible()
  // The cards in view take the slots of the two cards farthest below it as soon as their previews arrive.
  await vi.waitFor(() => { expect(frames()).toEqual([...visible, ...below.slice(0, 10)]) })
  expect(lib.thumb('b12').textContent).toBe(TILE)
})

it('moves a live slot from a card scrolled out of view to a nearer waiting card', async () => {
  const ids = ['p1', 'p2', 'p3']
  const lib = show(ids.map(id => record(id, 'html')), (_id, version) => PAGE(version), 4, 2)
  const frames = () => ids.filter(id => lib.thumb(id).querySelector('iframe') !== null)
  place(lib.thumb, { p1: 0, p2: 0, p3: window.innerHeight + 100 })
  Observer.show(ids.map(lib.thumb))
  await vi.waitFor(() => { expect(frames()).toEqual(['p1', 'p2']) })
  await act(async () => {})
  // p1 scrolls above the view but stays within the loading margin, and p3 scrolls in.
  place(lib.thumb, { p1: -150, p2: 0, p3: 0 })
  Observer.show([lib.thumb('p1')], false, true)
  expect(frames()).toEqual(['p2', 'p3'])
  expect(lib.thumb('p1').textContent).toBe(TILE)
  // Crossing the edge again with nothing nearer waiting changes nothing.
  Observer.show([lib.thumb('p3')], true, true)
  expect(frames()).toEqual(['p2', 'p3'])
})

it('removes the farthest miniatures when the live limit drops and shows them again when it rises', async () => {
  const ids = ['p1', 'p2', 'p3']
  const lib = show(ids.map(id => record(id, 'html')), (_id, version) => PAGE(version), 1, 3)
  const frames = () => ids.filter(id => lib.thumb(id).querySelector('iframe') !== null)
  place(lib.thumb, { p1: 0, p2: 5000, p3: 0 })
  Observer.show(ids.map(lib.thumb))
  await vi.waitFor(() => { expect(frames()).toEqual(['p1']) })
  await act(async () => {})
  act(() => { fireEvent.load(lib.thumb('p1').querySelector('iframe')!) })
  expect(frames()).toEqual(['p1', 'p3'])
  act(() => { fireEvent.load(lib.thumb('p3').querySelector('iframe')!) })
  expect(frames()).toEqual(['p1', 'p2', 'p3'])
  lib.rerenderLimits(1, 1)
  expect(frames()).toEqual(['p1'])
  lib.rerenderLimits(1, 3)
  expect(frames()).toEqual(['p1', 'p3'])
  // A loading miniature whose loading slot is taken back waits for it again.
  lib.rerenderLimits(0, 3)
  expect(frames()).toEqual(['p1'])
  lib.rerenderLimits(1, 3)
  expect(frames()).toEqual(['p1', 'p3'])
})

it('reads a snapshot again only when the newest version changes and keeps the placeholder when it cannot', async () => {
  const lib = show([record('art_page', 'html', 1), record('art_gone', 'svg')], (id, version) => {
    if (id === 'art_gone') throw new Error('gone')
    return PAGE(version)
  })
  Observer.show([lib.thumb('art_page'), lib.thumb('art_gone')])
  await vi.waitFor(() => { expect(lib.thumb('art_page').querySelector('iframe')).not.toBeNull() })
  await vi.waitFor(() => { expect(lib.snapshotOf).toHaveBeenCalledTimes(2) })
  expect(lib.thumb('art_gone').textContent).toBe(TILE)
  lib.update([{ ...record('art_page', 'html', 1), title: 'Title art_page', updatedAt: 7 }, record('art_gone', 'svg')])
  Observer.show([lib.thumb('art_page')], false)
  Observer.show([lib.thumb('art_page')])
  expect(lib.snapshotOf.mock.calls.filter(([id]) => id === 'art_page')).toEqual([['art_page', 1]])
  lib.update([record('art_page', 'html', 2), record('art_gone', 'svg')])
  await vi.waitFor(() => { expect(lib.snapshotOf).toHaveBeenLastCalledWith('art_page', 2) })
  expect(lib.snapshotOf.mock.calls.filter(([id]) => id === 'art_page')).toHaveLength(2)
  Observer.show([lib.thumb('art_page')], false)
  lib.update([record('art_page', 'html', 3), record('art_gone', 'svg')])
  expect(lib.snapshotOf.mock.calls.filter(([id]) => id === 'art_page')).toHaveLength(2)
  Observer.show([lib.thumb('art_page')])
  await vi.waitFor(() => { expect(lib.snapshotOf).toHaveBeenLastCalledWith('art_page', 3) })
})

it('starts the miniature of a card the library moves again in a new frame, and leaves the cards it does not move alone', async () => {
  const ids = ['p1', 'p2']
  const lib = show(ids.map(id => record(id, 'html')), (_id, version) => PAGE(version))
  const frame = (id: string) => lib.thumb(id).querySelector('iframe')
  Observer.show(ids.map(lib.thumb))
  await vi.waitFor(() => { expect(ids.map(frame)).not.toContain(null) })
  await act(async () => {})
  for (const id of ids) act(() => { fireEvent.load(frame(id)!) })
  const [p1, p2] = ids.map(frame)
  // Pinning p2 puts it first; the list moves p1's card after it, which in a browser reloads p1's frame.
  lib.update([{ ...record('p2', 'html'), pinned: true }, record('p1', 'html')])
  await act(async () => {})
  expect(lib.card('p2').nextElementSibling).toBe(lib.card('p1'))
  await vi.waitFor(() => { expect(frame('p1')).not.toBeNull() })
  expect(frame('p1')).not.toBe(p1)
  expect(frame('p2')).toBe(p2)
  // The new frame is a fresh document: its first load counts as a first load, not a navigation.
  act(() => { hello(frame('p1')!); fireEvent.load(frame('p1')!) })
  expect(frame('p1')!.parentElement!.hasAttribute('data-loaded')).toBe(true)
})

it('runs no page miniature while an artifact is open or the document is hidden, and starts them again when the library shows', async () => {
  const lib = show([record('art_page', 'html'), record('art_two', 'html')], (_id, version) => PAGE(version))
  const iframes = (): HTMLIFrameElement[] => [...document.querySelectorAll('iframe')]
  Observer.show([lib.thumb('art_page'), lib.thumb('art_two')])
  await vi.waitFor(() => { expect(iframes()).toHaveLength(2) })
  // The open artifact shows its own board; no read-only miniature stays behind it.
  fireEvent.click(lib.card('art_page').querySelector('button')!)
  await vi.waitFor(() => { expect(iframes().map(frame => frame.dataset.readOnly ?? 'board')).toEqual(['board']) })
  fireEvent.click(screen.getByRole('button', { name: t('back') }))
  Observer.show([lib.thumb('art_page'), lib.thumb('art_two')])
  await vi.waitFor(() => { expect(iframes().filter(frame => frame.dataset.readOnly === 'true')).toHaveLength(2) })
  // A hidden browser tab runs none, and showing it again starts them in new frames.
  let state: DocumentVisibilityState = 'hidden'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(iframes()).toHaveLength(0)
  expect(lib.thumb('art_page').textContent).toBe(TILE)
  state = 'visible'
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  await vi.waitFor(() => { expect(iframes()).toHaveLength(2) })
})

it('shows a thumbnail outside a library list', () => {
  const { data } = fakeData({})
  const { container } = render(<LibraryThumbnail artifact={record('art_page', 'html')} previews={new PreviewCache(data.snapshot)}
    slots={{ live: new ThumbnailSlots(1), loads: new ThumbnailSlots(1) }} live hub={data.hub} theme="light" t={t} />)
  expect(container.textContent).toBe(TILE)
})

it('renders nothing once a read-only frame stops and never reports its missing files', () => {
  const { data } = fakeData({})
  const onLoaded = vi.fn()
  const onStopped = vi.fn()
  const { container } = render(<ArtifactFrame theme="light" viewport="board" artifact="art_page" board={{ ...board('main', 'html', 'index.html'), kind: 'html' }}
    files={new Map([['index.html', '<script src="gone.js"></script>']])} hub={data.hub} inert t={t}
    access={{ mode: 'read-only', onLoaded, onStopped }} />)
  const frame = container.querySelector('iframe')!
  act(() => { fireEvent.load(frame) })
  expect(onLoaded).toHaveBeenCalledTimes(1)
  act(() => { fireEvent.load(frame) })
  expect(onStopped).toHaveBeenCalledTimes(1)
  expect(container.innerHTML).toBe('')
  expect(data.reportProblems).not.toHaveBeenCalled()
})

it('treats every thumbnail as visible where the browser has no IntersectionObserver', async () => {
  vi.unstubAllGlobals()
  const original = globalThis.IntersectionObserver
  // jsdom provides none; the stub above was the only definition.
  expect(original).toBeUndefined()
  const lib = show([record('art_md', 'markdown')], () => snapshot(1, [board('doc', 'markdown', 'a.md')], { 'a.md': 'Just text' }))
  await vi.waitFor(() => { expect(lib.thumb('art_md').textContent).toBe('Just text') })
})

it('keeps page cards on their placeholder without running a page while the limit is 0', async () => {
  const lib = show([record('art_page', 'html')], (_id, version) => PAGE(version), 0)
  Observer.show([lib.thumb('art_page')])
  await vi.waitFor(() => { expect(lib.snapshotOf).toHaveBeenCalledTimes(1) })
  await act(async () => {})
  expect(lib.thumb('art_page').querySelector('iframe')).toBeNull()
  expect(lib.thumb('art_page').textContent).toBe(TILE)
})

it('shows a glyph on the placeholder tile of a card whose title is blank and tints the tile by the board kind', () => {
  const lib = show([{ ...record('art_blank', 'html'), title: ' ' }, record('art_named', 'svg')], (_id, version) => PAGE(version))
  const blank = lib.thumb('art_named').closest('ul')!.querySelector<HTMLElement>('[data-kind="html"]')!
  expect(blank.textContent).toBe('')
  expect(blank.querySelector('svg')).not.toBeNull()
  expect(lib.thumb('art_named').getAttribute('data-kind')).toBe('svg')
  expect(lib.thumb('art_named').textContent).toBe(TILE)
})
