/** Reading a running artifact call's partial arguments: the tolerant parser, the progress, and the code tail. */
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { describe, expect, it } from 'vitest'
import { codeTail, liveProgress, parsePartialJson, utf8Bytes } from '../src/client/live-call.ts'

function streaming(text: string): PartialArguments {
  const args = new PartialArguments()
  args.append(text)
  return args
}

describe('parsePartialJson', () => {
  it('parses complete JSON like JSON.parse', () => {
    const text = String.raw` { "a" : [ 1 , -2.5e1 , true , false , null , "x\"\\\/\b\f\n\r\té" ] , "b" : { } , "c" : [ ] } `
    expect(parsePartialJson(text)).toEqual(JSON.parse(text))
  })

  it('keeps every value before the text stops', () => {
    expect(parsePartialJson('')).toBeUndefined()
    expect(parsePartialJson('  ')).toBeUndefined()
    expect(parsePartialJson('[{"path":"a.html","content":"<h1>Hi')).toEqual([{ path: 'a.html', content: '<h1>Hi' }])
    expect(parsePartialJson('[{"path":"a.html","con')).toEqual([{ path: 'a.html' }])
    expect(parsePartialJson('[{"path":"a.html",')).toEqual([{ path: 'a.html' }])
    expect(parsePartialJson('[{"path":"a.html"')).toEqual([{ path: 'a.html' }])
    expect(parsePartialJson('[{"path":')).toEqual([{}])
    expect(parsePartialJson('[{"path"')).toEqual([{}])
    expect(parsePartialJson('[{')).toEqual([{}])
    expect(parsePartialJson('[1,')).toEqual([1])
    expect(parsePartialJson('[')).toEqual([])
    expect(parsePartialJson('[tr')).toEqual([])
    expect(parsePartialJson('"ab\\')).toBe('ab')
    expect(parsePartialJson('"ab\\u00')).toBe('ab')
    expect(parsePartialJson('"ab\\u00e9c')).toBe('abéc')
  })

  it('stops at the first malformed character without throwing', () => {
    expect(parsePartialJson('[1 2]')).toEqual([1])
    expect(parsePartialJson('{"a" 1}')).toEqual({})
    expect(parsePartialJson('{a:1}')).toEqual({})
    expect(parsePartialJson('{"a":1 "b":2}')).toEqual({ a: 1 })
    expect(parsePartialJson('{"a":}')).toEqual({})
    expect(parsePartialJson('"bad \\q escape"')).toBe('bad ')
    expect(parsePartialJson('"bad \\uZZZZ"')).toBe('bad ')
    expect(parsePartialJson('{"k\\q":1}')).toEqual({})
    expect(parsePartialJson('[01, 2]')).toEqual([1, 2])
    expect(parsePartialJson('}')).toBeUndefined()
    expect(parsePartialJson('-')).toBeUndefined()
  })

  it('keeps keys such as __proto__ as data', () => {
    const parsed = parsePartialJson('{"__proto__":{"polluted":true}}') as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(['__proto__'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('never throws on any prefix of a call', () => {
    const text = JSON.stringify({ title: 'T', files: [{ path: 'index.html', content: 'a"\\\né😀' }, { path: 'x.css', content: 'b' }] })
    for (let end = 0; end <= text.length; end++) {
      expect(() => parsePartialJson(text.slice(0, end))).not.toThrow()
      expect(() => parsePartialJson(`${text.slice(0, end)}}]x`)).not.toThrow()
    }
  })
})

describe('liveProgress', () => {
  it('follows a creation: title, files, the file written last, and the page entry', () => {
    const args = streaming('{"title":"Todo","files":[{"path":"styles.css","content":"body{}"},{"path":"app.html","content":"<p>')
    expect(liveProgress('artifact_create', args)).toEqual({
      title: 'Todo', paths: ['styles.css', 'app.html'], current: { path: 'app.html', text: '<p>' },
      files: new Map([['styles.css', 'body{}'], ['app.html', '<p>']]), entry: 'app.html',
    })
    args.append('a</p>"},{"path":"index.htm","content":""},{"content":"orphan"},3,')
    const later = liveProgress('artifact_create', args)
    expect(later.entry).toBe('index.htm')
    expect(later.current).toEqual({ path: 'index.htm', text: '' })
    expect(liveProgress('artifact_create', streaming('{"title":"T","files":{"path":"a"}}'))).toMatchObject({ paths: [], current: undefined, entry: undefined })
    expect(liveProgress('artifact_create', streaming('{"files":[{"path":"a.md"}]'))).toMatchObject({ title: undefined, current: { path: 'a.md', text: '' }, entry: undefined })
  })

  it('previews the html entry a board of a creation names once that file is written', () => {
    const files = '"files":[{"path":"index.html","content":"<p>home"},{"path":"login.html","content":"<p>login"},{"path":"logo.svg","content":"<svg/>"}]'
    const entryOf = (text: string): string | undefined => liveProgress('artifact_create', streaming(text)).entry
    expect(entryOf(`{${files},"boards":[{"id":"a","kind":"svg","entry":"logo.svg"},{"id":"b","kind":"html","entry":"login.html"}]}`)).toBe('login.html')
    expect(entryOf(`{${files},"boards":[{"id":"b","entry":"login.html"`)).toBe('login.html')
    expect(entryOf(`{${files},"boards":[{"id":"b","kind":"html","entry":"login.ht`)).toBe('index.html')
    expect(entryOf(`{${files},"boards":[{"id":"b","entry":"logo.svg"},{"id":"c","kind":"html","entry":"later.html"}]}`)).toBe('index.html')
    expect(entryOf(`{"boards":[{"id":"b","kind":"html","entry":"login.html"}],${files}}`)).toBe('login.html')
    expect(entryOf('{"boards":[{"id":"b","kind":"html","entry":"login.html"}],"files":[{"path":"index.html","content":"<p>"}]}')).toBe('index.html')
  })

  it('follows an edit: the files named in edits, write, and remove, and the newest text', () => {
    const args = streaming('{"id":"art_1","base_version":1,"edits":[{"path":"a.html","old_text":"x","new_text":"y"},{"old_text":"p","new_text":"line 1\\nline')
    expect(liveProgress('artifact_edit', args)).toEqual({
      title: undefined, paths: ['a.html'], current: { path: '', text: 'line 1\nline' }, files: new Map(), entry: undefined,
    })
    args.append(' 2"}],"write":[{"path":"b.css","content":"c"}],"remove":["old.js",4,"a.html"],"title":"New')
    expect(liveProgress('artifact_edit', args)).toEqual({
      title: 'New', paths: ['a.html', 'b.css', 'old.js'], current: { path: 'b.css', text: 'c' }, files: new Map(), entry: undefined,
    })
    expect(liveProgress('artifact_edit', streaming('{"edits":[{"path":"a.html","old_text":"long'))).toMatchObject({ current: { path: 'a.html', text: '' } })
    expect(liveProgress('artifact_edit', PartialArguments.fromObject({ remove: 'old.js' }))).toMatchObject({ paths: [] })
  })
})

describe('utf8Bytes', () => {
  it('counts encoded bytes', () => {
    for (const text of ['', 'abc', 'é', '中文', '😀', 'a\ud800b', '\udc00', 'x\ud800']) {
      expect(utf8Bytes(text)).toBe(new TextEncoder().encode(text).length)
    }
  })
})

describe('codeTail', () => {
  it('keeps the last twelve lines and at most 4000 characters', () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${String(index + 1)}`)
    expect(codeTail(lines.join('\n'))).toBe(lines.slice(8).join('\n'))
    expect(codeTail(`${lines.join('\n')}\n`)).toBe(lines.slice(8).join('\n'))
    expect(codeTail('one\ntwo')).toBe('one\ntwo')
    expect(codeTail('\n\nthree')).toBe('\n\nthree')
    expect(codeTail('')).toBe('')
    expect(codeTail(`${'x'.repeat(5000)}y`)).toBe(`${'x'.repeat(3999)}y`)
  })
})
