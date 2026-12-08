/**
 * How an artifact view shows a live call (see `build/live.ts`): which call it shows, the call's draft boards and
 * their frames over the published ones, the boards still waiting for their frame to be drawn, the cursors over the
 * canvas, the camera that follows them, and the Follow button that resumes it.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Box } from './board-arrange.ts'
import { fitView, type CanvasFollow } from './BoardCanvas.tsx'
import { BoardAvatars, BuildOverlay } from './BuildOverlay.tsx'
import { cameraGoal } from './build/camera.ts'
import { draftOf, type CallDraft } from './build/draft.ts'
import type { LiveBuilds, LiveCall } from './build/live.ts'
import type { BuildSession } from './build/session.ts'
import { MIN_UNIT_SIZE } from './build/settings.ts'
import { BOARD_UNIT } from './build/units.ts'
import { DraftFrame } from './DraftFrame.tsx'
import type { FrameHub } from './frame/bridge.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { NS } from './locales.ts'
import type { PageSize } from './page-height.ts'
import css from './ArtifactView.module.css'

/** How long a draft board's frame fades out over its published frame, in milliseconds; the stylesheet matches it. */
const CROSSFADE_MS = 250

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
 * Session board ids whose frame the Layout cursor has drawn: once its board unit reveals, the board shows.
 * @param session - the stream session, or undefined.
 * @returns the drawn boards, a new set whenever one is added.
 */
export function useDrawnBoards(session: BuildSession | undefined): ReadonlySet<string> {
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (session === undefined) return undefined
    return session.subscribe((frame) => {
      if (frame === undefined) return
      const reached = [
        ...frame.units.filter(unit => unit.id === BOARD_UNIT && unit.phase === 'revealing').map(unit => unit.board),
        ...frame.reveals.filter(reveal => reveal.id === BOARD_UNIT).map(reveal => reveal.board),
      ]
      setDrawn(current => reached.every(board => current.has(board)) ? current : new Set([...current, ...reached]))
    })
  }, [session])
  return drawn
}

/** What a view needs to show a live call's drafts and animation. */
export interface LiveCanvasInput extends PropsLocale<typeof NS> {
  readonly builds: LiveBuilds
  readonly call: LiveCall
  /** For an edit, the boards and files of the version on screen. */
  readonly base: { readonly boards: readonly ArtifactBoard[]; readonly files: ReadonlyMap<string, string> } | undefined
  /** Whether the version on screen is the one the call published. */
  readonly published: boolean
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
  /** Show every board, as the camera does once an animation it followed ends. */
  readonly fit: () => void
}

/** A live call as the view shows it. */
export interface LiveCanvas {
  /** The call's draft boards; empty before the Host's board defaults load. */
  readonly draft: CallDraft
  /** Boards of a creation still waiting for their frame to be drawn. */
  readonly pending: ReadonlySet<string>
  /**
   * The draft layer of a board, to stack over its published frame; null once the published frame shows alone.
   * @param board - the canvas board.
   * @returns the layer.
   */
  readonly layer: (board: ArtifactBoard) => ReactNode
  readonly overlay: ReactNode
  readonly labelExtra: (board: ArtifactBoard) => ReactNode
  /** The camera to follow, while the user has not taken the view over and an animation plays. */
  readonly follow: CanvasFollow | undefined
  /** The Follow button, while an animation plays and the user took the view over. */
  readonly resume: ReactNode
}

/** A draft frame removed when its published frame showed: the set fading out, and the set gone. */
interface Retired {
  readonly fading: ReadonlySet<string>
  readonly gone: ReadonlySet<string>
}

const NONE: ReadonlySet<string> = new Set()

/**
 * Show a live call on a view's canvas. Draft frames stay over the published frames until the stream session finished
 * and each board's published frame loaded, then fade out over 250 ms. The camera follows the animation from the start
 * of each call until the user moves the view or works with the boards; the Follow button resumes it while the
 * animation plays.
 * @param input - the registry, the call, the version on screen, frame loads, hub, theme, canvas geometry, size handler,
 *   and copy.
 * @returns the drafts, the pending boards, the board layers, the overlay, the label extras, the camera, and the button.
 */
