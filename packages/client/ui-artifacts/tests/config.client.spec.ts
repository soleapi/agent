/** The Host entry validates the library limits it syncs to the browser. */
import { expect, it } from 'vitest'
import { Config } from '../src/index.ts'

it('loads four page thumbnails at once by default and accepts 0 to 16', () => {
  expect(Config({}).thumbnailLoads.get()).toBe(4)
  expect(Config({ thumbnailLoads: 0 }).thumbnailLoads.get()).toBe(0)
  expect(Config({ thumbnailLoads: 16 }).thumbnailLoads.get()).toBe(16)
  for (const thumbnailLoads of [-1, 1.5, 17, Number.NaN]) expect(() => Config({ thumbnailLoads })).toThrow()
})

it('shows eight live page thumbnails at once by default and accepts 0 to 32', () => {
  expect(Config({}).liveThumbnails.get()).toBe(8)
  expect(Config({ liveThumbnails: 0 }).liveThumbnails.get()).toBe(0)
  expect(Config({ liveThumbnails: 32 }).liveThumbnails.get()).toBe(32)
  for (const liveThumbnails of [-1, 2.5, 33, Number.NaN]) expect(() => Config({ liveThumbnails })).toThrow()
})
