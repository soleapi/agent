/** The font catalog pins the installed packages, names them in the model guidance, and finds the families a page names. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { FRAME_FONTS, fontsOfFiles, fontsOfText } from '../src/client/frame/fonts.ts'

it('pins the installed version of each font package, its family, and its axes, and lists the family in the skill', () => {
  const skill = readFileSync(new URL('../../../skill/artifacts/assets/artifacts/SKILL.md', import.meta.url), 'utf8')
  for (const font of Object.values(FRAME_FONTS)) {
    const root = new URL(`../node_modules/${font.package}/`, import.meta.url)
    const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string }
    const metadata = JSON.parse(readFileSync(new URL('metadata.json', root), 'utf8')) as {
      family: string
      license: { type: string }
      variable: Record<string, { min: string; max: string }>
    }
    expect(manifest.version).toBe(font.version)
    expect(metadata.family).toBe(font.family)
    expect(metadata.license.type).toBe('OFL-1.1')
    expect([Number(metadata.variable.wght?.min), Number(metadata.variable.wght?.max)]).toEqual(font.weight)
    if (font.stretch !== undefined) expect([Number(metadata.variable.wdth?.min), Number(metadata.variable.wdth?.max)]).toEqual(font.stretch)
    expect(skill).toContain(`"${font.family}"`)
    expect(skill).toContain(`${font.package} ${font.version}`)
  }
})

it('finds quoted and bare family names in any letter case', () => {
  expect(fontsOfText('h1 { font-family: "Archivo", system-ui, "PingFang SC", sans-serif }')).toEqual(['archivo'])
  expect(fontsOfText('body{font-family:inter,sans-serif}')).toEqual(['inter'])
  expect(fontsOfText('font: 800 48px/1.1 \'LIBRE FRANKLIN\', sans-serif')).toEqual(['libre-franklin'])
  expect(fontsOfText('code { font-family: JetBrains\n    Mono, ui-monospace }')).toEqual(['jetbrains-mono'])
})

it('finds names in CSS custom property values, script strings, and JSX style objects', () => {
  expect(fontsOfText(':root { --display: "Inter Tight"; --text: Inter }')).toEqual(['inter', 'inter-tight'])
  expect(fontsOfText('ctx.font = `900 64px Archivo`; el.style.fontFamily = "JetBrains Mono"')).toEqual(['archivo', 'jetbrains-mono'])
  expect(fontsOfText('<h1 style={{ fontFamily: \'Libre Franklin, system-ui\', fontWeight: 800 }}>Hi</h1>')).toEqual(['libre-franklin'])
  expect(fontsOfText('<text font-family="Archivo" font-stretch="125%">Hi</text>')).toEqual(['archivo'])
})

it('reads Inter Tight whole and does not match a family inside another word', () => {
  expect(fontsOfText('font-family: "Inter Tight", sans-serif')).toEqual(['inter-tight'])
  expect(fontsOfText('Interval international pointer winter archivos --inter-gap inter_tight inter2 Archivo-like data-inter')).toEqual([])
  expect(fontsOfText('Intérêt, archivó, interés')).toEqual([])
  expect(fontsOfText('')).toEqual([])
})

it('reads only HTML, CSS, script, and SVG files of a version', () => {
  expect(fontsOfFiles(new Map([
    ['index.html', '<p>plain</p>'],
    ['styles/site.CSS', 'h1 { font-family: Archivo }'],
    ['App.tsx', 'export const mono = "JetBrains Mono"'],
    ['lib/x.mjs', 'export const a = \'Inter\''],
    ['logo.svg', '<svg><text font-family="Archivo">A</text></svg>'],
    ['notes.md', 'Libre Franklin'],
    ['data.json', '"Inter Tight"'],
  ]))).toEqual(['inter', 'archivo', 'jetbrains-mono'])
})

it('provides no font data when the source runs unbuilt', async () => {
  for (const font of Object.values(FRAME_FONTS)) {
    await expect(font.load()).rejects.toThrow('frame fonts exist only in the built Client package')
  }
})
