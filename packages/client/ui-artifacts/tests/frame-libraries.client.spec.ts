/**
 * The package build bundles each frame library and each frame font with its license notices into a chunk the entry
 * loads only on demand.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import {
  buildFrameCompiler, buildFrameFont, buildFrameLibrary, FRAME_FONT_NAMES, FRAME_LIBRARY_NAMES, frameModuleSource, type FrameLibraryBuild,
} from '../frame-libraries.ts'
import { FRAME_FONTS } from '../src/client/frame/fonts.ts'
import type { JsxResult } from '../src/client/frame/jsx.ts'
import { FRAME_LIBRARIES } from '../src/client/frame/libraries.ts'

const packageRoot = resolve(import.meta.dirname, '..')
const lib = (file: string): string => join(packageRoot, 'lib', file)

/**
 * Exports of one built Client chunk, read by running it against a module loader that only records its factory.
 * @param file - chunk file under `lib/`.
 * @returns the chunk module's exports.
 */
function chunkExports(file: string): Record<string, unknown> {
  let factory: ((require: (id: string) => never) => Record<string, unknown>) | undefined
  const window = { __ModuleLoader__: { load: (entry: { factory: NonNullable<typeof factory> }) => { factory = entry.factory } } }
  runInNewContext(readFileSync(lib(file), 'utf8'), { window })
  return factory!((id) => { throw new Error(`chunk ${file} requires ${id}`) })
}

it('pins the versions the catalog and the model guidance name to the installed packages', () => {
  const guidance = readFileSync(resolve(packageRoot, '../../skill/artifacts/assets/artifacts/SKILL.md'), 'utf8')
  for (const library of Object.values(FRAME_LIBRARIES)) {
    const installed = (JSON.parse(readFileSync(join(packageRoot, 'node_modules', library.package, 'package.json'), 'utf8')) as { version: string }).version
    expect(`${library.package}@${installed}`).toBe(`${library.package}@${library.version}`)
    expect(guidance).toContain(`${library.package} ${library.version}`)
  }
})

