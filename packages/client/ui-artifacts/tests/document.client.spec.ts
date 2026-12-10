// @vitest-environment jsdom
/** Frame documents inline their relative scripts, styles, and SVG images behind the policy and the runtime. */
import { expect, it, vi } from 'vitest'
import { buildDraftDocument, buildFrameDocument, buildPreviewDocument, buildStandaloneDocument, draftFrameCsp, FRAME_CSP } from '../src/client/frame/document.ts'

const base = { storage: JSON.parse('{"k":"</script><b>","__proto__":"p"}') as Record<string, string>, nonce: 'nonce-1', theme: 'light' as const, viewport: { width: 1280, height: 800 } }

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

it('puts the policy and the runtime first and inlines relative references', () => {
  const files = new Map([
    ['pages/index.html', '<html><head><base href="https://evil.example/"><link rel="stylesheet" href="../app.css"><link rel="stylesheet" href="https://cdn.example/x.css"><link rel="stylesheet" href="none.css"><link rel="stylesheet"><script>inline()</script></head><body><img src="logo.svg"><img src="photo.png"><img src="data:image/png;base64,AA"><img src="note.txt"><img alt="no source"><svg><image href="logo.svg"></image></svg><script src="app.js"></script><script src="gone.js"></script><script src="https://cdn.example/x.js"></script></body></html>'],
    ['app.css', 'h1{color:red}</style>'],
    ['pages/app.js', 'const s = "</script>"'],
    ['pages/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['pages/note.txt', 'text'],
  ])
  const built = buildFrameDocument({ ...base, kind: 'html', entry: 'pages/index.html', files })
  expect(built.missing).toEqual(['pages/gone.js', 'pages/none.css', 'pages/photo.png'])
  expect(parse(built.html).documentElement.getAttribute('data-theme')).toBe('light')
  const doc = parse(built.html)
  const head = [...doc.head.children]
  expect(head[0]?.getAttribute('charset')).toBe('utf-8')
  expect(head[1]?.getAttribute('content')).toBe(FRAME_CSP)
  expect(head[2]?.getAttribute('content')).toBe('no-referrer')
  expect(head[3]?.textContent).toContain('nonce-1')
  const embedded = /JSON\.parse\(("(?:[^"\\]|\\.)*")\)/u.exec(head[3]!.textContent)![1]!
  const init = JSON.parse(JSON.parse(embedded) as string) as { storage: object; viewport: unknown }
  expect(Object.keys(init.storage)).toEqual(['k', '__proto__'])
  expect(init.viewport).toEqual({ width: 1280, height: 800 })
  expect(head[3]?.textContent).toContain(',window,function rewriteViewportUnits(css, size)')
  expect(head[3]?.textContent).not.toContain('</script><b>')
  expect(doc.querySelector('base')).toBeNull()
  expect(doc.querySelectorAll('style')[0]?.textContent).toBe('h1{color:red}<\\/style>')
  expect(doc.querySelector('link[href="https://cdn.example/x.css"]')).not.toBeNull()
  const scripts = [...doc.querySelectorAll('body script')]
  expect(scripts[0]?.textContent).toBe('const s = "<\\/script>"')
  expect(scripts[0]?.hasAttribute('src')).toBe(false)
  expect(scripts[1]?.getAttribute('src')).toBe('gone.js')
  const images = [...doc.querySelectorAll('img')]
  expect(images[0]?.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/u)
  expect(images[2]?.getAttribute('src')).toBe('data:image/png;base64,AA')
  expect(images[3]?.getAttribute('src')).toBe('note.txt')
  expect(doc.querySelector('image')?.getAttribute('href')).toMatch(/^data:image\/svg\+xml/u)
})

it('declares UTF-8 first in place of the page\'s own charset and wraps an SVG board in a centered page', () => {
  const html = buildFrameDocument({ ...base, kind: 'html', entry: 'a.html', files: new Map([['a.html', '<title>t</title><meta charset="windows-1252"><p>x</p><meta charset="utf-8">']]) }).html
  const doc = parse(html)
  expect([...doc.querySelectorAll('meta[charset]')].map(meta => meta.getAttribute('charset'))).toEqual(['utf-8'])
  expect(doc.head.firstElementChild?.getAttribute('charset')).toBe('utf-8')
  const svg = parse(buildFrameDocument({ ...base, kind: 'svg', entry: 'c.svg', files: new Map([['c.svg', '<svg id="chart"></svg>']]) }).html)
  expect(svg.body.getAttribute('style')).toContain('place-items:center')
  expect(svg.querySelector('svg#chart')).not.toBeNull()
})

it('refuses a board whose entry file is missing', () => {
  expect(() => buildFrameDocument({ ...base, kind: 'html', entry: 'x.html', files: new Map() })).toThrow('no entry file x.html')
})

/** Text of a `data:` module URL. */
function moduleText(url: string): string {
  return decodeURIComponent(url.replace(/^data:text\/javascript;charset=utf-8,/u, ''))
}

it('rewrites relative module imports into data: modules, once per file, and reports missing and circular imports', () => {
  const files = new Map([
    ['index.html', '<script type="module" src="./main.js"></script><script type=" Module ">import { x } from \'./lib/x.js\'; import(\'./lib/y.js\')</script><script>import(\'./not-rewritten.js\')</script>'],
    ['main.js', 'import { x } from \'./lib/x.js\'\nimport "./side.js"\nimport React from \'react\'\nimport cdn from \'//cdn.example/x.js\'\nexport * from \'./lib/y.js\'\nimport { gone } from \'./gone.js\'\nimport { a } from \'./cycle-a.js\''],
    ['lib/x.js', 'import { y } from "../lib/y.js"; export const x = \'it\\\'s \' + y'],
    ['lib/y.js', 'export const y = 1'],
    ['side.js', ''],
    ['cycle-a.js', 'import { b } from \'./cycle-b.js\'; export const a = b'],
    ['cycle-b.js', 'import { a } from \'./cycle-a.js\'; export const b = a'],
  ])
  const built = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files })
  expect(built.missing).toEqual(['gone.js', 'cycle-a.js (circular import)'])
  const scripts = [...parse(built.html).querySelectorAll('script')].slice(1)
  const main = scripts[0]!.textContent
  expect(scripts[0]!.hasAttribute('src')).toBe(false)
  expect(main).toContain('from \'react\'')
  expect(main).toContain('from \'//cdn.example/x.js\'')
  expect(main).toContain('from \'./gone.js\'')
  const urls = [...main.matchAll(/(?:from|import)\s*['"](data:[^'"]+)['"]/gu)].map(match => match[1]!)
  expect(urls.every(url => !url.includes("'"))).toBe(true)
  expect(moduleText(urls[0]!)).toContain('from "data:text/javascript')
  expect(moduleText(moduleText(urls[0]!).match(/"(data:[^"]+)"/u)![1]!)).toBe('export const y = 1')
  expect(scripts[1]!.textContent).toMatch(/^import \{ x \} from 'data:text\/javascript;charset=utf-8,[^']+'; import\('data:/u)
  expect(scripts[1]!.textContent.indexOf(urls[0]!)).toBeGreaterThan(0)
  expect(scripts[2]!.textContent).toBe('import(\'./not-rewritten.js\')')
  const cycle = moduleText(urls.at(-1)!)
  expect(cycle).toMatch(/^import \{ b \} from 'data:/u)
  expect(moduleText(cycle.match(/'(data:[^']+)'/u)![1]!)).toContain('from \'./cycle-a.js\'')
})

