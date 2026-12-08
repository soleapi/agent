// @vitest-environment jsdom
/** The frame runtime replaces browser storage, answers local fetches offline, and talks only over the handed-over port. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BuildParentMessage, FrameBuildInit } from '../src/client/frame/build.ts'
import { artifactFrameRuntime } from '../src/client/frame/runtime.ts'
import { rewriteViewportUnits } from '../src/client/frame/viewport.ts'

const sent: unknown[] = []
let channel: MessageChannel

const hello = vi.spyOn(window, 'postMessage')

/** The runtime's resize observer: its callback and the elements it watches. */
const resized = { callback: () => {}, targets: [] as Element[] }

/** The frame's own size, which the browser's `innerWidth` and `innerHeight` getters report. */
const frame = { width: 1280, height: 800 }

/** Visual viewport whose own size, like the browser's, comes from getters on its prototype. */
class FakeVisualViewport {
  get width(): number { return frame.width - 15 }
  get height(): number { return frame.height }
}

/** Give a window's documents mutable adopted style sheets, which jsdom lacks. */
function adoptable(target: Window & typeof globalThis): void {
  const adopted = new WeakMap<Document, CSSStyleSheet[]>()
  Object.defineProperty(target.Document.prototype, 'adoptedStyleSheets', {
    configurable: true,
    get(this: Document): CSSStyleSheet[] {
      const sheets = adopted.get(this) ?? []
      adopted.set(this, sheets)
      return sheets
    },
    set(this: Document, sheets: Iterable<CSSStyleSheet>) { adopted.set(this, [...sheets]) },
  })
}

/** The unit definitions the runtime adopted, by custom property. */
function units(): Record<string, string> {
  const sheet = document.adoptedStyleSheets.at(-1)!
  const { style } = sheet.cssRules[0] as CSSStyleRule
  return Object.fromEntries(['vw', 'vh', 'vmin', 'vmax'].map(axis => [axis, style.getPropertyValue(`--dsh-${axis}`)]))
}

/** CSS text the CSSOM methods received after the runtime's rewriting, by method. */
const cssomCalls: [string, unknown[]][] = []

beforeAll(() => {
  window.fetch = async () => new Response('native')
  // jsdom has no ResizeObserver.
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { resized.callback = () => { callback([], this) } }
    observe(target: Element): void { resized.targets.push(target) }
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => frame.width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => frame.height })
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: new FakeVisualViewport() })
  adoptable(window)
  const record = (prototype: object, name: string): void => {
    const method = Reflect.get(prototype, name) as (...args: unknown[]) => unknown
    Reflect.set(prototype, name, function (this: unknown, ...args: unknown[]) {
      cssomCalls.push([name, args])
      return Reflect.apply(method, this, args)
    })
  }
  record(CSSStyleSheet.prototype, 'insertRule')
  record(CSSStyleSheet.prototype, 'replace')
  record(CSSStyleSheet.prototype, 'replaceSync')
  record(CSSGroupingRule.prototype, 'insertRule')
  record(CSSStyleDeclaration.prototype, 'setProperty')
  const cssText = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText')!
  Object.defineProperty(CSSStyleDeclaration.prototype, 'cssText', {
    ...cssText,
    set(this: CSSStyleDeclaration, value: unknown) { cssomCalls.push(['cssText', [value]]); cssText.set!.call(this, value) },
  })
  document.documentElement.setAttribute('style', 'min-height:100vh')
  artifactFrameRuntime({
    nonce: 'right', storage: { saved: '1' }, entry: 'pages/index.html', viewport: { width: 1280, height: 800 },
    files: { 'pages/data.json': '{"ok":true}', 'pages/a b.txt': 'spaced', 'style.css': 'p{}', 'app.mjs': '', 'pic.svg': '<svg/>' },
  }, window, rewriteViewportUnits)
})
afterAll(() => { channel.port1.close() })

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function handOver(nonce: string, source: MessageEventSource | null = window.parent): MessageChannel {
  const next = new MessageChannel()
  next.port1.onmessage = (event) => { sent.push(event.data) }
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-port', nonce }, source, ports: [next.port2] }))
  return next
}

it('asks the parent for the port with its nonce', () => {
  expect(hello).toHaveBeenCalledWith({ type: 'dsh-artifact-hello', nonce: 'right' }, '*')
  hello.mockRestore()
})

it('queues messages until the port with the right nonce arrives, then ignores later handovers', async () => {
  localStorage.setItem('queued', 'yes')
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-port', nonce: 'right' }, source: window.parent }))
  window.dispatchEvent(new MessageEvent('message', { data: null, source: window.parent }))
  const wrong = handOver('wrong')
  const forged = handOver('right', null)
  channel = handOver('right')
  const late = handOver('right')
  await settle()
  expect(sent).toEqual([{ type: 'ready' }, { type: 'storage', seq: 1, writes: [{ key: 'queued', value: 'yes' }] }])
  for (const other of [wrong, forged, late]) other.port1.close()
})

