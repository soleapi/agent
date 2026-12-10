/**
 * Live artifact calls of this Client: the `artifact_create` and `artifact_edit` calls whose cards watched them stream,
 * with what each has written so far and the build animations that show it. The plugin instance owns one
 * {@link LiveBuilds}; tool cards report their calls to it, and artifact views and cards read it.
 *
 * A call enters when its card first reports it running, so a transcript loaded after the call settled never animates. A
 * creation opens its canvas beside the conversation once, when it enters; an edit shows in the tab already showing its
 * artifact once its arguments name it, so every call of one artifact shows in one tab. A call's stream session draws
 * its draft boards once the call is written, that is, once its arguments are complete or it published, so each call's
 * units come from its finished, styled pages (see `session.ts`); its replay session replays the published version's
 * boards that the draft could not show, at most once. The drawing keeps its pace after the call ends, so it may outlive
 * the call and its turn, and the next call is written while the earlier one draws. When the turn ends, its calls stop
 * waiting for files that a later call of the turn would write (`endTurn`).
 *
 * A card watches its call while it is mounted (`watch`). A model request that breaks while the model writes a call is
 * retried with a new request, whose calls have new ids; the transcript then drops the broken attempt's call, so its card
 * unmounts without reporting an end. A running call whose every card unmounted is abandoned: when another call of its
 * session and turn enters, or when its turn ends, it is dropped, which stops its sessions, so its cursors and draft
 * layers go, and its later reports are ignored. A call that enters names the abandoned calls it replaced
 * (`supersedes`), so a creation retried after a broken one takes the broken one's canvas.
 *
 * The sessions of one artifact's calls share the stage that still plays (see `session.ts`): a later call that starts
 * while an earlier call's drawing goes on joins its stage once its arguments name the artifact, and the same cursors
 * draw its units after the earlier call's. Turning the build animation off stops every session, which shows everything.
 * A view may also replay a published version's whole build on demand (`rebuild`), on a stage of its own.
 */
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { BoardDefaults, CallText, DraftBoard } from './draft.ts'
import { sameCall } from './draft.ts'
import type { BuildPalette } from './scheduler.ts'
import { BuildSession, type BuildBoardHandle, type BuildClock, type BuildStage } from './session.ts'
import type { BuildSettings } from './settings.ts'

/** Browser storage key of the build animation setting. A change an earlier build would misread takes a new key. */
export const BUILD_ANIMATION_KEY = 'dsh.artifacts.build-animation.v1'

/** Whether live artifact calls play the build animation, kept in this browser; on unless the user turned it off. */
export interface BuildAnimationSetting {
  /** @returns whether the animation plays. */
  readonly enabled: () => boolean
  /**
   * Keep the user's choice.
   * @param enabled - whether the animation plays.
   */
  readonly set: (enabled: boolean) => void
  /**
   * @param listener - called after the choice changes.
   * @returns the unsubscriber.
   */
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * Keep the build animation setting in a store.
 * @param store - the store, usually persisted; its value may be anything JSON can hold, and only `false` turns the
 *   animation off.
 * @returns the setting.
 */
export function createBuildAnimation(store: SnapshotStore<unknown>): BuildAnimationSetting {
  return {
    enabled: () => store.getSnapshot() !== false,
    set: (enabled) => { store.set(enabled) },
    subscribe: listener => store.subscribe(listener),
  }
}

/**
 * Where a call is:
 *
 * - `running`: the model is writing it or the tool runs it.
 * - `published`: it published `published.version` of `published.id`.
 * - `failed`: it ended without publishing.
 */
export type LivePhase = 'running' | 'published' | 'failed'

/** What a card reports about its call on each change. */
export interface CallReport {
  readonly callId: string
  readonly sessionId: string
  readonly phase: LivePhase
  /** Whether the call's arguments are complete, as once its tool started. */
  readonly written: boolean
  /** What the call has written so far. */
  readonly text: CallText
  /** Session turn of a running call; absent once it ended, and where the reporter does not know it. */
  readonly turn?: number | undefined
  /** The published artifact and version, once `phase` is `published`. */
  readonly published?: { readonly id: string; readonly version: number } | undefined
}

/** A draft board's part in its call's stream session. */
export interface StreamBoard {
  readonly handle: BuildBoardHandle
  /** Id of the board in the stage's frames, which differs from the canvas board's after a takeover. */
  readonly board: string
  /** Entry path the board was first drawn for. */
  readonly entry: string
}

/** One live call; see the module description. */
export class LiveCall {
  /** What the call has written so far. */
  text: CallText
  /** Whether the call still runs, published a version, or failed. */
  phase: LivePhase = 'running'
  /** Whether the call's arguments are complete or it published, so its draft frames have every file it writes. */
  written = false
  /** The version the call published, once it did. */
  published: { readonly id: string; readonly version: number } | undefined
  /** Session drawing the call's draft boards, once a view showed them. */
  stream: BuildSession | undefined
  /** Session replaying the published version, once a view loaded it. */
  replay: BuildSession | undefined
  /** Whether a view started the published version's replay, or found it had nothing to replay. */
  replayed = false
  /** Whether the turn of the call ended, so no later call brings the files its pages link. */
  turnOver = false
  /** Canvas scale of the view showing the call, which the sessions measure on-screen distances with. */
  zoom: () => number = () => 1
  /** The stream session's boards by canvas board id. */
  readonly streamBoards = new Map<string, StreamBoard>()
  private readonly listeners = new Set<() => void>()
  private revision = 0

