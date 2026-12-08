/**
 * Local artifact store. File contents are kept once per SHA-256 under `blobs/`; each artifact is a directory under
 * `items/` holding `artifact.json`, one immutable `versions/<n>.json` per version, `storage.json` for its pages'
 * storage, and `layout.json` for the board positions and sizes the user set on the canvas. A version file is written
 * before the `artifact.json` that names it as head, so a listed head always exists. An artifact without `layout.json`,
 * such as one stored before board positions existed, has no user layout; a `layout.json` stored before sizes existed
 * holds positions only and reads unchanged; an Agent's version stored before turns were recorded has no `turn` in its
 * author and reads unchanged. Writes to one artifact are serialized; a deleted artifact's directory moves to `trash/`.
 */
import { createHash, randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { checkPath } from './edit.ts'
import { ArtifactError, ArtifactVersionConflictError } from './error.ts'
import type {
  ArtifactAuthor, ArtifactBoard, ArtifactBoardLayout, ArtifactComment, ArtifactCommentInput, ArtifactFileContent, ArtifactId,
  ArtifactRecord, ArtifactSnapshot, ArtifactStorageWrite, CommentAnchor,
  ArtifactVersion, ArtifactVersionSummary, BlobHash, BoardKind,
} from './types.ts'

const ID = /^art_[a-z0-9]+_[a-f0-9]{8}$/u
const BOARD_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const HASH = /^[a-f0-9]{64}$/u
const FILE_MODE = 0o600
const DIR_MODE = 0o700
const MAX_TITLE = 120
const MAX_BOARD_NAME = 80
const MAX_COORDINATE = 100_000
const MIN_BOARD_SIZE = 120
const MAX_BOARD_SIZE = 4096
const COMMENT_ID = /^c_[a-f0-9]{8}$/u
/** Longest comment text, selector, and snippet. */
const MAX_COMMENT_TEXT = 4000
const MAX_SELECTOR = 500
const MAX_SNIPPET = 200
/** Most comments one artifact keeps, resolved ones included. */
const MAX_COMMENTS = 500
const BOARD_KINDS = ['html', 'svg', 'markdown'] as const satisfies readonly BoardKind[]

/** File extensions a board of each kind renders. */
export const BOARD_EXTENSIONS: Readonly<Record<BoardKind, readonly string[]>> = {
  html: ['.html', '.htm'],
  svg: ['.svg'],
  markdown: ['.md'],
}

/** Size limits of one version and of one artifact's page storage. */
export interface StoreLimits {
  readonly maxFiles: number
  readonly maxFileBytes: number
  readonly maxVersionBytes: number
  readonly maxBoards: number
  readonly storageQuotaBytes: number
}

/** Complete content of a version to publish. */
export interface VersionInput {
  readonly title: string
  readonly boards: readonly ArtifactBoard[]
  /** Path to UTF-8 text; every board entry must be one of these paths. */
  readonly files: ReadonlyMap<string, string>
  readonly author: ArtifactAuthor
  readonly note?: string
  /**
   * Values of the user's board layout the author gave explicitly; publishing drops them and, when it dropped any, adds
   * one to the record's `layoutRevision`.
   */
  readonly replaces?: readonly LayoutReplacement[]
}

/** Which of the user's layout values of one board a version replaces. */
export interface LayoutReplacement {
  readonly board: string
  readonly position: boolean
  readonly width: boolean
  readonly height: boolean
}

/** Where a new artifact came from. */
export interface ArtifactOrigin {
  readonly sessionId?: string
  readonly workspace?: string
}

/** A version's content as an edit starts from it. */
export interface VersionBase {
  readonly artifact: ArtifactRecord
  readonly version: ArtifactVersion
  readonly files: ReadonlyMap<string, string>
}

const boardSchema = z.object({
  id: z.string().regex(BOARD_ID),
  name: z.string(),
  kind: z.enum(BOARD_KINDS),
  entry: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  x: z.number().int(),
  y: z.number().int(),
})

const authorSchema = z.discriminatedUnion('kind', [
  // `turn` is absent on versions stored before turns were recorded.
  z.object({ kind: z.literal('agent'), sessionId: z.string(), callId: z.string(), turn: z.number().int().min(1).optional() }),
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('restore'), from: z.number().int().min(1) }),
])