it('keeps localStorage in the embedded snapshot and batches its writes to the parent', async () => {
  sent.length = 0
  expect(localStorage.getItem('saved')).toBe('1')
  localStorage.setItem('a', '2')
  ;(localStorage as Storage & Record<string, string>).b = '3'
  delete (localStorage as Storage & Record<string, string | undefined>).saved
  expect((localStorage as Storage & Record<string, string>).a).toBe('2')
  expect((localStorage as Storage & Record<symbol, unknown>)[Symbol.iterator]).toBeUndefined()
  expect(localStorage.length).toBe(3)
  expect(Object.keys(localStorage).sort()).toEqual(['a', 'b', 'queued'])
  expect('a' in localStorage).toBe(true)
  expect('getItem' in localStorage).toBe(true)
  expect(localStorage.key(0)).toBe('queued')
  expect(localStorage.key(9)).toBeNull()
  expect(Reflect.set(localStorage, 'getItem', 1)).toBe(false)
  expect(Reflect.set(localStorage, Symbol.iterator, 1)).toBe(false)
  expect(Reflect.deleteProperty(localStorage, Symbol.iterator)).toBe(true)
  expect(Reflect.getOwnPropertyDescriptor(localStorage, 'missing')).toBeUndefined()
  localStorage.removeItem('queued')
  await settle()
  expect(sent).toEqual([{ type: 'storage', seq: 2, writes: [{ key: 'a', value: '2' }, { key: 'b', value: '3' }, { key: 'saved', value: null }, { key: 'queued', value: null }] }])
  sent.length = 0
  localStorage.clear()
  await settle()
  expect(sent).toEqual([{ type: 'storage', seq: 3, writes: [{ key: 'a', value: null }, { key: 'b', value: null }] }])
})

it('applies storage changes from other frames and fires a storage event', async () => {
  const events: StorageEvent[] = []
  window.addEventListener('storage', (event) => { events.push(event) })
  channel.port1.postMessage({ type: 'storage-changed', key: 'x', value: 'y' })
  channel.port1.postMessage({ type: 'storage-changed', key: 'x', value: null })
  await settle()
  expect(events.map(event => [event.key, event.oldValue, event.newValue])).toEqual([['x', null, 'y'], ['x', 'y', null]])
  expect(localStorage.getItem('x')).toBeNull()
})

it('skips another frame\'s change to a key this frame wrote until its own write is saved', async () => {
  // Earlier tests sent storage messages 1 to 3; this write is message 4.
  await settle()
  channel.port1.postMessage({ type: 'storage-saved', seq: 3 })
  localStorage.setItem('mine', 'new')
  await settle()
  channel.port1.postMessage({ type: 'storage-changed', key: 'mine', value: 'older' })
  await settle()
  expect(localStorage.getItem('mine')).toBe('new')
  channel.port1.postMessage({ type: 'storage-saved', seq: 4 })
  channel.port1.postMessage({ type: 'storage-saved', seq: 2 })
  channel.port1.postMessage({ type: 'storage-changed', key: 'mine', value: 'later' })
  await settle()
  expect(localStorage.getItem('mine')).toBe('later')
  localStorage.removeItem('mine')
  await settle()
})

it('keeps sessionStorage and cookies in memory and refuses IndexedDB with a reason', async () => {
  sent.length = 0
  sessionStorage.setItem('s', '1')
  expect(sessionStorage.getItem('s')).toBe('1')
  document.cookie = 'a=1; path=/'
  document.cookie = 'b=2'
  document.cookie = 'a=3'
  document.cookie = '=x'
  expect(document.cookie).toBe('b=2; a=3')
  expect(() => window.indexedDB).toThrow('IndexedDB is not available in artifacts')
  await settle()
  expect(sent).toEqual([])
})

it('serves the version files to fetch and refuses the network', async () => {
  const text = async (input: string) => { const response = await fetch(input); return [response.status, await response.text(), response.headers.get('content-type')] }
  expect(await text('data.json')).toEqual([200, '{"ok":true}', 'application/json; charset=utf-8'])
  expect(await text('a%20b.txt')).toEqual([200, 'spaced', 'text/plain; charset=utf-8'])
  expect((await text('../style.css'))[2]).toBe('text/css; charset=utf-8')
  expect((await text('/app.mjs'))[2]).toBe('text/javascript; charset=utf-8')
  expect((await text('/pic.svg'))[2]).toBe('image/svg+xml; charset=utf-8')
  expect((await text('missing.txt'))[0]).toBe(404)
  expect((await text('/constructor'))[0]).toBe(404)
  expect(await (await fetch(new Request('https://artifact.invalid/pages/data.json'))).text()).toBe('{"ok":true}')
  expect(await (await fetch('data:text/plain,hi')).text()).toBe('native')
  await expect(fetch('https://example.com/x')).rejects.toThrow('Artifacts run offline: the request to https://example.com was blocked.')
})