  /**
   * @param callId - the tool call id.
   * @param sessionId - the session the call runs in.
   * @param text - what the call has written when it enters.
   * @param turn - the session turn of the call, undefined when its report named none.
   * @param supersedes - ids of the abandoned calls of its session and turn that were dropped when it entered.
   */
  constructor(
    readonly callId: string, readonly sessionId: string, text: CallText, readonly turn?: number,
    readonly supersedes: readonly string[] = [],
  ) {
    this.text = text
  }

  /** The id of the artifact the call creates or edits: the edited one from its arguments, else the published one. */
  get artifact(): string | undefined {
    return this.published?.id ?? this.text.artifact
  }

  /**
   * The stage the call's drawing plays in: while its stream or replay session plays, and, once the call published and
   * before a view decided its replay, while the stage of its stream session plays.
   * @returns the stage, or undefined once the call's drawing ended.
   */
  active(): BuildStage | undefined {
    for (const session of [this.stream, this.replay]) {
      if (session !== undefined && !session.finished) return session.stage
    }
    const stage = this.stream?.stage
    return this.phase === 'published' && !this.replayed && stage !== undefined && !stage.finished ? stage : undefined
  }

  /**
   * Follow the call's changes: its text, phase, and sessions.
   * @param listener - called after each change.
   * @returns the unsubscriber.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * The call's revision, for `useSyncExternalStore`.
   * @returns a number that changes with every change of the call.
   */
  version(): number {
    return this.revision
  }

  /** Tell subscribers the call changed. */
  changed(): void {
    this.revision += 1
    for (const listener of [...this.listeners]) listener()
  }
}

/** What the registry needs from the plugin instance. */
export interface LiveBuildsOptions {
  /**
   * Show a running call beside the conversation of its session: a creation's canvas when it enters, in the canvas of a
   * creation it supersedes if one shows, and an edit's artifact once its arguments name it, in the tab already showing
   * that artifact.
   */
  readonly openCall: (call: LiveCall) => void
  /** Build animation Config values now. */
  readonly settings: () => BuildSettings
  readonly animation: BuildAnimationSetting
  /** Read the Host's board defaults. */
  readonly defaults: () => Promise<BoardDefaults>
  readonly clock: BuildClock
  /** Whether the user prefers reduced motion now. */
  readonly reducedMotion: () => boolean
  readonly palette: BuildPalette
}

/** The live calls of one Client; see the module description. */
export class LiveBuilds {
  private readonly calls = new Map<string, LiveCall>()
  /** Mounted cards of each call id. */
  private readonly watchers = new Map<string, number>()
  /** Ids of the calls whose every card unmounted while they ran. */
  private readonly unwatched = new Set<string>()
  /** Ids of dropped calls, whose later reports are ignored. */
  private readonly dropped = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private revision = 0
  private loaded: BoardDefaults | undefined
  private loading: Promise<void> | undefined

