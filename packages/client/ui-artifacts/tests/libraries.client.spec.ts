/** The library catalog pins the installed packages, names them in the model guidance, and has no code in source. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { FRAME_LIBRARIES, libraryOfImport, libraryOfScript, SUPPORTED_IMPORTS } from '../src/client/frame/libraries.ts'

it('pins the installed version of each bundled package and lists it with its imports in the skill', () => {
  const skill = readFileSync(new URL('../../../skill/artifacts/assets/artifacts/SKILL.md', import.meta.url), 'utf8')
  for (const library of Object.values(FRAME_LIBRARIES)) {
    const manifest = JSON.parse(readFileSync(new URL(`../node_modules/${library.package}/package.json`, import.meta.url), 'utf8')) as { version: string }
    expect(manifest.version).toBe(library.version)
    expect(skill).toContain(`${library.package} ${library.version}`)
    for (const name of library.imports) expect(skill).toContain(`\`${name}\``)
    for (const name of library.scripts) expect(skill).toContain(`<script src="${name}"></script>`)
  }
})

it('finds the bundle that provides an import or a script name', () => {
  expect(SUPPORTED_IMPORTS).toEqual(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'd3', 'chart.js/auto', 'chart.js', 'three'])
  expect(libraryOfImport('react-dom/client')).toBe('react')
  expect(libraryOfImport('chart.js')).toBe('chart')
  expect(libraryOfImport('lodash')).toBeUndefined()
  expect(libraryOfImport('tailwindcss')).toBeUndefined()
  expect(libraryOfScript('tailwindcss')).toBe('tailwind')
  expect(libraryOfScript('three')).toBeUndefined()
})

it('provides no library code when the source runs unbuilt', async () => {
  for (const library of Object.values(FRAME_LIBRARIES)) {
    await expect(library.load()).rejects.toThrow('frame libraries exist only in the built Client package')
  }
})