const artifactIdSchema = z.string().regex(ID).transform(id => brandString<ArtifactId>(id))

const recordSchema = z.object({
  id: artifactIdSchema,
  title: z.string(),
  boards: z.number().int().min(1),
  kinds: z.array(z.enum(BOARD_KINDS)),
  head: z.number().int().min(1),
  sessionId: z.string().optional(),
  workspace: z.string().optional(),
  pinned: z.boolean(),
  openComments: z.number().int().min(0),
  createdAt: z.number(),
  updatedAt: z.number(),
  layoutRevision: z.number().int().min(0).default(0),
})

const versionSchema = z.object({
  artifact: artifactIdSchema,
  version: z.number().int().min(1),
  title: z.string(),
  boards: z.array(boardSchema).min(1),
  files: z.array(z.object({
    path: z.string(), hash: z.string().regex(HASH).transform(hash => brandString<BlobHash>(hash)), bytes: z.number().int().min(0),
  })),
  author: authorSchema,
  note: z.string().optional(),
  createdAt: z.number(),
})

const anchorSchema = z.object({
  x: z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE),
  y: z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE),
  selector: z.string().min(1).max(MAX_SELECTOR).optional(),
  snippet: z.string().max(MAX_SNIPPET).optional(),
}).strict().transform(({ selector, snippet, ...point }): CommentAnchor => ({
  ...point, ...selector === undefined ? {} : { selector }, ...snippet === undefined ? {} : { snippet },
}))

const commentInputSchema = z.object({
  version: z.number().int().min(1),
  board: z.string().regex(BOARD_ID),
  text: z.string().trim().min(1).max(MAX_COMMENT_TEXT),
  anchor: anchorSchema,
}).strict()

const commentSchema = commentInputSchema.extend({
  id: z.string().regex(COMMENT_ID),
  resolved: z.boolean(),
  createdAt: z.number(),
})

const commentsSchema = z.array(commentSchema)

const coordinateSchema = z.number().int().min(-MAX_COORDINATE).max(MAX_COORDINATE)
const boardSizeSchema = z.number().int().min(MIN_BOARD_SIZE).max(MAX_BOARD_SIZE)

/** One board's layout as the Client sends it; an entry without values drops the board's layout. */
const entrySchema = z.object({
  board: z.string().regex(BOARD_ID),
  x: coordinateSchema.optional(),
  y: coordinateSchema.optional(),
  width: boardSizeSchema.optional(),
  height: boardSizeSchema.optional(),
}).strict().refine(entry => (entry.x === undefined) === (entry.y === undefined), { message: 'x and y go together' })
  .transform(({ board, x, y, width, height }): ArtifactBoardLayout => ({
    board,
    ...x === undefined || y === undefined ? {} : { x, y },
    ...width === undefined ? {} : { width },
    ...height === undefined ? {} : { height },
  }))

/** One board's stored layout, which holds at least one value. */
const layoutSchema = entrySchema.refine(entry => Object.keys(entry).length > 1)

/**
 * Validate a stored board layout, keeping each well-formed entry and the last one per board.
 * @param value - parsed `layout.json`, or undefined when absent or malformed.
 * @returns entries by board id, empty when the file is absent or not an array.
 */
function parseLayout(value: unknown): Map<string, ArtifactBoardLayout> {
  const layout = new Map<string, ArtifactBoardLayout>()
  if (!Array.isArray(value)) return layout
  for (const entry of value) {
    const parsed = layoutSchema.safeParse(entry)
    if (parsed.success) layout.set(parsed.data.board, parsed.data)
  }
  return layout
}

/** Entries in board id order. */
function entriesOf(layout: ReadonlyMap<string, ArtifactBoardLayout>): ArtifactBoardLayout[] {
  return [...layout.values()].sort((left, right) => left.board.localeCompare(right.board))
}

/**
 * Drop the user's values a version's author gave explicitly.
 * @param layout - entries by board id, changed in place.
 * @param replaced - the values to drop, by board.
 * @returns whether any value was dropped.
 */
