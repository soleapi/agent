/**
 * Local artifacts: versioned pages, images, and documents an Agent makes for the user to look at beside the
 * conversation. The `artifact_create`, `artifact_edit`, `artifact_read`, and `artifact_list` tools are added for an
 * Agent after the bundled `artifacts` skill loads. Every change publishes a new immutable version; a version holds one
 * or more boards, shown side by side on a canvas. Board positions the user sets by moving boards
 * are kept per artifact instead of as versions. The `artifacts` Remote namespace follows the library and reads
 * versions and page storage for the Client, which renders boards in a sandbox.
 * @module @deepseek-ai/dsh-artifacts
 */
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { BUNDLED_SKILL_RANK, type SkillCandidate, type SkillDefinition, type SkillProvider } from '@deepseek-ai/dsh-skill'
import { defineTool, ToolContextUnavailableError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import { applyEdits, checkPath } from './edit.ts'
import { PageAsk } from './ask.ts'
import { editBoards, layOutBoards, placeBoard, type BoardRequest } from './boards.ts'
import { ArtifactError, ArtifactVersionConflictError } from './error.ts'
import { ArtifactStore, BOARD_EXTENSIONS, type VersionInput } from './store.ts'
import type {
  ArtifactAuthor, ArtifactBoardDefaults, ArtifactBoardLayout, ArtifactComment, ArtifactCommentInput, ArtifactId,
  ArtifactProblem, ArtifactRecord, ArtifactSnapshot, ArtifactStorageWrite, ArtifactUserChange, ArtifactVersion, ArtifactVersionSummary,
  BoardKind,
} from './types.ts'

export type * from './types.ts'
export { ArtifactError, type ArtifactErrorCode, ArtifactVersionConflictError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Artifact tools, the local artifact store, and its Remote namespace. */
    artifacts: Artifacts
  }
}

/** Deployment settings of the artifact tools and store, after schema defaults have been applied. */
export interface ResolvedConfig {
  /** Absolute directory of the artifact store. */
  root: string
  /** Skill names whose successful loading adds the artifact tools from the following step. */
  activationSkills: string[]
  /** Maximum files of one version. */
  maxFiles: number
  /** Maximum UTF-8 bytes of one file. */
  maxFileBytes: number
  /** Maximum UTF-8 bytes of all files of one version. */
  maxVersionBytes: number
  /** Maximum boards of one version. */
  maxBoards: number
  /** Maximum bytes of one artifact's page storage, serialized. */
  storageQuotaBytes: number
  /** Width of a board whose width the model omits. */
  defaultBoardWidth: number
  /** Height of a board whose height the model omits. */
  defaultBoardHeight: number
  /** Gap between boards the model places without coordinates. */
  boardGap: number
  /** Lines `artifact_read` returns when the model gives no limit. */
  readLines: number
  /** Provider of page model requests (`window.dsh.ask`); with `askModel`, enables them. */
  askProvider?: string
  /** Model of page model requests; set together with `askProvider`. */
  askModel?: string
  /** Longest page request, in characters. */
  askMaxPromptChars: number
  /** Output token limit of one page request's answer. */
  askMaxOutputTokens: number
  /** Most page requests one artifact may make in any 60 seconds. */
  askPerMinute: number
}

/** Deployment settings as written in cordis.yml: every field with a default may be omitted. */
export type Config = Pick<ResolvedConfig, 'root'> & Partial<Omit<ResolvedConfig, 'root'>>

const SKILL_NAME = 'artifacts'
const TOOL_NAMES: readonly string[] = ['artifact_check', 'artifact_comments', 'artifact_create', 'artifact_edit', 'artifact_list', 'artifact_read']
/** Most problems kept per board, and the longest problem message kept. */
const MAX_PROBLEMS = 50
const MAX_PROBLEM_TEXT = 1000
const SKILL_URL = new URL('../assets/artifacts/SKILL.md', import.meta.url)
const SKILL_BASE = { kind: 'directory', path: fileURLToPath(new URL('../assets/artifacts/', import.meta.url)) } as const
/** System prompt text that routes page requests to the skill; the catalog entry alone is often passed over for plain files. */
const GUIDANCE = 'When the user asks for something new to look at or use, such as a website, web page, app, tool, game, dashboard, UI design, or diagram, '
  + 'or mentions the canvas (画布) or Artifacts, call `skill` with the name `artifacts` before any other tool, then build it with the artifact_* tools, '
  + 'which appear once that skill loads. Do this even when the working directory is empty or holds files from an earlier, similar request. '
  + 'Write files in the working directory instead only when the user asks for files or a project there, or asks to change a project that is already there.'
const SKILL: SkillCandidate = {
  name: SKILL_NAME,
  description: 'Make a web page, website, interactive tool, dashboard, UI mock-up, SVG graphic, or Markdown document on the canvas (画布) beside the conversation, kept in a versioned local library (Artifacts) for the user to view and revise. The artifact_* tools stay hidden until this skill loads: load it first whenever the user mentions the canvas, 画布, or Artifacts, or asks for something to look at or use rather than text in the reply, before asking the user anything about its design.',
  invocation: { modelInvocable: true, userInvocable: true },
  provider: SKILL_NAME,
  source: 'bundled',
  resourceBase: SKILL_BASE,
  rank: BUNDLED_SKILL_RANK,
  locator: SKILL_URL,
}

