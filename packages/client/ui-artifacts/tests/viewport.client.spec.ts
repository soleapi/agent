/** The viewport unit rewriter turns viewport-relative lengths into multiples of the board viewport's custom properties. */
import { expect, it } from 'vitest'
import { rewriteViewportUnits } from '../src/client/frame/viewport.ts'

const SIZE = { width: 1280, height: 800 }
const rewrite = (css: string): string => rewriteViewportUnits(css, SIZE)

it('rewrites every viewport unit to the custom property of its axis, with the board size as fallback', () => {
  expect(rewrite('a{height:100vh;width:50vw}')).toBe('a{height:calc(100 * var(--dsh-vh, 8px));width:calc(50 * var(--dsh-vw, 12.8px))}')
  const units = ['vh', 'svh', 'lvh', 'dvh', 'vb', 'svb', 'lvb', 'dvb', 'vw', 'svw', 'lvw', 'dvw', 'vi', 'svi', 'lvi', 'dvi',
    'vmin', 'svmin', 'lvmin', 'dvmin', 'vmax', 'svmax', 'lvmax', 'dvmax']
  expect(units.map(unit => rewrite(`1${unit}`))).toEqual([
    ...Array<string>(8).fill('calc(1 * var(--dsh-vh, 8px))'),
    ...Array<string>(8).fill('calc(1 * var(--dsh-vw, 12.8px))'),
    ...Array<string>(4).fill('calc(1 * var(--dsh-vmin, 8px))'),
    ...Array<string>(4).fill('calc(1 * var(--dsh-vmax, 12.8px))'),
  ])
  expect(rewrite('min-height:100VH;height:10Dvh')).toBe('min-height:calc(100 * var(--dsh-vh, 8px));height:calc(10 * var(--dsh-vh, 8px))')
})

it('keeps the sign, decimals, and exponent of the number', () => {
  expect(rewrite('margin:-50vh +2.5vw .5vh -.25vmin 1e2vh 3E-1vw')).toBe(
    'margin:calc(-50 * var(--dsh-vh, 8px)) calc(+2.5 * var(--dsh-vw, 12.8px)) calc(.5 * var(--dsh-vh, 8px)) '
    + 'calc(-.25 * var(--dsh-vmin, 8px)) calc(1e2 * var(--dsh-vh, 8px)) calc(3E-1 * var(--dsh-vw, 12.8px))',
  )
})

it('rewrites lengths inside calc(), other functions, and var() fallbacks', () => {
  expect(rewrite('height:calc(100vh - 64px)')).toBe('height:calc(calc(100 * var(--dsh-vh, 8px)) - 64px)')
  expect(rewrite('font-size:clamp(1rem,2vw,3rem)')).toBe('font-size:clamp(1rem,calc(2 * var(--dsh-vw, 12.8px)),3rem)')
  expect(rewrite('height:var(--hero,100dvh)')).toBe('height:var(--hero,calc(100 * var(--dsh-vh, 8px)))')
  expect(rewrite('--h:100vh;transform:translateY(calc(2*50vh))')).toBe(
    '--h:calc(100 * var(--dsh-vh, 8px));transform:translateY(calc(2*calc(50 * var(--dsh-vh, 8px))))',
  )
})

it('leaves strings, url() arguments, comments, identifiers, and other units as written', () => {
  const kept = [
    'content:"100vh";quotes:\'1vw\' "a\\"10vh"',
    'background:url(img/100vh.png)',
    'background:url(  img/1vw.png',
    '/* height: 100vh */a{}',
    '/* open 100vh',
    '.h-100vh,.w-\\[50vw\\],.\\31 0vh,.\\1234567vh,#a1vh,--x-2vh{}',
    'width:10px;height:1em;line-height:1.5;flex:1 1 0%;font:12pt a',
    '1vhx 2vmaxi 3sv 4dv',
    'u+0-7F',
    '1.vh',
    '"unterminated 100vh\nheight:1px',
    '\\',
  ]
  for (const css of kept) expect(rewrite(css)).toBe(css)
  expect(rewrite('background:url( "a 1vh.png" ) 0 0/10vw')).toBe('background:url( "a 1vh.png" ) 0 0/calc(10 * var(--dsh-vw, 12.8px))')
  expect(rewrite('a{b:1vh}/* c */"d"')).toBe('a{b:calc(1 * var(--dsh-vh, 8px))}/* c */"d"')
})

it('leaves at-rule preludes and @property blocks as written and rewrites the blocks of other at-rules', () => {
  expect(rewrite('@media (min-height: 50vh) and (min-width: "1vw") { a { height: 50vh } }')).toBe(
    '@media (min-height: 50vh) and (min-width: "1vw") { a { height: calc(50 * var(--dsh-vh, 8px)) } }',
  )
  expect(rewrite('@container /* 1vh */ (min-height: 10\\vh) { a { height: 1vh } }')).toBe(
    '@container /* 1vh */ (min-height: 10\\vh) { a { height: calc(1 * var(--dsh-vh, 8px)) } }',
  )
  expect(rewrite('@property --h { syntax: "<length>"; initial-value: 10vh; x: { 1vh } } a { height: 1vh }')).toBe(
    '@property --h { syntax: "<length>"; initial-value: 10vh; x: { 1vh } } a { height: calc(1 * var(--dsh-vh, 8px)) }',
  )
  expect(rewrite('@property --h { initial-value: 10vh')).toBe('@property --h { initial-value: 10vh')
  expect(rewrite('@import "a.css" screen and (min-height: 1vh); a{height:1vh}')).toBe('@import "a.css" screen and (min-height: 1vh); a{height:calc(1 * var(--dsh-vh, 8px))}')
  expect(rewrite('@layer base, 1vh')).toBe('@layer base, 1vh')
  expect(rewrite('@PROPERTY --h; a{height:1vh}')).toBe('@PROPERTY --h; a{height:calc(1 * var(--dsh-vh, 8px))}')
})

it('returns its input for text without viewport units, and rewrites its own output to itself', () => {
  const css = 'a{color:red}'
  expect(rewrite(css)).toBe(css)
  const once = rewrite('a{height:100vh;width:calc(100vw - 2vmin)}')
  expect(rewrite(once)).toBe(once)
  expect(rewriteViewportUnits('1vmin 1vmax', { width: 375, height: 667 })).toBe('calc(1 * var(--dsh-vmin, 3.75px)) calc(1 * var(--dsh-vmax, 6.67px))')
})
