/** One html or svg board in its sandboxed, offline frame. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { PropsLocale, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BuildBoardHandle } from './build/session.ts'
import type { FrameBuildInit } from './frame/build.ts'
import type { FrameAccess, FrameDiagnostic, FrameHub, FrameInput, FrameLink } from './frame/bridge.ts'
import { buildFrameDocument } from './frame/document.ts'
import { SUPPORTED_IMPORTS } from './frame/libraries.ts'
import type { FrameTheme } from './frame/runtime.ts'
import { prepareFrameSources, unresolvedSpecifier, type FrameSources, type SourceProblem } from './frame/sources.ts'
import type { FrameViewport } from './frame/viewport.ts'
import type { NS } from './locales.ts'
import type { PageSize } from './page-height.ts'
import { ViewStatus } from './ViewStatus.tsx'
import css from './ArtifactView.module.css'

/** Wait after the frame's first load for its document to ask for the port before treating it as navigated. */
const HELLO_TIMEOUT_MS = 1000

/** Owner callbacks of a frame the user works with. */
export interface InteractiveFrameAccess {
  readonly mode: 'interactive'
  /** Replace this board's problems; called with an empty list when the frame is rebuilt. */
  readonly onDiagnostics: (board: string, diagnostics: readonly FrameDiagnostic[]) => void
  readonly onOpenLink: (url: string) => void
  /** A model request the page made; rejects when the user refuses it. */
  readonly onAsk: (prompt: string) => Promise<string>
  /** The board's frame link once connected, and undefined when it closes. */
  readonly onLink: (board: string, link: FrameLink | undefined) => void
  /**
   * The page's content and viewport height after each change it reports, and undefined when its channel closes, after
   * which a new frame of the board reports from its set height again.
   * @param board - board id.
   * @param base - the board's set height.
   * @param size - the report, or undefined once the channel closed.
   */
  readonly onPageSize: (board: string, base: number, size: PageSize | undefined) => void
  /**
   * Input the page forwarded to the canvas; a wheel event's pointer is converted from the frame's CSS pixels to this
   * window's client coordinates, whatever the canvas scale.
   * @param board - board id.
   * @param input - the validated input.
   */
  readonly onInput: (board: string, input: FrameInput) => void
  /**
   * The document shows its page: it loaded, a held page's hold ended, it painted, and it took the place of the
   * document shown before it (see {@link ArtifactFrameProps.defer}); called once per document.
   */
  readonly onLoaded?: ((board: string) => void) | undefined
}

/**
 * The build a published page takes part in (see `frame/build.ts`): `scan` answers the owner's scans and changes nothing
 * else; `page` replays the page, which stays hidden until the handle's session first reveals units and reports its
 * units to that handle.
 */
export type ArtifactFrameBuild =
  | ({ readonly mode: 'scan' } & Pick<FrameBuildInit, 'unitLimit' | 'minSize'>)
  | ({ readonly mode: 'page'; readonly handle: BuildBoardHandle } & Pick<FrameBuildInit, 'unitLimit' | 'minSize'>)

/**
 * Callbacks of a preview frame. Its channel is read-only (see {@link FrameAccess}): nothing it does reaches the Host
 * or the user, and it is never focusable.
 */
export interface ReadOnlyFrameAccess {
  readonly mode: 'read-only'
  /** The document finished its first load. */
  readonly onLoaded: () => void
  /** The page navigated itself or never asked for its channel, so the frame was removed. */
  readonly onStopped: () => void
}

/** Inputs of one board frame. */
export interface ArtifactFrameProps extends PropsLocale<typeof NS> {
  readonly artifact: string
  readonly board: ArtifactBoard & { readonly kind: 'html' | 'svg' }
  readonly files: ReadonlyMap<string, string>
  /** Channels and page storage; a new frame starts from the storage the hub keeps for the artifact. */
  readonly hub: FrameHub
  /** What the frame may reach; its mode must stay the same for the frame's life. */
  readonly access: InteractiveFrameAccess | ReadOnlyFrameAccess
  /** Whether pointer input should pass through to the canvas, for example while it pans. */
  readonly inert: boolean
  /** Resolved application theme, which the frame follows without reloading. */
  readonly theme: FrameTheme
  /**
   * Size the page's viewport-relative lengths, `innerWidth`, `innerHeight`, and visual viewport report: `board` the
   * board's set width and height however tall the frame grows, `frame` the frame's own size. A change reaches the page
   * without reloading it.
   */
  readonly viewport: 'board' | 'frame'
  /**
   * The page's build; absent for a page that takes no part in one. A change of mode or handle rebuilds the document,
   * so the owner keeps it for the version's life.
   */
  readonly build?: ArtifactFrameBuild | undefined
  /**
   * While true, a new document of an interactive frame does not take the place of the document on screen before it,
   * which stays over it, and does not count as shown (see {@link InteractiveFrameAccess.onLoaded}); a new document with
   * none before it, as in a frame mounted again, is on screen as it loads, since nothing else could show the board.
   * Once false, a new document takes over as soon as it is ready. A document already shown stays shown.
   */
  readonly defer?: boolean | undefined
}

