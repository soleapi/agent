/**
 * Data behind the library thumbnails: the preview of an artifact's first board, a cache that reads a snapshot again
 * only when the artifact's newest version changes, and the slots that limit how many live page miniatures are mounted
 * and how many load at once.
 */
import type { ArtifactBoard, ArtifactSnapshot } from '@deepseek-ai/dsh-artifacts/types'
import { fontsOfText, loadFrameFonts, svgWithFonts, type FrameFontName, type FrameFontStyles } from './frame/fonts.ts'

/**
 * Thumbnail area in CSS pixels in the library's narrowest column, which a miniature assumes until it measures its own:
 * `.thumb` in `LibraryPage.module.css` is 16:10 and, through the grid's 240px columns, at least this wide.
 */
export const THUMBNAIL_BOX = { width: 236, height: 147.5 } as const

/** Text lines a Markdown excerpt keeps besides its heading. */
const EXCERPT_LINES = 6
/** Longest excerpt line kept, in characters. */
const EXCERPT_CHARS = 160

/**
 * What a thumbnail shows for the first board of a version:
 *
 * - `svg`: the image as a `data:` URL, which an `img` element renders without running its scripts, carrying the bundled
 *   fonts it names.
 * - `markdown`: the document's first heading and its first text lines.
 * - `html`: the board and the version's files, which a read-only miniature frame renders.
 */
export type ThumbnailPreview =
  | { readonly kind: 'svg'; readonly url: string }
  | { readonly kind: 'markdown'; readonly heading: string | undefined; readonly lines: readonly string[] }
  | { readonly kind: 'html'; readonly board: ArtifactBoard & { readonly kind: 'html' }; readonly files: ReadonlyMap<string, string> }

/** A version's first board in canvas reading order, the version's files, and the board's entry text. */
function firstBoard(snapshot: ArtifactSnapshot): { board: ArtifactBoard; files: Map<string, string>; entry: string } {
  const [board] = snapshot.version.boards
  if (board === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no boards`)
  const files = new Map(snapshot.files.map(file => [file.path, file.text]))
  const entry = files.get(board.entry)
  if (entry === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no entry file ${board.entry}`)
  return { board, files, entry }
}

/**
 * Bundled fonts the preview of a version's first board must carry itself: those an SVG board names. A page miniature
 * loads its own fonts, and a Markdown excerpt uses none.
 * @param snapshot - the version with its files.
 * @returns the fonts, in catalog order.
 * @throws Error when the version has no board or lacks the board's entry file.
 */
export function thumbnailFonts(snapshot: ArtifactSnapshot): FrameFontName[] {
  const { board, entry } = firstBoard(snapshot)
  return board.kind === 'svg' ? fontsOfText(entry) : []
}

/**
 * Build the preview of a version's first board in canvas reading order.
 * @param snapshot - the version with its files.
 * @param fonts - loaded stylesheets of the fonts `thumbnailFonts` names.
 * @returns the preview.
 * @throws Error when the version has no board or lacks the board's entry file.
 */
