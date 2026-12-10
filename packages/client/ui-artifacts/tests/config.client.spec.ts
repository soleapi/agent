/** The Host entry validates the library and board limits it syncs to the browser. */
import { expect, it } from 'vitest'
import { Config } from '../src/index.ts'
import { ABSENT_PAGE_HEIGHT_LIMIT } from '../src/client/page-height.ts'

it('loads four page thumbnails at once by default and accepts 0 to 16', () => {
  expect(Config({}).thumbnailLoads.get()).toBe(4)
  expect(Config({ thumbnailLoads: 0 }).thumbnailLoads.get()).toBe(0)
  expect(Config({ thumbnailLoads: 16 }).thumbnailLoads.get()).toBe(16)
  for (const thumbnailLoads of [-1, 1.5, 17, Number.NaN]) expect(() => Config({ thumbnailLoads })).toThrow()
})

it('shows twelve live page thumbnails at once by default and accepts 0 to 32', () => {
  expect(Config({}).liveThumbnails.get()).toBe(12)
  expect(Config({ liveThumbnails: 0 }).liveThumbnails.get()).toBe(0)
  expect(Config({ liveThumbnails: 32 }).liveThumbnails.get()).toBe(32)
  for (const liveThumbnails of [-1, 2.5, 33, Number.NaN]) expect(() => Config({ liveThumbnails })).toThrow()
})

it('grows whole-page boards to 20000 pixels by default and accepts 1000 to 100000', () => {
  expect(Config({}).pageHeightLimit.get()).toBe(ABSENT_PAGE_HEIGHT_LIMIT)
  expect(Config({ pageHeightLimit: 1000 }).pageHeightLimit.get()).toBe(1000)
  expect(Config({ pageHeightLimit: 100_000 }).pageHeightLimit.get()).toBe(100_000)
  for (const pageHeightLimit of [999, 1500.5, 100_001, Number.NaN]) expect(() => Config({ pageHeightLimit })).toThrow()
})