/** Channel state of the frame built for one document. */
interface FrameConnection {
  loads: number
  /** Problems the page reported through its channel. */
  problems: readonly FrameDiagnostic[]
  link?: FrameLink | undefined
  stopped: boolean
  timer?: ReturnType<typeof setTimeout> | undefined
  /** Whether the page shows: a held page once its build first revealed units or ended, any other page at once. */
  released: boolean
  /** Whether the wait for the document's first paint started. */
  painting: boolean
  /** Cancels the display frame the paint wait waits for. */
  cancelPaint?: (() => void) | undefined
  /** Start the paint wait once the document loaded and shows. */
  paint?: (() => void) | undefined
}

/** One document built for a frame. */
interface FrameDocument {
  readonly nonce: string
  readonly url: string
  readonly missing: readonly string[]
}

/**
 * The documents of an interactive frame: the newest, whether it painted its page and whether it took over, and the
 * document on screen before it, kept over it until it takes over.
 */
interface FrameDocuments {
  readonly current: FrameDocument
  readonly painted: boolean
  readonly shown: boolean
  readonly outgoing: FrameDocument | undefined
}

/** Files, sources, and build of a document whose sources are ready. */
interface ReadyDocument {
  readonly files: ReadonlyMap<string, string>
  readonly sources: PreparedSources
  readonly build: ArtifactFrameBuild | undefined
}

/**
 * Sources of a board whose library, font, or compiler chunk failed to load: the files as written, without libraries or
 * fonts.
 */
interface FailedSources {
  readonly failed: string
}

/** A board's prepared files, or the reason they could not be prepared. */
type PreparedSources = FrameSources | FailedSources

/**
 * Describe a problem found while preparing a board's files.
 * @param problem - the problem.
 * @param t - artifact copy.
 * @returns the diagnostic the view shows and reports.
 */
function sourceDiagnostic(problem: SourceProblem, t: TranslateNS<typeof NS>): FrameDiagnostic {
  switch (problem.kind) {
    case 'syntax':
      return { level: 'error', source: problem.path, message: t('compileError', { path: problem.path, line: problem.line, column: problem.column, message: problem.message }) }
    case 'unsupported':
      return { level: 'error', source: problem.path, message: t('unsupportedImport', { specifier: problem.specifier, path: problem.path, supported: SUPPORTED_IMPORTS.join(', ') }) }
  }
}

/**
 * The window of a frame whose own document sent the hello carrying the frame's nonce.
 * @param frame - the frame element, or null before it mounts.
 * @param event - a message the parent window received.
 * @param nonce - the frame's nonce.
 * @returns the frame's window, or undefined when the message is anything else.
 */
export function helloSource(frame: HTMLIFrameElement | null, event: MessageEvent, nonce: string): Window | undefined {
  const target = frame?.contentWindow
  if (target === null || target === undefined || event.source !== target) return undefined
  const data: unknown = event.data
  const hello = typeof data === 'object' && data !== null && 'type' in data && data.type === 'dsh-artifact-hello'
    && 'nonce' in data && data.nonce === nonce
  return hello ? target : undefined
}

/**
 * Prepare the board's files, which loads the import lexer for module scripts, the JSX compiler, and the libraries and
 * fonts the board uses, then show the board's frame. A board without module scripts that names no library and no font
 * renders its frame at once; a chunk that fails to load leaves the files as written and reports the failure. A read-only
 * frame shows nothing while its files are prepared; an interactive frame shows a loading notice while its first files
 * are prepared, and keeps showing its document, with the files and build it was built from, while later files are.
 * @param props - board, version files, the frame hub, access, and copy.
 * @returns a loading notice, the frame, the navigation notice, or nothing.
 */
