/**
 * JSX and TSX compilation for artifact pages, in its own Client chunk. The output keeps the module's imports and line
 * numbers, and calls React's automatic runtime, so the compiled module imports `react/jsx-runtime`.
 */
import { transform } from 'sucrase'

/** A compiled module, or where and why compilation failed. */
export type JsxResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly line: number; readonly column: number; readonly message: string }

/**
 * Compile one `.jsx` or `.tsx` module to JavaScript.
 * @param path - the file's path, which selects TypeScript syntax for `.tsx`.
 * @param text - the file's text.
 * @returns the JavaScript, or the 1-based line and column and the reason of the first syntax error.
 */
export function compileJsx(path: string, text: string): JsxResult {
  try {
    const transforms: ('jsx' | 'typescript')[] = /\.tsx$/iu.test(path) ? ['jsx', 'typescript'] : ['jsx']
    return { ok: true, code: transform(text, { transforms, jsxRuntime: 'automatic', production: true, filePath: path }).code }
  } catch (error) {
    // Sucrase reports syntax errors with a 1-based line and a 0-based column; anything else is a compiler fault.
    if (!(error instanceof SyntaxError) || !('loc' in error)) throw error
    const { line, column } = error.loc as { readonly line: number; readonly column: number }
    const message = error.message.replace(`Error transforming ${path}: `, '').replace(/ \(\d+:\d+\)$/u, '')
    return { ok: false, line, column: column + 1, message }
  }
}
