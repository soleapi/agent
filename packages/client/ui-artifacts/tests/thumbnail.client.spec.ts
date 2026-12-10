/** Thumbnail previews pick the first board, the cache reads again only for a new version, and slots bound loads. */
import { expect, it, vi } from 'vitest'
import type { FrameFontName } from '../src/client/frame/fonts.ts'
import {
  markdownExcerpt, PreviewCache, THUMBNAIL_BOX, thumbnailFill, thumbnailFonts, thumbnailPreview, ThumbnailSlots, titleInitial, viewDistance,
} from '../src/client/thumbnail.ts'
import { board, snapshot } from './view-fixture.client.ts'

it('previews the first board in reading order by its kind', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect/></svg>'
  expect(thumbnailPreview(snapshot(1, [board('art', 'svg', 'art.svg'), board('page', 'html', 'index.html')], { 'art.svg': svg, 'index.html': '' })))
    .toEqual({ kind: 'svg', url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` })
  expect(thumbnailPreview(snapshot(1, [board('doc', 'markdown', 'README.md')], { 'README.md': '# Plan\n\nFirst step' })))
    .toEqual({ kind: 'markdown', heading: 'Plan', lines: ['First step'] })
  const html = thumbnailPreview(snapshot(2, [board('page', 'html', 'index.html')], { 'index.html': '<p>hi</p>', 'app.js': 'x' }))
  expect(html).toEqual({ kind: 'html', board: board('page', 'html', 'index.html'), files: new Map([['index.html', '<p>hi</p>'], ['app.js', 'x']]) })
  expect(() => thumbnailPreview(snapshot(3, [], {}))).toThrow('version 3 has no boards')
  expect(() => thumbnailPreview(snapshot(4, [board('page', 'html', 'index.html')], {}))).toThrow('version 4 has no entry file index.html')
})

it('gives an SVG preview the fonts it names, which an image cannot take from the library page', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Archivo">A</text></svg>'
  const art = snapshot(1, [board('art', 'svg', 'art.svg')], { 'art.svg': svg })
  expect(thumbnailFonts(art)).toEqual(['archivo'])
  expect(thumbnailFonts(snapshot(1, [board('page', 'html', 'index.html')], { 'index.html': '<p style="font-family: Archivo">A</p>' }))).toEqual([])
  const loadFonts = vi.fn(async (names: readonly FrameFontName[]) => Object.fromEntries(names.map(name => [name, `/* ${name} */`])))
  const cache = new PreviewCache(async () => art, loadFonts)
  expect(await cache.get('art', 1)).toEqual({
    kind: 'svg', url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('">', '"><style><![CDATA[/* archivo */]]></style>'))}`,
  })
  expect(loadFonts).toHaveBeenCalledWith(['archivo'])
  // Unbuilt, the font chunks fail to load, and the thumbnail keeps its placeholder until a later request.
  await expect(new PreviewCache(async () => art).get('art', 1)).rejects.toThrow('frame fonts exist only in the built Client package')
})

it('excerpts the first heading and the first text lines of a Markdown document as plain text', () => {
  const text = [
    '---', 'title: front matter', '---', '', 'Intro **bold** and `code`', '# Main title #', '', '```js', 'skipped()', '```',
    '- [x] done [link](https://example.com)', '> quoted ![alt](a.png)', '---', '| a | b |', '| --- | :-: |', '<b>tag</b>',
    '## Second', '***', '1. one', 'x'.repeat(200), 'past the limit',
  ].join('\n')
  expect(markdownExcerpt(text)).toEqual({
    heading: 'Main title',
    lines: ['Intro bold and code', 'done link', 'quoted alt', 'a b', 'tag', 'Second'],
  })
  expect(markdownExcerpt('one\r\n\r\ntwo\n' + 'y'.repeat(200))).toEqual({ heading: undefined, lines: ['one', 'two', 'y'.repeat(160)] })
  expect(markdownExcerpt('`` ``\n# **\n#')).toEqual({ heading: undefined, lines: ['#'] })
})