it('builds a standalone page without the policy or the runtime', () => {
  const files = new Map([['index.html', '<html><head><title>T</title></head><body><script src="app.js"></script></body></html>'], ['app.js', 'go()']])
  const built = buildStandaloneDocument({ kind: 'html', entry: 'index.html', files })
  expect(built.missing).toEqual([])
  expect(built.html).not.toContain('Content-Security-Policy')
  expect(built.html).not.toContain('dsh-artifact-port')
  expect(parse(built.html).documentElement.hasAttribute('data-theme')).toBe(false)
  expect(parse(built.html).querySelector('script')?.textContent).toBe('go()')
})


it('removes refresh directives, which would navigate the frame', () => {
  const files = new Map([['index.html', '<head><meta http-equiv=" Refresh " content="0;url=https://evil.example/"><meta http-equiv="content-type" content="text/html"></head><svg></svg>'], ['a.svg', '<svg><meta http-equiv="refresh" content="0"/></svg>']])
  const page = parse(buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files }).html)
  expect([...page.querySelectorAll('meta[http-equiv]')].map(meta => meta.getAttribute('http-equiv'))).toEqual(['Content-Security-Policy', 'content-type'])
  const svg = parse(buildFrameDocument({ ...base, kind: 'svg', entry: 'a.svg', files }).html)
  expect([...svg.querySelectorAll('meta[http-equiv]')].map(meta => meta.getAttribute('http-equiv'))).toEqual(['Content-Security-Policy'])
})

