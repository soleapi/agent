/**
 * Prepares a board's files for its frame document. Starting from the module and classic scripts of the board's HTML
 * entry, it follows relative imports, compiles each `.jsx` and `.tsx` module it reaches, and collects the bundled
 * libraries the modules import and the classic scripts name. The compiler and each library are separate Client chunks,
 * loaded only for a board that needs them, so a board that needs neither is prepared synchronously.
 */
import { resolvePath, type StandaloneDocumentInput } from './document.ts'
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
  readonly problems: readonly SourceProblem[]
}

/** Compile one JSX or TSX module. */
export type CompileJsx = (path: string, text: string) => JsxResult

/** Where the compiler and the library code come from. */
export interface SourceLoaders {
  readonly compiler: () => Promise<CompileJsx>
  readonly library: (name: FrameLibraryName) => Promise<FrameLibraryBundle>
}

/** The Client chunks of the compiler and the libraries. */
const chunkLoaders: SourceLoaders = {
  compiler: async () => (await import('./jsx.ts')).compileJsx,
  library: async name => await FRAME_LIBRARIES[name].load(),
}

/** Whether a path names a module this step compiles. */
const JSX_FILE = /\.[jt]sx$/iu

/**
 * Specifiers of a module's static imports and re-exports, side-effect imports, and dynamic imports written as string
 * literals. A static import counts only at the start of a statement, so prose such as `"from 'x'"` inside a string
 * is not taken for one.
 */
const IMPORTS = [
  /(?:^|[;}\n])\s*(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])([^'"\n]+)\1/gu,
  /(?:^|[;}\n])\s*import\s*(['"])([^'"\n]+)\1/gu,
  /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/gu,
]

/**
 * Import specifiers a module names.
 * @param text - module text.
 * @returns the specifiers, each once.
 */
export function moduleSpecifiers(text: string): string[] {
  // Group 2, the specifier, takes part in every match of every pattern.
  return [...new Set(IMPORTS.flatMap(pattern => [...text.matchAll(pattern)].map(match => String(match[2]))))]
}

/** What one pass over the board found, with the code it still has to load. */
interface Pass {
  readonly sources: FrameSources
  readonly needsCompiler: boolean
  readonly needsLibraries: ReadonlySet<FrameLibraryName>
}

/** Code loaded for earlier passes. */
interface Loaded {
  compile: CompileJsx | undefined
  readonly libraries: Map<FrameLibraryName, FrameLibraryBundle>
}

/**
 * Prepare one board's files.
 * @param input - board kind and entry, and the version's files.
 * @param loaders - where the compiler and library code come from; the Client chunks unless a caller supplies others.
 * @returns the prepared files, synchronously when the board needs no compiler and no library, otherwise once the
 *   needed code is loaded; the promise rejects when a chunk fails to load.
 */
export function prepareFrameSources(
  input: StandaloneDocumentInput,
  loaders: SourceLoaders = chunkLoaders,
): FrameSources | Promise<FrameSources> {
  const loaded: Loaded = { compile: undefined, libraries: new Map() }
  const first = scan(input, loaded)
  if (!first.needsCompiler && first.needsLibraries.size === 0) return first.sources
  return (async () => {
    // Compiled modules can import more libraries, such as React's runtime, so passes repeat until nothing is missing.
    for (let pass = first; ; pass = scan(input, loaded)) {
      if (!pass.needsCompiler && pass.needsLibraries.size === 0) return pass.sources
      const [compile, libraries] = await Promise.all([
        pass.needsCompiler ? loaders.compiler() : loaded.compile,
        Promise.all([...pass.needsLibraries].map(async name => [name, await loaders.library(name)] as const)),
      ])
      loaded.compile = compile
      for (const [name, bundle] of libraries) loaded.libraries.set(name, bundle)
    }
  })()
}

function scan(input: StandaloneDocumentInput, loaded: Loaded): Pass {
  const files = new Map(input.files)
  const problems: SourceProblem[] = []
  const used = new Set<FrameLibraryName>()
  let needsCompiler = false
  const visited = new Set<string>()
  const visit = (path: string): void => {
    const text = input.files.get(path)
    if (visited.has(path) || text === undefined) return
    visited.add(path)
    let code = text
    if (JSX_FILE.test(path)) {
      // Before the compiler loads, the uncompiled text still names the module's imports.
      const result = loaded.compile?.(path, text)
      if (result === undefined) needsCompiler = true
      else if (result.ok) files.set(path, code = result.code)
      else problems.push({ kind: 'syntax', path, line: result.line, column: result.column, message: result.message })
    }
    follow(code, path)
  }
  const follow = (code: string, from: string): void => {
    for (const specifier of moduleSpecifiers(code)) {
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
  for (const script of doc.querySelectorAll('script')) {
    const module = script.type.trim().toLowerCase() === 'module'
    const src = script.getAttribute('src')
    if (!module) {
      const library = src === null ? undefined : libraryOfScript(src.trim())
      if (library !== undefined) used.add(library)
    } else if (src === null) {
      follow(script.text, input.entry)
    } else {
      const path = resolvePath(src, input.entry)
      if (path !== undefined) visit(path)
    }
  }
  const bundles = [...used].flatMap(name => loaded.libraries.get(name) ?? [])
  return {
    sources: {
      files,
      problems,
      libraries: {
        modules: Object.fromEntries(bundles.flatMap(bundle => Object.entries(bundle.modules))),
        scripts: Object.fromEntries(bundles.flatMap(bundle => Object.entries(bundle.scripts))),
      },
    },
    needsCompiler,
    needsLibraries: new Set([...used].filter(name => !loaded.libraries.has(name))),
  }
}