const BOARD_KINDS: readonly BoardKind[] = ['html', 'svg', 'markdown']

const FILE_ITEM = {
  type: 'object', additionalProperties: false,
  properties: {
    path: { type: 'string', required: true, description: 'Relative path such as "index.html", "styles.css", or "js/app.js".' },
    content: { type: 'string', required: true, description: 'Complete file text.' },
  },
} as const

const BOARD_ITEM = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true, description: 'Stable id: lowercase letters, digits, and "-", for example "mobile".' },
    name: { type: 'string', required: true, description: 'Label shown above the board.' },
    kind: { type: 'string', enum: BOARD_KINDS, required: true },
    entry: { type: 'string', required: true, description: 'File this board renders: .html for html, .svg for svg, .md for markdown.' },
    width: { type: 'integer', description: 'Viewport width in CSS pixels, 120 to 4096; for example 390 for a phone or 1280 for a desktop. Omit to keep an existing board\'s width, including a width the user set.' },
    height: { type: 'integer', description: 'First-screen height in CSS pixels, 120 to 4096, for example 844 for a phone or 800 for a desktop. html and markdown boards grow below it to show the whole page; svg boards keep it. Omit to keep an existing board\'s height, including a height the user set.' },
    x: { type: 'integer', description: 'Left edge on the canvas. Omit to keep an existing board\'s x, including where the user moved it; a new board without x goes to the right of the other boards.' },
    y: { type: 'integer', description: 'Top edge on the canvas. Omit to keep an existing board\'s y, including where the user moved it; a new board without y goes at 0.' },
  },
} as const

const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string): ContentBlock[] => [{ type: 'text', text: value }],
} as const

const RESULT_OUTPUT = {
  type: 'object', additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    version: { type: 'integer', required: true },
    title: { type: 'string', required: true },
    boards: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
      id: { type: 'string', required: true }, name: { type: 'string', required: true }, kind: { type: 'string', required: true },
    } } },
    files: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
      path: { type: 'string', required: true }, bytes: { type: 'integer', required: true },
    } } },
    note: { type: 'string' },
    changedFiles: { type: 'integer' },
    turn: { type: 'integer' },
    addedBoards: { type: 'array', items: { type: 'string' } },
  },
} as const

interface FileArgs {
  path: string
  content: string
}

interface CreateArgs {
  title: string
  files: FileArgs[]
  boards?: BoardRequest[]
  note?: string
}

interface EditArgs {
  id: string
  base_version: number
  edits?: { path?: string; old_text: string; new_text: string }[]
  write?: FileArgs[]
  remove?: string[]
  boards?: BoardRequest[]
  title?: string
  note?: string
}

interface ReadArgs {
  id: string
  version?: number
  path?: string
  offset?: number
  limit?: number
}

interface CommentsArgs {
  id: string
  resolve?: string[]
}

interface ListArgs {
  query?: string
  limit?: number
}

/**
 * Canonical result of `artifact_create` and `artifact_edit`; also the Client card's presentation metadata, which the
 * session log keeps. `note`, `changedFiles`, `turn`, and `addedBoards` were added later: results recorded before them
 * lack them, so a reader treats each as optional.
 */
export type ArtifactPublishResult = {
  id: string
  version: number
  title: string
  boards: { id: string; name: string; kind: BoardKind }[]
  files: { path: string; bytes: number }[]
  /** The version note, when its author gave one. */
  note?: string
  /** Files an edit added, removed, or changed relative to its base version; absent on a creation. */
  changedFiles?: number
  /**
   * Number of the Session turn whose call published the version; the Client shows one card per artifact per turn.
   * Absent when the call ran outside a turn.
   */
  turn?: number
  /** Ids of the boards an edit added relative to its base version, in board order; absent when it added none. */
  addedBoards?: string[]
}

/** Artifact tools, the store, and the `artifacts` Remote namespace. */
export default class Artifacts extends TypertRemoteService {
  static inject = ['tools', 'agents', 'skills', 'systemPrompt', 'workingDirectory', 'llm']
  static Config: z<Config, ResolvedConfig> = z.object({
    root: z.string().required(),
    activationSkills: z.array(z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).min(1).default([SKILL_NAME]),
    maxFiles: z.natural().min(1).max(512).default(64),
    maxFileBytes: z.natural().min(1024).default(1024 * 1024),
    maxVersionBytes: z.natural().min(1024).default(8 * 1024 * 1024),
    maxBoards: z.natural().min(1).max(256).default(24),
    storageQuotaBytes: z.natural().min(1024).default(5 * 1024 * 1024),
    defaultBoardWidth: z.natural().min(120).max(4096).default(1280),
    defaultBoardHeight: z.natural().min(120).max(4096).default(800),
    boardGap: z.natural().max(10_000).default(80),
    readLines: z.natural().min(1).default(2000),
    askProvider: z.string().min(1),
    askModel: z.string().min(1),
    askMaxPromptChars: z.natural().min(1).default(8000),
    askMaxOutputTokens: z.natural().min(1).default(2000),
    askPerMinute: z.natural().min(1).default(10),
  })

