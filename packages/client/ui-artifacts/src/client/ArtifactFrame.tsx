/** One html or svg board in its sandboxed, offline frame. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArtifactBoard } from '@deepseek-ai/dsh-artifacts/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { FrameAccess, FrameDiagnostic, FrameHub, FrameLink } from './frame/bridge.ts'
import { buildFrameDocument } from './frame/document.ts'
import type { NS } from './locales.ts'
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
}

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
}

/** Channel state of the frame built for one document. */
interface FrameConnection {
  loads: number
  problems: readonly FrameDiagnostic[]
  link?: FrameLink | undefined
  stopped: boolean
  timer?: ReturnType<typeof setTimeout> | undefined
}

function isHello(data: unknown, nonce: string): boolean {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === 'dsh-artifact-hello'
    && 'nonce' in data && data.nonce === nonce
}

/**
 * Build the board's document, load it in an iframe that may only run scripts and raise form events, and connect its
 * channel when the document asks for it with its nonce. A document the frame navigated to cannot know the nonce, so it
 * never gets the channel; a second load, or a first load without that request, means the page navigated itself,
 * possibly to send data out, so the frame is removed and a notice replaces it until the artifact is reloaded. A
 * read-only frame reports its first load and its removal to its owner and renders nothing once removed.
 * @param props - board, version files, the frame hub, access, and copy.
 * @returns the frame, the navigation notice, or nothing.
 */
export function ArtifactFrame(props: ArtifactFrameProps) {
  const { artifact, board, files, hub, access, inert, t } = props
  const { mode } = access
  const [navigated, setNavigated] = useState(false)
  const frame = useRef<HTMLIFrameElement | null>(null)
  const built = useMemo(() => {
    const nonce = randomUUID()
    const document = buildFrameDocument({ kind: board.kind, entry: board.entry, files, storage: hub.storage(artifact), nonce })
    return { nonce, url: URL.createObjectURL(new Blob([document.html], { type: 'text/html' })), missing: document.missing }
  }, [artifact, board.kind, board.entry, files, hub])
  // Callbacks change identity with their owner's renders; the channel reads the newest through this ref.
  const latest = useRef(access)
  latest.current = access
  // The mode stays fixed for the frame's life, so the newest access of an interactive frame is interactive.
  const owner = (): InteractiveFrameAccess => latest.current as InteractiveFrameAccess
  const report = (problems: readonly FrameDiagnostic[]): void => {
    if (latest.current.mode === 'interactive') latest.current.onDiagnostics(board.id, problems)
  }
  const announce = (link: FrameLink | undefined): void => {
    if (latest.current.mode === 'interactive') latest.current.onLink(board.id, link)
  }
  const connection = useRef<FrameConnection>({ loads: 0, problems: [], stopped: false })

  useEffect(() => {
    const current: FrameConnection = { loads: 0, problems: [], stopped: false }
    connection.current = current
    const onMessage = (event: MessageEvent): void => {
      const target = frame.current?.contentWindow
      if (current.link !== undefined || current.stopped || target === null || target === undefined || event.source !== target) return
      if (!isHello(event.data, built.nonce)) return
      clearTimeout(current.timer)
      const channel: FrameAccess = mode === 'read-only' ? { mode } : {
        mode,
        handlers: {
          onDiagnostic: (diagnostic) => {
            current.problems = [...current.problems, diagnostic]
            report(current.problems)
          },
          onOpenLink: (url) => { owner().onOpenLink(url) },
          onAsk: async prompt => await owner().onAsk(prompt),
        },
      }
      current.link = hub.connect(artifact, target, built.nonce, channel)
      announce(current.link)
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      clearTimeout(current.timer)
      URL.revokeObjectURL(built.url)
      if (current.link !== undefined) {
        current.link.disconnect()
        announce(undefined)
      }
    }
  }, [artifact, board.id, built, hub, mode])
  useEffect(() => {
    const missing = built.missing.length === 0 ? [] : [{ level: 'warning' as const, message: t('missingFiles', { paths: built.missing.join(', ') }) }]
    connection.current.problems = missing
    report(missing)
  }, [board.id, built, t])

  if (navigated) return mode === 'read-only' ? null : <div className={css.frameStopped} role="alert">{t('navigated')}</div>
  const stop = (current: FrameConnection): void => {
    current.stopped = true
    clearTimeout(current.timer)
    if (current.link !== undefined) {
      current.link.disconnect()
      current.link = undefined
      announce(undefined)
    }
    setNavigated(true)
    if (latest.current.mode === 'read-only') latest.current.onStopped()
  }
  return (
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
      style={{ pointerEvents: inert ? 'none' : undefined }}
      tabIndex={mode === 'read-only' ? -1 : undefined}
      data-artifact-board={board.id}
      data-read-only={mode === 'read-only' || undefined}
      // React attaches this listener before the frame is inserted, so the first load is never missed.
      onLoad={() => {
        const current = connection.current
        current.loads += 1
        if (current.loads > 1) { stop(current); return }
        if (latest.current.mode === 'read-only') latest.current.onLoaded()
        // The runtime asks for the port while the document parses, so the request normally arrives before this load.
        // A request arriving later clears this timer.
        if (current.link === undefined) current.timer = setTimeout(() => { stop(current) }, HELLO_TIMEOUT_MS)
      }}
    />
  )
}
