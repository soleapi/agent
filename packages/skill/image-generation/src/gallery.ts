/**
 * Local gallery of generated images: each image is `<id>.<ext>` beside its `<id>.json` metadata in one directory.
 * Metadata is written after the image, so a listed record always has its file.
 */
import { randomBytes } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { EXTENSIONS, dimensionsOf } from './image-bytes.ts'
import type { GalleryImage, GalleryMediaType } from './types.ts'

const ID = /^img_[a-z0-9]+_[a-f0-9]{8}$/u
const FILE_MODE = 0o600
const DIR_MODE = 0o700

const record = z.object({
  id: z.string().regex(ID),
  createdAt: z.number(),
  prompt: z.string(),
  model: z.string(),
  family: z.enum(['openai', 'gemini']),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  bytes: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  aspectRatio: z.string().optional(),
  resolution: z.string().optional(),
  sessionId: z.string().optional(),
  references: z.number().optional(),
})

/** Gallery fields the caller supplies; the store adds the id, time, size, and dimensions. */
export type GalleryEntry = Omit<GalleryImage, 'id' | 'createdAt' | 'mediaType' | 'bytes' | 'width' | 'height'>

/**
 * Whether `id` has the form of a gallery id.
 * @param id - candidate id.
 * @returns true for a well-formed id, whether or not the image exists.
 */
export function isGalleryId(id: string): boolean {
  return ID.test(id)
}

/** Gallery directory with change notification. */
export class Gallery {
  private readonly listeners = new Set<() => void>()

  /** @param root - absolute directory holding the images. */
  constructor(private readonly root: string) {}

  /**
   * Store one image and its metadata.
   * @param bytes - encoded image.
   * @param mediaType - its encoding.
   * @param entry - prompt, model, and request details.
   * @returns the stored record.
   */
  async save(bytes: Uint8Array, mediaType: GalleryMediaType, entry: GalleryEntry): Promise<GalleryImage> {
    const createdAt = Date.now()
    const id = `img_${createdAt.toString(36)}_${randomBytes(4).toString('hex')}`
    const image: GalleryImage = { ...entry, id, createdAt, mediaType, bytes: bytes.byteLength, ...dimensionsOf(bytes, mediaType) }
    await writeFileAtomic(join(this.root, `${id}.${EXTENSIONS[mediaType]}`), bytes, { mode: FILE_MODE, dirMode: DIR_MODE })
    await writeFileAtomic(join(this.root, `${id}.json`), `${JSON.stringify(image)}\n`, { mode: FILE_MODE, dirMode: DIR_MODE })
    this.changed()
    return image
  }

  /**
   * List every readable record, newest first. Unreadable or malformed metadata files are skipped.
   * @returns gallery records.
   */
  async list(): Promise<GalleryImage[]> {
    let names: string[]
    try { names = await readdir(this.root) }
    catch (error) {
      if (codeOf(error) === 'ENOENT') return []
      throw error
    }
    const records = await Promise.all(names.filter(name => name.endsWith('.json') && isGalleryId(name.slice(0, -5)))
      .map(name => this.get(name.slice(0, -5))))
    return records.filter(image => image !== undefined).sort((left, right) => right.createdAt - left.createdAt)
  }

  /**
   * Read one record.
   * @param id - gallery id.
   * @returns the record, or undefined when it is absent or malformed.
   */
  async get(id: string): Promise<GalleryImage | undefined> {
    if (!isGalleryId(id)) return undefined
    let text: string
    try { text = await readFile(join(this.root, `${id}.json`), 'utf8') }
    catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined
      throw error
    }
    let json: unknown
    try { json = JSON.parse(text) as unknown }
    catch (_malformed) {
      // A malformed record is left out of the gallery rather than failing every listing.
      return undefined
    }
    const parsed = record.safeParse(json)
    // Parsed JSON holds no explicit undefined, so each absent optional field is simply missing.
    return parsed.success && parsed.data.id === id ? parsed.data as GalleryImage : undefined
  }

  /**
   * Read one image's bytes.
   * @param id - gallery id.
   * @returns the record and content, or undefined when either file is absent.
   */
  async read(id: string): Promise<{ image: GalleryImage; bytes: Uint8Array } | undefined> {
    const image = await this.get(id)
    if (image === undefined) return undefined
    try { return { image, bytes: new Uint8Array(await readFile(this.fileOf(image))) } }
    catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined
      throw error
    }
  }

  /**
   * Absolute path of one image file.
   * @param image - gallery record.
   * @returns the path the image is stored at.
   */
  fileOf(image: GalleryImage): string {
    return join(this.root, `${image.id}.${EXTENSIONS[image.mediaType]}`)
  }

  /**
   * Delete one image and its metadata; the metadata goes first so the image leaves the listing at once.
   * @param id - gallery id.
   * @returns whether a record existed.
   */
  async remove(id: string): Promise<boolean> {
    const image = await this.get(id)
    if (image === undefined) return false
    await rm(join(this.root, `${id}.json`), { force: true })
    await rm(this.fileOf(image), { force: true })
    this.changed()
    return true
  }

  /**
   * Call `listener` after each save or removal.
   * @param listener - change callback.
   * @returns the unsubscriber.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }
}

function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
