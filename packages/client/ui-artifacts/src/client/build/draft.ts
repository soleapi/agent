/**
 * Draft boards of a running call: the html boards whose entry the call is writing whole, laid out as the published
 * version will lay them out, each with the text written so far. An `artifact_create` call drafts every html board it
 * names as soon as it names it, with an empty page until it reaches the board's entry, or, before it names boards, the
 * board the Host makes for an artifact without boards once it writes that board's entry; an `artifact_edit` call
 * drafts each html board whose entry it writes whole with `write`, at the board's place in the version it edits. Edits by
 * `old_text` and `new_text` draft nothing; their changes are replayed once the version is published.
 */
import type { ArtifactBoard, ArtifactBoardDefaults, BoardKind } from '@deepseek-ai/dsh-artifacts/types'
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { libraryOfScript } from '../frame/libraries.ts'
import { items } from '../live-call.ts'

/** Size and spacing the Host gives boards whose call omits them; see the Host's `boardDefaults` Remote method. */
export type BoardDefaults = ArtifactBoardDefaults

/** One board drawn while its entry is written. */
export interface DraftBoard extends ArtifactBoard {
  /** The entry's text so far; empty before the call reaches it. */
  readonly text: string
  /**
   * Whether the page builds itself by script, so its static text shows nothing: its body has no content yet scripts
   * exist, judged once the entry's text is complete. Such a board's build is replayed after publication.
   */
  readonly scriptBuilt: boolean
}

/** The draft boards of a call, and what they need beside their entries. */
export interface CallDraft {
  readonly boards: readonly DraftBoard[]
  /** Text of every file written so far, with the files of the edited version under them; stylesheets come from here. */
  readonly files: ReadonlyMap<string, string>
  /** Path of the file being written now. */
  readonly writing: string | undefined
}

/** Board fields as the model writes them, each possibly not streamed yet. */
export interface PartialBoard {
  readonly id?: string
  readonly name?: string
  readonly kind?: string
  readonly entry?: string
  readonly width?: number
  readonly height?: number
  readonly x?: number
  readonly y?: number
}

const KINDS: readonly BoardKind[] = ['html', 'svg', 'markdown']
const EXTENSIONS: Readonly<Record<BoardKind, readonly string[]>> = { html: ['.html', '.htm'], svg: ['.svg'], markdown: ['.md', '.markdown'] }

