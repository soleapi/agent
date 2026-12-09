/**
 * Parent side of the artifact frame channel. Each frame gets its own `MessageChannel`; the parent listens only on its
 * end, never on window messages, so a frame can reach the parent through no other path. Every message from a frame is
 * untrusted and validated here. Page storage writes are forwarded to the Host and echoed to the artifact's other open
 * frames as `storage-changed`; model requests go to the frame's owner, which asks the user before sending them; content
 * height reports go to the owner, which sizes the board; canvas keys, wheel events, and middle-button drags the page
 * forwards go to the owner, which moves the canvas. The owner announces application theme and board viewport changes
 * to every frame, read-only or not. A read-only frame, such as a library thumbnail, reaches neither the Host nor an
 * owner, and is never asked to forward input. A frame connected with build handlers reports its build units to them,
 * each batch validated field by field, and its content heights, and receives the page text of a draft, unit
 * placeholders and reveals, and the build's end; a frame without build handlers has its unit reports dropped. A
 * published page with a build in `scan` mode answers the owner's scans with its units, validated the same way.
 */
import type { ArtifactStorageWrite } from '@deepseek-ai/dsh-artifacts/types'
import { canvasShortcut, zoomDirection, type KeyInput, type WheelInput } from '../canvas-input.ts'
import { parseUnitBatch, type BuildUnit, type UnitBatch } from '../build/units.ts'
import type { PageSize } from '../page-height.ts'
import type { BuildParentMessage } from './build.ts'
import type { FrameTheme, ParentMessage, PortHandover } from './runtime.ts'
import type { FrameViewport } from './viewport.ts'

/** Largest batch of storage writes one message may carry. */
const MAX_WRITES = 1000
/** Longest diagnostic text kept from a frame. */
const MAX_TEXT = 2000
/** Longest model request a frame may send; the Host applies its own, usually lower, limit. */
const MAX_PROMPT = 100_000
/** Longest selector and snippet kept from an inspection. */
const MAX_SELECTOR = 500
const MAX_SNIPPET = 200
/** How long an inspection or a scan waits for the frame before giving up. */
const INSPECT_TIMEOUT_MS = 1000
/** Largest pointer or screen coordinate a forwarded event may carry, in CSS pixels. */
const MAX_COORDINATE = 1_000_000
/** Largest wheel distance a forwarded wheel event may carry, in its own unit. */
const MAX_WHEEL_DELTA = 10_000
/** Longest `key` or `code` of a forwarded key press. */
const MAX_KEY_NAME = 32

/**
 * Input a page forwarded because it did not use it:
 *
 * - `key`: a canvas shortcut pressed while the page had focus outside an editable element, with `repeat` set for the
 *   operating system's repeats of a held key; `up` arrives only for Space and the zoom keys.
 * - `wheel`: a Ctrl/⌘ wheel or pinch, or a scroll the page could not use; `clientX` and `clientY` are in the frame's CSS
 *   pixels, and the deltas are as the page received them.
 * - `pan`: a middle-button drag over the page, in screen coordinates.
 */
export type FrameInput =
  | ({ readonly kind: 'key'; readonly phase: 'down' | 'up'; readonly repeat: boolean } & KeyInput)
  | ({ readonly kind: 'wheel' } & WheelInput)
  | { readonly kind: 'pan'; readonly phase: 'start' | 'move' | 'end'; readonly screenX: number; readonly screenY: number }

/** What a frame reports about the element at a point. */
export interface FrameInspection {
  readonly selector?: string
  readonly snippet?: string
  /** The page's scroll offset, which turns the point into a page position. */
  readonly scrollX: number
  readonly scrollY: number
}