  /** @param options - canvas opener, settings, animation setting, board defaults, clock, motion preference, palette. */
  constructor(private readonly options: LiveBuildsOptions) {}

  /** The build animation setting. */
  get animation(): BuildAnimationSetting {
    return this.options.animation
  }

  /** The clock the build animations run on, whose display frames views wait for. */
  get clock(): BuildClock {
    return this.options.clock
  }

  /**
   * The build animation's Config values now.
   * @returns the settings.
   */
  settings(): BuildSettings {
    return this.options.settings()
  }

  /**
   * Whether builds animate now: the animation is on and the system does not ask for reduced motion.
   * @returns whether a new session would draw with cursors.
   */
  animates(): boolean {
    return this.options.animation.enabled() && !this.options.reducedMotion()
  }

  /**
   * Start replaying the whole build of a published version on demand, on a stage of its own: the caller adds each
   * board with its frame drawn first and no earlier units, so every unit is drawn at the normal pace. Without the
   * animation, or with reduced motion, the session is over from the start.
   * @param zoom - the canvas scale of the view that replays, read when units arrive.
   * @returns the replay session.
   */
  rebuild(zoom: () => number): BuildSession {
    return new BuildSession({
      ...this.options.settings(), mode: 'replay', palette: this.options.palette, clock: this.options.clock, zoom,
      reducedMotion: !this.animates(), stage: undefined,
    })
  }

  /**
   * Take a card's report. A call enters only while running, and first drops the abandoned calls of its session and
   * turn; a creation then opens its canvas, and an edit is shown once its arguments name its artifact. A call whose
   * arguments are complete, or that published, completes its stream session; a failed one stops it. Reports of a
   * dropped call are ignored.
   * @param report - the call's id, session, turn, phase, whether its arguments are complete, text, and publication.
   */
  report(report: CallReport): void {
    let call = this.calls.get(report.callId)
    if (call === undefined) {
      if (report.phase !== 'running' || this.dropped.has(report.callId)) return
      const abandoned = [...this.calls.values()]
        .filter(other => other.sessionId === report.sessionId && other.turn === report.turn && this.abandoned(other))
      for (const other of abandoned) this.drop(other)
      call = new LiveCall(report.callId, report.sessionId, report.text, report.turn, abandoned.map(other => other.callId))
      call.written = report.written
      this.calls.set(report.callId, call)
      this.changed()
      if (report.text.toolName === 'artifact_create' || call.artifact !== undefined) this.options.openCall(call)
      this.join(call)
      call.changed()
      return
    }
    const textChanged = !sameCall(call.text, report.text)
    if (textChanged) {
      const named = call.artifact === undefined && report.text.artifact !== undefined && call.phase === 'running'
      call.text = report.text
      if (named) this.options.openCall(call)
    }
    if (call.phase !== 'running' || report.phase === 'running') {
      const written = call.phase === 'running' && report.written && !call.written
      if (written) this.markWritten(call)
      if (textChanged || written) {
        if (call.phase === 'running') this.join(call)
        call.changed()
      }
      return
    }
    call.phase = report.phase
    call.published = report.published
    if (report.phase === 'published') this.markWritten(call)
    else call.stream?.stop()
    this.changed()
    call.changed()
  }

  /**
   * Follow that a card of a call is mounted; see the module description.
   * @param callId - the card's tool call id, whether or not the call entered.
   * @returns the disposer to run when the card unmounts.
   */
  watch(callId: string): () => void {
    this.watchers.set(callId, (this.watchers.get(callId) ?? 0) + 1)
    this.unwatched.delete(callId)
    return () => {
      const left = (this.watchers.get(callId) as number) - 1
      if (left > 0) { this.watchers.set(callId, left); return }
      this.watchers.delete(callId)
      if (this.calls.get(callId)?.phase === 'running') this.unwatched.add(callId)
    }
  }

