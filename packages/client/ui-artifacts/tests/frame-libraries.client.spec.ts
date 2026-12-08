/** The package build bundles each frame library with its license notices into a chunk the entry loads only on demand. */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { buildFrameCompiler, buildFrameLibrary, FRAME_LIBRARY_NAMES, frameModuleSource } from '../frame-libraries.ts'

const packageRoot = resolve(import.meta.dirname, '..')
const lib = (file: string): string => join(packageRoot, 'lib', file)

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

it('replaces only the stand-in and compiler modules', async () => {
  const resolved: string[] = []
  const onResolve = async (specifier: string): Promise<void> => { resolved.push(specifier) }
  expect(await frameModuleSource(join(packageRoot, 'src/client/frame/libraries.ts'), onResolve)).toBeUndefined()
  const chart = await frameModuleSource(join(packageRoot, 'lib/types/client/frame/libraries/library-chart.js'), onResolve)
  expect(chart).toMatch(/^export default \{"modules":\{"chart\.js\/auto":/u)
  expect(await frameModuleSource(join(packageRoot, 'src/client/frame/jsx.ts'), onResolve)).toContain('sucrase@3.35.1')
  expect(resolved).toEqual(['chart.js/auto', 'sucrase'])
})

it.skipIf(!existsSync(lib('client.library-react.js')))('keeps library and compiler code out of the built entry chunk', () => {
  const entry = readFileSync(lib('client.js'), 'utf8')
  expect(entry).not.toContain('Bundled license notices')
  for (const name of FRAME_LIBRARY_NAMES) {
    expect(entry).toContain(`require.async(\`./client.library-${name}.js\``)
    expect(readFileSync(lib(`client.library-${name}.js`), 'utf8')).toContain('Bundled license notices')
  }
  expect(entry).toContain('require.async(`./client.jsx.js`')
  expect(readFileSync(lib('client.jsx.js'), 'utf8')).toContain('sucrase@3.35.1')
})
