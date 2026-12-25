/** Transcript card of one `artifact_create` or `artifact_edit` call. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, IconEyeOutlineRegular, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { readCall, type CallText } from './build/draft.ts'
import type { LiveBuilds, LiveCall } from './build/live.ts'
import { TeamProgress } from './BuildOverlay.tsx'
import { buildPreviewDocument } from './frame/document.ts'
import { fontsOfFiles, loadFrameFonts, type FrameFontName, type FrameFontStyles } from './frame/fonts.ts'
import { codeTail, liveProgress, utf8Bytes, type LiveProgress } from './live-call.ts'
import type { NS } from './locales.ts'
import { turnChange, type TurnCall, type TurnCards, type TurnGroup } from './turn-cards.ts'
import css from './ArtifactToolCard.module.css'

/** Panel access of the card. */
export interface ArtifactToolCardInjected {
  /** Show one artifact in the right sidebar of the card's session. */
  readonly open: (id: string) => void
  /** Published calls of the card's Session, which the cards of one turn share to show one card per artifact. */
  readonly turnCards: TurnCards
  /** The live calls of this Client, which the card reports its running call to; absent where no build plays. */
  readonly builds?: LiveBuilds | undefined
}

/** Registration shares of the card. */
export type ArtifactToolCardProps = ToolCallViewProps & PropsLocale<typeof NS> & InjectFace<ArtifactToolCardInjected>

/** What a published call's presentation metadata names. */
export interface CardMeta {
  readonly id: string
  readonly version: number
  readonly title: string
  readonly boards: readonly { readonly id: string; readonly name: string; readonly kind: string }[]
  /** The version note; absent when none was given or the result was recorded before notes were. */
  readonly note?: string
  /** Files an edit changed; absent on a creation and on results recorded before the count was. */
  readonly changedFiles?: number
  /** Session turn of the call; absent on results recorded before turns were, and on calls outside a turn. */
  readonly turn?: number
  /** Ids of the boards an edit added; absent when it added none and on results recorded before they were. */
  readonly addedBoards?: readonly string[]
}

/** Class names of the team progress, from the card's styles. */
const TEAM = {
  team: css.team, board: css.teamBoard, boardHead: css.teamHead, boardCount: css.teamCount, worker: css.worker,
  dot: css.workerDot, role: css.workerRole, status: css.workerStatus,
}

/** Shortest time between two updates of the running card's progress, in milliseconds. */
const LIVE_INTERVAL_MS = 250

/**
 * Error code of the Host's `ArtifactVersionConflictError`. Its reason is written for the model and names version
 * numbers, so the card shows its own copy instead.
 */
const VERSION_CONFLICT = 'ARTIFACT_VERSION_CONFLICT'

/** Shortest time between two renders of the live preview, in milliseconds. */
const PREVIEW_INTERVAL_MS = 500

const NO_PROGRESS: LiveProgress = { title: undefined, paths: [], current: undefined, files: new Map(), entry: undefined }

/**
 * Read the presentation metadata the artifact tools record. Optional fields of another type are ignored, so a result
 * recorded by any version of the tools still shows.
 * @param meta - the result's recorded presentation metadata.
 * @returns the published artifact, or undefined for metadata of another form.
 */
export function cardMeta(meta: unknown): CardMeta | undefined {
  if (typeof meta !== 'object' || meta === null || !('id' in meta) || !('version' in meta) || !('title' in meta) || !('boards' in meta)) return undefined
  const { id, version, title, boards } = meta
  if (typeof id !== 'string' || typeof version !== 'number' || typeof title !== 'string' || !Array.isArray(boards)) return undefined
  const parsed: CardMeta['boards'][number][] = []
  for (const board of boards as readonly unknown[]) {
    if (typeof board !== 'object' || board === null || !('id' in board) || !('name' in board) || !('kind' in board)) return undefined
    if (typeof board.id !== 'string' || typeof board.name !== 'string' || typeof board.kind !== 'string') return undefined
    parsed.push({ id: board.id, name: board.name, kind: board.kind })
  }
  const note = 'note' in meta && typeof meta.note === 'string' && meta.note !== '' ? meta.note : undefined
  const changed = 'changedFiles' in meta ? meta.changedFiles : undefined
  const turn = 'turn' in meta ? meta.turn : undefined
  const added = 'addedBoards' in meta && Array.isArray(meta.addedBoards) ? (meta.addedBoards as readonly unknown[]) : []
  const addedBoards = added.filter(board => typeof board === 'string')
  return {
    id, version, title, boards: parsed,
    ...note === undefined ? {} : { note },
    ...typeof changed === 'number' && Number.isSafeInteger(changed) && changed >= 0 ? { changedFiles: changed } : {},
    ...typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0 ? { turn } : {},
    ...addedBoards.length === 0 ? {} : { addedBoards },
  }
}

