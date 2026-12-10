/**
 * Builds the self-contained document one board renders in its sandboxed frame, a standalone copy for download, and the
 * script-free preview of a page still being written. The frame has an opaque origin, so relative references cannot
 * load: scripts and stylesheets the entry names are inlined, a module's relative imports become `data:` module URLs,
 * relative SVG images become `data:` URLs that carry the bundled fonts they name, and every other file stays reachable
 * through the runtime's `fetch`. Bundled libraries the board uses enter as an import map of `data:` module URLs and as
 * inlined classic scripts, and bundled fonts the board names as a stylesheet of `@font-face` rules with `data:` font
 * URLs ahead of the page's own styles, so they load without the network. The content security policy and the runtime
 * precede any artifact content in the head, so the policy governs every artifact script and no artifact script runs
 * before the storage replacements are installed. Framed and previewed documents carry the application theme as
 * `data-theme` on their root element; a standalone copy carries none. A framed document can carry a published page's
 * build, and a draft document is an empty page with a draft build whose policy runs only scripts with its script nonce.
 */
import type { BoardKind } from '@deepseek-ai/dsh-artifacts/types'
import { artifactBuildRuntime, type FrameBuildInit } from './build.ts'
import { fontStylesheet, svgWithFonts, type FrameFontStyles } from './fonts.ts'
import type { FrameLibraryBundle } from './libraries.ts'
import { artifactFrameRuntime, type FrameRuntimeInit, type FrameTheme } from './runtime.ts'
import { rewriteViewportUnits, type FrameViewport } from './viewport.ts'

/**
 * Policy of every artifact frame: inline and same-document code may run, nothing may reach the network, and the
 * document cannot submit forms, embed frames, or change its base URL.
 */
export const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
  "style-src 'unsafe-inline' blob: data:",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
].join('; ')

/** What the frame renders and the values its runtime starts from. */
export interface FrameDocumentInput {
  readonly kind: Exclude<BoardKind, 'markdown'>
  readonly entry: string
  /** Text of the version's files by relative path, with JSX and TSX modules already compiled. */
  readonly files: ReadonlyMap<string, string>
  /** Library code the board uses; absent or empty for a board that uses none. */
  readonly libraries?: FrameLibraryBundle | undefined
  /** `@font-face` stylesheets of the bundled fonts the board names; absent or empty for a board that names none. */
  readonly fonts?: FrameFontStyles | undefined
  readonly storage: Readonly<Record<string, string>>
  readonly nonce: string
  /** Application theme when the frame is built; later changes reach the runtime over the channel. */
  readonly theme: FrameTheme
  /**
   * Viewport size the page is laid out for however tall its frame grows, or null for a page that follows its frame;
   * later changes reach the runtime over the channel.
   */
  readonly viewport: FrameViewport | null
  /**
   * Mode, unit limit, minimum unit size, and hold of a published page's build (see `build.ts`): `page` for a page being
   * replayed, `scan` for a page that answers scans; absent for a page that takes no part in a build.
   */
  readonly build?: Pick<FrameBuildInit, 'unitLimit' | 'minSize' | 'hold'> & { readonly mode: 'page' | 'scan' } | undefined
}

/** A board's files without the frame runtime, for a standalone download. */
export type StandaloneDocumentInput = Pick<FrameDocumentInput, 'kind' | 'entry' | 'files' | 'libraries' | 'fonts'>

/** A page still being written, the application theme its preview shows, and the bundled fonts it names. */
export type PreviewDocumentInput = Pick<FrameDocumentInput, 'entry' | 'files' | 'theme' | 'fonts'>

/** The built document and the references it could not resolve. */
export interface FrameDocument {
  readonly html: string
  /** Relative script, stylesheet, or image references the version has no file for. */
  readonly missing: readonly string[]
}

/**
 * Build one board's frame document.
 * @param input - board kind and entry, the version's files, page storage, the port nonce, the application theme, and the
 *   board viewport.
 * @returns the HTML and the unresolved references.
 */
export function buildFrameDocument(input: FrameDocumentInput): FrameDocument {
  const { doc, missing } = assemble(input)
  doc.documentElement.setAttribute('data-theme', input.theme)
  const init: FrameRuntimeInit = {
    nonce: input.nonce, storage: input.storage, files: Object.fromEntries(input.files), entry: input.entry, viewport: input.viewport,
    ...input.build === undefined ? {} : { build: { entry: input.entry, scriptNonce: '', ...input.build } },
  }
  doc.head.prepend(...policyMetas(doc, FRAME_CSP), runtimeScript(doc, init))
  return finish(doc, missing)
}

