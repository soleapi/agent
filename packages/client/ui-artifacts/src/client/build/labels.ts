/** Localized text of the build animation: role names, cursor labels, unit kinds, and cursor status lines. */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ArtifactsKey, NS } from '../locales.ts'
import type { CursorStatus } from './scheduler.ts'
import type { BuildRole, UnitKind } from './units.ts'

const ROLE_KEYS: Readonly<Record<BuildRole, ArtifactsKey>> = {
  layout: 'buildRoleLayout', copy: 'buildRoleCopy', visual: 'buildRoleVisual', data: 'buildRoleData',
}

const KIND_KEYS: Readonly<Record<UnitKind, ArtifactsKey>> = {
  board: 'unitBoard', section: 'unitSection', panel: 'unitPanel', divider: 'unitDivider', heading: 'unitHeading',
  paragraph: 'unitParagraph', 'list-item': 'unitListItem', label: 'unitLabel', link: 'unitLink', text: 'unitText',
  button: 'unitButton', image: 'unitImage', icon: 'unitIcon', input: 'unitInput', badge: 'unitBadge', table: 'unitTable',
  row: 'unitRow', chart: 'unitChart', bar: 'unitBar', meter: 'unitMeter', figure: 'unitFigure',
}

/**
 * Name of a role, such as `Layout`.
 * @param role - the role.
 * @param t - artifact copy.
 * @returns the localized name.
 */
export function roleName(role: BuildRole, t: TranslateNS<typeof NS>): string {
  return t(ROLE_KEYS[role])
}

/**
 * A cursor's label: its board's name and its role, such as `Home · Layout`.
 * @param board - the board's name.
 * @param role - the cursor's role.
 * @param t - artifact copy.
 * @returns the localized label.
 */
export function cursorLabel(board: string, role: BuildRole, t: TranslateNS<typeof NS>): string {
  return t('buildCursor', { board, role: roleName(role, t) })
}

/**
 * A cursor's status line, such as `Drawing Hero · heading` or `Done · 39 elements`.
 * @param status - the cursor's status at one frame.
 * @param t - artifact copy.
 * @returns the localized line.
 */
export function statusText(status: CursorStatus, t: TranslateNS<typeof NS>): string {
  switch (status.state) {
    case 'waiting': return t('buildWaiting')
    case 'between': return t('buildBetween')
    case 'done': return status.count === 1 ? t('buildDoneOne') : t('buildDone', { count: status.count })
    case 'drawing': {
      const kind = t(KIND_KEYS[status.kind])
      return status.section === undefined ? t('buildDrawingKind', { kind }) : t('buildDrawing', { section: status.section, kind })
    }
  }
}