it('shares one React between its specifiers and re-exports each package value by name', async () => {
  const resolved: string[] = []
  const react = await buildFrameLibrary('react', async (specifier) => { resolved.push(specifier) })
  expect(resolved.sort()).toEqual(['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'])
  expect(Object.keys(react.modules)).toEqual(['dsh-frame-library/react', 'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])
  expect(react.modules['dsh-frame-library/react']).toMatch(/^\/\*! Bundled license notices\n\nreact-dom@19\.3\.1\n\n[^]*react@19\.3\.1[^]*scheduler@/u)
  expect(react.modules['react/jsx-runtime']).toBe('import { jsxRuntime as m } from "dsh-frame-library/react";\nexport default m;\nexport const { Fragment, jsx, jsxs } = m;\n')
  expect(react.modules.react).toContain(' useState,')
  expect(react.modules.react).not.toContain(' act,')
  const tailwind = await buildFrameLibrary('tailwind')
  expect(tailwind.modules).toEqual({})
  expect(tailwind.scripts.tailwindcss).toMatch(/^\/\*! Bundled license notices\n\n@tailwindcss\/browser@4\.3\.5\n/u)
})

it('bundles the JSX compiler into a module that imports nothing', async () => {
  const compiler = await buildFrameCompiler()
  expect(compiler).toMatch(/^\/\*! Bundled license notices\n[^]*sucrase@3\.35\.1/u)
  expect(compiler).toMatch(/export\s*\{\s*\w+ as compileJsx\s*\}/u)
  expect(compiler).not.toMatch(/(?:^|[;}\n])import\b/u)
})

it('builds each font as upright Latin and Latin Extended faces under its family name, after its OFL notice', async () => {
  for (const name of FRAME_FONT_NAMES) {
    const font = FRAME_FONTS[name]
    const resolved: string[] = []
    const css = await buildFrameFont(name, async (specifier) => { resolved.push(specifier) })
    expect(resolved).toEqual([font.package])
    expect(css).toMatch(new RegExp(`^/\\*! Bundled license notices\n\n${font.package}@${font.version}\n\nCopyright [^]*SIL OPEN FONT LICENSE Version 1\\.1[^]*\n\\*/\n@font-face\\{`, 'u'))
    const faces = css.slice(css.indexOf('*/\n') + 3).trimEnd().split('\n')
    expect(faces).toHaveLength(2)
    const stretch = font.stretch === undefined ? '' : `font-stretch:${String(font.stretch[0])}% ${String(font.stretch[1])}%;`
    for (const face of faces) {
      expect(face).toMatch(new RegExp(`^@font-face\\{font-family:"${font.family}";font-style:normal;font-weight:${String(font.weight[0])} ${String(font.weight[1])};${stretch}`
        + 'font-display:block;src:url\\(data:font/woff2;base64,d09GMg[A-Za-z0-9+/]+=*\\) format\\("woff2"\\);unicode-range:U\\+[0-9A-F, U+-]+\\}$', 'u'))
    }
    // Latin Extended first, then Latin, whose range starts at U+0000.
    expect(faces[0]).toContain('unicode-range:U+0100-')
    expect(faces[1]).toContain('unicode-range:U+0000-00FF,')
    expect(css).not.toMatch(/url\((?!data:font\/woff2;base64,)/u)
  }
})

it('replaces only the stand-in and compiler modules', async () => {
  const resolved: string[] = []
  const onResolve = async (specifier: string): Promise<void> => { resolved.push(specifier) }
  expect(await frameModuleSource(join(packageRoot, 'src/client/frame/libraries.ts'), onResolve)).toBeUndefined()
  const chart = await frameModuleSource(join(packageRoot, 'lib/types/client/frame/libraries/library-chart.js'), onResolve)
  expect(chart).toMatch(/^export default \{"modules":\{"chart\.js\/auto":/u)
  expect(await frameModuleSource(join(packageRoot, 'src/client/frame/jsx.ts'), onResolve)).toContain('sucrase@3.35.1')
  const mono = await frameModuleSource(join(packageRoot, 'src/client/frame/fonts/font-jetbrains-mono.ts'), onResolve)
  expect(mono).toMatch(/^export default "\/\*! Bundled license notices\\n\\n@fontsource-variable\/jetbrains-mono@5\.3\.1/u)
  expect(await frameModuleSource(join(packageRoot, 'src/client/frame/fonts.ts'), onResolve)).toBeUndefined()
  expect(resolved).toEqual(['chart.js/auto', 'sucrase', '@fontsource-variable/jetbrains-mono'])
})

it.skipIf(!existsSync(lib('client.library-react.js')))('keeps library and compiler code out of the built entry chunk', () => {
  const entry = readFileSync(lib('client.js'), 'utf8')
  expect(entry).not.toContain('Bundled license notices')
  for (const name of FRAME_LIBRARY_NAMES) {
    expect(entry).toContain(`require.async(\`./client.library-${name}.js\``)
    expect(readFileSync(lib(`client.library-${name}.js`), 'utf8')).toContain('Bundled license notices')
  }
  for (const name of FRAME_FONT_NAMES) {
    expect(entry).toContain(`require.async(\`./client.font-${name}.js\``)
    expect(readFileSync(lib(`client.font-${name}.js`), 'utf8')).toContain('SIL OPEN FONT LICENSE')
  }
  expect(entry).not.toContain('data:font/woff2')
  expect(entry).toContain('require.async(`./client.jsx.js`')
  expect(readFileSync(lib('client.jsx.js'), 'utf8')).toContain('sucrase@3.35.1')
  expect(entry).toContain('require.async(`./client.imports.js`')
  expect(entry).not.toContain('use asm')
  expect(readFileSync(lib('client.imports.js'), 'utf8')).toContain('use asm')
})

it.skipIf(!existsSync(lib('client.library-react.js')))('delivers the built library texts and a working compiler through the Client chunks', async () => {
  for (const name of FRAME_LIBRARY_NAMES) {
    expect(chunkExports(`client.library-${name}.js`).default as FrameLibraryBuild).toEqual(await buildFrameLibrary(name))
  }
  for (const name of FRAME_FONT_NAMES) expect(chunkExports(`client.font-${name}.js`).default).toBe(await buildFrameFont(name))
  const compileJsx = chunkExports('client.jsx.js').compileJsx as (path: string, text: string) => JsxResult
  expect(compileJsx('App.jsx', 'export default () => <p />')).toEqual({ ok: true, code: expect.stringContaining('from "react/jsx-runtime"') as string })
  expect(compileJsx('App.jsx', '\n<p>')).toMatchObject({ ok: false, line: 2 })
  const moduleSpecifiers = chunkExports('client.imports.js').moduleSpecifiers as (text: string) => string[]
  expect(moduleSpecifiers('// import \'a\'\nimport \'b\'; import(\'c\')')).toEqual(['b', 'c'])
})