  /** Store the tools and Remote methods read and write. */
  readonly store: ArtifactStore
  /** Page model requests; undefined unless a route is configured. */
  private readonly asks: PageAsk | undefined
  /** Problems each board reported in the user's view, for the newest version reported; kept in memory only. */
  private readonly problems = new Map<ArtifactId, { version: number; boards: Map<string, ArtifactProblem[]> }>()
  /** The size of a board whose call omits it, and the gap beside a board placed without `x`. */
  private readonly boardSpacing: ArtifactBoardDefaults

  constructor(ctx: Context, private readonly config: ResolvedConfig) {
    super(ctx, 'artifacts', { namespace: 'artifacts' })
    if (!isAbsolute(config.root)) throw new Error('artifacts: root must be an absolute path')
    if (config.maxFileBytes > config.maxVersionBytes) throw new Error('artifacts: maxFileBytes must not exceed maxVersionBytes')
    this.boardSpacing = { width: config.defaultBoardWidth, height: config.defaultBoardHeight, gap: config.boardGap }
    this.store = new ArtifactStore(config.root, {
      maxFiles: config.maxFiles, maxFileBytes: config.maxFileBytes, maxVersionBytes: config.maxVersionBytes,
      maxBoards: config.maxBoards, storageQuotaBytes: config.storageQuotaBytes,
    })
    if ((config.askProvider === undefined) !== (config.askModel === undefined)) {
      throw new Error('artifacts: set askProvider and askModel together')
    }
    this.asks = config.askProvider === undefined || config.askModel === undefined ? undefined : new PageAsk(ctx.llm, {
      provider: config.askProvider, model: config.askModel, maxPromptChars: config.askMaxPromptChars,
      maxOutputTokens: config.askMaxOutputTokens, perMinute: config.askPerMinute,
    }, async (record) => { await this.store.appendAsk(record.artifact, record) })
    ctx.skills.registerProvider(() => skillProvider)
    ctx.systemPrompt.section({
      name: 'artifacts',
      order: ctx.systemPrompt.getSectionOrder('TOOL_ARTIFACTS'),
      // An Agent without the skill tool cannot follow the instruction.
      text: ({ scope }) => ctx.tools.get('skill', scope) === undefined ? '' : GUIDANCE,
    })
    this.registerTools(ctx)
  }

  /**
   * Follow the library: the current listing, then a new listing after each change.
   * @param signal - Client observation lifetime.
   * @returns complete listings of live artifacts, most recently updated first.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<ArtifactRecord[]> {
    let changed = Promise.withResolvers<void>()
    const unsubscribe = this.store.onChange(() => { changed.resolve() })
    const aborted = new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    try {
      yield await this.store.list()
      for (;;) {
        await Promise.race([changed.promise, aborted])
        if (signal.aborted) return
        // Replaced before listing, so a change during the listing produces one more listing.
        changed = Promise.withResolvers<void>()
        yield await this.store.list()
      }
    } finally {
      unsubscribe()
    }
  }

  /**
   * Read one version with every file's text.
   * @param id - artifact id.
   * @param version - version number; the newest when omitted.
   * @returns the record, the version as stored, its files, and the user's board layout.
   */
  @Remote
  async snapshot(id: string, version?: number): Promise<ArtifactSnapshot> {
    return await this.remote(id, version, async () => await this.store.snapshot(id, version))
  }

  /**
   * List one artifact's versions.
   * @param id - artifact id.
   * @returns version summaries, newest first.
   */
  @Remote
  async versions(id: string): Promise<ArtifactVersionSummary[]> {
    return await this.remote(id, undefined, async () => await this.store.versions(id))
  }

  /**
   * Pin or unpin an artifact in the library.
   * @param id - artifact id.
   * @param pinned - new state.
   * @returns the updated record.
   */
  @Remote
  async pin(id: string, pinned: boolean): Promise<ArtifactRecord> {
    return await this.remote(id, undefined, async () => await this.store.setPinned(id, pinned))
  }

  /**
   * Move one artifact to the trash.
   * @param id - artifact id.
   * @returns after the artifact left the library.
   */
  @Remote
  async delete(id: string): Promise<void> {
    if (!await this.store.remove(id)) throw new RemoteError('artifacts/not-found', `No artifact ${id}`, { id })
  }

  /**
   * Read the storage the artifact's pages keep.
   * @param id - artifact id.
   * @returns key to value.
   */
  @Remote
  async storage(id: string): Promise<Record<string, string>> {
    return await this.remote(id, undefined, async () => await this.store.readStorage(id))
  }

  /**
   * Apply page storage writes in order.
   * @param id - artifact id.
   * @param writes - key changes; a null value deletes the key.
   * @returns the stored bytes after the writes.
   */
  @Remote
  async writeStorage(id: string, writes: ArtifactStorageWrite[]): Promise<number> {
    return await this.remote(id, undefined, async () => {
      try { return await this.store.writeStorage(id, writes) }
      catch (error) {
        if (error instanceof ArtifactError && error.code === 'ARTIFACT_TOO_LARGE') {
          throw new RemoteError('artifacts/storage-quota', error.message, { id, quotaBytes: this.config.storageQuotaBytes }, { cause: error })
        }
        throw error
      }
    })
  }

