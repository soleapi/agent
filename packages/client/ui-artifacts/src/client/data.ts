/** Client-side access to artifact versions, comments, page storage, and user changes, shared by the panel and the library page. */
import type {
  ArtifactBoardLayout, ArtifactComment, ArtifactCommentInput, ArtifactProblem, ArtifactSnapshot, ArtifactUserChange, ArtifactVersion,
  ArtifactVersionSummary,
} from '@deepseek-ai/dsh-artifacts/types'
import type { BoardViews } from './board-views.ts'
import type { FrameHub } from './frame/bridge.ts'

/** What an artifact view reads from and writes to the Host, the frame channels it shares, and the Client's board views. */
export interface ArtifactData {
  /** One version with its files; the newest when `version` is omitted. Rejects when it cannot be read. */
  readonly snapshot: (id: string, version?: number) => Promise<ArtifactSnapshot>
  /** Version history, oldest first. */
  readonly versions: (id: string) => Promise<readonly ArtifactVersionSummary[]>
  /** Current page storage. */
  readonly storage: (id: string) => Promise<Readonly<Record<string, string>>>
  /** Every comment, oldest first. */
  readonly comments: (id: string) => Promise<readonly ArtifactComment[]>
  readonly addComment: (id: string, input: ArtifactCommentInput) => Promise<ArtifactComment>
  /** Mark comments resolved or open; resolves with every comment after the change. */
  readonly resolveComments: (id: string, commentIds: readonly string[], resolved: boolean) => Promise<readonly ArtifactComment[]>
  /** Replace one board's reported problems for one version; failures are dropped because reports are advisory. */
  readonly reportProblems: (id: string, version: number, board: string, problems: readonly ArtifactProblem[]) => void
  /** Board positions and sizes the user set on the canvas, one entry per changed board; they apply to every version. */
  readonly layout: (id: string) => Promise<readonly ArtifactBoardLayout[]>
  /**
   * Replace some boards' layout entries without publishing a version; an entry with only its board id drops it.
   * Resolves with the whole layout, rejects with the Host's reason.
   */
  readonly arrangeBoards: (id: string, entries: readonly ArtifactBoardLayout[]) => Promise<readonly ArtifactBoardLayout[]>
  /** Publish a version the user changed; rejects with the Host's reason, such as a newer version existing. */
  readonly publish: (id: string, baseVersion: number, change: ArtifactUserChange) => Promise<ArtifactVersion>
  /** Publish an earlier version again as the newest. */
  readonly restore: (id: string, version: number, baseVersion: number) => Promise<ArtifactVersion>
  /** Send a page's model request after the user allowed it; rejects with the Host's reason. */
  readonly ask: (id: string, prompt: string) => Promise<string>
  /** Offer a file to the user as a download. */
  readonly download: (name: string, content: Blob) => void
  readonly hub: FrameHub
  /** Whether each artifact shows its boards on the canvas or one board filling the panel, kept in this browser. */
  readonly boardViews: BoardViews
  /** Open an `http:` or `https:` URL in the system browser after the user confirmed it. */
  readonly openLink: (url: string) => void
}