it('reports errors, rejections, and policy violations, and routes outbound links through the parent', async () => {
  sent.length = 0
  window.dispatchEvent(new ErrorEvent('error', { message: 'boom', filename: 'app.js', lineno: 4 }))
  window.dispatchEvent(new ErrorEvent('error', { error: new Error('bare') }))
  const rejection = new Event('unhandledrejection') as Event & { reason?: unknown }
  rejection.reason = new Error('nope')
  window.dispatchEvent(rejection)
  const plain = new Event('unhandledrejection') as Event & { reason?: unknown }
  plain.reason = 'text'
  window.dispatchEvent(plain)
  const violation = new Event('securitypolicyviolation') as Event & { effectiveDirective?: string; blockedURI?: string }
  violation.effectiveDirective = 'img-src'
  violation.blockedURI = 'https://x.example/p.png'
  document.dispatchEvent(violation)
  const bare = new Event('securitypolicyviolation') as Event & { effectiveDirective?: string; blockedURI?: string }
  bare.effectiveDirective = 'connect-src'
  bare.blockedURI = ''
  document.dispatchEvent(bare)
  document.body.innerHTML = '<a id="out" href="https://example.com/"><span id="inner">x</span></a><a id="hash" href="#top">t</a><a id="local" href="other.html">o</a><a id="mail" href="mailto:a@b.c">m</a>'
  const click = (id: string) => document.getElementById(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  expect(click('inner')).toBe(false)
  expect(click('hash')).toBe(true)
  expect(click('local')).toBe(false)
  expect(click('mail')).toBe(false)
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  document.dispatchEvent(new MouseEvent('click'))
  ;(Reflect.get(window, 'dsh') as { openLink: (url: string) => void }).openLink('https://dsh.example/')
  await settle()
  expect(sent).toEqual([
    { type: 'diagnostic', level: 'error', message: 'boom', source: 'app.js', line: 4 },
    { type: 'diagnostic', level: 'error', message: 'Error: bare' },
    { type: 'diagnostic', level: 'error', message: 'Unhandled rejection: nope' },
    { type: 'diagnostic', level: 'error', message: 'Unhandled rejection: text' },
    { type: 'diagnostic', level: 'warning', message: 'Blocked by the artifact sandbox: img-src https://x.example/p.png' },
    { type: 'diagnostic', level: 'warning', message: 'Blocked by the artifact sandbox: connect-src' },
    { type: 'open-link', url: 'https://example.com/' },
    { type: 'open-link', url: 'https://dsh.example/' },
  ])
})

it('offers the same storage through window.dsh', () => {
  interface DshStorage {
    get: (k: string) => string | null
    set: (k: string, v: string) => void
    remove: (k: string) => void
    keys: () => string[]
  }
  const { storage } = Reflect.get(window, 'dsh') as { storage: DshStorage }
  storage.set('k', 'v')
  expect(storage.get('k')).toBe('v')
  expect(storage.keys()).toEqual(['k'])
  storage.remove('k')
  expect(storage.get('k')).toBeNull()
})

it('describes the element at a point by id, tag, and position among siblings', async () => {
  document.body.innerHTML = '<div id="app"><ul><li>one</li><li><span>  two\n  items </span></li></ul></div><p></p>'
  const deep = document.createElement('i')
  let parent: Element = document.body
  for (let depth = 0; depth < 10; depth += 1) { const next = document.createElement('b'); parent.append(next); parent = next }
  parent.append(deep)
  const targets: (Element | null)[] = [
    document.querySelector('span'), document.querySelector('p'), null, deep, document.createElement('em'),
  ]
  Object.defineProperty(window, 'CSS', { value: { escape: (value: string) => value }, configurable: true })
  document.elementFromPoint = () => targets.shift() ?? null
  // The previous test's storage batch may still be in flight.
  await settle()
  sent.length = 0
  for (let id = 1; id <= 5; id += 1) channel.port1.postMessage({ type: 'inspect', id, x: 1, y: 2 })
  await settle()
  expect(sent).toEqual([
    { type: 'inspected', id: 1, selector: '#app > ul > li:nth-of-type(2) > span', snippet: 'two items', scrollX: 0, scrollY: 0 },
    { type: 'inspected', id: 2, selector: 'body > p', scrollX: 0, scrollY: 0 },
    { type: 'inspected', id: 3, scrollX: 0, scrollY: 0 },
    { type: 'inspected', id: 4, selector: 'b > b > b > b > b > b > b > i', scrollX: 0, scrollY: 0 },
    { type: 'inspected', id: 5, selector: 'em', scrollX: 0, scrollY: 0 },
  ])
})

it('sends page model requests to the parent and settles them with its answers', async () => {
  const { ask } = Reflect.get(window, 'dsh') as { ask: (prompt: unknown) => Promise<string> }
  sent.length = 0
  const answered = ask('Say hi')
  const refused = ask(42)
  await settle()
  expect(sent).toEqual([{ type: 'ask', id: 1, prompt: 'Say hi' }, { type: 'ask', id: 2, prompt: '42' }])
  channel.port1.postMessage({ type: 'ask-result', id: 9, ok: true, text: 'stray' })
  channel.port1.postMessage({ type: 'ask-result', id: 1, ok: true, text: 'hi' })
  channel.port1.postMessage({ type: 'ask-result', id: 2, ok: false, error: 'declined' })
  expect(await answered).toBe('hi')
  await expect(refused).rejects.toThrow('declined')
})

it('reports the content height and the viewport height once per change, after resizes, the parse, and the load', async () => {
  await settle()
  sent.length = 0
  expect(resized.targets).toEqual([document.documentElement])
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 900 })
  Object.defineProperty(document.body, 'scrollHeight', { configurable: true, value: 2400 })
  frame.height = 800
  resized.callback()
  resized.callback()
  await settle()
  expect(sent).toEqual([{ type: 'size', height: 2400, viewport: 800 }])
  window.dispatchEvent(new Event('resize'))
  await settle()
  expect(sent).toHaveLength(1)
  // The frame grew; the page still reads the board viewport.
  frame.height = 2400
  expect(window.innerHeight).toBe(800)
  window.dispatchEvent(new Event('load'))
  await settle()
  expect(sent.at(-1)).toEqual({ type: 'size', height: 2400, viewport: 2400 })
  document.dispatchEvent(new Event('DOMContentLoaded'))
  expect(resized.targets).toEqual([document.documentElement, document.body])
  // A page may remove its body.
  Object.defineProperty(document, 'body', { configurable: true, get: () => null })
  try {
    document.dispatchEvent(new Event('DOMContentLoaded'))
    await settle()
  } finally {
    Reflect.deleteProperty(document, 'body')
  }
  expect(resized.targets).toHaveLength(2)
  expect(sent.at(-1)).toEqual({ type: 'size', height: 900, viewport: 2400 })
  expect(sent).toHaveLength(3)
})

