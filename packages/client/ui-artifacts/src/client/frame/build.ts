/**
 * Frame side of the build animation, installed by the frame runtime when the parent asks for it. It is serialized
 * with `Function.prototype.toString`, so it closes over nothing outside its own body.
 *
 * In a draft frame, the page is the text of a call still being written: the parent sends the page's text, and the
 * runtime parses it with `DOMParser`, which closes a partial document, removes everything that could run code or leave
 * the frame (script, iframe, frame, object, embed, and noscript elements, `meta http-equiv`, `base`, link elements,
 * event handler attributes, `srcdoc`, and attribute values starting with `javascript:`), and merges it into the live
 * document. The merge keeps every node whose position and tag stay the same, updating its text and attributes, so
 * appended text never reloads or flashes the page and style elements change in place; nodes the parent added for the
 * frame itself, marked `data-dsh-frame`, stay untouched. A linked stylesheet the parent sent becomes a style element.
 * Styles pass through the viewport rewriter as on a published page.
 *
 * In both draft frames and published pages being replayed, the runtime finds the page's drawable units after each
 * change and reports new and changed units, and removed ids, to the parent in one batch:
 *
 * - Elements with `display: none`, without a box, or smaller than the minimum size on both axes are no units;
 *   `display: contents` elements pass their children on.
 * - `layout`: header, nav, section, footer, aside elements, and other elements with child elements and a background,
 *   border, or shadow, unless their box equals the box of the layout unit they are in; their children are searched on.
 * - `visual`: buttons, button-styled links, inputs, images, video, SVG drawings with fewer than eight marks (icons up
 *   to 48 pixels), and pill-styled short text (badges).
 * - `data`: tables, whose rows are units of their own; canvas elements and SVG drawings with eight or more marks, whose
 *   rect elements are bar units; progress and meter elements; elements without text and children whose background
 *   forms a bar three times as long as wide; and short text made mostly of figures.
 * - `copy`: the outermost element whose content is non-empty text with only inline elements: headings, paragraphs,
 *   list items, labels, links, and other text.
 * - An element without text and children but with a background is a divider when at most 3 pixels thin, a bar, or a
 *   visual shape.
 *
 * Past the unit limit, the smallest units are merged into the nearest unit they are inside, which reveals them with
 * itself; a unit inside none is dropped and shows at once.
 *
 * A published page the user works with carries the build runtime in `scan` mode, which hides nothing and reports
 * nothing by itself: the parent asks it for the page's units once, before an edit's new version replaces the page, so
 * the replay can tell the units the edit changed. A page in any mode answers scans, and scanned units pass the same
 * unit limit as reported ones.
 *
 * A unit is hidden until the parent reveals it: a layout unit loses its background, border, and shadow, so its
 * children show on their own schedule, and any other unit is hidden with `visibility`, which keeps the layout. A
 * reveal wipes the unit in from left to right.
 *
 * Before its reveal, the parent may show a unit's placeholder: neutral rounded shapes at the unit's place on the page
 * as laid out now, in a layer over the page that takes no input. Text gets one bar per line box, the last of several
 * lines shorter; a button or badge gets a pill; a table row gets a bar in each cell; a table itself gets none, and a
 * unit inside another unit's placeholder gets none of its own; anything else gets a rounded rectangle. The shapes are a
 * light grey over a light background and a faint white over a dark one, and a shimmer crosses them unless the user asks
 * for reduced motion. They follow the page when it reflows, and fade out over the unit's wipe once it is revealed. A
 * published page asked to hold stays hidden as a whole until the parent's first reveal, so the parent can decide which
 * units to replay before anything shows. The build ends when the parent says so, which shows every unit and stops
 * reporting.
 */
import type { BuildUnit, UnitKind } from '../build/units.ts'

/** Build values the parent embeds for one frame. */
export interface FrameBuildInit {
  /**
   * `draft`: the parent sends the page's text; `page`: the page is the frame's own published document, being replayed;
   * `scan`: a published page that only answers the parent's scans.
   */
  readonly mode: 'draft' | 'page' | 'scan'
  /** Most units reported; smaller units past it are merged into their parents. */
  readonly unitLimit: number
  /** Elements smaller than this on both axes, in CSS pixels, are no units. */
  readonly minSize: number
  /** Whether a published page stays hidden until the parent's first reveal. */
  readonly hold: boolean
  /** Path of the page's entry, against which linked stylesheets resolve. */
  readonly entry: string
  /** Nonce the parent's library scripts carry, which the draft frame's policy allows. */
  readonly scriptNonce: string
}

