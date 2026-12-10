// @vitest-environment jsdom
/** A running artifact call's draft boards: which html boards it writes, where they sit, and whether scripts build them. */
import { layOutBoards, type BoardRequest } from '@deepseek-ai/dsh-artifacts/src/boards.ts'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { describe, expect, it } from 'vitest'
import { callDraft, missingFiles, readCall, sameCall, scriptBuilt } from '../src/client/build/draft.ts'

const DEFAULTS = { width: 1280, height: 800, gap: 160 }

function streaming(text: string): PartialArguments {
  const args = new PartialArguments()
  args.append(text)
  return args
}

describe('creations', () => {
  it('drafts the html boards the call names, laid out as the Host lays them out, empty until their entry is written', () => {
    const args = streaming(JSON.stringify({
      title: 'Site',
      boards: [
        { id: 'home', name: 'Home', entry: 'index.html' },
        { id: 'phone', kind: 'html', entry: 'phone.html', width: 390, height: 844 },
        { id: 'logo', entry: 'logo.svg' },
        { id: 'notes', entry: 'notes.txt' },
        { name: 'No id', entry: 'x.html' },
        { id: 'placed', entry: 'placed.htm', x: 5000, y: 40, width: 0.5 / 0 },
        { id: 'unwritten', entry: 'later.html' },
      ],
      files: [{ path: 'index.html', content: '<h1>Hi</h1>' }, { path: 'phone.html', content: '<p>Phone' }, { content: 'no path' }, { path: 'placed.htm' }],
    }).slice(0, -3))
    const draft = callDraft('artifact_create', args, DEFAULTS)
    expect(draft.boards).toEqual([
      { id: 'home', name: 'Home', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0, text: '<h1>Hi</h1>', scriptBuilt: false },
      { id: 'phone', name: 'phone', kind: 'html', entry: 'phone.html', width: 390, height: 844, x: 1440, y: 0, text: '<p>Phone', scriptBuilt: false },
      { id: 'placed', name: 'placed', kind: 'html', entry: 'placed.htm', width: 1280, height: 800, x: 5000, y: 40, text: '', scriptBuilt: false },
      { id: 'unwritten', name: 'unwritten', kind: 'html', entry: 'later.html', width: 1280, height: 800, x: 6440, y: 0, text: '', scriptBuilt: false },
    ])
    // Boards named before any file show at once; a JSX entry counts as script-built before it is written.
    const early = streaming('{"title":"Site","boards":[{"id":"desktop","entry":"index.html"},{"id":"app","entry":"app.jsx","kind":"html"}],"files":[')
    expect(callDraft('artifact_create', early, DEFAULTS).boards.map(board => [board.id, board.text, board.scriptBuilt]))
      .toEqual([['desktop', '', false], ['app', '', true]])
    expect([...draft.files.keys()]).toEqual(['index.html', 'phone.html', 'placed.htm'])
    expect(draft.writing).toBe('placed.htm')
  })

  it('drafts a named board only once its object streamed whole, so its size is never a prefix', () => {
    const files = '"files":[{"path":"index.html","content":"<h1>Hi</h1>"}]'
    const cut = streaming(`{"title":"Site",${files},"boards":[{"id":"phone","name":"Phone","kind":"html","entry":"index.html","width":39`)
    // Until the phone board closes, the Host's default board stands in for it.
    expect(callDraft('artifact_create', cut, DEFAULTS).boards.map(board => [board.id, board.width])).toEqual([['main', 1280]])
    const whole = streaming(`{"title":"Site",${files},"boards":[{"id":"phone","name":"Phone","kind":"html","entry":"index.html","width":390}`)
    expect(callDraft('artifact_create', whole, DEFAULTS).boards.map(board => [board.id, board.name, board.width])).toEqual([['phone', 'Phone', 390]])
  })

  it('drafts the board the Host makes when the call names none, from index.html first', () => {
    const args = streaming('{"title":"Deck","files":[{"path":"a.html","content":"<p>a</p>"},{"path":"INDEX.HTML","content":"<h1>')
    expect(callDraft('artifact_create', args, DEFAULTS).boards).toEqual([
      { id: 'main', name: 'Deck', kind: 'html', entry: 'INDEX.HTML', width: 1280, height: 800, x: 0, y: 0, text: '<h1>', scriptBuilt: false },
    ])
    expect(callDraft('artifact_create', streaming('{"files":[{"path":"a.html"}'), DEFAULTS).boards.map(board => board.name)).toEqual([''])
    expect(callDraft('artifact_create', streaming('{"files":[{"path":"logo.svg","content":"<svg>"}'), DEFAULTS).boards).toEqual([])
    expect(callDraft('artifact_create', streaming('{"title":"T"'), DEFAULTS)).toEqual({ boards: [], files: new Map(), writing: undefined })
  })

  it('judges whether scripts build an entry once another file follows it or the files end', () => {
    const page = '<div id=\\"root\\"></div><script>render()</script>'
    const writing = streaming(`{"files":[{"path":"index.html","content":"${page}"`)
    expect(callDraft('artifact_create', writing, DEFAULTS).boards[0]!.scriptBuilt).toBe(false)
    const followed = streaming(`{"files":[{"path":"index.html","content":"${page}"},{"path":"app.css","content":""`)
    expect(callDraft('artifact_create', followed, DEFAULTS).boards[0]!.scriptBuilt).toBe(true)
    const ended = streaming(`{"files":[{"path":"index.html","content":"${page}"}],"description":"`)
    expect(callDraft('artifact_create', ended, DEFAULTS).boards[0]!.scriptBuilt).toBe(true)
  })
})