it('sets the application theme the parent announces on the root element', async () => {
  channel.port1.postMessage({ type: 'theme', theme: 'dark' })
  await settle()
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  channel.port1.postMessage({ type: 'theme', theme: 'light' })
  await settle()
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
})

it('lays the page out for the board viewport however large the frame is', async () => {
  expect(units()).toEqual({ vw: '12.8px', vh: '8px', vmin: '8px', vmax: '12.8px' })
  // The page's own style sheets keep their indexes.
  expect(document.styleSheets).toHaveLength(0)
  expect(document.documentElement.getAttribute('style')).toBe('min-height:calc(100 * var(--dsh-vh, 8px))')
  frame.width = 1000
  frame.height = 3000
  const sizes = (): number[] => [window.innerWidth, window.innerHeight, window.visualViewport!.width, window.visualViewport!.height]
  expect(sizes()).toEqual([1280, 800, 1280, 800])
  document.body.innerHTML = [
    '<style>.hero{min-height:100vh}</style>',
    '<style type=" TEXT/CSS ">.a{height:1vh}</style>',
    '<style type="text/tailwindcss">@theme{--h:100vh}</style>',
    '<style>.plain{color:red}</style>',
    '<section><div id="inline" style="height:50vh"></div></section>',
  ].join('')
  await settle()
  const styles = [...document.body.querySelectorAll('style')].map(style => style.textContent)
  expect(styles).toEqual([
    '.hero{min-height:calc(100 * var(--dsh-vh, 8px))}',
    '.a{height:calc(1 * var(--dsh-vh, 8px))}',
    '@theme{--h:100vh}',
    '.plain{color:red}',
  ])
  const inline = document.getElementById('inline')!
  expect(inline.getAttribute('style')).toBe('height:calc(50 * var(--dsh-vh, 8px))')
  inline.setAttribute('style', 'width:10vw')
  ;(document.body.querySelector('style')!.firstChild as Text).data = '.hero{height:2vh}'
  document.body.querySelector('style')!.append('.more{height:3vh}')
  await settle()
  expect(inline.getAttribute('style')).toBe('width:calc(10 * var(--dsh-vw, 12.8px))')
  expect(document.body.querySelector('style')!.textContent).toBe('.hero{height:calc(2 * var(--dsh-vh, 8px))}.more{height:calc(3 * var(--dsh-vh, 8px))}')
  inline.removeAttribute('style')
  await settle()
  expect(inline.hasAttribute('style')).toBe(false)
})

