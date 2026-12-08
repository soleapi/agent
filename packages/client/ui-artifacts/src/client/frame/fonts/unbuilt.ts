/** Value of a font module the package build did not replace, which happens only when the source runs unbuilt. */

/**
 * Refuse to provide font data from source.
 * @returns never; it throws.
 * @throws always, so a page that names a bundled font reports that its data failed to load.
 */
export function unbuiltFont(): string {
  throw new Error('artifacts: frame fonts exist only in the built Client package')
}