/** Text of a base64 `data:` module URL. */
function base64Module(url: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(url.replace(/^data:text\/javascript;base64,/u, '')), character => character.charCodeAt(0)))
}

it('maps library specifiers to data: modules ahead of every script and inlines named library scripts', () => {
  const large = `export const text = "${'é'.repeat(40_000)}"; // </script>`
  const libraries = { modules: { react: 'export default 1', d3: large }, scripts: { tailwindcss: 'tw("</script>")' } }
  const files = new Map([
    ['index.html', '<head><script type="module">import React from \'react\'</script><meta charset="utf-8"><script src=" tailwindcss "></script><script type="module" src="tailwindcss"></script></head><body><script src="constructor"></script></body>'],
  ])
  const built = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files, libraries })
  expect(built.missing).toEqual(['tailwindcss', 'constructor'])
  const head = [...parse(built.html).head.children]
  expect(head.map(element => element.localName)).toEqual(['meta', 'meta', 'meta', 'script', 'script', 'script', 'script', 'script'])
  expect(head[0]?.getAttribute('charset')).toBe('utf-8')
  expect(head[1]?.getAttribute('content')).toBe(FRAME_CSP)
  expect(head[4]?.getAttribute('type')).toBe('importmap')
  const map = JSON.parse(head[4]!.textContent) as { imports: Record<string, string> }
  expect(Object.keys(map.imports)).toEqual(['react', 'd3'])
  expect(base64Module(map.imports.react!)).toBe('export default 1')
  expect(base64Module(map.imports.d3!)).toBe(large)
  expect(head[4]!.textContent).not.toContain('</script')
  expect(head[5]?.textContent).toBe('import React from \'react\'')
  expect(head[6]?.textContent).toBe('tw("<\\/script>")')
  expect(head[6]?.hasAttribute('src')).toBe(false)
  expect(head[7]?.getAttribute('src')).toBe('tailwindcss')
})

it('adds no library code to a board that uses none, and inlines libraries into a standalone page', () => {
  const files = new Map([['index.html', '<p>plain</p><script type="module">go()</script>']])
  const without = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files })
  const empty = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files, libraries: { modules: {}, scripts: {} } })
  expect(empty.html).toBe(without.html)
  expect(without.html).not.toContain('importmap')
  const standalone = buildStandaloneDocument({
    kind: 'html', entry: 'index.html', files: new Map([['index.html', '<script type="module">import \'three\'</script>']]), libraries: { modules: { three: 'x' }, scripts: {} },
  })
  expect(standalone.html).not.toContain('Content-Security-Policy')
  expect(parse(standalone.html).querySelector('script[type="importmap"]')?.textContent).toBe('{"imports":{"three":"data:text/javascript;base64,eA=="}}')
})

it('allows fonts and every other resource only from data:, blob:, or the document itself, never from a network scheme', () => {
  const directives = new Map(FRAME_CSP.split('; ').map((directive) => {
    const [name = '', ...sources] = directive.split(' ')
    return [name, sources] as const
  }))
  expect(directives.get('default-src')).toEqual(["'none'"])
  expect(directives.get('font-src')).toEqual(['data:'])
  expect(directives.get('connect-src')).toEqual(["'none'"])
  for (const sources of directives.values()) {
    for (const source of sources) expect(["'none'", "'unsafe-inline'", "'unsafe-eval'", 'data:', 'blob:']).toContain(source)
  }
})

