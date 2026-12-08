/**
 * Font families artifact pages can name without the network. A page names a family by its name alone, in CSS, an
 * inline style, or script; the frame document receives `@font-face` rules, with the font data as `data:` URLs, for
 * exactly the families the board's files name. Each family is a separate Client chunk loaded only for a board
 * that names it. Only the upright faces of the Latin and Latin Extended subsets are bundled: characters outside them,
 * such as Chinese or Japanese, fall through to the next family of the page's stack, and italic is synthesized.
 */

/** One bundled family, as the model and the user see it. */
export interface FrameFont {
  /** Family name pages write. */
  readonly family: string
  /** npm package whose version the font pins. */
  readonly package: string
  readonly version: string
  /** Lowest and highest `font-weight`. */
  readonly weight: readonly [min: number, max: number]
  /** Narrowest and widest `font-stretch` percentage, for a family with a width axis. */
  readonly stretch?: readonly [min: number, max: number]
  /** Load the font's chunk: its license notice followed by its `@font-face` rules. */
  readonly load: () => Promise<string>
}

/** Name of one bundled font. */
export type FrameFontName = 'inter' | 'inter-tight' | 'archivo' | 'libre-franklin' | 'jetbrains-mono'

/** Every bundled font, with the versions the package build pins. */
export const FRAME_FONTS: Readonly<Record<FrameFontName, FrameFont>> = {
  'inter': {
    family: 'Inter', package: '@fontsource-variable/inter', version: '5.3.1', weight: [100, 900],
    load: async () => (await import('./fonts/font-inter.ts')).default,
  },
  'inter-tight': {
    family: 'Inter Tight', package: '@fontsource-variable/inter-tight', version: '5.3.1', weight: [100, 900],
    load: async () => (await import('./fonts/font-inter-tight.ts')).default,
  },
  'archivo': {
    family: 'Archivo', package: '@fontsource-variable/archivo', version: '5.3.1', weight: [100, 900], stretch: [62, 125],
    load: async () => (await import('./fonts/font-archivo.ts')).default,
  },
  'libre-franklin': {
    family: 'Libre Franklin', package: '@fontsource-variable/libre-franklin', version: '5.3.1', weight: [100, 900],
    load: async () => (await import('./fonts/font-libre-franklin.ts')).default,
  },
  'jetbrains-mono': {
    family: 'JetBrains Mono', package: '@fontsource-variable/jetbrains-mono', version: '5.3.1', weight: [100, 800],
    load: async () => (await import('./fonts/font-jetbrains-mono.ts')).default,
  },
}

const NAMES = Object.keys(FRAME_FONTS) as FrameFontName[]

/**
 * A family name as a whole word: longer names first, so `Inter Tight` is read whole before `Inter`, and no letter,
 * digit, `_`, or `-` on either side, so `Interval` or `--inter-gap` names nothing.
 */
const FAMILY = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${
  NAMES.map(name => FRAME_FONTS[name].family).sort((left, right) => right.length - left.length).map(family => family.replace(/ /gu, '\\s+')).join('|')
})(?![\\p{L}\\p{N}_-])`, 'giu')

/** Files whose text can name a family: HTML, CSS, JavaScript and TypeScript with or without JSX, and SVG. */
const TEXT_FILE = /\.(?:html?|css|[cm]?[jt]sx?|svg)$/iu

/**
 * Bundled fonts a text names, in any letter case, quoted or bare.
 * @param text - file text.
 * @returns the fonts, each once, in catalog order.
 */
export function fontsOfText(text: string): FrameFontName[] {
  const found = new Set([...text.matchAll(FAMILY)].map(([family]) => family.replace(/\s+/gu, ' ').toLowerCase()))
  return NAMES.filter(name => found.has(FRAME_FONTS[name].family.toLowerCase()))
}

/**
 * Bundled fonts a set of files names, reading only HTML, CSS, script, and SVG files.
 * @param files - file text by relative path.
 * @returns the fonts, each once, in catalog order.
 */
export function fontsOfFiles(files: ReadonlyMap<string, string>): FrameFontName[] {
  const found = new Set<FrameFontName>()
  for (const [path, text] of files) {
    if (TEXT_FILE.test(path)) for (const name of fontsOfText(text)) found.add(name)
  }
  return NAMES.filter(name => found.has(name))
}
