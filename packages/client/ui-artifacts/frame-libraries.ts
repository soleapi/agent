/**
 * Build-time bundles of the libraries artifact frames may import and the fonts their pages may name. Each library
 * becomes self-contained ESM text, or classic script text, keyed by the import-map specifier or script name a page
 * uses; each font becomes a stylesheet of `@font-face` rules whose font data are `data:` URLs. The Client package build
 * replaces each `src/client/frame/libraries/library-*.ts` and `src/client/frame/fonts/font-*.ts` stand-in with its
 * bundle, so every library and every font lands in its own lazily loaded chunk, and replaces the JSX compiler module
 * with a bundle that imports nothing. Every text starts with the license notices of the packages whose code or font
 * data it contains, because that text is copied into frame documents and standalone downloads.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { Rolldown, type UserConfig } from 'tsdown'

/** Library texts of one bundle, the value of one `library-*.ts` module. */
export interface FrameLibraryBuild {
  /** ESM text by import-map specifier. */
  readonly modules: Readonly<Record<string, string>>
  /** Classic script text by the `src` name a page writes. */
  readonly scripts: Readonly<Record<string, string>>
}

/** Bundle names, one per stand-in module and Client chunk. */
export type FrameLibraryName = 'react' | 'd3' | 'chart' | 'three' | 'tailwind'

/** Every bundle name. */
export const FRAME_LIBRARY_NAMES: readonly FrameLibraryName[] = ['react', 'd3', 'chart', 'three', 'tailwind']

const packageDir = import.meta.dirname
const require = createRequire(join(packageDir, 'package.json'))

/** Import-map key of the module that holds React and React DOM once, which the public React specifiers re-export. */
const REACT_CORE = 'dsh-frame-library/react'

/** React specifier and the name the shared React module exports its CommonJS value under. */
const REACT_FACADES: readonly (readonly [specifier: string, name: string])[] = [
  ['react', 'react'], ['react/jsx-runtime', 'jsxRuntime'], ['react-dom', 'reactDom'], ['react-dom/client', 'reactDomClient'],
]

const NODE_MODULES = `${sep}node_modules${sep}`

/**
 * Directory of the installed package that owns a bundled file.
 * @param file - absolute path of a bundled module.
 * @returns the package directory, or undefined for a file outside `node_modules`.
 */
function owningPackage(file: string): string | undefined {
  const marker = file.lastIndexOf(NODE_MODULES)
  if (marker < 0) return undefined
  const parts = file.slice(marker + NODE_MODULES.length).split(sep)
  const length = parts[0]?.startsWith('@') === true ? 2 : 1
  return file.slice(0, marker + NODE_MODULES.length) + parts.slice(0, length).join(sep)
}

/**
 * License notices of installed packages as one comment.
 * @param directories - package directories.
 * @returns a `/*!` comment holding each package's name, version, and license files.
 */
export function licenseComment(directories: Iterable<string>): string {
  const notices = [...new Set(directories)].map((root) => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; version: string }
    const files = readdirSync(root).filter(file => /^(?:LICEN[CS]E|NOTICE|COPYING|UNLICENSE)(?:\.|$)/iu.test(file)).sort()
    if (files.length === 0) throw new Error(`frame libraries: ${manifest.name} has no license file`)
    return { name: `${manifest.name}@${manifest.version}`, text: files.map(file => readFileSync(join(root, file), 'utf8').trimEnd()).join('\n\n') }
  }).sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
  return `/*! Bundled license notices\n\n${notices.map(({ name, text }) => `${name}\n\n${text}`).join('\n\n').replace(/\*\//gu, '* /')}\n*/\n`
}

/**
 * Bundle one ESM entry into one self-contained, minified module.
 * @param entry - the entry: module text whose bare imports resolve from this package, or a source file of this package.
 * @param onResolve - called with each bare specifier the entry imports, for the outer build's dependency analysis.
 * @returns the module text and the license notices of the packages it contains.
 */
async function bundle(
  entry: { readonly code: string } | { readonly file: string },
  onResolve?: (specifier: string) => Promise<void>,
): Promise<{ code: string; notice: string }> {
  const virtual = '\0dsh-frame-library-entry'
  const input = 'file' in entry ? entry.file : virtual
  const build = await Rolldown.rolldown({
    input,
    cwd: packageDir,
    platform: 'browser',
    resolve: { conditionNames: ['production', 'browser', 'import', 'module', 'default'], mainFields: ['browser', 'module', 'main'] },
    transform: { define: { 'process.env.NODE_ENV': JSON.stringify('production') } },
    plugins: [{
      name: 'dsh-frame-library-entry',
      async resolveId(source, importer) {
        if (source === virtual) return virtual
        if (importer === input && !source.startsWith('.') && onResolve !== undefined) await onResolve(source)
        return null
      },
      load(id) { return 'code' in entry && id === virtual ? entry.code : null },
    }],
  })
  try {
    const result = await build.generate({ format: 'esm', minify: true })
    const [chunk, ...rest] = result.output
    if (chunk?.type !== 'chunk' || rest.some(output => output.type === 'chunk')) throw new Error('frame libraries: a library must bundle into one module')
    const packages = chunk.moduleIds.flatMap(id => owningPackage(id) ?? [])
    return { code: chunk.code, notice: licenseComment(packages) }
  } finally { await build.close() }
}

