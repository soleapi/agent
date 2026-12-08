/** Thumbnail previews pick the first board, the cache reads again only for a new version, and slots bound loads. */
import { expect, it, vi } from 'vitest'
import { markdownExcerpt, PreviewCache, thumbnailPreview, thumbnailScale, ThumbnailSlots, viewDistance } from '../src/client/thumbnail.ts'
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

it('fits a board whole into the thumbnail area without enlarging it', () => {
  expect(thumbnailScale({ width: 1280, height: 800 })).toBe(0.15)
  expect(thumbnailScale({ width: 2360, height: 100 })).toBe(0.1)
  expect(thumbnailScale({ width: 100, height: 60 })).toBe(1)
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
