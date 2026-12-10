/**
 * Prepares a board's files for its frame document. Starting from the module and classic scripts of the board's HTML
 * entry, it reads each module's imports with a lexer, follows relative imports, compiles each `.jsx` and `.tsx` module
 * it reaches, and collects the bundled libraries the modules import and the classic scripts name, and the bundled
 * fonts named by the files the board reaches: its entry, the stylesheets it links, its scripts and the modules they
 * import, and the SVG images it shows. The lexer, the compiler, each library, and each font are separate Client chunks,
 * loaded only for a board that needs them, so a board without module scripts that names no library and no font is
 * prepared synchronously.
 */
import { resolvePath, type StandaloneDocumentInput } from './document.ts'
import { FRAME_FONTS, fontsOfFiles, type FrameFontName, type FrameFontStyles } from './fonts.ts'
import type { JsxResult } from './jsx.ts'
import { FRAME_LIBRARIES, libraryOfImport, libraryOfScript, type FrameLibraryBundle, type FrameLibraryName } from './libraries.ts'

/** One problem found while preparing a board's files. */
export type SourceProblem =
  /** A JSX or TSX module that does not compile; the line and column are 1-based. */
  | { readonly kind: 'syntax'; readonly path: string; readonly line: number; readonly column: number; readonly message: string }
  /** A bare import specifier no bundled library provides. */
  | { readonly kind: 'unsupported'; readonly path: string; readonly specifier: string }

/** A board's files ready for its frame document. */
export interface FrameSources {
  /** The version's files, with each JSX and TSX module the board reaches compiled to JavaScript. */
  readonly files: ReadonlyMap<string, string>
  /** Code of the libraries the board uses. */
  readonly libraries: FrameLibraryBundle
  /** `@font-face` stylesheets of the bundled fonts the board's files name, each with its license notice. */
  readonly fonts: FrameFontStyles
  readonly problems: readonly SourceProblem[]
}

/** Compile one JSX or TSX module. */
export type CompileJsx = (path: string, text: string) => JsxResult

/** Read the import specifiers of one JavaScript module, each once; none when the module cannot be read. */
export type ReadImports = (text: string) => string[]

/** Where the import lexer, the compiler, the library code, and the font stylesheets come from. */
export interface SourceLoaders {
  readonly lexer: () => Promise<ReadImports>
  readonly compiler: () => Promise<CompileJsx>
  readonly library: (name: FrameLibraryName) => Promise<FrameLibraryBundle>
  readonly font: (name: FrameFontName) => Promise<string>
}

/** The Client chunks of the import lexer, the compiler, the libraries, and the fonts. */
const chunkLoaders: SourceLoaders = {
  lexer: async () => (await import('./imports.ts')).moduleSpecifiers,
  compiler: async () => (await import('./jsx.ts')).compileJsx,
  library: async name => await FRAME_LIBRARIES[name].load(),
  font: async name => await FRAME_FONTS[name].load(),
}

/** Whether a path names a module this step compiles. */
const JSX_FILE = /\.[jt]sx$/iu

/** What one pass over the board found, with the code it still has to load. */
interface Pass {
  readonly sources: FrameSources
  readonly needsLexer: boolean
  readonly needsCompiler: boolean
  readonly needsLibraries: ReadonlySet<FrameLibraryName>
  readonly needsFonts: ReadonlySet<FrameFontName>
}

/** Code loaded for earlier passes. */
interface Loaded {
  readImports: ReadImports | undefined
  compile: CompileJsx | undefined
  readonly libraries: Map<FrameLibraryName, FrameLibraryBundle>
  readonly fonts: Map<FrameFontName, string>
}

/** Whether a pass found nothing left to load. */
function complete(pass: Pass): boolean {
  return !pass.needsLexer && !pass.needsCompiler && pass.needsLibraries.size === 0 && pass.needsFonts.size === 0
}

/**
 * Prepare one board's files.
 * @param input - board kind and entry, and the version's files.
 * @param loaders - where the lexer, compiler, library code, and font stylesheets come from; the Client chunks unless a
 *   caller supplies others.
 * @returns the prepared files, synchronously when the board has no module script and names no library and no font,
 *   otherwise once the needed code and fonts are loaded; the promise rejects when a chunk fails to load.
 */
export function prepareFrameSources(
  input: StandaloneDocumentInput,
  loaders: SourceLoaders = chunkLoaders,
): FrameSources | Promise<FrameSources> {
  const loaded: Loaded = { readImports: undefined, compile: undefined, libraries: new Map(), fonts: new Map() }
  const first = scan(input, loaded)
  if (complete(first)) return first.sources
  return (async () => {
    // Each pass reaches further: the lexer reveals imports, compiled modules import more, such as React's runtime, so
    // passes repeat until nothing is missing.
    for (let pass = first; ; pass = scan(input, loaded)) {
      if (complete(pass)) return pass.sources
      const [readImports, compile, libraries, fonts] = await Promise.all([
        pass.needsLexer ? loaders.lexer() : loaded.readImports,
        pass.needsCompiler ? loaders.compiler() : loaded.compile,
        Promise.all([...pass.needsLibraries].map(async name => [name, await loaders.library(name)] as const)),
        Promise.all([...pass.needsFonts].map(async name => [name, await loaders.font(name)] as const)),
      ])
      loaded.readImports = readImports
      loaded.compile = compile
      for (const [name, bundle] of libraries) loaded.libraries.set(name, bundle)
      for (const [name, styles] of fonts) loaded.fonts.set(name, styles)
    }
  })()
}

