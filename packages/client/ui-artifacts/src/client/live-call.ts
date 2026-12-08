/**
 * What a running `artifact_create` or `artifact_edit` call has written so far, read from its possibly partial
 * arguments. The array arguments stream as raw JSON prefixes, so their items are read with a tolerant parser that
 * keeps every complete or partial value before the end of the text or the first malformed character.
 */
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-conversation/client'

/** Characters of argument growth between the publications that re-render the card while the call streams. */
const RAW_STEP = 64

/** Lines the code tail shows. */
export const TAIL_LINES = 12

/** Longest code tail kept, in UTF-16 units, for files written as a few very long lines. */
const TAIL_CHARS = 4000

/** One file of the call with its text so far. */
export interface LiveFile {
  /** Empty for an edit that names no file, which applies to the entry of the artifact's only board. */
  readonly path: string
  readonly text: string
}

/** Progress of one running call. */
export interface LiveProgress {
  /** Title once the model began writing it. */
  readonly title: string | undefined
  /** Distinct file paths the call names so far, in order. */
  readonly paths: readonly string[]
  /** The file written last, with the text it has so far: file content on creation, replacement or file text on edit. */
  readonly current: LiveFile | undefined
  /** Every file a creation has written so far, for its preview; empty for an edit. */
  readonly files: ReadonlyMap<string, string>
  /**
   * The page a creation's preview shows: the entry of the first html board the call names whose file it has written so
   * far, else `index.html`, else its first HTML file.
   */
  readonly entry: string | undefined
}

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
}

/** A parsed object: null-prototype, so keys such as `__proto__` stay data. */
type PartialObject = Record<string, unknown>

/** Recursive descent over JSON text that may end anywhere or turn malformed; it stops rather than throws. */
class PartialParser {
  /** Objects whose closing brace was read, so none of their members can still grow. */
  readonly closed = new WeakSet<object>()
  private at = 0
  private stopped = false

  constructor(private readonly text: string) {}

  /** Parse one value; undefined when no value begins before the text stops. */
  value(): unknown {
    this.space()
    const c = this.text[this.at]
    if (c === undefined) { this.stopped = true; return undefined }
    if (c === '"') return this.string()
    if (c === '{') return this.object()
    if (c === '[') return this.array()
    return this.scalar()
  }

  /** Whether the text ended or turned malformed; a method, so each read sees the parse that ran before it. */
  private halted(): boolean {
    return this.stopped
  }

  private space(): void {
    while (this.at < this.text.length && ' \n\r\t'.includes(this.text[this.at] as string)) this.at++
  }