/**
 * Register a published call with its turn's group and follow that group. Registering and following happen in a layout
 * effect, so a later call of a turn hides its card, and the turn's first card shows the newest call, before the
 * browser paints.
 * @param cards - the Session's published calls.
 * @param call - the call, or undefined while it runs or when it failed.
 * @returns the turn's calls for the call's artifact, oldest first, undefined for a call without a turn; what a
 *   running later call of the group is doing, and that call's id, both undefined while none runs.
 */
function useTurnGroup(
  cards: TurnCards, call: TurnCall | undefined,
): { readonly group: TurnGroup | undefined; readonly activity: string | undefined; readonly runner: string | undefined } {
  const turn = call?.meta.turn
  const [group, setGroup] = useState(() => call === undefined || turn === undefined ? undefined : cards.group(turn, call.meta.id))
  const [activity, setActivity] = useState<string | undefined>(undefined)
  const [runner, setRunner] = useState<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (call === undefined || turn === undefined) return undefined
    const follow = (): void => {
      setGroup(cards.group(turn, call.meta.id))
      setActivity(cards.activity(turn, call.meta.id))
      setRunner(cards.runner(turn, call.meta.id))
    }
    const unsubscribe = cards.subscribe(turn, call.meta.id, follow)
    cards.add(turn, call)
    follow()
    return unsubscribe
  }, [cards, call, turn])
  return { group, activity, runner }
}

/**
 * Read the state of one group, or of a whole turn, and follow its changes.
 * @param cards - the Session's published calls.
 * @param turn - the Session turn, or undefined for none.
 * @param artifact - the artifact id; undefined to follow every group of the turn.
 * @param read - the reader; it returns the same value until what it reads changes.
 * @returns what `read` returns, or undefined without a turn.
 */
function useTurnRead<T>(
  cards: TurnCards, turn: number | undefined, artifact: string | undefined, read: (turn: number) => T,
): T | undefined {
  const subscribe = useCallback(
    (listener: () => void) => turn === undefined ? () => {} : cards.subscribe(turn, artifact, listener),
    [cards, turn, artifact],
  )
  return useSyncExternalStore(subscribe, () => turn === undefined ? undefined : read(turn))
}

function sameProgress(a: LiveProgress, b: LiveProgress): boolean {
  return a.title === b.title && a.entry === b.entry && a.paths.join('\n') === b.paths.join('\n')
    && a.current?.path === b.current?.path && a.current?.text === b.current?.text
    && a.files.size === b.files.size && [...a.files].every(([path, text]) => b.files.get(path) === text)
}

/**
 * Follow a value that may change on every render, showing a change at most once per interval counted from the mount
 * or the last shown change: a change after a quiet interval shows at once, and otherwise the newest value shows when
 * the interval ends.
 * @param value - the value of this render.
 * @param interval - shortest time between two shown changes, in milliseconds.
 * @param same - whether two values show the same.
 * @returns the value to show.
 */
function useThrottled<T>(value: T, interval: number, same: (a: T, b: T) => boolean): T {
  const [shown, setShown] = useState(value)
  const shownAt = useRef(Date.now())
  const latest = useRef(value)
  latest.current = value
  useEffect(() => {
    if (same(shown, value)) return undefined
    const show = (): void => {
      shownAt.current = Date.now()
      setShown(latest.current)
    }
    const wait = shownAt.current + interval - Date.now()
    if (wait <= 0) { show(); return undefined }
    const timer = setTimeout(show, wait)
    return () => { clearTimeout(timer) }
  })
  return shown
}

