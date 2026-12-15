/**
 * How an artifact view shows its live calls (see `build/live.ts`): which calls it shows, their draft boards and their
 * frames over the published ones, the boards still waiting for their frame to be drawn, and the deferral of the next
 * published page while a draft is not ready; and how a canvas plays build animations, of live calls or of a replay the
 * user started: the cursors over the canvas, the camera that follows them, and the Follow and Skip animation buttons.
 *
 * Each call's draft carries the files of the later written calls of its chain. A written call's board whose page links a
 * stylesheet, or a module script that builds the page, that its draft lacks is held (`BuildBoardHandle.lacking`) until
 * a later call writes the file, its turn ends, or the link wait passes; a covered board names the file being written by
 * the call it waits for.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Box } from './board-arrange.ts'
import { fitView, type CanvasFollow } from './BoardCanvas.tsx'
import { BoardAvatars, BuildOverlay } from './BuildOverlay.tsx'
import { BuildCamera } from './build/camera.ts'
import { draftOf, missingFiles, type CallDraft, type DraftBoard } from './build/draft.ts'
import type { LiveBuilds, LiveCall, StreamBoard } from './build/live.ts'
import type { BuildFrames, BuildSession, BuildStage } from './build/session.ts'
import { MIN_UNIT_SIZE } from './build/settings.ts'
import { BOARD_UNIT, type BuildUnit } from './build/units.ts'
import { DraftFrame, type DraftFrameProps } from './DraftFrame.tsx'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { NS } from './locales.ts'
import type { PageSize } from './page-height.ts'
import css from './ArtifactView.module.css'

/** How long a draft board's frame fades out over its published frame, in milliseconds; the stylesheet matches it. */
const CROSSFADE_MS = 250

/** The live calls a view shows. */
export interface LiveCalls {
  /** The view's call: the newest live edit of its artifact, else the call its address names. */
  readonly call: LiveCall
  /** The calls whose drafts the view shows: earlier calls of the artifact still drawing, oldest first, then `call`. */
  readonly calls: readonly LiveCall[]
}

/**
 * The live calls a view shows: the newest live edit of its artifact, else the call its address names, after the
 * earlier calls of the artifact whose drawing still plays.
 * @param builds - the live calls; absent where no build plays.
 * @param callId - the call the view's address names, if any.
 * @param id - the artifact the view shows, if known.
 * @returns the calls, re-rendering whenever the registry or the view's call changes; undefined without a live call.
 */
export function useLiveCalls(builds: LiveBuilds | undefined, callId: string | undefined, id: string | undefined): LiveCalls | undefined {
  const call = useLiveCall(builds, callId, id)
  return call === undefined || builds === undefined ? undefined : { call, calls: builds.chain(call) }
}

/**
 * The live call a view shows: the newest live edit of its artifact, else the call its address names.
 * @param builds - the live calls; absent where no build plays.
 * @param callId - the call the view's address names, if any.
 * @param id - the artifact the view shows, if known.
 * @returns the call, re-rendering whenever the registry or the call changes.
 */
export function useLiveCall(builds: LiveBuilds | undefined, callId: string | undefined, id: string | undefined): LiveCall | undefined {
  const subscribe = (listener: () => void): (() => void) => builds?.subscribe(listener) ?? (() => {})
  useSyncExternalStore(subscribe, () => builds?.version() ?? 0)
  const edit = id === undefined ? undefined : builds?.editOf(id)
  const call = edit ?? (callId === undefined ? undefined : builds?.call(callId))
  useSyncExternalStore(listener => call?.subscribe(listener) ?? (() => {}), () => call?.version() ?? 0)
  return call
}

/**
 * Board ids in a stage's frames whose frame the Layout cursor has drawn: once its board unit reveals, the board shows.
 * @param stage - the stage of a creation's stream session, or undefined.
 * @returns the drawn boards, a new set whenever one is added.
 */
