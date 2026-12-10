// @vitest-environment jsdom
/** Preparing a board compiles the JSX it reaches and loads only the libraries its pages name and the fonts its files name. */
import { expect, it, vi } from 'vitest'
import type { StandaloneDocumentInput } from '../src/client/frame/document.ts'
import { moduleSpecifiers } from '../src/client/frame/imports.ts'
import { compileJsx } from '../src/client/frame/jsx.ts'
import type { FrameFontName } from '../src/client/frame/fonts.ts'
import type { FrameLibraryBundle, FrameLibraryName } from '../src/client/frame/libraries.ts'
import { prepareFrameSources, unresolvedSpecifier, type SourceLoaders } from '../src/client/frame/sources.ts'

const BUNDLES: Readonly<Record<FrameLibraryName, FrameLibraryBundle>> = {
  react: { modules: { 'dsh-frame-library/react': 'core', react: 'react', 'react/jsx-runtime': 'jsx', 'react-dom/client': 'client' }, scripts: {} },
  d3: { modules: { d3: 'd3' }, scripts: {} },
  chart: { modules: { 'chart.js/auto': 'chart', 'chart.js': 'facade' }, scripts: {} },
  three: { modules: { three: 'three' }, scripts: {} },
  tailwind: { modules: {}, scripts: { tailwindcss: 'tw' } },
}

type Mocked = ReturnType<typeof vi.fn>

function loaders(): SourceLoaders & { lexer: Mocked; compiler: Mocked; library: Mocked; font: Mocked } {
  return {
    lexer: vi.fn(async () => moduleSpecifiers),
    compiler: vi.fn(async () => compileJsx),
    library: vi.fn(async (name: FrameLibraryName) => BUNDLES[name]),
    font: vi.fn(async (name: FrameFontName) => `/* ${name} */`),
  }
}

function html(entry: string, files: Record<string, string> = {}): StandaloneDocumentInput {
  return { kind: 'html', entry: 'index.html', files: new Map(Object.entries({ 'index.html': entry, ...files })) }
}

it('finds static, side-effect, re-export, and dynamic imports, but not those inside comments, strings, or templates', () => {
  const text = [
    'import a from \'a\';import{b}from"b"',
    'import {',
    '  c,',
    '} from \'c\'',
    '  import \'d\'',
    'export * from \'./e.js\'',
    'const f = await import(\'f\')',
    'const prose = "copied from \'wiki\'; import \'quoted\'"',
    '// import gone from \'commented\'',
    '/* import(\'blocked\') */',
    'const g = `import(\'templated\')`; import(\'a\'); import(name); import.meta.url',
  ].join('\n')
  expect(moduleSpecifiers(text)).toEqual(['a', 'b', 'c', 'd', './e.js', 'f'])
  expect(moduleSpecifiers('import \'x\'; const broken = `${')).toEqual([])
})

it('prepares a board without module scripts synchronously, without loading the lexer', () => {
  const load = loaders()
  const input = html('<script src="app.js"></script><script src="https://cdn.example/react.js"></script><script>import(\'react\')</script>', { 'app.js': 'import(\'d3\')' })
  const sources = prepareFrameSources(input, load)
  expect(sources).toEqual({ files: input.files, libraries: { modules: {}, scripts: {} }, fonts: {}, problems: [] })
  expect(load.lexer).not.toHaveBeenCalled()
  expect(load.compiler).not.toHaveBeenCalled()
  expect(load.library).not.toHaveBeenCalled()
  expect(load.font).not.toHaveBeenCalled()
})

it('reads module imports with the lexer, ignoring commented ones, and loads no library a board does not use', async () => {
  const load = loaders()
  const input = html('<script type="module">import { x } from \'./x.js\'; import cdn from \'https://cdn.example/x.js\'\n// import \'lodash\'</script><script type="module" src="https://cdn.example/m.js"></script>', {
    'x.js': 'export const x = 1 /* import * as d3 from \'d3\' */; const label = "import(\'three\')"',
  })
  const pending = prepareFrameSources(input, load)
  expect(pending).toBeInstanceOf(Promise)
  expect(await pending).toEqual({ files: input.files, libraries: { modules: {}, scripts: {} }, fonts: {}, problems: [] })
  expect(load.lexer).toHaveBeenCalledTimes(1)
  expect(load.compiler).not.toHaveBeenCalled()
  expect(load.library).not.toHaveBeenCalled()
})