/** The runtime's script element, which removes itself once it ran. */
function runtimeScript(doc: Document, init: FrameRuntimeInit): HTMLScriptElement {
  const runtime = doc.createElement('script')
  const build = init.build === undefined ? 'undefined' : artifactBuildRuntime.toString()
  // JSON.parse keeps keys such as `__proto__` as data, which an object literal would treat as the prototype.
  runtime.textContent = `(${artifactFrameRuntime.toString()})(JSON.parse(${scriptJson(JSON.stringify(init))}),window,${rewriteViewportUnits.toString()},${build});document.currentScript.remove();`
  return runtime
}

/** The network-off policy and the no-referrer policy, which precede everything else in a sandboxed document's head. */
function policyMetas(doc: Document, csp: string): [HTMLMetaElement, HTMLMetaElement] {
  const policy = doc.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', csp)
  const referrer = doc.createElement('meta')
  referrer.setAttribute('name', 'referrer')
  referrer.setAttribute('content', 'no-referrer')
  return [policy, referrer]
}

/**
 * Policy of a draft frame: {@link FRAME_CSP}, except that only scripts carrying the frame's script nonce run, which are
 * the runtime and the bundled library scripts the parent sends; no page script, event handler attribute, or
 * `javascript:` URL can run even if one passed the runtime's sanitizing.
 * @param scriptNonce - the frame's script nonce.
 * @returns the policy.
 */
export function draftFrameCsp(scriptNonce: string): string {
  return FRAME_CSP.replace("script-src 'unsafe-inline' 'unsafe-eval' blob: data:", `script-src 'nonce-${scriptNonce}'`)
}

/** What a draft frame starts from; its page arrives later over the channel. */
export interface DraftDocumentInput {
  /** Path of the page being written, against which its linked stylesheets resolve. */
  readonly entry: string
  readonly nonce: string
  /** Random token the frame's own scripts carry; distinct from `nonce`, which binds the channel. */
  readonly scriptNonce: string
  readonly theme: FrameTheme
  readonly viewport: FrameViewport | null
  /** Unit limit and minimum unit size of the frame's build. */
  readonly build: Pick<FrameBuildInit, 'unitLimit' | 'minSize'>
}

/**
 * Build the empty document of a draft board: the runtime with a draft-mode build, under {@link draftFrameCsp}. The page
 * arrives later as `draft` messages, which the runtime sanitizes and merges (see `build.ts`). Every head element the
 * document starts with is marked `data-dsh-frame`, so merging the page leaves it alone.
 * @param input - entry, nonces, theme, viewport, and build limits.
 * @returns the HTML.
 */
export function buildDraftDocument(input: DraftDocumentInput): string {
  const doc = new DOMParser().parseFromString('<!doctype html><html><head></head><body></body></html>', 'text/html')
  doc.documentElement.setAttribute('data-theme', input.theme)
  const init: FrameRuntimeInit = {
    nonce: input.nonce, storage: {}, files: {}, entry: input.entry, viewport: input.viewport,
    build: { mode: 'draft', hold: false, entry: input.entry, scriptNonce: input.scriptNonce, ...input.build },
  }
  const runtime = runtimeScript(doc, init)
  runtime.setAttribute('nonce', input.scriptNonce)
  doc.head.prepend(...policyMetas(doc, draftFrameCsp(input.scriptNonce)), runtime)
  const html = finish(doc, []).html
  // The runtime is gone once it ran; the other head elements stay through every merge.
  const marked = new DOMParser().parseFromString(html, 'text/html')
  for (const element of marked.head.children) if (element.localName !== 'script') element.setAttribute('data-dsh-frame', '')
  return `<!doctype html>${marked.documentElement.outerHTML}`
}

/**
 * Build one board as a single HTML file that opens on its own, without the sandbox policy or the runtime, so its
 * storage is the browser's own.
 * @param input - board kind and entry, and the version's files.
 * @returns the HTML and the unresolved references.
 */
export function buildStandaloneDocument(input: StandaloneDocumentInput): FrameDocument {
  const { doc, missing } = assemble(input)
  return finish(doc, missing)
}

/**
 * Build a static preview of a page that is still being written: its stylesheets, SVG images, and bundled fonts inlined,
 * every script and remaining link removed, and the network-off policy first in the head. The preview frame also runs
 * no scripts; removing them keeps partial script text out of the document.
 * @param input - the page's entry, the files written so far, where the entry may end anywhere, the application theme,
 *   and the stylesheets of the bundled fonts the files name.
 * @returns the HTML.
 */