export function useDrawnBoards(stage: BuildFrames | undefined): ReadonlySet<string> {
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (stage === undefined) return undefined
    return stage.subscribe((frame) => {
      if (frame === undefined) return
      const reached = [
        ...frame.units.filter(unit => unit.id === BOARD_UNIT && unit.phase === 'revealing').map(unit => unit.board),
        ...frame.reveals.filter(reveal => reveal.id === BOARD_UNIT).map(reveal => reveal.board),
      ]
      setDrawn(current => reached.every(board => current.has(board)) ? current : new Set([...current, ...reached]))
    })
  }, [stage])
  return drawn
}

/**
 * Re-render whenever a value read from the stages' state changes, checked on each of their frames.
 * @param stages - the stages.
 * @param read - reads the value; it returns equal strings while nothing it shows changed.
 */
function useStageValue(stages: readonly BuildFrames[], read: () => string): void {
  const kept = useRef(stages)
  if (kept.current.length !== stages.length || kept.current.some((stage, index) => stage !== stages[index])) kept.current = stages
  const current = kept.current
  const subscribe = useMemo(() => (listener: () => void) => {
    const stops = current.map(stage => stage.subscribe(() => { listener() }))
    return () => { for (const stop of stops) stop() }
  }, [current])
  useSyncExternalStore(subscribe, read)
}

/** What a view needs to show its live calls' drafts and animation. */
export interface LiveCanvasInput extends PropsLocale<typeof NS> {
  readonly builds: LiveBuilds
  /**
   * The view's live calls; undefined once none is live, as after an edit's drawing ended and its version loaded, when
   * the calls the view showed keep their draft layers until those go.
   */
  readonly live: LiveCalls | undefined
  /** The boards and files of the version on screen, which an edit's drafts start from. */
  readonly base: { readonly boards: readonly ArtifactBoard[]; readonly files: ReadonlyMap<string, string> } | undefined
  /** Number of the version on screen; a call's drafts give way to its published boards once it or a later one shows. */
  readonly version: number | undefined
  /** Ids of the boards of the version on screen. */
  readonly shown: ReadonlySet<string>
  /** Boards whose published frame finished its first load, by board id. */
  readonly loaded: ReadonlySet<string>
  readonly hub: FrameHub
  readonly theme: FrameTheme
  /** Canvas rectangle of each board on the canvas, its shown height included, by board id. */
  readonly boxes: () => ReadonlyMap<string, Box>
  /** The canvas zoom now. */
  readonly zoom: () => number
  /** A draft page's size report. */
  readonly onPageSize: (board: string, base: number, size: PageSize | undefined) => void
  /**
   * The units of a board's published page, which an edit that rewrites the page whole compares its draft with: at once
   * when its frame is connected, else once it connects, as in a view mounted while the call draws.
   * @param board - the canvas board id.
   * @returns the units in document order, or undefined when the page does not answer.
   */
  readonly scan: (board: string) => Promise<readonly BuildUnit[] | undefined>
  /** Show every board, as the camera does once an animation it followed ends. */
  readonly fit: () => void
}

/** Live calls as the view shows them. */
export interface LiveCanvas {
  /** The view's call's draft boards; empty before the Host's board defaults load. */
  readonly draft: CallDraft
  /**
   * While the view's call is a running creation without a draft board, a writing state to centre on the canvas: it
   * names the file being written, if any; null otherwise.
   */
  readonly placeholder: ReactNode
  /** Boards of a creation still waiting for their frame to be drawn. */
  readonly pending: ReadonlySet<string>
  /**
   * The draft layers of a board, to stack over its published frame; null once the published frame shows alone.
   * @param board - the canvas board.
   * @returns the layers.
   */
  readonly layer: (board: ArtifactBoard) => ReactNode
  /**
   * Whether a board's published frame defers its next document (see `ArtifactFrame.tsx`): while a draft layer of the
   * board is not ready to show its page, the board keeps the published page it showed before.
   * @param board - the canvas board id.
   * @returns whether to defer.
   */
  readonly defer: (board: string) => boolean
  /** Whether the calls' animation plays. */
  readonly playing: boolean
  readonly overlay: ReactNode
  readonly labelExtra: (board: ArtifactBoard) => ReactNode
  /** The camera to follow, while the user has not taken the view over and an animation plays. */
  readonly follow: CanvasFollow | undefined
  /** While an animation plays: Skip animation, and Follow once the user took the view over. */
  readonly controls: ReactNode
}