  /**
   * Read the size and spacing new boards take when a call omits them, so the Client lays out a call's boards while the
   * call is still being written as the published version will lay them out.
   * @returns the default board width and height and the gap beside a board placed without `x`, in CSS pixels.
   */
  @Remote
  boardDefaults(): Promise<ArtifactBoardDefaults> {
    return Promise.resolve(this.boardSpacing)
  }

  /**
   * Read the board layout the user set on the canvas.
   * @param id - artifact id.
   * @returns one entry per board the user moved or resized, in board id order; it may name boards the newest version
   *   no longer has.
   */
  @Remote
  async layout(id: string): Promise<ArtifactBoardLayout[]> {
    return await this.remote(id, undefined, async () => await this.store.layout(id))
  }

  /**
   * Keep board positions and viewing sizes for every version of the artifact without publishing a version, in one
   * write. The library is notified, so other views of the artifact read the new layout.
   * @param id - artifact id.
   * @param entries - one to `maxBoards` entries applied in order, each naming a board of the newest version and
   *   replacing that board's whole layout; an entry with only the board id drops it. Positions are integers within
   *   ±100000 given as both `x` and `y`, and sizes integers from 120 to 4096.
   * @returns the whole layout after the change.
   */
  @Remote
  async arrangeBoards(id: string, entries: ArtifactBoardLayout[]): Promise<ArtifactBoardLayout[]> {
    return await this.remote(id, undefined, async () => await this.store.arrange(id, entries))
  }

  /**
   * Publish a version the user changed directly, authored by the user.
   * @param id - artifact id.
   * @param baseVersion - the version the change was made from; it must still be the newest.
   * @param change - file, board, title, and note changes; the store validates paths, sizes, and boards.
   * @returns the published version.
   */
  @Remote
  async publish(id: string, baseVersion: number, change: ArtifactUserChange): Promise<ArtifactVersion> {
    return await this.remote(id, undefined, async () => {
      const { version } = await this.store.publish(id, baseVersion, (base): VersionInput => {
        const files = new Map(base.files)
        for (const file of change.files ?? []) {
          checkPath(file.path)
          if (file.content === null) files.delete(file.path)
          else files.set(file.path, file.content)
        }
        return {
          title: change.title ?? base.version.title, boards: change.boards ?? base.version.boards, files, author: { kind: 'user' },
          ...change.note === undefined ? {} : { note: change.note },
        }
      })
      return version
    })
  }

  /**
   * Publish an earlier version's title, boards, and files again as the newest version. The board layout the user set
   * stays in effect.
   * @param id - artifact id.
   * @param version - version to restore.
   * @param baseVersion - the newest version the user saw; it must still be the newest.
   * @returns the published version, authored as a restore of `version`.
   */
  @Remote
  async restore(id: string, version: number, baseVersion: number): Promise<ArtifactVersion> {
    return await this.remote(id, version, async () => {
      const [old, stored] = await Promise.all([this.store.snapshot(id, version), this.store.version(id, version)])
      const published = await this.store.publish(id, baseVersion, () => ({
        title: stored.title, boards: stored.boards, files: new Map(old.files.map(file => [file.path, file.text])),
        author: { kind: 'restore', from: version },
      }))
      return published.version
    })
  }

  /**
   * Read an artifact's comments.
   * @param id - artifact id.
   * @returns every comment, oldest first.
   */
  @Remote
  async comments(id: string): Promise<ArtifactComment[]> {
    return await this.remote(id, undefined, async () => await this.store.comments(id))
  }

  /**
   * Leave a comment on one board.
   * @param id - artifact id.
   * @param input - the version, board, text, and anchor.
   * @returns the stored comment.
   */
  @Remote
  async addComment(id: string, input: ArtifactCommentInput): Promise<ArtifactComment> {
    return await this.remote(id, input.version, async () => await this.store.addComment(id, input))
  }

  /**
   * Mark comments resolved or open again.
   * @param id - artifact id.
   * @param commentIds - comments to change.
   * @param resolved - new state.
   * @returns every comment after the change.
   */
  @Remote
  async resolveComments(id: string, commentIds: string[], resolved: boolean): Promise<ArtifactComment[]> {
    return await this.remote(id, undefined, async () => await this.store.resolveComments(id, commentIds, resolved))
  }

