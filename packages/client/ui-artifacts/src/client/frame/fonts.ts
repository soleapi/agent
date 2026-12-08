/**
 * Font families artifact pages can name without the network. A page names a family by its name alone, in CSS, an
 * inline style, or script; the frame document receives `@font-face` rules, with the font data as `data:` URLs, for
 * exactly the families the board's files name, and an SVG shown as an image carries the rules of the families it names
 * itself. Each family is a separate Client chunk loaded only for a board that names it. Only the upright faces of the
 * Latin and Latin Extended subsets are bundled: characters outside them, such as Chinese or Japanese, fall through to
 * the next family of the page's stack, and italic is synthesized.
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

/** Loaded `@font-face` stylesheets by bundled font, each starting with its license notice. */
export type FrameFontStyles = Readonly<Partial<Record<FrameFontName, string>>>

/**
 * Load the Client chunks of bundled fonts.
 * @param names - fonts to load.
 * @returns their stylesheets; rejects when a chunk fails to load.
 */
export async function loadFrameFonts(names: readonly FrameFontName[]): Promise<FrameFontStyles> {
  return Object.fromEntries(await Promise.all(names.map(async name => [name, await FRAME_FONTS[name].load()] as const)))
}

/**
 * One stylesheet of loaded fonts, in catalog order.
 * @param styles - loaded stylesheets.
 * @param names - the fonts to include; every loaded font when absent.
 * @returns the joined stylesheet, empty for none.
 */
export function fontStylesheet(styles: FrameFontStyles, names: readonly FrameFontName[] = NAMES): string {
  return NAMES.filter(name => names.includes(name)).map(name => styles[name] ?? '').join('')
}

/** Opening tag of an SVG document's root element; attribute values may hold `>`. */
const SVG_ROOT = /<svg(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/iu

/**
 * An SVG document with the stylesheets of the bundled fonts it names as its first child. An SVG shown as an image is a
 * separate document that cannot use the page's `@font-face` rules, so it carries its own.
 * @param svg - SVG text.
 * @param styles - loaded stylesheets, which hold the fonts the SVG names.
 * @returns the SVG with those fonts in a `<style>` element, or the text unchanged when it names no loaded font or its
 *   root element is empty.
 */
export function svgWithFonts(svg: string, styles: FrameFontStyles): string {
  const css = fontStylesheet(styles, fontsOfText(svg))
  const root = SVG_ROOT.exec(svg)
  if (css === '' || root === null || root[0].endsWith('/>')) return svg
  const end = root.index + root[0].length
  // CDATA keeps `<` and `&` in the license text from ending the XML; generated stylesheets hold no `]]>`.
  return `${svg.slice(0, end)}<style><![CDATA[${css}]]></style>${svg.slice(end)}`
}