export function ArtifactFrame(props: ArtifactFrameProps) {
  const { board, files, t, build } = props
  const kept = useRef<ReadyDocument | undefined>(undefined)
  const prepared = useMemo(() => {
    const sources = prepareFrameSources({ kind: board.kind, entry: board.entry, files })
    // A chunk can fail before the effect below runs, or for a render React discards; turning the failure into a value
    // here keeps it from surfacing as an unhandled rejection.
    if (!(sources instanceof Promise)) return sources
    return sources.then(
      (ready): PreparedSources => ready,
      (error: unknown): FailedSources => ({ failed: error instanceof Error ? error.message : String(error) }),
    )
  }, [board.kind, board.entry, files])
  const [settled, setSettled] = useState<{ readonly from: Promise<PreparedSources>; readonly sources: PreparedSources }>()
  useEffect(() => {
    if (!(prepared instanceof Promise)) return
    let current = true
    void prepared.then((sources) => { if (current) setSettled({ from: prepared, sources }) })
    return () => { current = false }
  }, [prepared])
  const sources = prepared instanceof Promise ? settled?.from === prepared ? settled.sources : undefined : prepared
  if (props.access.mode === 'read-only') return sources === undefined ? null : <PreparedFrame {...props} sources={sources} />
  if (sources !== undefined) kept.current = { files, sources, build }
  const ready = kept.current
  if (ready === undefined) return <ViewStatus state="loading" t={t} />
  return <PreparedFrame {...props} files={ready.files} sources={ready.sources} build={ready.build} />
}

/**
 * Build the board's document, load it in an iframe that may only run scripts and raise form events, and connect its
 * channel when the document asks for it with its nonce. A document the frame navigated to cannot know the nonce, so it
 * never gets the channel; a second load, or a first load without that request, means the page navigated itself,
 * possibly to send data out, so the frame is removed and a notice replaces it until the artifact is reloaded. A
 * read-only frame reports its first load and its removal to its owner and renders nothing once removed.
 *
 * The application theme reaches the page two ways: the frame element's `color-scheme`, which the page sees as
 * `prefers-color-scheme`, and `data-theme` on the page's root element, built into the document and updated over the
 * channel. A theme change updates both without reloading the page. The board viewport follows the same path: built
 * into the document and updated over the channel when the viewport choice or the board's size changes.
 *
 * The browser's resolution error for a bare import that preparing the files already reported as unsupported is
 * dropped, so the problem is listed once.
 *
 * An interactive frame never shows a blank board between two documents: a new document, such as the next version's,
 * loads under the one on screen so far, which stays over it until the new one is ready, that is, loaded, released from
 * its hold if its page is held for a build (see `frame/build.ts`), and painted, and until `defer` is false; the
 * earlier document then goes. A frame mounted again, as when the canvas returns from filling the panel, has no earlier
 * document, so its first document is on screen as it loads; the build's handle releases a held page as soon as it
 * attaches when the board's build settled or ended (see `BuildBoardHandle.attach`).
 */