function dropReplaced(layout: Map<string, ArtifactBoardLayout>, replaced: readonly LayoutReplacement[]): boolean {
  let dropped = false
  for (const { board, position, width, height } of replaced) {
    const entry = layout.get(board)
    if (entry === undefined) continue
    const next: ArtifactBoardLayout = {
      board,
      ...position || entry.x === undefined || entry.y === undefined ? {} : { x: entry.x, y: entry.y },
      ...width || entry.width === undefined ? {} : { width: entry.width },
      ...height || entry.height === undefined ? {} : { height: entry.height },
    }
    if (Object.keys(next).length === Object.keys(entry).length) continue
    dropped = true
    if (Object.keys(next).length > 1) layout.set(board, next)
    else layout.delete(board)
  }
  return dropped
}

/**
 * A board at its effective position and size.
 * @param board - a version's board.
 * @param entry - the user's layout entry of that board, if any.
 * @returns the board with the user's values over its own.
 */
export function placeBoard(board: ArtifactBoard, entry: ArtifactBoardLayout | undefined): ArtifactBoard {
  if (entry === undefined) return board
  const { board: _id, ...values } = entry
  return { ...board, ...values }
}

/**
 * Validate stored page storage. Built with `Object.fromEntries` rather than a zod record, which assigns keys and so
 * drops a page key named `__proto__`.
 * @param value - parsed `storage.json`, or undefined when absent or malformed.
 * @returns the page storage, empty when the file is absent or not an object of strings.
 */
function parseStorage(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const entries = Object.entries(value)
  return entries.every((entry): entry is [string, string] => typeof entry[1] === 'string') ? Object.fromEntries(entries) : {}
}

/**
 * Whether `id` has the form of an artifact id.
 * @param id - candidate id.
 * @returns true for a well-formed id, whether or not the artifact exists.
 */
export function isArtifactId(id: string): id is ArtifactId {
  return ID.test(id)
}

/** Artifact directory store with change notification. */
export class ArtifactStore {
  private readonly listeners = new Set<(id: ArtifactId) => void>()
  private readonly queues = new Map<string, Promise<unknown>>()

  /**
   * @param root - absolute directory holding the store.
   * @param limits - size limits enforced on every version and storage write.
   */
  constructor(private readonly root: string, private readonly limits: StoreLimits) {}

  /**
   * Create an artifact with its first version.
   * @param input - content of version 1.
   * @param origin - session and workspace that created it.
   * @returns the stored record and version.
   */
  async create(input: VersionInput, origin: ArtifactOrigin): Promise<{ artifact: ArtifactRecord; version: ArtifactVersion }> {
    const createdAt = Date.now()
    const id = brandString<ArtifactId>(`art_${createdAt.toString(36)}_${randomBytes(4).toString('hex')}`)
    return await this.serialize(id, async () => {
      const version = await this.writeVersion(id, 1, input, createdAt)
      const artifact: ArtifactRecord = {
        id, title: version.title, ...summaryOf(version), head: 1, pinned: false, openComments: 0, createdAt, updatedAt: createdAt,
        layoutRevision: 0,
        ...origin.sessionId === undefined ? {} : { sessionId: origin.sessionId },
        ...origin.workspace === undefined ? {} : { workspace: origin.workspace },
      }
      await this.writeRecord(artifact)
      this.changed(id)
      return { artifact, version }
    })
  }

