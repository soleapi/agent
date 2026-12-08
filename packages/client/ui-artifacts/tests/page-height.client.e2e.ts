/**
 * Whole-page boards in a real browser: the frame runtime reports its document's height over the channel, the parent
 * resizes the sandboxed frame the way the canvas does, and each kind of page settles without growing without end.
 * Viewport-relative lengths keep resolving to the board's set size while the frame grows.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildFrameDocument } from '../src/client/frame/document.ts'
import type { FrameLibraryBundle } from '../src/client/frame/libraries.ts'
import { unresolvedSpecifier } from '../src/client/frame/sources.ts'
import { followPage, initialPageHeight, type PageHeight } from '../src/client/page-height.ts'

const BASE = 800
const WIDTH = 1280
const LIMIT = 20_000

let browser: Browser

beforeAll(async () => {
  // The document builder parses HTML with the page's DOMParser, which Node lacks.
  globalThis.DOMParser = new JSDOM().window.DOMParser
  browser = await chromium.launch()
})

afterAll(async () => { await browser.close() })

/** What a page reported once its board stopped changing. */
interface Settled {
  readonly state: PageHeight
  readonly reports: number
  readonly frameHeight: number
  /** The page's `innerHeight` once settled. */
  readonly innerHeight: number
  /** Messages of the problems the page reported. */
  readonly diagnostics: readonly string[]
}

/**
 * Show a page in a sandboxed frame at the board size, with the board viewport the canvas gives it, follow its size
 * reports until none arrive for a while, and return the board's final state and what the page reported.
 */
async function settle(html: string, libraries?: FrameLibraryBundle): Promise<Settled> {
  const built = buildFrameDocument({
    kind: 'html', entry: 'index.html', files: new Map([['index.html', html]]), libraries, storage: {}, nonce: 'n', theme: 'light',
    viewport: { width: WIDTH, height: BASE },
  })
  const page = await browser.newPage()
  let state = initialPageHeight(BASE)
  let reports = 0
  await page.exposeFunction('follow', (height: number, viewport: number) => {
    reports += 1
    state = followPage(state, { height, viewport }, BASE, LIMIT)
    return state.shown
  })
  const diagnostics: string[] = []
  await page.exposeFunction('diagnose', (message: string) => { diagnostics.push(message) })
  const frameStyle = `display:block;border:0;width:${String(WIDTH)}px;height:${String(BASE)}px`
  await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts allow-forms" style="${frameStyle}"></iframe></body>`)
  await page.evaluate((text) => {
    const frame = document.querySelector('iframe')!
    const follow = Reflect.get(window, 'follow') as (height: number, viewport: number) => Promise<number>
    const diagnose = Reflect.get(window, 'diagnose') as (message: string) => Promise<void>
    window.addEventListener('message', (event: MessageEvent<{ type?: string; nonce?: string }>) => {
      if (event.source !== frame.contentWindow || event.data.type !== 'dsh-artifact-hello') return
      const channel = new MessageChannel()
      channel.port1.onmessage = async (message: MessageEvent<{ type: string; height: number; viewport: number; message: string }>) => {
        if (message.data.type === 'diagnostic') await diagnose(message.data.message)
        if (message.data.type !== 'size') return
        frame.style.height = `${String(await follow(message.data.height, message.data.viewport))}px`
      }
      frame.contentWindow!.postMessage({ type: 'dsh-artifact-port', nonce: event.data.nonce }, '*', [channel.port2])
    })
    frame.src = URL.createObjectURL(new Blob([text], { type: 'text/html' }))
  }, built.html)
  // Wait until a whole second passes without a report.
  let seen = -1
  while (seen !== reports) {
    seen = reports
    await page.waitForTimeout(1000)
  }
  const frameHeight = await page.evaluate(() => document.querySelector('iframe')!.getBoundingClientRect().height)
  const innerHeight = await (await (await page.$('iframe'))!.contentFrame())!.evaluate(() => window.innerHeight)
  await page.close()
  return { state, reports, frameHeight, innerHeight, diagnostics }
}

/** Sections of a landing page below its hero, each 600px tall. */
const SECTIONS = Array.from({ length: 5 }, (_, index) => `<section style="height:600px">Section ${String(index + 1)}</section>`).join('')

it('grows a normal flowing page to its content height', async () => {
  const { state, frameHeight } = await settle('<!doctype html><body style="margin:0"><main style="height:2400px">Long page</main></body>')
  expect(state).toEqual({ phase: 'settled', shown: 2400, content: 2400 })
  expect(frameHeight).toBe(2400)
}, 30_000)