it('rewrites shadow roots and the CSS text pages hand to the CSSOM', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = '<style>:host{height:1vh}</style><p style="width:1vw"></p>'
  await settle()
  expect(shadow.innerHTML).toBe('<style>:host{height:calc(1 * var(--dsh-vh, 8px))}</style><p style="width:calc(1 * var(--dsh-vw, 12.8px))"></p>')
  const sheet = document.body.querySelector('style')!.sheet!
  cssomCalls.length = 0
  sheet.insertRule('@media screen{}', 0)
  sheet.insertRule('.b{height:1vh}', 0)
  ;(sheet.cssRules[1] as CSSMediaRule).insertRule('.c{height:2vh}', 0)
  const constructed = new CSSStyleSheet()
  constructed.replaceSync('.d{height:3vh}')
  await constructed.replace('.e{height:4vh}')
  const style = document.createElement('div').style
  style.setProperty('--f', '5vh')
  // A page's script may pass a value that is not a string, which the browser converts itself.
  Reflect.apply(Reflect.get(style, 'setProperty') as (...args: unknown[]) => void, style, ['opacity', 1])
  style.cssText = 'height:6vh'
  Reflect.set(style, 'cssText', 7)
  const vh = (count: number): string => `calc(${String(count)} * var(--dsh-vh, 8px))`
  expect(cssomCalls).toEqual([
    ['insertRule', ['@media screen{}', 0]],
    ['insertRule', [`.b{height:${vh(1)}}`, 0]],
    ['insertRule', [`.c{height:${vh(2)}}`, 0]],
    ['replaceSync', [`.d{height:${vh(3)}}`]],
    ['replace', [`.e{height:${vh(4)}}`]],
    ['setProperty', ['--f', vh(5)]],
    ['setProperty', ['opacity', 1]],
    ['cssText', [`height:${vh(6)}`]],
    ['cssText', [7]],
  ])
})

it('follows the board viewport the parent announces, or the frame without one', async () => {
  const resizes = vi.fn()
  window.addEventListener('resize', resizes)
  channel.port1.postMessage({ type: 'viewport', viewport: { width: 375, height: 667 } })
  await settle()
  expect(units()).toEqual({ vw: '3.75px', vh: '6.67px', vmin: '3.75px', vmax: '6.67px' })
  expect([window.innerWidth, window.innerHeight]).toEqual([375, 667])
  channel.port1.postMessage({ type: 'viewport', viewport: { width: 375, height: 667 } })
  await settle()
  expect(resizes).toHaveBeenCalledTimes(1)
  channel.port1.postMessage({ type: 'viewport', viewport: null })
  await settle()
  expect(resizes).toHaveBeenCalledTimes(2)
  expect(units()).toEqual({ vw: '1vw', vh: '1vh', vmin: '1vmin', vmax: '1vmax' })
  const { visualViewport } = window
  expect([window.innerWidth, window.innerHeight, visualViewport!.width, visualViewport!.height]).toEqual([1000, 3000, 985, 3000])
  // Without a board viewport the fallback is one unit of the frame's own size.
  const page = document.createElement('p')
  page.setAttribute('style', 'height:1vh')
  document.body.append(page)
  await settle()
  expect(page.getAttribute('style')).toBe('height:calc(1 * var(--dsh-vh, 30px))')
  window.removeEventListener('resize', resizes)
})

it('keeps the unit properties adopted when the page changes the adopted sheets', async () => {
  const [defined] = document.adoptedStyleSheets
  const own = new CSSStyleSheet()
  document.adoptedStyleSheets = [own]
  expect(document.adoptedStyleSheets).toEqual([own, defined])
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, own]
  expect(document.adoptedStyleSheets).toEqual([own, defined, own])
  document.adoptedStyleSheets.splice(0)
  document.head.append(document.createElement('meta'))
  await settle()
  expect(document.adoptedStyleSheets).toEqual([defined])
  // Another document cannot adopt the frame document's sheet.
  const other = document.implementation.createHTMLDocument()
  other.adoptedStyleSheets = [own]
  expect(other.adoptedStyleSheets).toEqual([own])
})

it('reports the frame size in a window without a visual viewport', () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const other = frame.contentWindow as Window & typeof globalThis
  Object.defineProperty(other, 'visualViewport', { configurable: true, value: null })
  adoptable(other)
  other.ResizeObserver = window.ResizeObserver
  other.fetch = window.fetch
  artifactFrameRuntime({ nonce: 'n', storage: {}, files: {}, entry: 'index.html', viewport: { width: 640, height: 480 } }, other, rewriteViewportUnits)
  expect([other.innerWidth, other.innerHeight, other.visualViewport]).toEqual([640, 480, null])
  // jsdom tears down a removed frame's document while the runtime still observes it, so the frame stays.
})

