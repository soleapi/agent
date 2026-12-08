/**
 * Boards that use the bundled libraries and fonts run in a real browser: in the sandboxed, network-off frame the view
 * builds, and as the standalone page the download holds, opened from disk with every network request refused.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildFrameFont, buildFrameLibrary, type FrameFontName, type FrameLibraryName } from '../frame-libraries.ts'
import { buildFrameDocument, buildStandaloneDocument, FRAME_CSP, type StandaloneDocumentInput } from '../src/client/frame/document.ts'
import { moduleSpecifiers } from '../src/client/frame/imports.ts'
import { compileJsx } from '../src/client/frame/jsx.ts'
import { prepareFrameSources, type FrameSources } from '../src/client/frame/sources.ts'

const built = new Map<FrameLibraryName, ReturnType<typeof buildFrameLibrary>>()
const loaders = {
  lexer: async () => moduleSpecifiers,
  compiler: async () => compileJsx,
  library: async (name: FrameLibraryName) => {
    const bundle = built.get(name) ?? buildFrameLibrary(name)
    built.set(name, bundle)
    return await bundle
  },
  font: async (name: FrameFontName) => await buildFrameFont(name),
}

let browser: Browser
let context: BrowserContext
const messages: string[] = []
const requests: string[] = []

beforeAll(async () => {
  // The document builder parses HTML with the page's DOMParser, which Node lacks.
  globalThis.DOMParser = new JSDOM().window.DOMParser
  browser = await chromium.launch()
  context = await browser.newContext()
  // Only the standalone page itself may load, from disk; every other request fails and is recorded.
  await context.route('**/*', async (route) => {
    const url = route.request().url()
    if (url.startsWith('file:') && url.endsWith('.html')) { await route.continue(); return }
    requests.push(url)
    await route.abort()
  })
  context.on('console', (message) => { messages.push(message.text()) })
})

afterAll(async () => {
  await browser.close()
  expect(requests).toEqual([])
})

async function prepare(input: StandaloneDocumentInput): Promise<FrameSources> {
  return await prepareFrameSources(input, loaders)
}

/** Load a board the way the view does: a blob document in an iframe with the artifact sandbox. */
async function openFrame(input: StandaloneDocumentInput): Promise<{ frame: Frame; html: string }> {
  const sources = await prepare(input)
  expect(sources.problems).toEqual([])
  const { html, missing } = buildFrameDocument({
    ...input, files: sources.files, libraries: sources.libraries, fonts: sources.fonts, storage: {}, nonce: 'n', theme: 'light', viewport: null,
  })
  expect(missing).toEqual([])
  const page = await context.newPage()
  await page.setContent('<iframe id="board" sandbox="allow-scripts allow-forms" style="width:800px;height:600px"></iframe>')
  await page.evaluate((text) => {
    document.querySelector('iframe')!.src = URL.createObjectURL(new Blob([text], { type: 'text/html' }))
  }, html)
  await page.waitForFunction(() => document.querySelector('iframe')!.contentWindow !== null)
  const frame = await (await page.$('iframe'))!.contentFrame()
  return { frame: frame!, html }
}

const reactBoard: StandaloneDocumentInput = {
  kind: 'html',
  entry: 'index.html',
  files: new Map([
    ['index.html', '<!doctype html><html><head><title>Counter</title></head><body><div id="root"></div><script type="module" src="App.jsx"></script></body></html>'],
    ['App.jsx', 'import { createRoot } from \'react-dom/client\'\nimport Counter from \'./Counter.jsx\'\n\ncreateRoot(document.getElementById(\'root\')).render(<Counter start={2} />)\n'],
    ['Counter.jsx', 'import { useState } from \'react\'\n\nexport default function Counter({ start }) {\n  const [count, setCount] = useState(start)\n  return <button id="count" onClick={() => setCount(count + 1)}>Count: {count}</button>\n}\n'],
  ]),
}

