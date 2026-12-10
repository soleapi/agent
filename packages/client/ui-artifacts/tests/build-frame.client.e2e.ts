/**
 * Draft frames and build units in a real browser: a page streamed in chunks into a draft frame keeps its nodes, runs
 * none of its own scripts or handlers, reports units with stable ids and roles, and hides each unit until the parent
 * reveals it. A published page asked to hold stays hidden until the parent's first reveal.
 */
import { JSDOM } from 'jsdom'
import { chromium, type Browser, type Frame, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { UNIT_ROLES, parseUnitBatch, type BuildUnit } from '../src/client/build/units.ts'
import { buildDraftDocument, buildFrameDocument } from '../src/client/frame/document.ts'

let browser: Browser

beforeAll(async () => {
  // The document builders parse HTML with the page's DOMParser, which Node lacks.
  globalThis.DOMParser = new JSDOM().window.DOMParser
  browser = await chromium.launch()
})

afterAll(async () => { await browser.close() })

/** A landing page with a nav, a hero, buttons, a table, and an SVG chart, plus code that must never run. */
const LANDING = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Minutely</title>
<style>
body{margin:0;font:16px/1.5 system-ui}
nav{display:flex;gap:24px;align-items:center;padding:16px 40px;background:#fff;border-bottom:1px solid #dbe3ee}
.hero{padding:80px 40px;background:#dcebff;min-height:60vh}
.cta{display:inline-block;padding:12px 20px;border-radius:10px;background:#ff5a1f;color:#fff;text-decoration:none}
.card{margin:40px;padding:24px;border:1px solid #dbe3ee;border-radius:14px;box-shadow:0 2px 8px rgba(0,0,0,.08)}
table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #eee}
</style>
<script>window.flag = 'head script ran'</script>
</head><body onload="window.flag='onload ran'">
<nav id="top"><strong>Minutely</strong><a href="#how">How it works</a><a href="#price">Pricing</a><button type="button" onclick="window.flag='click ran'">Sign in</button></nav>
<section class="hero" id="hero"><h1>Minutes, done before the meeting ends</h1>
<p>Minutely listens to the whole meeting and writes decisions and owners into your team chat within a minute.</p>
<a class="cta" href="javascript:window.flag='link ran'">Start free trial</a>
<img src="missing.png" onerror="window.flag='onerror ran'" alt="" width="40" height="40">
<iframe srcdoc="<script>parent.flag='iframe ran'</script>"></iframe></section>
<section class="card" id="price"><h2>Pricing</h2>
<table><tr><th>Plan</th><th>Price</th></tr><tr><td>Free</td><td>$0</td></tr><tr><td>Team</td><td>$49</td></tr></table></section>
<section class="card" id="week"><h2>This week</h2>
<svg width="400" height="160" viewBox="0 0 400 160">${[40, 90, 60, 120, 80, 30, 100, 70].map((height, index) => `<rect x="${String(20 + index * 45)}" y="${String(150 - height)}" width="30" height="${String(height)}" fill="#9fb3cf"/>`).join('')}</svg></section>
<script>window.flag = 'body script ran'</script>
</body></html>`

interface Harness {
  readonly page: Page
  readonly frame: Frame
  /** Unit batches received so far, validated as the parent validates them. */
  readonly batches: { units: BuildUnit[]; removed: string[] }[]
  send: (message: unknown) => Promise<void>
  /** Units as last reported, by id. */
  units: () => Map<string, BuildUnit>
  /** Wait until no batch arrived for a while. */
  settle: () => Promise<void>
}

async function open(html: string, width = 1280): Promise<Harness> {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  const batches: Harness['batches'] = []
  await page.exposeFunction('report', (data: unknown) => {
    const batch = typeof data === 'object' && data !== null ? parseUnitBatch(data) : undefined
    if (batch === undefined) throw new Error('malformed batch')
    batches.push({ units: [...batch.units], removed: [...batch.removed] })
  })
  await page.setContent(`<body style="margin:0"><iframe sandbox="allow-scripts allow-forms" style="display:block;border:0;width:${String(width)}px;height:2400px"></iframe></body>`)
  await page.evaluate((text) => {
    const element = document.querySelector('iframe')!
    const report = Reflect.get(window, 'report') as (data: unknown) => Promise<void>
    window.addEventListener('message', (event: MessageEvent<{ type?: string; nonce?: string }>) => {
      if (event.source !== element.contentWindow || event.data.type !== 'dsh-artifact-hello') return
      const channel = new MessageChannel()
      Reflect.set(window, 'port', channel.port1)
      channel.port1.onmessage = async (message: MessageEvent<{ type: string }>) => {
        if (message.data.type === 'units') await report(message.data)
      }
      element.contentWindow!.postMessage({ type: 'dsh-artifact-port', nonce: event.data.nonce }, '*', [channel.port2])
    })
    element.src = URL.createObjectURL(new Blob([text], { type: 'text/html' }))
  }, html)
  await page.waitForFunction(() => Reflect.get(window, 'port') !== undefined)
  const frame = page.frames()[1]!
  await frame.waitForLoadState('load')
  const harness: Harness = {
    page, frame, batches,
    send: async (message) => { await page.evaluate((data) => { (Reflect.get(window, 'port') as MessagePort).postMessage(data) }, message) },
    units: () => {
      const all = new Map<string, BuildUnit>()
      for (const batch of batches) {
        for (const id of batch.removed) all.delete(id)
        for (const unit of batch.units) all.set(unit.id, unit)
      }
      return all
    },
    settle: async () => {
      let seen = -1
      while (seen !== batches.length) {
        seen = batches.length
        await page.waitForTimeout(400)
      }
    },
  }
  return harness
}

function draftDocument(): string {
  return buildDraftDocument({
    entry: 'index.html', nonce: 'n', scriptNonce: 'script-nonce', theme: 'light', viewport: { width: 1280, height: 800 },
    build: { unitLimit: 400, minSize: 6 },
  })
}

const draft = (html: string) => ({ type: 'draft', html, styles: {}, fonts: '', scripts: {} })

describe('a draft frame', () => {
  it('merges streamed chunks into the same nodes without reloading, and never runs the page\'s code', async () => {
    const harness = await open(draftDocument())
    const { frame } = harness
    const loads = await frame.evaluate(() => performance.getEntriesByType('navigation').length)
    const cut = LANDING.indexOf('<p>Minutely listens')
    await harness.send(draft(LANDING.slice(0, cut + 40)))
    await frame.waitForFunction(() => document.querySelector('h1') !== null)
    await frame.evaluate(() => {
      Reflect.set(window, 'firstHeading', document.querySelector('h1'))
      Reflect.set(window, 'firstNav', document.querySelector('nav'))
      Reflect.set(window, 'firstStyle', document.querySelector('head style:not([data-dsh-frame])'))
    })
    expect(await frame.evaluate(() => document.querySelector('p')?.textContent)).toBe('Minutely listens to the whole meeting')
    for (let end = cut + 120; end < LANDING.length; end += 160) await harness.send(draft(LANDING.slice(0, end)))
    await harness.send(draft(LANDING))
    await frame.waitForFunction(() => document.querySelectorAll('svg rect').length === 8)
    const kept = await frame.evaluate(() => ({
      heading: document.querySelector('h1') === Reflect.get(window, 'firstHeading'),
      nav: document.querySelector('nav') === Reflect.get(window, 'firstNav'),
      style: document.querySelector('head style:not([data-dsh-frame])') === Reflect.get(window, 'firstStyle'),
      paragraph: document.querySelector('p')?.textContent,
      navigations: performance.getEntriesByType('navigation').length,
    }))
    expect(kept).toMatchObject({ heading: true, nav: true, style: true, navigations: loads })
    expect(kept.paragraph).toContain('within a minute.')
    // Nothing the page wrote ran, not even when its handlers' events fire.
    await frame.evaluate(() => {
      document.querySelector('button')?.click()
      document.querySelector<HTMLAnchorElement>('a.cta')?.click()
      window.dispatchEvent(new Event('load'))
    })
    await harness.page.waitForTimeout(200)
    const leftovers = await frame.evaluate(() => ({
      flag: Reflect.has(window, 'flag'),
      scripts: document.querySelectorAll('script:not([data-dsh-frame])').length,
      iframes: document.querySelectorAll('iframe').length,
      handlers: [...document.querySelectorAll('*')].filter(element => [...element.attributes].some(attribute => attribute.name.startsWith('on'))).length,
      javascriptLinks: [...document.querySelectorAll('[href]')].filter(element => /^javascript:/iu.test(element.getAttribute('href') ?? '')).length,
    }))
    expect(leftovers).toEqual({ flag: false, scripts: 0, iframes: 0, handlers: 0, javascriptLinks: 0 })
    await harness.page.close()
  })

  it('reports units with stable ids and roles, and hides each until it is revealed', async () => {
    const harness = await open(draftDocument())
    const { frame } = harness
    const early = LANDING.indexOf('<section class="card" id="price">')
    await harness.send(draft(LANDING.slice(0, early)))
    await harness.settle()
    const before = harness.units()
    for (let end = early + 100; end < LANDING.length; end += 200) await harness.send(draft(LANDING.slice(0, end)))
    await harness.send(draft(LANDING))
    await harness.settle()
    const after = harness.units()
    // Units found early keep their ids as the page grows below them.
    for (const [id, unit] of before) expect(after.get(id)?.kind, id).toBe(unit.kind)
    const kinds = new Map([...after.values()].map(unit => [unit.id, unit.kind]))
    const roles = new Set([...after.values()].map(unit => UNIT_ROLES[unit.kind]))
    expect(roles).toEqual(new Set(['layout', 'copy', 'visual', 'data']))
    expect(kinds.get('0:nav')).toBe('section')
    expect(kinds.get('1:section')).toBe('section')
    expect(kinds.get('1.0:h1')).toBe('heading')
    expect(kinds.get('1.1:p')).toBe('paragraph')
    expect(kinds.get('1.2:a')).toBe('button')
    expect(kinds.get('0.3:button')).toBe('button')
    expect(kinds.get('2.1:table')).toBe('table')
    expect([...after.values()].filter(unit => unit.kind === 'row')).toHaveLength(3)
    expect(kinds.get('3.1:svg')).toBe('chart')
    expect([...after.values()].filter(unit => unit.kind === 'bar' && unit.id.startsWith('3.1.'))).toHaveLength(8)
    expect(after.get('1:section')?.section).toBe('Hero')
    expect(after.get('1.0:h1')).toMatchObject({ section: 'Hero', text: 37, x: 40 })
    // Every unit is hidden until revealed: text by visibility, a band by losing its background.
    const look = async () => await frame.evaluate(() => ({
      heading: getComputedStyle(document.querySelector('h1')!).visibility,
      hero: getComputedStyle(document.querySelector('.hero')!).backgroundColor,
    }))
    expect(await look()).toEqual({ heading: 'hidden', hero: 'rgba(0, 0, 0, 0)' })
    await harness.send({ type: 'build-reveal', units: [{ id: '1:section', ms: 0 }, { id: '1.0:h1', ms: 300 }] })
    await frame.waitForFunction(() => getComputedStyle(document.querySelector('h1')!).visibility === 'visible')
    expect(await frame.evaluate(() => document.querySelector('h1')!.getAnimations().length)).toBe(1)
    expect(await look()).toEqual({ heading: 'visible', hero: 'rgb(220, 235, 255)' })
    // A later update keeps what was revealed revealed.
    await harness.send(draft(`${LANDING}<!-- -->`))
    await harness.page.waitForTimeout(300)
    expect((await look()).heading).toBe('visible')
    expect(await frame.evaluate(() => getComputedStyle(document.querySelector('p')!).visibility)).toBe('hidden')
    await harness.send({ type: 'build-end' })
    await frame.waitForFunction(() => document.querySelectorAll('[data-dsh-unit]').length === 0)
    await harness.page.close()
  })
})

describe('a published page asked to hold', () => {
  it('stays hidden until the first reveal, which shows the revealed units and leaves the rest hidden', async () => {
    const page = `<!doctype html><html><body style="margin:0"><div id="root"></div><script type="module">
      const root = document.getElementById('root')
      setTimeout(() => { root.innerHTML = '<header style="background:#123;height:80px"><h1 style="color:#fff">Built by script</h1></header><p>Body text</p>' }, 50)
    </script></body></html>`
    const built = buildFrameDocument({
      kind: 'html', entry: 'index.html', files: new Map([['index.html', page]]), storage: {}, nonce: 'n', theme: 'light',
      viewport: { width: 1280, height: 800 }, build: { mode: 'page', unitLimit: 400, minSize: 6, hold: true },
    })
    const harness = await open(built.html)
    await harness.settle()
    const units = harness.units()
    expect([...units.values()].map(unit => [unit.id, unit.kind])).toEqual([['0.0:header', 'section'], ['0.0.0:h1', 'heading'], ['0.1:p', 'paragraph']])
    expect(await harness.frame.evaluate(() => getComputedStyle(document.querySelector('p')!).visibility)).toBe('hidden')
    await harness.send({ type: 'build-reveal', units: [{ id: '0.1:p', ms: 0 }] })
    await harness.frame.waitForFunction(() => getComputedStyle(document.querySelector('p')!).visibility === 'visible')
    expect(await harness.frame.evaluate(() => getComputedStyle(document.querySelector('h1')!).visibility)).toBe('hidden')
    await harness.page.close()
  })
})
