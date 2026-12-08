/**
 * The Archivo font, with its weight and width axes, for artifact frames, in its own Client chunk. The package build
 * replaces this module with the stylesheet that `frame-libraries.ts` produces.
 */
import { unbuiltFont } from './unbuilt.ts'

/** The font's `@font-face` stylesheet. */
export default unbuiltFont()