it('grows a body with min-height: 100vh only by its collapsed margin, short or long', async () => {
  const short = await settle('<!doctype html><style>body{margin:0;min-height:100vh}</style><p>Short</p>')
  // The paragraph's margins collapse through the body, which stays one board viewport tall.
  expect(short.state.phase).toBe('settled')
  expect(short.state.shown).toBeGreaterThan(BASE)
  expect(short.state.shown).toBeLessThan(BASE + 40)
  expect(short.reports).toBeLessThan(6)
  const long = await settle('<!doctype html><style>body{margin:0;min-height:100vh}</style><h1>Title</h1><main style="height:2400px">Long</main>')
  expect(long.state.phase).toBe('settled')
  expect(long.state.shown).toBeGreaterThan(2400)
  expect(long.state.shown).toBeLessThan(2600)
  expect(long.frameHeight).toBe(long.state.shown)
  expect(long.reports).toBeLessThan(6)
}, 30_000)

it('grows a landing page whose hero has min-height: 100vh to its full length', async () => {
  const { state, frameHeight, innerHeight } = await settle(`<!doctype html><style>body{margin:0}.hero{min-height:100vh}</style><header class="hero">Hero</header>${SECTIONS}`)
  expect(state).toEqual({ phase: 'settled', shown: BASE + 3000, content: BASE + 3000 })
  expect(frameHeight).toBe(BASE + 3000)
  expect(innerHeight).toBe(BASE)
}, 30_000)

it('grows five height: 100vh sections to five board heights', async () => {
  const { state, frameHeight, reports } = await settle('<!doctype html><style>body{margin:0}section{height:100vh}</style>'
    + '<section>A</section><section>B</section><section>C</section><section>D</section><section>E</section>')
  expect(state).toEqual({ phase: 'settled', shown: 5 * BASE, content: 5 * BASE })
  expect(frameHeight).toBe(5 * BASE)
  expect(reports).toBeLessThan(6)
}, 30_000)

it('grows a Tailwind page whose hero is min-h-screen', async () => {
  const require = createRequire(import.meta.url)
  const tailwind = readFileSync(require.resolve('@tailwindcss/browser'), 'utf8')
  const { state, frameHeight } = await settle(
    `<!doctype html><script src="tailwindcss"></script><header class="min-h-screen bg-slate-900">Hero</header>${SECTIONS}<footer class="h-screen">End</footer>`,
    { modules: {}, scripts: { tailwindcss: tailwind } },
  )
  expect(state).toEqual({ phase: 'settled', shown: 2 * BASE + 3000, content: 2 * BASE + 3000 })
  expect(frameHeight).toBe(2 * BASE + 3000)
}, 30_000)

it('grows a page whose script sets heights of 100vh', async () => {
  const { state, frameHeight } = await settle('<!doctype html><style>body{margin:0}</style><div id="a">A</div><div id="b">B</div><div id="c">C</div>'
    + '<script>document.getElementById("a").style.height = "100vh"; document.getElementById("b").style.setProperty("height", "100vh");'
    + 'document.getElementById("c").style.cssText = "height: 50vh"</script>')
  expect(state).toEqual({ phase: 'settled', shown: 2.5 * BASE, content: 2.5 * BASE })
  expect(frameHeight).toBe(2.5 * BASE)
}, 30_000)

it('grows a page whose script builds shadow roots and style sheets with viewport units', async () => {
  const { state, innerHeight } = await settle('<!doctype html><style>body{margin:0}</style><div id="shadow"></div><div id="rule"></div><div class="adopted"></div>'
    + '<script>document.getElementById("shadow").attachShadow({ mode: "open" }).innerHTML = "<style>p{margin:0;height:100vh}</style><p>Shadow</p>";'
    // The page's own style element is its first style sheet.
    + 'const [first] = document.styleSheets; if (first.ownerNode.textContent === "body{margin:0}") first.insertRule("#rule{height:50vh}", 1);'
    + 'const sheet = new CSSStyleSheet(); sheet.replaceSync(".adopted{height:100vh}"); document.adoptedStyleSheets = [sheet]</script>')
  expect(state).toEqual({ phase: 'settled', shown: 2.5 * BASE, content: 2.5 * BASE })
  expect(innerHeight).toBe(BASE)
}, 30_000)

it('keeps a one-screen app with html, body { height: 100% } at the board height', async () => {
  const { state, frameHeight } = await settle('<!doctype html><style>html,body{height:100%;margin:0}#app{height:100%;display:grid;place-items:center}</style><div id="app">App</div>')
  expect(state).toEqual({ phase: 'settled', shown: BASE, content: BASE })
  expect(frameHeight).toBe(BASE)
}, 30_000)

it('reports an unresolved bare import with a message that names its specifier', async () => {
  const { diagnostics } = await settle('<!doctype html><script type="module">import _ from "lodash"</script>')
  expect(diagnostics.map(unresolvedSpecifier)).toEqual(['lodash'])
}, 30_000)
