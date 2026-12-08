// @vitest-environment jsdom
/** Preparing a board compiles the JSX it reaches and loads only the libraries its pages name. */
import { expect, it, vi } from 'vitest'
import type { StandaloneDocumentInput } from '../src/client/frame/document.ts'
import { compileJsx } from '../src/client/frame/jsx.ts'
import type { FrameLibraryBundle, FrameLibraryName } from '../src/client/frame/libraries.ts'
import { moduleSpecifiers, prepareFrameSources, type SourceLoaders } from '../src/client/frame/sources.ts'

const BUNDLES: Readonly<Record<FrameLibraryName, FrameLibraryBundle>> = {
  react: { modules: { 'dsh-frame-library/react': 'core', react: 'react', 'react/jsx-runtime': 'jsx', 'react-dom/client': 'client' }, scripts: {} },
  d3: { modules: { d3: 'd3' }, scripts: {} },
  chart: { modules: { 'chart.js/auto': 'chart', 'chart.js': 'facade' }, scripts: {} },
  three: { modules: { three: 'three' }, scripts: {} },
  tailwind: { modules: {}, scripts: { tailwindcss: 'tw' } },
}

function loaders(): SourceLoaders & { compiler: ReturnType<typeof vi.fn>; library: ReturnType<typeof vi.fn> } {
  return {
    compiler: vi.fn(async () => compileJsx),
    library: vi.fn(async (name: FrameLibraryName) => BUNDLES[name]),
  }
}

function html(entry: string, files: Record<string, string> = {}): StandaloneDocumentInput {
  return { kind: 'html', entry: 'index.html', files: new Map(Object.entries({ 'index.html': entry, ...files })) }
}

it('finds static, side-effect, re-export, and dynamic imports, but not prose that mentions one', () => {
  const text = [
    'import a from \'a\';import{b}from"b"',
    'import {',
    '  c,',
    '} from \'c\'',
    '  import \'d\'',
    'export * from \'./e.js\'',
    'const f = await import(\'f\')',
    'const prose = "copied from \'wiki\'"',
    'const g = "x"; import(\'a\')',
  ].join('\n')
  expect(moduleSpecifiers(text)).toEqual(['a', 'b', 'c', './e.js', 'd', 'f'])
})

it('prepares a board that needs neither the compiler nor a library synchronously, without library code', () => {
  const load = loaders()
  const input = html('<script type="module">import { x } from \'./x.js\'; import cdn from \'https://cdn.example/x.js\'</script><script src="app.js"></script><script src="https://cdn.example/react.js"></script><script type="module" src="https://cdn.example/m.js"></script><script>import(\'react\')</script>', {
    'x.js': 'export const x = 1', 'app.js': 'go()',
  })
  const sources = prepareFrameSources(input, load)
  expect(sources).not.toBeInstanceOf(Promise)
  expect(sources).toEqual({ files: input.files, libraries: { modules: {}, scripts: {} }, problems: [] })
  expect(load.compiler).not.toHaveBeenCalled()
  expect(load.library).not.toHaveBeenCalled()
  expect(prepareFrameSources({ kind: 'svg', entry: 'c.svg', files: new Map([['c.svg', '<svg><script type="module">import \'d3\'</script></svg>']]) }, load)).toEqual({
    files: new Map([['c.svg', '<svg><script type="module">import \'d3\'</script></svg>']]), libraries: { modules: {}, scripts: {} }, problems: [],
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
