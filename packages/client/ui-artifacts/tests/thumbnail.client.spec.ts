/** Thumbnail previews pick the first board, the cache reads again only for a new version, and slots bound loads. */
import { expect, it, vi } from 'vitest'
import { LoadSlots, markdownExcerpt, PreviewCache, thumbnailPreview, thumbnailScale } from '../src/client/thumbnail.ts'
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

it('runs at most the limit of holders, queues the rest in order, and follows a changed limit', () => {
  const slots = new LoadSlots(2)
  const started: string[] = []
  const take = (name: string) => slots.request(() => { started.push(name) })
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
  slots.setLimit(1)
  b()
  d()
  take('f')
  expect(started).toHaveLength(4)
  e()
  expect(started).toEqual(['a', 'b', 'd', 'e', 'f'])
})

it('grants no slot while the limit is 0', () => {
  const slots = new LoadSlots(0)
  const started: string[] = []
  slots.request(() => { started.push('a') })
  expect(started).toEqual([])
  slots.setLimit(1)
  expect(started).toEqual(['a'])
})