describe('edits', () => {
  const home: ArtifactBoard = { id: 'home', name: 'Home', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }
  const about: ArtifactBoard = { id: 'about', name: 'About', kind: 'html', entry: 'about.html', width: 1280, height: 800, x: 1440, y: 0 }
  const base = { boards: [home, about], files: new Map([['index.html', '<h1>Old</h1>'], ['app.css', 'h1{}']]) }

  it('drafts the boards whose entries the edit writes whole, over the edited version\'s files', () => {
    const draft = callDraft('artifact_edit', streaming('{"write":[{"path":"about.html","content":"<h2>New'), DEFAULTS, base)
    expect(draft.boards).toEqual([{ ...about, text: '<h2>New', scriptBuilt: false }])
    expect(draft.files).toEqual(new Map([['index.html', '<h1>Old</h1>'], ['app.css', 'h1{}'], ['about.html', '<h2>New']]))
    expect(draft.writing).toBe('about.html')
  })

  it('drafts nothing for text replacements or without the edited version', () => {
    expect(callDraft('artifact_edit', streaming('{"edits":[{"path":"index.html","old_text":"Old"'), DEFAULTS, base).boards).toEqual([])
    const draft = callDraft('artifact_edit', streaming('{"write":[{"path":"index.html","content":"<h1>'), DEFAULTS)
    expect(draft).toEqual({ boards: [], files: new Map([['index.html', '<h1>']]), writing: 'index.html' })
  })

  it('lays out boards the edit names itself', () => {
    const args = streaming('{"boards":[{"id":"home","entry":"index.html"}],"write":[{"path":"index.html","content":"x"}]}')
    expect(callDraft('artifact_edit', args, DEFAULTS, base).boards.map(board => [board.id, board.name])).toEqual([['home', 'home']])
    // Before the edited version loads, every board the edit names is laid out as a new one.
    expect(callDraft('artifact_edit', args, DEFAULTS).boards.map(board => [board.id, board.width, board.x])).toEqual([['home', 1280, 0]])
  })

  /** The draft boards of an edit that names `boards` and writes every board's entry, as [id, width, height, x, y]. */
  type Named = Partial<BoardRequest> & { readonly entry: string }
  const geometry = (boards: readonly Named[], shown: readonly ArtifactBoard[] = base.boards) => {
    const write = [...new Set(boards.map(board => board.entry))].map(path => ({ path, content: '<p>' }))
    return callDraft('artifact_edit', streaming(JSON.stringify({ boards, write })), DEFAULTS, { boards: shown, files: base.files })
      .boards.map(board => [board.id, board.width, board.height, board.x, board.y])
  }

  it('keeps the size and position the canvas shows for each board the edit restates without them', () => {
    const resized = [home, { ...about, width: 390, height: 844, x: 3000, y: 900 }]
    expect(geometry([{ id: 'home', name: 'Landing', entry: 'index.html' }, { id: 'about', name: 'About us', entry: 'about.html' }], resized))
      .toEqual([['home', 1280, 800, 0, 0], ['about', 390, 844, 3000, 900]])
    // A value the edit gives replaces the one shown, and the others stay.
    expect(geometry([{ id: 'about', entry: 'about.html', width: 430 }, { id: 'home', entry: 'index.html', y: 40 }], resized))
      .toEqual([['about', 430, 844, 3000, 900], ['home', 1280, 800, 0, 40]])
  })

  it('places new boards without x one after another, right of every board shown and every board named before them', () => {
    const moved = [home, { ...about, x: 5000, y: 2000 }]
    expect(geometry([
      { id: 'home', entry: 'index.html' }, { id: 'shop', entry: 'shop.html' }, { id: 'shop-phone', entry: 'shop.html', width: 390, height: 844, y: 120 },
    ], moved)).toEqual([['home', 1280, 800, 0, 0], ['shop', 1280, 800, 6440, 0], ['shop-phone', 390, 844, 7880, 120]])
    expect(geometry([{ id: 'shop', entry: 'shop.html', x: 10 }])).toEqual([['shop', 1280, 800, 10, 0]])
  })

  it('lays out every board as the Host shows it once the call publishes', () => {
    const shown = [home, { ...about, width: 1024, height: 768, x: -50, y: 10 }]
    const page = { kind: 'html', entry: 'index.html' } as const
    const cases: { boards: BoardRequest[]; shown: readonly ArtifactBoard[] }[] = [
      { boards: [{ id: 'home', name: 'Home', ...page }, { id: 'about', name: 'About', ...page }], shown },
      { boards: [{ id: 'about', name: 'About', ...page, x: 2000, width: 1280 }, { id: 'home', name: 'Home', ...page, height: 900 }], shown },
      { boards: [{ id: 'new', name: 'New', ...page }, { id: 'home', name: 'Home', ...page, x: 9000, y: 0 }, { id: 'next', name: 'Next', ...page, y: -300 }], shown },
      { boards: [{ id: 'gone', name: 'Gone', ...page, x: -5000, y: 0 }, { id: 'last', name: 'Last', ...page, width: 390, height: 844 }], shown: [] },
    ]
    for (const { boards, shown: before } of cases) {
      const host = layOutBoards(boards, DEFAULTS, before).map(board => [board.id, board.width, board.height, board.x, board.y])
      expect(geometry(boards, before)).toEqual(host)
      const created = callDraft('artifact_create', streaming(JSON.stringify({ title: 'T', boards, files: [{ path: 'index.html', content: '<p>' }] })), DEFAULTS)
      expect(created.boards.map(board => [board.id, board.width, board.height, board.x, board.y]))
        .toEqual(layOutBoards(boards, DEFAULTS, []).map(board => [board.id, board.width, board.height, board.x, board.y]))
    }
  })
})