  /**
   * Replace the problems one board reported while the user viewed a version. Reports for a version older than the newest
   * reported one are ignored; `artifact_check` reads the result.
   * @param id - artifact id.
   * @param version - version the board rendered.
   * @param board - board id.
   * @param problems - the board's problems since it loaded; page-written, so long lists and texts are cut.
   * @returns after the report is kept.
   */
  @Remote
  async reportProblems(id: string, version: number, board: string, problems: ArtifactProblem[]): Promise<void> {
    await this.remote(id, version, async () => {
      const artifact = await this.store.get(id)
      if (artifact === undefined || !Number.isInteger(version) || version < 1 || version > artifact.head) {
        throw new ArtifactError(`No version ${String(version)} of ${id}.`, 'ARTIFACT_NOT_FOUND')
      }
      const current = this.problems.get(artifact.id)
      if (current !== undefined && current.version > version) return
      const entry = current?.version === version ? current : { version, boards: new Map<string, ArtifactProblem[]>() }
      entry.boards.set(board, problems.slice(0, MAX_PROBLEMS).map(problem => ({
        level: problem.level, message: problem.message.slice(0, MAX_PROBLEM_TEXT),
        ...problem.line !== undefined && Number.isSafeInteger(problem.line) && problem.line > 0 ? { line: problem.line } : {},
      })))
      this.problems.set(artifact.id, entry)
    })
  }

  /**
   * Send a prompt a page wrote to the configured model, after the user allowed the page to ask.
   * @param id - artifact id.
   * @param prompt - page-written prompt.
   * @param signal - cancels the request when the Client stops waiting.
   * @returns the answer text.
   */
  @Remote
  async ask(id: string, prompt: string, signal: AbortSignal): Promise<string> {
    const asks = this.asks
    if (asks === undefined) throw new RemoteError('artifacts/ask-disabled', 'Page model requests are not configured.', { id })
    return await this.remote(id, undefined, async () => {
      await this.store.version(id)
      return await asks.ask(id, prompt, signal)
    })
  }

  /** Run one Remote call, reporting store failures as the matching Remote error codes. */
  private async remote<T>(id: string, version: number | undefined, operation: () => Promise<T>): Promise<T> {
    try { return await operation() }
    catch (error) {
      if (error instanceof ArtifactVersionConflictError) throw new RemoteError('artifacts/conflict', error.message, { id, head: error.head }, { cause: error })
      if (!(error instanceof ArtifactError)) throw error
      switch (error.code) {
        case 'ARTIFACT_NOT_FOUND':
          throw new RemoteError('artifacts/not-found', error.message, { id, ...version === undefined ? {} : { version } }, { cause: error })
        case 'ARTIFACT_RATE_LIMITED':
          throw new RemoteError('artifacts/rate-limited', error.message, { id, perMinute: this.config.askPerMinute }, { cause: error })
        case 'ARTIFACT_ASK_FAILED':
          throw new RemoteError('artifacts/ask-failed', error.message, { id }, { cause: error })
        default:
          throw new RemoteError('artifacts/invalid', error.message, { id }, { cause: error })
      }
    }
  }

