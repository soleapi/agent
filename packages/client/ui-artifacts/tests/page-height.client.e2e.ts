/**
 * Whole-page boards in a real browser: the frame runtime reports its document's height over the channel, the parent
 * resizes the sandboxed frame the way the canvas does, and each kind of page settles without growing without end.
 */
import { JSDOM } from 'jsdom'
import { chromium, type Browser } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildFrameDocument } from '../src/client/frame/document.ts'
import { followPage, initialPageHeight, type PageHeight } from '../src/client/page-height.ts'

const BASE = 800
const LIMIT = 20_000

let browser: Browser

beforeAll(async () => {
  // The document builder parses HTML with the page's DOMParser, which Node lacks.
  globalThis.DOMParser = new JSDOM().window.DOMParser
  browser = await chromium.launch()
})

afterAll(async () => { await browser.close() })

/**
 * Show a page in a sandboxed frame at the board height, follow its size reports until none arrive for a while, and
 * return the board's final state and the number of reports.
 */
async function settle(html: string): Promise<{ state: PageHeight; reports: number; frameHeight: number }> {
  const built = buildFrameDocument({ kind: 'html', entry: 'index.html', files: new Map([['index.html', html]]), storage: {}, nonce: 'n', theme: 'light' })
  const page = await browser.newPage()
  let state = initialPageHeight(BASE)
  let reports = 0
  await page.exposeFunction('follow', (height: number, viewport: number) => {
    reports += 1
    state = followPage(state, { height, viewport }, BASE, LIMIT)
    return state.shown
  })
  const frameStyle = `display:block;border:0;width:1280px;height:${String(BASE)}px`
  await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts allow-forms" style="${frameStyle}"></iframe></body>`)
  await page.evaluate((text) => {
    const frame = document.querySelector('iframe')!
    const follow = Reflect.get(window, 'follow') as (height: number, viewport: number) => Promise<number>
    window.addEventListener('message', (event: MessageEvent<{ type?: string; nonce?: string }>) => {
      if (event.source !== frame.contentWindow || event.data.type !== 'dsh-artifact-hello') return
      const channel = new MessageChannel()
      channel.port1.onmessage = async (message: MessageEvent<{ type: string; height: number; viewport: number }>) => {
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
  await page.close()
  return { state, reports, frameHeight }
}

it('grows a normal flowing page to its content height', async () => {
  const { state, frameHeight } = await settle('<!doctype html><body style="margin:0"><main style="height:2400px">Long page</main></body>')
  expect(state).toEqual({ phase: 'settled', shown: 2400, content: 2400 })
  expect(frameHeight).toBe(2400)
}, 30_000)

it('keeps a body with min-height: 100vh stable, short or long', async () => {
  const short = await settle('<!doctype html><style>body{margin:0;min-height:100vh}</style><p>Short</p>')
  // The paragraph's margin collapses through the body, so the page stays 16px taller than any frame.
  expect(short.state).toEqual({ phase: 'fixed', shown: BASE })
  expect(short.frameHeight).toBe(BASE)
  expect(short.reports).toBeLessThan(6)
  const long = await settle('<!doctype html><style>body{margin:0;min-height:100vh}</style><h1>Title</h1><main style="height:2400px">Long</main>')
  expect(long.state.phase).toBe('settled')
  expect(long.state.shown).toBeGreaterThan(2400)
  expect(long.state.shown).toBeLessThan(2600)
  expect(long.frameHeight).toBe(long.state.shown)
  expect(long.reports).toBeLessThan(6)
}, 30_000)

it('keeps several height: 100vh sections at the board height without a resize loop', async () => {
  const { state, frameHeight, reports } = await settle('<!doctype html><style>body{margin:0}section{height:100vh}</style><section>A</section><section>B</section><section>C</section>')
  expect(state).toEqual({ phase: 'fixed', shown: BASE })
  expect(frameHeight).toBe(BASE)
  expect(reports).toBeLessThan(6)
}, 30_000)

it('keeps a one-screen app with html, body { height: 100% } at the board height', async () => {
  const { state, frameHeight } = await settle('<!doctype html><style>html,body{height:100%;margin:0}#app{height:100%;display:grid;place-items:center}</style><div id="app">App</div>')
  expect(state).toEqual({ phase: 'settled', shown: BASE, content: BASE })
  expect(frameHeight).toBe(BASE)
}, 30_000)