describe('scriptBuilt', () => {
  it('counts JSX entries as script-built at once', () => {
    expect(scriptBuilt('src/App.jsx', '', false)).toBe(true)
    expect(scriptBuilt('App.TSX', '', false)).toBe(true)
  })

  it('counts a complete page whose body shows nothing without its scripts', () => {
    expect(scriptBuilt('index.html', '<body><div id="root"> </div><script type="module">go()</script><noscript>Enable JS</noscript><template><p>t</p></template><style>p{}</style></body>', true)).toBe(true)
    expect(scriptBuilt('index.html', '<body><div id="root"></div><script>go()</script>', false)).toBe(false)
    expect(scriptBuilt('index.html', '<body><div id="root"></div></body>', true)).toBe(false)
    expect(scriptBuilt('index.html', '<body><h1>Hi</h1><script>go()</script>', true)).toBe(false)
    expect(scriptBuilt('index.html', '<body><canvas></canvas><script>draw()</script>', true)).toBe(false)
  })
})

describe('readings', () => {
  it('compares two readings of a call field by field', () => {
    const read = (text: string, toolName = 'artifact_create') => readCall(toolName, streaming(text))
    const base = '{"title":"T","boards":[{"id":"a","entry":"index.html"}],"files":[{"path":"index.html","content":"<h1>'
    expect(sameCall(read(base), read(base))).toBe(true)
    expect(sameCall(read(base), read(`${base}x`))).toBe(false)
    expect(sameCall(read(base), read(base.replace('"T"', '"U"')))).toBe(false)
    expect(sameCall(read(base), read(base.replace('"a"', '"b"')))).toBe(false)
    expect(sameCall(read(base), read(`${base}"},{"path":"b.css"`))).toBe(false)
    expect(sameCall(read(base), read(base, 'artifact_edit'))).toBe(false)
    const edit = '{"id":"art_a","write":[{"path":"index.html","content":"x"}]'
    expect(sameCall(read(edit, 'artifact_edit'), read(`${edit},"edits":[`, 'artifact_edit'))).toBe(false)
    expect(sameCall(read(edit, 'artifact_edit'), read(edit.replace('art_a', 'art_b'), 'artifact_edit'))).toBe(false)
  })
})

describe('linked files', () => {
  it('names the stylesheets a page links or imports, theirs in turn, and a built page\'s scripts, that the files lack', () => {
    const page = `<link rel="preload stylesheet" href="css/site.css"><link rel="icon" href="icon.png"><link rel="stylesheet" href="https://cdn.example/x.css">
      <link rel=stylesheet href="../theme.css"><link rel="stylesheet" href="css/site.css"><link rel="stylesheet" href="%zz.css"><link rel="stylesheet" href="http://["><link href="x.css">
      <style>@import url("fonts.css"); @import 'data:text/css,'; h1{}</style><script src="app.js"></script><script src="tailwindcss"></script>`
    const files = new Map([['css/site.css', '@import "parts/a.css"; @import url(../theme.css);'], ['theme.css', 'h1{}'], ['pages/index.html', page]])
    // References resolve against the page, and a stylesheet's imports against the stylesheet.
    expect(missingFiles('pages/index.html', page, files, false)).toEqual(['pages/css/site.css', 'pages/fonts.css'])
    expect(missingFiles('index.html', page, files, false)).toEqual(['fonts.css', 'css/parts/a.css'])
    expect(missingFiles('index.html', page, files, true)).toEqual(['fonts.css', 'app.js', 'css/parts/a.css'])
    expect(missingFiles('index.html', page, new Map([...files, ['app.js', 'go()']]), true)).toEqual(['fonts.css', 'css/parts/a.css'])
    expect(missingFiles('index.html', '<h1>Hi</h1>', new Map(), true)).toEqual([])
  })
})
