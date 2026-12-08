// @vitest-environment jsdom
/** Boards that use JSX and bundled libraries: the view compiles them, adds the libraries to the frame, and reports problems. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactFrame } from '../src/client/ArtifactFrame.tsx'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import { FRAME_CSP } from '../src/client/frame/document.ts'
import { en } from '../src/client/locales.ts'
import { board, chooseMore, fakeData, hello, ID, LIMIT, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))
vi.mock('../src/client/frame/libraries/library-react.ts', () => ({
  default: { modules: { 'dsh-frame-library/react': 'export const react = 1', react: 'export default 1', 'react/jsx-runtime': 'export const jsx = 1', 'react-dom/client': 'export const createRoot = 1' }, scripts: {} },
}))

vi.mock('../src/client/frame/fonts/font-jetbrains-mono.ts', () => ({ default: '/*! JetBrains Mono notice */@font-face{font-family:"JetBrains Mono"}' }))

vi.mock('../src/client/frame/libraries/library-chart.ts', () => ({
  get default() {
    // A chunk loader may reject with a value that is not an Error.
    throw 'offline' as string | Error
  },
}))

const documents: Blob[] = []

beforeAll(() => {
  URL.createObjectURL = vi.fn((blob: Blob) => { documents.push(blob); return `blob:frame-${String(documents.length)}` })
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  documents.length = 0
})

const reactBoard = {
  'index.html': '<div id="root"></div><script type="module" src="App.jsx"></script>',
  'App.jsx': 'import { createRoot } from \'react-dom/client\'\ncreateRoot(document.getElementById(\'root\')).render(<h1>Hello</h1>)\n',
}

it('renders a JSX board with React from the import map under the unchanged frame policy', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], reactBoard) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  const frame = await screen.findByTitle('MAIN')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
  const page = new DOMParser().parseFromString(await documents.at(-1)!.text(), 'text/html')
  expect(page.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(FRAME_CSP)
  const map = JSON.parse(page.querySelector('script[type="importmap"]')!.textContent) as { imports: Record<string, string> }
  expect(Object.keys(map.imports)).toEqual(['dsh-frame-library/react', 'react', 'react/jsx-runtime', 'react-dom/client'])
  const app = page.querySelector('script[type="module"]')!.textContent
  expect(app).toContain('import {jsx as _jsx} from "react/jsx-runtime";import { createRoot } from \'react-dom/client\'')
  expect(app).toContain('_jsx(\'h1\', { children: "Hello"})')
  expect(screen.getByRole('button', { name: en.healthy })).toBeTruthy()
})

it('reports a JSX syntax error with its file and line, and an unsupported or unloadable library once', async () => {
  const { data, handlers } = fakeData({
    1: snapshot(1, [board('main', 'html', 'index.html'), board('charts', 'html', 'charts.html', 500)], {
      'index.html': '<script type="module" src="App.jsx"></script><script type="module">import _ from \'lodash\'</script>',
      'App.jsx': 'export default function App() {\n  return <div>\n}\n',
      'charts.html': '<script type="module">import * as d3 from \'d3\'</script>',
    }),
  })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  expect(await screen.findByRole('status')).toBeTruthy()
  await waitFor(() => { expect(screen.getByRole('button', { name: '3 errors' })).toBeTruthy() }, { timeout: 3000 })
  await waitFor(() => { expect(data.reportProblems).toHaveBeenCalledTimes(2) }, { timeout: 3000 })
  const reports = Object.fromEntries(vi.mocked(data.reportProblems).mock.calls.map(([, , boardId, problems]) => [boardId, problems]))
  expect(reports).toEqual({
    main: [
      { level: 'error', message: 'Syntax error in App.jsx at line 2, column 16: Unterminated JSX contents' },
      { level: 'error', message: 'index.html imports "lodash", which artifacts do not provide. Pages can import react, react/jsx-runtime, react-dom, react-dom/client, d3, chart.js/auto, chart.js, three.' },
    ],
    charts: [{ level: 'error', message: 'The page libraries or fonts did not load: artifacts: frame libraries exist only in the built Client package' }],
  })
  // The browser's own resolution error repeats the unsupported import; an error about another specifier does not.
  const frame = screen.getByTitle('MAIN')
  act(() => { hello(frame); fireEvent.load(frame) })
  act(() => {
    handlers[0]!.onDiagnostic({ level: 'error', message: 'Uncaught TypeError: Failed to resolve module specifier "lodash". Relative references must start with either "/", "./", or "../".' })
    handlers[0]!.onDiagnostic({ level: 'error', message: 'Uncaught TypeError: Failed to resolve module specifier "lodash-es". Relative references must start with either "/", "./", or "../".' })
  })
  await waitFor(() => { expect(screen.getByRole('button', { name: '4 errors' })).toBeTruthy() })
  const mainReport = (): string[] | undefined => vi.mocked(data.reportProblems).mock.calls.filter(([, , boardId]) => boardId === 'main').at(-1)?.[3].map(problem => problem.message)
  await waitFor(() => { expect(mainReport()).toHaveLength(3) }, { timeout: 3000 })
  expect(mainReport()).toEqual([
    reports.main![0]!.message, reports.main![1]!.message,
    'Uncaught TypeError: Failed to resolve module specifier "lodash-es". Relative references must start with either "/", "./", or "../".',
  ])
})