  /** Whether every card of a call unmounted while it ran; only a card reports its end, so it still runs. */
  private abandoned(call: LiveCall): boolean {
    return this.unwatched.has(call.callId)
  }

  /** Forget an abandoned call: its sessions stop, so its cursors and draft layers go, and its later reports are ignored. */
  private drop(call: LiveCall): void {
    this.calls.delete(call.callId)
    this.dropped.add(call.callId)
    this.unwatched.delete(call.callId)
    call.stream?.stop()
    call.replay?.stop()
    this.changed()
    call.changed()
  }

  /**
   * The live call of a tool call.
   * @param callId - a tool call id.
   * @returns the live call, or undefined for a call that never entered.
   */
  call(callId: string): LiveCall | undefined {
    return this.calls.get(callId)
  }

  /**
   * The live creation that published an artifact.
   * @param artifact - artifact id.
   * @returns the call, or undefined when no live creation published it.
   */
  creator(artifact: string): LiveCall | undefined {
    return [...this.calls.values()].find(call => call.text.toolName === 'artifact_create' && call.published?.id === artifact)
  }

  /**
   * The calls a view of a live call shows the drafts of: the earlier calls of its artifact whose stream sessions still
   * play, in the order they entered, then the call.
   * @param call - the view's call.
   * @returns the calls, oldest first.
   */
  chain(call: LiveCall): readonly LiveCall[] {
    const artifact = call.artifact
    const calls = [...this.calls.values()]
    const earlier = artifact === undefined ? [] : calls.slice(0, calls.indexOf(call))
    return [...earlier.filter(other => other.artifact === artifact && other.stream !== undefined && !other.stream.finished), call]
  }

  /**
   * The newest live edit of an artifact that is still worth showing: running, or published with its animation or
   * replay still to come.
   * @param artifact - artifact id.
   * @returns the call, or undefined.
   */
  editOf(artifact: string): LiveCall | undefined {
    let found: LiveCall | undefined
    for (const call of this.calls.values()) {
      if (call.text.toolName !== 'artifact_edit' || call.artifact !== artifact || call.phase === 'failed') continue
      if (call.phase === 'running' || !call.replayed || call.active() !== undefined) found = call
    }
    return found
  }

  /**
   * Create a call's stream or replay session with the current settings, on the stage of its artifact that still plays.
   * Without the animation, or with reduced motion, its frames show their units at once.
   * @param call - the call.
   * @param mode - `stream` for draft boards, `replay` for the published version.
   * @returns the session, also kept on the call.
   */
  session(call: LiveCall, mode: 'stream' | 'replay'): BuildSession {
    const existing = mode === 'stream' ? call.stream : call.replay
    if (existing !== undefined) return existing
    const settings = this.options.settings()
    const session = new BuildSession({
      ...settings, mode, palette: this.options.palette, clock: this.options.clock, zoom: () => call.zoom(),
      reducedMotion: this.options.reducedMotion() || !this.options.animation.enabled(), stage: this.stageOf(call),
    })
    if (mode === 'stream') call.stream = session
    else call.replay = session
    // A session or stage that ends changes what the call's card and its views follow; one that does not animate is
    // over at once.
    for (const followed of session.finished ? [] : [session, session.stage]) {
      const unsubscribe = followed.subscribe((frame) => {
        if (frame !== undefined) return
        unsubscribe()
        call.changed()
        this.changed()
      })
    }
    if (mode === 'stream' && call.turnOver) session.release()
    if (mode === 'stream' && call.phase === 'failed') session.stop()
    else if (mode === 'stream' && call.written) session.complete()
    call.changed()
    return session
  }