function PreparedFrame(props: ArtifactFrameProps & { readonly sources: PreparedSources }) {
  const { artifact, board, files, hub, access, inert, theme, viewport, t, sources, build, defer = false } = props
  const { mode } = access
  const [navigated, setNavigated] = useState(false)
  const frame = useRef<HTMLIFrameElement | null>(null)
  // A document is built with the theme of its build; a change afterwards reaches it over the channel, not by a rebuild.
  const shownTheme = useRef(theme)
  shownTheme.current = theme
  const pageViewport = (): FrameViewport | null => viewport === 'board' ? { width: board.width, height: board.height } : null
  const shownViewport = useRef(pageViewport)
  shownViewport.current = pageViewport
  const built = useMemo(() => {
    const nonce = randomUUID()
    const ready = 'failed' in sources ? { files, libraries: undefined, fonts: undefined } : sources
    const document = buildFrameDocument({
      kind: board.kind, entry: board.entry, files: ready.files, libraries: ready.libraries, fonts: ready.fonts,
      storage: hub.storage(artifact), nonce,
      theme: shownTheme.current, viewport: shownViewport.current(),
      ...build === undefined ? {} : { build: { mode: build.mode, unitLimit: build.unitLimit, minSize: build.minSize, hold: build.mode === 'page' } },
    })
    return { nonce, url: URL.createObjectURL(new Blob([document.html], { type: 'text/html' })), missing: document.missing }
  }, [artifact, board.kind, board.entry, files, hub, sources, build?.mode, build?.mode === 'page' ? build.handle : undefined])
  const handle = build?.mode === 'page' ? build.handle : undefined
  const [documents, setDocuments] = useState<FrameDocuments>({ current: built, painted: false, shown: false, outgoing: undefined })
  let shownDocuments = documents
  if (documents.current !== built) {
    // The document on screen so far stays over the new one: the one that took over, or one that painted its page with
    // nothing over it while deferred; an earlier one still on screen keeps its place.
    const onScreen = documents.shown || (documents.painted && documents.outgoing === undefined)
    shownDocuments = {
      current: built, painted: false, shown: false,
      outgoing: mode === 'interactive' && onScreen ? documents.current : documents.outgoing,
    }
    setDocuments(shownDocuments)
  }
  // Callbacks change identity with their owner's renders; the channel reads the newest through this ref.
  const latest = useRef(access)
  latest.current = access
  // The mode stays fixed for the frame's life, so the newest access of an interactive frame is interactive.
  const owner = (): InteractiveFrameAccess => latest.current as InteractiveFrameAccess
  // Problems found while preparing and building the document, ahead of those the page reports.
  const found = useMemo(() => [
    ...'failed' in sources
      ? [{ level: 'error' as const, message: t('librariesFailed', { reason: sources.failed }) }]
      : sources.problems.map(problem => sourceDiagnostic(problem, t)),
    ...built.missing.length === 0 ? [] : [{ level: 'warning' as const, message: t('missingFiles', { paths: built.missing.join(', ') }) }],
  ], [built, sources, t])
  const sourceProblems = useRef(found)
  sourceProblems.current = found
  // The browser's own error for an import already reported as unsupported repeats that problem.
  const unsupported = useMemo(() => new Set('failed' in sources
    ? []
    : sources.problems.flatMap(problem => problem.kind === 'unsupported' ? [problem.specifier] : [])), [sources])
  const reportedImports = useRef(unsupported)
  reportedImports.current = unsupported
  const report = (problems: readonly FrameDiagnostic[]): void => {
    if (latest.current.mode === 'interactive') latest.current.onDiagnostics(board.id, [...sourceProblems.current, ...problems])
  }
  const announce = (link: FrameLink | undefined): void => {
    if (latest.current.mode !== 'interactive') return
    latest.current.onLink(board.id, link)
    if (link === undefined) latest.current.onPageSize(board.id, board.height, undefined)
  }
  const connection = useRef<FrameConnection>({ loads: 0, problems: [], stopped: false, released: true, painting: false })

  // The frame's document asks for its channel as soon as it parses, which can happen before React runs passive effects,
  // and no later request follows. A layout effect runs in the commit that inserts the frame, before the browser can
  // deliver any message from it, so the listener and the connection state exist before the first request and load.
  useLayoutEffect(() => {
    const current: FrameConnection = { loads: 0, problems: [], stopped: false, released: handle === undefined, painting: false }
    connection.current = current
    // Once loaded and released, two display frames let the page paint before it may replace the document shown so far.
    const paint = (): void => {
      if (current.loads === 0 || !current.released || current.painting) return
      current.painting = true
      const next = (then: () => void): void => {
        const id = requestAnimationFrame(then)
        current.cancelPaint = () => { cancelAnimationFrame(id) }
      }
      next(() => {
        next(() => {
          current.cancelPaint = undefined
          setDocuments(shown => ({ ...shown, painted: true }))
        })
      })
    }
    const release = (): void => {
      current.released = true
      paint()
    }
    const onMessage = (event: MessageEvent): void => {
      if (current.link !== undefined || current.stopped) return
      const target = helloSource(frame.current, event, built.nonce)
      if (target === undefined) return
      clearTimeout(current.timer)
      const channel: FrameAccess = mode === 'read-only' ? { mode } : {
        mode,
        handlers: {
          onDiagnostic: (diagnostic) => {
            const specifier = unresolvedSpecifier(diagnostic.message)
            if (specifier !== undefined && reportedImports.current.has(specifier)) return
            current.problems = [...current.problems, diagnostic]
            report(current.problems)
          },
          onOpenLink: (url) => { owner().onOpenLink(url) },
          onAsk: async prompt => await owner().onAsk(prompt),
          onPageSize: (size) => { owner().onPageSize(board.id, board.height, size) },
          onInput: (input) => {
            const element = frame.current
            if (input.kind !== 'wheel' || element === null) { owner().onInput(board.id, input); return }
            const rect = element.getBoundingClientRect()
            // The canvas scales the frame with a transform; the drawn width over the layout width is that scale.
            const scale = element.offsetWidth === 0 ? 1 : rect.width / element.offsetWidth
            owner().onInput(board.id, { ...input, clientX: rect.left + input.clientX * scale, clientY: rect.top + input.clientY * scale })
          },
        },
      }
      const link = handle === undefined
        ? hub.connect(artifact, target, built.nonce, channel)
        : hub.connect(artifact, target, built.nonce, channel, handle)
      current.link = link
      // A held page shows once its build first reveals units or ends.
      handle?.attach({
        ...link,
        reveal: (units) => { link.reveal(units); release() },
        endBuild: () => { link.endBuild(); release() },
      })
      // The theme and the viewport may have changed between the build and the connection.
      current.link.theme(shownTheme.current)
      current.link.viewport(shownViewport.current())
      announce(current.link)
    }
    window.addEventListener('message', onMessage)
    current.paint = paint
    return () => {
      window.removeEventListener('message', onMessage)
      clearTimeout(current.timer)
      current.cancelPaint?.()
      URL.revokeObjectURL(built.url)
      if (current.link !== undefined) {
        current.link.disconnect()
        handle?.attach(undefined)
        announce(undefined)
      }
    }
  }, [artifact, board.id, built, hub, mode, handle])
  useEffect(() => { connection.current.link?.theme(theme) }, [theme])
  useEffect(() => { connection.current.link?.viewport(shownViewport.current()) }, [viewport, board.width, board.height])
  // The page can report problems before this effect runs; they stay after the document's own problems.
  useEffect(() => { report(connection.current.problems) }, [board.id, found])
  // A painted document takes the place of the one shown before it once nothing defers it.
  const { painted, shown } = shownDocuments
  useLayoutEffect(() => {
    if (!painted || shown || defer) return
    setDocuments(current => ({ ...current, shown: true, outgoing: undefined }))
    if (latest.current.mode === 'interactive') latest.current.onLoaded?.(board.id)
  }, [built, painted, shown, defer])

  if (navigated) return mode === 'read-only' ? null : <div className={css.frameStopped} role="alert">{t('navigated')}</div>
  const stop = (current: FrameConnection): void => {
    current.stopped = true
    clearTimeout(current.timer)
    if (current.link !== undefined) {
      current.link.disconnect()
      current.link = undefined
      handle?.attach(undefined)
      announce(undefined)
    }
    // A removed page no longer takes part in its replay.
    handle?.onMalformed()
    setNavigated(true)
    if (latest.current.mode === 'read-only') latest.current.onStopped()
  }
  const { outgoing } = shownDocuments
  return (
    <>
      {/* The earlier document comes first, so adding the new one after it never moves, and so reloads, its frame. */}
      {outgoing !== undefined && (
        <iframe key={outgoing.url} className={css.frameOutgoing} src={outgoing.url} sandbox="allow-scripts allow-forms" allow=""
          referrerPolicy="no-referrer" name="dsh-artifact" tabIndex={-1} aria-hidden="true"
          style={{ colorScheme: theme }} data-outgoing="" />
      )}
      <iframe
        key={built.url}
        ref={frame}
        className={css.frame}
        src={built.url}
        // Without allow-forms the browser drops a submission before its submit event, so page handlers never run; the
        // frame policy's form-action 'none' still stops every submission a handler does not cancel.
        sandbox="allow-scripts allow-forms"
        allow=""
        referrerPolicy="no-referrer"
        title={board.name}
        // The desktop application recognizes artifact frames by this name and cancels their navigations to the network.
        name="dsh-artifact"
        style={{ pointerEvents: inert ? 'none' : undefined, colorScheme: theme }}
        tabIndex={mode === 'read-only' ? -1 : undefined}
        data-artifact-board={board.id}
        data-read-only={mode === 'read-only' || undefined}
        // React attaches this listener before the frame is inserted, so the first load is never missed.
        onLoad={() => {
          const current = connection.current
          current.loads += 1
          if (current.loads > 1) { stop(current); return }
          if (latest.current.mode === 'read-only') latest.current.onLoaded()
          current.paint?.()
          // The runtime asks for the port while the document parses, so the request normally arrives before this load.
          // A request arriving later clears this timer.
          if (current.link === undefined) current.timer = setTimeout(() => { stop(current) }, HELLO_TIMEOUT_MS)
        }}
      />
    </>
  )
}
