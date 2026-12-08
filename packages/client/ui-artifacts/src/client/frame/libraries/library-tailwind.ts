/**
 * The Tailwind CSS browser build for artifact frames, in its own Client chunk. The package build replaces this module with the bundle that
 * `frame-libraries.ts` produces.
 */
import { unbuiltLibrary } from './unbuilt.ts'

/** The bundle's library texts. */
export default unbuiltLibrary()