  /**
   * Publish the next version from the newest one. Nothing is written when `change` throws.
   * @param id - artifact id.
   * @param baseVersion - version the change was made against; it must still be the newest.
   * @param change - derives the next version's content from the base.
   * @returns the updated record and the new version.
   */
  async publish(
    id: string, baseVersion: number, change: (base: VersionBase) => VersionInput | Promise<VersionInput>,
  ): Promise<{ artifact: ArtifactRecord; version: ArtifactVersion }> {
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      const base = await this.base(artifactId)
      if (base.artifact.head !== baseVersion) {
        throw new ArtifactVersionConflictError(`base_version ${String(baseVersion)} is not the newest version of ${id}; the newest is ${String(base.artifact.head)}. Read version ${String(base.artifact.head)} and redo the change on it.`, base.artifact.head)
      }
      const input = await change(base)
      const createdAt = Date.now()
      const version = await this.writeVersion(artifactId, base.artifact.head + 1, input, createdAt)
      let layoutRevision = base.artifact.layoutRevision
      if (input.replaces !== undefined && input.replaces.length > 0) {
        const layout = await this.readLayout(artifactId)
        if (dropReplaced(layout, input.replaces)) {
          await this.writeLayout(artifactId, layout)
          layoutRevision += 1
        }
      }
      const artifact: ArtifactRecord = {
        ...base.artifact, title: version.title, ...summaryOf(version), head: version.version, updatedAt: createdAt, layoutRevision,
      }
      await this.writeRecord(artifact)
      this.changed(artifactId)
      return { artifact, version }
    })
  }

  /**
   * Read one live artifact's record.
   * @param id - artifact id.
   * @returns the record, or undefined when it is absent, deleted, or malformed.
   */
  async get(id: string): Promise<ArtifactRecord | undefined> {
    if (!isArtifactId(id)) return undefined
    const json = await readJson(join(this.itemDir(id), 'artifact.json'))
    const parsed = recordSchema.safeParse(json)
    // Parsed JSON holds no explicit undefined, so each absent optional field is simply missing.
    return parsed.success && parsed.data.id === id ? parsed.data as ArtifactRecord : undefined
  }

  /**
   * List every readable live artifact, most recently updated first. Malformed records are skipped.
   * @returns artifact records.
   */
  async list(): Promise<ArtifactRecord[]> {
    let names: string[]
    try { names = await readdir(join(this.root, 'items')) }
    catch (error) {
      if (codeOf(error) === 'ENOENT') return []
      throw error
    }
    const records = await Promise.all(names.filter(isArtifactId).map(async name => await this.get(name)))
    return records.filter(record => record !== undefined).sort((left, right) => right.updatedAt - left.updatedAt)
  }

  /**
   * Read one version's metadata.
   * @param id - artifact id.
   * @param version - version number; the newest when omitted.
   * @returns the version.
   */
  async version(id: string, version?: number): Promise<ArtifactVersion> {
    const artifact = await this.require(id)
    const number = version ?? artifact.head
    if (!Number.isInteger(number) || number < 1 || number > artifact.head) {
      throw new ArtifactError(`${id} has versions 1 to ${String(artifact.head)}; there is no version ${String(number)}.`, 'ARTIFACT_NOT_FOUND')
    }
    const json = await readJson(join(this.itemDir(artifact.id), 'versions', `${String(number)}.json`))
    const parsed = versionSchema.safeParse(json)
    if (!parsed.success || parsed.data.artifact !== artifact.id || parsed.data.version !== number) {
      throw new Error(`artifacts: version ${String(number)} of ${artifact.id} is unreadable`)
    }
    return parsed.data as ArtifactVersion
  }

  /**
   * List one artifact's versions, newest first.
   * @param id - artifact id.
   * @returns version summaries.
   */
  async versions(id: string): Promise<ArtifactVersionSummary[]> {
    const artifact = await this.require(id)
    const summaries: ArtifactVersionSummary[] = []
    for (let number = artifact.head; number >= 1; number--) {
      const version = await this.version(artifact.id, number)
      const note = version.note === undefined ? {} : { note: version.note }
      summaries.push({ version: number, author: version.author, createdAt: version.createdAt, ...note })
    }
    return summaries
  }

  /**
   * Read one version with every file's text and the user's board layout.
   * @param id - artifact id.
   * @param version - version number; the newest when omitted.
   * @returns the record, the version as stored, its files in version order, and the layout (see {@link placeBoard}).
   */
  async snapshot(id: string, version?: number): Promise<ArtifactSnapshot> {
    const snapshot = await this.storedSnapshot(id, version)
    return { ...snapshot, layout: entriesOf(await this.readLayout(snapshot.artifact.id)) }
  }

  /**
   * Read the board layout the user set on the canvas.
   * @param id - artifact id.
   * @returns one entry per board the user moved or resized, in board id order; it may name boards the newest version
   *   no longer has.
   */
  async layout(id: string): Promise<ArtifactBoardLayout[]> {
    const artifact = await this.require(id)
    return entriesOf(await this.readLayout(artifact.id))
  }

  /**
   * Replace the user's layout of some boards for every version without publishing one, in one write: an entry with
   * values becomes the board's layout, and an entry with only its board id drops it, so the version's own position and
   * size apply again. The record's `layoutRevision` grows by one and its `updatedAt` stays, so the change does not
   * reorder the library.
   * @param id - artifact id.
   * @param entries - untrusted entries from the Client, validated here, applied in order; each board must be in the
   *   newest version.
   * @returns the whole layout after the change.
   */
  async arrange(id: string, entries: readonly ArtifactBoardLayout[]): Promise<ArtifactBoardLayout[]> {
    const parsed = z.array(entrySchema).min(1).max(this.limits.maxBoards).safeParse(entries)
    if (!parsed.success) {
      throw new ArtifactError(`Invalid board layout: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}.`, 'ARTIFACT_INVALID_REQUEST')
    }
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      const head = await this.version(artifactId)
      const missing = parsed.data.find(entry => !head.boards.some(board => board.id === entry.board))
      if (missing !== undefined) {
        throw new ArtifactError(`Version ${String(head.version)} has no board "${missing.board}".`, 'ARTIFACT_INVALID_REQUEST')
      }
      const layout = await this.readLayout(artifactId)
      for (const entry of parsed.data) {
        if (Object.keys(entry).length > 1) layout.set(entry.board, entry)
        else layout.delete(entry.board)
      }
      await this.writeLayout(artifactId, layout)
      const artifact = await this.require(artifactId)
      await this.writeRecord({ ...artifact, layoutRevision: artifact.layoutRevision + 1 })
      this.changed(artifactId)
      return entriesOf(layout)
    })
  }

  /**
   * Pin or unpin an artifact in the library.
   * @param id - artifact id.
   * @param pinned - new state.
   * @returns the updated record.
   */
  async setPinned(id: string, pinned: boolean): Promise<ArtifactRecord> {
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      const artifact = { ...await this.require(artifactId), pinned, updatedAt: Date.now() }
      await this.writeRecord(artifact)
      this.changed(artifactId)
      return artifact
    })
  }

  /**
   * Read an artifact's comments, oldest first.
   * @param id - artifact id.
   * @returns every comment, resolved ones included.
   */
  async comments(id: string): Promise<ArtifactComment[]> {
    const artifact = await this.require(id)
    return await this.readComments(artifact.id)
  }

  /**
   * Add a comment on one board of one version.
   * @param id - artifact id.
   * @param input - untrusted comment input from the Client, validated here.
   * @returns the stored comment.
   */
  async addComment(id: string, input: ArtifactCommentInput): Promise<ArtifactComment> {
    const parsed = commentInputSchema.safeParse(input)
    if (!parsed.success) throw new ArtifactError(`Invalid comment: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}.`, 'ARTIFACT_INVALID_REQUEST')
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      const version = await this.version(artifactId, parsed.data.version)
      if (!version.boards.some(board => board.id === parsed.data.board)) {
        throw new ArtifactError(`Version ${String(version.version)} has no board "${parsed.data.board}".`, 'ARTIFACT_INVALID_REQUEST')
      }
      const comments = await this.readComments(artifactId)
      if (comments.length >= MAX_COMMENTS) throw new ArtifactError(`An artifact keeps at most ${String(MAX_COMMENTS)} comments.`, 'ARTIFACT_TOO_LARGE')
      const comment: ArtifactComment = { ...parsed.data, id: `c_${randomBytes(4).toString('hex')}`, resolved: false, createdAt: Date.now() }
      await this.writeComments(artifactId, [...comments, comment])
      return comment
    })
  }

  /**
   * Mark comments resolved or open again.
   * @param id - artifact id.
   * @param commentIds - comments to change; every id must exist.
   * @param resolved - new state.
   * @returns every comment after the change.
   */
  async resolveComments(id: string, commentIds: readonly string[], resolved: boolean): Promise<ArtifactComment[]> {
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      const comments = await this.readComments(artifactId)
      const known = new Set(comments.map(comment => comment.id))
      const unknown = commentIds.filter(commentId => !known.has(commentId))
      if (unknown.length > 0) throw new ArtifactError(`No comment ${unknown.join(', ')} on ${artifactId}.`, 'ARTIFACT_NOT_FOUND')
      const targets = new Set(commentIds)
      const next = comments.map(comment => targets.has(comment.id) ? { ...comment, resolved } : comment)
      await this.writeComments(artifactId, next)
      return next
    })
  }

  /**
   * Move an artifact to the trash; its blobs stay for other artifacts that share them.
   * @param id - artifact id.
   * @returns whether a live artifact existed.
   */
  async remove(id: string): Promise<boolean> {
    if (!isArtifactId(id)) return false
    return await this.serialize(id, async () => {
      if (await this.get(id) === undefined) return false
      await mkdir(join(this.root, 'trash'), { recursive: true, mode: DIR_MODE })
      await rename(this.itemDir(id), join(this.root, 'trash', `${id}-${Date.now().toString(36)}`))
      this.changed(id)
      return true
    })
  }

  /**
   * Read the storage the artifact's pages keep, shared by all its versions.
   * @param id - artifact id.
   * @returns key to value.
   */
  async readStorage(id: string): Promise<Record<string, string>> {
    const artifact = await this.require(id)
    return parseStorage(await readJson(join(this.itemDir(artifact.id), 'storage.json')))
  }

  /**
   * Apply writes in order to the artifact's page storage.
   * @param id - artifact id.
   * @param writes - key changes; a null value deletes the key.
   * @returns the stored bytes after the writes.
   */
  async writeStorage(id: string, writes: readonly ArtifactStorageWrite[]): Promise<number> {
    const artifactId = this.requireId(id)
    return await this.serialize(artifactId, async () => {
      // A Map keeps page keys such as `__proto__` ordinary entries.
      const entries = new Map(Object.entries(await this.readStorage(artifactId)))
      for (const write of writes) {
        if (write.value === null) entries.delete(write.key)
        else entries.set(write.key, write.value)
      }
      const text = `${JSON.stringify(Object.fromEntries(entries))}\n`
      const bytes = Buffer.byteLength(text)
      if (bytes > this.limits.storageQuotaBytes) {
        throw new ArtifactError(`Page storage of ${artifactId} would exceed ${String(this.limits.storageQuotaBytes)} bytes.`, 'ARTIFACT_TOO_LARGE')
      }
      await writeFileAtomic(join(this.itemDir(artifactId), 'storage.json'), text, { mode: FILE_MODE, dirMode: DIR_MODE })
      return bytes
    })
  }

  /**
   * Call `listener` after each change to an artifact's record, versions, or existence.
   * @param listener - change callback with the artifact id.
   * @returns the unsubscriber.
   */
  onChange(listener: (id: ArtifactId) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private async base(id: ArtifactId): Promise<VersionBase> {
    const snapshot = await this.storedSnapshot(id)
    return { artifact: snapshot.artifact, version: snapshot.version, files: new Map(snapshot.files.map(file => [file.path, file.text])) }
  }

  /** One version with every file's text, without the user's layout. */
  private async storedSnapshot(id: string, version?: number): Promise<Omit<ArtifactSnapshot, 'layout'>> {
    const artifact = await this.require(id)
    const stored = await this.version(artifact.id, version)
    const files: ArtifactFileContent[] = []
    for (const file of stored.files) files.push({ path: file.path, text: await this.readBlob(file.hash) })
    return { artifact, version: stored, files }
  }

  private async readLayout(id: ArtifactId): Promise<Map<string, ArtifactBoardLayout>> {
    return parseLayout(await readJson(join(this.itemDir(id), 'layout.json')))
  }

  /** Runs inside the artifact's queue. */
  private async writeLayout(id: ArtifactId, layout: ReadonlyMap<string, ArtifactBoardLayout>): Promise<void> {
    await writeFileAtomic(join(this.itemDir(id), 'layout.json'), `${JSON.stringify(entriesOf(layout))}\n`, { mode: FILE_MODE, dirMode: DIR_MODE })
  }

  private async writeVersion(id: ArtifactId, number: number, input: VersionInput, createdAt: number): Promise<ArtifactVersion> {
    const title = input.title.trim()
    if (title === '' || title.length > MAX_TITLE) {
      throw new ArtifactError(`title must be 1 to ${String(MAX_TITLE)} characters.`, 'ARTIFACT_INVALID_REQUEST')
    }
    this.checkFiles(input.files)
    this.checkBoards(input.boards, input.files)
    const files = []
    for (const [path, text] of [...input.files].sort(([left], [right]) => left.localeCompare(right))) {
      files.push({ path, ...await this.writeBlob(text) })
    }
    const version: ArtifactVersion = {
      artifact: id, version: number, title, boards: input.boards.map(board => ({ ...board, name: board.name.trim() })),
      files, author: input.author, createdAt,
      ...input.note === undefined || input.note.trim() === '' ? {} : { note: input.note.trim() },
    }
    await writeFileAtomic(join(this.itemDir(id), 'versions', `${String(number)}.json`), `${JSON.stringify(version)}\n`, { mode: FILE_MODE, dirMode: DIR_MODE })
    return version
  }

  private checkFiles(files: ReadonlyMap<string, string>): void {
    if (files.size === 0) throw new ArtifactError('An artifact needs at least one file.', 'ARTIFACT_INVALID_REQUEST')
    if (files.size > this.limits.maxFiles) {
      throw new ArtifactError(`An artifact version holds at most ${String(this.limits.maxFiles)} files.`, 'ARTIFACT_TOO_LARGE')
    }
    let total = 0
    for (const [path, text] of files) {
      checkPath(path)
      const bytes = Buffer.byteLength(text)
      if (bytes > this.limits.maxFileBytes) {
        throw new ArtifactError(`${path} is ${String(bytes)} bytes; one file holds at most ${String(this.limits.maxFileBytes)}.`, 'ARTIFACT_TOO_LARGE')
      }
      total += bytes
    }
    if (total > this.limits.maxVersionBytes) {
      throw new ArtifactError(`The version is ${String(total)} bytes; one version holds at most ${String(this.limits.maxVersionBytes)}.`, 'ARTIFACT_TOO_LARGE')
    }
  }

  private checkBoards(boards: readonly ArtifactBoard[], files: ReadonlyMap<string, string>): void {
    if (boards.length === 0) throw new ArtifactError('An artifact needs at least one board.', 'ARTIFACT_INVALID_REQUEST')
    if (boards.length > this.limits.maxBoards) {
      throw new ArtifactError(`An artifact version holds at most ${String(this.limits.maxBoards)} boards.`, 'ARTIFACT_TOO_LARGE')
    }
    const ids = new Set<string>()
    for (const board of boards) {
      const label = `Board "${board.id}"`
      if (!BOARD_ID.test(board.id)) throw new ArtifactError(`${label}: id must be lowercase letters, digits, and "-", like "mobile" or "dark-theme".`, 'ARTIFACT_INVALID_REQUEST')
      if (ids.has(board.id)) throw new ArtifactError(`${label}: board ids must be unique.`, 'ARTIFACT_INVALID_REQUEST')
      ids.add(board.id)
      const name = board.name.trim()
      if (name === '' || name.length > MAX_BOARD_NAME) throw new ArtifactError(`${label}: name must be 1 to ${String(MAX_BOARD_NAME)} characters.`, 'ARTIFACT_INVALID_REQUEST')
      if (!files.has(board.entry)) throw new ArtifactError(`${label}: entry "${board.entry}" is not one of the artifact's files.`, 'ARTIFACT_INVALID_REQUEST')
      const extensions = BOARD_EXTENSIONS[board.kind]
      if (!extensions.some(extension => board.entry.toLowerCase().endsWith(extension))) {
        throw new ArtifactError(`${label}: a ${board.kind} board's entry must end with ${extensions.join(' or ')}.`, 'ARTIFACT_INVALID_REQUEST')
      }
      for (const [field, value] of [['width', board.width], ['height', board.height]] as const) {
        if (!Number.isInteger(value) || value < MIN_BOARD_SIZE || value > MAX_BOARD_SIZE) {
          throw new ArtifactError(`${label}: ${field} must be an integer from ${String(MIN_BOARD_SIZE)} to ${String(MAX_BOARD_SIZE)}.`, 'ARTIFACT_INVALID_REQUEST')
        }
      }
      for (const [field, value] of [['x', board.x], ['y', board.y]] as const) {
        if (!Number.isInteger(value) || Math.abs(value) > MAX_COORDINATE) {
          throw new ArtifactError(`${label}: ${field} must be an integer within ±${String(MAX_COORDINATE)}.`, 'ARTIFACT_INVALID_REQUEST')
        }
      }
    }
  }

  private async writeBlob(text: string): Promise<{ hash: BlobHash; bytes: number }> {
    const data = Buffer.from(text, 'utf8')
    const hash = brandString<BlobHash>(createHash('sha256').update(data).digest('hex'))
    const path = this.blobPath(hash)
    if (!await exists(path)) await writeFileAtomic(path, data, { mode: FILE_MODE, dirMode: DIR_MODE })
    return { hash, bytes: data.byteLength }
  }

  /**
   * Append one record to an artifact's page request log, `asks.jsonl` in its directory.
   * @param id - artifact id.
   * @param record - JSON-safe record.
   * @returns after the line is written.
   */
  async appendAsk(id: string, record: object): Promise<void> {
    const artifactId = this.requireId(id)
    await appendFile(join(this.itemDir(artifactId), 'asks.jsonl'), `${JSON.stringify(record)}\n`, { mode: FILE_MODE })
  }

  private async readComments(id: ArtifactId): Promise<ArtifactComment[]> {
    const parsed = commentsSchema.safeParse(await readJson(join(this.itemDir(id), 'comments.json')) ?? [])
    if (!parsed.success) throw new ArtifactError(`The comments of ${id} are unreadable.`, 'ARTIFACT_NOT_FOUND')
    return parsed.data
  }

  /** Write comments and the record's open count together, then notify; runs inside the artifact's queue. */
  private async writeComments(id: ArtifactId, comments: readonly ArtifactComment[]): Promise<void> {
    await writeFileAtomic(join(this.itemDir(id), 'comments.json'), `${JSON.stringify(comments)}\n`, { mode: FILE_MODE, dirMode: DIR_MODE })
    const artifact = await this.require(id)
    await this.writeRecord({ ...artifact, openComments: comments.filter(comment => !comment.resolved).length, updatedAt: Date.now() })
    this.changed(id)
  }

  private async readBlob(hash: BlobHash): Promise<string> {
    return await readFile(this.blobPath(hash), 'utf8')
  }

  private async writeRecord(artifact: ArtifactRecord): Promise<void> {
    await writeFileAtomic(join(this.itemDir(artifact.id), 'artifact.json'), `${JSON.stringify(artifact)}\n`, { mode: FILE_MODE, dirMode: DIR_MODE })
  }

  private async require(id: string): Promise<ArtifactRecord> {
    const artifact = await this.get(id)
    if (artifact === undefined) throw new ArtifactError(`No artifact ${id}. Call artifact_list to find artifact ids.`, 'ARTIFACT_NOT_FOUND')
    return artifact
  }

  private requireId(id: string): ArtifactId {
    if (!isArtifactId(id)) throw new ArtifactError(`No artifact ${id}. Call artifact_list to find artifact ids.`, 'ARTIFACT_NOT_FOUND')
    return id
  }

  private async serialize<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    const settled = next.then(() => {}, () => {})
    this.queues.set(id, settled)
    try { return await next }
    finally {
      if (this.queues.get(id) === settled) this.queues.delete(id)
    }
  }

  private itemDir(id: ArtifactId): string {
    return join(this.root, 'items', id)
  }

  private blobPath(hash: BlobHash): string {
    return join(this.root, 'blobs', hash.slice(0, 2), hash)
  }

  private changed(id: ArtifactId): void {
    for (const listener of this.listeners) listener(id)
  }
}

function summaryOf(version: ArtifactVersion): { boards: number; kinds: BoardKind[] } {
  return { boards: version.boards.length, kinds: [...new Set(version.boards.map(board => board.kind))] }
}

async function readJson(path: string): Promise<unknown> {
  let text: string
  try { text = await readFile(path, 'utf8') }
  catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  }
  catch (_malformed) {
    // A malformed file reads as absent; the schema check of each caller then rejects it.
    return undefined
  }
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true }
  catch (error) {
    if (codeOf(error) === 'ENOENT') return false
    throw error
  }
}

/** Error code of a failed file system call; Node rejects those only with `ErrnoException`. */
function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}