/** A call's draft layer of one board. */
interface Layer {
  readonly call: LiveCall
  readonly board: DraftBoard
  readonly part: StreamBoard
}

/** Draft frames removed when their published frame showed, by `<call>\n<board>`: the set fading out, and the set gone. */
interface Retired {
  readonly fading: ReadonlySet<string>
  readonly gone: ReadonlySet<string>
}

const NONE: ReadonlySet<string> = new Set()
const NO_DRAFT: CallDraft = { boards: [], files: new Map(), writing: undefined }

/** Key of a call's draft frame of one board. */
function layerKey(call: LiveCall, board: string): string {
  return `${call.callId}\n${board}`
}

/** What a view needs to play build animations on its canvas. */
export interface PlaybackInput extends PropsLocale<typeof NS> {
  /** The stages that play, in drawing order; empty while none plays. */
  readonly stages: readonly BuildStage[]
  /** What the stages play for, such as the view's call; the camera follows anew whenever it changes. */
  readonly owner: object
  /** Canvas rectangle of each board on the canvas, by canvas board id. */
  readonly boxes: () => ReadonlyMap<string, Box>
  /** The canvas zoom now. */
  readonly zoom: () => number
  /** Show every board, as the camera does once an animation it followed ends. */
  readonly fit: () => void
  /**
   * The id a canvas board has in the stages' frames.
   * @param board - a canvas board id.
   * @returns its id in the frames.
   */
  readonly board: (board: string) => string
}

/** Build animations as a canvas plays them. */
export interface Playback {
  /** Whether an animation plays. */
  readonly playing: boolean
  /** The cursors and boxes over the boards while an animation plays. */
  readonly overlay: ReactNode
  /** The avatars of the cursors drawing a board while an animation plays. */
  readonly labelExtra: (board: ArtifactBoard) => ReactNode
  /** The camera to follow, while the user has not taken the view over and an animation plays. */
  readonly follow: CanvasFollow | undefined
  /** While an animation plays: Skip animation, and Follow once the user took the view over; null otherwise. */
  readonly controls: ReactNode
}

interface LayerFrameProps extends Omit<DraftFrameProps, 'onPageSize'> {
  /** Whether this layer reports its page's size: only the shown layer does, until the published frame took over. */
  readonly reports: boolean
  readonly boardId: string
  readonly baseHeight: number
  readonly onBoardPageSize: (board: string, base: number, size: PageSize | undefined) => void
}

function LayerFrame({ reports, boardId, baseHeight, onBoardPageSize, ...frame }: LayerFrameProps) {
  const sizes = useCallback(
    (size: PageSize): void => { onBoardPageSize(boardId, baseHeight, size) },
    [onBoardPageSize, boardId, baseHeight],
  )
  return <DraftFrame {...frame} onPageSize={reports ? sizes : undefined} />
}

/** Keep focus where it is on a pointer press, so keys keep reaching the canvas. */
function keepFocus(event: { preventDefault: () => void }): void { event.preventDefault() }

/** Playback while no animation plays. */
const IDLE: Playback = { playing: false, overlay: null, labelExtra: () => null, follow: undefined, controls: null }

/**
 * Play build animations on a canvas: the cursors over the boards, the avatars after their names, and the camera that
 * follows the drawing from the start of each owner until the user moves the view or works with the boards; the Follow
 * button resumes it while the animation plays, and the Skip animation button ends every stage at once. An animation the
 * camera followed to its end leaves every board in view.
 * @param input - the stages, their owner, canvas geometry, the fit, the board ids in the frames, and copy; undefined
 *   where nothing plays.
 * @returns the overlay, label extras, camera, and buttons.
 */