/** Owner's handle on one connected frame. */
export interface FrameLink {
  /** Close the channel. */
  readonly disconnect: () => void
  /**
   * Ask the frame about the element at a viewport point.
   * @param x - distance from the frame's left edge in its CSS pixels.
   * @param y - distance from the frame's top edge in its CSS pixels.
   * @returns the element description, or undefined when the frame does not answer in time.
   */
  readonly inspect: (x: number, y: number) => Promise<FrameInspection | undefined>
  /**
   * Tell the frame the application theme, which its runtime sets as `data-theme` on the page's root element.
   * @param theme - the resolved light or dark application theme.
   */
  readonly theme: (theme: FrameTheme) => void
  /**
   * Tell the frame the viewport size its page is laid out for, which viewport-relative lengths, `innerWidth`,
   * `innerHeight`, and the visual viewport then report however tall the frame grows.
   * @param viewport - the board's set size, or null for a page that follows its frame's own size.
   */
  readonly viewport: (viewport: FrameViewport | null) => void
  /**
   * Send a draft frame the page's text so far, which its runtime sanitizes and merges into the page (see `build.ts`).
   * @param draft - the page's text, the stylesheets it may link by path, the bundled fonts' stylesheet, and library
   *   classic scripts by name; a script name already sent is not run again.
   */
  readonly draft: (draft: Omit<Extract<BuildParentMessage, { type: 'draft' }>, 'type'>) => void
  /**
   * Show the placeholders of build units that wait for their reveal (see `build.ts`).
   * @param units - unit ids.
   */
  readonly skeleton: (units: readonly string[]) => void
  /**
   * Reveal build units; the first reveal also ends the hold of a published page being replayed.
   * @param units - unit ids, each with its wipe's duration in milliseconds, 0 for at once.
   */
  readonly reveal: (units: readonly { readonly id: string; readonly ms: number }[]) => void
  /** End the frame's build: every unit shows and no more units are reported. */
  readonly endBuild: () => void
  /**
   * Ask a published page with a build in `scan` mode for its units now.
   * @returns the validated units in document order, or undefined when the frame does not answer in time or answers
   *   with a malformed list.
   */
  readonly scan: () => Promise<readonly BuildUnit[] | undefined>
}

/** Where a frame that takes part in a build animation reports its units. */
export interface FrameBuildHandlers {
  /** A validated batch of new and changed units, and removed unit ids. */
  readonly onUnits: (batch: UnitBatch) => void
  /** The frame sent a malformed batch, which was dropped. */
  readonly onMalformed: () => void
  /**
   * The document's content height and the viewport height it was measured at, for a frame whose access drops them,
   * such as a draft; both finite and not negative.
   */
  readonly onPageSize?: ((size: PageSize) => void) | undefined
}

/** One problem a frame reported. */
export interface FrameDiagnostic {
  readonly level: 'error' | 'warning'
  readonly message: string
  readonly source?: string
  readonly line?: number
}

/** What a connected frame may cause outside itself. */
export interface FrameHandlers {
  readonly onDiagnostic: (diagnostic: FrameDiagnostic) => void
  /** An `http:` or `https:` URL the page asked to open; the owner confirms with the user before opening it. */
  readonly onOpenLink: (url: string) => void
  /** A model request the page made; the owner asks the user before sending it and rejects when refused. */
  readonly onAsk: (prompt: string) => Promise<string>
  /** The document's content height and the viewport height it was measured at, both finite and not negative. */
  readonly onPageSize: (size: PageSize) => void
  /** Input the page forwarded, validated: a canvas shortcut, coordinates and distances finite and bounded. */
  readonly onInput: (input: FrameInput) => void
}

/**
 * What a connected frame may cause outside itself:
 *
 * - `interactive`: a frame the user works with; its storage writes are saved and echoed, and its problems, link
 *   requests, model requests, content heights, and forwarded input reach the owner's handlers. The hub asks it to
 *   forward canvas input as soon as it connects.
 * - `read-only`: a preview; its storage writes are acknowledged but neither saved nor echoed, its model requests are
 *   refused, and its link requests, problems, content heights, and forwarded input are dropped. It still receives other frames' saved
 *   writes.
 */
export type FrameAccess =
  | { readonly mode: 'interactive'; readonly handlers: FrameHandlers }
  | { readonly mode: 'read-only' }

/** Refusal a read-only frame receives for each model request. */
export const READ_ONLY_ASK_ERROR = 'This preview cannot send model requests. Open the artifact to use them.'

/** Host access the hub forwards storage writes to. */
export interface FrameStorageHost {
  /** Persist writes in order; rejects when the Host refuses them, for example past the quota. */
  readonly writeStorage: (artifact: string, writes: readonly ArtifactStorageWrite[]) => Promise<void>
}

interface Connection {
  readonly port: MessagePort
  readonly access: FrameAccess
  readonly build: FrameBuildHandlers | undefined
  readonly inspections: Map<number, (inspection: FrameInspection | undefined) => void>
  readonly scans: Map<number, (units: readonly BuildUnit[] | undefined) => void>
}