it('starts the build its init names and passes it the parent\'s draft, reveal, and end messages', async () => {
  const frameWindow = (): Window & typeof globalThis => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    const created = frame.contentWindow as Window & typeof globalThis
    Object.defineProperty(created, 'visualViewport', { configurable: true, value: null })
    adoptable(created)
    created.ResizeObserver = window.ResizeObserver
    created.fetch = window.fetch
    return created
  }
  const receive = vi.fn((_message: BuildParentMessage) => {})
  const build = vi.fn((_init: FrameBuildInit, _win: Window) => ({ receive }))
  const init = { mode: 'draft', unitLimit: 400, minSize: 6, hold: false, entry: 'index.html', scriptNonce: 's' } as const
  artifactFrameRuntime({ nonce: 'b', storage: {}, files: {}, entry: 'index.html', viewport: null }, frameWindow(), rewriteViewportUnits, build)
  artifactFrameRuntime({ nonce: 'b', storage: {}, files: {}, entry: 'index.html', viewport: null, build: init }, frameWindow(), rewriteViewportUnits)
  expect(build).not.toHaveBeenCalled()
  const other = frameWindow()
  artifactFrameRuntime({ nonce: 'c', storage: {}, files: {}, entry: 'index.html', viewport: null, build: init }, other, rewriteViewportUnits, build)
  expect(build.mock.calls[0]?.[0]).toEqual(init)
  expect(build.mock.calls[0]?.[1] === other).toBe(true)
  const next = new MessageChannel()
  other.dispatchEvent(new other.MessageEvent('message', { data: { type: 'dsh-artifact-port', nonce: 'c' }, source: other.parent, ports: [next.port2] }))
  const messages = [
    { type: 'draft', html: '<p>', styles: {}, fonts: '', scripts: {} },
    { type: 'build-reveal', units: [{ id: '0:p', ms: 0 }] },
    { type: 'build-end' },
  ]
  for (const message of messages) next.port1.postMessage(message)
  await settle()
  expect(receive.mock.calls.map(([message]) => message)).toEqual(messages)
  next.port1.close()
})