it('loads the library a dynamic import with a literal names', async () => {
  const load = loaders()
  const sources = await prepareFrameSources(html('<script type="module">document.onclick = async () => { const d3 = await import(\'d3\') }</script>'), load)
  expect(sources.libraries.modules).toEqual({ d3: 'd3' })
})

it('prepares an svg board synchronously, since it has no html entry', () => {
  const load = loaders()
  expect(prepareFrameSources({ kind: 'svg', entry: 'c.svg', files: new Map([['c.svg', '<svg><script type="module">import \'d3\'</script></svg>']]) }, load)).toEqual({
    files: new Map([['c.svg', '<svg><script type="module">import \'d3\'</script></svg>']]), libraries: { modules: {}, scripts: {} }, fonts: {}, problems: [],
  })
})

it('compiles the JSX modules a board reaches and loads the compiler and each library once', async () => {
  const load = loaders()
  const input = html('<head><script src=" tailwindcss "></script></head><div id="root"></div><script type="module" src="src/App.jsx"></script>', {
    'src/App.jsx': 'import { createRoot } from \'react-dom/client\'\nimport Card from \'./Card.tsx\'\nimport \'./missing.jsx\'\ncreateRoot(document.body).render(<Card title="t" />)\n',
    'src/Card.tsx': 'import App from \'./App.jsx\'\nexport default ({ title }: { title: string }) => <h1>{title}</h1>\n',
    'src/Unused.jsx': 'this is not <JSX',
  })
  const pending = prepareFrameSources(input, load)
  expect(pending).toBeInstanceOf(Promise)
  const sources = await pending
  expect(sources.problems).toEqual([])
  expect(sources.files.get('src/App.jsx')).toContain('_jsx(Card')
  expect(sources.files.get('src/Card.tsx')).toContain('from "react/jsx-runtime"')
  expect(sources.files.get('src/Card.tsx')).not.toContain('title: string')
  expect(sources.files.get('src/Unused.jsx')).toBe('this is not <JSX')
  expect(sources.libraries).toEqual({ modules: BUNDLES.react.modules, scripts: { tailwindcss: 'tw' } })
  expect(load.compiler).toHaveBeenCalledTimes(1)
  expect(load.lexer).toHaveBeenCalledTimes(1)
  expect(load.library.mock.calls.map(([name]) => name as string).sort()).toEqual(['react', 'tailwind'])
})

it('loads a library a compiled module names only after compiling it', async () => {
  const load = loaders()
  const sources = await prepareFrameSources(html('<script type="module" src="App.jsx"></script>', { 'App.jsx': 'document.body.append(<b />)' }), load)
  expect(Object.keys(sources.libraries.modules)).toContain('react/jsx-runtime')
  expect(load.library).toHaveBeenCalledTimes(1)
})

it('reports syntax errors and imports no library provides, and loads the libraries a board does use', async () => {
  const sources = await prepareFrameSources(html('<script type="module">import _ from \'lodash\'; import * as d3 from \'d3\'</script><script type="module" src="App.jsx"></script>', {
    'App.jsx': 'import Chart from \'chart.js/auto\'\nimport * as THREE from \'three\'\nconst x = <div>\n',
  }), loaders())
  expect(sources.problems).toEqual([
    { kind: 'unsupported', path: 'index.html', specifier: 'lodash' },
    { kind: 'syntax', path: 'App.jsx', line: 3, column: 17, message: 'Unterminated JSX contents' },
  ])
  expect(sources.files.get('App.jsx')).toContain('<div>')
  expect(Object.keys(sources.libraries.modules).sort()).toEqual(['chart.js', 'chart.js/auto', 'd3', 'three'])
})

