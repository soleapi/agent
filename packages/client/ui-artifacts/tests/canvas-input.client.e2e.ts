/**
 * The artifact view's canvas in a real browser, compiled from source: a pinch or Ctrl + wheel over a board's sandboxed
 * page zooms the canvas without zooming the application, a trackpad scroll over it pans the canvas, canvas keys
 * pressed inside the page reach the canvas but typing in the page's input or the comment draft does not, and Space +
 * drag and middle-button drags pan.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Frame, type Page } from 'playwright'
import { build } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { afterAll, beforeAll, expect, it } from 'vitest'

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = join(PACKAGE, '../../..')
/** A secure origin, so the view can mint frame nonces; the browser serves the fixture from it. */
const ORIGIN = 'http://localhost:4173'

let browser: Browser
let fixture: { script: string; css: string }

/** Bundle a page that shows one artifact in the real view, with an in-memory data layer and the real frame hub. */
async function compileFixture(): Promise<{ script: string; css: string }> {
  const source = (relative: string): string => JSON.stringify(join(PACKAGE, 'src/client', relative).replaceAll('\\', '/'))
  const entry = join(PACKAGE, 'canvas-input-fixture.tsx').replaceAll('\\', '/')
  const page = `<!doctype html><html><body style="margin:0;font:16px sans-serif">
    <main style="height:400px;padding:24px">Board page <input id="field" aria-label="Field"></main>
    <script>addEventListener('wheel', (event) => { setTimeout(() => { document.body.dataset.wheel = String(event.defaultPrevented) }) }, { passive: false })</script>
  </body></html>`
  const code = `
    import { createRoot } from 'react-dom/client'
    import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
    import { ArtifactView } from ${source('ArtifactView.tsx')}
    import { createBoardViews } from ${source('board-views.ts')}
    import { FrameHub } from ${source('frame/bridge.ts')}
    import { en } from ${source('locales.ts')}
    const t = (key, params = {}) => en[key].replace(/\\{(\\w+)\\}/gu, (_, name) => String(params[name]))
    const id = 'art_k1_0123abcd'
    const boards = [{ id: 'main', name: 'Main', kind: 'html', entry: 'index.html', x: 0, y: 0, width: 600, height: 500 }]
    const snapshot = {
      artifact: { id, title: 'Canvas', boards: 1, kinds: ['html'], head: 1, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1, layoutRevision: 0 },
      version: { artifact: id, version: 1, title: 'Canvas', boards, files: [], author: { kind: 'user' }, createdAt: 1 },
      files: [{ path: 'index.html', text: ${JSON.stringify(page)} }],
    }
    const data = {
      snapshot: async () => snapshot, versions: async () => [{ version: 1, author: { kind: 'user' }, createdAt: 1 }], storage: async () => ({}),
      comments: async () => [], addComment: async () => { throw new Error('unused') }, resolveComments: async () => [], reportProblems: () => {},
      layout: async () => [], moveBoard: async () => [], publish: async () => { throw new Error('unused') }, restore: async () => { throw new Error('unused') },
      ask: async () => '', download: () => {}, hub: new FrameHub({ writeStorage: async () => {} }), openLink: () => {},
      boardViews: createBoardViews(createSnapshotStore({})),
    }
    createRoot(document.getElementById('root')).render(
      <ArtifactView id={id} head={1} data={data} pageHeightLimit={20000} theme="light" t={t} />,
    )
  `
  const result = await build({
    configFile: false,
    root: PACKAGE,
    logLevel: 'error',
    plugins: [
      tsconfigPaths({ projects: [join(REPO, 'tsconfig.base.json')] }),
      { name: 'canvas-input-fixture', resolveId: id => id === entry ? entry : undefined, load: id => id === entry ? code : undefined },
    ],
    oxc: { jsx: { runtime: 'automatic', development: false } },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, minify: false, lib: { entry, name: 'CanvasInputFixture', formats: ['iife'] } },
  })
  if ('on' in result) throw new Error('expected an in-memory build, not a watcher')
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output)
  return {
    script: outputs.flatMap(output => output.type === 'chunk' ? [output.code] : []).join('\n'),
    css: outputs.flatMap(output => output.type === 'asset' && output.fileName.endsWith('.css') ? [String(output.source)] : []).join('\n'),
  }
}