/** Storage writes of one interactive frame waiting to be saved, newest value per key. */
interface StorageBatch {
  readonly from: Connection
  readonly handlers: FrameHandlers
  readonly writes: Map<string, string | null>
  /** Newest storage message number of the frame merged into this batch. */
  seq: number
}

/** One artifact's page storage as this Client last saved or read it, and its writes waiting for the Host. */
interface StorageLane {
  readonly values: Map<string, string>
  readonly queue: StorageBatch[]
  saving: boolean
  views: number
}

/**
 * Channels of every open artifact frame of one Client, and the page storage of each artifact a view shows. Writes
 * are saved one batch at a time per artifact, merging a frame's consecutive writes while a save runs. Each saved
 * write is echoed to the other frames in save order, and the writer learns which of its messages were saved, so a
 * frame skips an echo for a key whose own newer write is still unsaved.
 */
export class FrameHub {
  private readonly frames = new Map<string, Set<Connection>>()
  private readonly lanes = new Map<string, StorageLane>()

  /** @param host - where page storage writes go. */
  constructor(private readonly host: FrameStorageHost) {}

  /**
   * Keep an artifact's page storage while a view shows it.
   * @param artifact - artifact id.
   * @returns the release; the storage is dropped once every view released it and no save is running.
   */
  retain(artifact: string): () => void {
    const lane = this.lane(artifact)
    lane.views += 1
    let released = false
    return () => {
      if (released) return
      released = true
      lane.views -= 1
      this.drop(artifact, lane)
    }
  }

  /**
   * Replace an artifact's page storage with values just read from the Host, unless this Client has writes the read
   * may not include yet.
   * @param artifact - artifact id.
   * @param values - the Host's page storage.
   */
  seed(artifact: string, values: Readonly<Record<string, string>>): void {
    const lane = this.lane(artifact)
    if (lane.saving || lane.queue.length > 0) return
    lane.values.clear()
    for (const [key, value] of Object.entries(values)) lane.values.set(key, value)
    this.drop(artifact, lane)
  }

  /**
   * Page storage a new frame of the artifact starts from.
   * @param artifact - artifact id.
   * @returns the newest values this Client knows, empty when no view keeps the artifact.
   */
  storage(artifact: string): Readonly<Record<string, string>> {
    return Object.fromEntries(this.lanes.get(artifact)?.values ?? [])
  }

  /**
   * Hand a new channel to a frame whose document proved it holds the nonce, and route its messages.
   * @param artifact - artifact the frame renders.
   * @param target - the frame's window.
   * @param nonce - the nonce embedded in the frame's document.
   * @param access - whether the frame is interactive, with the handlers of its problems, link requests, and model
   *   requests, or read-only.
   * @param build - where the units of a frame that takes part in a build animation go; without it, unit reports are
   *   dropped.
   * @returns the frame's link, whose disconnector closes the channel.
   */
  connect(artifact: string, target: Window, nonce: string, access: FrameAccess, build?: FrameBuildHandlers): FrameLink {
    const channel = new MessageChannel()
    const connection: Connection = { port: channel.port1, access, build, inspections: new Map(), scans: new Map() }
    const peers = this.frames.get(artifact) ?? new Set<Connection>()
    this.frames.set(artifact, peers)
    peers.add(connection)
    channel.port1.onmessage = (event) => { this.receive(artifact, connection, event.data) }
    const handover: PortHandover = { type: 'dsh-artifact-port', nonce }
    // An opaque-origin frame has no origin to target; the nonce and the transferred port bind the channel to it.
    target.postMessage(handover, '*', [channel.port2])
    // A page forwards canvas input only once asked, so a preview never withholds a wheel or key from its own owner.
    if (access.mode === 'interactive') this.reply(connection, { type: 'forward-input' })
    let nextInspection = 0
    let nextScan = 0
    return {
      disconnect: () => {
        channel.port1.onmessage = null
        channel.port1.close()
        peers.delete(connection)
        if (peers.size === 0) this.frames.delete(artifact)
        for (const settle of connection.inspections.values()) settle(undefined)
        connection.inspections.clear()
        for (const settle of connection.scans.values()) settle(undefined)
        connection.scans.clear()
      },
      inspect: (x, y) => new Promise((resolve) => {
        nextInspection += 1
        const id = nextInspection
        const timer = setTimeout(() => { connection.inspections.delete(id); resolve(undefined) }, INSPECT_TIMEOUT_MS)
        connection.inspections.set(id, (inspection) => { clearTimeout(timer); resolve(inspection) })
        const message: ParentMessage = { type: 'inspect', id, x, y }
        channel.port1.postMessage(message)
      }),
      theme: (theme) => { this.reply(connection, { type: 'theme', theme }) },
      viewport: (viewport) => { this.reply(connection, { type: 'viewport', viewport }) },
      draft: (draft) => { this.reply(connection, { type: 'draft', ...draft }) },
      skeleton: (units) => { this.reply(connection, { type: 'build-skeleton', units }) },
      reveal: (units) => { this.reply(connection, { type: 'build-reveal', units }) },
      endBuild: () => { this.reply(connection, { type: 'build-end' }) },
      scan: () => new Promise((resolve) => {
        nextScan += 1
        const id = nextScan
        const timer = setTimeout(() => { connection.scans.delete(id); resolve(undefined) }, INSPECT_TIMEOUT_MS)
        connection.scans.set(id, (units) => { clearTimeout(timer); resolve(units) })
        this.reply(connection, { type: 'build-scan', id })
      }),
    }
  }

