/**
 * Full view of one artifact: its boards in sandboxed frames or on a canvas, comments on them, its code with editing
 * and comparison, versions, downloads, and the problems and requests its pages raise.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
// The bare specifier resolves to the Node build, which requires Node built-ins the Client module table lacks.
import { strToU8, zipSync } from 'fflate/browser'
import type {
  ArtifactBoard, ArtifactBoardPosition, ArtifactComment, ArtifactFileContent, ArtifactSnapshot, ArtifactVersionSummary, CommentAnchor,
} from '@deepseek-ai/dsh-artifacts/types'
import { Button, MarkdownText, SegmentedControl, SegmentedTabs, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ArtifactFrame } from './ArtifactFrame.tsx'
import { BoardCanvas } from './BoardCanvas.tsx'
import type { BoardView } from './board-views.ts'
import { CodePanel } from './CodePanel.tsx'
import { BoardSurface, CommentList } from './Comments.tsx'
import type { ArtifactData } from './data.ts'
import type { FrameDiagnostic, FrameLink } from './frame/bridge.ts'
import { buildStandaloneDocument } from './frame/document.ts'
import type { FrameTheme } from './frame/runtime.ts'
import { prepareFrameSources } from './frame/sources.ts'
import type { NS } from './locales.ts'
import { followPage, initialPageHeight, type PageHeight, type PageSize } from './page-height.ts'
import { authorLabel, CommentButton, MoreMenu, problemSummary, VersionMenu } from './Toolbar.tsx'
import { ViewStatus } from './ViewStatus.tsx'
import css from './ArtifactView.module.css'

/** Wait after the last problem change before reporting a board's problems to the Host. */
const REPORT_DELAY_MS = 1000

/** Size handler of boards that keep their set height: svg boards, and every board filling the panel. */
const keepHeight = (): void => {}

/** Size handler of one board. */
type OnPageSize = (board: string, base: number, size: PageSize | undefined) => void

