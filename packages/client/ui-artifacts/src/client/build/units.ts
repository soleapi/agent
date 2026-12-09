/**
 * Build units: the drawable pieces of a board page that the build animation draws one by one. A frame's runtime finds
 * them (see `frame/build.ts`) and reports them in batches; this module holds their fields, the validation the parent
 * applies to each batch, which is untrusted input, and the comparison that picks the units an edit changed.
 */

/**
 * Who draws a unit: on each board, the cursors of one role, its lead and the helpers it gets:
 *
 * - `layout`: structure, such as sections, bands, panels, and containers with a background, border, or shadow.
 * - `copy`: headings, paragraphs, list items, labels, and link text.
 * - `visual`: buttons, images, icons, inline SVG drawings, inputs, and badges.
 * - `data`: tables and their rows, charts, bars, meters, and figure-heavy text.
 */
export type BuildRole = 'layout' | 'copy' | 'visual' | 'data'

/** Every role, in the order a board's cursors are listed. */
export const BUILD_ROLES: readonly BuildRole[] = ['layout', 'copy', 'visual', 'data']

/**
 * What a unit is, for status text. `board` is the board's own frame, which the parent adds; a frame never reports it.
 */
export type UnitKind =
  | 'board' | 'section' | 'panel' | 'divider'
  | 'heading' | 'paragraph' | 'list-item' | 'label' | 'link' | 'text'
  | 'button' | 'image' | 'icon' | 'input' | 'badge'
  | 'table' | 'row' | 'chart' | 'bar' | 'meter' | 'figure'

/** Role of each kind; the frame's classifier picks a kind, and the role follows from it. */
export const UNIT_ROLES: Readonly<Record<UnitKind, BuildRole>> = {
  board: 'layout', section: 'layout', panel: 'layout', divider: 'layout',
  heading: 'copy', paragraph: 'copy', 'list-item': 'copy', label: 'copy', link: 'copy', text: 'copy',
  button: 'visual', image: 'visual', icon: 'visual', input: 'visual', badge: 'visual',
  table: 'data', row: 'data', chart: 'data', bar: 'data', meter: 'data', figure: 'data',
}

/** Id of the board-frame unit the parent adds to each drawn board; frame ids never take this form. */
export const BOARD_UNIT = '#board'

/** One drawable unit of a board page; its rectangle is in the board's CSS pixels from the page's top-left corner. */
export interface BuildUnit {
  /**
   * Stable within one document: the element-child index path from the body, then the tag, such as `0.2.1:h2`. It does
   * not change when later siblings are appended.
   */
  readonly id: string
  readonly kind: UnitKind
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Characters of the unit's own text, which sets how long its reveal lasts. */
  readonly text: number
  /** Short name of the section the unit is in, such as its heading; absent when the page names none. */
  readonly section?: string
  /** Eight hex digits that change when the unit's tag, attributes, drawn style, or own text change. */
  readonly digest: string
}

/** New and changed units of one board, in document order, and ids of the units that left the page. */
export interface UnitBatch {
  readonly units: readonly BuildUnit[]
  readonly removed: readonly string[]
}

/** Most units, and most removed ids, one batch may carry. */
export const MAX_BATCH_UNITS = 4000
/** Longest unit id. */
const MAX_ID = 512
/** Longest section name. */
export const MAX_SECTION = 80
/** Largest coordinate or length of a unit rectangle, in CSS pixels. */
const MAX_LENGTH = 1_000_000
/** Largest reported text length. */
const MAX_TEXT = 1_000_000

const UNIT_ID = /^\d+(?:\.\d+)*:[a-z][a-z0-9-]{0,63}$/u
const DIGEST = /^[\da-f]{8}$/u

function isKind(value: unknown): value is Exclude<UnitKind, 'board'> {
  return typeof value === 'string' && value !== 'board' && Object.hasOwn(UNIT_ROLES, value)
}

function length(value: unknown, signed: boolean): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_LENGTH && (signed || value >= 0) ? value : undefined
}

function unitId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_ID && UNIT_ID.test(value) ? value : undefined
}

function parseUnit(item: unknown): BuildUnit | undefined {
  if (typeof item !== 'object' || item === null) return undefined
  const field = (name: string): unknown => (name in item ? Reflect.get(item, name) : undefined)
  const id = unitId(field('id'))
  const kind = field('kind')
  const x = length(field('x'), true)
  const y = length(field('y'), true)
  const width = length(field('width'), false)
  const height = length(field('height'), false)
  const text = field('text')
  const section = field('section')
  const digest = field('digest')
  if (id === undefined || !isKind(kind)) return undefined
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (typeof text !== 'number' || !Number.isSafeInteger(text) || text < 0 || text > MAX_TEXT) return undefined
  if (section !== undefined && (typeof section !== 'string' || section === '' || section.length > MAX_SECTION)) return undefined
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return undefined
  return { id, kind, x, y, width, height, text, digest, ...section === undefined ? {} : { section } }
}

/**
 * Validate a unit batch a frame sent.
 * @param data - the message, whose `units` and `removed` fields are read.
 * @returns the batch, or undefined when a field is missing or malformed, a count or length is past its bound, a kind
 *   is unknown, or an id repeats.
 */
export function parseUnitBatch(data: object): UnitBatch | undefined {
  const rawUnits: unknown = 'units' in data ? data.units : undefined
  const rawRemoved: unknown = 'removed' in data ? data.removed : undefined
  if (!Array.isArray(rawUnits) || !Array.isArray(rawRemoved)) return undefined
  const unitItems = rawUnits as readonly unknown[]
  const removedItems = rawRemoved as readonly unknown[]
  if (unitItems.length > MAX_BATCH_UNITS || removedItems.length > MAX_BATCH_UNITS) return undefined
  const units: BuildUnit[] = []
  const seen = new Set<string>()
  for (const item of unitItems) {
    const unit = parseUnit(item)
    if (unit === undefined || seen.has(unit.id)) return undefined
    seen.add(unit.id)
    units.push(unit)
  }
  const removed: string[] = []
  for (const item of removedItems) {
    const id = unitId(item)
    if (id === undefined) return undefined
    removed.push(id)
  }
  return { units, removed }
}

/** Key of a unit's content and place: its digest and its rectangle rounded to whole pixels. */
function placed(unit: BuildUnit): string {
  return `${unit.digest}@${[unit.x, unit.y, unit.width, unit.height].map(value => String(Math.round(value))).join(',')}`
}

/**
 * Units an edit changed: those of the new page with no unit of the previous page that has the same digest and the same
 * rectangle, rounded to whole pixels, whatever its id.
 * @param previous - units of the version before the edit.
 * @param next - units of the edited version.
 * @returns ids of the changed units of `next`.
 */
export function changedUnits(previous: readonly BuildUnit[], next: readonly BuildUnit[]): ReadonlySet<string> {
  const before = new Set(previous.map(placed))
  return new Set(next.flatMap(unit => before.has(placed(unit)) ? [] : [unit.id]))
}