export function useBuildPlayback(input: PlaybackInput | undefined): Playback {
  const owner = input?.owner
  const stages = input?.stages ?? []
  const [following, setFollowing] = useState({ owner, on: true })
  // Each new owner starts followed.
  const follows = following.owner === owner ? following.on : true
  const playing = stages.length > 0
  const fit = input?.fit
  // An animation the camera followed to its end leaves every board in view.
  const followedEnd = useRef(false)
  // The camera follower of the stage the camera follows, made anew for each stage.
  const camera = useRef<{ readonly stage: BuildStage; readonly camera: BuildCamera } | undefined>(undefined)
  useEffect(() => {
    if (playing) { followedEnd.current = follows; return }
    if (!followedEnd.current) return
    followedEnd.current = false
    fit?.()
  }, [playing, follows, fit])
  const boxesOf = input?.boxes
  const boardOf = input?.board
  const boardsOf = useCallback((): Map<string, Box> => {
    const boxes = boxesOf?.() ?? new Map<string, Box>()
    const out = new Map(boxes)
    if (boardOf !== undefined) for (const [canvas, box] of boxes) out.set(boardOf(canvas), box)
    return out
  }, [boxesOf, boardOf])
  const resumeFollow = useCallback((): void => { setFollowing({ owner, on: true }) }, [owner])
  const inputStages = input?.stages
  const skip = useCallback((): void => { for (const item of inputStages ?? []) item.stop() }, [inputStages])
  if (input === undefined || !playing) return IDLE
  const { t } = input
  const stage = stages.at(-1) as BuildStage
  return {
    playing,
    overlay: <BuildOverlay sessions={stages} boards={boardsOf} zoom={input.zoom} t={t} />,
    labelExtra: board => <BoardAvatars sessions={stages} board={input.board(board.id)} t={t} />,
    follow: follows
      ? {
        goal: (viewport) => {
          const frame = stage.current
          if (frame === undefined) return undefined
          if (camera.current?.stage !== stage) camera.current = { stage, camera: new BuildCamera() }
          return camera.current.camera.goal(frame, boardsOf(), viewport, fitView)
        },
        release: () => { setFollowing({ owner, on: false }) },
      }
      : undefined,
    controls: (
      <>
        {!follows && <Button size="sm" variant="ghost" onMouseDown={keepFocus} onClick={resumeFollow}>{t('buildFollow')}</Button>}
        <Button size="sm" variant="ghost" onMouseDown={keepFocus} onClick={skip}>{t('buildSkip')}</Button>
      </>
    ),
  }
}

/**
 * Show a view's live calls on its canvas. Each call's draft frames stay over the published frames until the call
 * finished drawing their board, its version or a later one shows, and the board's published frame shows its page, also
 * once a later call is the view's call or no call is live any more; they then fade out over 250 ms. A later call's
 * draft frame of a board waits under the earlier call's: hidden while its units wait for its call to be written, then
 * painting its page under the earlier call's opaque frame; it takes the board over only once the earlier call finished
 * drawing the board and the later frame had two display frames to paint its page, so one board shows one call's drawing
 * at a time and never a blank page between two. An edit that rewrites a published page whole compares its draft with
 * that page (see `scan`), so its draft shows the unchanged parts at once and draws only the others. A draft frame whose
 * units wait for its call to be written (see `build/session.ts`) never shows its page. On a board with nothing drawn
 * yet it covers the board, naming the file being written while the call's arguments stream, or only that the call is
 * being written before it reaches a file, so a creation's board never shows its unstyled draft; on a board that has
 * shown a drawing or a published page it stays hidden, and the board keeps what it shows: the earlier call's drawing,
 * or the published page shown before, since the board's published frame defers its next document while a draft layer of
 * the board is not ready (`defer`). A creation's board shows from the moment the call names it; before that, the canvas
 * shows a centred writing state instead of no board (`placeholder`). The animation plays as {@link useBuildPlayback}
 * describes, from the start of each call.
 * @param input - the registry, the calls, the version on screen, frame loads, hub, theme, canvas geometry, scans, size
 *   handler, and copy.
 * @returns the drafts, the writing state, the pending boards, the board layers, the deferral of published frames, the
 *   overlay, the label extras, the camera, and the buttons; undefined while the view shows no call.
 */