/** Build messages the parent sends to a frame. */
export type BuildParentMessage =
  /**
   * The page's text so far, the stylesheets it may link by path, the bundled fonts' stylesheet, and library classic
   * scripts by name, each of which runs once; draft frames only.
   */
  | {
    readonly type: 'draft'
    readonly html: string
    readonly styles: Readonly<Record<string, string>>
    readonly fonts: string
    readonly scripts: Readonly<Record<string, string>>
  }
  /** Show the placeholders of units not revealed yet, by unit id. */
  | { readonly type: 'build-skeleton'; readonly units: readonly string[] }
  /** Reveal units, each wiping in over `ms` milliseconds, at once for 0; the first reveal also ends a hold. */
  | { readonly type: 'build-reveal'; readonly units: readonly { readonly id: string; readonly ms: number }[] }
  /** Show everything and stop reporting units. */
  | { readonly type: 'build-end' }
  /** Report the page's units now, without hiding any; answered with `scanned` carrying the same id. */
  | { readonly type: 'build-scan'; readonly id: number }

/** Build message a frame sends to the parent. */
export interface FrameUnitsMessage {
  readonly type: 'units'
  readonly units: readonly BuildUnit[]
  readonly removed: readonly string[]
}

/** The page's units at a scan's request, after the unit limit, in document order. */
export interface FrameScannedMessage {
  readonly type: 'scanned'
  readonly id: number
  readonly units: readonly BuildUnit[]
}

/** What the frame runtime calls on the build runtime. */
export interface FrameBuildControl {
  /** Handle a build message from the parent. */
  readonly receive: (message: BuildParentMessage) => void
}

/**
 * Install the build runtime. Serialized into the frame; also callable directly in tests.
 * @param init - mode and limits the parent embedded.
 * @param win - the frame window.
 * @param send - sends a message to the parent, queued until the channel opens.
 * @param fix - the viewport unit rewriting the frame runtime applies to page CSS.
 * @returns the handle the frame runtime routes build messages to.
 */
