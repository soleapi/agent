/**
 * Script that runs first inside an artifact frame. It is serialized with `Function.prototype.toString`, so it closes
 * over nothing outside its own body and uses no imports or compiled helpers.
 *
 * Inside the opaque-origin sandbox the browser refuses `localStorage`, `sessionStorage`, `indexedDB`, and
 * `document.cookie`. The runtime replaces them: `localStorage` reads a snapshot the parent embedded and sends each
 * write to the parent; `sessionStorage` and cookies live in memory; `indexedDB` throws an error that names the
 * alternative. It answers `fetch` of the artifact's own files from embedded text, reports errors and CSP violations,
 * reports the document's content height, asks the parent to open outbound links, answers the parent's questions about
 * the element at a point, forwards `window.dsh.ask` model requests, and sets the `data-theme` attribute of the root
 * element to the application theme the parent announces. Once the parent asks, it forwards to the parent the input the
 * page leaves to the canvas: key presses that may be canvas shortcuts, outside editable elements and not handled by
 * the page; Ctrl/⌘ wheel events and pinches, which it cancels so the browser never zooms the application; wheel
 * events that no scroll container under the pointer can use in their main direction, which it cancels so the scroll
 * does not chain to the application; and middle-button drags. It also cancels Safari's pinch gesture events, so a
 * pinch never zooms the application. Space on a focused control is left to the control. Messages travel only over
 * the `MessagePort` the parent transfers with the matching nonce; until it arrives, outgoing messages queue.
 */

/** Light or dark application theme a frame follows. */
export type FrameTheme = 'light' | 'dark'

/** Values the parent embeds for one frame. */
export interface FrameRuntimeInit {
  /** Random token the parent repeats with the port it transfers. */
  readonly nonce: string
  /** Page storage of the artifact when the frame was built. */
  readonly storage: Readonly<Record<string, string>>
  /** Text of the version's files, by relative path, for `fetch`. */
  readonly files: Readonly<Record<string, string>>
  /** Path of the board's entry file, the base of relative references. */
  readonly entry: string
}

/** One message the frame sends to the parent. */
export type FrameMessage =
  | { readonly type: 'ready' }
  /** Writes in page order; `seq` numbers the frame's storage messages from 1. */
  | { readonly type: 'storage'; readonly seq: number; readonly writes: readonly { readonly key: string; readonly value: string | null }[] }
  | { readonly type: 'diagnostic'; readonly level: 'error' | 'warning'; readonly message: string; readonly source?: string; readonly line?: number }
  | { readonly type: 'open-link'; readonly url: string }
  /**
   * The larger scroll height of the root and body elements, and the viewport height it was measured at, in CSS pixels.
   * Sent after the document parses and loads, and whenever the root, the body, or the viewport resizes and either value
   * changed; changes within one task are sent once.
   */
  | { readonly type: 'size'; readonly height: number; readonly viewport: number }
  | {
    readonly type: 'inspected'
    readonly id: number
    /** Selector of the element at the point, absent when the point is outside the page. */
    readonly selector?: string
    /** Start of that element's text. */
    readonly snippet?: string
    readonly scrollX: number
    readonly scrollY: number
  }
  | { readonly type: 'ask'; readonly id: number; readonly prompt: string }
  /** A key press the page left alone that may be a canvas shortcut; `up` is sent only for Space. */
  | {
    readonly type: 'key'
    readonly phase: 'down' | 'up'
    readonly key: string
    readonly code: string
    readonly shiftKey: boolean
    readonly ctrlKey: boolean
    readonly metaKey: boolean
    readonly altKey: boolean
  }
  /** A wheel event the page left to the canvas, its pointer in the frame's CSS pixels. */
  | {
    readonly type: 'wheel'
    readonly clientX: number
    readonly clientY: number
    readonly deltaX: number
    readonly deltaY: number
    readonly deltaMode: number
    readonly ctrlKey: boolean
    readonly metaKey: boolean
    readonly shiftKey: boolean
  }
  /** One step of a middle-button drag over the page, in screen coordinates. */
  | { readonly type: 'pan'; readonly phase: 'start' | 'move' | 'end'; readonly screenX: number; readonly screenY: number }