/** Stylesheets of a preview that names no bundled font. */
const NO_FONTS: FrameFontStyles = {}

/**
 * Stylesheets of the bundled fonts the files being written name, for the live preview. They stay empty until the
 * fonts' chunks load, and the last loaded ones stay while a newly named font loads; a chunk that fails to load leaves
 * the preview in the page's fallback faces. The fonts load again only when the set of named fonts changes.
 * @param files - the files written so far.
 * @param active - whether the preview shows.
 * @returns the stylesheets, empty when the files name no bundled font or the preview is off.
 */
function usePreviewFonts(files: ReadonlyMap<string, string>, active: boolean): FrameFontStyles {
  const named = useMemo(() => active ? fontsOfFiles(files).join(' ') : '', [files, active])
  const [styles, setStyles] = useState(NO_FONTS)
  useEffect(() => {
    if (named === '') return
    let current = true
    loadFrameFonts(named.split(' ') as FrameFontName[]).then(
      (loaded) => { if (current) setStyles(loaded) },
      (_error: unknown) => {
        // The preview is a draft view; the board reports a font that does not load once the version is published.
      },
    )
    return () => { current = false }
  }, [named])
  return named === '' ? NO_FONTS : styles
}

/** File size as the running card shows it. */
function sizeLabel(t: ArtifactToolCardProps['t'], text: string): string {
  const bytes = utf8Bytes(text)
  return bytes < 1024 ? t('sizeBytes', { bytes }) : t('sizeKilobytes', { kilobytes: (bytes / 1024).toFixed(1) })
}

/** No subscription, for a card without live calls. */
function noSubscription(): () => void {
  return () => {}
}

/**
 * Read one live call of this Client and follow its changes.
 * @param builds - the live calls; absent where no build plays.
 * @param callId - the call, or undefined for none.
 * @returns the call, undefined before the registry has it; re-rendering whenever the registry or the call changes.
 */
function useLiveCallOf(builds: LiveBuilds | undefined, callId: string | undefined): LiveCall | undefined {
  const live = useSyncExternalStore(
    builds?.subscribe.bind(builds) ?? noSubscription, () => callId === undefined ? undefined : builds?.call(callId),
  )
  useSyncExternalStore(listener => live?.subscribe(listener) ?? (() => {}), () => live?.version() ?? 0)
  return live
}

/**
 * Show a running call's progress, a failed call as its reason (for a version conflict, copy without the version
 * numbers the model reads), and a published artifact as a row that opens it beside
 * the conversation. The published row names the artifact's title and what the turn did to it, such as "Created",
 * "Updated · <note>", or "Added board <name>", without a version number. The calls of one turn that published one
 * artifact share one row, at the turn's first such call, showing the artifact as the newest of them left it; the later
 * calls' cards render nothing (see {@link TurnCards}). While such a later edit runs, the turn's row shows what it is
 * editing in place of what happened, and the edit shows no card of its own once its arguments name the artifact; an
 * edit in a turn that already published shows none until then either. Calls recorded before turns were each keep their
 * own row. While a creation streams, the card names its title and the file being written
 * with its size and last lines, and previews its page without running scripts; while an edit streams, it names the
 * files being edited and the last lines of the new text. A call the card watched finish opens the artifact once,
 * unless its creation already opened its canvas; a card mounted on a settled call, such as a reloaded transcript, does
 * not.
 *
 * A card that watched its call run reports what the call wrote, its turn, whether its arguments are complete, and how
 * it ended to `builds`, and tells `builds` while it is mounted, so a call whose card unmounts unsettled counts as
 * abandoned (see `build/live.ts`).
 * While the call's build animation plays, the card shows the team drawing each board (see {@link TeamProgress}) and
 * keeps the preview and the code tail behind the preview toggle, off until the user turns it on. The drawing may go on
 * after the result: until it ends, is skipped, or the animation is turned off, the card keeps the progress and its row
 * says the artifact is being drawn instead of what the turn did. The turn's row shows the team of a later call of its
 * group, which has no card of its own, while that call's animation plays.
 *
 * The preview follows the application theme: its frame's `color-scheme` changes in place, and because the preview runs
 * no scripts, its document is rebuilt with the new `data-theme` on its root element. It shows the bundled fonts the
 * files name once their chunks load.
 * @param props - the tool call at its current stage, the application theme, the panel opener, and copy.
 * @returns the card.
 */