export function artifactBuildRuntime(
  init: FrameBuildInit,
  win: Window & typeof globalThis,
  send: (message: FrameUnitsMessage | FrameScannedMessage) => void,
  fix: (css: string) => string,
): FrameBuildControl {
  const doc = win.document
  const MARK = 'data-dsh-unit'
  const OWN = 'data-dsh-frame'
  const sheet = new win.CSSStyleSheet()
  sheet.replaceSync([
    `[${MARK}="box"]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;outline-color:transparent!important}`,
    `[${MARK}="hidden"]{visibility:hidden!important}`,
    'html[data-dsh-hold]{visibility:hidden!important}',
    `[${OWN}="skeleton"]{position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;visibility:visible!important}`,
    'dsh-placeholder{position:absolute;left:0;top:0;display:block;--dsh-bone:rgba(15,23,42,.09);--dsh-shine:rgba(255,255,255,.65);animation:dsh-skeleton-in .2s ease-out both}',
    'dsh-placeholder[data-tone="dark"]{--dsh-bone:rgba(255,255,255,.11);--dsh-shine:rgba(255,255,255,.09)}',
    'dsh-bone{position:absolute;display:block;overflow:hidden;margin:0;padding:0;border:0;background:var(--dsh-bone)}',
    'dsh-bone::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,var(--dsh-shine),transparent);transform:translateX(-100%);animation:dsh-skeleton-shine 1.6s ease-in-out infinite}',
    '@keyframes dsh-skeleton-in{from{opacity:0}}',
    '@keyframes dsh-skeleton-shine{to{transform:translateX(100%)}}',
    '@media (prefers-reduced-motion: reduce){dsh-placeholder{animation:none}dsh-bone::after{content:none;animation:none}}',
  ].join(''))
  const adopt = (): void => {
    if (!doc.adoptedStyleSheets.includes(sheet)) doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]
  }
  const scanning = init.mode === 'scan'
  if (!scanning) adopt()
  if (init.mode === 'page' && init.hold) doc.documentElement.setAttribute('data-dsh-hold', '')

  let ended = false
  const revealed = new Set<string>()
  /** Elements of the last scan by unit id, and the merged elements that reveal with each unit. */
  let current = new Map<string, Element>()
  let merged = new Map<string, Element[]>()
  const marked = new Set<Element>()
  /** Fields of each unit as last reported. */
  let reported = new Map<string, string>()
  /** Kind of each unit as last reported. */
  let kinds = new Map<string, UnitKind>()

  // ---- Draft merging ----

  const stripped = 'script, iframe, frame, frameset, object, embed, noscript, base, meta[http-equiv], portal, applet'
  const sanitize = (parsed: Document, styles: Readonly<Record<string, string>>): void => {
    for (const element of parsed.querySelectorAll(stripped)) element.remove()
    const base = new URL(init.entry, 'https://artifact.invalid/')
    for (const link of parsed.querySelectorAll('link')) {
      const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u)
      const href = link.getAttribute('href')
      let path: string | undefined
      if (rel.includes('stylesheet') && href !== null && URL.canParse(href, base)) {
        const url = new URL(href, base)
        if (url.origin === base.origin) path = decodeURIComponent(url.pathname.slice(1))
      }
      const css = path !== undefined && Object.hasOwn(styles, path) ? styles[path] : undefined
      if (css !== undefined) {
        const style = parsed.createElement('style')
        style.textContent = css
        link.replaceWith(style)
      } else {
        link.remove()
      }
    }
    for (const element of parsed.querySelectorAll('animate, set')) {
      if (/href/iu.test(element.getAttribute('attributeName') ?? '')) element.remove()
    }
    for (const element of parsed.querySelectorAll('*')) {
      for (const attribute of [...element.attributes]) {
        const name = attribute.name.toLowerCase()
        const value = attribute.value.replace(/[\u0000- ]/gu, '').toLowerCase()
        if (name.startsWith('on') || name.startsWith('data-dsh') || name === 'srcdoc' || value.startsWith('javascript:')) {
          element.removeAttribute(attribute.name)
        }
      }
      const inline = element.getAttribute('style')
      if (inline !== null) element.setAttribute('style', fix(inline))
      const type = (element.getAttribute('type') ?? '').trim().toLowerCase()
      if (element.localName === 'style' && (type === '' || type === 'text/css')) element.textContent = fix(element.textContent)
    }
  }
  const owned = (node: Node): boolean => node.nodeType === 1 && (node as Element).hasAttribute(OWN)
  const same = (live: Node, next: Node): boolean => {
    if (live.nodeType !== next.nodeType) return false
    if (live.nodeType !== 1) return true
    const [a, b] = [live as Element, next as Element]
    return a.localName === b.localName && a.namespaceURI === b.namespaceURI
  }
  const syncAttributes = (live: Element, next: Element, keep: (name: string) => boolean): void => {
    for (const attribute of [...live.attributes]) {
      const { namespaceURI, localName } = attribute
      if (!keep(attribute.name) && !next.hasAttributeNS(namespaceURI, localName)) live.removeAttributeNS(namespaceURI, localName)
    }
    for (const attribute of [...next.attributes]) {
      const { namespaceURI, localName, name, value } = attribute
      if (live.getAttributeNS(namespaceURI, localName) !== value) live.setAttributeNS(namespaceURI, name, value)
    }
  }
  const keepOwn = (name: string): boolean => name.startsWith('data-dsh')
  const morphChildren = (live: Node, next: Node): void => {
    const liveNodes = [...live.childNodes].filter(node => !owned(node))
    const nextNodes = [...next.childNodes]
    nextNodes.forEach((node, index) => {
      const old = liveNodes[index]
      if (old === undefined) live.appendChild(doc.importNode(node, true))
      else if (!same(old, node)) live.replaceChild(doc.importNode(node, true), old)
      else if (node.nodeType === 1) {
        syncAttributes(old as Element, node as Element, keepOwn)
        morphChildren(old, node)
      } else if (old.nodeValue !== node.nodeValue) old.nodeValue = node.nodeValue
    })
    for (const extra of liveNodes.slice(nextNodes.length)) live.removeChild(extra)
  }
  const ran = new Set<string>()
  type DraftMessage = Extract<BuildParentMessage, { type: 'draft' }>
  let waiting: DraftMessage | undefined
  const applyDraft = (message: DraftMessage): void => {
    waiting = undefined
    const parsed = new win.DOMParser().parseFromString(message.html, 'text/html')
    // Chromium returns a document without a root element for a text that ends partway through `<!DOCTYPE`; the
    // frame keeps what it shows until a later draft has one. A document's first element child is its root element,
    // which the DOM typings of `documentElement` declare always present.
    if (parsed.firstElementChild === null) return
    sanitize(parsed, message.styles)
    syncAttributes(doc.documentElement, parsed.documentElement, name => name === 'data-theme' || keepOwn(name))
    let fonts = doc.head.querySelector(`style[${OWN}="fonts"]`)
    if (fonts === null) {
      fonts = doc.createElement('style')
      fonts.setAttribute(OWN, 'fonts')
      doc.head.append(fonts)
    }
    if (fonts.textContent !== message.fonts) fonts.textContent = message.fonts
    for (const [name, text] of Object.entries(message.scripts)) {
      if (ran.has(name)) continue
      ran.add(name)
      const script = doc.createElement('script')
      script.setAttribute(OWN, 'library')
      script.setAttribute('nonce', init.scriptNonce)
      script.textContent = text
      doc.head.append(script)
    }
    morphChildren(doc.head, parsed.head)
    syncAttributes(doc.body, parsed.body, keepOwn)
    morphChildren(doc.body, parsed.body)
    schedule(0)
  }

  // ---- Units ----

  const SKIP = new Set(['script', 'style', 'link', 'meta', 'template', 'noscript', 'head', 'title', 'br', 'wbr', 'source', 'track', 'param', 'base', 'area', 'map', 'datalist', 'option', 'optgroup'])
  const BANDS = new Set(['header', 'nav', 'section', 'footer', 'aside'])
  const SECTIONS = new Set(['header', 'nav', 'section', 'footer', 'aside', 'main', 'article'])
  const MARKS = 'rect, circle, ellipse, line, polyline, polygon, path'
  /** Whether a computed color has zero alpha: `transparent`, `rgba(r, g, b, 0)`, or a slash form such as `color(srgb r g b / 0)`. */
  const clear = (color: string): boolean => color === 'transparent' || /^rgba?\((?:[^,()]*,){3}\s*0(?:\.0+)?\)$|\/\s*0(?:\.0+)?\)$/u.test(color)
  const boxed = (style: CSSStyleDeclaration): boolean => {
    if (!clear(style.backgroundColor) || style.backgroundImage !== 'none' || (style.boxShadow !== 'none' && style.boxShadow !== '')) return true
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const width = Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`))
      const kind = style.getPropertyValue(`border-${side.toLowerCase()}-style`)
      const color = style.getPropertyValue(`border-${side.toLowerCase()}-color`)
      if (width > 0 && kind !== 'none' && kind !== 'hidden' && !clear(color)) return true
    }
    return false
  }
  const words = (text: string): string => text.replace(/\s+/gu, ' ').trim()
  /** Whether an element's content is text with only inline elements, small inline images included. */
  const textBlock = (element: Element): boolean => {
    if (words(element.textContent) === '') return false
    for (const inner of element.querySelectorAll('*')) {
      const tag = inner.localName
      if (SKIP.has(tag) || inner instanceof win.SVGElement && tag !== 'svg') continue
      if (['button', 'input', 'select', 'textarea', 'canvas', 'video', 'table', 'iframe', 'progress', 'meter'].includes(tag)) return false
      if ((tag === 'img' || tag === 'svg') && inner.getBoundingClientRect().height > 32) return false
      if (!win.getComputedStyle(inner).display.startsWith('inline') && tag !== 'img' && tag !== 'svg') return false
    }
    return true
  }
  const figures = (text: string): boolean => {
    const dense = text.replace(/\s/gu, '')
    if (dense.length === 0 || dense.length > 24 || !/\d/u.test(dense)) return false
    return dense.replace(/[^\d%$€¥£.,+\-:/×x]/gu, '').length / dense.length >= 0.6
  }
  const textKind = (tag: string): UnitKind => {
    if (/^h[1-6]$/u.test(tag)) return 'heading'
    if (tag === 'li') return 'list-item'
    if (['label', 'legend', 'dt', 'figcaption', 'caption', 'th', 'summary'].includes(tag)) return 'label'
    if (tag === 'a') return 'link'
    if (['p', 'blockquote', 'dd'].includes(tag)) return 'paragraph'
    return 'text'
  }
  const classify = (element: Element, style: CSSStyleDeclaration, width: number, height: number): UnitKind | undefined => {
    const tag = element.localName
    if (element instanceof win.SVGElement && tag !== 'svg') return undefined
    switch (tag) {
      case 'table': return 'table'
      case 'canvas': return 'chart'
      case 'progress':
      case 'meter': return 'meter'
      case 'img':
      case 'picture':
      case 'video': return 'image'
      case 'button': return 'button'
      case 'select':
      case 'textarea': return 'input'
      case 'hr': return 'divider'
      case 'input': {
        const type = (element.getAttribute('type') ?? '').toLowerCase()
        if (type === 'hidden') return undefined
        return ['button', 'submit', 'reset', 'image'].includes(type) ? 'button' : 'input'
      }
      case 'svg': {
        if (element.querySelectorAll(MARKS).length >= 8 && Math.max(width, height) > 64) return 'chart'
        return Math.max(width, height) <= 48 ? 'icon' : 'image'
      }
    }
    const decorated = boxed(style)
    if (tag === 'a' && decorated) return 'button'
    if (element.getAttribute('role') === 'button') return 'button'
    if (textBlock(element)) {
      const text = words(element.textContent)
      if (figures(text)) return 'figure'
      if (decorated && text.length <= 24 && style.display.startsWith('inline') && height <= 40) return 'badge'
      return textKind(tag)
    }
    if (element.children.length === 0 && words(element.textContent) === '') {
      if (!decorated) return undefined
      if (Math.min(width, height) <= 3) return 'divider'
      if (Math.max(width, height) >= 3 * Math.min(width, height)) return 'bar'
      return 'image'
    }
    if (BANDS.has(tag)) return 'section'
    return decorated ? 'panel' : undefined
  }
  const LEAVES = new Set<UnitKind>(['heading', 'paragraph', 'list-item', 'label', 'link', 'text', 'button', 'image', 'icon', 'input', 'badge', 'row', 'bar', 'meter', 'figure', 'divider'])
  const sectionName = (element: Element): string | undefined => {
    const id = element.id.replace(/[-_]+/gu, ' ').trim()
    const heading = element.querySelector('h1, h2, h3, h4, h5, h6')
    const name = words(element.getAttribute('aria-label') ?? '') || (id === '' ? '' : id.charAt(0).toUpperCase() + id.slice(1)) || words(heading?.textContent ?? '')
    return name === '' ? undefined : name.slice(0, 40)
  }
  const hash = (text: string): string => {
    let value = 0x811c9dc5
    for (let index = 0; index < text.length; index++) {
      value ^= text.charCodeAt(index)
      value = Math.imul(value, 0x01000193)
    }
    return (value >>> 0).toString(16).padStart(8, '0')
  }
  const round = (value: number): number => Math.round(value * 100) / 100

  const layout = (kind: UnitKind): boolean => kind === 'panel' || kind === 'section'
  const sameBox = (unit: BuildUnit, box: DOMRect): boolean => [
    unit.x - box.left - win.scrollX, unit.y - box.top - win.scrollY, unit.width - box.width, unit.height - box.height,
  ].every(delta => Math.abs(delta) <= 1)

  interface Found {
    readonly element: Element
    readonly unit: BuildUnit
    readonly parent: number
    readonly area: number
  }
  const scan = (): Found[] => {
    const found: Found[] = []
    const visit = (element: Element, path: string, parent: number, section: string | undefined, mode: 'page' | 'table' | 'svg'): void => {
      const tag = element.localName
      if (SKIP.has(tag)) return
      const style = win.getComputedStyle(element)
      if (style.display === 'none') return
      if (style.display === 'contents') { walk(element, path, parent, section, mode); return }
      const box = element.getBoundingClientRect()
      const named = SECTIONS.has(tag) ? sectionName(element) ?? section : section
      let kind: UnitKind | undefined
      if (mode === 'table') kind = tag === 'tr' ? 'row' : undefined
      else if (mode === 'svg') kind = tag === 'rect' ? 'bar' : undefined
      else kind = classify(element, style, box.width, box.height)
      const drawn = box.width > 0 && box.height > 0 && Math.max(box.width, box.height) >= init.minSize
      if (kind === undefined || !drawn) {
        if (mode !== 'svg' || tag === 'g') walk(element, path, parent, named, mode)
        return
      }
      const outer = parent < 0 ? undefined : found[parent]
      // A box drawn exactly over its parent's box adds nothing to draw.
      if (layout(kind) && outer !== undefined && layout(outer.unit.kind) && sameBox(outer.unit, box)) {
        walk(element, path, parent, named, mode)
        return
      }
      const leaf = LEAVES.has(kind)
      const text = leaf
        ? words(element.textContent).length
        : [...element.childNodes].reduce((sum, node) => sum + (node.nodeType === 3 ? words((node as Text).data).length : 0), 0)
      const attributes = [...element.attributes].filter(attribute => attribute.name !== MARK).map(attribute => `${attribute.name}=${attribute.value}`).sort().join('\n')
      const look = [style.color, style.backgroundColor, style.backgroundImage, style.borderTopColor, style.borderTopWidth, style.borderRadius, style.fontSize, style.fontWeight, style.boxShadow].join('|')
      // A band is named by itself; anything else by the section it is in.
      const unitSection = kind === 'section' ? sectionName(element) : named
      const unit: BuildUnit = {
        id: `${path}:${tag.toLowerCase().replace(/[^a-z0-9-]/gu, '-').slice(0, 64)}`, kind,
        x: round(box.left + win.scrollX), y: round(box.top + win.scrollY), width: round(box.width), height: round(box.height), text,
        digest: hash(`${tag}\n${attributes}\n${look}\n${leaf ? words(element.textContent) : ''}`),
        ...unitSection === undefined ? {} : { section: unitSection },
      }
      found.push({ element, unit, parent, area: box.width * box.height })
      const index = found.length - 1
      if (kind === 'table') walk(element, path, index, named, 'table')
      else if (kind === 'chart' && tag === 'svg') walk(element, path, index, named, 'svg')
      else if (!leaf && kind !== 'chart') walk(element, path, index, named, 'page')
    }
    const walk = (element: Element, path: string, parent: number, section: string | undefined, mode: 'page' | 'table' | 'svg'): void => {
      let index = 0
      for (const child of element.children) {
        visit(child, path === '' ? String(index) : `${path}.${String(index)}`, parent, section, mode)
        index += 1
      }
    }
    // The body is absent while the head parses.
    const body = doc.body as HTMLElement | null
    if (body !== null) walk(body, '', -1, undefined, 'page')
    return found
  }

  const mark = (element: Element, value: string | null): void => {
    if (value === null) {
      element.removeAttribute(MARK)
      marked.delete(element)
    } else {
      if (element.getAttribute(MARK) !== value) element.setAttribute(MARK, value)
      marked.add(element)
    }
  }
  const hideValue = (unit: BuildUnit): string => layout(unit.kind) ? 'box' : 'hidden'
  /** Which found units stay units: past the limit, the smallest merge into the nearest kept unit they are inside. */
  const keep = (found: readonly Found[]): boolean[] => {
    const kept = found.map(() => true)
    const excess = found.length - init.unitLimit
    if (excess > 0) {
      const order = found.map((_item, index) => index).sort((a, b) => (found[a] as Found).area - (found[b] as Found).area || b - a)
      for (const index of order.slice(0, excess)) kept[index] = false
    }
    return kept
  }
  const report = (): void => {
    adopt()
    const found = scan()
    const kept = keep(found)
    const nextCurrent = new Map<string, Element>()
    const nextMerged = new Map<string, Element[]>()
    const seen = new Set<Element>()
    const units: BuildUnit[] = []
    const nextReported = new Map<string, string>()
    const nextKinds = new Map<string, UnitKind>()
    found.forEach((item, index) => {
      if (!kept[index]) {
        let target = item.parent
        while (target >= 0 && !kept[target]) target = (found[target] as Found).parent
        if (target < 0) return
        const owner = (found[target] as Found).unit.id
        nextMerged.set(owner, [...nextMerged.get(owner) ?? [], item.element])
        seen.add(item.element)
        mark(item.element, revealed.has(owner) ? null : 'hidden')
        return
      }
      const { unit } = item
      nextCurrent.set(unit.id, item.element)
      seen.add(item.element)
      const fields = JSON.stringify(unit)
      nextReported.set(unit.id, fields)
      nextKinds.set(unit.id, unit.kind)
      if (reported.get(unit.id) !== fields) units.push(unit)
      mark(item.element, revealed.has(unit.id) ? null : hideValue(unit))
    })
    for (const element of [...marked]) if (!seen.has(element)) mark(element, null)
    const removed = [...reported.keys()].filter(id => !nextReported.has(id))
    current = nextCurrent
    merged = nextMerged
    reported = nextReported
    kinds = nextKinds
    paint()
    if (units.length > 0 || removed.length > 0) send({ type: 'units', units, removed })
  }

  // ---- Skeleton ----

  /** Units whose placeholder the parent asked for and that are not revealed yet. */
  const sketched = new Set<string>()
  const placeholders = new Map<string, HTMLElement>()
  /** Geometry each placeholder was last drawn with. */
  const drawnAt = new Map<string, string>()
  let layer: HTMLElement | undefined
  interface Bone {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly radius: number
  }
  const TEXT = new Set<UnitKind>(['heading', 'paragraph', 'list-item', 'label', 'link', 'text', 'figure'])
  const PILLS = new Set<UnitKind>(['button', 'badge'])
  const luminance = (color: string): number | undefined => {
    const match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/u.exec(color)
    if (match === null) return undefined
    const [red, green, blue] = [match[1], match[2], match[3]].map(Number) as [number, number, number]
    return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255
  }
  /** Whether the nearest background behind an element is dark. */
  const dark = (element: Element): boolean => {
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      const color = win.getComputedStyle(node).backgroundColor
      if (!clear(color)) return (luminance(color) ?? 1) < 0.45
    }
    return false
  }
  const bar = (left: number, top: number, width: number, height: number): Bone => {
    const thick = Math.max(4, Math.round(height * 0.62))
    return { x: left, y: top + (height - thick) / 2, width, height: thick, radius: Math.min(6, thick / 2) }
  }
  /** The shapes of a unit's placeholder, in page coordinates. */
  const bones = (kind: UnitKind, element: Element): Bone[] => {
    const box = element.getBoundingClientRect()
    if (TEXT.has(kind)) {
      const range = doc.createRange()
      range.selectNodeContents(element)
      const lines: { left: number; top: number; right: number; bottom: number }[] = []
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue
        const middle = (rect.top + rect.bottom) / 2
        const line = lines.find(known => middle >= known.top && middle <= known.bottom)
        if (line === undefined) lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
        else Object.assign(line, { left: Math.min(line.left, rect.left), right: Math.max(line.right, rect.right) })
      }
      if (lines.length === 0) lines.push({ left: box.left, top: box.top, right: box.right, bottom: box.bottom })
      lines.sort((a, b) => a.top - b.top)
      const widest = Math.max(...lines.map(line => line.right - line.left))
      return lines.map((line, index) => {
        const width = line.right - line.left
        const shown = lines.length > 1 && index === lines.length - 1 ? Math.min(width, widest * 0.66) : width
        return bar(line.left + win.scrollX, line.top + win.scrollY, shown, line.bottom - line.top)
      })
    }
    const x = box.left + win.scrollX
    const y = box.top + win.scrollY
    if (PILLS.has(kind)) return [{ x, y, width: box.width, height: box.height, radius: box.height / 2 }]
    if (kind === 'row') {
      const cells = [...element.children].map(cell => cell.getBoundingClientRect()).filter(cell => cell.width > 0 && cell.height > 0)
      if (cells.length === 0) return [bar(x, y, box.width, box.height)]
      return cells.map((cell) => {
        const tall = Math.min(cell.height, 20)
        const left = cell.left + Math.min(12, cell.width * 0.15) + win.scrollX
        return bar(left, cell.top + (cell.height - tall) / 2 + win.scrollY, cell.width * 0.6, tall)
      })
    }
    return [{ x, y, width: box.width, height: box.height, radius: Math.min(12, Math.min(box.width, box.height) / 2) }]
  }
  const drop = (id: string): void => {
    placeholders.get(id)?.remove()
    placeholders.delete(id)
    drawnAt.delete(id)
  }
  /** Draw every asked-for placeholder at its unit's place now. */
  const paint = (): void => {
    if (sketched.size === 0) return
    const owners = new Map<Element, string>()
    for (const [id, element] of current) owners.set(element, id)
    for (const id of sketched) {
      const element = current.get(id)
      const kind = kinds.get(id)
      let inside = false
      for (let node = element?.parentElement ?? null; node !== null && !inside; node = node.parentElement) {
        const owner = owners.get(node)
        inside = owner !== undefined && sketched.has(owner) && kinds.get(owner) !== 'table'
      }
      if (element === undefined || kind === undefined || kind === 'table' || inside) { drop(id); continue }
      const shapes = bones(kind, element).map(bone => [bone.x, bone.y, bone.width, bone.height, bone.radius].map(round))
      const tone = dark(element) ? 'dark' : 'light'
      const key = `${tone}|${shapes.join('|')}`
      if (drawnAt.get(id) === key) continue
      drawnAt.set(id, key)
      layer ??= doc.createElement('dsh-skeleton')
      layer.setAttribute(OWN, 'skeleton')
      if (layer.parentNode === null) doc.documentElement.append(layer)
      let node = placeholders.get(id)
      if (node === undefined) {
        node = doc.createElement('dsh-placeholder')
        placeholders.set(id, node)
        layer.append(node)
      }
      node.setAttribute('data-tone', tone)
      while (node.children.length > shapes.length) (node.lastElementChild as Element).remove()
      while (node.children.length < shapes.length) node.append(doc.createElement('dsh-bone'))
      shapes.forEach(([x, y, width, height, radius], index) => {
        const bone = node.children[index] as HTMLElement
        bone.style.cssText = `left:${String(x)}px;top:${String(y)}px;width:${String(width)}px;height:${String(height)}px;border-radius:${String(radius)}px`
      })
    }
  }
  /** Fade a revealed unit's placeholder out over its wipe. */
  const unsketch = (id: string, ms: number): void => {
    sketched.delete(id)
    const node = placeholders.get(id)
    if (node === undefined || ms <= 0) { drop(id); return }
    placeholders.delete(id)
    drawnAt.delete(id)
    node.style.setProperty('transition', `opacity ${String(ms)}ms ease-out`, 'important')
    node.style.setProperty('opacity', '0', 'important')
    win.setTimeout(() => { node.remove() }, ms)
  }

  let timer: number | undefined
  let frame = 0
  /** Scan after a delay, once for every change within it. */
  const schedule = (delay: number): void => {
    if (ended || timer !== undefined) return
    timer = win.setTimeout(() => {
      timer = undefined
      frame = win.requestAnimationFrame(report)
    }, delay)
  }
  const resized = new win.ResizeObserver(() => { schedule(50) })
  // The placeholders' own changes are no change of the page.
  const changed = new win.MutationObserver((records) => {
    if (records.some(record => layer?.contains(record.target) !== true)) schedule(120)
  })
  if (!scanning) {
    resized.observe(doc.documentElement)
    if (init.mode === 'page') {
      changed.observe(doc.documentElement, { subtree: true, childList: true, characterData: true })
      win.addEventListener('load', () => { schedule(0) })
    }
    // Text reflows once web fonts load.
    void (doc.fonts as FontFaceSet | undefined)?.ready.then(() => { schedule(0) })
  }

  const wipe = (element: Element, ms: number): void => {
    if (ms <= 0 || typeof element.animate !== 'function') return
    const frames: Keyframe[] = []
    for (let step = 0; step <= 8; step++) {
      const at = step / 8
      const shown = 1 - (1 - at) ** 3
      frames.push({ offset: at, clipPath: `inset(0 ${String(round((1 - shown) * 100))}% 0 0)`, opacity: Math.min(1, shown * 2.5) })
    }
    element.animate(frames, { duration: ms, easing: 'linear' })
  }
  const end = (): void => {
    ended = true
    win.clearTimeout(timer)
    win.cancelAnimationFrame(frame)
    resized.disconnect()
    changed.disconnect()
    doc.documentElement.removeAttribute('data-dsh-hold')
    for (const element of [...marked]) mark(element, null)
    sketched.clear()
    layer?.remove()
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(adopted => adopted !== sheet)
  }

  return {
    receive: (message) => {
      // Any build answers a scan, so a replayed page can be compared again by the next edit.
      if (message.type === 'build-scan') {
        const found = scan()
        const kept = keep(found)
        send({ type: 'scanned', id: message.id, units: found.flatMap((item, index) => kept[index] ? [item.unit] : []) })
        return
      }
      if (scanning) return
      switch (message.type) {
        case 'draft':
          if (init.mode !== 'draft' || ended) return
          // A message can arrive while the frame's own document still parses; the newest one applies once it is parsed.
          if (doc.readyState === 'loading') {
            if (waiting === undefined) doc.addEventListener('DOMContentLoaded', () => { if (waiting !== undefined) applyDraft(waiting) })
            waiting = message
            return
          }
          applyDraft(message)
          return
        case 'build-skeleton':
          if (ended) return
          for (const id of message.units.filter(unit => !revealed.has(unit))) sketched.add(id)
          paint()
          return
        case 'build-reveal':
          doc.documentElement.removeAttribute('data-dsh-hold')
          for (const { id, ms } of message.units) {
            revealed.add(id)
            unsketch(id, ms)
            const element = current.get(id)
            for (const inner of merged.get(id) ?? []) mark(inner, null)
            if (element === undefined) continue
            mark(element, null)
            wipe(element, ms)
          }
          return
        case 'build-end':
          end()
          return
      }
    },
  }
}
