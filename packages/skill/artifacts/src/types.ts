/** JSON-safe artifact records, listings, and Remote failure details of the artifacts plugin. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No live artifact, or no such version of it, has the requested id. */
    'artifacts/not-found': { readonly id: string; readonly version?: number }
    /** A storage write would take the artifact's stored data past its quota. */
    'artifacts/storage-quota': { readonly id: string; readonly quotaBytes: number }
    /** A user change was based on a version that is no longer the newest. */
    'artifacts/conflict': { readonly id: string; readonly head: number }
    /** A user change or comment was refused; the message names the reason. */
    'artifacts/invalid': { readonly id: string }
    /** Page model requests are not configured. */
    'artifacts/ask-disabled': { readonly id: string }
    /** The page made too many model requests in the last minute. */
    'artifacts/rate-limited': { readonly id: string; readonly perMinute: number }
    /** The model request failed; the message names the reason. */
    'artifacts/ask-failed': { readonly id: string }
  }
}

/** Artifact id: `art_<base36 time>_<8 hex>`, stable for the artifact's whole life. */
export type ArtifactId = Branded<'ArtifactId'>

/** SHA-256 of one stored file's bytes, lowercase hex. */
export type BlobHash = Branded<'ArtifactBlobHash'>

/**
 * How the Client renders one board:
 *
 * - `html`: a page; its entry is an HTML document that may reference the artifact's other files by relative path.
 * - `svg`: one SVG image.
 * - `markdown`: one Markdown document.
 */
export type BoardKind = 'html' | 'svg' | 'markdown'

/**
 * One rendered surface of a version. The Client shows a version's boards on a canvas, each at its position, for example
 * a phone and a desktop layout side by side; html and markdown boards grow there to their page's full height. Boards
 * may share files, such as one stylesheet.
 */
export interface ArtifactBoard {
  /** Board id, unique within the version and kept across versions: lowercase letters, digits, and `-`. */
  readonly id: string
  /** Label shown above the board on the canvas. */
  readonly name: string
  readonly kind: BoardKind
  /** Path of the file this board renders. */
  readonly entry: string
  /** Viewport width in CSS pixels. */
  readonly width: number
  /**
   * First-screen height in CSS pixels: the smallest height the board is shown at. On the canvas an html or markdown
   * board grows to its page's height, up to the Client's limit; an svg board and a page whose height follows the
   * frame's keep this height. A board the user shows filling the panel takes the panel's size instead.
   */
  readonly height: number
  /** Left edge on the canvas in CSS pixels. */
  readonly x: number
  /** Top edge on the canvas in CSS pixels. */
  readonly y: number
}

/**
 * How the user laid out one board on the canvas: where they moved it, and the width or height they resized it to for
 * viewing, such as a page tried at 768 pixels wide. It belongs to the artifact rather than to a version: it applies to
 * the board with this id in every version, including restored ones, and each value wins over the version's own until
 * an Agent's edit gives that value explicitly. An entry holds at least one value; entries stored before sizes existed
 * hold only a position.
 */
export interface ArtifactBoardLayout {
  /** Board id. */
  readonly board: string
  /** Left edge on the canvas in CSS pixels; present exactly when `y` is. */
  readonly x?: number
  /** Top edge on the canvas in CSS pixels; present exactly when `x` is. */
  readonly y?: number
  /** Viewport width in CSS pixels, 120 to 4096. */
  readonly width?: number
  /**
   * Viewport height in CSS pixels, 120 to 4096. On the canvas a board with this height keeps it, its page scrolling
   * inside, instead of growing to the page's height.
   */
  readonly height?: number
}

/** Size and spacing of boards whose call omits them, as the Host's Config sets them. */
export interface ArtifactBoardDefaults {
  /** Viewport width of a board without a width, in CSS pixels. */
  readonly width: number
  /** First-screen height of a board without a height, in CSS pixels. */
  readonly height: number
  /** Gap between boards placed left to right without coordinates, in CSS pixels. */
  readonly gap: number
}

/**
 * Who produced a version. An Agent's version carries the number of the Session turn whose tool call published it, so
 * the Client shows consecutive versions of one turn as one change; versions stored before turns were recorded lack
 * `turn`, and each of them is its own change.
 */
export type ArtifactAuthor =
  | { readonly kind: 'agent'; readonly sessionId: string; readonly callId: string; readonly turn?: number }
  | { readonly kind: 'user' }
  | { readonly kind: 'restore'; readonly from: number }