export function buildPreviewDocument(input: PreviewDocumentInput): string {
  const { doc } = assemble({ entry: input.entry, files: input.files, fonts: input.fonts, kind: 'html' })
  doc.documentElement.setAttribute('data-theme', input.theme)
  // Links left after stylesheet inlining can only name other origins; a DNS prefetch hint escapes the frame policy.
  for (const element of doc.querySelectorAll('script, link')) element.remove()
  doc.head.prepend(...policyMetas(doc, FRAME_CSP))
  return finish(doc, []).html
}

function assemble(input: StandaloneDocumentInput): { doc: Document; missing: string[] } {
  const text = input.files.get(input.entry)
  if (text === undefined) throw new Error(`artifacts: the version has no entry file ${input.entry}`)
  const parser = new DOMParser()
  const parsed = input.kind === 'svg'
    ? parser.parseFromString('<!doctype html><html><head></head><body></body></html>', 'text/html')
    : parser.parseFromString(text, 'text/html')
  // Chromium returns a document without a root element for a text that ends partway through `<!DOCTYPE`, as a
  // streamed entry does; such a text has no content to show. A document's first element child is its root element,
  // which the DOM typings of `documentElement` declare always present.
  const doc = parsed.firstElementChild === null ? parser.parseFromString('', 'text/html') : parsed
  const missing: string[] = []
  if (input.kind === 'svg') {
    doc.body.setAttribute('style', 'margin:0;min-height:100vh;display:grid;place-items:center;background:transparent')
    doc.body.innerHTML = text
  } else {
    inlineReferences(doc, input, missing)
    addImportMap(doc, input.libraries?.modules ?? {})
  }
  const css = fontStylesheet(input.fonts ?? {})
  if (css !== '') {
    const fonts = doc.createElement('style')
    fonts.textContent = css.replace(/<\/style/giu, '<\\/style')
    doc.head.prepend(fonts)
  }
  for (const base of doc.querySelectorAll('base')) base.remove()
  // A refresh navigates the frame, and the frame policy cannot stop a navigation from reaching its address.
  for (const meta of doc.querySelectorAll<HTMLMetaElement>('meta[http-equiv]')) {
    if (meta.httpEquiv.trim().toLowerCase() === 'refresh') meta.remove()
  }
  return { doc, missing }
}

function finish(doc: Document, missing: readonly string[]): FrameDocument {
  // The document is always encoded as UTF-8, and browsers look for the encoding only in the first 1024 bytes, which
  // inlined code would otherwise fill; a page's own declaration may name another encoding or sit past that point.
  for (const declared of doc.querySelectorAll('meta[charset]')) declared.remove()
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  doc.head.prepend(charset)
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, missing: [...new Set(missing)] }
}

/** Static `import`/`export ... from` and dynamic `import()` specifiers written as string literals. */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\2/gu

/**
 * Resolve a reference against a file path. A `%` that begins no valid escape stays in the path literally.
 * @param reference - a reference written in the file, such as a `src` or an import specifier.
 * @param from - path of the file that contains the reference.
 * @returns the referenced path, or undefined for an absolute URL, a fragment, or a reference or path that is not a
 * valid URL.
 */
export function resolvePath(reference: string, from: string): string | undefined {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(reference)) return undefined
  const root = 'https://artifact.invalid/'
  if (!URL.canParse(from, root)) return undefined
  const base = new URL(from, root)
  if (!URL.canParse(reference, base)) return undefined
  const path = new URL(reference, base).pathname.slice(1)
  try {
    return decodeURIComponent(path)
  } catch {
    // decodeURIComponent throws only URIError, for a `%` that begins no valid UTF-8 escape.
    return path
  }
}

/** Percent-encode text for a `data:` URL; a lone surrogate, such as one cut off by streaming, becomes U+FFFD. */
function dataText(text: string): string {
  return encodeURIComponent(text.toWellFormed())
}

/**
 * Rewrites module sources so each relative import names a `data:` module holding the imported file, itself rewritten.
 * A file is encoded once per document; an import cycle cannot be expressed this way and is reported as missing.
 */
class ModuleGraph {
  private readonly urls = new Map<string, string>()
  private readonly active = new Set<string>()

  constructor(private readonly files: ReadonlyMap<string, string>, private readonly missing: string[]) {}

