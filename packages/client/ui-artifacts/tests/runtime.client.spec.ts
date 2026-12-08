// @vitest-environment jsdom
/** The frame runtime replaces browser storage, answers local fetches offline, and talks only over the handed-over port. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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

describe('canvas input', () => {
  const press = (target: EventTarget, init: KeyboardEventInit, type = 'keydown'): boolean =>
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
  const roll = (target: EventTarget, init: WheelEventInit): boolean =>
    target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }))
  const point = (target: EventTarget, type: string, init: PointerEventInit): boolean =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, ...init }))
  const keyMessage = (key: string, code: string, modifiers: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}, phase = 'down') =>
    ({ type: 'key', phase, key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers })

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