function text(item: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = item[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

function number(item: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = item[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** Boards whose object streamed whole, so a width such as 1280 is never read as its prefix 12. */
function partialBoards(args: ToolArgs): PartialBoard[] {
  return items(args, 'boards', true).map((item) => {
    const values: Record<string, string | number> = {}
    for (const key of ['id', 'name', 'kind', 'entry']) {
      const value = text(item, key)
      if (value !== undefined) values[key] = value
    }
    for (const key of ['width', 'height', 'x', 'y']) {
      const value = number(item, key)
      if (value !== undefined) values[key] = value
    }
    return values
  })
}

/** The kind a board's entry gives it when the call has not named one yet. */
function kindOf(entry: string): BoardKind | undefined {
  const lower = entry.toLowerCase()
  return KINDS.find(kind => EXTENSIONS[kind].some(extension => lower.endsWith(extension)))
}

/**
 * Lay boards out where the canvas shows them once the call publishes, as the Host's `layOutBoards` does: a board in
 * `shown` keeps the value shown there for each of `width`, `height`, `x`, and `y` the call omits; a new board takes the
 * default width and height for omitted ones and `y` 0 for an omitted `y`, and without `x` starts one gap to the right
 * of the rightmost right edge of the boards in `shown` and of the boards named before it, or at 0 when that is further
 * left.
 */
function layOut(boards: readonly PartialBoard[], defaults: BoardDefaults, shown: readonly ArtifactBoard[]): ArtifactBoard[] {
  const before = new Map(shown.map(board => [board.id, board]))
  const out: ArtifactBoard[] = []
  const rightEdge = (): number => [...shown, ...out].reduce((edge, board) => Math.max(edge, board.x + board.width + defaults.gap), 0)
  for (const board of boards) {
    if (board.id === undefined || board.entry === undefined) continue
    const kind = KINDS.find(known => known === board.kind) ?? kindOf(board.entry)
    if (kind === undefined) continue
    const was = before.get(board.id)
    out.push({
      id: board.id, name: board.name ?? board.id, kind, entry: board.entry,
      width: board.width ?? was?.width ?? defaults.width, height: board.height ?? was?.height ?? defaults.height,
      x: board.x ?? was?.x ?? rightEdge(), y: board.y ?? was?.y ?? 0,
    })
  }
  return out
}

/** The board the Host makes for a creation without boards: the first html file, `index.html` first. */
function defaultBoard(title: string, paths: readonly string[], defaults: BoardDefaults): ArtifactBoard | undefined {
  for (const kind of KINDS) {
    const matching = paths.filter(path => kindOf(path) === kind)
    const entry = matching.find(path => /^index\.html?$/iu.test(path)) ?? matching[0]
    if (entry !== undefined) return { id: 'main', name: title, kind, entry, width: defaults.width, height: defaults.height, x: 0, y: 0 }
  }
  return undefined
}

/**
 * Whether a page's static text renders nothing because its scripts build it: once the entry is complete, its body,
 * without scripts, has no text and no element that shows something by itself, and the page has a script.
 * @param entry - the entry's path.
 * @param html - the entry's text.
 * @param complete - whether the entry's text is complete.
 * @returns whether the page builds itself.
 */
export function scriptBuilt(entry: string, html: string, complete: boolean): boolean {
  if (/\.[jt]sx$/iu.test(entry)) return true
  if (!complete || !/<script[\s>]/iu.test(html)) return false
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const element of doc.body.querySelectorAll('script, noscript, template, style')) element.remove()
  if (doc.body.textContent.trim() !== '') return false
  return doc.body.querySelector('img, svg, canvas, video, picture, input, button, select, textarea, iframe, object, embed, hr') === null
}

/** Origin the paths of an artifact's files resolve against, as in its frames. */
const FILES = 'https://artifact.invalid/'

/** The artifact path a reference names, or undefined for an address outside the artifact or a malformed one. */
function localPath(reference: string, from: URL): string | undefined {
  if (!URL.canParse(reference, from)) return undefined
  const url = new URL(reference, from)
  if (url.origin !== from.origin) return undefined
  try {
    return decodeURIComponent(url.pathname.slice(1))
  } catch (_malformed) {
    // A malformed percent escape names no file of the artifact.
    return undefined
  }
}

/** References of a stylesheet's `@import` rules. */
function imports(css: string): string[] {
  return [...css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/giu)].map(match => match[1] as string)
}

/**
 * Files of the artifact a page needs to show as it will be published that the files at hand lack: the stylesheets it
 * links with `<link rel="stylesheet">` or imports with `@import`, the stylesheets those import in turn, and, for a page
 * its scripts build, the scripts it loads by `src` other than the bundled libraries. Addresses outside the artifact
 * are not counted.
 * @param entry - the page's path.
 * @param html - the page's text.
 * @param files - text of the files at hand by path.
 * @param built - whether the page builds itself by script (see {@link scriptBuilt}).
 * @returns the missing paths, each once, in the order the page names them.
 */
export function missingFiles(entry: string, html: string, files: ReadonlyMap<string, string>, built: boolean): readonly string[] {
  const base = new URL(entry, FILES)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const named: [string, URL][] = []
  for (const link of doc.querySelectorAll('link[href]')) {
    if ((link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u).includes('stylesheet')) named.push([link.getAttribute('href') as string, base])
  }
  for (const style of doc.querySelectorAll('style')) named.push(...imports(style.textContent).map((reference): [string, URL] => [reference, base]))
  if (built) {
    for (const script of doc.querySelectorAll('script[src]')) {
      const src = script.getAttribute('src') as string
      if (libraryOfScript(src) === undefined) named.push([src, base])
    }
  }
  const missing = new Set<string>()
  const seen = new Set<string>()
  for (let index = 0; index < named.length; index++) {
    const [reference, from] = named[index] as [string, URL]
    const path = localPath(reference, from)
    if (path === undefined || seen.has(path)) continue
    seen.add(path)
    const text = files.get(path)
    if (text === undefined) missing.add(path)
    else if (/\.css$/iu.test(path)) named.push(...imports(text).map((inner): [string, URL] => [inner, new URL(path, FILES)]))
  }
  return [...missing]
}

/**
 * What a running call has written so far, read from its arguments as plain values, so it can be kept and compared
 * outside the render that read it.
 */
export interface CallText {
  readonly toolName: string
  /** The title once the model began writing it. */
  readonly title: string | undefined
  /** For an edit, the id of the artifact it edits once streamed. */
  readonly artifact: string | undefined
  /** Text of each file written so far, in writing order: `files` of a creation, `write` of an edit. */
  readonly written: ReadonlyMap<string, string>
  /** Path of the file written last. */
  readonly writing: string | undefined
  /** Boards the call names whose object streamed whole, so their size and name are final; optional fields may be absent. */
  readonly boards: readonly PartialBoard[]
  /** Whether the argument holding the files is complete, because a later argument began. */
  readonly filesEnded: boolean
  /** Whether an edit changes text by `old_text` and `new_text`, which drafts nothing and is replayed once published. */
  readonly edits: boolean
}

/**
 * Read what a running call has written so far.
 * @param toolName - `artifact_create` or `artifact_edit`.
 * @param args - the call's arguments at their current length.
 * @returns the title, the edited artifact, the files written, the boards named, and whether the files are complete.
 */
export function readCall(toolName: string, args: ToolArgs): CallText {
  const editing = toolName === 'artifact_edit'
  const key = editing ? 'write' : 'files'
  const written = new Map<string, string>()
  let writing: string | undefined
  for (const item of items(args, key)) {
    const path = text(item, 'path')
    if (path === undefined) continue
    written.set(path, typeof item.content === 'string' ? item.content : '')
    writing = path
  }
  const keys = args.keys()
  const at = keys.indexOf(key)
  return {
    toolName, title: args.text('title'), artifact: editing ? args.text('id') : undefined, written, writing,
    boards: partialBoards(args), filesEnded: at >= 0 && at < keys.length - 1, edits: editing && keys.includes('edits'),
  }
}

/**
 * Whether two readings of a call show the same.
 * @param a - one reading.
 * @param b - another reading.
 * @returns true when every field is equal.
 */
export function sameCall(a: CallText, b: CallText): boolean {
  return a.toolName === b.toolName && a.title === b.title && a.artifact === b.artifact && a.writing === b.writing
    && a.filesEnded === b.filesEnded && a.edits === b.edits && JSON.stringify(a.boards) === JSON.stringify(b.boards)
    && a.written.size === b.written.size && [...a.written].every(([path, value]) => b.written.get(path) === value)
}

/**
 * The draft boards of what a call has written.
 * @param call - the call's text so far.
 * @param defaults - the Host's board defaults.
 * @param base - for an edit, the boards of the version it edits where the canvas shows them, with the user's layout over
 *   them, and its files; ignored for a creation.
 * @returns the html boards being written, the files written so far over the base files, and the path being written.
 */
export function draftOf(
  call: CallText,
  defaults: BoardDefaults,
  base?: { readonly boards: readonly ArtifactBoard[]; readonly files: ReadonlyMap<string, string> },
): CallDraft {
  const editing = call.toolName === 'artifact_edit'
  const { written, writing } = call
  const files = new Map([...editing ? base?.files ?? [] : [], ...written])
  let boards: readonly ArtifactBoard[]
  const shown = editing ? base?.boards ?? [] : []
  if (call.boards.some(board => board.id !== undefined && board.entry !== undefined)) boards = layOut(call.boards, defaults, shown)
  else if (editing) boards = shown
  else {
    const fallback = defaultBoard(call.title ?? '', [...written.keys()], defaults)
    boards = fallback === undefined ? [] : [fallback]
  }
  const drafts = boards.flatMap((board): DraftBoard[] => {
    if (board.kind !== 'html') return []
    const html = written.get(board.entry)
    // A board a creation names shows from then on, empty until the call reaches its entry.
    if (html === undefined) return editing ? [] : [{ ...board, text: '', scriptBuilt: scriptBuilt(board.entry, '', false) }]
    // The entry is complete once another file follows it, or the argument after the files began.
    const complete = writing !== board.entry || call.filesEnded
    return [{ ...board, text: html, scriptBuilt: scriptBuilt(board.entry, html, complete) }]
  })
  return { boards: drafts, files, writing }
}

/**
 * Read the draft boards of a running call.
 * @param toolName - `artifact_create` or `artifact_edit`.
 * @param args - the call's arguments at their current length.
 * @param defaults - the Host's board defaults.
 * @param base - for an edit, the boards of the version it edits where the canvas shows them, with the user's layout over
 *   them, and its files; ignored for a creation.
 * @returns the html boards being written, the files written so far over the base files, and the path being written.
 */
export function callDraft(
  toolName: string,
  args: ToolArgs,
  defaults: BoardDefaults,
  base?: { readonly boards: readonly ArtifactBoard[]; readonly files: ReadonlyMap<string, string> },
): CallDraft {
  return draftOf(readCall(toolName, args), defaults, base)
}
