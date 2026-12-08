/** One draft board: a page still being written, shown in a sandboxed frame that runs none of the page's scripts. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { helloSource } from './ArtifactFrame.tsx'
import type { BuildBoardHandle } from './build/session.ts'
import type { DraftBoard } from './build/draft.ts'
import type { FrameBuildInit } from './frame/build.ts'
import type { FrameHub, FrameLink } from './frame/bridge.ts'
import { buildDraftDocument } from './frame/document.ts'
import { fontsOfFiles, fontStylesheet, loadFrameFonts, type FrameFontName } from './frame/fonts.ts'
import { FRAME_LIBRARIES, libraryOfScript, type FrameLibraryName } from './frame/libraries.ts'
import type { FrameTheme } from './frame/runtime.ts'
import type { PageSize } from './page-height.ts'
import css from './ArtifactView.module.css'

/** Inputs of one draft board. */
export interface DraftFrameProps {
  /** Key the frame's channel is grouped under, such as the call id; draft frames keep no page storage. */
  readonly artifact: string
  readonly board: DraftBoard
  /** Files written so far, with the edited version's files under them; stylesheets the page links come from here. */
  readonly files: ReadonlyMap<string, string>
  readonly hub: FrameHub
  /** The board's part in the build session, which receives the frame's units. */
  readonly handle: BuildBoardHandle
  readonly theme: FrameTheme
  /** Shortest time between two updates of the page, in milliseconds. */
  readonly interval: number
  /** Unit limit and minimum unit size of the frame's build. */
  readonly build: Pick<FrameBuildInit, 'unitLimit' | 'minSize'>
  /** The page's content height and the viewport height it was measured at, after each change it reports. */
  readonly onPageSize?: ((size: PageSize) => void) | undefined
}

/** Bundled classic scripts a page names by `src`, by library. */
function namedLibraries(html: string): FrameLibraryName[] {
  const names = new Set<FrameLibraryName>()
  for (const [src] of html.matchAll(/(?<=<script\b[^>]*\bsrc\s*=\s*["']?)[^"'\s>]+/giu)) {
    const name = libraryOfScript(src)
    if (name !== undefined) names.add(name)
  }
  return [...names]
}

/**
 * Show a page that is still being written. The frame loads once, from an empty document with the frame runtime; the
 * page's text then reaches it over the channel at most once per `interval`, and its runtime merges each update into
 * the page without reloading (see `frame/build.ts`). The page's linked stylesheets, the bundled fonts its files name,
 * and the bundled style libraries it names by script, such as Tailwind, apply as they would on the published board;
 * its own scripts never run. The board viewport is the board's set size and the frame follows the application theme
 * over the channel. The frame takes no pointer input, so the canvas under it keeps panning and zooming. The page's
 * content heights reach `onPageSize`, so its board can grow with it.
 * @param props - board, files, hub, build handle, theme, update interval, build limits, and the size handler.
 * @returns the frame.
 */
export function DraftFrame({ artifact, board, files, hub, handle, theme, interval, build, onPageSize }: DraftFrameProps) {
  const frame = useRef<HTMLIFrameElement | null>(null)
  const shownTheme = useRef(theme)
  shownTheme.current = theme
  const limits = useRef(build)
  const sizes = useRef(onPageSize)
  sizes.current = onPageSize
  const built = useMemo(() => {
    const nonce = randomUUID()
    const html = buildDraftDocument({
      entry: board.entry, nonce, scriptNonce: randomUUID(), theme: shownTheme.current,
      viewport: { width: board.width, height: board.height }, build: limits.current,
    })
    return { nonce, url: URL.createObjectURL(new Blob([html], { type: 'text/html' })) }
  }, [board.id, board.entry, board.width, board.height])
  const [link, setLink] = useState<FrameLink | undefined>(undefined)

  useLayoutEffect(() => {
    let connected: FrameLink | undefined
    const onMessage = (event: MessageEvent): void => {
      if (connected !== undefined) return
      const target = helloSource(frame.current, event, built.nonce)
      if (target === undefined) return
      connected = hub.connect(artifact, target, built.nonce, { mode: 'read-only' }, { ...handle, onPageSize: (size) => { sizes.current?.(size) } })
      connected.theme(shownTheme.current)
      handle.attach(connected)
      setLink(connected)
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      URL.revokeObjectURL(built.url)
      if (connected !== undefined) {
        connected.disconnect()
        handle.attach(undefined)
      }
      setLink(undefined)
    }
  }, [artifact, built, hub, handle])
  useEffect(() => { link?.theme(theme) }, [link, theme])

  const fontNames = useMemo(() => fontsOfFiles(files).join(' '), [files])
  const [fonts, setFonts] = useState('')
  useEffect(() => {
    if (fontNames === '') return undefined
    let current = true
    loadFrameFonts(fontNames.split(' ') as FrameFontName[]).then(
      (styles) => { if (current) setFonts(fontStylesheet(styles)) },
      (_error: unknown) => {
        // A draft shows the page's fallback faces; the published board reports a font that does not load.
      },
    )
    return () => { current = false }
  }, [fontNames])
  const libraryNames = namedLibraries(board.text).join(' ')
  const [scripts, setScripts] = useState<Readonly<Record<string, string>>>({})
  useEffect(() => {
    if (libraryNames === '') return undefined
    let current = true
    Promise.all((libraryNames.split(' ') as FrameLibraryName[]).map(async name => await FRAME_LIBRARIES[name].load())).then(
      (bundles) => { if (current) setScripts(Object.assign({}, ...bundles.map(bundle => bundle.scripts)) as Record<string, string>) },
      (_error: unknown) => {
        // A draft without its style library shows the page unstyled; the published board reports the failure.
      },
    )
    return () => { current = false }
  }, [libraryNames])

  const styles = useMemo(() => Object.fromEntries([...files].filter(([path]) => /\.css$/iu.test(path))), [files])
  const sentAt = useRef(Number.NEGATIVE_INFINITY)
  const latest = useRef({ html: board.text, styles, fonts, scripts })
  latest.current = { html: board.text, styles, fonts, scripts }
  useEffect(() => {
    if (link === undefined) return undefined
    const send = (): void => {
      sentAt.current = performance.now()
      link.draft(latest.current)
    }
    const wait = sentAt.current + interval - performance.now()
    if (wait <= 0) { send(); return undefined }
    const timer = setTimeout(send, wait)
    return () => { clearTimeout(timer) }
  }, [link, board.text, styles, fonts, scripts, interval])

  return (
    <iframe
      key={built.url}
      ref={frame}
      className={css.frame}
      src={built.url}
      sandbox="allow-scripts allow-forms"
      allow=""
      referrerPolicy="no-referrer"
      title={board.name}
      name="dsh-artifact"
      tabIndex={-1}
      style={{ pointerEvents: 'none', colorScheme: theme }}
      data-artifact-board={board.id}
      data-draft=""
    />
  )
}