  private receive(artifact: string, from: Connection, data: unknown): void {
    if (typeof data !== 'object' || data === null || !('type' in data)) return
    const handlers = from.access.mode === 'interactive' ? from.access.handlers : undefined
    switch (data.type) {
      case 'storage': {
        const writes = 'writes' in data ? parseWrites(data.writes) : undefined
        const seq = 'seq' in data && typeof data.seq === 'number' && Number.isSafeInteger(data.seq) && data.seq > 0 ? data.seq : undefined
        if (writes === undefined || seq === undefined) {
          handlers?.onDiagnostic({ level: 'error', message: 'The page sent a malformed storage write.' })
          return
        }
        // A read-only frame keeps its writes in its own memory; the acknowledgement lets it accept later echoes.
        if (handlers === undefined) this.reply(from, { type: 'storage-saved', seq })
        else this.enqueue(artifact, from, handlers, seq, writes)
        return
      }
      case 'diagnostic': {
        if (handlers === undefined) return
        const level = 'level' in data && data.level === 'warning' ? 'warning' : 'error'
        const message = 'message' in data && typeof data.message === 'string' ? data.message.slice(0, MAX_TEXT) : ''
        if (message === '') return
        const source = 'source' in data && typeof data.source === 'string' ? data.source.slice(0, MAX_TEXT) : undefined
        const line = 'line' in data && typeof data.line === 'number' && Number.isInteger(data.line) ? data.line : undefined
        handlers.onDiagnostic({ level, message, ...source === undefined ? {} : { source }, ...line === undefined ? {} : { line } })
        return
      }
      case 'open-link': {
        const url = 'url' in data && typeof data.url === 'string' ? safeLink(data.url) : undefined
        if (url !== undefined) handlers?.onOpenLink(url)
        return
      }
      case 'size': {
        const height = 'height' in data ? measure(data.height) : undefined
        const viewport = 'viewport' in data ? measure(data.viewport) : undefined
        if (height === undefined || viewport === undefined) return
        if (handlers === undefined) from.build?.onPageSize?.({ height, viewport })
        else handlers.onPageSize({ height, viewport })
        return
      }
      case 'key':
      case 'wheel':
      case 'pan': {
        const input = parseInput(data)
        if (input !== undefined) handlers?.onInput(input)
        return
      }
      case 'units': {
        if (from.build === undefined) return
        const batch = parseUnitBatch(data)
        if (batch === undefined) from.build.onMalformed()
        else from.build.onUnits(batch)
        return
      }
      case 'scanned': {
        const id = 'id' in data && typeof data.id === 'number' ? data.id : undefined
        const settle = id === undefined ? undefined : from.scans.get(id)
        if (id === undefined || settle === undefined) return
        from.scans.delete(id)
        settle(parseUnitBatch({ units: 'units' in data ? data.units : undefined, removed: [] })?.units)
        return
      }
      case 'inspected': {
        const id = 'id' in data && typeof data.id === 'number' ? data.id : undefined
        const settle = id === undefined ? undefined : from.inspections.get(id)
        if (id === undefined || settle === undefined) return
        from.inspections.delete(id)
        settle(parseInspection(data))
        return
      }
      case 'ask': {
        const id = 'id' in data && typeof data.id === 'number' ? data.id : undefined
        const prompt = 'prompt' in data && typeof data.prompt === 'string' ? data.prompt : undefined
        if (id === undefined) return
        if (handlers === undefined) {
          this.reply(from, { type: 'ask-result', id, ok: false, error: READ_ONLY_ASK_ERROR })
          return
        }
        if (prompt === undefined || prompt.length > MAX_PROMPT) {
          this.reply(from, { type: 'ask-result', id, ok: false, error: 'The request must be text of at most 100000 characters.' })
          return
        }
        handlers.onAsk(prompt).then(
          (text) => { this.reply(from, { type: 'ask-result', id, ok: true, text }) },
          (error: unknown) => { this.reply(from, { type: 'ask-result', id, ok: false, error: error instanceof Error ? error.message : String(error) }) },
        )
        return
      }
      default:
        // `ready` and unknown types carry nothing the parent acts on.
        return
    }
  }