describe('bundled libraries in a sandboxed frame', () => {
  it('renders a React board from JSX modules under the unchanged network-off policy', async () => {
    const { frame, html } = await openFrame(reactBoard)
    expect(new JSDOM(html).window.document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(FRAME_CSP)
    const button = frame.locator('#count')
    await expect.poll(async () => await button.textContent()).toBe('Count: 2')
    await button.click()
    await expect.poll(async () => await button.textContent()).toBe('Count: 3')
    expect(messages.filter(text => /Content Security Policy|Failed to resolve/u.test(text))).toEqual([])
  })

  it('resolves D3, Chart.js, and three.js imports', async () => {
    const { frame } = await openFrame({
      kind: 'html',
      entry: 'index.html',
      files: new Map([
        ['index.html', '<canvas id="chart"></canvas><p id="out"></p><script type="module" src="main.js"></script>'],
        ['main.js', [
          'import * as d3 from \'d3\'',
          'import Chart from \'chart.js/auto\'',
          'import { Colors } from \'chart.js\'',
          'import * as THREE from \'three\'',
          'const chart = new Chart(document.getElementById(\'chart\'), { type: \'bar\', data: { labels: [\'a\'], datasets: [{ data: [1] }] } })',
          'd3.select(\'#out\').text([typeof d3.scaleLinear, chart.config.type, typeof Colors, new THREE.Vector3(1, 2, 2).length()].join(\' \'))',
        ].join('\n')],
      ]),
    })
    await expect.poll(async () => await frame.locator('#out').textContent()).toBe('function bar object 3')
  })

  it('styles elements with Tailwind utility classes and decodes the page as UTF-8 after the inlined library', async () => {
    const { frame } = await openFrame({
      kind: 'html',
      entry: 'index.html',
      files: new Map([['index.html', '<html><head><script src="tailwindcss"></script><meta charset="windows-1252"></head><body><div id="box" class="p-4 bg-red-500">Boîte ✓</div></body></html>']]),
    })
    const box = frame.locator('#box')
    await expect.poll(async () => await box.evaluate(element => getComputedStyle(element).paddingTop)).toBe('16px')
    expect(await box.textContent()).toBe('Boîte ✓')
    expect(await box.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  })
})

/** An SVG image whose text names Archivo, which it can draw in only with fonts of its own. */
const titleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="80"><text x="0" y="60" font-size="56" font-weight="900" font-family="Archivo, serif">Wide</text></svg>'

/**
 * A page that sets the same text in a bundled family and in fallbacks, each in its own inline-block span, and shows the
 * same SVG image as a file of the artifact and as an absolute `data:` URL the document builder leaves alone.
 */
const fontBoard: StandaloneDocumentInput = {
  kind: 'html',
  entry: 'index.html',
  files: new Map([
    ['index.html', `<link rel="stylesheet" href="type.css"><p><span id="wide">Wide Archivo</span></p><p><span id="normal">Wide Archivo</span></p><p><span id="fallback">Wide Archivo</span></p><p><span id="light">Wide Archivo</span></p><p><code id="narrow">iiiiiiii</code></p><p><code id="broad">MMMMMMMM</code></p><p><code id="serif">iiiiiiii</code></p><img id="titled" src="title.svg"><img id="untitled" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(titleSvg)}"><script type="module" src="main.js"></script>`],
    ['type.css', [
      'span { display: inline-block; font-size: 64px; font-weight: 900 }',
      '#wide { font-family: "Archivo", system-ui, "PingFang SC", sans-serif; font-stretch: 125% }',
      '#normal { font-family: archivo, sans-serif; font-stretch: 100% }',
      '#fallback { font-family: sans-serif; font-stretch: 125% }',
      '#light { font-family: "Archivo", sans-serif; font-stretch: 125%; font-weight: 400 }',
      'code { display: inline-block; font-size: 32px; font-family: serif }',
    ].join('\n')],
    ['title.svg', titleSvg],
    ['main.js', 'for (const id of [\'narrow\', \'broad\']) document.getElementById(id).style.fontFamily = "\'JetBrains Mono\', serif"\n'],
  ]),
}

/** Faces and measured widths of the font board, once every face the page uses has loaded. */
async function measureFonts(target: Frame | Page): Promise<Record<string, number | boolean | string[]>> {
  await expect.poll(async () => await target.evaluate(() => (document.getElementById('narrow') as HTMLElement).style.fontFamily)).not.toBe('')
  return await target.evaluate(async () => {
    await document.fonts.ready
    await document.fonts.load('900 expanded 64px Archivo')
    await document.fonts.load('32px "JetBrains Mono"')
    const width = (id: string): number => document.getElementById(id)!.getBoundingClientRect().width
    return {
      loaded: [...document.fonts].filter(face => face.status === 'loaded').map(face => `${face.family} ${face.unicodeRange.split(',')[0] ?? ''}`).sort(),
      archivo: document.fonts.check('900 expanded 64px Archivo'),
      mono: document.fonts.check('32px "JetBrains Mono"'),
      wide: width('wide'), normal: width('normal'), fallback: width('fallback'), light: width('light'),
      narrow: width('narrow'), broad: width('broad'), serif: width('serif'),
    }
  })
}

/** Whether the SVG image that is an artifact file draws its text differently from the same image without fonts. */
async function svgImageUsesFont(target: Frame | Page): Promise<boolean> {
  await expect.poll(async () => await target.evaluate(() => ['titled', 'untitled'].map(id => (document.getElementById(id) as HTMLImageElement).naturalWidth))).toEqual([320, 320])
  const [titled, untitled] = await Promise.all(['#titled', '#untitled'].map(async selector => await target.locator(selector).screenshot()))
  return !titled!.equals(untitled!)
}

function expectBundledFaces(measured: Record<string, number | boolean | string[]>): void {
  expect(measured.loaded).toEqual(['Archivo U+0-FF', 'JetBrains Mono U+0-FF'])
  expect(measured.archivo).toBe(true)
  expect(measured.mono).toBe(true)
  // The width axis widens the same text, and the face differs from the fallback at the same requested width.
  expect(measured.wide as number).toBeGreaterThan((measured.normal as number) * 1.1)
  expect(Math.abs((measured.wide as number) - (measured.fallback as number))).toBeGreaterThan(4)
  // The weight axis widens it too.
  expect(measured.wide as number).toBeGreaterThan((measured.light as number) * 1.05)
  // A monospaced face gives narrow and broad letters one advance, which the serif fallback does not.
  expect(measured.narrow).toBeCloseTo(measured.broad as number, 0)
  expect(Math.abs((measured.narrow as number) - (measured.serif as number))).toBeGreaterThan(4)
}

describe('bundled fonts', () => {
  it('renders Archivo at weight 900 and width 125% and JetBrains Mono from inlined data in the sandboxed frame', async () => {
    const { frame, html } = await openFrame(fontBoard)
    expect(html).toContain('SIL OPEN FONT LICENSE Version 1.1')
    expect(html).toContain('@fontsource-variable/archivo@5.3.1')
    expect(html).not.toContain('"Inter"')
    expectBundledFaces(await measureFonts(frame))
    await expect.poll(async () => await svgImageUsesFont(frame)).toBe(true)
    expect(messages.filter(text => /Content Security Policy|Failed to decode downloaded font|OTS parsing error/u.test(text))).toEqual([])
  })

  it('gives a page that names no bundled family no font data', async () => {
    const plain: StandaloneDocumentInput = { kind: 'html', entry: 'index.html', files: new Map([['index.html', '<h1 style="font-family: system-ui">Interval archivos</h1>']]) }
    const { frame, html } = await openFrame(plain)
    expect(html).not.toContain('@font-face')
    expect(html.length).toBeLessThan(40_000)
    expect(await frame.evaluate(() => document.fonts.size)).toBe(0)
  })
})

describe('standalone download', () => {
  let directory: string
  beforeAll(() => { directory = mkdtempSync(join(tmpdir(), 'dsh-artifact-standalone-')) })
  afterAll(() => { rmSync(directory, { recursive: true, force: true }) })

  it('opens a React board from disk without the network', async () => {
    const sources = await prepare(reactBoard)
    const file = join(directory, 'main.html')
    writeFileSync(file, buildStandaloneDocument({ ...reactBoard, files: sources.files, libraries: sources.libraries }).html)
    const page = await context.newPage()
    await page.goto(pathToFileURL(file).href)
    await expect.poll(async () => await page.locator('#count').textContent()).toBe('Count: 2')
  })

  it('opens a board with bundled fonts from disk without the network', async () => {
    const sources = await prepare(fontBoard)
    const file = join(directory, 'fonts.html')
    const { files, libraries, fonts } = sources
    writeFileSync(file, buildStandaloneDocument({ ...fontBoard, files, libraries, fonts }).html)
    const page = await context.newPage()
    await page.goto(pathToFileURL(file).href)
    expectBundledFaces(await measureFonts(page))
    await expect.poll(async () => await svgImageUsesFont(page)).toBe(true)
  })
})