/** One message the parent sends to the frame. */
export type ParentMessage =
  | { readonly type: 'storage-changed'; readonly key: string; readonly value: string | null }
  /** Every storage message of this frame up to `seq` was saved or refused. */
  | { readonly type: 'storage-saved'; readonly seq: number }
  /** Describe the element at a viewport point, in the frame's CSS pixels. */
  | { readonly type: 'inspect'; readonly id: number; readonly x: number; readonly y: number }
  | { readonly type: 'ask-result'; readonly id: number; readonly ok: true; readonly text: string }
  | { readonly type: 'ask-result'; readonly id: number; readonly ok: false; readonly error: string }
  /** The application theme changed; the frame sets it as `data-theme` on its root element. */
  | { readonly type: 'theme'; readonly theme: FrameTheme }
  /** Forward the input the page leaves to the canvas from now on; sent only to frames shown on a canvas. */
  | { readonly type: 'forward-input' }

/** Message the frame runtime posts to the parent window to ask for the port. */
export interface FrameHello {
  readonly type: 'dsh-artifact-hello'
  readonly nonce: string
}

/** Message the parent posts to the frame window to hand over the port. */
export interface PortHandover {
  readonly type: 'dsh-artifact-port'
  readonly nonce: string
}

/**
 * Install the frame runtime. Serialized into the frame; also callable directly in tests against a window object.
 * @param init - values the parent embedded.
 * @param win - the frame window.
 */