it('puts the font stylesheet ahead of the page\'s own styles in framed, standalone, SVG, and preview documents, and nothing without fonts', () => {
  const archivo = '/*! Bundled license notices */\n@font-face{font-family:"Archivo";src:url(data:font/woff2;base64,AA) format("woff2")}</style>'
  const inter = '@font-face{font-family:"Inter";src:url(data:font/woff2;base64,AB) format("woff2")}'
  // Stylesheets join in catalog order whatever order the record lists them in.
  const fonts = { archivo, inter }
  const files = new Map([
    ['index.html', '<head><style>h1{font-family:"Archivo",sans-serif}</style></head><body><h1>Hi</h1></body>'],
    ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text font-family="Archivo">A</text></svg>'],
  ])
  const framed = parse(buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files, fonts }).html)
  expect([...framed.head.children].map(element => element.localName)).toEqual(['meta', 'meta', 'meta', 'script', 'style', 'style'])
  expect(framed.querySelectorAll('style')[0]?.textContent).toBe(`${inter}${archivo.replace('</style>', '<\\/style>')}`)
  expect(framed.querySelectorAll('style')[1]?.textContent).toBe('h1{font-family:"Archivo",sans-serif}')
  const standalone = parse(buildStandaloneDocument({ kind: 'html', entry: 'index.html', files, fonts }).html)
  expect(standalone.querySelectorAll('style')[0]?.textContent).toContain('@font-face{font-family:"Archivo"')
  const svg = parse(buildFrameDocument({ ...base, kind: 'svg', entry: 'logo.svg', files, fonts }).html)
  expect(svg.head.querySelector('style')?.textContent).toContain('@font-face')
  const preview = parse(buildPreviewDocument({ entry: 'index.html', files, theme: 'light', fonts }))
  expect(preview.querySelectorAll('style')[0]?.textContent).toContain('@font-face')
  for (const empty of [undefined, {}]) {
    const html = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files, fonts: empty }).html
    expect(html).not.toContain('@font-face')
    expect(parse(html).querySelectorAll('style')).toHaveLength(1)
  }
})

it('gives an SVG image the stylesheets of the fonts it names, because an image cannot use the page\'s fonts', () => {
  const fonts = { 'archivo': '/*! <Archivo> & notice */@font-face{font-family:"Archivo"}', 'jetbrains-mono': '@font-face{font-family:"JetBrains Mono"}' }
  const files = new Map([
    ['index.html', '<code style="font-family: JetBrains Mono">x</code><img src="title.svg"><img src="plain.svg">'],
    ['title.svg', '<svg xmlns="http://www.w3.org/2000/svg" data-x="a>b"><text font-family="Archivo">A</text></svg>'],
    ['plain.svg', '<svg xmlns="http://www.w3.org/2000/svg"><text>A</text></svg>'],
  ])
  const images = [...parse(buildStandaloneDocument({ kind: 'html', entry: 'index.html', files, fonts }).html).querySelectorAll('img')]
  const svg = images.map(image => decodeURIComponent(image.getAttribute('src')!.replace('data:image/svg+xml;charset=utf-8,', '')))
  expect(svg[0]).toBe(`<svg xmlns="http://www.w3.org/2000/svg" data-x="a>b"><style><![CDATA[${fonts.archivo}]]></style><text font-family="Archivo">A</text></svg>`)
  expect(new DOMParser().parseFromString(svg[0]!, 'image/svg+xml').querySelector('parsererror')).toBeNull()
  expect(svg[1]).toBe(files.get('plain.svg'))
})

it('builds a preview without scripts, links, refreshes, or a base URL, behind the network-off policy', () => {
  const files = new Map([
    ['index.html', '<head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example/"><link rel="stylesheet" href="a.css"><link rel="preconnect" href="https://evil.example/"></head><body><script>run()</script><script type="module">import "./m.js"</script><h1>Hi'],
    ['a.css', 'h1{color:red}'],
    ['m.js', 'export {}'],
  ])
  const page = parse(buildPreviewDocument({ entry: 'index.html', files, theme: 'dark' }))
  expect(page.documentElement.getAttribute('data-theme')).toBe('dark')
  expect([...page.querySelectorAll('meta[http-equiv]')].map(meta => meta.getAttribute('content'))).toEqual([FRAME_CSP])
  expect(page.head.firstElementChild?.getAttribute('charset')).toBe('utf-8')
  expect(page.querySelectorAll('script, link, base')).toHaveLength(0)
  expect(page.querySelector('style')?.textContent).toBe('h1{color:red}')
  expect(page.querySelector('h1')?.textContent).toBe('Hi')
})

