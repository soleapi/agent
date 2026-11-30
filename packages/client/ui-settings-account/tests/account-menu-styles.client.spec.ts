/** Account-owned sidebar entry geometry and menu row sizing. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/AccountMenu.module.css', import.meta.url), 'utf8')
const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/[[\]().'=]/g, '\\$&')}\\s*\\{([^}]+)\\}`))?.[1]

it('fills the settings carrier without fixing its width', () => {
  expect(rule('.root')).toMatch(/flex: 1;[^}]*min-width: 0;/)
})

it('sizes the signed-in entry as a 52px row and the collapsed entry as a 44px square, padding included', () => {
  const trigger = rule('.trigger')
  expect(trigger).toContain('box-sizing: border-box;')
  expect(trigger).toContain('min-height: 52px;')
  expect(rule(".trigger[data-collapsed='true']")).toMatch(/width: 44px;[^}]*height: 44px;/)
})

it('gives menu rows a 36px minimum height on the shared radius scale', () => {
  expect(rule(".list [role='menuitem']")).toMatch(/min-height: 36px;[^}]*border-radius: var\(--dsw-radius-sm\);/)
})
