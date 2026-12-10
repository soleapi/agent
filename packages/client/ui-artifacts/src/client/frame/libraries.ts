/**
 * Libraries artifact pages can use without the network. Module libraries are imported by bare specifier from module
 * scripts and resolve through the frame document's import map; script libraries are classic scripts a page names by
 * `<script src="...">`. Each library's code is a separate Client chunk loaded only for a page that names it.
 */

/** Library texts of one bundle. */
export interface FrameLibraryBundle {
  /** ESM text by import-map specifier, including specifiers only the bundle's own modules import. */
  readonly modules: Readonly<Record<string, string>>
  /** Classic script text by the `src` name a page writes. */
  readonly scripts: Readonly<Record<string, string>>
}

/** One bundle a page can name, as the model and the user see it. */
export interface FrameLibrary {
  /** npm package whose version the bundle pins. */
  readonly package: string
  readonly version: string
  /** Bare specifiers pages import. */
  readonly imports: readonly string[]
  /** `src` names of the bundle's classic scripts. */
  readonly scripts: readonly string[]
  /** Load the bundle's chunk. */
  readonly load: () => Promise<FrameLibraryBundle>
}

/** Name of one bundle. */
export type FrameLibraryName = 'react' | 'd3' | 'chart' | 'three' | 'tailwind'

/** Every bundle pages can name, with the versions the package build pins. */
export const FRAME_LIBRARIES: Readonly<Record<FrameLibraryName, FrameLibrary>> = {
  react: {
    package: 'react', version: '19.3.1', imports: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'], scripts: [],
    load: async () => (await import('./libraries/library-react.ts')).default,
  },
  d3: { package: 'd3', version: '7.9.0', imports: ['d3'], scripts: [], load: async () => (await import('./libraries/library-d3.ts')).default },
  chart: {
    package: 'chart.js', version: '4.6.2', imports: ['chart.js/auto', 'chart.js'], scripts: [],
    load: async () => (await import('./libraries/library-chart.ts')).default,
  },
  three: { package: 'three', version: '0.187.0', imports: ['three'], scripts: [], load: async () => (await import('./libraries/library-three.ts')).default },
  tailwind: {
    package: '@tailwindcss/browser', version: '4.3.5', imports: [], scripts: ['tailwindcss'],
    load: async () => (await import('./libraries/library-tailwind.ts')).default,
  },
}

const NAMES = Object.keys(FRAME_LIBRARIES) as FrameLibraryName[]

/** Every bare specifier pages can import, in catalog order. */
export const SUPPORTED_IMPORTS: readonly string[] = NAMES.flatMap(name => FRAME_LIBRARIES[name].imports)

/**
 * Bundle that provides a bare import specifier.
 * @param specifier - specifier a page module imports.
 * @returns the bundle name, or undefined when no bundle provides it.
 */
export function libraryOfImport(specifier: string): FrameLibraryName | undefined {
  return NAMES.find(name => FRAME_LIBRARIES[name].imports.includes(specifier))
}

/**
 * Bundle that provides a classic script name.
 * @param src - the script element's `src` attribute.
 * @returns the bundle name, or undefined when no bundle provides it.
 */
export function libraryOfScript(src: string): FrameLibraryName | undefined {
  return NAMES.find(name => FRAME_LIBRARIES[name].scripts.includes(src))
}
