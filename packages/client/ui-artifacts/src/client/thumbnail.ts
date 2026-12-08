/**
 * Data behind the library thumbnails: the preview of an artifact's first board, a cache that reads a snapshot again
 * only when the artifact's newest version changes, and the queue that limits how many live page miniatures load at once.
 */
import type { ArtifactBoard, ArtifactSnapshot } from '@deepseek-ai/dsh-artifacts/types'

/** Smallest thumbnail area in CSS pixels: `.thumb` in `LibraryPage.module.css` is this tall and at least this wide. */
export const THUMBNAIL_BOX = { width: 236, height: 120 } as const

/** Text lines a Markdown excerpt keeps besides its heading. */
const EXCERPT_LINES = 6
/** Longest excerpt line kept, in characters. */
const EXCERPT_CHARS = 160

/**
 * What a thumbnail shows for the first board of a version:
 *
 * - `svg`: the image as a `data:` URL, which an `img` element renders without running its scripts.
 * - `markdown`: the document's first heading and its first text lines.
 * - `html`: the board and the version's files, which a read-only miniature frame renders.
 */
export type ThumbnailPreview =
  | { readonly kind: 'svg'; readonly url: string }
  | { readonly kind: 'markdown'; readonly heading: string | undefined; readonly lines: readonly string[] }
  | { readonly kind: 'html'; readonly board: ArtifactBoard & { readonly kind: 'html' }; readonly files: ReadonlyMap<string, string> }

/**
 * Build the preview of a version's first board in canvas reading order.
 * @param snapshot - the version with its files.
 * @returns the preview.
 * @throws Error when the version has no board or lacks the board's entry file.
 */
export function thumbnailPreview(snapshot: ArtifactSnapshot): ThumbnailPreview {
  const [board] = snapshot.version.boards
  if (board === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no boards`)
  const files = new Map(snapshot.files.map(file => [file.path, file.text]))
  const entry = files.get(board.entry)
  if (entry === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no entry file ${board.entry}`)
  switch (board.kind) {
    case 'svg':
      return { kind: 'svg', url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(entry)}` }
    case 'markdown':
      return { kind: 'markdown', ...markdownExcerpt(entry) }
    case 'html':
      return { kind: 'html', board: { ...board, kind: 'html' }, files }
  }
}

/**
 * The start of a Markdown document as plain text: its first ATX heading and the first text lines, without front
 * matter, code blocks, rules, table separators, and inline markup.
 * @param text - Markdown source.
 * @returns the heading, if any, and up to six lines of at most 160 characters.
 */
export function markdownExcerpt(text: string): { heading: string | undefined; lines: string[] } {
  let heading: string | undefined
  const lines: string[] = []
  let fenced = false
  for (const raw of text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '').split(/\r?\n/u)) {
    const line = raw.trim()
    if (/^(?:```|~~~)/u.test(line)) { fenced = !fenced; continue }
    if (fenced || line === '' || /^(?:[-*_]\s*){3,}$/u.test(line) || /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/u.test(line)) continue
    const title = /^#{1,6}\s+(.*?)(?:\s+#+)?$/u.exec(line)?.[1]
    const plain = inlineText(title ?? line)
    if (plain === '') continue
    if (title !== undefined && heading === undefined) { heading = plain; continue }
    lines.push(plain.slice(0, EXCERPT_CHARS))
    if (lines.length === EXCERPT_LINES) break
  }
  return { heading, lines }
}

/** One Markdown line without its block markers, inline markup, and HTML tags. */
function inlineText(line: string): string {
  return line
    .replace(/^(?:>\s*)+/u, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/u, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]*>/gu, '')
    .replace(/[*_`~]+/gu, '')
    .replace(/\s*\|\s*/gu, ' ')
    .trim()
}

/**
 * Scale that fits a board whole into the thumbnail area, never enlarging it.
 * @param board - board size in CSS pixels.
 * @returns the scale factor.
 */
export function thumbnailScale(board: Pick<ArtifactBoard, 'width' | 'height'>): number {
  return Math.min(1, THUMBNAIL_BOX.width / board.width, THUMBNAIL_BOX.height / board.height)
}

/**
 * Thumbnail previews of the library's artifacts, one per artifact for its newest version. A preview is read again
 * only when the requested version differs from the cached one; a failed read is forgotten so the next request retries.
 */
export class PreviewCache {
  private readonly entries = new Map<string, { readonly head: number; readonly preview: Promise<ThumbnailPreview> }>()

  /** @param load - reads one version of an artifact with its files. */
  constructor(private readonly load: (id: string, version: number) => Promise<ArtifactSnapshot>) {}

  /**
   * Preview of one version of an artifact.
   * @param id - artifact id.
   * @param head - the artifact's newest version number.
   * @returns the cached preview for that version, or a new read; rejects when the version cannot be read or shown.
   */
  get(id: string, head: number): Promise<ThumbnailPreview> {
    const known = this.entries.get(id)
    if (known?.head === head) return known.preview
    const entry = { head, preview: this.load(id, head).then(thumbnailPreview) }
    this.entries.set(id, entry)
    entry.preview.catch((_error: unknown) => {
      // The requesting thumbnail shows its placeholder; forgetting the entry lets a later request retry.
      if (this.entries.get(id) === entry) this.entries.delete(id)
    })
    return entry.preview
  }

  /**
   * Forget the previews of artifacts the library no longer lists.
   * @param ids - ids the library lists.
   */
  retain(ids: ReadonlySet<string>): void {
    for (const id of [...this.entries.keys()]) {
      if (!ids.has(id)) this.entries.delete(id)
    }
  }
}

/**
 * First-come slots for loading live miniatures. At most `limit` holders run at once; later requests wait in order and
 * start as holders release their slots.
 */
export class LoadSlots {
  private running = 0
  private readonly waiting: (() => void)[] = []

  /** @param limit - most holders at once, at least 1. */
  constructor(private limit: number) {}

  /** Holders currently running. */
  get active(): number { return this.running }

  /** Requests waiting for a slot. */
  get queued(): number { return this.waiting.length }

  /**
   * Change the number of slots; a raised limit starts waiting requests at once, and a lowered one takes effect as
   * running holders release their slots.
   * @param limit - most holders at once, at least 1.
   */
  setLimit(limit: number): void {
    this.limit = limit
    this.pump()
  }

  /**
   * Ask for a slot.
   * @param start - called once when the slot is granted, possibly before this method returns.
   * @returns the release, which frees a granted slot or withdraws a waiting request; later calls do nothing.
   */
  request(start: () => void): () => void {
    let state: 'waiting' | 'running' | 'released' = 'waiting'
    const grant = (): void => {
      state = 'running'
      this.running += 1
      start()
    }
    this.waiting.push(grant)
    this.pump()
    return () => {
      if (state === 'running') {
        this.running -= 1
        this.pump()
      } else if (state === 'waiting') {
        this.waiting.splice(this.waiting.indexOf(grant), 1)
      }
      state = 'released'
    }
  }

  private pump(): void {
    while (this.running < this.limit) {
      const next = this.waiting.shift()
      if (next === undefined) return
      next()
    }
  }
}