/** Inputs of the view. */
export interface ArtifactViewProps extends PropsLocale<typeof NS> {
  readonly id: string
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
 * one-row header switches between preview and code, picks a version from a menu that also restores an older one,
 * toggles comment mode with the comment list (Escape leaves it), and holds reloading the frames, downloading the
 * version, and popping the view out in an overflow menu. Moving a board on the newest version keeps its position for
 * the artifact without publishing a version. The footer summarizes the problems the pages reported, which also go to
 * the Host for the agent to read; with a conversation, errors in the newest version can be handed to the agent to fix.
 * Every board frame follows `theme`.
 * @param props - artifact id, library counters, data access, the board height limit, conversation and window actions,
 *   the application theme, and copy.
 * @returns the view.
 */
export function ArtifactView(
  { id, head, openComments, layoutRevision, data, pageHeightLimit, discuss, popOut, theme, t }: ArtifactViewProps,
) {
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
  const [commenting, setCommenting] = useState(false)
  const [showComments, setShowComments] = useState(false)
  const [focused, setFocused] = useState<string | undefined>(undefined)
  const [draft, setDraft] = useState<{ readonly board: ArtifactBoard; readonly anchor: CommentAnchor; readonly text: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const boardView = useSyncExternalStore(data.boardViews.subscribe, () => data.boardViews.read(id))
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
  // Positions the user moved boards to, applied over the loaded version's boards, which already carry the positions in
  // effect when the version was read.
  const [layout, setLayout] = useState<readonly ArtifactBoardPosition[]>([])
  const keepLayout = useCallback((positions: readonly ArtifactBoardPosition[]) => {
    // An unchanged reading keeps the state, so the view renders again only when a position changed.
    setLayout(current => JSON.stringify(current) === JSON.stringify(positions) ? current : positions)
  }, [])
  const links = useRef(new Map<string, FrameLink>())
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
  const target = picked ?? head

  useEffect(() => data.hub.retain(id), [data.hub, id])
  useEffect(() => {
    // The newest version may already be shown, as when the library first reports a head the view loaded without.
    const last = lastLoad.current
    if (last?.id === id && last.version === target && last.reloads === reloads) return
    const stale = new AbortController()
    void (async () => {
      try {
        const [snapshot, storage, versions] = await Promise.all([data.snapshot(id, target), data.storage(id), data.versions(id)])
        const [first, ...rest] = snapshot.files
        if (first === undefined) throw new Error(`artifacts: version ${String(snapshot.version.version)} has no files`)
        if (stale.signal.aborted) return
        data.hub.seed(id, storage)
        setHistory(versions)
        setProblems(new Map())
        const texts = new Map(snapshot.files.map(file => [file.path, file.text]))
        lastLoad.current = { id, version: snapshot.version.version, reloads }
        shownVersion.current = snapshot.version.version
        setLoaded({ state: 'ready', snapshot, files: [first, ...rest], texts, generation: reloads })
      } catch (_error) {
        // A deleted artifact or an unreadable version renders the missing state; the library stays authoritative.
        if (stale.signal.aborted) return
        lastLoad.current = undefined
        setLoaded({ state: 'missing' })
      }
    })()
    return () => { stale.abort() }
  }, [data, id, target, reloads])

  const frames = loaded.state === 'ready' ? `${String(loaded.snapshot.version.version)}:${String(loaded.generation)}` : undefined
  // A layout effect drops the requests in the commit that replaces the frames, before a new frame can make one.
  useLayoutEffect(() => () => {
    // Requests from frames that are being replaced cannot be answered to them.
    for (const request of pendingAsks.current) request.reject(new Error('The page was reloaded.'))
    pendingAsks.current = []
    setAsks([])
  }, [id, frames])

  useEffect(() => {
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
    if (layoutChange.current === layoutRevision) return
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
    if (shown === undefined || problems.size === 0) return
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
    if (frame === undefined) links.current.delete(board)
    else links.current.set(board, frame)
  }, [])
  const onAsk = useCallback(async (prompt: string): Promise<string> => {
    if (allowedVersion.current !== undefined && allowedVersion.current === shownVersion.current) return await data.ask(id, prompt)
    return await new Promise<string>((resolve, reject) => { setAsks(queue => [...queue, { prompt, resolve, reject }]) })
  }, [data, id])

  const all = useMemo(() => [...problems.values()].flat(), [problems])
  const errors = all.filter(problem => problem.level === 'error').length

  // Comment mode places comments on the boards and shows the list; pressing a pin shows only the list.
  const commentMode = commenting || showComments
  const leaveComments = (): void => {
    setCommenting(false)
    setShowComments(false)
    setDraft(null)
  }

  if (loaded.state !== 'ready') return <ViewStatus state={loaded.state} t={t} />
  const { snapshot, files, texts, generation } = loaded
  const { version, author, title } = snapshot.version
  const boards = placeBoards(snapshot.version.boards, layout)
  const latest = version === head
  const open = comments.filter(comment => !comment.resolved)

  const attempt = (work: Promise<unknown>, failure: (reason: string) => string): void => {
    work.then(
      () => { setNotice(null) },
      (error: unknown) => { setNotice(failure(error instanceof Error ? error.message : String(error))) },
    )
  }
  const pick = (board: ArtifactBoard, x: number, y: number): void => {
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
  }
  const resolve = (comment: ArtifactComment, resolved: boolean): void => {
    attempt(data.resolveComments(id, [comment.id], resolved).then(setComments), reason => t('commentFailed', { reason }))
  }
  const answerAsk = (allow: 'once' | 'always' | false): void => {
    const answered = allow === 'always' ? asks : asks.slice(0, 1)
    setAsks(allow === 'always' ? [] : asks.slice(1))
    if (allow === 'always') allowedVersion.current = version
    for (const request of answered) {
      if (allow === false) request.reject(new Error('The user declined the request.'))
      else data.ask(id, request.prompt).then(request.resolve, request.reject)
    }
  }
  const download = (): void => {
    // Standalone pages carry their compiled modules and library code, so they open without DSH or the network.
    attempt((async () => {
      const entries: Record<string, Uint8Array> = Object.fromEntries(files.map(file => [file.path, strToU8(file.text)]))
      for (const board of boards) {
        if (board.kind === 'markdown') continue
        const input = { kind: board.kind, entry: board.entry, files: texts }
        const { files: compiled, libraries } = await prepareFrameSources(input)
        entries[`standalone/${board.id}.html`] = strToU8(buildStandaloneDocument({ ...input, files: compiled, libraries }).html)
      }
      const name = `${title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '') || 'artifact'}-v${String(version)}.zip`
      data.download(name, new Blob([zipSync(entries)], { type: 'application/zip' }))
    })(), reason => t('downloadFailed', { reason }))
  }
  const move = latest && boards.length > 1
    ? (board: ArtifactBoard, x: number, y: number): void => {
      // The board stays where it was dropped while the Host saves it.
      const previous = layout
      setLayout(current => [...current.filter(position => position.board !== board.id), { board: board.id, x, y }])
      const started = moves.current.started += 1
      moves.current.saving += 1
      // Only the newest move's result is shown; it carries every position the Host holds after it.
      const newest = (): boolean => {
        moves.current.saving -= 1
        return started === moves.current.started
      }
      data.moveBoard(id, board.id, x, y).then(
        (positions) => {
          if (!newest()) return
          keepLayout(positions)
          setNotice(null)
        },
        (error: unknown) => {
          if (!newest()) return
          setNotice(t('saveFailed', { reason: error instanceof Error ? error.message : String(error) }))
          setLayout(previous)
          data.layout(id).then(
            (positions) => { if (started === moves.current.started) keepLayout(positions) },
            (_unreadable: unknown) => {
              // The saved positions cannot be read; the positions from before the drop stay until the next change.
            },
          )
        },
      )
    }
    : undefined
  const fix = latest && errors > 0 && discuss !== undefined
    ? (): void => {
      // The agent reads the problems the Host holds, so the waiting report goes first.
      sendReport.current?.()
      discuss(t('fixErrors', { title, id }))
    }
    : undefined

  // On the canvas, html and markdown boards grow with their pages, whose viewport stays the board's set size; svg boards
  // and a board filling the panel keep their size, and a page filling the panel follows its frame.
  const renderBoard = (board: ArtifactBoard, inert: boolean, grows: boolean) => (
    <BoardSurface key={board.id} board={board} commenting={commenting} onPick={pick} t={t}
      pins={open.flatMap((comment, index) => comment.board === board.id ? [{ comment, number: index + 1 }] : [])}
      onPin={(comment) => { setShowComments(true); setFocused(comment.id) }}>
      {board.kind === 'markdown'
        // The Host refuses a version whose board entry is missing; an empty document stands in for an inconsistent response.
        ? <MarkdownBoard id={board.id} base={board.height} text={texts.get(board.entry) ?? ''} onPageSize={grows ? onPageSize : keepHeight} t={t} />
        : <ArtifactFrame key={`${board.id}:${String(generation)}`} artifact={id} board={{ ...board, kind: board.kind }} files={texts}
          hub={data.hub} access={{ mode: 'interactive', onDiagnostics, onOpenLink, onAsk, onLink, onPageSize: grows && board.kind === 'html' ? onPageSize : keepHeight }}
          inert={inert || commenting} theme={theme} viewport={grows ? 'board' : 'frame'} t={t} />}
    </BoardSurface>
  )
  const filled = boards.find(board => board.id === fillBoard) ?? boards[0]
  const switchView = (
    <SegmentedControl id={`${id}-boards`} label={t('boardViewLabel')} value={boardView}
      onChange={(value: BoardView) => { data.boardViews.write(id, value) }}
      options={[{ value: 'canvas', label: t('viewCanvas') }, { value: 'fill', label: t('viewFill') }]} />
  )
  // Editing opens only on the newest version, which the view follows; an open edit holds the view on its version so a
  // version the agent publishes meanwhile does not discard it, and closing the edit follows the newest version again.
  const onEditing = (active: boolean): void => {
    setEditing(active)
    setPicked(active ? version : undefined)
  }
  const [ask] = asks
  const restore = !latest && !editing && head !== undefined
    ? (): void => { attempt(data.restore(id, version, head).then(() => { setPicked(undefined) }), reason => t('saveFailed', { reason })) }
    : undefined
  const toggleComments = (): void => {
    if (commentMode) { leaveComments(); return }
    setMode('preview')
    setCommenting(true)
    setShowComments(true)
  }

  return (
    <div className={css.view} onKeyDown={(event) => {
      // An open menu handles its own Escape first and marks it handled; leaving comment mode marks it handled too, so
      // the application's Escape shortcuts ignore it.
      if (event.key !== 'Escape' || !commentMode || event.defaultPrevented) return
      event.preventDefault()
      leaveComments()
    }}>
      <header className={css.toolbar}>
        <SegmentedTabs size="sm" label={t('viewLabel')} value={mode} onChange={(value) => { setMode(value); setCommenting(false) }} className={css.modes} items={[
          { value: 'preview', label: <span className={css.tabLabel}>{t('preview')}</span>, id: `${id}-preview`, panelId: `${id}-body` },
          { value: 'code', label: <span className={css.tabLabel}>{t('code')}</span>, id: `${id}-code`, panelId: `${id}-body` },
        ]} />
        <VersionMenu history={history} version={version} head={head} disabled={editing} onPick={setPicked} onRestore={restore} t={t} />
        <div className={css.toolbarEnd}>
          <CommentButton active={commentMode} open={open.length} onToggle={toggleComments} t={t} />
          <MoreMenu onReload={() => { setReloads(count => count + 1) }} onDownload={download} onPopOut={popOut} t={t} />
        </div>
      </header>
      {restore !== undefined && (
        <div className={css.linkAsk} role="status">
          <span className={css.linkText}>{t('olderVersion', { version })}</span>
          <Button size="sm" variant="outline" onClick={restore}>{t('restore')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setPicked(undefined) }}>{t('showLatest')}</Button>
        </div>
      )}
      {notice !== null && (
        <div className={css.linkAsk} role="alert">
          <span className={css.linkText}>{notice}</span>
          <Button size="sm" variant="ghost" onClick={() => { setNotice(null) }}>{t('dismiss')}</Button>
        </div>
      )}
      {link !== null && (
        <div className={css.linkAsk} role="alertdialog" aria-label={t('openLink')}>
          <span className={css.linkText}>{t('openLinkAsk', { url: link })}</span>
          <Button size="sm" variant="primary" onClick={() => { data.openLink(link); setLink(null) }}>{t('openLink')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setLink(null) }}>{t('dismiss')}</Button>
        </div>
      )}
      {ask !== undefined && (
        <div className={css.linkAsk} role="alertdialog" aria-label={t('askTitle')}>
          <span className={css.askText}>{t('askBody', { prompt: ask.prompt })}</span>
          <Button size="sm" variant="primary" onClick={() => { answerAsk('once') }}>{t('askAllow')}</Button>
          <Button size="sm" variant="toolbar" onClick={() => { answerAsk('always') }}>{t('askAlways')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { answerAsk(false) }}>{t('askDeny')}</Button>
        </div>
      )}
      <div className={css.main}>
        <div id={`${id}-body`} role="tabpanel" className={css.body} data-commenting={commenting || undefined}>
          {mode === 'code'
            ? (
              <CodePanel key={version} version={version} files={files} history={history} t={t} onEditing={onEditing}
                load={async other => new Map((await data.snapshot(id, other)).files.map(file => [file.path, file.text]))}
                save={latest ? async (path, text) => { await data.publish(id, version, { files: [{ path, content: text }], note: t('editedNote', { path }) }) } : undefined} />
            )
            : boardView === 'canvas'
              ? (
                <div id={`${id}-boards-canvas-panel`} role="tabpanel" aria-labelledby={`${id}-boards-canvas`} className={css.boardPanel}>
                  <BoardCanvas boards={boards} heights={new Map([...heights].map(([board, height]) => [board, height.shown]))}
                    renderBoard={(board, inert) => renderBoard(board, inert, true)} onMove={move} controls={switchView} t={t} />
                </div>
              )
              : (
                <div id={`${id}-boards-fill-panel`} role="tabpanel" aria-labelledby={`${id}-boards-fill`} className={css.boardPanel}>
                  <div className={css.single}>{filled !== undefined && renderBoard(filled, false, false)}</div>
                  <div className={css.canvasControls} role="toolbar" aria-label={t('canvasControls')}>
                    {switchView}
                    {boards.length > 1 && (
                      <select className={css.boardPick} aria-label={t('boardPick')} value={filled?.id}
                        onChange={(event) => { setFillBoard(event.target.value) }}>
                        {boards.map(board => <option key={board.id} value={board.id}>{t('boardLabel', { name: board.name, width: board.width })}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              )}
        </div>
        {showComments && (
          <CommentList comments={comments} boards={boards} focused={focused} onResolve={resolve} t={t}
            onSend={discuss === undefined ? undefined : () => { discuss(t('discussComments', { count: open.length, title, id })) }} />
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
            onChange={(event) => { setDraft({ ...draft, text: event.target.value }) }} />
          <Button size="sm" variant="primary" type="submit" disabled={draft.text.trim() === ''}>{t('commentPost')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setDraft(null) }}>{t('cancel')}</Button>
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
        <span className={css.meta}>{t('versionShort', { version })} · {authorLabel(author, t)}</span>
      </footer>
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

/**
 * Boards at their effective positions.
 * @param boards - the loaded version's boards.
 * @param layout - the positions the user moved boards to.
 * @returns the boards, each moved to the user's position when it has one.
 */
function placeBoards(boards: readonly ArtifactBoard[], layout: readonly ArtifactBoardPosition[]): readonly ArtifactBoard[] {
  return boards.map((board) => {
    const position = layout.find(entry => entry.board === board.id)
    return position === undefined ? board : { ...board, x: position.x, y: position.y }
  })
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