export function thumbnailPreview(snapshot: ArtifactSnapshot, fonts: FrameFontStyles = {}): ThumbnailPreview {
  const { board, files, entry } = firstBoard(snapshot)
  switch (board.kind) {
    case 'svg':
      return { kind: 'svg', url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgWithFonts(entry, fonts))}` }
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

/** Where a page miniature sits in its thumbnail: scaled about its top-left corner, then moved right by `left`. */
export interface ThumbnailFill {
  /** Scale factor of the board rendered at its own size. */
  readonly scale: number
  /** Horizontal offset of the scaled board in CSS pixels; 0 or negative, so the board covers the thumbnail across. */
  readonly left: number
}

/**
 * Place a board, rendered at its own width and height, so it fills the thumbnail with no empty band: it fills the
 * thumbnail's width and shows from its top edge, with the rest cropped below; a board too short to reach the
 * thumbnail's bottom at that scale is enlarged to fill the height instead and cropped equally left and right.
 * @param board - board size in CSS pixels.
 * @param box - thumbnail size in CSS pixels.
 * @returns the scale and horizontal offset.
 */
export function thumbnailFill(board: Pick<ArtifactBoard, 'width' | 'height'>, box: { readonly width: number; readonly height: number }): ThumbnailFill {
  const scale = Math.max(box.width / board.width, box.height / board.height)
  return { scale, left: (box.width - board.width * scale) / 2 }
}

/**
 * First letter of a title, upper-cased, for the tile a card shows before its thumbnail.
 * @param title - artifact title.
 * @returns the first character (a whole code point) after leading spaces, or undefined for a blank title.
 */
export function titleInitial(title: string): string | undefined {
  const [first] = title.trim()
  return first?.toLocaleUpperCase()
}

/**
 * Thumbnail previews of the library's artifacts, one per artifact for its newest version, with the fonts an SVG preview
 * names. A preview is read again only when the requested version differs from the cached one; a failed read or font
 * load is forgotten so the next request retries.
 */
export class PreviewCache {
  private readonly entries = new Map<string, { readonly head: number; readonly preview: Promise<ThumbnailPreview> }>()

  /**
   * @param load - reads one version of an artifact with its files.
   * @param loadFonts - loads bundled fonts; the Client chunks unless a caller supplies others.
   */
  constructor(
    private readonly load: (id: string, version: number) => Promise<ArtifactSnapshot>,
    private readonly loadFonts: (names: readonly FrameFontName[]) => Promise<FrameFontStyles> = loadFrameFonts,
  ) {}

  /**
   * Preview of one version of an artifact.
   * @param id - artifact id.
   * @param head - the artifact's newest version number.
   * @returns the cached preview for that version, or a new read; rejects when the version cannot be read or shown, or
   *   its fonts do not load.
   */
  get(id: string, head: number): Promise<ThumbnailPreview> {
    const known = this.entries.get(id)
    if (known?.head === head) return known.preview
    const entry = {
      head,
      preview: this.load(id, head).then(async snapshot => thumbnailPreview(snapshot, await this.loadFonts(thumbnailFonts(snapshot)))),
    }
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

/** One request for a thumbnail slot. */
export interface SlotHolder {
  /** Called each time the holder gets a slot, possibly before `request` returns. */
  readonly start: () => void
  /** Called when a lowered limit or a nearer waiting holder takes the slot back; the holder waits for a slot again. */
  readonly stop: () => void
  /** The holder's current distance from the view in CSS pixels; a free slot goes to the nearest waiting holder. */
  readonly distance: () => number
}

/** One request with its place in the pool. */
interface SlotEntry {
  readonly holder: SlotHolder
}

/**
 * Bounded slots for live page miniatures, one pool for those mounted and one for those loading. At most `limit`
 * holders hold a slot at any time, also right after the limit is lowered; a free slot goes to the waiting holder
 * nearest the view, the earliest request among equally near ones, and a holder nearer the view than the farthest
 * holder of a slot takes that slot as soon as it asks or the holders are measured again. Holders inside the view are
 * all at distance 0, so none of them takes a slot from another. A limit of 0 grants no slot, so every request waits.
 */
export class ThumbnailSlots {
  private readonly running = new Set<SlotEntry>()
  private readonly waiting: SlotEntry[] = []

  /** @param limit - most holders at once. */
  constructor(private limit: number) {}

  /**
   * Change the number of slots. A raised limit starts the nearest waiting holders at once; a lowered one takes the
   * slots of the holders farthest from the view back at once, and they wait again.
   * @param limit - most holders at once.
   */
  setLimit(limit: number): void {
    this.limit = limit
    while (this.running.size > limit) this.takeBack(this.farthest())
    this.pump()
  }

  /**
   * Measure the holders again after the view moved: while a waiting holder is nearer the view than the farthest
   * holder of a slot, that slot is taken back and given to the waiting holder.
   */
  rebalance(): void {
    while (this.running.size > 0 && this.waiting.length > 0) {
      const far = this.farthest()
      const near = this.nearest()
      if (near.holder.distance() >= far.holder.distance()) return
      this.takeBack(far)
      this.grant(near)
    }
  }

  /**
   * Ask for a slot. Without a free slot, a request nearer the view than the farthest holder of a slot takes that slot
   * at once, so a card in view never waits behind one outside it.
   * @param holder - called when the slot is granted and when it is taken back, and measured for order.
   * @returns the release, which frees a held slot or withdraws a waiting request; later calls do nothing.
   */
  request(holder: SlotHolder): () => void {
    const entry: SlotEntry = { holder }
    this.waiting.push(entry)
    this.pump()
    this.rebalance()
    return () => {
      if (this.running.delete(entry)) { this.pump(); return }
      const index = this.waiting.indexOf(entry)
      if (index >= 0) this.waiting.splice(index, 1)
    }
  }

  private pump(): void {
    while (this.running.size < this.limit && this.waiting.length > 0) this.grant(this.nearest())
  }

  /** The waiting holder nearest the view; the earliest request among equally near ones. */
  private nearest(): SlotEntry {
    return this.waiting.reduce((near, entry) => entry.holder.distance() < near.holder.distance() ? entry : near)
  }

  /** The holder of a slot farthest from the view; the one granted last among equally far ones. */
  private farthest(): SlotEntry {
    return [...this.running].reduce((far, entry) => entry.holder.distance() >= far.holder.distance() ? entry : far)
  }

  private grant(entry: SlotEntry): void {
    this.waiting.splice(this.waiting.indexOf(entry), 1)
    this.running.add(entry)
    entry.holder.start()
  }

  private takeBack(entry: SlotEntry): void {
    this.running.delete(entry)
    this.waiting.push(entry)
    entry.holder.stop()
  }
}

/**
 * Distance of a box from the window's visible area.
 * @param box - the box's position relative to the visible area, as `getBoundingClientRect` reports it.
 * @param view - the visible area's size.
 * @returns 0 for a box that overlaps the visible area, otherwise the gap in CSS pixels.
 */
export function viewDistance(box: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>, view: { readonly width: number; readonly height: number }): number {
  return Math.hypot(Math.max(0, box.left - view.width, -box.right), Math.max(0, box.top - view.height, -box.bottom))
}