/** One file of a version. Every artifact file is UTF-8 text. */
export interface ArtifactFileEntry {
  /** Relative POSIX path, unique within the version. */
  readonly path: string
  readonly hash: BlobHash
  /** UTF-8 byte length. */
  readonly bytes: number
}

/** Metadata of one artifact; its versions are stored separately. */
export interface ArtifactRecord {
  readonly id: ArtifactId
  /** Title of the newest version. */
  readonly title: string
  /** Number of boards in the newest version. */
  readonly boards: number
  /** Distinct board kinds of the newest version, in board order. */
  readonly kinds: readonly BoardKind[]
  /** Number of the newest version; versions are numbered from 1 without gaps. */
  readonly head: number
  /** Session whose tool call created the artifact, when an Agent created it. */
  readonly sessionId?: string
  /** Absolute working directory of that session, used as the library's workspace filter. */
  readonly workspace?: string
  readonly pinned: boolean
  /** Comments the user left that are not resolved. */
  readonly openComments: number
  /** Unix epoch milliseconds. */
  readonly createdAt: number
  /** Unix epoch milliseconds of the newest version, comment, or metadata change; a board layout change leaves it unchanged. */
  readonly updatedAt: number
  /**
   * Count of changes to the board layout the user set: each layout change the user saves and each version that drops
   * one of the user's values adds one. Records stored before the count existed read as 0.
   */
  readonly layoutRevision: number
}

/** One immutable version of an artifact. */
export interface ArtifactVersion {
  readonly artifact: ArtifactId
  readonly version: number
  readonly title: string
  /** At least one board, in canvas reading order. */
  readonly boards: readonly ArtifactBoard[]
  readonly files: readonly ArtifactFileEntry[]
  readonly author: ArtifactAuthor
  /** What changed, as its author described it. */
  readonly note?: string
  readonly createdAt: number
}

/** One version's file with its text, as the Client renders it. */
export interface ArtifactFileContent {
  readonly path: string
  readonly text: string
}

/** One version with every file's text. */
export interface ArtifactSnapshot {
  readonly artifact: ArtifactRecord
  /** The version as stored, its boards at their own positions and sizes. */
  readonly version: ArtifactVersion
  readonly files: readonly ArtifactFileContent[]
  /**
   * The user's board layout read with the version, in board id order; it may name boards the version lacks. A board's
   * effective position and size are these values over the version's own.
   */
  readonly layout: readonly ArtifactBoardLayout[]
}

/** One entry of a version history listing. */
export interface ArtifactVersionSummary {
  readonly version: number
  readonly author: ArtifactAuthor
  readonly note?: string
  readonly createdAt: number
}

/** One key's change in an artifact's page storage; `value: null` deletes the key. */
export interface ArtifactStorageWrite {
  readonly key: string
  readonly value: string | null
}

/** Where on a board a comment points: the clicked spot in board CSS pixels and, on a page, the element there. */
export interface CommentAnchor {
  /** Distance from the board's left edge. */
  readonly x: number
  /** Distance from the board's top edge, including the page's scroll offset. */
  readonly y: number
  /** CSS selector of the clicked element, when the board is a page. */
  readonly selector?: string
  /** Start of the clicked element's text. */
  readonly snippet?: string
}

/** What the user writes when commenting on a board. */
export interface ArtifactCommentInput {
  /** Version the user was looking at. */
  readonly version: number
  /** Board id within that version. */
  readonly board: string
  readonly text: string
  readonly anchor: CommentAnchor
}

/** One comment the user left on a board. */
export interface ArtifactComment extends ArtifactCommentInput {
  /** `c_` followed by 8 hex digits, unique within the artifact. */
  readonly id: string
  readonly resolved: boolean
  /** Unix epoch milliseconds. */
  readonly createdAt: number
}

/** One problem a board's page reported while the user viewed it. */
export interface ArtifactProblem {
  readonly level: 'error' | 'warning'
  readonly message: string
  /** Line of the page source the problem points at, when the page reported one. */
  readonly line?: number
}

/** A change the user makes directly; it publishes a version authored by the user. */
export interface ArtifactUserChange {
  /** Files to write whole, or to delete with `content: null`. */
  readonly files?: readonly { readonly path: string; readonly content: string | null }[]
  /** The complete new board list. */
  readonly boards?: readonly ArtifactBoard[]
  readonly title?: string
  readonly note?: string
}