export function useLiveCanvas(input: LiveCanvasInput | undefined): LiveCanvas | undefined {
  const call = input?.call
  const [following, setFollowing] = useState({ call, on: true })
  // Each new call starts followed.
  const follows = following.call === call ? following.on : true
  const [retired, setRetired] = useState<Retired & { readonly call: LiveCall | undefined }>({ call, fading: NONE, gone: NONE })
  const { fading, gone } = retired.call === call ? retired : { fading: NONE, gone: NONE }
  const stream = call?.stream
  const drawn = useDrawnBoards(stream)
  const defaults = input?.builds.boardDefaults()
  const draft: CallDraft = call === undefined || defaults === undefined
    ? { boards: [], files: new Map(), writing: undefined }
    : draftOf(call.text, defaults, input?.base)
  const streaming = stream !== undefined && !stream.finished
  const retiring = input !== undefined && input.published && !streaming
    ? draft.boards.filter(board => !fading.has(board.id) && (!input.shown.has(board.id) || input.loaded.has(board.id)))
      .map(board => board.id)
    : []
  const retiringKey = retiring.join('\n')
  useEffect(() => {
    if (retiringKey === '') return
    setRetired(current => ({ call, fading: new Set([...current.call === call ? current.fading : [], ...retiringKey.split('\n')]), gone: current.call === call ? current.gone : NONE }))
  }, [retiringKey, call])
  const fadingKey = [...fading].filter(board => !gone.has(board)).join('\n')
  useEffect(() => {
    if (fadingKey === '') return undefined
    const timer = setTimeout(() => {
      setRetired(current => ({ ...current, gone: new Set([...current.gone, ...fadingKey.split('\n')]) }))
    }, CROSSFADE_MS)
    return () => { clearTimeout(timer) }
  }, [fadingKey])
  const creating = call?.text.toolName === 'artifact_create'
  // Each draft board takes its part in the stream session after the render that shows it first.
  const unjoined = call === undefined ? '' : draft.boards.filter(board => !call.streamBoards.has(board.id)).map(board => board.id).join('\n')
  useLayoutEffect(() => {
    if (call === undefined || input === undefined || unjoined === '') return
    for (const board of draft.boards) input.builds.streamBoard(call, board, creating)
  }, [unjoined, call])
  const sessions = [call?.stream, call?.replay].filter((session): session is BuildSession => session !== undefined && !session.finished)
  const playing = sessions.length > 0
  const fit = input?.fit
  // An animation the camera followed to its end leaves every board in view.
  const followedEnd = useRef(false)
  useEffect(() => {
    if (playing) { followedEnd.current = follows; return }
    if (!followedEnd.current) return
    followedEnd.current = false
    fit?.()
  }, [playing, follows, fit])
  if (input === undefined || call === undefined) return undefined
  const { builds, hub, theme, t } = input
  const settings = builds.settings()
  const drafts = new Map(draft.boards.map(board => [board.id, board]))
  const pending = new Set(streaming && creating
    ? draft.boards.flatMap((board) => {
      const part = call.streamBoards.get(board.id)
      return part === undefined || !drawn.has(part.board) ? [board.id] : []
    })
    : [])
  // Cursors of the stream session draw on the canvas board that took their session board over.
  const boardsOf = (): Map<string, Box> => {
    const boxes = input.boxes()
    const out = new Map(boxes)
    for (const [canvas, part] of call.streamBoards) {
      const box = boxes.get(canvas)
      if (box !== undefined) out.set(part.board, box)
    }
    return out
  }
  const layer = (board: ArtifactBoard): ReactNode => {
    const shown = drafts.get(board.id)
    const part = call.streamBoards.get(board.id)
    if (shown === undefined || part === undefined || gone.has(board.id)) return null
    const writing = shown.scriptBuilt && streaming ? draft.writing : undefined
    const sizes = input.published && input.loaded.has(board.id)
      ? undefined
      : (size: PageSize) => { input.onPageSize(board.id, board.height, size) }
    return (
      <div className={css.draftLayer} data-fading={fading.has(board.id) || undefined}>
        <DraftFrame artifact={call.callId} board={shown} files={draft.files} hub={hub} handle={part.handle} theme={theme}
          interval={settings.updateInterval} build={{ unitLimit: settings.unitLimit, minSize: MIN_UNIT_SIZE }}
          onPageSize={sizes} />
        {writing !== undefined && <div className={css.draftWriting}>{t('buildWriting', { path: writing })}</div>}
      </div>
    )
  }
  return {
    draft,
    pending,
    layer,
    overlay: playing ? <BuildOverlay sessions={sessions} boards={boardsOf} zoom={input.zoom} t={t} /> : null,
    labelExtra: (board) => {
      const part = call.streamBoards.get(board.id)
      return playing ? <BoardAvatars sessions={sessions} board={part?.board ?? board.id} t={t} /> : null
    },
    follow: playing && follows
      ? {
        goal: (viewport) => {
          const frame = call.active()?.current
          return frame === undefined ? undefined : cameraGoal(frame, boardsOf(), viewport, fitView)
        },
        release: () => { setFollowing({ call, on: false }) },
      }
      : undefined,
    resume: playing && !follows
      ? <Button size="sm" variant="ghost" onMouseDown={(event) => { event.preventDefault() }} onClick={() => { setFollowing({ call, on: true }) }}>{t('buildFollow')}</Button>
      : null,
  }
}
