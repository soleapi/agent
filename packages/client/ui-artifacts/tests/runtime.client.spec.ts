// @vitest-environment jsdom
/** The frame runtime replaces browser storage, answers local fetches offline, and talks only over the handed-over port. */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { artifactFrameRuntime } from '../src/client/frame/runtime.ts'

const sent: unknown[] = []
let channel: MessageChannel

const hello = vi.spyOn(window, 'postMessage')

/** The runtime's resize observer: its callback and the elements it watches. */
const resized = { callback: () => {}, targets: [] as Element[] }

beforeAll(() => {
  window.fetch = async () => new Response('native')
  // jsdom has no ResizeObserver.
  window.ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) { resized.callback = () => { callback([], this) } }
    observe(target: Element): void { resized.targets.push(target) }
    unobserve(): void {}
    disconnect(): void {}
  }
  artifactFrameRuntime({
    nonce: 'right', storage: { saved: '1' }, entry: 'pages/index.html',
    files: { 'pages/data.json': '{"ok":true}', 'pages/a b.txt': 'spaced', 'style.css': 'p{}', 'app.mjs': '', 'pic.svg': '<svg/>' },
  }, window)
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
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
  resized.callback()
  resized.callback()
  await settle()
  expect(sent).toEqual([{ type: 'size', height: 2400, viewport: 800 }])
  window.dispatchEvent(new Event('resize'))
  await settle()
  expect(sent).toHaveLength(1)
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 2400 })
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