  /**
   * A draft board's part in its call's stream session, added on first use. A creation drafts the Host's default board
   * until the call names its boards; the first named board with the same entry takes that board over, with its name
   * and width, so the cursors already drawing it continue on the named board. Each board an edit drafts has a part of
   * its own, also where boards share one entry.
   * @param call - the call.
   * @param board - the draft board.
   * @param frame - whether the Layout cursor first draws the board's frame, as for a board the call creates.
   * @returns the board's handle and its id in the session's frames.
   */
  streamBoard(call: LiveCall, board: DraftBoard, frame: boolean): StreamBoard {
    const known = call.streamBoards.get(board.id)
    if (known !== undefined) return known
    // Only a creation drafts a default board; the boards an edit drafts are the edited version's, each its own, even
    // where several share one entry.
    const named = new Set(call.text.boards.map(item => item.id))
    const orphan = call.text.toolName !== 'artifact_create'
      ? undefined
      : [...call.streamBoards].find(([id, item]) => item.entry === board.entry && !named.has(id))
    if (orphan !== undefined) {
      call.streamBoards.delete(orphan[0])
      call.streamBoards.set(board.id, orphan[1])
      // Cursors and progress take the named board's name from here on, in later calls too.
      call.stream?.stage.rename(orphan[1].board, board.id, board.name, board.width)
      return orphan[1]
    }
    const handle = this.session(call, 'stream').board({ id: board.id, name: board.name, width: board.width, height: board.height }, { frame })
    const added = { handle, board: handle.board, entry: board.entry }
    call.streamBoards.set(board.id, added)
    // Views show a board's draft once it has its part.
    call.changed()
    return added
  }

  /** Mark a call written, which lets its stream session plan its units. */
  private markWritten(call: LiveCall): void {
    call.written = true
    call.stream?.complete()
  }

  /** Start a running call's stream session once its artifact's drawing plays, so the cursors wait for its units. */
  private join(call: LiveCall): void {
    if (call.stream === undefined && this.stageOf(call) !== undefined) this.session(call, 'stream')
  }

  /**
   * The stage of a call's artifact that still plays: the newest one of the call's own sessions or of another call of
   * the same artifact.
   */
  private stageOf(call: LiveCall): BuildStage | undefined {
    const artifact = call.artifact
    let found: BuildStage | undefined
    for (const other of this.calls.values()) {
      if (other !== call && (artifact === undefined || other.artifact !== artifact)) continue
      for (const session of [other.stream, other.replay]) {
        if (session !== undefined && !session.stage.finished) found = session.stage
      }
    }
    return found
  }

  /**
   * End a turn of a session: no later call of the turn will bring the files the pages of its calls link, so their
   * stream sessions stop waiting for them (see `session.ts`), and its abandoned calls, which will never end, are
   * dropped.
   * @param sessionId - the session whose turn ended.
   */
  endTurn(sessionId: string): void {
    for (const call of [...this.calls.values()]) {
      if (call.sessionId !== sessionId) continue
      if (this.abandoned(call)) { this.drop(call); continue }
      call.turnOver = true
      call.stream?.release()
    }
  }

  /**
   * Turn the build animation on or off; off stops every session, which shows everything at once.
   * @param enabled - whether the animation plays.
   */
  setAnimation(enabled: boolean): void {
    this.options.animation.set(enabled)
    if (enabled) return
    for (const call of this.calls.values()) {
      call.stream?.stop()
      call.replay?.stop()
    }
  }

  /**
   * The Host's board defaults, loading them on first use; a view lays out drafts once they arrive.
   * @returns the defaults, or undefined while they load or after the load failed, in which case the next use loads again.
   */
  boardDefaults(): BoardDefaults | undefined {
    if (this.loaded === undefined && this.loading === undefined) {
      this.loading = this.options.defaults().then(
        (defaults) => { this.loaded = defaults },
        (_error: unknown) => {
          // Drafts stay hidden without the defaults; the published version still shows once the call ends.
        },
      ).finally(() => {
        this.loading = undefined
        this.changed()
      })
    }
    return this.loaded
  }

  /**
   * Follow the set of live calls and the board defaults.
   * @param listener - called after a call enters or changes phase, and after the defaults load.
   * @returns the unsubscriber.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * The registry's revision, for `useSyncExternalStore`.
   * @returns a number that changes whenever subscribers are told.
   */
  version(): number {
    return this.revision
  }

  private changed(): void {
    this.revision += 1
    for (const listener of [...this.listeners]) listener()
  }
}