it('downloads a JSX board as a standalone page with its compiled modules and libraries', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], reactBoard) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await screen.findByTitle('MAIN')
  chooseMore(en.download)
  await waitFor(() => { expect(data.download).toHaveBeenCalled() })
  const zip = unzipSync(new Uint8Array(await vi.mocked(data.download).mock.calls[0]![1].arrayBuffer()))
  expect(strFromU8(zip['App.jsx']!)).toBe(reactBoard['App.jsx'])
  const page = strFromU8(zip['standalone/main.html']!)
  expect(page).toContain('"react-dom/client":"data:text/javascript;base64,')
  expect(page).toContain('_jsx(\'h1\'')
  expect(page).not.toContain('Content-Security-Policy')
})

it('frames and downloads a board with the bundled fonts its files name, and without the fonts they do not name', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html'), board('plain', 'html', 'plain.html', 500)], {
    'index.html': '<link rel="stylesheet" href="code.css"><pre>let x = 1</pre>',
    'code.css': 'pre { font-family: "JetBrains Mono", ui-monospace, monospace }',
    'plain.html': '<p>plain</p>',
  }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await screen.findByTitle('MAIN')
  await screen.findByTitle('PLAIN')
  const framed = await Promise.all(documents.map(async blob => await blob.text()))
  expect(framed.map(html => html.includes('@font-face{font-family:"JetBrains Mono"}')).sort()).toEqual([false, true])
  chooseMore(en.download)
  await waitFor(() => { expect(data.download).toHaveBeenCalled() })
  const zip = unzipSync(new Uint8Array(await vi.mocked(data.download).mock.calls[0]![1].arrayBuffer()))
  const page = new DOMParser().parseFromString(strFromU8(zip['standalone/main.html']!), 'text/html')
  expect([...page.querySelectorAll('style')].map(style => style.textContent)).toEqual([
    '/*! JetBrains Mono notice */@font-face{font-family:"JetBrains Mono"}', 'pre { font-family: "JetBrains Mono", ui-monospace, monospace }',
  ])
  expect(strFromU8(zip['standalone/plain.html']!)).not.toContain('@font-face')
})

it('reports a download that cannot include its libraries', async () => {
  const { data } = fakeData({ 1: snapshot(1, [board('main', 'html', 'index.html')], { 'index.html': '<script type="module">import \'three\'</script>' }) })
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={1} data={data} t={t} />)
  await screen.findByRole('button', { name: en.more })
  chooseMore(en.download)
  expect(await screen.findByText('The download was not created: artifacts: frame libraries exist only in the built Client package')).toBeTruthy()
  expect(data.download).not.toHaveBeenCalled()
})

it('shows the board prepared from its newest files and reports a library failure that is not an Error', async () => {
  const { data } = fakeData({})
  const onDiagnostics = vi.fn()
  const props = {
    artifact: ID, board: { ...board('main', 'html', 'index.html'), kind: 'html' as const }, hub: data.hub,
    access: { mode: 'interactive' as const, onDiagnostics, onOpenLink: vi.fn(), onAsk: vi.fn(), onLink: vi.fn(), onPageSize: vi.fn(), onInput: vi.fn() }, inert: false, theme: 'light' as const, viewport: 'board' as const, t,
  }
  const view = render(<ArtifactFrame {...props} files={new Map(Object.entries(reactBoard))} />)
  expect(screen.getByRole('status').textContent).toBe(en.loading)
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<p>plain</p>']])} />)
  expect(screen.getByTitle('MAIN')).toBeTruthy()
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(new DOMParser().parseFromString(await documents.at(-1)!.text(), 'text/html').querySelector('script[type="importmap"]')).toBeNull()
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<script type="module">import \'chart.js\'</script>']])} />)
  await waitFor(() => { expect(onDiagnostics).toHaveBeenLastCalledWith('main', [{ level: 'error', message: 'The page libraries or fonts did not load: offline' }]) })
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<script type="module">import Chart from \'chart.js/auto\'</script>']])} />)
  view.rerender(<ArtifactFrame {...props} files={new Map([['index.html', '<p>after</p>']])} />)
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(onDiagnostics).toHaveBeenLastCalledWith('main', [])
})

it('shows nothing in a read-only frame while its libraries load, then a frame that reports no problems', async () => {
  const { data } = fakeData({})
  const { container } = render(<ArtifactFrame theme="light" viewport="board" artifact={ID} board={{ ...board('main', 'html', 'index.html'), kind: 'html' }}
    files={new Map(Object.entries(reactBoard))} hub={data.hub} inert t={t} access={{ mode: 'read-only', onLoaded: vi.fn(), onStopped: vi.fn() }} />)
  expect(container.innerHTML).toBe('')
  await waitFor(() => { expect(container.querySelector('iframe[data-read-only]')).toBeTruthy() })
  expect(data.reportProblems).not.toHaveBeenCalled()
})
