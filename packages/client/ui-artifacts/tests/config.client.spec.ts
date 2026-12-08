/** The Host entry validates the library limits it syncs to the browser. */
import { expect, it } from 'vitest'
import { Config } from '../src/index.ts'

it('loads four page thumbnails at once by default and accepts 1 to 16', () => {
  expect(Config({}).thumbnailLoads.get()).toBe(4)
  expect(Config({ thumbnailLoads: 1 }).thumbnailLoads.get()).toBe(1)
  expect(Config({ thumbnailLoads: 16 }).thumbnailLoads.get()).toBe(16)
  for (const thumbnailLoads of [0, -1, 1.5, 17, Number.NaN]) expect(() => Config({ thumbnailLoads })).toThrow()
})
