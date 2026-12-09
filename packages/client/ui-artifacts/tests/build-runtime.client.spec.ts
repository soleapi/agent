// @vitest-environment jsdom
/**
 * The frame build runtime merges draft text without running page code, finds and classifies units, and hides them
 * until revealed. jsdom has no layout, so element boxes come from `data-rect` and computed styles from inline styles.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuildUnit } from '../src/client/build/units.ts'
import {
  artifactBuildRuntime, type BuildParentMessage, type FrameBuildControl, type FrameBuildInit, type FrameScannedMessage,
  type FrameUnitsMessage,
} from '../src/client/frame/build.ts'

const INLINE = new Set(['span', 'a', 'strong', 'b', 'em', 'i', 'img', 'svg', 'button', 'input', 'select', 'textarea', 'label', 'code', 'small', 'br'])

/** A computed style read from the element's inline style, with the browser's defaults otherwise. */
function computed(element: Element): CSSStyleDeclaration {
  const own = (element as HTMLElement).style as CSSStyleDeclaration | undefined
  const read = (name: string, fallback: string): string => own?.getPropertyValue(name) || fallback
  const values: Record<string, string> = {
    'display': read('display', INLINE.has(element.localName) ? 'inline' : 'block'),
    'background-color': read('background-color', 'rgba(0, 0, 0, 0)'),
    'background-image': read('background-image', 'none'),
    'box-shadow': read('box-shadow', 'none'),
    'color': 'rgb(0, 0, 0)', 'border-radius': read('border-radius', '0px'), 'font-size': '16px', 'font-weight': '400',
  }
  for (const side of ['top', 'right', 'bottom', 'left']) {
    values[`border-${side}-width`] = read(`border-${side}-width`, '0px')
    values[`border-${side}-style`] = read(`border-${side}-style`, 'none')
    values[`border-${side}-color`] = read(`border-${side}-color`, 'rgb(0, 0, 0)')
  }
  const value = (name: string): string => values[name] ?? ''
  const style: Partial<CSSStyleDeclaration> = {
    display: value('display'), backgroundColor: value('background-color'), backgroundImage: value('background-image'),
    boxShadow: value('box-shadow'), color: value('color'), borderTopColor: value('border-top-color'), borderTopWidth: value('border-top-width'),
    borderRadius: value('border-radius'), fontSize: value('font-size'), fontWeight: value('font-weight'), getPropertyValue: value,
  }
  return style as CSSStyleDeclaration
}

/** Box from `data-rect="x y width height"`; elements without one have no box. */
function rect(this: Element): DOMRect {
  const [x = 0, y = 0, width = 0, height = 0] = (this.getAttribute('data-rect') ?? '').split(' ').filter(Boolean).map(Number)
  return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }
}

const observers: { callback: () => void; disconnected: boolean }[] = []
const animate = vi.fn()

beforeAll(() => {
  vi.spyOn(window, 'getComputedStyle').mockImplementation(computed)
  Element.prototype.getBoundingClientRect = rect
  Element.prototype.animate = animate as Element['animate']
  window.ResizeObserver = class {
    private readonly entry: { callback: () => void; disconnected: boolean }
    constructor(callback: ResizeObserverCallback) {
      this.entry = { callback: () => { callback([], this) }, disconnected: false }
      observers.push(this.entry)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void { this.entry.disconnected = true }
  }
  const adopted = new WeakMap<Document, CSSStyleSheet[]>()
  Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
    configurable: true,
    get(this: Document): CSSStyleSheet[] { return adopted.get(this) ?? [] },
    set(this: Document, sheets: Iterable<CSSStyleSheet>) { adopted.set(this, [...sheets]) },
  })
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 0 })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})

const controls: FrameBuildControl[] = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  document.head.innerHTML = '<meta charset="utf-8" data-dsh-frame="">'
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-dsh-hold')
  animate.mockClear()
})
afterEach(() => {
  for (const control of controls.splice(0)) control.receive({ type: 'build-end' })
  vi.useRealTimers()
})

const INIT: FrameBuildInit = { mode: 'draft', unitLimit: 400, minSize: 6, hold: false, entry: 'pages/index.html', scriptNonce: 'sn' }

