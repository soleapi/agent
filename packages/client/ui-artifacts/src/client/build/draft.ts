/**
 * Draft boards of a running call: the html boards whose entry the call is writing whole, laid out as the published
 * version will lay them out, each with the text written so far. An `artifact_create` call drafts every html board it
 * names, or, before it names boards, the board the Host makes for an artifact without boards; an `artifact_edit` call
 * drafts each html board whose entry it writes whole with `write`, at the board's place in the version it edits. Edits by
 * `old_text` and `new_text` draft nothing; their changes are replayed once the version is published.
 */
import type { ArtifactBoard, BoardKind } from '@deepseek-ai/dsh-artifacts/types'
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { items } from '../live-call.ts'

/** Size and spacing the Host gives boards whose call omits them. */
export interface BoardDefaults {
  readonly width: number
  readonly height: number
  /** Gap between boards placed left to right. */
  readonly gap: number
}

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
interface PartialBoard {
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

function partialBoards(args: ToolArgs): PartialBoard[] {
  return items(args, 'boards').map((item) => {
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
 * Lay boards out as the Host does: omitted sizes take the defaults, and omitted positions run left to right after the
 * boards before, with the gap between them.
 */
function layOut(boards: readonly PartialBoard[], defaults: BoardDefaults): ArtifactBoard[] {
  let nextX = 0
  const out: ArtifactBoard[] = []
  for (const board of boards) {
    if (board.id === undefined || board.entry === undefined) continue
    const kind = KINDS.find(known => known === board.kind) ?? kindOf(board.entry)
    if (kind === undefined) continue
    const width = board.width ?? defaults.width
    const x = board.x ?? nextX
    out.push({
      id: board.id, name: board.name ?? board.id, kind, entry: board.entry,
      width, height: board.height ?? defaults.height, x, y: board.y ?? 0,
    })
    nextX = Math.max(nextX, x + width + defaults.gap)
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

/**
 * Read the draft boards of a running call.
 * @param toolName - `artifact_create` or `artifact_edit`.
 * @param args - the call's arguments at their current length.
 * @param defaults - the Host's board defaults.
 * @param base - for an edit, the boards and files of the version it edits; ignored for a creation.
 * @returns the html boards being written, the files written so far over the base files, and the path being written.
 */
export function callDraft(
  toolName: string,
  args: ToolArgs,
  defaults: BoardDefaults,
  base?: { readonly boards: readonly ArtifactBoard[]; readonly files: ReadonlyMap<string, string> },
): CallDraft {
  const editing = toolName === 'artifact_edit'
  const written = new Map<string, string>()
  let writing: string | undefined
  for (const item of items(args, editing ? 'write' : 'files')) {
    const path = text(item, 'path')
    if (path === undefined) continue
    written.set(path, typeof item.content === 'string' ? item.content : '')
    writing = path
  }
  const files = new Map([...editing ? base?.files ?? [] : [], ...written])
  const named = partialBoards(args)
  let boards: readonly ArtifactBoard[]
  if (named.some(board => board.id !== undefined && board.entry !== undefined)) boards = layOut(named, defaults)
  else if (editing) boards = base?.boards ?? []
  else {
    const fallback = defaultBoard(args.text('title') ?? '', [...written.keys()], defaults)
    boards = fallback === undefined ? [] : [fallback]
  }
  const keys = args.keys()
  const drafts = boards.flatMap((board): DraftBoard[] => {
    const html = written.get(board.entry)
    if (board.kind !== 'html' || html === undefined) return []
    // The entry is complete once another file follows it, or the argument after the files began.
    const complete = writing !== board.entry || keys.indexOf(editing ? 'write' : 'files') < keys.length - 1
    return [{ ...board, text: html, scriptBuilt: scriptBuilt(board.entry, html, complete) }]
  })
  return { boards: drafts, files, writing }
}