  private registerTools(ctx: Context): void {
    const skills = new Set(this.config.activationSkills)
    const tools = new AgentToolRegistry()
    const add = (agent: Agent): void => { tools.set(agent, TOOL_NAMES) }
    ctx.on('tools/result', (exec, result) => {
      if (exec.agent === undefined || exec.name !== 'skill' || result.isError) return
      const args = exec.arguments
      if (typeof args === 'object' && args !== null && 'name' in args && typeof args.name === 'string' && skills.has(args.name)) add(exec.agent)
    })
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'user/message' || event.data.source.kind !== 'skill-invocation' || !skills.has(event.data.source.name)) return
      const agent = ctx.agents.get(session.id)
      if (agent?.session === session) add(agent)
    })
    // A resumed or forked Agent whose request header already declares the tools keeps them.
    const restore = (agent: Agent): void => {
      if (agent.session.requestHeader()?.tools?.some(tool => TOOL_NAMES.includes(tool.name)) === true) add(agent)
    }
    ctx.on('agent/created', ({ agent }) => { restore(agent) })
    const publishOutput = {
      schema: RESULT_OUTPUT,
      render: (_args: unknown, value: ArtifactPublishResult) => renderPublished(value),
      presentationMeta: (_args: unknown, value: ArtifactPublishResult) => value,
    }
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_create',
      description: 'Create an artifact the user views beside the conversation: a page, an SVG graphic, or a Markdown document, as one board or several boards on a canvas. Returns its id and version 1.',
      parameters: {
        title: { type: 'string', required: true, description: 'Short name shown in the library.' },
        boards: { type: 'array', items: BOARD_ITEM, description: 'Omit for one board rendering the first .html, .svg, or .md file. Give several to show variants side by side, for example a phone and a desktop layout.' },
        files: { type: 'array', required: true, items: FILE_ITEM, description: 'Every file of the artifact. An html board can load the other files by relative path.' },
        note: { type: 'string', description: 'One line on what this version contains.' },
      },
      output: publishOutput,
      isConcurrencySafe: () => true,
      execute: async (args, exec) => await this.create(ctx, args, exec),
      presentCall: args => ({ card: 'generic', title: `Create artifact: ${args.title}`, kind: 'edit' }),
    })), 'artifacts.artifact_create')
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_edit',
      description: 'Publish the next version of an artifact by replacing text, writing or removing files, or changing its boards or title. base_version must be the newest version.',
      parameters: {
        id: { type: 'string', required: true },
        base_version: { type: 'integer', required: true, description: 'The newest version, from the last create, edit, or read result.' },
        boards: { type: 'array', items: BOARD_ITEM, description: 'The complete new board list; omit to keep the boards.' },
        edits: { type: 'array', description: 'Replacements applied in order; each old_text must occur exactly once in its file at that point.', items: {
          type: 'object', additionalProperties: false, properties: {
            path: { type: 'string', description: 'File to edit; may be omitted when the artifact has one board, to edit that board\'s entry.' },
            old_text: { type: 'string', required: true },
            new_text: { type: 'string', required: true },
          },
        } },
        write: { type: 'array', items: FILE_ITEM, description: 'Files to add or replace whole, applied after edits.' },
        remove: { type: 'array', items: { type: 'string' }, description: 'Paths of files to delete.' },
        title: { type: 'string' },
        note: { type: 'string', description: 'One line on what changed.' },
      },
      output: publishOutput,
      execute: async (args, exec) => await this.edit(ctx, args, exec),
      presentCall: args => ({ card: 'generic', title: `Edit artifact ${args.id}`, kind: 'edit' }),
    })), 'artifacts.artifact_edit')
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_read',
      description: 'Read an artifact: without path, its title, boards, and files; with path, that file\'s lines. Read before editing an artifact the user may have changed.',
      parameters: {
        id: { type: 'string', required: true },
        version: { type: 'integer', description: 'Omit for the newest version.' },
        path: { type: 'string', description: 'File to read.' },
        offset: { type: 'integer', description: 'First line to return, from 1.' },
        limit: { type: 'integer', description: 'Most lines to return.' },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      execute: async args => await this.read(args),
      presentCall: args => ({ card: 'generic', title: `Read artifact ${args.id}${args.path === undefined ? '' : ` ${args.path}`}`, kind: 'read' }),
    })), 'artifacts.artifact_read')
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_list',
      description: 'List the user\'s artifacts, most recently changed first, optionally matching a title query.',
      parameters: {
        query: { type: 'string', description: 'Case-insensitive text the title must contain.' },
        limit: { type: 'integer', description: 'Most artifacts to return, default 20.' },
      },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      execute: async args => await this.list(args),
      presentCall: args => ({ card: 'generic', title: args.query === undefined ? 'List artifacts' : `Find artifacts: ${args.query}`, kind: 'search' }),
    })), 'artifacts.artifact_list')
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_check',
      description: 'Report the errors and warnings an artifact\'s pages raised while the user viewed its newest version, such as script errors, JSX syntax errors, imports of packages that are not bundled, missing files, or requests the offline sandbox blocked.',
      parameters: { id: { type: 'string', required: true } },
      output: TEXT_OUTPUT,
      isConcurrencySafe: () => true,
      execute: async args => await this.check(args.id),
      presentCall: args => ({ card: 'generic', title: `Check artifact ${args.id}`, kind: 'read' }),
    })), 'artifacts.artifact_check')
    ctx.effect(() => tools.register(defineTool({
      name: 'artifact_comments',
      description: 'Read the comments the user left on an artifact\'s boards, each with the board, version, and the element it points at. Pass resolve with comment ids once their requests are done.',
      parameters: {
        id: { type: 'string', required: true },
        resolve: { type: 'array', items: { type: 'string' }, description: 'Comment ids to mark resolved before listing the open ones.' },
      },
      output: TEXT_OUTPUT,
      execute: async args => await this.readComments(args),
      presentCall: args => ({ card: 'generic', title: `Read comments on ${args.id}`, kind: 'read' }),
    })), 'artifacts.artifact_comments')
    // Including after registration lets a name conflict fail this plugin at load.
    ctx.tools.include(tools)
    // Agents created before this plugin loaded receive no creation event.
    for (const agent of ctx.agents.list()) restore(agent)
  }

  private async create(ctx: Context, args: CreateArgs, exec: ToolExecution): Promise<ArtifactPublishResult> {
    const { agent, signal } = exec
    if (agent === undefined) throw new ToolContextUnavailableError('artifact_create runs only in an Agent step')
    const files = filesOf(args.files)
    const boards = layOutBoards(args.boards ?? [this.defaultBoard(args.title, files)], this.boardSpacing, [])
    const workspace = await ctx.workingDirectory.ensure(agent, signal)
    const author = agentAuthor(ctx, agent, exec)
    const { version } = await this.store.create({
      title: args.title, boards, files, author,
      ...args.note === undefined ? {} : { note: args.note },
    }, { sessionId: agent.session.id, workspace })
    return resultOf(version, author.turn)
  }

  private async edit(ctx: Context, args: EditArgs, exec: ToolExecution): Promise<ArtifactPublishResult> {
    const { agent } = exec
    if (agent === undefined) throw new ToolContextUnavailableError('artifact_edit runs only in an Agent step')
    const changes = (args.edits?.length ?? 0) + (args.write?.length ?? 0) + (args.remove?.length ?? 0)
    if (changes === 0 && args.boards === undefined && args.title === undefined) {
      throw new ArtifactError('Give at least one of edits, write, remove, boards, or title.', 'ARTIFACT_INVALID_REQUEST')
    }
    let changedFiles = 0
    let addedBoards: string[] = []
    const author = agentAuthor(ctx, agent, exec)
    const { version } = await this.store.publish(args.id, args.base_version, (base): VersionInput => {
      const only = base.version.boards.length === 1 ? base.version.boards[0]?.entry : undefined
      const files = applyEdits(base.files, (args.edits ?? []).map(edit => ({
        ...edit.path === undefined ? {} : { path: edit.path }, oldText: edit.old_text, newText: edit.new_text,
      })), only)
      for (const [path, text] of filesOf(args.write ?? [])) files.set(path, text)
      for (const path of args.remove ?? []) {
        if (!files.delete(path)) throw new ArtifactError(`remove: the version has no file "${path}".`, 'ARTIFACT_INVALID_REQUEST')
      }
      changedFiles = [...new Set([...base.files.keys(), ...files.keys()])].filter(path => base.files.get(path) !== files.get(path)).length
      const before = new Set(base.version.boards.map(board => board.id))
      addedBoards = (args.boards ?? []).flatMap(board => before.has(board.id) ? [] : [board.id])
      const boards = args.boards === undefined
        ? { boards: base.version.boards, replaces: [] }
        : editBoards(args.boards, this.boardSpacing, { boards: base.version.boards, layout: base.layout })
      return {
        title: args.title ?? base.version.title, ...boards, files, author,
        ...args.note === undefined ? {} : { note: args.note },
      }
    })
    return { ...resultOf(version, author.turn), changedFiles, ...addedBoards.length === 0 ? {} : { addedBoards } }
  }

  private async read(args: ReadArgs): Promise<string> {
    const snapshot = await this.store.snapshot(args.id, args.version)
    const { artifact, version } = snapshot
    const heading = `${artifact.id} "${version.title}", version ${String(version.version)} of ${String(artifact.head)}`
    if (args.path === undefined) {
      const layout = new Map(snapshot.layout.map(entry => [entry.board, entry]))
      const resized = version.boards.some(board => layout.get(board.id)?.width !== undefined || layout.get(board.id)?.height !== undefined)
      return [
        heading,
        'Boards:',
        ...version.boards.map((own) => {
          const entry = layout.get(own.id)
          const board = placeBoard(own, entry)
          const notes = [
            ...entry?.x === undefined ? [] : ['placed there by the user'],
            ...entry?.width === undefined && entry?.height === undefined ? [] : [`resized by the user from its own ${String(own.width)}x${String(own.height)}`],
          ]
          return `- ${board.id} "${board.name}": ${board.kind}, ${board.entry}, ${String(board.width)}x${String(board.height)} at (${String(board.x)}, ${String(board.y)})${notes.map(note => `, ${note}`).join('')}`
        }),
        ...resized ? ['The user resized boards to view them at other sizes; a width or height you give a board in artifact_edit replaces the user\'s.'] : [],
        'Files:',
        ...version.files.map(file => `- ${file.path} (${String(file.bytes)} bytes)`),
        ...version.author.kind === 'user' ? ['The user edited this version directly.'] : [],
      ].join('\n')
    }
    const file = snapshot.files.find(candidate => candidate.path === args.path)
    if (file === undefined) throw new ArtifactError(`Version ${String(version.version)} has no file "${args.path}".`, 'ARTIFACT_NOT_FOUND')
    const lines = file.text.split('\n')
    const offset = args.offset ?? 1
    const limit = args.limit ?? this.config.readLines
    if (!Number.isInteger(offset) || offset < 1 || !Number.isInteger(limit) || limit < 1) {
      throw new ArtifactError('offset and limit must be positive integers.', 'ARTIFACT_INVALID_REQUEST')
    }
    const last = Math.min(lines.length, offset - 1 + limit)
    const more = last < lines.length ? `\nMore lines follow; read again with offset ${String(last + 1)}.` : ''
    return `${heading}, ${file.path} lines ${String(offset)}-${String(last)} of ${String(lines.length)}:\n${lines.slice(offset - 1, last).join('\n')}${more}`
  }

  private async check(id: string): Promise<string> {
    const artifact = await this.store.get(id)
    if (artifact === undefined) throw new ArtifactError(`No artifact ${id}. Call artifact_list to find artifact ids.`, 'ARTIFACT_NOT_FOUND')
    const report = this.problems.get(artifact.id)
    if (report?.version !== artifact.head) {
      return `Version ${String(artifact.head)} of ${artifact.id} has not run in the user's view yet. Its pages run when the user looks at it beside the conversation.`
    }
    const lines = [...report.boards].flatMap(([board, problems]) => problems.map(problem =>
      `- ${board}: ${problem.level}: ${problem.message}${problem.line === undefined ? '' : ` (line ${String(problem.line)})`}`))
    if (lines.length === 0) return `Version ${String(artifact.head)} of ${artifact.id} ran in the user's view without errors or warnings.`
    return [`Version ${String(artifact.head)} of ${artifact.id} reported these problems in the user's view:`, ...lines].join('\n')
  }

  private async readComments(args: CommentsArgs): Promise<string> {
    const all = args.resolve === undefined || args.resolve.length === 0
      ? await this.store.comments(args.id)
      : await this.store.resolveComments(args.id, args.resolve, true)
    const open = all.filter(comment => !comment.resolved)
    const resolved = args.resolve === undefined || args.resolve.length === 0 ? '' : `Resolved ${args.resolve.join(', ')}.\n`
    if (open.length === 0) return `${resolved}${args.id} has no open comments.`
    return `${resolved}Open comments on ${args.id}:\n${open.map((comment) => {
      const { selector, snippet } = comment.anchor
      const target = selector === undefined
        ? `at (${String(Math.round(comment.anchor.x))}, ${String(Math.round(comment.anchor.y))})`
        : `on ${selector}${snippet === undefined || snippet === '' ? '' : ` ("${snippet}")`}`
      return `- ${comment.id}, board ${comment.board}, version ${String(comment.version)}, ${target}: ${comment.text}`
    }).join('\n')}`
  }

  private async list(args: ListArgs): Promise<string> {
    const limit = args.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1) throw new ArtifactError('limit must be a positive integer.', 'ARTIFACT_INVALID_REQUEST')
    const query = args.query?.trim() ?? ''
    const folded = query.toLowerCase()
    const matches = (await this.store.list()).filter(artifact => artifact.title.toLowerCase().includes(folded))
    if (matches.length === 0) return query === '' ? 'The library has no artifacts.' : `No artifact title contains "${query}".`
    return matches.slice(0, limit).map(artifact =>
      `- ${artifact.id} "${artifact.title}": version ${String(artifact.head)}, ${String(artifact.boards)} board${artifact.boards === 1 ? '' : 's'}, updated ${new Date(artifact.updatedAt).toISOString()}`,
    ).join('\n') + (matches.length > limit ? `\n${String(matches.length - limit)} more not shown.` : '')
  }

  /** One board for an artifact created without boards: the first renderable file, html before svg before markdown. */
  private defaultBoard(title: string, files: ReadonlyMap<string, string>): BoardRequest {
    for (const kind of BOARD_KINDS) {
      const paths = [...files.keys()].filter(path => BOARD_EXTENSIONS[kind].some(extension => path.toLowerCase().endsWith(extension)))
      const entry = paths.find(path => /^index\.html?$/iu.test(path)) ?? paths[0]
      if (entry !== undefined) return { id: 'main', name: title, kind, entry }
    }
    throw new ArtifactError('No file can be shown: include an .html, .svg, or .md file, or give boards.', 'ARTIFACT_INVALID_REQUEST')
  }
}