describe('canvas input', () => {
  const press = (target: EventTarget, init: KeyboardEventInit, type = 'keydown'): boolean =>
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
  const roll = (target: EventTarget, init: WheelEventInit): boolean =>
    target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }))
  const point = (target: EventTarget, type: string, init: PointerEventInit): boolean =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...init }))
  const keyMessage = (key: string, code: string, modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat', boolean>> = {}, phase = 'down') =>
    ({ type: 'key', phase, key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...modifiers })

  beforeAll(() => {
    Element.prototype.setPointerCapture = () => {}
  })

  it('forwards nothing and cancels nothing until the parent asks', async () => {
    await settle()
    sent.length = 0
    expect(press(document.body, { key: '=', code: 'Equal', ctrlKey: true })).toBe(true)
    expect(roll(document.body, { deltaY: -3, ctrlKey: true })).toBe(true)
    expect(point(document.body, 'pointerdown', { button: 1, pointerId: 1 })).toBe(true)
    await settle()
    expect(sent).toEqual([])
    channel.port1.postMessage({ type: 'forward-input' })
    await settle()
  })

  it('forwards key presses that may be canvas shortcuts outside editable elements and unhandled by the page', async () => {
    sent.length = 0
    document.body.innerHTML = `
      <input id="text"><input id="box" type="checkbox"><textarea id="area"></textarea><select id="pick"></select>
      <div id="rich" contenteditable="true"></div><button id="handled"></button><a id="link" href="#x">Link</a>`
    const byId = (id: string) => document.getElementById(id)!
    // jsdom does not compute isContentEditable.
    Object.defineProperty(byId('rich'), 'isContentEditable', { value: true })
    byId('handled').addEventListener('keydown', (event) => { event.preventDefault() })
    expect(press(document.body, { key: 'v', code: 'KeyV' })).toBe(true)
    // Ctrl/⌘ with + or - is cancelled so the browser does not zoom the application.
    expect(press(document.body, { key: '=', code: 'Equal', ctrlKey: true })).toBe(false)
    expect(press(document.body, { key: '-', code: 'Minus', metaKey: true })).toBe(false)
    press(document.body, { key: '+', code: 'NumpadAdd' })
    press(document.body, { key: '-', code: 'NumpadSubtract' })
    press(document.body, { key: '!', code: 'Digit1', shiftKey: true })
    press(document.body, { key: '?', code: 'Slash', shiftKey: true })
    press(document.body, { key: 'Escape', code: 'Escape' })
    press(document.body, { key: 'с', code: 'KeyC' })
    press(byId('box'), { key: 'h', code: 'KeyH' })
    press(document.body, { key: ' ', code: 'Space' })
    press(document.body, { key: ' ', code: 'Space' }, 'keyup')
    press(window, { key: ' ', code: 'Space' })
    // Not forwarded: other keys, Alt, other Ctrl/⌘ presses, other Shift presses, releases of other keys, typing, IME
    // composition, and presses the page handled.
    press(document.body, { key: 'a', code: 'KeyA' })
    press(document.body, { key: '=', code: 'Equal', altKey: true })
    press(document.body, { key: 'v', code: 'KeyV', metaKey: true })
    press(document.body, { key: 'A', code: 'KeyA', shiftKey: true })
    press(document.body, { key: 'v', code: 'KeyV' }, 'keyup')
    for (const id of ['text', 'area', 'pick', 'rich']) press(byId(id), { key: 'v', code: 'KeyV' })
    press(document.body, { key: 'v', code: 'KeyV', isComposing: true })
    press(byId('handled'), { key: 'v', code: 'KeyV' })
    // Space on a focused control activates the control instead of starting a pan.
    press(byId('link'), { key: ' ', code: 'Space' })
    await settle()
    expect(sent).toEqual([
      keyMessage('v', 'KeyV'), keyMessage('=', 'Equal', { ctrlKey: true }), keyMessage('-', 'Minus', { metaKey: true }),
      keyMessage('+', 'NumpadAdd'), keyMessage('-', 'NumpadSubtract'), keyMessage('!', 'Digit1', { shiftKey: true }),
      keyMessage('?', 'Slash', { shiftKey: true }), keyMessage('Escape', 'Escape'), keyMessage('с', 'KeyC'), keyMessage('h', 'KeyH'),
      keyMessage(' ', 'Space'), keyMessage(' ', 'Space', {}, 'up'), keyMessage(' ', 'Space'),
    ])
  })

  it('marks repeats and sends the release of each forwarded zoom key once, when released or when the page loses focus', async () => {
    // The previous presses left four zoom keys down; losing focus releases them with the modifiers of their presses.
    sent.length = 0
    window.dispatchEvent(new FocusEvent('blur'))
    await settle()
    expect(sent).toEqual([
      keyMessage('=', 'Equal', { ctrlKey: true }, 'up'), keyMessage('-', 'Minus', { metaKey: true }, 'up'),
      keyMessage('+', 'NumpadAdd', {}, 'up'), keyMessage('-', 'NumpadSubtract', {}, 'up'),
    ])
    sent.length = 0
    press(document.body, { key: '+', code: 'Equal', shiftKey: true })
    press(document.body, { key: '+', code: 'Equal', shiftKey: true, repeat: true })
    // Shift released first: the release still names the pressed key.
    press(document.body, { key: '=', code: 'Equal' }, 'keyup')
    press(document.body, { key: '=', code: 'Equal' }, 'keyup')
    window.dispatchEvent(new FocusEvent('blur'))
    await settle()
    expect(sent).toEqual([
      keyMessage('+', 'Equal', { shiftKey: true }), keyMessage('+', 'Equal', { shiftKey: true, repeat: true }),
      keyMessage('+', 'Equal', { shiftKey: true }, 'up'),
    ])
    // A pointer press in the page releases a held zoom key once; its later release sends nothing more.
    sent.length = 0
    press(document.body, { key: '-', code: 'Minus' })
    point(document.body, 'pointerdown', { button: 0, pointerId: 3 })
    point(document.body, 'pointerdown', { button: 0, pointerId: 3 })
    press(document.body, { key: '-', code: 'Minus' }, 'keyup')
    await settle()
    expect(sent).toEqual([keyMessage('-', 'Minus'), keyMessage('-', 'Minus', {}, 'up')])
  })

  it('forwards Ctrl/⌘ wheels and wheels no scroll container can use, and cancels them', async () => {
    sent.length = 0
    document.body.innerHTML = '<div id="list" style="overflow-y:auto"><p id="row"></p></div><div id="strip" style="overflow-x:scroll"></div><div id="clip" style="overflow:hidden"></div>'
    const list = document.getElementById('list')!
    const strip = document.getElementById('strip')!
    const root = document.documentElement
    const box = (element: Element, sizes: Record<string, number>) => {
      for (const [name, value] of Object.entries(sizes)) Object.defineProperty(element, name, { configurable: true, writable: true, value })
    }
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: root })
    box(root, { scrollHeight: 900, clientHeight: 900, scrollTop: 0, scrollWidth: 800, clientWidth: 800, scrollLeft: 0 })
    box(list, { scrollHeight: 500, clientHeight: 100, scrollTop: 0 })
    box(strip, { scrollWidth: 500, clientWidth: 100, scrollLeft: 0 })
    const row = document.getElementById('row')!
    try {
      // The page zooms nothing itself, so Ctrl/⌘ wheels and pinches go to the canvas, even over a scroll container.
      expect(roll(row, { deltaY: -3, ctrlKey: true, clientX: 5, clientY: 6 })).toBe(false)
      expect(roll(row, { deltaY: 2, metaKey: true })).toBe(false)
      // A list with room below scrolls itself; at its end the wheel goes to the canvas.
      expect(roll(row, { deltaY: 40 })).toBe(true)
      expect(roll(row, { deltaY: -40 })).toBe(false)
      list.scrollTop = 400
      expect(roll(row, { deltaY: 40 })).toBe(false)
      expect(roll(row, { deltaY: -40 })).toBe(true)
      // A sideways strip scrolls itself sideways, from a trackpad or Shift + wheel, but not vertically.
      expect(roll(strip, { deltaX: 30, deltaY: 2 })).toBe(true)
      expect(roll(strip, { deltaY: 30, shiftKey: true })).toBe(true)
      expect(roll(strip, { deltaY: 30 })).toBe(false)
      // A root that can scroll keeps the wheel unless its overflow is hidden.
      box(root, { scrollHeight: 2000 })
      expect(roll(document.getElementById('clip')!, { deltaY: 30 })).toBe(true)
      root.style.overflowY = 'hidden'
      expect(roll(document.getElementById('clip')!, { deltaY: 30 })).toBe(false)
      root.style.overflowY = 'clip'
      expect(roll(document.body, { deltaY: 30, deltaMode: 1 })).toBe(false)
      root.style.overflowY = ''
      // A wheel the page handled stays the page's, and a wheel aimed at no element goes to the canvas.
      list.addEventListener('wheel', (event) => { event.preventDefault() }, { once: true })
      expect(roll(row, { deltaY: -3, ctrlKey: true })).toBe(false)
      expect(roll(window, { deltaY: 5 })).toBe(false)
    } finally {
      Reflect.deleteProperty(document, 'scrollingElement')
    }
    await settle()
    const wheel = (fields: Record<string, unknown>) => ({
      type: 'wheel', clientX: 0, clientY: 0, deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...fields,
    })
    expect(sent).toEqual([
      wheel({ deltaY: -3, ctrlKey: true, clientX: 5, clientY: 6 }), wheel({ deltaY: 2, metaKey: true }), wheel({ deltaY: -40 }),
      wheel({ deltaY: 40 }), wheel({ deltaY: 30 }), wheel({ deltaY: 30 }), wheel({ deltaY: 30, deltaMode: 1 }), wheel({ deltaY: 5 }),
    ])
  })

  it('cancels Safari pinch gestures so they never zoom the application', () => {
    for (const type of ['gesturestart', 'gesturechange']) {
      expect(document.body.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })), type).toBe(false)
    }
  })

  it('forwards middle-button drags, cancelling the press so the browser does not autoscroll', async () => {
    sent.length = 0
    const handled = document.createElement('div')
    document.body.replaceChildren(handled)
    handled.addEventListener('pointerdown', (event) => { event.preventDefault() })
    point(document.body, 'pointerdown', { button: 0, pointerId: 1 })
    point(handled, 'pointerdown', { button: 1, pointerId: 2 })
    expect(point(document.body, 'pointerdown', { button: 1, pointerId: 3, screenX: 10, screenY: 20 })).toBe(false)
    point(document.body, 'pointermove', { pointerId: 1, screenX: 99, screenY: 99 })
    point(document.body, 'pointermove', { pointerId: 3, screenX: 15, screenY: 18 })
    point(document.body, 'pointerup', { pointerId: 1 })
    point(document.body, 'pointerup', { pointerId: 3, screenX: 16, screenY: 18 })
    point(document.body, 'pointermove', { pointerId: 3, screenX: 50, screenY: 50 })
    point(document.body, 'pointerdown', { button: 1, pointerId: 4, screenX: 1, screenY: 1 })
    point(document.body, 'pointercancel', { pointerId: 4, screenX: 1, screenY: 1 })
    await settle()
    expect(sent).toEqual([
      { type: 'pan', phase: 'start', screenX: 10, screenY: 20 },
      { type: 'pan', phase: 'move', screenX: 15, screenY: 18 },
      { type: 'pan', phase: 'end', screenX: 16, screenY: 18 },
      { type: 'pan', phase: 'start', screenX: 1, screenY: 1 },
      { type: 'pan', phase: 'end', screenX: 1, screenY: 1 },
    ])
  })
})