export function useLiveCanvas(input: LiveCanvasInput | undefined): LiveCanvas | undefined {
  // An earlier call leaves the chain once its drawing ended, and the view's call leaves it once a later call of its
  // artifact becomes the view's call or none is live; unless it failed or was dropped, it keeps its layers until they
  // fade out or give way to a later call's ready layer.
  const kept = useRef<readonly LiveCall[]>([])
  const chained = input?.live?.calls ?? []
  const artifact = input?.live?.call.artifact
  const calls = input === undefined
    ? []
    : [...kept.current.filter(item => !chained.includes(item) && item.phase !== 'failed' && input.builds.call(item.callId) === item
      && (artifact === undefined || item.artifact === artifact)), ...chained]
  // Without a live call, the newest call whose layers remain stands in for the view's call.
  const call = input?.live?.call ?? calls.at(-1)
  const [retired, setRetired] = useState<Retired>({ fading: NONE, gone: NONE })
  const { fading, gone } = retired
  // Layers whose units no longer wait and that had two display frames to paint their page, by `<call>\n<board>`.
  const [painted, setPainted] = useState<ReadonlySet<string>>(NONE)
  // Boards that showed a drawing or a published page, which a held draft never covers again.
  const seen = useRef(new Set<string>())
  const creator = calls.find(item => item.text.toolName === 'artifact_create')
  const drawn = useDrawnBoards(creator?.stream?.stage)
  const defaults = input?.builds.boardDefaults()
  // A call's drafts also have the files the later written calls of the chain wrote, such as the stylesheet its page
  // links that a later call brought.
  const drafts = new Map(calls.map((item, index): [LiveCall, CallDraft] => {
    if (defaults === undefined) return [item, NO_DRAFT]
    const draft = draftOf(item.text, defaults, input?.base)
    const later = calls.slice(index + 1).filter(other => other.written).flatMap(other => [...other.text.written])
    return [item, later.length === 0 ? draft : { ...draft, files: new Map([...draft.files, ...later]) }]
  }))
  const stages = [...new Set(calls.flatMap(item => item.active() ?? []))]
  // Which board each call finished drawing, as the stages' frames reveal its units, and whose units still wait for the
  // call to be written; a board's part belongs to the call's stream.
  const finished = (item: LiveCall, part: StreamBoard): boolean => (item.stream as BuildSession).drawn(part.board)
  const held = (item: LiveCall, part: StreamBoard): boolean => (item.stream as BuildSession).waiting(part.board)
  const readDrawn = (): string => calls.flatMap(item => [...item.streamBoards].map(([board, part]) =>
    `${layerKey(item, board)}\n${String(finished(item, part))}${String(held(item, part))}`)).join('\n')
  useStageValue(stages, readDrawn)
  const onScreen = (item: LiveCall): boolean =>
    item.published !== undefined && input?.version !== undefined && input.version >= item.published.version
  // A layer is ready to take its board over once its units no longer wait and it had time to paint its page.
  const ready = (layer: Layer): boolean => !held(layer.call, layer.part) && painted.has(layerKey(layer.call, layer.board.id))
  // The draft layers of each board, oldest first, without those that are gone or that gave way to a later ready layer.
  const layersOf = (board: string): Layer[] => {
    const stack = calls.flatMap((item): Layer[] => {
      const shown = drafts.get(item)?.boards.find(draft => draft.id === board)
      const part = item.streamBoards.get(board)
      return shown === undefined || part === undefined || gone.has(layerKey(item, board)) ? [] : [{ call: item, board: shown, part }]
    })
    // A layer whose call finished drawing the board gives way to a later call's layer once that one is ready.
    return stack.filter((layer, index) => !finished(layer.call, layer.part) || !stack.slice(index + 1).some(ready))
  }
  const retiring = input === undefined
    ? []
    : calls.flatMap(item => (drafts.get(item) as CallDraft).boards.flatMap((board) => {
      const top = layersOf(board.id).at(-1)
      const due = top?.call === item && onScreen(item) && finished(item, top.part) && !fading.has(layerKey(item, board.id))
        && (!input.shown.has(board.id) || input.loaded.has(board.id))
      return due ? [layerKey(item, board.id)] : []
    }))
  const retiringKey = retiring.join('\t')
  useEffect(() => {
    if (retiringKey === '') return
    setRetired(current => ({ ...current, fading: new Set([...current.fading, ...retiringKey.split('\t')]) }))
  }, [retiringKey])
  const fadingKey = [...fading].filter(key => !gone.has(key)).join('\t')
  useEffect(() => {
    if (fadingKey === '') return undefined
    const timer = setTimeout(() => {
      setRetired(current => ({ ...current, gone: new Set([...current.gone, ...fadingKey.split('\t')]) }))
    }, CROSSFADE_MS)
    return () => { clearTimeout(timer) }
  }, [fadingKey])
  // Each draft board takes its part in its call's stream session after the render that shows it first; an edit's board
  // also compares its page with the published page it rewrites.
  const unjoined = calls.flatMap(item => (drafts.get(item) as CallDraft).boards.filter(board => !item.streamBoards.has(board.id))
    .map(board => layerKey(item, board.id))).join('\t')
  useLayoutEffect(() => {
    if (input === undefined || unjoined === '') return
    for (const item of calls) {
      const creating = item.text.toolName === 'artifact_create'
      for (const board of (drafts.get(item) as CallDraft).boards) {
        const joined = item.streamBoards.has(board.id)
        const part = input.builds.streamBoard(item, board, creating)
        if (joined || creating || !input.shown.has(board.id)) continue
        void input.scan(board.id).then((units) => { part.handle.compare(units) })
      }
    }
  }, [unjoined])
  // A layer whose units no longer wait paints its page for two display frames before it may take its board over.
  const unpainted = calls.flatMap(item => [...item.streamBoards].flatMap(([board, part]) =>
    held(item, part) || painted.has(layerKey(item, board)) ? [] : [layerKey(item, board)])).join('\t')
  useEffect(() => {
    if (input === undefined || unpainted === '') return undefined
    const { clock } = input.builds
    let cancel = clock.frame(() => {
      cancel = clock.frame(() => { setPainted(current => new Set([...current, ...unpainted.split('\t')])) })
    })
    return () => { cancel() }
  }, [unpainted])
  // A written call's board whose page links files the artifact does not have yet waits for them; only boards whose
  // units still wait are read.
  const waits = calls.flatMap(item => item.written
    ? (drafts.get(item) as CallDraft).boards.flatMap((board) => {
      const part = item.streamBoards.get(board.id)
      if (part === undefined || !held(item, part)) return []
      const files = (drafts.get(item) as CallDraft).files
      return [{ key: layerKey(item, board.id), part, lacking: missingFiles(board.entry, board.text, files, board.scriptBuilt).length > 0 }]
    })
    : [])
  const waitsKey = waits.map(wait => `${wait.key}\n${String(wait.lacking)}`).join('\t')
  useLayoutEffect(() => {
    for (const wait of waits) wait.part.handle.lacking(wait.lacking)
  }, [waitsKey])
  const stage: BuildStage | undefined = stages.at(-1)
  // Cursors draw on the canvas board that took their board over; only a playing view, which has a stage, asks.
  const boardOf = (board: string): string => calls.findLast(item => item.streamBoards.has(board))?.streamBoards.get(board)?.board
    ?? (stage as BuildStage).board(board)
  const playback = useBuildPlayback(input === undefined || call === undefined
    ? undefined
    : { stages, owner: call, boxes: input.boxes, zoom: input.zoom, fit: input.fit, board: boardOf, t: input.t })
  if (input === undefined || call === undefined) return undefined
  const { builds, hub, theme, t } = input
  const settings = builds.settings()
  for (const board of input.loaded) seen.current.add(board)
  kept.current = calls.filter(item =>
    (drafts.get(item) as CallDraft).boards.some(board => layersOf(board.id).some(layer => layer.call === item)))
  const creatorDraft = creator === undefined ? NO_DRAFT : drafts.get(creator) as CallDraft
  const pending = new Set(creator?.stream !== undefined && !creator.stream.finished
    ? creatorDraft.boards.flatMap((board) => {
      const part = creator.streamBoards.get(board.id)
      return part === undefined || !drawn.has(part.board) ? [board.id] : []
    })
    : [])
  // The layer a board shows: the oldest one not held. While every layer is held, a board that showed a drawing or a
  // published page keeps showing it; otherwise a held layer covers the board, the one of a call whose version already
  // shows where the board has a published frame.
  const shownLayer = (board: string, layers: readonly Layer[]): Layer | undefined =>
    layers.find(item => !held(item.call, item.part))
    ?? (seen.current.has(board) ? undefined : layers.find(item => !input.shown.has(board) || onScreen(item.call)))
  const writer = calls.findLast(item => item.phase === 'running' && !item.written)
  // A cover names the file being written, else, while a call is being written, says only that.
  const writingLabel = (path: string | undefined, writes: boolean): string | null =>
    path !== undefined ? t('buildWriting', { path }) : writes ? t('buildWritingStart') : null
  const draft = drafts.get(call) as CallDraft
  const placeholder = call.text.toolName === 'artifact_create' && call.phase === 'running' && draft.boards.length === 0
    ? <div className={css.liveWriting} role="status">{writingLabel(call.text.writing, true)}</div>
    : null
  const layer = (board: ArtifactBoard): ReactNode => {
    const layers = layersOf(board.id)
    if (layers.length === 0) return null
    const top = shownLayer(board.id, layers)
    if (top !== undefined && !held(top.call, top.part)) seen.current.add(board.id)
    return layers.map((item) => {
      const { call: owner, board: shown, part } = item
      const visible = item === top
      const streaming = owner.stream !== undefined && !owner.stream.finished
      const draft = drafts.get(owner) as CallDraft
      // A held layer is covered, so the page being written never shows before its units are planned.
      const covered = held(owner, part)
      // A layer whose units no longer wait paints under the shown layer, so it is ready when that one goes.
      const under = !visible && !covered && top !== undefined
      // A covered board names the file being written by the call it waits for: its own, or a later one's.
      const writing = covered ? writer?.text.writing : shown.scriptBuilt && streaming ? draft.writing : undefined
      // Only the shown layer reports its page's size, until the published frame took over.
      const reports = visible && !(onScreen(owner) && input.loaded.has(board.id))
      const key = layerKey(owner, board.id)
      return (
        <div key={key} className={css.draftLayer} data-fading={fading.has(key) || undefined}
          data-waiting={(!visible && !under) || undefined} data-under={under || undefined} data-held={covered || undefined}>
          <LayerFrame artifact={owner.callId} board={shown} files={draft.files} hub={hub} handle={part.handle}
            theme={theme} interval={settings.updateInterval} build={{ unitLimit: settings.unitLimit, minSize: MIN_UNIT_SIZE }}
            reports={reports} boardId={board.id} baseHeight={board.height} onBoardPageSize={input.onPageSize} />
          {(covered || writing !== undefined) && (
            <div className={css.draftWriting}>{writingLabel(writing, covered && writer !== undefined)}</div>
          )}
        </div>
      )
    })
  }
  return {
    draft,
    placeholder,
    pending,
    layer,
    defer: board => layersOf(board).some(item => !ready(item)),
    playing: playback.playing,
    overlay: playback.overlay,
    labelExtra: playback.labelExtra,
    follow: playback.follow,
    controls: playback.controls,
  }
}