const skillProvider: SkillProvider = {
  name: SKILL_NAME,
  list: () => Promise.resolve([SKILL]),
  async get(): Promise<SkillDefinition> {
    return {
      name: SKILL.name, description: SKILL.description, invocation: SKILL.invocation, provider: SKILL.provider,
      source: SKILL.source, resourceBase: SKILL_BASE, content: await readFile(SKILL_URL, 'utf8'),
    }
  },
}

/**
 * The author of a version an Agent's tool call publishes, with the Session turn the call runs in.
 * @param ctx - plugin Context, whose Agent registry reads the Session's turn boundaries.
 * @param agent - the calling Agent.
 * @param exec - the tool call.
 * @returns the author; without `turn` when no turn is open, as for a call made outside the agent loop.
 */
function agentAuthor(ctx: Context, agent: Agent, exec: ToolExecution): Extract<ArtifactAuthor, { kind: 'agent' }> {
  const boundary = ctx.agents.turnBoundaryOf(agent.session)
  return {
    kind: 'agent', sessionId: agent.session.id, callId: exec.callId,
    ...boundary.openTurnStartSeq === null ? {} : { turn: boundary.lastTurn },
  }
}

/**
 * Tool result and presentation metadata of one version an Agent published.
 * @param version - the published version.
 * @param turn - the Session turn of the publishing call, when one was open.
 * @returns the result.
 */