export function artifactFrameRuntime(init: FrameRuntimeInit, win: Window & typeof globalThis): void {
  const queue: unknown[] = []
  let port: MessagePort | undefined
  const send = (message: unknown): void => {
    if (port === undefined) queue.push(message)
    else port.postMessage(message)
  }
  const pending: { key: string; value: string | null }[] = []
  // A change another frame saved is skipped for a key this frame wrote later, whose own save follows it.
  let sent = 0
  let saved = 0
  const lastWrite = new Map<string, number>()
  const flush = (): void => {
    sent += 1
    for (const { key } of pending) lastWrite.set(key, sent)
    send({ type: 'storage', seq: sent, writes: pending.splice(0) })
  }
  const store = new Map<string, string>(Object.entries(init.storage))

  function makeStorage(map: Map<string, string>, persist: boolean): Storage {
    const write = (key: string, value: string | null): void => {
      if (value === null) map.delete(key)
      else map.set(key, value)
      if (persist) {
        if (pending.length === 0) queueMicrotask(flush)
        pending.push({ key, value })
      }
    }
    // Pages may pass non-string keys and values, which Web Storage converts to strings.
    const api = {
      get length() { return map.size },
      key: (index: number) => [...map.keys()][index] ?? null,
      getItem: (key: unknown) => map.get(String(key)) ?? null,
      setItem: (key: unknown, value: unknown) => { write(String(key), String(value)) },
      removeItem: (key: unknown) => { write(String(key), null) },
      clear: () => { for (const key of [...map.keys()]) write(key, null) },
    }
    type Member = keyof typeof api
    const own = new Set<string>(['length', 'key', 'getItem', 'setItem', 'removeItem', 'clear'])
    const isMember = (name: string): name is Member => own.has(name)
    const storage: Storage = new Proxy(api, {
      // Storage has no symbol-keyed members; named keys read the stored values.
      get: (target, name) => typeof name === 'symbol' ? undefined : isMember(name) ? target[name] : map.get(name),
      set: (_target, name, value) => {
        if (typeof name === 'symbol' || own.has(name)) return false
        write(name, String(value))
        return true
      },
      deleteProperty: (_target, name) => {
        if (typeof name !== 'symbol') write(name, null)
        return true
      },
      has: (target, name) => typeof name === 'symbol' || own.has(name) ? name in target : map.has(name),
      ownKeys: () => [...map.keys()],
      getOwnPropertyDescriptor: (_target, name) => typeof name === 'string' && map.has(name)
        ? { value: map.get(name), enumerable: true, configurable: true, writable: true } : undefined,
    })
    return storage
  }

  const local = makeStorage(store, true)
  const session = makeStorage(new Map(), false)
  Object.defineProperty(win, 'localStorage', { value: local, configurable: true, enumerable: true })
  Object.defineProperty(win, 'sessionStorage', { value: session, configurable: true, enumerable: true })
  const unsupported = 'IndexedDB is not available in artifacts. Use localStorage, which DSH keeps on this computer.'
  Object.defineProperty(win, 'indexedDB', { get: () => { throw new win.DOMException(unsupported, 'SecurityError') }, configurable: true })
  let cookies = ''
  Object.defineProperty(win.document, 'cookie', {
    get: () => cookies,
    set: (value: unknown) => {
      const pair = String(value).replace(/;.*$/su, '').trim()
      const name = pair.replace(/=.*$/su, '')
      if (name === '') return
      const rest = cookies === '' ? [] : cookies.split('; ').filter(entry => entry.split('=')[0] !== name)
      cookies = [...rest, pair].join('; ')
    },
    configurable: true,
  })

  const asks = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>()
  let nextAsk = 0
  const describe = (element: Element): string => {
    const parts: string[] = []
    let node: Element | null = element
    while (node !== null && node !== win.document.documentElement && parts.length < 8) {
      if (node.id !== '') { parts.unshift(`#${win.CSS.escape(node.id)}`); break }
      const tag = node.localName
      const same = node.parentElement === null ? [] : [...node.parentElement.children].filter(sibling => sibling.localName === tag)
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${String(same.indexOf(node) + 1)})` : tag)
      node = node.parentElement
    }
    return parts.join(' > ')
  }

  // The parent is trusted; its messages need no validation.
  const onParent = (message: ParentMessage): void => {
    switch (message.type) {
      case 'storage-saved':
        saved = Math.max(saved, message.seq)
        return
      case 'storage-changed': {
        if ((lastWrite.get(message.key) ?? 0) > saved) return
        const old = store.get(message.key) ?? null
        if (message.value === null) store.delete(message.key)
        else store.set(message.key, message.value)
        win.dispatchEvent(new win.StorageEvent('storage', { key: message.key, oldValue: old, newValue: message.value }))
        return
      }
      case 'inspect': {
        const element = win.document.elementFromPoint(message.x, message.y)
        const scroll = { scrollX: win.scrollX, scrollY: win.scrollY }
        if (element === null) { send({ type: 'inspected', id: message.id, ...scroll }); return }
        const snippet = element.textContent.replace(/\s+/gu, ' ').trim().slice(0, 120)
        send({ type: 'inspected', id: message.id, selector: describe(element), ...snippet === '' ? {} : { snippet }, ...scroll })
        return
      }
      case 'ask-result': {
        const pending = asks.get(message.id)
        asks.delete(message.id)
        if (message.ok) pending?.resolve(message.text)
        else pending?.reject(new Error(message.error))
        return
      }
      case 'theme':
        win.document.documentElement.setAttribute('data-theme', message.theme)
        return
      case 'forward-input':
        forwardInput()
        return
    }
  }

  const base = new URL(init.entry, 'https://artifact.invalid/')
  const nativeFetch = win.fetch.bind(win)
  win.fetch = (input: RequestInfo | URL, request?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), base)
    if (url.origin === base.origin) {
      const path = decodeURIComponent(url.pathname.slice(1))
      const text = Object.hasOwn(init.files, path) ? init.files[path] : undefined
      if (text === undefined) return Promise.resolve(new Response('Not found', { status: 404 }))
      const type = /\.json$/u.test(path) ? 'application/json' : /\.svg$/u.test(path) ? 'image/svg+xml' : /\.css$/u.test(path) ? 'text/css' : /\.m?js$/u.test(path) ? 'text/javascript' : 'text/plain'
      return Promise.resolve(new Response(text, { status: 200, headers: { 'content-type': `${type}; charset=utf-8` } }))
    }
    if (url.protocol === 'data:' || url.protocol === 'blob:') return nativeFetch(input, request)
    return Promise.reject(new TypeError(`Artifacts run offline: the request to ${url.origin} was blocked.`))
  }

  const report = (level: 'error' | 'warning', message: string, source?: string, line?: number): void => {
    send({ type: 'diagnostic', level, message, ...source === undefined ? {} : { source }, ...line === undefined ? {} : { line } })
  }
  win.addEventListener('error', (event) => {
    report('error', event.message || String(event.error), event.filename || undefined, event.lineno || undefined)
  })
  win.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    report('error', `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`)
  })
  win.document.addEventListener('securitypolicyviolation', (event) => {
    report('warning', `Blocked by the artifact sandbox: ${event.effectiveDirective} ${event.blockedURI || ''}`.trim())
  })
  let measuring = false
  let measured = ''
  const measure = (): void => {
    measuring = false
    // The body is absent while the head parses and after a page removes it.
    const body = win.document.body as HTMLElement | null
    const height = Math.max(win.document.documentElement.scrollHeight, body?.scrollHeight ?? 0)
    const viewport = win.innerHeight
    const key = `${String(height)}:${String(viewport)}`
    if (key === measured) return
    measured = key
    send({ type: 'size', height, viewport })
  }
  const remeasure = (): void => {
    if (measuring) return
    measuring = true
    win.setTimeout(measure, 0)
  }
  const resized = new win.ResizeObserver(remeasure)
  resized.observe(win.document.documentElement)
  win.document.addEventListener('DOMContentLoaded', () => {
    const body = win.document.body as HTMLElement | null
    if (body !== null) resized.observe(body)
    remeasure()
  })
  win.addEventListener('load', remeasure)
  win.addEventListener('resize', remeasure)
  win.document.addEventListener('click', (event) => {
    const target = event.target
    const anchor = target instanceof win.Element ? target.closest('a[href]') : null
    const href = anchor?.getAttribute('href') ?? '#'
    if (href.startsWith('#')) return
    event.preventDefault()
    const url = new URL(href, base)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      if (url.origin !== base.origin) send({ type: 'open-link', url: url.href })
    }
  }, true)

  /**
   * Forward the input the page leaves to the canvas. The listeners are added when the parent asks, after the page's
   * scripts ran, so the page's own listeners, on its window too, see each event first; a preview, which is never asked,
   * keeps passive scrolling.
   */
  const forwardInput = (): void => {
    const textless = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']
    const editable = (target: EventTarget | null): boolean => {
      if (target instanceof win.HTMLInputElement) return !textless.includes(target.type)
      return target instanceof win.HTMLTextAreaElement || target instanceof win.HTMLSelectElement
        || (target instanceof win.HTMLElement && target.isContentEditable)
    }
    // A loose match of the canvas shortcuts; the parent checks each press exactly.
    const canvasKey = (event: KeyboardEvent): boolean => {
      if (event.altKey) return false
      if (/^[+=_-]$/u.test(event.key) || event.code === 'NumpadAdd' || event.code === 'NumpadSubtract') return true
      if (event.ctrlKey || event.metaKey) return false
      if (event.shiftKey) return /^Digit[012]$/u.test(event.code) || event.key === '?'
      // Space activates a focused control, so it pans only from elsewhere in the page.
      if (event.key === ' ') {
        return !(event.target instanceof win.Element
          && event.target.closest('button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"]') !== null)
      }
      return event.key === 'Escape' || /^[vhc]$/iu.test(event.key) || /^Key[VHC]$/u.test(event.code)
    }
    const keyMessage = (event: KeyboardEvent, phase: 'down' | 'up') => ({
      type: 'key', phase, key: event.key, code: event.code, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
    })
    win.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing || editable(event.target) || !canvasKey(event)) return
      // Ctrl/⌘ with + or - would zoom the whole application.
      if (event.ctrlKey || event.metaKey) event.preventDefault()
      send(keyMessage(event, 'down'))
    })
    win.addEventListener('keyup', (event) => {
      if (event.key === ' ') send(keyMessage(event, 'up'))
    })
    /** Whether an element can scroll further along an axis in the direction of a distance. */
    const scrollsFurther = (element: Element, vertical: boolean, distance: number): boolean => {
      const root = element === win.document.scrollingElement
      const overflow = vertical ? win.getComputedStyle(element).overflowY : win.getComputedStyle(element).overflowX
      const scrollable = root ? overflow !== 'hidden' && overflow !== 'clip' : overflow === 'auto' || overflow === 'scroll'
      if (!scrollable) return false
      const position = vertical ? element.scrollTop : Math.abs(element.scrollLeft)
      const end = vertical ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth
      return distance > 0 ? position < end - 1 : position > 0
    }
    win.addEventListener('wheel', (event) => {
      if (event.defaultPrevented) return
      if (!event.ctrlKey && !event.metaKey) {
        const sideways = event.shiftKey && event.deltaX === 0
        const vertical = !sideways && Math.abs(event.deltaY) >= Math.abs(event.deltaX)
        const distance = sideways || vertical ? event.deltaY : event.deltaX
        for (let node = event.target instanceof win.Element ? event.target : null; node !== null; node = node.parentElement) {
          if (scrollsFurther(node, vertical, distance)) return
        }
      }
      event.preventDefault()
      send({
        type: 'wheel', clientX: event.clientX, clientY: event.clientY, deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey,
      })
    }, { passive: false })
    // Safari reports a trackpad pinch as gesture events instead of Ctrl + wheel; cancelled, it never zooms the application.
    for (const type of ['gesturestart', 'gesturechange']) win.addEventListener(type, (event) => { event.preventDefault() })
    let panPointer: number | undefined
    const panMessage = (event: PointerEvent, phase: 'start' | 'move' | 'end') => ({ type: 'pan', phase, screenX: event.screenX, screenY: event.screenY })
    win.addEventListener('pointerdown', (event) => {
      if (event.button !== 1 || event.defaultPrevented) return
      // Cancelling the press keeps the browser from starting its middle-button autoscroll.
      event.preventDefault()
      panPointer = event.pointerId
      win.document.documentElement.setPointerCapture(event.pointerId)
      send(panMessage(event, 'start'))
    })
    win.addEventListener('pointermove', (event) => {
      if (event.pointerId === panPointer) send(panMessage(event, 'move'))
    })
    const endPan = (event: PointerEvent): void => {
      if (event.pointerId !== panPointer) return
      panPointer = undefined
      send(panMessage(event, 'end'))
    }
    win.addEventListener('pointerup', endPan)
    win.addEventListener('pointercancel', endPan)
  }

  win.addEventListener('message', (event) => {
    const data = event.data as Partial<PortHandover> | null
    if (port !== undefined || event.source !== win.parent || data?.type !== 'dsh-artifact-port' || data.nonce !== init.nonce) return
    const received = event.ports[0]
    if (received === undefined) return
    port = received
    port.onmessage = (inner) => { onParent(inner.data as ParentMessage) }
    for (const message of queue.splice(0)) port.postMessage(message)
  })
  // The parent hands the port only to the window that proves it loaded this document, so a document the frame
  // navigated to cannot receive it. An opaque origin cannot be named as the target, hence '*'.
  win.parent.postMessage({ type: 'dsh-artifact-hello', nonce: init.nonce } satisfies FrameHello, '*')
  Object.defineProperty(win, 'dsh', {
    value: Object.freeze({
      storage: Object.freeze({
        get: (key: string) => local.getItem(key),
        set: (key: string, value: string) => { local.setItem(key, value) },
        remove: (key: string) => { local.removeItem(key) },
        keys: () => [...store.keys()],
      }),
      openLink: (url: string) => { send({ type: 'open-link', url: new URL(url, base).href }) },
      // Pages may pass any value, which is sent as its string form.
      ask: (prompt: unknown): Promise<string> => new Promise((resolve, reject) => {
        nextAsk += 1
        asks.set(nextAsk, { resolve, reject })
        send({ type: 'ask', id: nextAsk, prompt: String(prompt) })
      }),
    }),
    configurable: false, enumerable: false, writable: false,
  })
  send({ type: 'ready' })
}
