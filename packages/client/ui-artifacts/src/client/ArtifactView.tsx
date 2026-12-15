/**
 * Full view of one artifact: its boards in sandboxed frames or on a canvas, comments on them, its code with editing
 * and comparison, versions, downloads, and the problems and requests its pages raise.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
// The bare specifier resolves to the Node build, which requires Node built-ins the Client module table lacks.
import { strToU8, zipSync } from 'fflate/browser'
import type {
  ArtifactBoard, ArtifactBoardLayout, ArtifactComment, ArtifactFileContent, ArtifactSnapshot, ArtifactVersionSummary, CommentAnchor,
} from '@deepseek-ai/dsh-artifacts/types'
import {
  Button, IconPlayOutlineRegular, MarkdownText, SegmentedControl, SegmentedTabs, StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactFrame, type ArtifactFrameBuild } from './ArtifactFrame.tsx'
import { BoardCanvas, type BoardCanvasHandle } from './BoardCanvas.tsx'
import { replaceEntries, type Box } from './board-arrange.ts'
import type { BoardView } from './board-views.ts'
import { scriptBuilt } from './build/draft.ts'
import type { LiveBuilds, LiveCall } from './build/live.ts'
import type { BuildBoardHandle, BuildSession } from './build/session.ts'
import { MIN_UNIT_SIZE } from './build/settings.ts'
import type { BuildUnit } from './build/units.ts'
import {
  activatedBySpace, boardShortcut, canvasShortcut, inMenuOrDialog, isApple, isEditable, zoomDirection,
  type CanvasShortcut, type CanvasTool, type KeyInput,
} from './canvas-input.ts'
import { CanvasToolbar, canvasKeys, ShortcutSheet, type ToolbarZoom } from './CanvasToolbar.tsx'
import { CodePanel } from './CodePanel.tsx'
import { BoardSurface, CommentList } from './Comments.tsx'
import type { ArtifactData } from './data.ts'
import type { FrameDiagnostic, FrameInput, FrameLink } from './frame/bridge.ts'
import { buildStandaloneDocument } from './frame/document.ts'
import type { FrameTheme } from './frame/runtime.ts'
import { prepareFrameSources } from './frame/sources.ts'
import { useBuildPlayback, useLiveCalls, useLiveCanvas } from './LiveCanvas.tsx'
import type { NS } from './locales.ts'
import { followPage, initialPageHeight, type PageHeight, type PageSize } from './page-height.ts'
import { authorLabel, CommentButton, HistoryMenu, MoreMenu, problemSummary, timeAgo } from './Toolbar.tsx'
import { ViewStatus } from './ViewStatus.tsx'
import { ZoomHold } from './zoom-motion.ts'
import css from './ArtifactView.module.css'

/** Wait after the last problem change before reporting a board's problems to the Host. */
const REPORT_DELAY_MS = 1000

/** Size handler of boards that keep their set height: svg boards, and every board filling the panel. */
const keepHeight = (): void => {}

/** Tools of the canvas and of a board filling the panel. */
const CANVAS_TOOLS: readonly CanvasTool[] = ['move', 'hand', 'comment']
const FILL_TOOLS: readonly CanvasTool[] = ['move', 'comment']

/** Live boards of no live call. */
const NO_REPLAY: ReadonlyMap<string, BuildBoardHandle> = new Map()

/** Size handler of one board. */
type OnPageSize = (board: string, base: number, size: PageSize | undefined) => void

/** Inputs of the view. */
export interface ArtifactViewProps extends PropsLocale<typeof NS> {
  /** The artifact; undefined while the call that creates it runs, before the Host published it. */
  readonly id: string | undefined
  /** The live calls of this Client, whose build animation the view plays; absent where none plays. */
  readonly builds?: LiveBuilds | undefined
  /** The `artifact_create` call whose canvas the view is, for a view a running call opened. */
  readonly callId?: string | undefined
  /** Newest version number the library reports, so a view that follows the newest version reloads when it changes. */
  readonly head: number | undefined
  /** Open comment count the library reports, so the comment list reloads when the agent resolves comments. */
  readonly openComments?: number | undefined
  /** Board position change count the library reports, so board positions moved in another view are read again. */
  readonly layoutRevision?: number | undefined
  readonly data: ArtifactData
  /** Tallest an html or markdown board grows to on the canvas, in CSS pixels. */
  readonly pageHeightLimit: number
  /** Put a request to the agent in a conversation's composer; absent where no conversation can take it. */
  readonly discuss?: ((prompt: string) => void) | undefined
  /** Move the view to a floating window; absent where the view cannot move. */
  readonly popOut?: (() => void) | undefined
  /** Resolved application theme, which every board frame follows. */
  readonly theme: FrameTheme
}

type Loaded =
  | { readonly state: 'loading' }
  | { readonly state: 'missing' }
  | {
    readonly state: 'ready'
    readonly snapshot: ArtifactSnapshot
    readonly files: readonly [ArtifactFileContent, ...ArtifactFileContent[]]
    readonly texts: ReadonlyMap<string, string>
    readonly generation: number
    /** Handles of the boards whose published page the live call that published it replays, by board id. */
    readonly replay: ReadonlyMap<string, BuildBoardHandle>
  }

/** A replay of a version's whole build the user started: its session and its boards' handles, by board id. */
interface Rebuild {
  readonly version: number
  readonly session: BuildSession
  readonly handles: ReadonlyMap<string, BuildBoardHandle>
}

/** A page's model request waiting for the user's answer. */
interface PendingAsk {
  readonly prompt: string
  readonly resolve: (text: string) => void
  readonly reject: (error: Error) => void
}

/**
 * Load the selected version (the newest unless the user picked another), its files, comments, and page storage, then
 * show the boards on a canvas, where html and markdown boards grow to their page's height up to `pageHeightLimit`
 * (see {@link followPage}), or one board filling the panel; the choice is kept per artifact in `data.boardViews`. The
 * one-row header switches between preview and code, picks a change from the history menu (see {@link HistoryMenu}),
 * which also restores an older one, opens the comment list, and holds reloading the frames, downloading the shown
 * version (see {@link downloadName}), and popping the view out in an
 * overflow menu. A floating tools bar picks the Move, Hand, or Comment tool, switches the board view, and zooms the
 * canvas. Canvas shortcuts (see {@link canvasShortcut}) work while focus is anywhere in the view, including a board's
 * page, which forwards them, and while the pointer is over the boards with focus outside any editable element; never
 * while typing in an input, a textarea, a select, or editable content. A zoom key steps the zoom once and, held, zooms
 * continuously (see {@link ZoomHold}) until its release, a pointer press, a tool change, or the window losing focus or
 * being hidden; a board's page reports the release of a zoom key it forwarded. Board keys (see {@link boardShortcut}) work only
 * while focus is in the view outside a page. Escape leaves the Comment tool and the comment list, and otherwise steps back on the
 * canvas: out of a board's page, then out of the selection. Picking a tool leaves a board's page. On the newest
 * version, moving or resizing boards keeps their layout for the artifact without publishing a version (see
 * {@link BoardCanvas}); a board resized to a height keeps that height instead of growing with its page, and a board
 * whose width or set height changes measures its page again. The footer summarizes the problems the pages reported,
 * which also go to the Host for the agent to read; with a conversation, errors in the newest version can be handed to the agent to fix.
 * Every board frame follows `theme`.
 *
 * A live call of `builds` plays its build animation in the view (see `LiveCanvas.tsx`): the call the view's `callId`
 * names, or the newest live edit of its artifact, after the earlier calls of the artifact whose drawing still plays.
 * Before a creating call's artifact exists, the view is its canvas alone, with its draft boards, or a centred writing
 * state while the call has named none; the same canvas then
 * shows the published boards, so nothing reloads. The version a live call published replays the boards its drafts
 * could not show: boards that build themselves by script and, for an edit by text replacement, every html board whose
 * entry the call did not write whole, comparing against the units the page had before. A canvas that does not show the
 * version such an edit changed yet, as one opened while the edit draws or after a reload, shows that version first and
 * the published one once its pages loaded (see {@link replayBase}); a draft compares with a board's published page once
 * that page's frame connects. A board's published frame keeps the page it showed until the next version's page is
 * ready to show, and while a draft of the board is not ready to show its page (see `LiveCanvas.tsx`), so a board that
 * showed a page never shows a blank one during a build.
 *
 * While no build plays and the build animation is on without reduced motion, **Replay build** in the canvas tools bar
 * and in the overflow menu replays the whole build of the version on screen: every html board's page is rebuilt held,
 * then drawn from a blank board, frame first and every unit at the normal pace, with the cursors, the camera, and Skip
 * animation of a live build; a page that builds itself by script replays as it runs.
 * @param props - artifact id, live calls and the view's call, library counters, data access, the board height limit,
 *   conversation and window actions, the application theme, and copy.
 * @returns the view.
 */