  /** Decoded text up to the closing quote, or up to the last complete character when the text stops first. */
  private string(): string {
    let out = ''
    this.at++
    const plain = /[^"\\]+/yu
    while (this.at < this.text.length) {
      plain.lastIndex = this.at
      const run = plain.exec(this.text)
      if (run !== null) {
        out += run[0]
        this.at += run[0].length
        continue
      }
      if (this.text[this.at] === '"') {
        this.at++
        return out
      }
      const kind = this.text[this.at + 1]
      if (kind === 'u') {
        const hex = this.text.slice(this.at + 2, this.at + 6)
        if (!/^[\da-f]{4}$/iu.test(hex)) break
        out += String.fromCharCode(Number.parseInt(hex, 16))
        this.at += 6
        continue
      }
      const decoded = kind === undefined ? undefined : ESCAPES[kind]
      if (decoded === undefined) break
      out += decoded
      this.at += 2
    }
    this.stopped = true
    return out
  }

  private object(): PartialObject {
    const out: PartialObject = Object.create(null) as PartialObject
    this.at++
    for (;;) {
      this.space()
      if (this.text[this.at] === '}') { this.at++; this.closed.add(out); return out }
      if (this.text[this.at] !== '"') { this.stopped = true; return out }
      const key = this.string()
      if (this.halted()) return out
      this.space()
      if (this.text[this.at] !== ':') { this.stopped = true; return out }
      this.at++
      const value = this.value()
      if (value !== undefined) out[key] = value
      if (this.halted()) return out
      if (!this.separator('}')) {
        if (!this.halted()) this.closed.add(out)
        return out
      }
    }
  }

  private array(): unknown[] {
    const out: unknown[] = []
    this.at++
    this.space()
    if (this.text[this.at] === ']') { this.at++; return out }
    for (;;) {
      const value = this.value()
      if (value !== undefined) out.push(value)
      if (this.halted() || !this.separator(']')) return out
    }
  }

  /** Consume `,` and report that more members follow, or the closing character and report the end. */
  private separator(close: string): boolean {
    this.space()
    const c = this.text[this.at]
    if (c === ',') { this.at++; return true }
    if (c === close) { this.at++; return false }
    this.stopped = true
    return false
  }

  private scalar(): unknown {
    const token = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/yu
    token.lastIndex = this.at
    const match = token.exec(this.text)
    if (match === null) { this.stopped = true; return undefined }
    this.at += match[0].length
    const literal = match[0]
    return literal === 'true' ? true : literal === 'false' ? false : literal === 'null' ? null : Number(literal)
  }
}

/**
 * Parse JSON text that may be cut off anywhere or turn malformed. Strings cut off keep their decoded prefix, objects
 * and arrays keep the members parsed before the text stopped, and an incomplete key, escape, or literal is dropped.
 * Never throws.
 * @param text - JSON text, possibly partial or malformed.
 * @returns the value parsed so far; undefined when no value begins.
 */
export function parsePartialJson(text: string): unknown {
  return new PartialParser(text).value()
}

/**
 * Items of an array argument that are objects, as far as they have streamed.
 * @param args - the call's arguments at their current length.
 * @param key - name of the array argument.
 * @param closed - keep only the items whose closing brace streamed, so no field is a prefix of its final value.
 * @returns the object items, each with the fields parsed so far; empty when the argument has not begun.
 */
export function items(args: ToolArgs, key: string, closed = false): Readonly<Record<string, unknown>>[] {
  const raw = args.rawValue(key, { step: RAW_STEP })
  if (raw === undefined) return []
  const parser = new PartialParser(raw)
  const parsed = parser.value()
  const list: readonly unknown[] = Array.isArray(parsed) ? parsed : []
  return list.filter((item): item is PartialObject =>
    typeof item === 'object' && item !== null && !Array.isArray(item) && (!closed || parser.closed.has(item)))
}

function field(item: Readonly<PartialObject>, key: string): string | undefined {
  const value = item[key]
  return typeof value === 'string' ? value : undefined
}

/** The default entry the Host picks for a creation without boards, among the HTML files written so far. */
function htmlEntry(paths: readonly string[]): string | undefined {
  const html = paths.filter(path => /\.html?$/iu.test(path))
  return html.find(path => /^index\.html?$/iu.test(path)) ?? html[0]
}

/**
 * The entry of the first html board a creation names, once the call has written that file. A board whose kind has not
 * streamed yet counts as html when its entry is an HTML file.
 */
function boardEntry(args: ToolArgs, files: ReadonlyMap<string, string>): string | undefined {
  for (const item of items(args, 'boards')) {
    const kind = field(item, 'kind')
    const entry = field(item, 'entry')
    if (entry === undefined || !files.has(entry)) continue
    if (kind === 'html' || (kind === undefined && /\.html?$/iu.test(entry))) return entry
  }
  return undefined
}

/**
 * Read a running call's progress.
 * @param toolName - `artifact_create` or `artifact_edit`.
 * @param args - the call's arguments at their current length.
 * @returns the title, the files named so far, the file written last, and, for a creation, every file and the page its
 *   preview shows.
 */
export function liveProgress(toolName: string, args: ToolArgs): LiveProgress {
  const title = args.text('title')
  if (toolName !== 'artifact_edit') {
    const files = new Map<string, string>()
    let current: LiveFile | undefined
    for (const item of items(args, 'files')) {
      const path = field(item, 'path')
      if (path === undefined) continue
      const text = field(item, 'content') ?? ''
      files.set(path, text)
      current = { path, text }
    }
    const paths = [...files.keys()]
    return { title, paths, current, files, entry: boardEntry(args, files) ?? htmlEntry(paths) }
  }
  const paths = new Set<string>()
  let current: LiveFile | undefined
  // The array the model writes last holds the text being written now.
  const order = args.keys().filter(key => key === 'edits' || key === 'write')
  for (const key of order) {
    for (const item of items(args, key)) {
      const path = field(item, 'path')
      if (path !== undefined) paths.add(path)
      current = { path: path ?? '', text: field(item, key === 'edits' ? 'new_text' : 'content') ?? '' }
    }
  }
  const removed = parsePartialJson(args.rawValue('remove', { step: RAW_STEP }) ?? '')
  if (Array.isArray(removed)) for (const path of removed) if (typeof path === 'string') paths.add(path)
  return { title, paths: [...paths], current, files: new Map(), entry: undefined }
}

/**
 * Count UTF-8 bytes without encoding the text.
 * @param text - any string; a lone surrogate counts as the three bytes of its replacement character.
 * @returns the encoded length.
 */
export function utf8Bytes(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}

/**
 * The end of a text as the code tail shows it.
 * @param text - the file text so far.
 * @returns at most the last {@link TAIL_LINES} lines, cut to the last 4000 characters.
 */
export function codeTail(text: string): string {
  // A trailing newline ends the last line rather than starting an empty one.
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  let start = body.length
  let found = 0
  while (found < TAIL_LINES && start > 0) {
    const newline = body.lastIndexOf('\n', start - 1)
    if (newline < 0) break
    found++
    start = newline
  }
  const tail = found === TAIL_LINES ? body.slice(start + 1) : body
  return tail.length > TAIL_CHARS ? tail.slice(-TAIL_CHARS) : tail
}
