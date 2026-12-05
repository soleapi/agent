/** The local gallery directory: saving, listing, reading, removal, and change notification. */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Gallery, isGalleryId } from '../src/gallery.ts'
import { png } from './fixtures.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function gallery(): Promise<{ store: Gallery; dir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'image-gallery-'))
  roots.push(root)
  const dir = join(root, 'nested')
  return { store: new Gallery(dir), dir }
}

it('lists nothing before the directory exists', async () => {
  expect(await (await gallery()).store.list()).toEqual([])
})

it('saves images with metadata, lists newest first, reads, and removes them', async () => {
  const { store, dir } = await gallery()
  let changes = 0
  const unsubscribe = store.onChange(() => { changes++ })
  const first = await store.save(png(8, 4), 'image/png', { prompt: 'first', model: 'gpt-image-2', family: 'openai', sessionId: 's1' })
  await new Promise(resolve => setTimeout(resolve, 2))
  const second = await store.save(png(2, 2), 'image/png', { prompt: 'second', model: 'gemini', family: 'gemini', aspectRatio: '1:1' })
  expect(isGalleryId(first.id)).toBe(true)
  expect(first).toMatchObject({ prompt: 'first', mediaType: 'image/png', width: 8, height: 4, sessionId: 's1' })
  expect((await store.list()).map(image => image.id)).toEqual([second.id, first.id])
  expect((await store.read(first.id))?.bytes).toEqual(png(8, 4))
  expect(store.fileOf(first)).toBe(join(dir, `${first.id}.png`))
  expect(await store.remove(first.id)).toBe(true)
  expect(await store.remove(first.id)).toBe(false)
  expect(await store.read(first.id)).toBeUndefined()
  expect(changes).toBe(3)
  unsubscribe()
  await store.remove(second.id)
  expect(changes).toBe(3)
  expect(await readdir(dir)).toEqual([])
})

it('skips malformed and foreign metadata and refuses ids of another form', async () => {
  const { store, dir } = await gallery()
  const image = await store.save(png(1, 1), 'image/png', { prompt: 'p', model: 'm', family: 'openai' })
  await writeFile(join(dir, 'img_zz_0000000a.json'), '{not json')
  await writeFile(join(dir, 'img_zz_0000000b.json'), JSON.stringify({ id: 'img_zz_0000000c' }))
  await writeFile(join(dir, 'notes.json'), '{}')
  expect((await store.list()).map(entry => entry.id)).toEqual([image.id])
  expect(await store.get('../etc/passwd')).toBeUndefined()
  await rm(store.fileOf(image))
  expect(await store.read(image.id)).toBeUndefined()
})