it('fills the thumbnail with a board from its top edge, with no empty band on any side', () => {
  const box = { width: 320, height: 200 }
  /** The scaled board's edges inside the thumbnail, with its top-left corner at the origin. */
  const edges = (board: { width: number; height: number }) => {
    const { scale, left } = thumbnailFill(board, box)
    return { scale, left, right: left + board.width * scale, bottom: board.height * scale }
  }
  // A page fills the width exactly and is cropped below.
  expect(edges({ width: 1280, height: 800 })).toEqual({ scale: 0.25, left: 0, right: 320, bottom: 200 })
  expect(edges({ width: 1280, height: 4000 })).toEqual({ scale: 0.25, left: 0, right: 320, bottom: 1000 })
  // A board narrower than the thumbnail is enlarged to fill its width.
  expect(edges({ width: 160, height: 400 })).toEqual({ scale: 2, left: 0, right: 320, bottom: 800 })
  // A short, wide board fills the height and is cropped equally left and right.
  expect(edges({ width: 2000, height: 100 })).toEqual({ scale: 2, left: -1840, right: 2160, bottom: 200 })
  const boards = [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 2360, height: 100 }, { width: 50, height: 50 }]
  for (const board of boards) {
    const { left, right, bottom } = edges(board)
    expect(left).toBeLessThanOrEqual(0)
    expect(right).toBeGreaterThanOrEqual(box.width - 1e-9)
    expect(bottom).toBeGreaterThanOrEqual(box.height - 1e-9)
  }
  expect(thumbnailFill({ width: 1280, height: 800 }, THUMBNAIL_BOX).scale).toBeCloseTo(236 / 1280)
})

it('takes the first letter of a title for the placeholder tile', () => {
  expect(titleInitial('  todo app')).toBe('T')
  expect(titleInitial('数据看板')).toBe('数')
  expect(titleInitial('😀 Party')).toBe('😀')
  expect(titleInitial('   ')).toBeUndefined()
})

it('reads a preview again only when the newest version changes, retries a failed read, and forgets unlisted artifacts', async () => {
  const files = { 'index.html': '<p>hi</p>' }
  const load = vi.fn(async (id: string, version: number) => {
    if (id === 'broken') throw new Error('gone')
    return snapshot(version, [board('page', 'html', 'index.html')], files)
  })
  const cache = new PreviewCache(load)
  const first = cache.get('a', 1)
  expect(cache.get('a', 1)).toBe(first)
  await first
  expect(cache.get('a', 1)).toBe(first)
  expect(load).toHaveBeenCalledTimes(1)
  const second = cache.get('a', 2)
  expect(second).not.toBe(first)
  expect(load).toHaveBeenLastCalledWith('a', 2)
  await expect(cache.get('broken', 1)).rejects.toThrow('gone')
  await expect(cache.get('broken', 1)).rejects.toThrow('gone')
  expect(load.mock.calls.filter(([id]) => id === 'broken')).toHaveLength(2)
  const stale = cache.get('broken', 2)
  const replaced = cache.get('broken', 3)
  expect(cache.get('broken', 3)).toBe(replaced)
  await expect(stale).rejects.toThrow('gone')
  await expect(replaced).rejects.toThrow('gone')
  expect(load.mock.calls.filter(([id]) => id === 'broken')).toHaveLength(4)
  cache.retain(new Set(['b']))
  await cache.get('a', 2)
  expect(load).toHaveBeenLastCalledWith('a', 2)
  expect(load.mock.calls.filter(([id]) => id === 'a')).toHaveLength(3)
})

it('grants slots in request order among equally near holders and frees them once', () => {
  const slots = new ThumbnailSlots(2)
  const started: string[] = []
  const take = (name: string) => slots.request({ start: () => { started.push(name) }, stop: () => {}, distance: () => 0 })
  const a = take('a'); const b = take('b'); const c = take('c'); const d = take('d'); const e = take('e')
  expect(started).toEqual(['a', 'b'])
  // A withdrawn request never starts, and releasing twice frees one slot.
  c()
  c()
  a()
  a()
  expect(started).toEqual(['a', 'b', 'd'])
  slots.setLimit(3)
  expect(started).toEqual(['a', 'b', 'd', 'e'])
  b()
  d()
  take('f')
  expect(started).toEqual(['a', 'b', 'd', 'e', 'f'])
  e()
})

