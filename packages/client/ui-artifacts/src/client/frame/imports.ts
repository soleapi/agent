/**
 * Import specifiers of a page module, read with es-module-lexer in its own Client chunk, which only a board with module
 * scripts loads. The lexer tokenizes the module, so an import inside a comment, a string, a template literal, or a
 * regular expression is not taken for one. Its JavaScript build needs no WebAssembly.
 */
import { parse } from 'es-module-lexer/js'

/**
 * Import specifiers a module names: static imports and re-exports, side-effect imports, and dynamic imports whose
 * specifier is a string literal.
 * @param text - JavaScript module text; JSX and TypeScript must be compiled first.
 * @returns the specifiers, each once, in source order; none when the lexer cannot read the module.
 */
export function moduleSpecifiers(text: string): string[] {
  let imports: ReturnType<typeof parse>[0]
  try { [imports] = parse(text) }
  catch (_unreadable) {
    // The frame reports the module's syntax error when it runs; its imports cannot be known before.
    return []
  }
  return [...new Set(imports.flatMap(entry => entry.n ?? []))]
}