function scan(input: StandaloneDocumentInput, loaded: Loaded): Pass {
  const files = new Map(input.files)
  const problems: SourceProblem[] = []
  const used = new Set<FrameLibraryName>()
  let needsLexer = false
  let needsCompiler = false
  const visited = new Set<string>()
  // Files whose text can name a font: the entry, then each file the entry loads.
  const reached = new Set([input.entry])
  const visit = (path: string): void => {
    const text = input.files.get(path)
    if (visited.has(path) || text === undefined) return
    visited.add(path)
    reached.add(path)
    let code = text
    if (JSX_FILE.test(path)) {
      // The lexer reads JavaScript, so a JSX module's imports are known once it compiles. A module that does not
      // compile is read as written, which yields its imports when the lexer can read it, or none.
      const result = loaded.compile?.(path, text)
      if (result === undefined) { needsCompiler = true; return }
      if (result.ok) files.set(path, code = result.code)
      else problems.push({ kind: 'syntax', path, line: result.line, column: result.column, message: result.message })
    }
    follow(code, path)
  }
  const follow = (code: string, from: string): void => {
    if (loaded.readImports === undefined) { needsLexer = true; return }
    for (const specifier of loaded.readImports(code)) {
      // Absolute URLs stay as written; the frame policy blocks the network ones.
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(specifier)) continue
      const relative = /^\.{0,2}\//u.test(specifier) ? resolvePath(specifier, from) : undefined
      if (relative !== undefined) { visit(relative); continue }
      const library = libraryOfImport(specifier)
      if (library === undefined) problems.push({ kind: 'unsupported', path: from, specifier })
      else used.add(library)
    }
  }
  const entry = input.kind === 'html' ? input.files.get(input.entry) : undefined
  const doc = new DOMParser().parseFromString(entry ?? '', 'text/html')
  const reach = (reference: string | null): void => {
    const path = reference === null ? undefined : resolvePath(reference, input.entry)
    if (path !== undefined) reached.add(path)
  }
  for (const script of doc.querySelectorAll('script')) {
    const module = script.type.trim().toLowerCase() === 'module'
    const src = script.getAttribute('src')
    if (!module) {
      const library = src === null ? undefined : libraryOfScript(src.trim())
      if (library !== undefined) used.add(library)
      else if (src !== null) reach(src)
    } else if (src === null) {
      follow(script.text, input.entry)
    } else {
      const path = resolvePath(src, input.entry)
      if (path !== undefined) visit(path)
    }
  }
  for (const link of doc.querySelectorAll('link[rel~="stylesheet" i]')) reach(link.getAttribute('href'))
  for (const image of doc.querySelectorAll('img, source, image')) reach(image.getAttribute(image.localName === 'image' ? 'href' : 'src'))
  const bundles = [...used].flatMap(name => loaded.libraries.get(name) ?? [])
  const fonts = fontsOfFiles(new Map([...reached].flatMap((path) => {
    const text = input.files.get(path)
    return text === undefined ? [] : [[path, text] as const]
  })))
  return {
    sources: {
      files,
      problems,
      libraries: {
        modules: Object.fromEntries(bundles.flatMap(bundle => Object.entries(bundle.modules))),
        scripts: Object.fromEntries(bundles.flatMap(bundle => Object.entries(bundle.scripts))),
      },
      fonts: Object.fromEntries(fonts.flatMap((name) => {
        const styles = loaded.fonts.get(name)
        return styles === undefined ? [] : [[name, styles] as const]
      })),
    },
    needsLexer,
    needsCompiler,
    needsLibraries: new Set([...used].filter(name => !loaded.libraries.has(name))),
    needsFonts: new Set(fonts.filter(name => !loaded.fonts.has(name))),
  }
}

/**
 * Errors browsers raise for a bare import specifier the import map does not map, as Chromium, Firefox, and WebKit word
 * them; the first group is the specifier.
 */
const UNRESOLVED_SPECIFIER: readonly RegExp[] = [
  /Failed to resolve module specifier ["']([^"']+)["']/u,
  /The specifier [“"]([^”"]+)[”"] was a bare specifier/u,
  /Module name, '([^']+)' does not resolve to a valid URL/u,
]

/**
 * The specifier a browser's module resolution error names, so a page error that repeats an `unsupported` problem can
 * be recognized.
 * @param message - error message a page reported.
 * @returns the unresolved specifier, or undefined for any other message.
 */
export function unresolvedSpecifier(message: string): string | undefined {
  for (const pattern of UNRESOLVED_SPECIFIER) {
    const specifier = pattern.exec(message)?.[1]
    if (specifier !== undefined) return specifier
  }
  return undefined
}