  /** Answer a frame unless its channel closed meanwhile. */
  private reply(to: Connection, message: ParentMessage): void {
    if (to.port.onmessage !== null) to.port.postMessage(message)
  }

  private lane(artifact: string): StorageLane {
    const existing = this.lanes.get(artifact)
    if (existing !== undefined) return existing
    const lane: StorageLane = { values: new Map(), queue: [], saving: false, views: 0 }
    this.lanes.set(artifact, lane)
    return lane
  }

  private drop(artifact: string, lane: StorageLane): void {
    if (lane.views === 0 && !lane.saving && lane.queue.length === 0 && this.lanes.get(artifact) === lane) this.lanes.delete(artifact)
  }

  private enqueue(artifact: string, from: Connection, handlers: FrameHandlers, seq: number, writes: readonly ArtifactStorageWrite[]): void {
    const lane = this.lane(artifact)
    const last = lane.queue.at(-1)
    const batch = last?.from === from ? last : { from, handlers, writes: new Map<string, string | null>(), seq }
    if (batch !== last) lane.queue.push(batch)
    batch.seq = Math.max(batch.seq, seq)
    for (const write of writes) {
      // Re-inserting keeps the Host applying keys in the order the page last wrote them.
      batch.writes.delete(write.key)
      batch.writes.set(write.key, write.value)
    }
    if (!lane.saving) void this.save(artifact, lane)
  }

  private async save(artifact: string, lane: StorageLane): Promise<void> {
    lane.saving = true
    for (let batch = lane.queue.shift(); batch !== undefined; batch = lane.queue.shift()) {
      const writes = [...batch.writes].map(([key, value]) => ({ key, value }))
      const done: ParentMessage = { type: 'storage-saved', seq: batch.seq }
      try { await this.host.writeStorage(artifact, writes) }
      catch (error) {
        batch.handlers.onDiagnostic({ level: 'error', message: `Page data was not saved: ${error instanceof Error ? error.message : String(error)}` })
        this.reply(batch.from, done)
        continue
      }
      this.reply(batch.from, done)
      for (const { key, value } of writes) {
        if (value === null) lane.values.delete(key)
        else lane.values.set(key, value)
      }
      for (const peer of this.frames.get(artifact) ?? []) {
        if (peer === batch.from) continue
        for (const { key, value } of writes) {
          const message: ParentMessage = { type: 'storage-changed', key, value }
          peer.port.postMessage(message)
        }
      }
    }
    lane.saving = false
    this.drop(artifact, lane)
  }
}

