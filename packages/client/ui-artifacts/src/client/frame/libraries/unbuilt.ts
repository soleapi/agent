/** Value of a library module the package build did not replace, which happens only when the source runs unbuilt. */
import type { FrameLibraryBundle } from '../libraries.ts'

/**
 * Refuse to provide library code from source.
 * @returns never; it throws.
 * @throws always, so a page that names a library reports that its code failed to load.
 */
export function unbuiltLibrary(): FrameLibraryBundle {
  throw new Error('artifacts: frame libraries exist only in the built Client package')
}