  /**
   * Rewrite one module's relative imports.
   * @param source - module text.
   * @param from - path the specifiers are relative to.
   * @returns the rewritten text.
   */
  rewrite(source: string, from: string): string {
    return source.replace(SPECIFIER, (whole, lead: string, quote: string, specifier: string) => {
      if (!/^\.{0,2}\//u.test(specifier)) return whole
      const path = resolvePath(specifier, from)
      const url = path === undefined ? undefined : this.url(path)
      return url === undefined ? whole : `${lead}${quote}${url}${quote}`
    })
  }

  private url(path: string): string | undefined {
    const known = this.urls.get(path)
    if (known !== undefined) return known
    const source = this.files.get(path)
    if (source === undefined || this.active.has(path)) {
      this.missing.push(source === undefined ? path : `${path} (circular import)`)
      return undefined
    }
    this.active.add(path)
    // dataText keeps quotes, which would end the string literal the URL is written into.
    const url = `data:text/javascript;charset=utf-8,${dataText(this.rewrite(source, path)).replace(/'/gu, '%27')}`
    this.active.delete(path)
    this.urls.set(path, url)
    return url
  }
}

function inlineReferences(doc: Document, input: StandaloneDocumentInput, missing: string[]): void {
  const resolve = (reference: string): string | undefined => resolvePath(reference, input.entry)
  const modules = new ModuleGraph(input.files, missing)
  for (const script of doc.querySelectorAll('script')) {
    const module = script.type.trim().toLowerCase() === 'module'
    const reference = script.getAttribute('src')
    let path = input.entry
    let source = script.text
    const library = module || reference === null ? undefined : libraryScript(input.libraries, reference.trim())
    if (library !== undefined) {
      script.removeAttribute('src')
      script.text = library.replace(/<\/script/giu, '<\\/script')
      continue
    }
    if (reference !== null) {
      const resolved = resolve(reference)
      if (resolved === undefined) continue
      const file = input.files.get(resolved)
      if (file === undefined) { missing.push(resolved); continue }
      path = resolved
      source = file
      script.removeAttribute('src')
    } else if (!module) {
      continue
    }
    script.text = (module ? modules.rewrite(source, path) : source).replace(/<\/script/giu, '<\\/script')
  }
  for (const link of doc.querySelectorAll('link[rel~="stylesheet" i]')) {
    const reference = link.getAttribute('href')
    const path = reference === null ? undefined : resolve(reference)
    if (path === undefined) continue
    const source = input.files.get(path)
    if (source === undefined) { missing.push(path); continue }
    const style = doc.createElement('style')
    style.textContent = source.replace(/<\/style/giu, '<\\/style')
    link.replaceWith(style)
  }
  for (const element of doc.querySelectorAll('img, source, image')) {
    const attribute = element.localName === 'image' ? 'href' : 'src'
    const reference = element.getAttribute(attribute)
    const path = reference === null ? undefined : resolve(reference)
    if (path === undefined) continue
    const source = input.files.get(path)
    if (source === undefined) { missing.push(path); continue }
    if (/\.svg$/iu.test(path)) element.setAttribute(attribute, `data:image/svg+xml;charset=utf-8,${dataText(svgWithFonts(source, input.fonts ?? {}))}`)
  }
}

/** Text of the bundled classic script a page names by `src`. */
function libraryScript(libraries: FrameLibraryBundle | undefined, name: string): string | undefined {
  return libraries !== undefined && Object.hasOwn(libraries.scripts, name) ? libraries.scripts[name] : undefined
}

/** Map each library specifier to a `data:` module ahead of every script, so bare imports resolve offline. */
function addImportMap(doc: Document, modules: Readonly<Record<string, string>>): void {
  const entries = Object.entries(modules)
  if (entries.length === 0) return
  const map = doc.createElement('script')
  map.type = 'importmap'
  map.textContent = scriptJson({ imports: Object.fromEntries(entries.map(([specifier, text]) => [specifier, moduleUrl(text)])) })
  doc.head.prepend(map)
}

/** A `data:` URL of a module's UTF-8 text, base64 encoded, which keeps large library code smaller than percent encoding. */
function moduleUrl(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  // Spreading a large array into one call exceeds the engine's argument limit.
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return `data:text/javascript;base64,${btoa(binary)}`
}

/** JSON that cannot close the script element or start an HTML comment inside it. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c').replace(/\u2028/gu, '\\u2028').replace(/\u2029/gu, '\\u2029')
}