it('gives a free slot to the nearest waiting holder and takes slots back from the farthest when the limit drops', () => {
  const slots = new ThumbnailSlots(1)
  const events: string[] = []
  const distances = new Map<string, number>()
  const take = (name: string, distance: number) => {
    distances.set(name, distance)
    return slots.request({ start: () => { events.push(`start ${name}`) }, stop: () => { events.push(`stop ${name}`) }, distance: () => distances.get(name)! })
  }
  const near = take('near', 0)
  take('far', 900)
  take('middle', 300)
  take('also-middle', 300)
  near()
  expect(events).toEqual(['start near', 'start middle'])
  slots.setLimit(3)
  expect(events.slice(2)).toEqual(['start also-middle', 'start far'])
  // The holder that moved farthest gives its slot back first; among equally far ones, the one granted last.
  distances.set('middle', 2000)
  slots.setLimit(2)
  expect(events.slice(4)).toEqual(['stop middle'])
  distances.set('also-middle', 900)
  slots.setLimit(1)
  expect(events.slice(5)).toEqual(['stop far'])
  distances.set('middle', 0)
  slots.setLimit(2)
  expect(events.slice(6)).toEqual(['start middle'])
})

it('moves slots from holders that drifted away to nearer waiting holders when measured again', () => {
  const slots = new ThumbnailSlots(2)
  const events: string[] = []
  const distances = new Map<string, number>([['a', 0], ['b', 0], ['c', 100], ['d', 150]])
  for (const name of distances.keys()) {
    slots.request({ start: () => { events.push(`start ${name}`) }, stop: () => { events.push(`stop ${name}`) }, distance: () => distances.get(name)! })
  }
  expect(events).toEqual(['start a', 'start b'])
  // Holders no farther than the nearest waiting one keep their slots.
  distances.set('a', 100)
  slots.rebalance()
  expect(events).toHaveLength(2)
  // The view scrolled: a and b left it, c and d came in.
  distances.set('a', 400).set('b', 300).set('c', 0).set('d', 0)
  slots.rebalance()
  expect(events.slice(2)).toEqual(['stop a', 'start c', 'stop b', 'start d'])
  new ThumbnailSlots(0).rebalance()
})

it('gives a request inside the view the slot of a holder outside it at once, never one from another holder inside it', () => {
  const slots = new ThumbnailSlots(2)
  const events: string[] = []
  const take = (name: string, distance: number) => slots.request({
    start: () => { events.push(`start ${name}`) }, stop: () => { events.push(`stop ${name}`) }, distance: () => distance,
  })
  // Cards just below the view asked first, as when their previews were read sooner.
  take('below-1', 80)
  take('below-2', 40)
  expect(events).toEqual(['start below-1', 'start below-2'])
  take('visible-1', 0)
  expect(events.slice(2)).toEqual(['stop below-1', 'start visible-1'])
  take('visible-2', 0)
  expect(events.slice(4)).toEqual(['stop below-2', 'start visible-2'])
  take('visible-3', 0)
  take('below-3', 10)
  expect(events).toHaveLength(6)
})

it('measures the gap between a box and the visible area', () => {
  const view = { width: 800, height: 600 }
  expect(viewDistance({ top: 10, right: 200, bottom: 110, left: 100 }, view)).toBe(0)
  expect(viewDistance({ top: 700, right: 200, bottom: 800, left: 100 }, view)).toBe(100)
  expect(viewDistance({ top: -400, right: 200, bottom: -300, left: 100 }, view)).toBe(300)
  expect(viewDistance({ top: 900, right: 1300, bottom: 1000, left: 1200 }, view)).toBe(500)
  expect(viewDistance({ top: 0, right: -30, bottom: 100, left: -130 }, view)).toBe(30)
})

it('grants no slot while the limit is 0', () => {
  const slots = new ThumbnailSlots(0)
  const started: string[] = []
  slots.request({ start: () => { started.push('a') }, stop: () => {}, distance: () => 0 })
  expect(started).toEqual([])
  slots.setLimit(1)
  expect(started).toEqual(['a'])
})