export function ArtifactView(
  { id, builds, callId, head, openComments, layoutRevision, data, pageHeightLimit, discuss, popOut, theme, t }: ArtifactViewProps,
) {
  const lives = useLiveCalls(builds, callId, id)
  const live = lives?.call
  const animation = builds?.animation
  const animated = useSyncExternalStore(animation?.subscribe ?? noSubscription, () => animation?.enabled() ?? false)
  const [picked, setPicked] = useState<number | undefined>(undefined)
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [history, setHistory] = useState<readonly ArtifactVersionSummary[]>([])
  const [comments, setComments] = useState<readonly ArtifactComment[]>([])
  const [mode, setMode] = useState<'preview' | 'code'>('preview')
  const [reloads, setReloads] = useState(0)
  const [problems, setProblems] = useState<ReadonlyMap<string, readonly FrameDiagnostic[]>>(new Map())
  const [showProblems, setShowProblems] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [asks, setAsks] = useState<readonly PendingAsk[]>([])
  const [tool, setTool] = useState<CanvasTool>('move')
  const commenting = tool === 'comment'
  const [space, setSpace] = useState(false)
  const [sheet, setSheet] = useState(false)
  const canvas = useRef<BoardCanvasHandle>(null)
  // A zoom key press steps the zoom; holding the key zooms continuously until its release.
  const [hold] = useState(() => new ZoomHold({
    step: (direction) => { canvas.current?.run(direction === 1 ? 'in' : 'out') },
    scale: factor => canvas.current?.scale(factor) ?? false,
  }))
  const root = useRef<HTMLDivElement>(null)
  // Whether the pointer is over the boards, where shortcuts work with focus outside the view.
  const hovered = useRef(false)
  const keys = useMemo(() => canvasKeys(isApple()), [])
  const [showComments, setShowComments] = useState(false)
  const [focused, setFocused] = useState<string | undefined>(undefined)
  const [draft, setDraft] = useState<{ readonly board: ArtifactBoard; readonly anchor: CommentAnchor; readonly text: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [rebuild, setRebuild] = useState<Rebuild | undefined>(undefined)
  const rebuilding = useSyncExternalStore(
    useCallback((listener: () => void) => rebuild?.session.subscribe(listener) ?? (() => {}), [rebuild]),
    () => rebuild !== undefined && !rebuild.session.finished,
  )
  const boardView = useSyncExternalStore(data.boardViews.subscribe, () => id === undefined ? 'canvas' : data.boardViews.read(id))
  // Board shown while filling the panel; the first board when unset or gone.
  const [fillBoard, setFillBoard] = useState<string | undefined>(undefined)
  // Displayed heights of canvas boards whose pages reported their size, while their frames stay connected.
  const [heights, setHeights] = useState<ReadonlyMap<string, PageHeight>>(new Map())
  const onPageSize = useCallback<OnPageSize>((board, base, size) => {
    setHeights((current) => {
      if (size === undefined) {
        if (!current.has(board)) return current
        const next = new Map(current)
        next.delete(board)
        return next
      }
      const before = current.get(board) ?? initialPageHeight(base)
      const after = followPage(before, size, base, pageHeightLimit)
      return after === before ? current : new Map(current).set(board, after)
    })
  }, [pageHeightLimit])
  // The user's board layout, applied over the loaded version's own positions and sizes.
  const [layout, setLayout] = useState<readonly ArtifactBoardLayout[]>([])
  const keepLayout = useCallback((entries: readonly ArtifactBoardLayout[]) => {
    // An unchanged reading keeps the state, so the view renders again only when an entry changed.
    setLayout(current => JSON.stringify(current) === JSON.stringify(entries) ? current : entries)
  }, [])
  const links = useRef(new Map<string, FrameLink>())
  // Scans of boards whose frame has not connected yet, resumed once one connects.
  const linkWaits = useRef<readonly { readonly board: string; readonly resume: (link: FrameLink) => void }[]>([])
  // "Allow for this view" covers the version the user saw when allowing it; a newer version asks again.
  const allowedVersion = useRef<number | undefined>(undefined)
  const shownVersion = useRef<number | undefined>(undefined)
  const pendingAsks = useRef<readonly PendingAsk[]>([])
  pendingAsks.current = asks
  const lastLoad = useRef<{ readonly id: string; readonly version: number; readonly reloads: number } | undefined>(undefined)
  // Library board position change count whose positions the view has read.
  const layoutChange = useRef(layoutRevision)
  // Counts the moves started in this view and those still saving: a reading or a move result is shown only when no
  // move started after it began and none is still saving, so an older result never undoes a newer drop.
  const moves = useRef({ started: 0, saving: 0 })
  // Sends the problems waiting for the report delay at once; undefined when none are waiting.
  const sendReport = useRef<(() => void) | undefined>(undefined)
  const frames = loaded.state === 'ready' ? `${String(loaded.snapshot.version.version)}:${String(loaded.generation)}` : undefined
  // Published frames that finished their first load, by `<frames>\n<board>`.
  const [framesLoaded, setFramesLoaded] = useState<ReadonlySet<string>>(new Set())
  // A version the view showed first that could not be read; the view goes on to the version it follows.
  const [unreadable, setUnreadable] = useState<number | undefined>(undefined)
  const onScreen = loaded.state === 'ready'
    ? {
      version: loaded.snapshot.version.version,
      loaded: loaded.snapshot.version.boards.every(board => board.kind !== 'html' || framesLoaded.has(`${String(frames)}\n${board.id}`)),
    }
    : undefined
  const edited = picked === undefined && mode === 'preview' && boardView === 'canvas' ? replayBase(live, onScreen) : undefined
  // While `before`, the canvas shows the version a live edit edits before the version it follows (see `replayBase`).
  const before = edited !== undefined && edited !== unreadable
  const target = before ? edited : picked ?? head

  useEffect(() => id === undefined ? undefined : data.hub.retain(id), [data.hub, id])
  useEffect(() => {
    if (id === undefined) return undefined
    // The newest version may already be shown, as when the library first reports a head the view loaded without.
    const last = lastLoad.current
    if (last?.id === id && last.version === target && last.reloads === reloads) return
    const stale = new AbortController()
    // Read after each await, which the abort may have passed.
    const isStale = (): boolean => stale.signal.aborted
    const started = moves.current.started
    void (async () => {
      try {
        const [snapshot, storage, versions] = await Promise.all([data.snapshot(id, target), data.storage(id), data.versions(id)])
        const [first, ...rest] = snapshot.files
        if (first === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no files`)
        if (isStale()) return
        // The version shown first only lies under the replay that follows it.
        const replay = await replayOf(snapshot, before ? undefined : builds, links.current, stale.signal)
        if (isStale()) return
        data.hub.seed(id, storage)
        setHistory(versions)
        // A layout change saved meanwhile carries a newer layout than the snapshot's.
        if (started === moves.current.started && moves.current.saving === 0) keepLayout(snapshot.layout)
        setProblems(new Map())
        const texts = new Map(snapshot.files.map(file => [file.path, file.text]))
        lastLoad.current = { id, version: snapshot.version.version, reloads }
        shownVersion.current = snapshot.version.version
        setLoaded({ state: 'ready', snapshot, files: [first, ...rest], texts, generation: reloads, replay })
      } catch (_error) {
        // A deleted artifact or an unreadable version renders the missing state; the library stays authoritative.
        if (stale.signal.aborted) return
        if (before) { setUnreadable(target); return }
        lastLoad.current = undefined
        setLoaded({ state: 'missing' })
      }
    })()
    return () => { stale.abort() }
  }, [data, id, target, before, reloads, keepLayout, builds])

  // A layout effect drops the requests in the commit that replaces the frames, before a new frame can make one.
  useLayoutEffect(() => () => {
    // Requests from frames that are being replaced cannot be answered to them.
    for (const request of pendingAsks.current) request.reject(new Error('The page was reloaded.'))
    pendingAsks.current = []
    setAsks([])
  }, [id, frames])

  useEffect(() => {
    if (id === undefined) return undefined
    const stale = new AbortController()
    data.comments(id).then(
      (list) => { if (!stale.signal.aborted) setComments(list) },
      // Comments are secondary to the view; an unreadable list leaves the last one shown.
      (_error: unknown) => {},
    )
    return () => { stale.abort() }
  }, [data, id, openComments])

  useEffect(() => {
    // A loaded version carries the positions in effect when it was read; a later position change reads them again.
    if (id === undefined || layoutChange.current === layoutRevision) return
    layoutChange.current = layoutRevision
    const stale = new AbortController()
    const started = moves.current.started
    data.layout(id).then(
      (positions) => {
        if (!stale.signal.aborted && started === moves.current.started && moves.current.saving === 0) keepLayout(positions)
      },
      // The positions shown stay until the library reports the next change.
      (_error: unknown) => {},
    )
    return () => { stale.abort() }
  }, [data, id, layoutRevision, keepLayout])

  const shown = loaded.state === 'ready' ? loaded.snapshot.version.version : undefined
  useEffect(() => {
    if (id === undefined || shown === undefined || problems.size === 0) return
    const send = (): void => {
      sendReport.current = undefined
      for (const [board, list] of problems) {
        const reported = list.map(({ level, message, line }) => line === undefined ? { level, message } : { level, message, line })
        data.reportProblems(id, shown, board, reported)
      }
    }
    const timer = setTimeout(send, REPORT_DELAY_MS)
    sendReport.current = () => { clearTimeout(timer); send() }
    return () => {
      clearTimeout(timer)
      sendReport.current = undefined
    }
  }, [data, id, problems, shown])

  const onDiagnostics = useCallback((board: string, list: readonly FrameDiagnostic[]) => {
    setProblems(current => new Map(current).set(board, list))
  }, [])
  const onOpenLink = useCallback((url: string) => { setLink(url) }, [])
  const onLink = useCallback((board: string, frame: FrameLink | undefined) => {
    if (frame === undefined) { links.current.delete(board); return }
    links.current.set(board, frame)
    const resumed = linkWaits.current.filter(wait => wait.board === board)
    linkWaits.current = linkWaits.current.filter(wait => wait.board !== board)
    for (const wait of resumed) wait.resume(frame)
  }, [])
  /** The link of a board's frame that connects next, as the frame of a view opened while a call draws. */
  const connection = (board: string): Promise<FrameLink> =>
    new Promise((resume) => { linkWaits.current = [...linkWaits.current, { board, resume }] })
  const onAsk = useCallback(async (prompt: string): Promise<string> => {
    /* v8 ignore next -- only a published page asks, and a view renders published pages only once its artifact is known. */
    if (id === undefined) throw new Error('The artifact is not published yet.')
    if (allowedVersion.current !== undefined && allowedVersion.current === shownVersion.current) return await data.ask(id, prompt)
    return await new Promise<string>((resolve, reject) => { setAsks(queue => [...queue, { prompt, resolve, reject }]) })
  }, [data, id])

  const onLoaded = useCallback((board: string) => {
    setFramesLoaded(current => new Set(current).add(`${String(frames)}\n${board}`))
  }, [frames])
  const boards = useMemo(() => loaded.state === 'ready' ? placeBoards(loaded.snapshot.version.boards, layout) : [], [loaded, layout])
  // Boards the user resized to a height keep it; the others grow with their pages on the canvas.
  const fixedHeight = useMemo(() => new Set(layout.flatMap(entry => entry.height === undefined ? [] : [entry.board])), [layout])
  // A board whose width or set height changed measures its page again from its set height.
  const measured = boards.map(board => `${board.id}:${String(board.width)}x${String(board.height)}`).join(';')
  const measuredSizes = useRef(new Map<string, string>())
  useLayoutEffect(() => {
    const sizes = new Map(boards.map(board => [board.id, `${String(board.width)}x${String(board.height)}`]))
    const changed = [...sizes].filter(([board, size]) => measuredSizes.current.has(board) && measuredSizes.current.get(board) !== size)
    measuredSizes.current = sizes
    if (changed.length === 0) return
    setHeights((current) => {
      const next = new Map(current)
      for (const [board] of changed) next.delete(board)
      return next
    })
  }, [measured])

  const ready = loaded.state === 'ready' ? loaded : undefined
  const fitCanvas = useCallback(() => { canvas.current?.run('fit') }, [])
  // The boards on the canvas, read by the build overlay and camera after this render.
  const canvasBoards = useRef<readonly ArtifactBoard[]>([])
  // Canvas rectangle of each board on the canvas, read by the build overlay and camera after this render.
  const canvasBoxes = (): ReadonlyMap<string, Box> => new Map(canvasBoards.current.map(board => [board.id, {
    x: board.x, y: board.y, width: board.width, height: heights.get(board.id)?.shown ?? board.height,
  }]))
  const canvasZoom = useCallback((): number => canvas.current?.zoom() ?? 1, [])
  const liveInput = builds === undefined ? undefined : {
    builds, live: lives, hub: data.hub, theme, t, onPageSize,
    base: ready === undefined ? undefined : { boards, files: ready.texts },
    version: ready?.snapshot.version.version,
    shown: new Set(boards.map(board => board.id)),
    loaded: new Set(boards.flatMap(board => framesLoaded.has(`${String(frames)}\n${board.id}`) ? [board.id] : [])),
    boxes: canvasBoxes, zoom: canvasZoom, fit: fitCanvas,
    // A draft compares with the published page once its frame connects, as in a view opened while the call draws.
    scan: async (board: string) => await (links.current.get(board) ?? await connection(board)).scan(),
  }
  const shownLive = useLiveCanvas(liveInput)
  // A replay the user started plays only while no live call's animation plays, on the version it replays.
  const livePlays = shownLive?.playing === true
  const replaying = !livePlays && rebuilding && rebuild?.version === ready?.snapshot.version.version
  const rerun = useBuildPlayback(rebuild === undefined ? undefined : {
    stages: replaying ? [rebuild.session.stage] : [], owner: rebuild, t, fit: fitCanvas, board: board => board,
    boxes: canvasBoxes, zoom: canvasZoom,
  })
  // A live call, a new version, turning the animation off, or closing the view ends the replay.
  const rebuildSession = rebuild?.session
  useEffect(() => {
    if (rebuildSession === undefined) return undefined
    if (!replaying || !animated) rebuildSession.stop()
    return () => { rebuildSession.stop() }
  }, [rebuildSession, replaying, animated])
  // Every call the view shows measures its units at this canvas's zoom.
  useEffect(() => {
    for (const call of lives?.calls ?? []) call.zoom = canvasZoom
  })
  // The boards on the canvas: a creating call's drafts until its artifact loads.
  const shownBoards = ready === undefined ? shownLive?.draft.boards ?? [] : boards
  canvasBoards.current = shownBoards
  // The live calls' animation while it plays, else the replay's.
  const played = shownLive?.playing === true ? shownLive : rerun
  const liveCanvasProps = {
    overlay: played.overlay, labelExtra: played.labelExtra, pending: shownLive?.pending, follow: played.follow,
    animation: builds === undefined ? undefined : { enabled: animated, onChange: (enabled: boolean) => { builds.setAnimation(enabled) } },
  }
  // A call's canvas keeps its view from its drafts to its published boards.
  const callFit = callId === undefined ? undefined : `call:${callId}`

  const hover = {
    onPointerEnter: () => { hovered.current = true },
    onPointerLeave: () => { hovered.current = false },
  }
  const all = useMemo(() => [...problems.values()].flat(), [problems])
  const errors = all.filter(problem => problem.level === 'error').length

  // The Comment tool places comments on the boards and shows the list; the header button and a pin show only the list.
  const commentMode = commenting || showComments
  const leaveComments = useCallback((): void => {
    setTool(current => current === 'comment' ? 'move' : current)
    setShowComments(false)
    setDraft(null)
  }, [])
  const pickTool = useCallback((next: CanvasTool): void => {
    hold.stop()
    canvas.current?.leave()
    if (next === 'comment') {
      setMode('preview')
      setShowComments(true)
    } else {
      setDraft(null)
    }
    setTool(next)
  }, [hold])
  /**
   * Apply a canvas shortcut's key press or release.
   * @returns whether it did something, so its key press is marked handled.
   */
  const applyShortcut = (shortcut: CanvasShortcut, key: KeyInput & { readonly phase: 'down' | 'up'; readonly repeat: boolean }): boolean => {
    const onCanvas = mode === 'preview' && boardView === 'canvas'
    // Space and the zoom keys are held, so a release is one of theirs.
    if (key.phase === 'up') {
      if (shortcut.kind === 'space') setSpace(false)
      else hold.release(key)
      return false
    }
    const direction = zoomDirection(shortcut)
    if (direction !== undefined) {
      if (canvas.current === null) return false
      // Repeats of a held key are marked handled, so Ctrl/⌘ with + or - never zooms the application.
      hold.press(direction, key)
      return true
    }
    switch (shortcut.kind) {
      case 'space':
        if (!onCanvas) return false
        setSpace(true)
        return true
      case 'tool':
        if (shortcut.tool !== 'comment' && !(onCanvas ? CANVAS_TOOLS : FILL_TOOLS).includes(shortcut.tool)) return false
        pickTool(shortcut.tool)
        return true
      case 'escape':
        if (commentMode) { leaveComments(); return true }
        return canvas.current?.escape() ?? false
      case 'shortcuts':
        setSheet(true)
        return true
      case 'command':
        if (canvas.current === null) return false
        canvas.current.run(shortcut.command)
        return true
    }
  }
  /**
   * Handle a key press in this window, from inside the view or, with the pointer over the boards, from outside it.
   * Board keys move, select, and enter boards, so they act only on presses inside the view: the arrows, Enter, and
   * select-all pressed elsewhere in the application stay its own.
   */
  const onKey = (event: KeyInput & Pick<KeyboardEvent, 'target' | 'defaultPrevented' | 'preventDefault' | 'repeat'>, inside: boolean): void => {
    if (event.defaultPrevented || sheet || isEditable(event.target) || inMenuOrDialog(event.target)) return
    const shortcut = canvasShortcut(event)
    if (shortcut === undefined) {
      const key = inside ? boardShortcut(event) : undefined
      // Board keys act on the canvas only, so a focused control keeps Enter and the arrows elsewhere.
      if (key !== undefined && mode === 'preview' && boardView === 'canvas' && !activatedBySpace(event.target) && canvas.current?.key(key) === true) event.preventDefault()
      return
    }
    if (shortcut.kind === 'space' && activatedBySpace(event.target)) return
    if (applyShortcut(shortcut, { ...pickKey(event), phase: 'down', repeat: event.repeat })) event.preventDefault()
  }
  const onKeyRef = useRef(onKey)
  onKeyRef.current = onKey
  /** Apply input a board's page forwarded; its frame already checked the key's target. */
  const onInput = (_board: string, input: FrameInput): void => {
    switch (input.kind) {
      case 'key': {
        const shortcut = canvasShortcut(input)
        if (shortcut !== undefined && !sheet) applyShortcut(shortcut, input)
        return
      }
      case 'wheel': canvas.current?.wheel(input); return
      case 'pan': canvas.current?.pan(input.phase, input.screenX, input.screenY); return
    }
  }
  useEffect(() => {
    const onDocumentKey = (event: KeyboardEvent): void => {
      // Presses inside the view reach its own listener.
      if (!hovered.current || (event.target instanceof Node && root.current?.contains(event.target) === true)) return
      onKeyRef.current(event, false)
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === ' ') setSpace(false)
      hold.release(event)
    }
    // The window also blurs when focus moves into a board's page, which reports the release of Space itself.
    const onBlur = (): void => {
      hold.stop()
      if (!(document.activeElement instanceof HTMLIFrameElement)) setSpace(false)
    }
    // A held zoom key stops when the user presses the pointer anywhere or the window is hidden.
    const stopHold = (): void => { hold.stop() }
    document.addEventListener('keydown', onDocumentKey)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('pointerdown', stopHold, true)
    document.addEventListener('visibilitychange', stopHold)
    window.addEventListener('blur', onBlur)
    return () => {
      hold.stop()
      document.removeEventListener('keydown', onDocumentKey)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('pointerdown', stopHold, true)
      document.removeEventListener('visibilitychange', stopHold)
      window.removeEventListener('blur', onBlur)
    }
  }, [hold])

  const openSheet = useCallback(() => { setSheet(true) }, [])
  const closeSheet = useCallback(() => { setSheet(false) }, [])
  const renderDraftBoard = useCallback((board: ArtifactBoard) => (
    <BoardSurface key={board.id} board={board} commenting={false} onPick={ignore} t={t} pins={[]} onPin={ignore}>
      <div className={css.boardLayers}>{null}{shownLive?.layer(board)}</div>
    </BoardSurface>
  ), [shownLive, t])
  const draftToolbar = useCallback((zoom: number, run: ToolbarZoom['run']) => (
    <CanvasToolbar tools={DRAFT_TOOLS} tool={tool === 'hand' ? 'hand' : 'move'} onTool={pickTool} view={null} extra={shownLive?.controls}
      zoom={{ value: zoom, run }} onShortcuts={openSheet} keys={keys} t={t} />
  ), [tool, pickTool, shownLive, openSheet, keys, t])

  // Actions of the loaded version; the view offers each only once its artifact and version are loaded.
  const latest = shown !== undefined && shown === head
  const open = useMemo(() => comments.filter(comment => !comment.resolved), [comments])
  const attempt = useCallback((work: Promise<unknown>, failure: (reason: string) => string): void => {
    work.then(
      () => { setNotice(null) },
      (error: unknown) => { setNotice(failure(error instanceof Error ? error.message : String(error))) },
    )
  }, [])
  const pick = useCallback((board: ArtifactBoard, x: number, y: number): void => {
    const frame = board.kind === 'markdown' ? undefined : links.current.get(board.id)
    void (async () => {
      const inspection = await frame?.inspect(x, y)
      const anchor: CommentAnchor = inspection === undefined ? { x, y } : {
        x: x + inspection.scrollX, y: y + inspection.scrollY,
        ...inspection.selector === undefined ? {} : { selector: inspection.selector },
        ...inspection.snippet === undefined ? {} : { snippet: inspection.snippet },
      }
      setDraft({ board, anchor, text: '' })
    })()
  }, [])
  const onPin = useCallback((comment: ArtifactComment) => {
    setShowComments(true)
    setFocused(comment.id)
  }, [])
  const resolve = useCallback((comment: ArtifactComment, resolved: boolean): void => {
    /* v8 ignore next -- the comment list shows only for a loaded artifact. */
    if (id === undefined) return
    attempt(data.resolveComments(id, [comment.id], resolved).then(setComments), reason => t('commentFailed', { reason }))
  }, [attempt, data, id, t])
  const answerAsk = useCallback((allow: 'once' | 'always' | false): void => {
    /* v8 ignore next -- only a loaded version's page asks. */
    if (id === undefined || shown === undefined) return
    const answered = allow === 'always' ? asks : asks.slice(0, 1)
    setAsks(allow === 'always' ? [] : asks.slice(1))
    if (allow === 'always') allowedVersion.current = shown
    for (const request of answered) {
      if (allow === false) request.reject(new Error('The user declined the request.'))
      else data.ask(id, request.prompt).then(request.resolve, request.reject)
    }
  }, [asks, data, id, shown])
  const allowAsk = useCallback(() => { answerAsk('once') }, [answerAsk])
  const allowAsksAlways = useCallback(() => { answerAsk('always') }, [answerAsk])
  const denyAsk = useCallback(() => { answerAsk(false) }, [answerAsk])
  const download = useCallback((): void => {
    /* v8 ignore next -- the overflow menu shows only for a loaded version. */
    if (ready === undefined) return
    const { files, texts, snapshot: { version: { title, createdAt } } } = ready
    // Standalone pages carry their compiled modules, library code, and fonts, so they open without DSH or the network.
    attempt((async () => {
      const entries: Record<string, Uint8Array> = Object.fromEntries(files.map(file => [file.path, strToU8(file.text)]))
      for (const board of boards) {
        if (board.kind === 'markdown') continue
        const input = { kind: board.kind, entry: board.entry, files: texts }
        const { files: compiled, libraries, fonts } = await prepareFrameSources(input)
        entries[`standalone/${board.id}.html`] = strToU8(buildStandaloneDocument({ ...input, files: compiled, libraries, fonts }).html)
      }
      data.download(downloadName(title, createdAt), new Blob([zipSync(entries)], { type: 'application/zip' }))
    })(), reason => t('downloadFailed', { reason }))
  }, [attempt, boards, data, ready, t])
  const arrangeBoards = useCallback((entries: readonly ArtifactBoardLayout[]): void => {
    /* v8 ignore next -- boards move only on a loaded version's canvas. */
    if (id === undefined) return
    // The boards stay where they were dropped while the Host saves them.
    const previous = layout
    setLayout(current => replaceEntries(current, entries))
    const started = moves.current.started += 1
    moves.current.saving += 1
    // Only the newest move's result is shown; it carries every position the Host holds after it.
    const newest = (): boolean => {
      moves.current.saving -= 1
      return started === moves.current.started
    }
    data.arrangeBoards(id, entries).then(
      (saved) => {
        if (!newest()) return
        keepLayout(saved)
        setNotice(null)
      },
      (error: unknown) => {
        if (!newest()) return
        setNotice(t('saveFailed', { reason: error instanceof Error ? error.message : String(error) }))
        setLayout(previous)
        data.layout(id).then(
          (saved) => { if (started === moves.current.started) keepLayout(saved) },
          (_unreadable: unknown) => {
            // The saved layout cannot be read; the layout from before the change stays until the next change.
          },
        )
      },
    )
  }, [data, id, keepLayout, layout, t])
  const fixErrors = useCallback((): void => {
    /* v8 ignore next -- fixing is offered only for a loaded version in a conversation. */
    if (ready === undefined || id === undefined || discuss === undefined) return
    // The agent reads the problems the Host holds, so the waiting report goes first.
    sendReport.current?.()
    discuss(t('fixErrors', { title: ready.snapshot.version.title, id }))
  }, [discuss, id, ready, t])
  /**
   * A published page's part in the build: replayed by the replay the user started on this version, else by the live call
   * that published it, else answering scans.
   */
  const frameBuild = useCallback((board: string): ArtifactFrameBuild | undefined => {
    if (builds === undefined || ready === undefined) return undefined
    const limits = { unitLimit: builds.settings().unitLimit, minSize: MIN_UNIT_SIZE }
    const handle = (rebuild?.version === ready.snapshot.version.version ? rebuild.handles : ready.replay).get(board)
    return handle === undefined ? { mode: 'scan', ...limits } : { mode: 'page', handle, ...limits }
  }, [builds, ready, rebuild])
  // On the canvas, html and markdown boards grow with their pages, whose viewport stays the board's set size, unless the
  // user resized them to a height; svg boards and a board filling the panel keep their size, and a page that does not
  // grow follows its frame. On the canvas the canvas picks comment points; filling the panel, the board surface does.
  const renderBoard = useCallback((board: ArtifactBoard, inert: boolean, onCanvas: boolean) => {
    /* v8 ignore next -- published boards render only for a loaded version. */
    if (ready === undefined || id === undefined) return null
    const { texts, generation } = ready
    const grows = onCanvas && !fixedHeight.has(board.id)
    return (
      <BoardSurface key={board.id} board={board} commenting={commenting && !onCanvas} onPick={pick} t={t}
        pins={open.flatMap((comment, index) => comment.board === board.id ? [{ comment, number: index + 1 }] : [])}
        onPin={onPin}>
        {board.kind === 'markdown'
          // The Host refuses a version whose board entry is missing; an empty document stands in for an inconsistent response.
          ? <MarkdownBoard id={board.id} base={board.height} text={texts.get(board.entry) ?? ''} onPageSize={grows ? onPageSize : keepHeight} t={t} />
          : (
            <div className={css.boardLayers}>
              <ArtifactFrame key={`${board.id}:${String(generation)}`} artifact={id} board={{ ...board, kind: board.kind }} files={texts}
                hub={data.hub} access={{ mode: 'interactive', onDiagnostics, onOpenLink, onAsk, onLink, onInput, onLoaded, onPageSize: grows && board.kind === 'html' ? onPageSize : keepHeight }}
                inert={inert || commenting} theme={theme} viewport={grows ? 'board' : 'frame'} t={t} build={frameBuild(board.id)}
                defer={onCanvas && board.kind === 'html' && shownLive?.defer(board.id) === true} />
              {onCanvas && board.kind === 'html' ? shownLive?.layer(board) : null}
            </div>
          )}
      </BoardSurface>
    )
  }, [
    ready, id, fixedHeight, commenting, pick, t, open, onPin, onPageSize, data.hub, onDiagnostics, onOpenLink, onAsk, onLink, onInput,
    onLoaded, theme, frameBuild, shownLive,
  ])
  const renderCanvasBoard = useCallback(
    (board: ArtifactBoard, interactive: boolean) => renderBoard(board, !interactive, true),
    [renderBoard],
  )
  const commentAt = useCallback((board: ArtifactBoard, x: number, y: number) => {
    setShowComments(true)
    pick(board, x, y)
  }, [pick])
  const fillWith = useCallback((board: ArtifactBoard) => {
    /* v8 ignore next -- the canvas shows published boards only for a loaded artifact. */
    if (id === undefined) return
    setFillBoard(board.id)
    data.boardViews.write(id, 'fill')
  }, [data, id])
  const changeBoardView = useCallback((value: BoardView) => {
    /* v8 ignore next -- the board view switch shows only for a loaded artifact. */
    if (id === undefined) return
    data.boardViews.write(id, value)
  }, [data, id])
  const switchView = useMemo(() => id === undefined ? null : (
    <SegmentedControl id={`${id}-boards`} label={t('boardViewLabel')} value={boardView} size="sm" onChange={changeBoardView}
      options={[{ value: 'canvas', label: t('viewCanvas') }, { value: 'fill', label: t('viewFill') }]} />
  ), [id, t, boardView, changeBoardView])
  // Editing opens only on the newest version, which the view follows; an open edit holds the view on its version so a
  // version the agent publishes meanwhile does not discard it, and closing the edit follows the newest version again.
  const onEditing = useCallback((active: boolean): void => {
    setEditing(active)
    setPicked(active ? shown : undefined)
  }, [shown])
  const restoreVersion = useCallback((): void => {
    /* v8 ignore next -- restoring is offered only for a loaded older version. */
    if (id === undefined || shown === undefined || head === undefined) return
    attempt(data.restore(id, shown, head).then(() => { setPicked(undefined) }), reason => t('saveFailed', { reason }))
  }, [attempt, data, head, id, shown, t])
  const toggleComments = useCallback((): void => {
    if (showComments) leaveComments()
    else setShowComments(true)
  }, [showComments, leaveComments])
  const startReplay = useCallback((): void => {
    /* v8 ignore next -- replaying is offered only for a loaded version while builds animate. */
    if (builds === undefined || shown === undefined) return
    const session = builds.rebuild(canvasZoom)
    const handles = new Map(boards.filter(board => board.kind === 'html').map(board => [board.id, session.board(
      { id: board.id, name: board.name, width: board.width, height: board.height }, { frame: true },
    )]))
    setRebuild({ version: shown, session, handles })
  }, [boards, builds, canvasZoom, shown])
  // Replaying the build is offered on the canvas while no build plays and builds animate.
  const replayBuild = builds !== undefined && animated && builds.animates() && mode === 'preview' && boardView === 'canvas'
    && boards.some(board => board.kind === 'html') && !played.playing
    ? startReplay
    : undefined
  const replayButton = useMemo(() => replayBuild === undefined ? null : (
    <Button size="sm" variant="ghost" className={css.replayButton} onMouseDown={keepFocus} onClick={replayBuild}>
      <IconPlayOutlineRegular size={16} />
      {t('replayBuild')}
    </Button>
  ), [replayBuild, t])
  const toolbar = useCallback((tools: readonly CanvasTool[], extra?: ReactNode, zoom?: ToolbarZoom) => (
    <CanvasToolbar tools={tools} tool={tools.includes(tool) ? tool : 'move'} onTool={pickTool} view={switchView} extra={extra} zoom={zoom}
      onShortcuts={openSheet} keys={keys} t={t} />
  ), [tool, pickTool, switchView, openSheet, keys, t])
  const canvasToolbar = useCallback(
    (zoom: number, run: ToolbarZoom['run']) => toolbar(CANVAS_TOOLS, played.controls ?? replayButton, { value: zoom, run }),
    [toolbar, played.controls, replayButton],
  )
  const changeMode = useCallback((value: 'preview' | 'code') => {
    setMode(value)
    setTool(current => current === 'comment' ? 'move' : current)
  }, [])
  const reload = useCallback(() => { setReloads(count => count + 1) }, [])
  const showLatest = useCallback(() => { setPicked(undefined) }, [])
  const dismissNotice = useCallback(() => { setNotice(null) }, [])
  const openLink = useCallback(() => {
    /* v8 ignore next -- the link question shows only while a link waits. */
    if (link === null) return
    data.openLink(link)
    setLink(null)
  }, [data, link])
  const dismissLink = useCallback(() => { setLink(null) }, [])
  const cancelDraft = useCallback(() => { setDraft(null) }, [])
  const loadFiles = useCallback(async (other: number): Promise<ReadonlyMap<string, string>> => {
    /* v8 ignore next -- the code panel shows only for a loaded artifact. */
    if (id === undefined) throw new Error('The artifact is not published yet.')
    return new Map((await data.snapshot(id, other)).files.map(file => [file.path, file.text]))
  }, [data, id])
  const saveFile = useCallback(async (path: string, text: string): Promise<void> => {
    /* v8 ignore next -- the code panel saves only on a loaded newest version. */
    if (id === undefined || shown === undefined) return
    await data.publish(id, shown, { files: [{ path, content: text }], note: t('editedNote', { path }) })
  }, [data, id, shown, t])
  const discussComments = useCallback(() => {
    /* v8 ignore next -- sending comments is offered only for a loaded artifact in a conversation. */
    if (ready === undefined || id === undefined || discuss === undefined) return
    discuss(t('discussComments', { count: open.length, title: ready.snapshot.version.title, id }))
  }, [discuss, id, open.length, ready, t])

  if (loaded.state !== 'ready' || id === undefined) {
    if (shownLive === undefined || callFit === undefined) return <ViewStatus state={loaded.state === 'ready' ? 'loading' : loaded.state} t={t} />
    // The same elements as the full view below, so its canvas and draft frames stay as the published version loads.
    return (
      <div ref={root} className={css.view} onKeyDown={(event) => { onKey(event, true) }}>
        <header className={css.toolbar}><span className={css.liveTitle}>{live?.text.title ?? t('buildCreating')}</span></header>
        {null}{null}{null}{null}
        <div className={css.main}>
          <div role="tabpanel" className={css.body}>
            <div className={css.boardPanel} {...hover}>
              <BoardCanvas ref={canvas} boards={shownBoards} layout={[]} tool={tool === 'comment' ? 'move' : tool} space={space} keys={keys} fitKey={callFit}
                heights={new Map([...heights].map(([board, height]) => [board, height.shown] as const))}
                renderBoard={renderDraftBoard}
                onComment={ignore} onFill={ignore} onShortcuts={openSheet}
                toolbar={draftToolbar}
                {...liveCanvasProps} t={t} />
              {shownLive.placeholder}
            </div>
          </div>
          {null}
        </div>
        {null}
        <footer className={css.footer} />
        <ShortcutSheet open={sheet} onClose={closeSheet} keys={keys} t={t} />
        {null}
      </div>
    )
  }
  const { snapshot, files } = loaded
  const { version, createdAt } = snapshot.version
  const fix = latest && errors > 0 && discuss !== undefined ? fixErrors : undefined
  const filled = boards.find(board => board.id === fillBoard) ?? boards[0]
  const [ask] = asks
  const restore = !latest && !editing && head !== undefined && !before ? restoreVersion : undefined

  return (
    // An open menu handles its own keys first and marks them handled; a handled shortcut is marked too, so the
    // application's shortcuts ignore it.
    <div ref={root} className={css.view} onKeyDown={(event) => { onKey(event, true) }}>
      <header className={css.toolbar}>
        <SegmentedTabs size="sm" label={t('viewLabel')} value={mode} onChange={changeMode} className={css.modes} items={[
          { value: 'preview', label: <span className={css.tabLabel}>{t('preview')}</span>, id: `${id}-preview`, panelId: `${id}-body` },
          { value: 'code', label: <span className={css.tabLabel}>{t('code')}</span>, id: `${id}-code`, panelId: `${id}-body` },
        ]} />
        <HistoryMenu history={history} version={version} head={head} disabled={editing} onPick={setPicked} onRestore={restore} t={t} />
        <div className={css.toolbarEnd}>
          <CommentButton active={commentMode} open={open.length} onToggle={toggleComments} t={t} />
          <MoreMenu onReload={reload} onDownload={download} onPopOut={popOut} onReplay={replayBuild}
            t={t} />
        </div>
      </header>
      {restore !== undefined && (
        <div className={css.linkAsk} role="status">
          <span className={css.linkText}>{t('olderVersion')}</span>
          <Button size="sm" variant="outline" onClick={restore}>{t('restore')}</Button>
          <Button size="sm" variant="ghost" onClick={showLatest}>{t('showLatest')}</Button>
        </div>
      )}
      {notice !== null && (
        <div className={css.linkAsk} role="alert">
          <span className={css.linkText}>{notice}</span>
          <Button size="sm" variant="ghost" onClick={dismissNotice}>{t('dismiss')}</Button>
        </div>
      )}
      {link !== null && (
        <div className={css.linkAsk} role="alertdialog" aria-label={t('openLink')}>
          <span className={css.linkText}>{t('openLinkAsk', { url: link })}</span>
          <Button size="sm" variant="primary" onClick={openLink}>{t('openLink')}</Button>
          <Button size="sm" variant="ghost" onClick={dismissLink}>{t('dismiss')}</Button>
        </div>
      )}
      {ask !== undefined && (
        <div className={css.linkAsk} role="alertdialog" aria-label={t('askTitle')}>
          <span className={css.askText}>{t('askBody', { prompt: ask.prompt })}</span>
          <Button size="sm" variant="primary" onClick={allowAsk}>{t('askAllow')}</Button>
          <Button size="sm" variant="toolbar" onClick={allowAsksAlways}>{t('askAlways')}</Button>
          <Button size="sm" variant="ghost" onClick={denyAsk}>{t('askDeny')}</Button>
        </div>
      )}
      <div className={css.main}>
        <div id={`${id}-body`} role="tabpanel" className={css.body} data-commenting={commenting || undefined}>
          {mode === 'code'
            ? (
              <CodePanel key={version} version={version} files={files} history={history} t={t} onEditing={onEditing}
                load={loadFiles} save={latest ? saveFile : undefined} />
            )
            : boardView === 'canvas'
              ? (
                <div id={`${id}-boards-canvas-panel`} role="tabpanel" aria-labelledby={`${id}-boards-canvas`} className={css.boardPanel} {...hover}>
                  <BoardCanvas ref={canvas} boards={boards} layout={layout} onArrange={latest ? arrangeBoards : undefined}
                    tool={tool} space={space} keys={keys}
                    fitKey={callFit ?? snapshot.version.boards.map(board => `${board.id}:${String(board.width)}x${String(board.height)}`).join(';')}
                    heights={new Map([...heights].flatMap(([board, height]) =>
                      fixedHeight.has(board) ? [] : [[board, height.shown] as const]))}
                    renderBoard={renderCanvasBoard}
                    onComment={commentAt}
                    onFill={fillWith}
                    onShortcuts={openSheet}
                    toolbar={canvasToolbar}
                    {...liveCanvasProps} t={t} />
                </div>
              )
              : (
                <div id={`${id}-boards-fill-panel`} role="tabpanel" aria-labelledby={`${id}-boards-fill`} className={css.boardPanel} {...hover}>
                  <div className={css.single}>{filled !== undefined && renderBoard(filled, false, false)}</div>
                  {toolbar(FILL_TOOLS, boards.length > 1 && (
                    <select className={css.boardPick} aria-label={t('boardPick')} value={filled?.id}
                      onChange={(event) => { setFillBoard(event.target.value) }}>
                      {boards.map(board => <option key={board.id} value={board.id}>{t('boardLabel', { name: board.name, width: board.width })}</option>)}
                    </select>
                  ))}
                </div>
              )}
        </div>
        {showComments && (
          <CommentList comments={comments} boards={boards} focused={focused} onResolve={resolve} t={t}
            onSend={discuss === undefined ? undefined : discussComments} />
        )}
      </div>
      {draft !== null && (
        <form className={css.draft} aria-label={t('commentTitle')} onSubmit={(event) => {
          event.preventDefault()
          const { board, anchor, text } = draft
          attempt(data.addComment(id, { version, board: board.id, text, anchor }).then((comment) => {
            setComments(list => [...list, comment])
            setDraft(null)
            setShowComments(true)
            setFocused(comment.id)
          }), reason => t('commentFailed', { reason }))
        }}>
          <span className={css.draftTarget}>
            {draft.anchor.selector === undefined ? t('commentOn', { board: draft.board.name }) : t('commentOnElement', { board: draft.board.name, element: draft.anchor.snippet ?? draft.anchor.selector })}
          </span>
          <textarea className={css.draftText} aria-label={t('commentTitle')} value={draft.text} rows={2} autoFocus
            onChange={(event) => { setDraft({ ...draft, text: event.target.value }) }}
            onKeyDown={(event) => {
              // Escape drops the unsent comment and keeps the Comment tool; a second Escape leaves the tool.
              if (event.key !== 'Escape') return
              event.preventDefault()
              setDraft(null)
            }} />
          <Button size="sm" variant="primary" type="submit" disabled={draft.text.trim() === ''}>{t('commentPost')}</Button>
          <Button size="sm" variant="ghost" onClick={cancelDraft}>{t('cancel')}</Button>
        </form>
      )}
      <footer className={css.footer}>
        <div className={css.footerStart}>
          <button type="button" className={css.health} data-errors={errors > 0 || undefined} aria-expanded={showProblems}
            onClick={() => { setShowProblems(value => !value) }} disabled={all.length === 0}>
            <StateDot state={errors > 0 ? 'error' : all.length > 0 ? 'warning' : 'done'} size={8} />
            {problemSummary(errors, all.length - errors, t)}
          </button>
          {fix !== undefined && !showProblems && <Button size="sm" variant="ghost" className={css.footerAction} onClick={fix}>{t('fixWithAgent')}</Button>}
        </div>
        <span className={css.meta}>{t('savedAt', { time: timeAgo(createdAt, Date.now(), t) })} · {authorLabel(snapshot.version.author, t)}</span>
      </footer>
      <ShortcutSheet open={sheet} onClose={closeSheet} keys={keys} t={t} />
      {showProblems && all.length > 0 && (
        <section className={css.problems} aria-label={t('problemsTitle')}>
          <ul className={css.problemList}>
            {all.map((problem, index) => (
              <li key={index} data-level={problem.level}>{problem.message}{problem.line === undefined ? '' : ` (${String(problem.line)})`}</li>
            ))}
          </ul>
          {fix !== undefined && <Button size="sm" variant="primary" className={css.send} onClick={fix}>{t('fixWithAgent')}</Button>}
        </section>
      )}
    </div>
  )
}

/** Keeps focus where it is when a canvas control is pressed. */
function keepFocus(event: { readonly preventDefault: () => void }): void {
  event.preventDefault()
}

/** Subscription to no store. */
function noSubscription(): () => void {
  return () => {}
}

/** Pointer handlers of a call's canvas before its artifact exists, where boards take no comments and fill nothing. */
function ignore(): void {}

/** Tools of a call's canvas before its artifact exists. */
const DRAFT_TOOLS: readonly CanvasTool[] = ['move', 'hand']

/**
 * The version a canvas shows before the version it follows, so that the replay of a live edit by text replacement draws
 * over the pages the edit changed: once the edit published a version whose replay no view started, a view that does not
 * show the version the edit changed yet, such as one opened while the edit draws or after a reload, shows that version
 * until the pages of its html boards loaded, and only then the version it follows, whose replay compares with them
 * (see {@link replayOf}).
 * @param live - the view's live call.
 * @param shown - the version on screen and whether the pages of its html boards loaded; undefined before any.
 * @returns the changed version while the view shows it first, else undefined.
 */
function replayBase(
  live: LiveCall | undefined, shown: { readonly version: number; readonly loaded: boolean } | undefined,
): number | undefined {
  const published = live?.text.edits === true && !live.replayed ? live.published : undefined
  if (published === undefined) return undefined
  const changed = published.version - 1
  if (shown === undefined || shown.version < changed) return changed
  return shown.version === changed && !shown.loaded ? changed : undefined
}

/**
 * Start the replay of a version a live call of this Client published, once across the views of the call: the boards
 * that build themselves by script and, for an edit by text replacement, the html boards whose entry the call did not
 * write whole, against the units their pages had before. Pages that do not answer the scan replay every unit.
 * @param snapshot - the version being loaded.
 * @param builds - the live calls; undefined where none plays and for a version shown only under a later one's replay.
 * @param links - links of the frames on screen, by board id.
 * @param signal - aborted when the load is superseded, which leaves the replay to the next load.
 * @returns the replayed boards' handles, by board id.
 */
async function replayOf(
  snapshot: ArtifactSnapshot,
  builds: LiveBuilds | undefined,
  links: ReadonlyMap<string, FrameLink>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, BuildBoardHandle>> {
  const { author, boards } = snapshot.version
  const call = author.kind === 'agent' ? builds?.call(author.callId) : undefined
  if (builds === undefined || call === undefined || call.replayed) return NO_REPLAY
  // Another view of the call may start its replay while this one scans.
  const taken = (): boolean => call.replayed
  const texts = new Map(snapshot.files.map(file => [file.path, file.text]))
  const chosen = boards.filter(board => board.kind === 'html' && (
    scriptBuilt(board.entry, texts.get(board.entry) ?? '', true) || (call.text.edits && !call.text.written.has(board.entry))))
  const scans = await Promise.all(chosen.map(async board => [
    board.id, call.text.edits ? await links.get(board.id)?.scan() : undefined,
  ] as const))
  if (signal.aborted || taken()) return NO_REPLAY
  call.replayed = true
  call.changed()
  if (chosen.length === 0) return NO_REPLAY
  const previous = new Map<string, readonly BuildUnit[] | undefined>(scans)
  const session = builds.session(call, 'replay')
  return new Map(chosen.map(board => [board.id, session.board(
    { id: board.id, name: board.name, width: board.width, height: board.height }, { frame: false, previous: previous.get(board.id) },
  )]))
}

/**
 * The key fields of a keyboard event, without the event itself.
 * @param event - a native or React keyboard event.
 * @returns its key, physical key, and modifiers.
 */
function pickKey({ key, code, shiftKey, ctrlKey, metaKey, altKey }: KeyInput): KeyInput {
  return { key, code, shiftKey, ctrlKey, metaKey, altKey }
}

/**
 * Name of a version's download: the title with every run of characters other than letters and digits replaced by one
 * `-`, then the date and time the version was made, in local time.
 * @param title - the version's title.
 * @param createdAt - when the version was made, in epoch milliseconds.
 * @returns a name such as `Todo-app-2026-12-08-1430.zip`; `artifact` stands in for a title without letters or digits.
 */
export function downloadName(title: string, createdAt: number): string {
  const at = new Date(createdAt)
  const two = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}`
  return `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '') || 'artifact'}-${stamp}.zip`
}

/**
 * Boards at their effective positions and sizes.
 * @param boards - the loaded version's own boards.
 * @param layout - the user's layout.
 * @returns the boards, each with the user's values over its own.
 */
function placeBoards(boards: readonly ArtifactBoard[], layout: readonly ArtifactBoardLayout[]): readonly ArtifactBoard[] {
  const entries = new Map(layout.map(({ board, ...values }) => [board, values]))
  return boards.map(board => ({ ...board, ...entries.get(board.id) }))
}

/** Inputs of a Markdown board. */
interface MarkdownBoardProps extends PropsLocale<typeof NS> {
  readonly id: string
  /** The board's set height. */
  readonly base: number
  readonly text: string
  /**
   * Receives the document's height and the board's height whenever either resizes, and undefined on unmount. Both
   * include the document box's horizontal scrollbar, so the board height matches the displayed height it is checked
   * against.
   */
  readonly onPageSize: OnPageSize
}

/**
 * Render a Markdown board, which scrolls inside the board while it is shorter than its document, and report its size.
 * @param props - board id and set height, the document, the size handler, and copy.
 * @returns the document.
 */
function MarkdownBoard({ id, base, text, onPageSize, t }: MarkdownBoardProps) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (box === null) return
    const observer = new ResizeObserver(() => {
      const scrollbar = box.offsetHeight - box.clientHeight
      onPageSize(id, base, { height: box.scrollHeight + scrollbar, viewport: box.offsetHeight })
    })
    observer.observe(box)
    for (const child of box.children) observer.observe(child)
    return () => {
      observer.disconnect()
      onPageSize(id, base, undefined)
    }
  }, [box, id, base, onPageSize])
  return (
    <div ref={setBox} className={css.markdown}>
      <div>
        <MarkdownText text={text} labels={{
          code: { copyLabel: t('copy'), copiedLabel: t('copied'), toolbarLabels: { codeLabel: t('codeBlock'), wrapLabel: t('wrap'), unwrapLabel: t('unwrap') } },
          footnotes: t('footnotes'),
        }} />
      </div>
    </div>
  )
}
