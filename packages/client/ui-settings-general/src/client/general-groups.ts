/**
 * General-section grouping: a `settings.general.item` row lands in a card by
 * its registration `order`, one card per hundred (below 100 is the first card,
 * 400 and above the last), so a contributed row joins a card without a
 * registry of row ids.
 */

/** General-section cards in display order. */
export const GENERAL_GROUPS = ['basic', 'appearance', 'conversation', 'advanced', 'about'] as const

/** One General-section card. */
export type GeneralGroupId = typeof GENERAL_GROUPS[number]

/** One registered General row as the section reads it. */
export interface GeneralItem {
  /** Registration id; the section renders the row through `only: id`. */
  readonly id: string
  /** Registration order; its hundreds select the card. */
  readonly order: number
}

/** One non-empty card and the rows it holds, in order. */
export interface GeneralGroup {
  readonly id: GeneralGroupId
  readonly items: readonly string[]
}

/**
 * The card that holds a row of the given order.
 * @param order - registration order of the row.
 * @returns the card id.
 */
export function generalGroupOf(order: number): GeneralGroupId {
  const index = Math.min(Math.max(Math.floor(order / 100), 0), GENERAL_GROUPS.length - 1)
  return GENERAL_GROUPS[index] ?? 'basic'
}

/**
 * Partition rows into cards, dropping empty cards.
 * @param items - registered rows in any order.
 * @returns the non-empty cards in display order, each row sorted by order with ties kept in registration order.
 */
export function groupGeneralItems(items: readonly GeneralItem[]): GeneralGroup[] {
  const sorted = [...items].sort((a, b) => a.order - b.order)
  return GENERAL_GROUPS
    .map(id => ({ id, items: sorted.filter(item => generalGroupOf(item.order) === id).map(item => item.id) }))
    .filter(group => group.items.length > 0)
}
