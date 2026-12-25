/** Plugin page selection shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/**
 * The Installed plugins workspace selection: none (`list`, or `empty` after the selected bundle left), or one bundle,
 * official item, bundle row, or contributed section entry.
 */
type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'package'; readonly name: string }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string }
  | { readonly kind: 'section'; readonly sectionId: string; readonly entryId: string }

/** Minimum width (px) of the My Plugins sidebar rail. */
export const MINE_SIDEBAR_MIN = 228

/** Maximum width (px) of the My Plugins sidebar rail. */
export const MINE_SIDEBAR_MAX = 320

/** localStorage key of the saved My Plugins sidebar width. */
export const MINE_SIDEBAR_WIDTH_STORAGE_KEY = 'dsh.plugin-manager.sidebar-width'

/**
 * Clamp a sidebar width into the desktop drag range `[MINE_SIDEBAR_MIN, MINE_SIDEBAR_MAX]`.
 * @param width - candidate sidebar width in pixels.
 * @returns integer pixel width within the allowed bounds.
 */
export function clampSidebarWidth(width: number): number {
  return Math.min(MINE_SIDEBAR_MAX, Math.max(MINE_SIDEBAR_MIN, Math.round(width)))
}

/** `tab` is the id of the `plugins.tab` entry the plugin center shows; the Installed plugins page has no tabs. */
type NavigationState = {
  view: View
  tab: string
  detailTabs: Record<string, 'overview' | 'settings'>
  expandedGroups: string[]
  navScrollTop: number
  detailScrollTop: number
  sidebarWidth: number | null
}
type NavigationActions = {
  setView: (draft: NavigationState, view: View) => void
  setTab: (draft: NavigationState, tab: string) => void
  setDetailTab: (draft: NavigationState, name: string, tab: 'overview' | 'settings') => void
  toggleGroup: (draft: NavigationState, groupId: string) => void
  setNavScrollTop: (draft: NavigationState, top: number) => void
  setDetailScrollTop: (draft: NavigationState, top: number) => void
  setSidebarWidth: (draft: NavigationState, width: number) => void
  openUpgradedPackage: (draft: NavigationState, name: string) => void
  forgetRemovedPackages: (draft: NavigationState, removedNames: readonly string[]) => void
}

/**
 * Create plugin page selection before the first page render.
 * @param savedSidebarWidth - previously persisted sidebar width, or null/undefined to use the default minimum width.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(savedSidebarWidth?: number | null): EngineStoreHandle<NavigationState, NavigationActions> {
  const sidebarWidth = savedSidebarWidth === undefined || savedSidebarWidth === null ? null : clampSidebarWidth(savedSidebarWidth)
  return defineStore({
    init: (): NavigationState => ({
      view: { kind: 'list' }, tab: '', detailTabs: {}, expandedGroups: [], navScrollTop: 0, detailScrollTop: 0, sidebarWidth,
    }),
    actions: {
      setView: (draft, view: View) => {
        draft.view = view
        draft.detailScrollTop = 0
      },
      setTab: (draft, tab: string) => { draft.tab = tab },
      setDetailTab: (draft, name: string, tab: 'overview' | 'settings') => { draft.detailTabs[name] = tab },
      toggleGroup: (draft, groupId: string) => {
        const index = draft.expandedGroups.indexOf(groupId)
        if (index >= 0) draft.expandedGroups.splice(index, 1)
        else draft.expandedGroups.push(groupId)
      },
      setNavScrollTop: (draft, top: number) => { draft.navScrollTop = top },
      setDetailScrollTop: (draft, top: number) => { draft.detailScrollTop = top },
      setSidebarWidth: (draft, width: number) => { draft.sidebarWidth = clampSidebarWidth(width) },
      openUpgradedPackage: (draft, name: string) => {
        if (draft.view.kind !== 'package' || draft.view.name !== name) {
          draft.view = { kind: 'package', name }
          draft.detailScrollTop = 0
        }
      },
      forgetRemovedPackages: (draft, removedNames: readonly string[]) => {
        if ((draft.view.kind === 'package' || draft.view.kind === 'row') && removedNames.includes(draft.view.name)) {
          draft.view = { kind: 'empty' }
          draft.detailScrollTop = 0
        }
      },
    },
  })
}