it('previews an entry cut partway through its doctype, which Chromium parses to no root element, as an empty page', () => {
  // jsdom parses such a text to a root element, so the next parse returns what Chromium's does.
  const rootless = document.implementation.createHTMLDocument('')
  rootless.documentElement.remove()
  const spy = vi.spyOn(DOMParser.prototype, 'parseFromString')
  try {
    spy.mockReturnValueOnce(rootless)
    const page = parse(buildPreviewDocument({ entry: 'index.html', files: new Map([['index.html', '<!docty']]), theme: 'dark' }))
    expect(page.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(page.body.childNodes).toHaveLength(0)
  } finally {
    spy.mockRestore()
  }
})

it('treats references and paths that are not valid URLs as unresolvable, and text cut inside a character as valid', () => {
  const files = new Map([
    ['index.html', '<link rel="stylesheet" href="100%.css"><img src="/\\["><img src="cut.svg"><script type="module">import "./cut.js"</script>'],
    ['100%.css', 'p{margin:0}'],
    ['cut.svg', '<svg>\ud83d'],
    ['cut.js', 'export const s = "\ud83d'],
  ])
  const page = parse(buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files }).html)
  expect(page.querySelector('style')?.textContent).toBe('p{margin:0}')
  const images = [...page.querySelectorAll('img')]
  expect(images[0]?.getAttribute('src')).toBe('/\\[')
  expect(images[1]?.getAttribute('src')).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%3E%EF%BF%BD')
  expect(page.querySelector('body script')?.textContent).toContain('%EF%BF%BD')
  const odd = new Map([['/\\[.html', '<img src="cut.svg">'], ['cut.svg', '<svg/>']])
  const preview = parse(buildPreviewDocument({ entry: '/\\[.html', files: odd, theme: 'light' }))
  expect(preview.querySelector('img')?.getAttribute('src')).toBe('cut.svg')
})

it('starts a page-mode build in a framed page that names one', () => {
  const files = new Map([['index.html', '<h1>Hi</h1>']])
  const plain = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files })
  expect(parse(plain.html).querySelector('script')!.textContent).toMatch(/,undefined\);document\.currentScript\.remove\(\);$/u)
  const built = buildFrameDocument({ ...base, kind: 'html', entry: 'index.html', files, build: { mode: 'page', unitLimit: 300, minSize: 6, hold: true } })
  const runtime = parse(built.html).querySelector('script')!.textContent
  expect(runtime).toContain('\\"build\\":{\\"entry\\":\\"index.html\\",\\"scriptNonce\\":\\"\\",\\"mode\\":\\"page\\",\\"unitLimit\\":300,\\"minSize\\":6,\\"hold\\":true}')
  expect(runtime).not.toMatch(/,undefined\);document\.currentScript\.remove\(\);$/u)
})

it('lets only scripts with the script nonce run in a draft frame, and marks its own head elements', () => {
  expect(draftFrameCsp('abc')).toBe(FRAME_CSP.replace("script-src 'unsafe-inline' 'unsafe-eval' blob: data:", "script-src 'nonce-abc'"))
  expect(draftFrameCsp('abc').split('; ').filter(directive => directive.startsWith('script-src'))).toEqual(["script-src 'nonce-abc'"])
  const html = buildDraftDocument({ entry: 'pages/index.html', nonce: 'n', scriptNonce: 'sn', theme: 'dark', viewport: null, build: { unitLimit: 400, minSize: 6 } })
  const doc = parse(html)
  expect(html.startsWith('<!doctype html><html')).toBe(true)
  expect(doc.documentElement.getAttribute('data-theme')).toBe('dark')
  expect(doc.body.innerHTML).toBe('')
  expect([...doc.head.children].map(element => [element.localName, element.hasAttribute('data-dsh-frame')])).toEqual([
    ['meta', true], ['meta', true], ['meta', true], ['script', false],
  ])
  expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')!.getAttribute('content')).toBe(draftFrameCsp('sn'))
  const script = doc.querySelector('script')!
  expect(script.getAttribute('nonce')).toBe('sn')
  expect(script.textContent).toContain('\\"build\\":{\\"mode\\":\\"draft\\",\\"hold\\":false,\\"entry\\":\\"pages/index.html\\",\\"scriptNonce\\":\\"sn\\",\\"unitLimit\\":400,\\"minSize\\":6}')
})
