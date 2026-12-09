/**
 * The artifact view's header stays one row from a 360-pixel panel up: it never wraps, only the mode tabs shrink and
 * ellipsize their labels, and every other control keeps its size at the row's end. The canvas tools bar keeps each
 * label on one line.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const styles = readFileSync(new URL('../src/client/ArtifactView.module.css', import.meta.url), 'utf8')

/** Declarations of one top-level class rule, by property. */
function rule(name: string): ReadonlyMap<string, string> {
  const body = new RegExp(`\\n\\.${name} \\{([^}]*)\\}`, 'u').exec(styles)?.[1]
  if (body === undefined) throw new Error(`no .${name} rule`)
  return new Map(body.split(';').map(line => line.trim()).filter(line => line !== '').map((line) => {
    const [property = '', ...value] = line.split(':')
    return [property.trim(), value.join(':').trim()]
  }))
}

const px = (value: string | undefined): number => Number.parseFloat(value ?? 'NaN')

it('keeps the header on one row and lets only the mode tabs shrink', () => {
  expect(rule('toolbar').get('flex-wrap')).toBe('nowrap')
  expect(rule('modes').get('flex')).toBe('0 1 168px')
  expect(rule('tabLabel').get('white-space')).toBe('nowrap')
  expect(rule('tabLabel').get('text-overflow')).toBe('ellipsis')
  for (const fixed of ['versionButton', 'toolbarEnd', 'iconButton']) expect(rule(fixed).get('flex'), fixed).toBe('none')
  expect(rule('versionButton').get('white-space')).toBe('nowrap')
  expect(rule('toolbarEnd').get('margin-left')).toBe('auto')
})

it('fits the header in a 360-pixel panel with shrunk mode tabs and in a 560-pixel panel with full ones', () => {
  const toolbar = rule('toolbar')
  const [, horizontal] = (toolbar.get('padding') ?? '').split(' ')
  const end = 2 * px(rule('iconButton').get('width')) + px(rule('toolbarEnd').get('gap'))
  // The widest History button: the 14px clock, the French "Historique" measured in 12px text (62), the gap between
  // them, and the button's padding.
  const button = rule('versionButton')
  const [, right = '', , left = ''] = (button.get('padding') ?? '').split(' ')
  const history = 14 + 62 + px(button.get('gap')) + px(right) + px(left)
  const fixed = 2 * px(horizontal) + 2 * px(toolbar.get('gap')) + history + end
  const [, , full] = (rule('modes').get('flex') ?? '').split(' ')
  expect(fixed + px(rule('modes').get('min-width'))).toBeLessThanOrEqual(360)
  expect(fixed + px(full)).toBeLessThanOrEqual(560)
})

it('keeps every label of the canvas tools bar on one line, such as Skip animation in Chinese', () => {
  expect(rule('toolsBar').get('white-space')).toBe('nowrap')
})