/** Install a runtime and collect what it sends. */
function install(init: Partial<FrameBuildInit> = {}, fix = (css: string) => css.replace(/100vh/gu, 'var(--h)')) {
  const sent: FrameUnitsMessage[] = []
  const scanned: FrameScannedMessage[] = []
  const control = artifactBuildRuntime({ ...INIT, ...init }, window, (message) => {
    if (message.type === 'scanned') scanned.push(message)
    else sent.push(message)
  }, fix)
  controls.push(control)
  const receive = (message: BuildParentMessage): void => { control.receive(message) }
  const units = (): Map<string, BuildUnit> => {
    const all = new Map<string, BuildUnit>()
    for (const batch of sent) {
      for (const id of batch.removed) all.delete(id)
      for (const unit of batch.units) all.set(unit.id, unit)
    }
    return all
  }
  return { sent, scanned, receive, units, scan: async () => { await vi.runAllTimersAsync() } }
}

const draft = (html: string, extra: Partial<Extract<BuildParentMessage, { type: 'draft' }>> = {}): BuildParentMessage =>
  ({ type: 'draft', html, styles: {}, fonts: '', scripts: {}, ...extra })

describe('draft merging', () => {
  it('removes code and outbound elements and attributes before merging', async () => {
    const frame = install()
    frame.receive(draft(`<html lang="en" data-dsh-unit="x"><head><script>x()</script><meta http-equiv="refresh" content="0;url=https://e.x">
      <base href="https://e.x/"><link rel="stylesheet" href="app.css"><link rel="stylesheet" href="../other.css"><link rel="stylesheet" href="https://e.x/a.css">
      <link rel="stylesheet" href="http://[bad"><link rel="icon" href="app.css"><link href="app.css"><link rel="stylesheet"><style>.a{height:100vh}</style><style type="text/css">.b{height:100vh}</style><style type="text/x-tpl">100vh</style></head>
      <body onload="x()"><a href=" javascript:x()" onclick="x()" data-dsh-unit="shown">link</a><iframe srcdoc="x"></iframe><object></object><embed>
      <noscript><p>no</p></noscript><img src="a.png" onerror="x()"><div srcdoc="y" style="height:100vh">s</div>
      <svg><a href="#"><animate attributeName="href" to="javascript:x()"/><set attributeName="fill" to="red"/><animate to="1"/></a></svg></body></html>`,
    { styles: { 'pages/app.css': 'h1{color:red;height:100vh}' } }))
    expect(document.documentElement.getAttribute('lang')).toBe('en')
    expect(document.documentElement.hasAttribute('data-dsh-unit')).toBe(false)
    expect(document.querySelectorAll('script, iframe, object, embed, noscript, base, meta[http-equiv], link')).toHaveLength(0)
    expect([...document.head.querySelectorAll('style:not([data-dsh-frame])')].map(style => style.textContent)).toEqual(['h1{color:red;height:var(--h)}', '.a{height:var(--h)}', '.b{height:var(--h)}', '100vh'])
    const anchor = document.querySelector('a')!
    expect([...anchor.attributes].map(attribute => attribute.name)).toEqual([])
    expect(document.body.hasAttribute('onload')).toBe(false)
    expect(document.querySelector('img')!.getAttribute('onerror')).toBeNull()
    expect(document.querySelector('div')!.getAttribute('srcdoc')).toBeNull()
    expect(document.querySelector('div')!.getAttribute('style')).toBe('height:var(--h)')
    expect(document.querySelectorAll('animate[attributeName]')).toHaveLength(0)
    expect(document.querySelectorAll('set, animate')).toHaveLength(2)
  })

  it('keeps nodes whose place and tag stay, updates text and attributes, and replaces or removes the rest', () => {
    const frame = install()
    frame.receive(draft('<html data-theme="page"><head><style>h1{}</style></head><body class="a"><h1 id="t">Hel</h1><p>One</p><p>Two</p><!--c--></body></html>'))
    document.documentElement.setAttribute('data-theme', 'dark')
    const heading = document.querySelector('h1')!
    const style = document.querySelector('head style:not([data-dsh-frame])')!
    const frameMeta = document.head.querySelector('meta[data-dsh-frame]')
    frame.receive(draft('<html><head><style>h1{color:red}</style></head><body class="b"><h1 title="x">Hello</h1><div>One</div><!--d--></body></html>'))
    expect(document.querySelector('h1')).toBe(heading)
    expect(document.querySelector('head style:not([data-dsh-frame])')).toBe(style)
    expect(style.textContent).toBe('h1{color:red}')
    expect(heading.textContent).toBe('Hello')
    expect([...heading.attributes].map(attribute => `${attribute.name}=${attribute.value}`)).toEqual(['title=x'])
    expect(document.body.className).toBe('b')
    expect(document.body.innerHTML).toBe('<h1 title="x">Hello</h1><div>One</div><!--d-->')
    expect(document.head.querySelector('meta[data-dsh-frame]')).toBe(frameMeta)
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  it('keeps what it shows for a draft cut partway through its doctype, which Chromium parses to no root element', () => {
    // jsdom parses such a text to a root element, so the next parse returns what Chromium's does.
    const rootless = document.implementation.createHTMLDocument('')
    rootless.documentElement.remove()
    const spy = vi.spyOn(DOMParser.prototype, 'parseFromString')
    try {
      const frame = install()
      frame.receive(draft('<p>a</p>'))
      spy.mockReturnValueOnce(rootless)
      frame.receive(draft('<!docty'))
      expect(document.body.innerHTML).toBe('<p>a</p>')
    } finally {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
  })

  it('keeps the runtime\'s own attributes through a merge', async () => {
    const frame = install()
    frame.receive(draft('<h1 style="color:red">Hi</h1>'))
    await frame.scan()
    expect(document.querySelector('h1')!.getAttribute('data-dsh-unit')).toBeNull()
    document.querySelector('h1')!.setAttribute('data-rect', '0 0 100 40')
    observers.at(-1)!.callback()
    await frame.scan()
    frame.receive(draft('<h1 style="color:red">Hi!</h1>'))
    // A merge keeps the mark the last scan set, so the unit never shows before its reveal.
    expect(document.querySelector('h1')!.getAttribute('data-dsh-unit')).toBe('hidden')
  })

  it('keeps the bundled fonts in one style element and runs each library script once', () => {
    const frame = install()
    frame.receive(draft('<p>a</p>', { fonts: '@font-face{}', scripts: { tailwindcss: 'window.tw = 1' } }))
    frame.receive(draft('<p>b</p>', { fonts: '@font-face{}', scripts: { tailwindcss: 'window.tw = 2' } }))
    frame.receive(draft('<p>c</p>', { fonts: '@font-face{x}', scripts: {} }))
    const fonts = document.head.querySelectorAll('style[data-dsh-frame="fonts"]')
    expect([...fonts].map(style => style.textContent)).toEqual(['@font-face{x}'])
    const scripts = document.head.querySelectorAll('script[data-dsh-frame="library"]')
    expect([...scripts].map(script => [script.textContent, script.getAttribute('nonce')])).toEqual([['window.tw = 1', 'sn']])
  })

  it('waits for its own document to parse before merging, and ignores drafts in a page frame or after the end', () => {
    const loading = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
    const frame = install()
    frame.receive(draft('<p>first</p>'))
    frame.receive(draft('<p>second</p>'))
    expect(document.body.innerHTML).toBe('')
    loading.mockRestore()
    document.dispatchEvent(new Event('DOMContentLoaded'))
    expect(document.body.innerHTML).toBe('<p>second</p>')
    document.dispatchEvent(new Event('DOMContentLoaded'))
    install({ mode: 'page' }).receive(draft('<p>page</p>'))
    frame.receive({ type: 'build-end' })
    frame.receive(draft('<p>late</p>'))
    expect(document.body.innerHTML).toBe('<p>second</p>')
  })
})

/** A page with every kind of unit; boxes are in `data-rect`. */
const PAGE = `
<nav data-rect="0 0 1280 72" style="background-color: white"><strong data-rect="40 20 120 32">Minutely</strong>
  <a href="#a" data-rect="300 24 80 24">Docs</a><button data-rect="1136 16 104 40">Sign in</button></nav>
<section id="hero_area" data-rect="0 72 1280 620" style="background-color: rgb(220, 235, 255)">
  <div class="wrap" data-rect="0 72 1280 620" style="background-color: red"><h1 data-rect="80 168 600 84">Minutes, <em>done</em></h1></div>
  <p data-rect="80 360 520 64">Minutely listens <img data-rect="0 0 20 20"> <svg data-rect="0 0 16 16"><path d="M0"/></svg> to meetings.</p>
  <a class="cta" data-rect="80 456 190 54" style="background-color: rgb(255, 90, 31)">Start free trial</a>
  <span role="button" data-rect="300 456 100 54">More</span>
  <span class="pill" data-rect="420 456 80 24" style="display: inline-block; background-color: rgb(255, 240, 230)">New</span>
  <span class="pill" data-rect="520 456 80 60" style="display: block; background-color: rgb(255, 240, 230)">Not a badge</span>
  <div data-rect="620 456 60 24">$49</div>
  <ul data-rect="80 520 400 60"><li data-rect="80 520 400 20">One</li><li data-rect="80 540 400 20">Two</li></ul>
  <label data-rect="80 600 100 20">Email</label><input data-rect="200 600 200 32"><input type="hidden"><input type="submit" data-rect="420 600 80 32">
  <select data-rect="520 600 80 32"></select><textarea data-rect="620 600 80 32"></textarea>
  <blockquote data-rect="80 640 400 20">Quote</blockquote><dt data-rect="80 660 100 20">Term</dt>
</section>
<section aria-label="Week chart" data-rect="0 700 1280 400" style="border: 1px solid rgb(219, 227, 238)">
  <h2 data-rect="80 720 400 40">This week</h2>
  <svg class="chart" data-rect="80 780 400 160"><g>${Array.from({ length: 8 }, (_value, index) => `<rect data-rect="${String(80 + index * 45)} 800 30 120"/>`).join('')}<rect data-rect="0 0 2 2"/></g><text>t</text></svg>
  <svg class="few" data-rect="500 780 200 160"><circle/></svg>
  <canvas data-rect="720 780 300 160"><p data-rect="720 780 300 20">Fallback</p></canvas>
  <progress data-rect="1040 780 200 8"></progress>
  <div class="bar" data-rect="80 960 360 14" style="background-color: rgb(159, 179, 207)"></div>
  <div class="line" data-rect="80 990 900 2" style="background-color: rgb(11, 27, 51)"></div>
  <div class="dot" data-rect="1000 960 40 40" style="background-color: rgb(255, 90, 31)"></div>
  <div class="blank" data-rect="1100 960 40 40"></div>
  <div class="ghost" data-rect="1150 960 40 40" style="background-color: transparent"></div>
  <div class="clear" data-rect="1150 960 40 40" style="background-color: rgba(0, 0, 0, 0)"></div>
  <hr data-rect="80 1010 900 1" style="border-top: 1px solid rgb(0, 0, 0)">
  <img data-rect="80 1020 200 120">
  <svg class="icon" data-rect="1200 960 24 24"><path/></svg>
  <svg><circle data-rect="0 0 10 10"/></svg>
</section>
<section id="price" data-rect="0 1100 1280 400"><h2 data-rect="80 1120 400 40">Pricing</h2>
  <table data-rect="80 1180 1120 200"><thead data-rect="80 1180 1120 40"><tr data-rect="80 1180 1120 40"><th>Plan</th></tr></thead>
  <tbody data-rect="80 1220 1120 160"><tr data-rect="80 1220 1120 80"><td>Free</td></tr><tr data-rect="80 1300 1120 80"><td>Team</td></tr></tbody></table>
  <div class="card" data-rect="80 1400 400 80" style="box-shadow: 0 2px 4px black"><span data-rect="90 1410 100 20">Card</span><div data-rect="90 1440 100 20">Body</div></div>
  <div class="boxed" data-rect="500 1400 400 80" style="border-top-width: 2px; border-top-style: solid; border-top-color: rgb(0, 0, 0)"><div data-rect="510 1410 100 20">A</div><div data-rect="510 1440 100 20">B</div></div>
  <div class="dashed-none" data-rect="920 1400 200 80" style="border-top-width: 2px; border-top-style: none; border-top-color: rgb(0, 0, 0)"><div data-rect="930 1410 100 20">C</div><div data-rect="930 1440 100 20">D</div></div>
  <div class="clear-border" data-rect="920 1500 200 80" style="border-top-width: 2px; border-top-style: solid; border-top-color: transparent"><div data-rect="930 1510 100 20">E</div><div data-rect="930 1540 100 20">F</div></div>
  <div class="gradient" data-rect="80 1600 400 80" style="background-image: linear-gradient(red, blue)"><div data-rect="90 1610 100 20">G</div><div data-rect="90 1640 100 20">H</div></div>
  <div style="display: none" data-rect="80 1700 100 100"><p data-rect="80 1700 100 20">Hidden</p></div>
  <div style="display: contents"><p data-rect="80 1800 100 20">Contents</p></div>
  <p data-rect="80 1830 3 3">Tiny</p><p>No box</p>
  <div data-rect="80 1850 200 40"><p data-rect="80 1850 100 20">Mixed</p>loose text</div>
  <p data-rect="80 1900 200 40">Text with <button>button</button></p>
  <p data-rect="80 1950 200 40">Text with <img data-rect="0 0 40 40"></p>
  <p data-rect="80 2000 200 40">Text with <span style="display: block">block</span></p>
  <p data-rect="80 2050 200 40">Text with <br><script>x</script></p>
  <script>ignored()</script><style>p{}</style>
</section>
<footer data-rect="0 2100 1280 100"></footer>
<main data-rect="0 2200 1280 100"><article data-rect="0 2200 1280 100"><h3 data-rect="10 2210 100 20">Article</h3></article></main>
`

describe('units', () => {
  it('finds and classifies the units of a page in document order', async () => {
    document.body.innerHTML = PAGE
    const frame = install({ mode: 'page' })
    window.dispatchEvent(new Event('load'))
    await frame.scan()
    const units = frame.units()
    const kinds = Object.fromEntries([...units.values()].map(unit => [unit.id, unit.kind]))
    expect(kinds).toEqual({
      '0:nav': 'section', '0.0:strong': 'text', '0.1:a': 'link', '0.2:button': 'button',
      '1:section': 'section', '1.0.0:h1': 'heading', '1.1:p': 'paragraph', '1.2:a': 'button', '1.3:span': 'button', '1.4:span': 'badge',
      '1.5:span': 'text', '1.6:div': 'figure', '1.7.0:li': 'list-item', '1.7.1:li': 'list-item', '1.8:label': 'label', '1.9:input': 'input',
      '1.11:input': 'button', '1.12:select': 'input', '1.13:textarea': 'input', '1.14:blockquote': 'paragraph', '1.15:dt': 'label',
      '2:section': 'section', '2.0:h2': 'heading', '2.1:svg': 'chart',
      ...Object.fromEntries(Array.from({ length: 8 }, (_value, index) => [`2.1.0.${String(index)}:rect`, 'bar'])),
      '2.2:svg': 'image', '2.3:canvas': 'chart', '2.4:progress': 'meter', '2.5:div': 'bar', '2.6:div': 'divider', '2.7:div': 'image',
      '2.11:hr': 'divider', '2.12:img': 'image', '2.13:svg': 'icon',
      '3:section': 'section', '3.0:h2': 'heading', '3.1:table': 'table', '3.1.0.0:tr': 'row', '3.1.1.0:tr': 'row', '3.1.1.1:tr': 'row',
      '3.2:div': 'panel', '3.2.0:span': 'text', '3.2.1:div': 'text', '3.3:div': 'panel', '3.3.0:div': 'text', '3.3.1:div': 'text',
      '3.4.0:div': 'text', '3.4.1:div': 'text', '3.5.0:div': 'text', '3.5.1:div': 'text',
      '3.6:div': 'panel', '3.6.0:div': 'text', '3.6.1:div': 'text', '3.8.0:p': 'paragraph',
      '3.11.0:p': 'paragraph', '3.13.0:img': 'image', '3.15:p': 'paragraph', '5.0.0:h3': 'heading',
    })
    expect(units.get('1:section')).toMatchObject({ section: 'Hero area', x: 0, y: 72, width: 1280, height: 620, text: 0 })
    expect(units.get('1.0.0:h1')).toMatchObject({ section: 'Hero area', text: 13 })
    expect(units.get('2:section')!.section).toBe('Week chart')
    expect(units.get('3.0:h2')!.section).toBe('Price')
    expect(units.get('0:nav')!.section).toBeUndefined()
    expect(units.has('4:footer')).toBe(false)
    expect(units.get('5.0.0:h3')!.section).toBe('Article')
    expect(units.get('0.0:strong')!.digest).toMatch(/^[\da-f]{8}$/u)
  })

  it('hides units until revealed, layout units by their box only, and reports only changes', async () => {
    document.body.innerHTML = '<section data-rect="0 0 800 400" style="background-color: red"><h1 data-rect="10 10 300 40">Title</h1><p data-rect="10 60 300 40">Body</p></section>'
    const frame = install()
    frame.receive(draft(document.body.outerHTML.replace(/^<body>|<\/body>$/gu, '')))
    for (const element of document.body.querySelectorAll('*')) element.setAttribute('data-rect', element.localName === 'section' ? '0 0 800 400' : element.localName === 'h1' ? '10 10 300 40' : '10 60 300 40')
    await frame.scan()
    expect(frame.sent).toHaveLength(1)
    const section = document.querySelector('section')!
    const heading = document.querySelector('h1')!
    expect(section.getAttribute('data-dsh-unit')).toBe('box')
    expect(heading.getAttribute('data-dsh-unit')).toBe('hidden')
    expect(document.adoptedStyleSheets).toHaveLength(1)
    frame.receive({ type: 'build-reveal', units: [{ id: '0.0:h1', ms: 400 }, { id: '0:section', ms: 0 }, { id: '9:nothing', ms: 100 }] })
    expect(heading.hasAttribute('data-dsh-unit')).toBe(false)
    expect(section.hasAttribute('data-dsh-unit')).toBe(false)
    expect(animate).toHaveBeenCalledTimes(1)
    const [keyframes, timing] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions]
    expect(timing).toEqual({ duration: 400, easing: 'linear' })
    expect(keyframes[0]).toMatchObject({ offset: 0, clipPath: 'inset(0 100% 0 0)', opacity: 0 })
    expect(keyframes.at(-1)).toMatchObject({ offset: 1, clipPath: 'inset(0 0% 0 0)', opacity: 1 })
    // An unchanged scan sends nothing; a moved unit and a removed one are reported.
    await frame.scan()
    observers.at(-1)!.callback()
    await frame.scan()
    expect(frame.sent).toHaveLength(1)
    document.querySelector('p')!.remove()
    heading.setAttribute('data-rect', '10 20 300 40')
    observers.at(-1)!.callback()
    await frame.scan()
    expect(frame.sent.at(-1)).toEqual({ type: 'units', units: [expect.objectContaining({ id: '0.0:h1', y: 20 })], removed: ['0.1:p'] })
    expect(heading.hasAttribute('data-dsh-unit')).toBe(false)
  })

  it('unmarks elements that stop being units', async () => {
    document.body.innerHTML = '<h1 data-rect="0 0 100 40">Title</h1>'
    const frame = install({ mode: 'page' })
    window.dispatchEvent(new Event('load'))
    await frame.scan()
    const heading = document.querySelector('h1')!
    expect(heading.getAttribute('data-dsh-unit')).toBe('hidden')
    heading.setAttribute('style', 'display: none')
    heading.append('!')
    await frame.scan()
    expect(heading.hasAttribute('data-dsh-unit')).toBe(false)
    expect(frame.sent.at(-1)).toEqual({ type: 'units', units: [], removed: ['0:h1'] })
  })

  it('merges the smallest units into the unit they are inside past the limit, and reveals them with it', async () => {
    document.body.innerHTML = `<section data-rect="0 0 800 400"><h1 data-rect="10 10 300 40">Title</h1>
      <div data-rect="10 60 40 20" style="background-color: red"><p data-rect="10 60 30 10">Tiny</p><p data-rect="10 70 1 1">x</p></div></section>
      <p data-rect="0 500 30 10">Loose</p>`
    const frame = install({ mode: 'page', unitLimit: 2 })
    window.dispatchEvent(new Event('load'))
    await frame.scan()
    expect([...frame.units().keys()]).toEqual(['0:section', '0.0:h1'])
    const tiny = document.querySelector('section p')!
    const loose = document.querySelector('body > p')!
    expect(tiny.getAttribute('data-dsh-unit')).toBe('hidden')
    expect(document.querySelector('section div')!.getAttribute('data-dsh-unit')).toBe('hidden')
    expect(loose.hasAttribute('data-dsh-unit')).toBe(false)
    frame.receive({ type: 'build-reveal', units: [{ id: '0:section', ms: 0 }] })
    expect(tiny.hasAttribute('data-dsh-unit')).toBe(false)
    // A later scan keeps a merged element shown once its unit was revealed.
    observers.at(-1)!.callback()
    await frame.scan()
    expect(tiny.hasAttribute('data-dsh-unit')).toBe(false)
  })

  it('holds a published page until the first reveal, scans after changes, and stops at the end', async () => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } })
    const frame = install({ mode: 'page', hold: true })
    expect(document.documentElement.hasAttribute('data-dsh-hold')).toBe(true)
    document.body.innerHTML = '<h1 data-rect="0 0 100 40">Built</h1>'
    await vi.waitFor(async () => {
      await frame.scan()
      expect(frame.units().has('0:h1')).toBe(true)
    })
    frame.receive({ type: 'build-reveal', units: [] })
    expect(document.documentElement.hasAttribute('data-dsh-hold')).toBe(false)
    frame.receive({ type: 'build-end' })
    expect(document.querySelector('h1')!.hasAttribute('data-dsh-unit')).toBe(false)
    expect(observers.at(-1)!.disconnected).toBe(true)
    const count = frame.sent.length
    document.body.innerHTML = '<h2 data-rect="0 0 100 40">More</h2>'
    observers.at(-1)!.callback()
    await frame.scan()
    expect(frame.sent).toHaveLength(count)
    Reflect.deleteProperty(document, 'fonts')
  })

  it('answers the parent\'s scans in any mode, and in scan mode hides nothing and reports nothing on its own', async () => {
    document.body.innerHTML = `<section data-rect="0 0 800 400"><h1 data-rect="10 10 300 40">Title</h1>
      <p data-rect="10 60 300 20">Body</p></section>`
    const frame = install({ mode: 'scan', unitLimit: 2 })
    window.dispatchEvent(new Event('load'))
    await frame.scan()
    expect(frame.sent).toEqual([])
    expect(document.querySelector('[data-dsh-unit]')).toBeNull()
    expect(document.adoptedStyleSheets).toEqual([])
    frame.receive({ type: 'build-scan', id: 3 })
    expect(frame.scanned.map(message => [message.id, message.units.map(unit => unit.id)])).toEqual([[3, ['0:section', '0.0:h1']]])
    frame.receive({ type: 'build-reveal', units: [{ id: '0:section', ms: 0 }] })
    frame.receive(draft('<p>ignored</p>'))
    expect(document.querySelector('h1')!.textContent).toBe('Title')
    const page = install({ mode: 'page' })
    page.receive({ type: 'build-scan', id: 4 })
    expect(page.scanned.map(message => message.id)).toEqual([4])
  })

  it('shows placeholders the parent asks for at each unit\'s place, follows reflows, and fades each out on its reveal', async () => {
    const lines = function (this: Range): DOMRectList {
      const owner = this.startContainer as Element
      const rects = (owner.getAttribute('data-lines') ?? '').split(';').filter(Boolean).map((item) => {
        const [x = 0, y = 0, width = 0, height = 0] = item.split(' ').map(Number)
        return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }
      })
      return Object.assign(rects, { item: (index: number) => rects[index] ?? null })
    }
    // jsdom lays out no text, so the test names each element's line boxes.
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: lines })
    try {
      const marks = Array.from({ length: 8 }, (_value, index) => `<rect data-rect="${String(index * 20)} 330 10 80"></rect>`).join('')
      document.body.innerHTML = `<section data-rect="0 0 800 600" style="background-color: rgb(20, 20, 30)">
        <h1 data-rect="10 10 300 80" data-lines="10 10 120 40;140 12 170 36;0 0 0 0;10 50 300 40">Title words</h1>
        <button data-rect="10 100 120 40">Go</button>
        <table data-rect="0 200 800 100"><tbody><tr data-rect="0 200 800 50"><td data-rect="0 200 400 50">a</td><td data-rect="400 200 400 50">b</td></tr><tr data-rect="0 250 800 50"></tr></tbody></table>
        <svg data-rect="0 320 200 100">${marks}</svg>
        <img data-rect="300 320 100 100"></section>
        <div data-rect="0 640 400 60" style="background-color: oklch(0.2 0 0)"><p data-rect="0 650 200 20">Odd</p></div>
        <p data-rect="0 700 300 20">Loose</p><button data-rect="0 730 80 30">More</button>`
      const frame = install({ mode: 'page' })
      window.dispatchEvent(new Event('load'))
      await frame.scan()
      const ids = [...frame.units().keys()]
      const chart = ids.find(id => id.endsWith(':svg'))!
      frame.receive({ type: 'build-reveal', units: [{ id: '2:p', ms: 0 }] })
      frame.receive({ type: 'build-skeleton', units: [...ids.filter(id => !['0:section', '1:div'].includes(id)), '9:nothing'] })
      const layer = document.documentElement.querySelector(':scope > dsh-skeleton')!
      expect(layer.getAttribute('data-dsh-frame')).toBe('skeleton')
      const placeholders = (): Element[] => [...layer.querySelectorAll('dsh-placeholder')]
      const bones = (index: number): string[] => [...placeholders()[index]!.children].map(bone => (bone as HTMLElement).style.cssText)
      // Heading lines, the button's pill, one bar per cell of each row, the chart, the image, and the panel's paragraph,
      // a bar over its box while its lines are unknown; the table, the chart's own marks, and the revealed paragraph have
      // none. A background whose colour is not read as RGB counts as light.
      expect(placeholders()).toHaveLength(8)
      expect(bones(0)).toEqual([
        'left: 10px; top: 17.5px; width: 300px; height: 25px; border-radius: 6px;',
        'left: 10px; top: 57.5px; width: 198px; height: 25px; border-radius: 6px;',
      ])
      expect(bones(1)).toEqual(['left: 10px; top: 100px; width: 120px; height: 40px; border-radius: 20px;'])
      expect(bones(2)).toEqual([
        'left: 12px; top: 219px; width: 240px; height: 12px; border-radius: 6px;',
        'left: 412px; top: 219px; width: 240px; height: 12px; border-radius: 6px;',
      ])
      expect(bones(3)).toEqual(['left: 0px; top: 259.5px; width: 800px; height: 31px; border-radius: 6px;'])
      expect(bones(4)).toEqual(['left: 0px; top: 320px; width: 200px; height: 100px; border-radius: 12px;'])
      expect(bones(6)).toEqual(['left: 0px; top: 654px; width: 200px; height: 12px; border-radius: 6px;'])
      expect(placeholders().map(node => node.getAttribute('data-tone'))).toEqual(['dark', 'dark', 'dark', 'dark', 'dark', 'dark', 'light', 'light'])
      expect(ids).toContain(chart)
      // The page reflows: the heading's placeholder follows on the next scan.
      const heading = document.querySelector('h1')!
      heading.setAttribute('data-lines', '10 30 300 40')
      heading.setAttribute('data-rect', '10 30 300 40')
      observers.at(-1)!.callback()
      await frame.scan()
      expect(bones(0)).toEqual(['left: 10px; top: 37.5px; width: 300px; height: 25px; border-radius: 6px;'])
      // A reveal fades a placeholder out over its wipe; one shown at once leaves at once.
      frame.receive({ type: 'build-reveal', units: [{ id: '0.0:h1', ms: 300 }, { id: '0.1:button', ms: 0 }] })
      const fading = placeholders()[0] as HTMLElement
      expect([fading.style.getPropertyValue('opacity'), fading.style.getPropertyPriority('opacity')]).toEqual(['0', 'important'])
      expect(placeholders()).toHaveLength(7)
      vi.advanceTimersByTime(300)
      expect(placeholders()).toHaveLength(6)
      frame.receive({ type: 'build-skeleton', units: ['0.1:button'] })
      expect(placeholders()).toHaveLength(6)
      // A unit that leaves the page takes its placeholder along.
      document.querySelector('img')!.remove()
      observers.at(-1)!.callback()
      await frame.scan()
      expect(placeholders()).toHaveLength(5)
      frame.receive({ type: 'build-end' })
      expect(layer.isConnected).toBe(false)
      frame.receive({ type: 'build-skeleton', units: ['3:p'] })
      expect(document.documentElement.querySelector('dsh-skeleton')).toBeNull()
    } finally {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
  })

  it('reports nothing while the document has no body', async () => {
    const frame = install({ mode: 'page' })
    const body = document.body
    body.remove()
    window.dispatchEvent(new Event('load'))
    await frame.scan()
    document.documentElement.append(body)
    expect(frame.sent).toEqual([])
  })
})
