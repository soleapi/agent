/** The notices check accepts a non-permissive runtime license only for the package identities authorized at those terms. */
import { expect, it } from 'vitest'
import { assertRuntimeLicenses } from './gen-third-party-notices.ts'

it('accepts the bundled font packages at OFL-1.1 and no other package or license under that authorization', () => {
  expect(() => { assertRuntimeLicenses([
    { name: '@fontsource-variable/archivo', license: 'OFL-1.1' },
    { name: '@fontsource-variable/inter', license: 'OFL-1.1' },
    { name: '@fontsource-variable/inter-tight', license: 'OFL-1.1' },
    { name: '@fontsource-variable/jetbrains-mono', license: 'OFL-1.1' },
    { name: '@fontsource-variable/libre-franklin', license: 'OFL-1.1' },
    { name: 'react', license: 'MIT' },
  ]) }).not.toThrow()
  expect(() => { assertRuntimeLicenses([{ name: '@fontsource-variable/roboto', license: 'OFL-1.1' }]) })
    .toThrow('@fontsource-variable/roboto (OFL-1.1) is not a permissive license')
  expect(() => { assertRuntimeLicenses([{ name: '@fontsource-variable/inter', license: 'GPL-3.0' }]) })
    .toThrow('@fontsource-variable/inter (GPL-3.0) is not a permissive license')
})