beforeAll(async () => {
  browser = await chromium.launch()
  fixture = await compileFixture()
}, 120_000)

afterAll(async () => { await browser.close() })

/** The view in a 1400 × 900 window, once its board's page is connected and forwards canvas input. */
async function open(): Promise<{ page: Page; board: Frame }> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.route(`${ORIGIN}/**`, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><html><head><meta charset="utf-8"><style>${fixture.css}</style></head><body style="margin:0"><div id="root" style="width:1400px;height:900px"></div><script>${fixture.script}</script></body></html>`,
  }))
  await page.goto(`${ORIGIN}/`)
  const element = await page.waitForSelector('iframe[title="Main"]')
  const board = (await element.contentFrame())!
  await board.waitForSelector('#field')
  // The page asks for its channel as it parses; the parent's request to forward input follows the connection.
  await page.waitForTimeout(300)
  return { page, board }
}

/** The canvas view: the plane's offset and scale, and the zoom percentage the tools bar shows. */
async function view(page: Page): Promise<{ x: number; y: number; zoom: number; label: string }> {
  return await page.evaluate(() => {
    const plane = document.querySelector<HTMLElement>('[style*="translate("]')!
    const match = /translate\((?<x>[-\d.e]+)px, (?<y>[-\d.e]+)px\) scale\((?<z>[-\d.e]+)\)/u.exec(plane.style.transform)!.groups!
    const label = document.querySelector('[aria-label^="Zoom, "]')!.getAttribute('aria-label')!
    return { x: Number(match.x), y: Number(match.y), zoom: Number(match.z), label }
  })
}

/** Centre of the board's frame on screen. */
async function boardCentre(page: Page): Promise<{ x: number; y: number }> {
  const box = (await page.locator('iframe[title="Main"]').boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const pressed = async (page: Page, name: string): Promise<string | null> =>
  await page.getByRole('button', { name, exact: true }).getAttribute('aria-pressed')

it('zooms the canvas, not the application, for Ctrl + wheel over a board, and pans it for a two-finger scroll', async () => {
  const { page, board } = await open()
  const before = await view(page)
  expect(before.label).toBe('Zoom, 100%')
  const centre = await boardCentre(page)
  await page.mouse.move(centre.x, centre.y)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -100)
  await page.keyboard.up('Control')
  await expect.poll(async () => (await view(page)).zoom).toBeCloseTo(2 ** 0.24, 3)
  // The page's frame cancelled the wheel, so the browser zooms neither the application nor the page.
  await expect.poll(async () => await board.evaluate(() => document.body.dataset.wheel)).toBe('true')
  const scale = await page.evaluate(() => [window.visualViewport!.scale, window.devicePixelRatio, document.documentElement.clientWidth])
  expect(scale).toEqual([1, 1, 1400])
  // The point under the pointer stays under it.
  const zoomed = await view(page)
  expect((centre.x - zoomed.x) / zoomed.zoom).toBeCloseTo((centre.x - before.x) / before.zoom, 0)

  // A trackpad's two-finger scroll is a wheel without modifiers; the page cannot scroll, so the canvas pans.
  await page.mouse.wheel(30, 60)
  await expect.poll(async () => { const now = await view(page); return [now.x - zoomed.x, now.y - zoomed.y, now.zoom] })
    .toEqual([-30, -60, zoomed.zoom])
  // The same over the background.
  await page.mouse.move(60, 300)
  await page.mouse.wheel(0, 40)
  await expect.poll(async () => (await view(page)).y - zoomed.y).toBe(-100)
  await page.close()
}, 60_000)

it('takes canvas keys from inside a board\'s page, but not while typing in its input or in the comment draft', async () => {
  const { page, board } = await open()
  const centre = await boardCentre(page)
  // Focus the page's body, then press canvas keys there.
  await page.mouse.click(centre.x, centre.y + 150)
  expect(await board.evaluate(() => document.activeElement === document.body)).toBe(true)
  await page.keyboard.press('Shift+Digit1')
  await page.keyboard.press('Control+Equal')
  await expect.poll(async () => (await view(page)).label).toBe('Zoom, 150%')
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1)
  await page.keyboard.press('Shift+Digit0')
  await expect.poll(async () => (await view(page)).label).toBe('Zoom, 100%')
  await page.keyboard.press('h')
  await expect.poll(async () => await pressed(page, 'Hand')).toBe('true')
  await page.keyboard.press('v')
  await expect.poll(async () => await pressed(page, 'Move')).toBe('true')

  // Typing in the page's input stays the page's.
  await board.click('#field')
  await page.keyboard.type('hc-')
  expect(await board.inputValue('#field')).toBe('hc-')
  await expect.poll(async () => await pressed(page, 'Move')).toBe('true')
  expect((await view(page)).label).toBe('Zoom, 100%')

  // A press on a tool keeps focus in the input, so the next letters still type there.
  await page.getByRole('button', { name: 'Hand', exact: true }).click()
  await page.keyboard.type('v')
  expect(await board.inputValue('#field')).toBe('hc-v')
  await expect.poll(async () => await pressed(page, 'Hand')).toBe('true')
  // With focus on the toolbar, keys pick tools; the Comment tool places a draft whose typing stays in the draft.
  await page.getByRole('button', { name: 'Hand', exact: true }).focus()
  await page.keyboard.press('c')
  await expect.poll(async () => await pressed(page, 'Comment')).toBe('true')
  await page.getByRole('button', { name: 'Place a comment on Main' }).click()
  const draft = page.getByRole('textbox', { name: 'Comment' })
  await draft.waitFor()
  await page.keyboard.type('vh')
  expect(await draft.inputValue()).toBe('vh')
  await expect.poll(async () => await pressed(page, 'Comment')).toBe('true')
  await page.close()
}, 60_000)

it('pans with Space + drag over a board, and with middle-button drags over the background and over a board', async () => {
  const { page } = await open()
  const centre = await boardCentre(page)
  // Focus the canvas background, hold Space, and drag across the board.
  await page.mouse.click(60, 300)
  const start = await view(page)
  await page.keyboard.down('Space')
  expect(await page.locator('[role="group"]').getAttribute('data-grab')).toBe('true')
  await page.mouse.move(centre.x, centre.y)
  await page.mouse.down()
  await page.mouse.move(centre.x + 50, centre.y + 20, { steps: 5 })
  await page.mouse.move(centre.x + 100, centre.y + 40, { steps: 5 })
  await page.mouse.up()
  await page.keyboard.up('Space')
  expect(await page.locator('[role="group"]').getAttribute('data-grab')).toBeNull()
  let now = await view(page)
  expect([now.x - start.x, now.y - start.y]).toEqual([100, 40])

  // A middle-button drag over the background.
  await page.mouse.move(60, 300)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(60, 360, { steps: 5 })
  await page.mouse.up({ button: 'middle' })
  const afterBackground = await view(page)
  expect([afterBackground.x - now.x, afterBackground.y - now.y]).toEqual([0, 60])

  // A middle-button drag over the board's page, which forwards it.
  now = afterBackground
  const over = await boardCentre(page)
  await page.mouse.move(over.x, over.y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(over.x - 40, over.y, { steps: 5 })
  await page.mouse.move(over.x - 80, over.y, { steps: 5 })
  await page.mouse.up({ button: 'middle' })
  await expect.poll(async () => (await view(page)).x - now.x).toBe(-80)
  await page.close()
}, 60_000)