function resultOf(version: ArtifactVersion, turn: number | undefined): ArtifactPublishResult {
  return {
    id: version.artifact, version: version.version, title: version.title,
    boards: version.boards.map(board => ({ id: board.id, name: board.name, kind: board.kind })),
    files: version.files.map(file => ({ path: file.path, bytes: file.bytes })),
    ...version.note === undefined ? {} : { note: version.note },
    ...turn === undefined ? {} : { turn },
  }
}

/** Model-written files as a path map; a repeated path is refused rather than silently overwritten. */
function filesOf(files: readonly FileArgs[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const file of files) {
    checkPath(file.path)
    if (map.has(file.path)) throw new ArtifactError(`"${file.path}" is given more than once.`, 'ARTIFACT_INVALID_REQUEST')
    map.set(file.path, file.content)
  }
  return map
}

/** Model-facing result: the id and version to edit from, and what the user now sees. */
function renderPublished(value: ArtifactPublishResult): ContentBlock[] {
  const boards = value.boards.length === 1 ? 'one board' : `${String(value.boards.length)} boards on a canvas (${value.boards.map(board => board.id).join(', ')})`
  return [{ type: 'text', text: [
    `Published ${value.id} "${value.title}" version ${String(value.version)}, shown to the user beside the conversation as ${boards}.`,
    `Files: ${value.files.map(file => `${file.path} (${String(file.bytes)} bytes)`).join(', ')}.`,
    `To change it, call artifact_edit with id ${value.id} and base_version ${String(value.version)}.`,
  ].join('\n') }]
}