/** Names each export of a module text holds, read by running the text, which must import nothing. */
async function exportNames(text: string): Promise<Readonly<Record<string, readonly string[]>>> {
  const namespace = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`) as Record<string, object>
  return Object.fromEntries(Object.entries(namespace).map(([name, value]) => [
    name, Object.keys(value).filter(key => key !== 'default' && /^[A-Za-z_$][\w$]*$/u.test(key)).sort(),
  ]))
}

/** One module text with its notices first. */
function noticed({ code, notice }: { code: string; notice: string }): string {
  return `${notice}${code}`
}

/**
 * Build one bundle.
 * @param name - bundle to build.
 * @param onResolve - called with each package specifier the bundle's entry imports.
 * @returns the bundle's library texts.
 */
export async function buildFrameLibrary(
  name: FrameLibraryName,
  onResolve?: (specifier: string) => Promise<void>,
): Promise<FrameLibraryBuild> {
  switch (name) {
    case 'react': {
      // React ships CommonJS, so one module holds each package value once and each public specifier re-exports one
      // value's properties as named exports.
      const imports = REACT_FACADES.map(([specifier, binding]) => `import ${binding} from ${JSON.stringify(specifier)};`).join('\n')
      const core = await bundle({ code: `${imports}\nexport { ${REACT_FACADES.map(([, binding]) => binding).join(', ')} };` }, onResolve)
      const names = await exportNames(core.code)
      const facades = REACT_FACADES.map(([specifier, binding]) => [specifier,
        `import { ${binding} as m } from ${JSON.stringify(REACT_CORE)};\nexport default m;\nexport const { ${(names[binding] ?? []).join(', ')} } = m;\n`])
      return { modules: { [REACT_CORE]: noticed(core), ...Object.fromEntries(facades) }, scripts: {} }
    }
    case 'd3':
      return { modules: { d3: noticed(await bundle({ code: 'export * from \'d3\';' }, onResolve)) }, scripts: {} }
    case 'chart':
      return {
        modules: {
          'chart.js/auto': noticed(await bundle({ code: 'export * from \'chart.js/auto\';\nexport { default } from \'chart.js/auto\';' }, onResolve)),
          // `chart.js/auto` registers every chart type and re-exports the whole package.
          'chart.js': 'export * from \'chart.js/auto\';\n',
        },
        scripts: {},
      }
    case 'three':
      return { modules: { three: noticed(await bundle({ code: 'export * from \'three\';' }, onResolve)) }, scripts: {} }
    case 'tailwind': {
      await onResolve?.('@tailwindcss/browser')
      const file = require.resolve('@tailwindcss/browser')
      const root = owningPackage(file)
      if (root === undefined) throw new Error('frame libraries: @tailwindcss/browser is not an installed package')
      return { modules: {}, scripts: { tailwindcss: `${licenseComment([root])}${readFileSync(file, 'utf8')}` } }
    }
  }
}

/** Bundled font names, one per stand-in module and Client chunk; each is the name of its `@fontsource-variable` package. */
export type FrameFontName = 'inter' | 'inter-tight' | 'archivo' | 'libre-franklin' | 'jetbrains-mono'

/** Family name pages write, and the fontsource stylesheet whose faces hold the wanted axes, by bundled font. */
const FRAME_FONT_SOURCES: Readonly<Record<FrameFontName, { readonly family: string; readonly stylesheet: 'wght' | 'wdth' }>> = {
  'inter': { family: 'Inter', stylesheet: 'wght' },
  'inter-tight': { family: 'Inter Tight', stylesheet: 'wght' },
  // The width build holds both the weight and the width axis.
  'archivo': { family: 'Archivo', stylesheet: 'wdth' },
  'libre-franklin': { family: 'Libre Franklin', stylesheet: 'wght' },
  'jetbrains-mono': { family: 'JetBrains Mono', stylesheet: 'wght' },
}

/** Every bundled font name. */
export const FRAME_FONT_NAMES = Object.keys(FRAME_FONT_SOURCES) as readonly FrameFontName[]

/** Subsets each font bundles, in the order the fontsource stylesheets declare them, so the Latin face wins overlaps. */
const FONT_SUBSETS = ['latin-ext', 'latin'] as const

/**
 * Build one bundled font: the upright faces of its Latin subsets, under the family name pages write, with the font
 * files inlined, so the stylesheet works in a frame that may not reach any URL.
 * @param name - font to build.
 * @param onResolve - called with the font's package specifier.
 * @returns the stylesheet, starting with the package's license notice.
 * @throws when the installed package no longer declares a face this build expects.
 */
export async function buildFrameFont(name: FrameFontName, onResolve?: (specifier: string) => Promise<void>): Promise<string> {
  const specifier = `@fontsource-variable/${name}`
  await onResolve?.(specifier)
  const root = dirname(require.resolve(`${specifier}/package.json`))
  const { family, stylesheet } = FRAME_FONT_SOURCES[name]
  const declared = readFileSync(join(root, `${stylesheet}.css`), 'utf8')
  const faces = FONT_SUBSETS.map((subset) => {
    const face = `${name}-${subset}-${stylesheet}-normal`
    const body = new RegExp(`/\\* ${face} \\*/\\s*@font-face\\s*\\{([^}]*)\\}`, 'u').exec(declared)?.[1]
    if (body === undefined) throw new Error(`frame fonts: ${specifier} declares no ${face} face`)
    const descriptors = new Map([...body.matchAll(/([a-z-]+)\s*:\s*([^;]+);/gu)].map(([, key = '', value = '']) => [key, value.trim()]))
    const file = /^url\(\.\/files\/([\w.-]+\.woff2)\)/u.exec(descriptors.get('src') ?? '')?.[1]
    const weight = descriptors.get('font-weight')
    const range = descriptors.get('unicode-range')
    if (file === undefined || weight === undefined || range === undefined) throw new Error(`frame fonts: ${specifier} changed its ${face} face`)
    const stretch = descriptors.get('font-stretch')
    const data = readFileSync(join(root, 'files', file)).toString('base64')
    // The faces are local data, so blocking briefly for them avoids drawing the page once in a fallback family.
    return `@font-face{font-family:${JSON.stringify(family)};font-style:normal;font-weight:${weight};${stretch === undefined ? '' : `font-stretch:${stretch};`}`
      + `font-display:block;src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${range}}\n`
  })
  return `${licenseComment([root])}${faces.join('')}`
}

/** Absolute paths of a source module of this package: its source and its compiled form, either of which the build reads. */
function sourceModule(path: string): readonly string[] {
  return [join(packageDir, 'src', `${path}.ts`), join(packageDir, 'lib/types', `${path}.js`)]
}

/**
 * Bundle the JSX compiler module with its dependencies into one module that imports nothing. Sucrase depends on
 * CommonJS packages, and the Client build would otherwise share their interop helpers between the compiler chunk and
 * the entry, which moves the compiler into the entry.
 * @param onResolve - called with each package specifier the compiler module imports.
 * @returns the compiler module text, starting with its license notices.
 */
export async function buildFrameCompiler(onResolve?: (specifier: string) => Promise<void>): Promise<string> {
  return noticed(await bundle({ file: join(packageDir, 'src/client/frame/jsx.ts') }, onResolve))
}

/**
 * Replacement text of a module the package build loads.
 * @param id - absolute path of the module.
 * @param onResolve - called with each package specifier the replacement bundles.
 * @returns the library or font bundle of a stand-in, the self-contained JSX compiler, or undefined for any other module.
 */
export async function frameModuleSource(id: string, onResolve: (specifier: string) => Promise<void>): Promise<string | undefined> {
  if (sourceModule('client/frame/jsx').includes(id)) return await buildFrameCompiler(onResolve)
  const name = FRAME_LIBRARY_NAMES.find(candidate => sourceModule(`client/frame/libraries/library-${candidate}`).includes(id))
  if (name !== undefined) return `export default ${JSON.stringify(await buildFrameLibrary(name, onResolve))};`
  const font = FRAME_FONT_NAMES.find(candidate => sourceModule(`client/frame/fonts/font-${candidate}`).includes(id))
  return font === undefined ? undefined : `export default ${JSON.stringify(await buildFrameFont(font, onResolve))};`
}

/**
 * Package build plugin that replaces each library and font stand-in module with its bundle and the JSX compiler module
 * with its self-contained bundle; it must precede the plugins that load compiled modules. Bundled packages are resolved from
 * the replaced module, so the outer build's dependency analysis sees them as direct imports of this package.
 */
export const frameLibrariesPlugin: NonNullable<UserConfig['plugins']> = [{
  name: 'dsh-frame-libraries',
  async load(id) {
    return await frameModuleSource(id, async (specifier) => { await this.resolve(specifier, id) }) ?? null
  },
}]