it('rejects when a chunk fails to load, as the source chunks do', async () => {
  const load = loaders()
  load.library.mockRejectedValueOnce(new Error('offline'))
  await expect(prepareFrameSources(html('<script type="module">import \'d3\'</script>'), load)).rejects.toThrow('offline')
  await expect(prepareFrameSources(html('<script type="module" src="a.jsx"></script>', { 'a.jsx': '<p />' })))
    .rejects.toThrow('frame libraries exist only in the built Client package')
})

it('loads each font the files a board reaches name, once, alongside the libraries, and none that only other files name', async () => {
  const load = loaders()
  const input = html('<link rel="stylesheet" href="site.css"><link rel="stylesheet" href="gone.css"><link rel="stylesheet"><h1 style="font-family: \'Archivo\'">A</h1><img src="logo.svg"><svg><image href="https://cdn.example/x.svg"></image></svg><script src="app.js"></script><script type="module" src="App.jsx"></script>', {
    'site.css': 'body { font-family: "INTER", system-ui; } code { font: 14px/1.5 JetBrains  Mono, monospace }',
    'logo.svg': '<svg><text font-family="Archivo">A</text></svg>',
    'app.js': 'document.body.style.fontFamily = \'Inter Tight\'',
    'App.jsx': 'import { createRoot } from \'react-dom/client\'\nimport \'./Title.jsx\'\ncreateRoot(document.body).render(<b style={{ fontFamily: \'Archivo\' }} />)\n',
    'Title.jsx': 'export const Title = () => <h1 style={{ fontFamily: "Libre Franklin" }} />',
    'other.css': 'p { font-family: "Archivo" }',
    'notes.md': 'Set in Libre Franklin.',
  })
  const sources = await prepareFrameSources(input, load)
  expect(sources.fonts).toEqual({
    'inter': '/* inter */', 'inter-tight': '/* inter-tight */', 'archivo': '/* archivo */', 'libre-franklin': '/* libre-franklin */', 'jetbrains-mono': '/* jetbrains-mono */',
  })
  expect(load.font.mock.calls.map(([name]) => name as string).sort()).toEqual(['archivo', 'inter', 'inter-tight', 'jetbrains-mono', 'libre-franklin'])
  expect(Object.keys(sources.libraries.modules)).toContain('react')
  const plain = await prepareFrameSources(html('<p>plain</p><link rel="stylesheet" href="site.css">', { 'site.css': 'p { color: red }', 'other.css': 'p { font-family: Archivo }' }), load)
  expect(plain.fonts).toEqual({})
})

it('loads the fonts of a board that needs no other chunk, and rejects when a font chunk fails', async () => {
  const load = loaders()
  const input = html('<p style="font-family: Libre Franklin">p</p>')
  const pending = prepareFrameSources(input, load)
  expect(pending).toBeInstanceOf(Promise)
  expect(await pending).toEqual({ files: input.files, libraries: { modules: {}, scripts: {} }, fonts: { 'libre-franklin': '/* libre-franklin */' }, problems: [] })
  expect(load.lexer).not.toHaveBeenCalled()
  load.font.mockRejectedValueOnce(new Error('offline'))
  await expect(prepareFrameSources(input, load)).rejects.toThrow('offline')
  await expect(prepareFrameSources(input)).rejects.toThrow('frame fonts exist only in the built Client package')
})

it('reads the specifier from each browser\'s module resolution error', () => {
  expect([
    'Uncaught TypeError: Failed to resolve module specifier "lodash". Relative references must start with either "/", "./", or "../".',
    'TypeError: The specifier “lodash/fp” was a bare specifier, but was not remapped to anything.',
    'TypeError: Module name, \'@scope/pkg\' does not resolve to a valid URL.',
    'Uncaught ReferenceError: lodash is not defined',
  ].map(unresolvedSpecifier)).toEqual(['lodash', 'lodash/fp', '@scope/pkg', undefined])
})