/** A page-reported length: a finite number that is not negative. */
function measure(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** A forwarded coordinate: finite and within {@link MAX_COORDINATE}. */
function coordinate(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE ? value : undefined
}

/** A forwarded wheel distance: finite and within {@link MAX_WHEEL_DELTA}. */
function wheelDelta(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_WHEEL_DELTA ? value : undefined
}

/** A forwarded key name: a string of 0 to {@link MAX_KEY_NAME} characters. */
function keyName(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_KEY_NAME ? value : undefined
}

/** A modifier flag: exactly `true` or `false`. */
function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

/**
 * Validate input a page forwarded.
 * @param data - a `key`, `wheel`, or `pan` message.
 * @returns the input, or undefined when a field is missing, malformed, or out of range, or a key is no canvas shortcut.
 */
export function parseInput(data: object & { readonly type: unknown }): FrameInput | undefined {
  const field = (name: string): unknown => (name in data ? Reflect.get(data, name) : undefined)
  switch (data.type) {
    case 'key': {
      const phase = field('phase')
      const key = keyName(field('key'))
      const code = keyName(field('code'))
      const shiftKey = flag(field('shiftKey'))
      const ctrlKey = flag(field('ctrlKey'))
      const metaKey = flag(field('metaKey'))
      const altKey = flag(field('altKey'))
      const repeat = flag(field('repeat'))
      if ((phase !== 'down' && phase !== 'up') || key === undefined || code === undefined || shiftKey === undefined
        || ctrlKey === undefined || metaKey === undefined || altKey === undefined || repeat === undefined) return undefined
      const valid = { key, code, shiftKey, ctrlKey, metaKey, altKey }
      const shortcut = canvasShortcut(valid)
      // Only Space and the zoom keys are held, so only their releases matter; a release is never a repeat.
      if (shortcut === undefined) return undefined
      const held = shortcut.kind === 'space' || zoomDirection(shortcut) !== undefined
      if (phase === 'up' && (repeat || !held)) return undefined
      return { kind: 'key', phase, repeat, ...valid }
    }
    case 'wheel': {
      const clientX = coordinate(field('clientX'))
      const clientY = coordinate(field('clientY'))
      const deltaX = wheelDelta(field('deltaX'))
      const deltaY = wheelDelta(field('deltaY'))
      const deltaMode = field('deltaMode')
      const ctrlKey = flag(field('ctrlKey'))
      const metaKey = flag(field('metaKey'))
      const shiftKey = flag(field('shiftKey'))
      if (clientX === undefined || clientY === undefined || deltaX === undefined || deltaY === undefined
        || (deltaMode !== 0 && deltaMode !== 1 && deltaMode !== 2) || ctrlKey === undefined || metaKey === undefined
        || shiftKey === undefined) return undefined
      return { kind: 'wheel', clientX, clientY, deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey }
    }
    case 'pan': {
      const phase = field('phase')
      const screenX = coordinate(field('screenX'))
      const screenY = coordinate(field('screenY'))
      if ((phase !== 'start' && phase !== 'move' && phase !== 'end') || screenX === undefined || screenY === undefined) return undefined
      return { kind: 'pan', phase, screenX, screenY }
    }
    default:
      return undefined
  }
}

function parseInspection(data: object): FrameInspection | undefined {
  const scrollX = 'scrollX' in data && typeof data.scrollX === 'number' && Number.isFinite(data.scrollX) ? data.scrollX : undefined
  const scrollY = 'scrollY' in data && typeof data.scrollY === 'number' && Number.isFinite(data.scrollY) ? data.scrollY : undefined
  if (scrollX === undefined || scrollY === undefined) return undefined
  const selector = 'selector' in data && typeof data.selector === 'string' && data.selector !== '' ? data.selector.slice(0, MAX_SELECTOR) : undefined
  const snippet = 'snippet' in data && typeof data.snippet === 'string' && data.snippet !== '' ? data.snippet.slice(0, MAX_SNIPPET) : undefined
  return { scrollX, scrollY, ...selector === undefined ? {} : { selector }, ...snippet === undefined ? {} : { snippet } }
}

function parseWrites(value: unknown): ArtifactStorageWrite[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_WRITES) return undefined
  const writes: ArtifactStorageWrite[] = []
  for (const item of value as readonly unknown[]) {
    if (typeof item !== 'object' || item === null || !('key' in item) || !('value' in item)) return undefined
    const { key, value: stored } = item
    if (typeof key !== 'string' || (stored !== null && typeof stored !== 'string')) return undefined
    writes.push({ key, value: stored })
  }
  return writes
}

/**
 * Accept only absolute `http:` and `https:` links without credentials.
 * @param url - URL a page asked to open.
 * @returns the normalized URL, or undefined when it is refused.
 */
export function safeLink(url: string): string | undefined {
  let parsed: URL
  try { parsed = new URL(url) }
  catch (_invalid) {
    // A malformed URL is refused like any other unsafe link.
    return undefined
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') return undefined
  return parsed.href
}