export function ArtifactToolCard(props: ArtifactToolCardProps) {
  const { t, open, useTheme, turnCards } = props
  const theme = useTheme(snapshot => snapshot.active.colorScheme)
  const editing = props.toolName === 'artifact_edit'
  const running = props.phase !== 'result'
  const result = props.phase === 'result' && !props.block.isError ? props.block : undefined
  const meta = useMemo(() => result === undefined ? undefined : cardMeta(result.meta), [result])
  const call = useMemo<TurnCall | undefined>(
    () => result === undefined || meta === undefined ? undefined : { callId: props.callId, seq: result.seq, created: !editing, meta },
    [result, meta, props.callId, editing],
  )
  const { group, activity: groupActivity, runner } = useTurnGroup(turnCards, call)
  const watched = useRef(running)
  const published = meta?.id
  const { builds, callId, sessionId } = props
  const live = useLiveCallOf(builds, callId)
  // The turn's card shows the team of the turn's running or newest later call, whose own card shows nothing.
  const leading = runner ?? group?.at(-1)?.callId
  const later = useLiveCallOf(builds, leading === callId ? undefined : leading)
  useEffect(() => {
    if (published === undefined || !watched.current) return
    watched.current = false
    // A creation with a live call already shows on the canvas it opened.
    if (!editing && live !== undefined) return
    open(published)
  }, [published, open, editing, live])
  // The arguments are read during the render that has them; the registry keeps the plain reading.
  const written = useRef<CallText | undefined>(undefined)
  if (running) written.current = readCall(props.toolName, props.block.args)
  const reported = written.current
  const phase = running ? 'running' : meta === undefined ? 'failed' : 'published'
  // A card that unmounts while its call runs, as when the transcript drops a call of a broken model request, leaves the
  // call abandoned.
  useEffect(() => builds?.watch(callId), [builds, callId])
  useEffect(() => {
    if (builds === undefined || reported === undefined) return
    builds.report({
      callId, sessionId, phase, written: props.phase !== 'preparing', text: reported,
      ...props.phase === 'result' ? {} : { turn: props.block.turn },
      ...meta === undefined ? {} : { published: { id: meta.id, version: meta.version } },
    })
  })
  const session = live?.active()

  const progress = useThrottled(running ? liveProgress(props.toolName, props.block.args) : NO_PROGRESS, LIVE_INTERVAL_MS, sameProgress)
  // A running edit of an artifact its turn already published shows its progress on that turn's card instead of its own.
  const runningTurn = running && editing ? props.block.turn : undefined
  const target = runningTurn !== undefined && props.block.args.complete('id') ? props.block.args.text('id') : undefined
  const merged = useTurnRead(turnCards, runningTurn, target, (turn) => {
    // Until the id is complete, an edit in a turn that already published is most likely another part of that work.
    if (target === undefined) return turnCards.published(turn)
    const leader = turnCards.group(turn, target)?.[0].callId
    return leader !== undefined && leader !== props.callId
  }) === true
  const activity = merged && target !== undefined
    ? progress.paths.length === 0 ? t('cardUpdating') : t('cardEditingFiles', { paths: progress.paths.join(', ') })
    : undefined
  useLayoutEffect(() => {
    if (runningTurn === undefined || target === undefined || activity === undefined) return undefined
    turnCards.report(runningTurn, target, props.callId, activity)
    return () => { turnCards.report(runningTurn, target, props.callId, undefined) }
  }, [turnCards, runningTurn, target, props.callId, activity])
  const [chosen, setChosen] = useState<boolean | undefined>(undefined)
  // The team's progress takes the preview's place until the user asks for the preview.
  const previewing = chosen ?? session === undefined
  const togglePreviewing = useCallback((): void => { setChosen(!previewing) }, [previewing])
  const previewSource = useThrottled(progress, PREVIEW_INTERVAL_MS, sameProgress)
  const { entry, files } = previewSource
  const fonts = usePreviewFonts(files, !editing && previewing && entry !== undefined)
  const preview = useMemo(
    () => !editing && previewing && entry !== undefined ? buildPreviewDocument({ entry, files, theme, fonts }) : undefined,
    [editing, previewing, entry, files, theme, fonts],
  )
  const tail = progress.current === undefined ? '' : codeTail(progress.current.text)
  const tailView = useRef<HTMLPreElement | null>(null)
  useLayoutEffect(() => {
    const view = tailView.current
    if (view !== null) view.scrollTop = view.scrollHeight
  }, [tail])

  if (merged) return null
  if (running) {
    const { title, paths, current } = progress
    const heading = editing
      ? paths.length === 0 ? t('cardEditing') : t('cardEditingFiles', { paths: paths.join(', ') })
      : title === undefined || title === '' ? t('cardCreating') : t('cardCreatingTitle', { title })
    return (
      <div className={css.card}>
        <div className={css.live}>
          <div className={css.liveHead}>
            <TextShimmer active>{heading}</TextShimmer>
            {(session !== undefined || !editing && progress.entry !== undefined) && (
              <Button size="sm" variant="outline" className={css.previewToggle} icon={<IconEyeOutlineRegular size={14} />}
                aria-pressed={previewing} onClick={togglePreviewing}>
                {t('livePreview')}
              </Button>
            )}
          </div>
          {session !== undefined && <TeamProgress session={session} classes={TEAM} t={t} />}
          {!editing && current !== undefined && (
            <div className={css.liveFile}>
              <span className={css.livePath}>{t('cardWriting', { path: current.path })}</span>
              <span className={css.liveSize}>{sizeLabel(t, current.text)}</span>
            </div>
          )}
          {preview !== undefined && entry !== undefined && (
            <iframe
              className={css.preview}
              // No sandbox token: the preview runs no scripts, submits no forms, and opens nothing.
              sandbox=""
              srcDoc={preview}
              referrerPolicy="no-referrer"
              title={t('livePreviewTitle', { path: entry })}
              tabIndex={-1}
              style={{ colorScheme: theme }}
            />
          )}
          {tail !== '' && previewing && <pre ref={tailView} className={css.tail} aria-label={t('liveCode')}>{tail}</pre>}
        </div>
      </div>
    )
  }
  const { block } = props
  if (call === undefined) {
    const reason = block.error?.code === VERSION_CONFLICT
      ? t('cardConflict')
      : block.error?.reason ?? block.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    return <div className={css.card}><p className={css.failed}>{t('cardFailed')}</p>{reason !== '' && <p className={css.reason}>{reason}</p>}</div>
  }
  const calls = group ?? [call] as const
  // A later call of the turn shows nothing: the turn's first card shows the artifact as the newest call left it.
  if (calls[0].callId !== call.callId) return null
  const latest = calls.reduce((_previous, next) => next).meta
  const change = turnChange(calls)
  const team = later?.active() ?? session
  const detail = change.kind === 'created'
    ? change.boards === 1 ? t('cardCreated') : t('cardCreatedBoards', { count: change.boards })
    : change.kind === 'added'
      ? t(change.names.length === 1 ? 'cardAddedBoard' : 'cardAddedBoards', { names: change.names.join(', ') })
      : change.note === undefined ? t('cardUpdated') : t('cardUpdatedNote', { note: change.note })
  return (
    <div className={css.card}>
      {team !== undefined && <div className={css.live}><TeamProgress session={team} classes={TEAM} t={t} /></div>}
      <button type="button" className={css.row} onClick={() => { open(latest.id) }}>
        <span className={css.glyph} aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" />
            <path d="M2.5 5.5H13.5M6 8.5L4.75 9.75L6 11M10 8.5L11.25 9.75L10 11" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className={css.text}>
          <span className={css.title}>{latest.title}</span>
          <span className={css.detail}>
            {groupActivity !== undefined
              ? <TextShimmer active>{groupActivity}</TextShimmer>
              : team === undefined ? detail : <TextShimmer active>{t('cardDrawing')}</TextShimmer>}
          </span>
        </span>
        <span className={css.open}>{t('open')}</span>
      </button>
    </div>
  )
}
