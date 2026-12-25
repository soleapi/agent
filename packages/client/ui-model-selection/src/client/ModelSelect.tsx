/**
 * ModelSelect: the composer's named model seat (`conversation.input.model`).
 * One panel shows every choice at once: a model search field (catalogs above
 * four entries), the model list, whose rows carry the model's company logo,
 * its price multiplier, and its company name, the reasoning effort levels as
 * one segmented row, the current model's group, whose choices open in a menu
 * beside the panel so the panel keeps its height, then the session options
 * plugins add. The trigger shows the model name and the
 * effort in the caption tone.
 * Choosing a model with the pointer keeps the panel open, so the effort levels
 * and the group of the new model can be set next; choosing one with the keyboard
 * closes it. Choosing an effort level or a group keeps it open. The search
 * field keeps focus while ↑/↓ cycle the highlighted model and Enter accepts it; elsewhere ↑/↓ move between rows, ←/→ between effort
 * levels, and Tab between sections without leaving the panel. → or Enter on
 * the group opens its menu, where ↑/↓ move and ←, Escape, or Tab return to
 * the group row. Escape closes the group menu or leaves a plugin detail pane
 * first, and otherwise closes back to the trigger. Opening
 * focuses the search field, else the current model. Selecting a model restores
 * trigger focus without a ring until the trigger loses focus or the panel
 * reopens. Mobile devices keep focus on buttons; search takes focus only after
 * explicit input. Model names match a case-insensitive ordered subsequence
 * within each provider group, ranked by prefix, alignment score, then catalog
 * order; with more than one provider, each provider's models sit under its
 * heading, which paints its background only while pinned by scrolling. Data
 * and submission ride the same per-session ModelDirectory as the /model popup;
 * exact-model reasoning metadata and the selected effort come from the Host
 * rather than a client-owned vocabulary. A rejected selection announces
 * through the shared transient Toast anchored to the composer card; the
 * in-panel strip with Retry remains the catalog-load surface. While the
 * directory's pending selection is unsettled, the trigger shows a spinner in
 * place of its chevron, and each row whose value that selection carries shows
 * one in place of its check mark.
 */
import { MenuGroup, MenuSurface, observeStickyMenuGroups } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ChangeEvent, type CSSProperties, type KeyboardEvent, type FocusEvent, type ReactNode,
} from 'react'
import clsx from 'clsx'
import type {} from '@deepseek-ai/dsh-agent-team/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseFillRegular, IconDataOutlineRegular,
  IconSearchOutlineRegular, IconWarningOutlineRegular, Input, StateDot, Tag, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMobile` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ModelLabelOwner, ModelMenuControls, ModelMenuPaneRef, ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { pickerGroups } from './provider-order.ts'
import { modelInitial, modelVendor, splitMultiplier } from './vendor.ts'

/** Which pane the panel shows: every choice at once, or a plugin-owned detail pane. */
type Pane =
  | { kind: 'main' }
  | { kind: 'detail'; pane: ModelMenuPaneRef }

const MAIN_PANE: Pane = { kind: 'main' }

/**
 * What takes the keyboard after the next render: the panel's entry point, the
 * root button of a detail pane just left, or, once a choice that keeps the
 * panel open settles, the search field or the control the keyboard chose with.
 */
type FocusIntent = 'enter' | 'search' | 'model' | 'effort' | 'route' | ModelMenuPaneRef

/** Width and tallest height of the group menu beside the panel. */
const FLYOUT_WIDTH = 220
const FLYOUT_MAX_HEIGHT = 360

/** The group menu beside the panel: the group row's edges it lines up with, and whether the keyboard opened it. */
interface RoutesFlyout {
  /** Left edge, in viewport pixels. */
  readonly left: number
  /** The group row's top and bottom edges, each 4px out, in viewport pixels from the viewport top. */
  readonly top: number
  readonly bottom: number
  readonly keyboard: boolean
}

/**
 * Place the group menu: growing upward from the group row's bottom edge, or
 * downward from its top edge when the room above is short of the menu's
 * tallest height and the room below is larger. Either way it stays 12px
 * inside the viewport.
 * @param flyout - the menu's left edge and the group row's edges.
 * @param viewportHeight - the layout viewport's height.
 * @returns the menu's inline position and height cap.
 */
function flyoutStyle(flyout: RoutesFlyout, viewportHeight: number): CSSProperties {
  const above = Math.max(0, flyout.bottom - 12)
  const top = Math.max(12, flyout.top)
  const below = Math.max(0, viewportHeight - top - 12)
  if (above >= FLYOUT_MAX_HEIGHT || above >= below) {
    return { left: flyout.left, top: 'auto', bottom: viewportHeight - flyout.bottom, maxHeight: Math.min(FLYOUT_MAX_HEIGHT, above) }
  }
  return { left: flyout.left, top, bottom: 'auto', maxHeight: Math.min(FLYOUT_MAX_HEIGHT, below) }
}

/** Rows the arrow keys walk: every row role the panel and the option entries render. */
const ROW_SELECTOR = [
  'button[role="menuitem"]', 'button[role="menuitemradio"]', 'button[role="radio"]', 'button[role="switch"]',
  'button[data-model-menu-cell]',
].map(row => `${row}:not([disabled])`).join(', ')

// DeepSeek's own routes accept `off` in requests, but conversations with thinking
// disabled give poor results, so the seat offers it only as the model's default.
const OFF_HIDDEN_PROVIDERS: ReadonlySet<string> = new Set(['deepseek-account', 'deepseek-official'])

/**
 * The control a settled intent hands the keyboard to.
 * @param intent - any intent but the panel's entry point.
 * @param menu - the open panel.
 * @param search - the model search field, when shown.
 * @returns the control, or undefined when it is gone or disabled.
 */
function intentTarget(intent: Exclude<FocusIntent, 'enter'>, menu: HTMLElement | null, search: HTMLInputElement | null): HTMLElement | null | undefined {
  if (intent === 'search') return search
  if (intent === 'model') return menu?.querySelector<HTMLElement>('[data-model-menu-model][aria-checked="true"]:not([disabled])')
  if (intent === 'effort') return menu?.querySelector<HTMLElement>('[data-model-menu-effort][aria-checked="true"]:not([disabled])')
  if (intent === 'route') return menu?.querySelector<HTMLElement>('[data-model-menu-cell="route"]:not([disabled])')
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>('[data-model-menu-pane]') ?? [])
    .find(button => button.dataset.modelMenuPane === intent.key && !button.disabled)
}

/**
 * Focus the element `offset` steps from the focused one, wrapping. Focus
 * outside the list (the trigger, which keeps it while the panel opens, or the
 * search field) enters at the end the step comes from: the first element
 * forward, the last backward.
 * @param items - the focusable elements in order.
 * @param offset - +1 forward, -1 backward.
 */
function stepFocus(items: readonly HTMLElement[], offset: number): void {
  if (items.length === 0) return
  const active = items.findIndex(item => item === document.activeElement)
  const entry = offset > 0 ? 0 : items.length - 1
  items[active === -1 ? entry : (active + offset + items.length) % items.length]?.focus()
}

/**
 * A model name with its multiplier and badge: the trigger puts the badge first, the rows put it last.
 * @param props - the name, the multiplier, the badge, and where the badge goes.
 * @returns the inline name.
 */
function DecoratedName(props: { name: string; multiplier: string | undefined; badge: ReactNode; badgeFirst: boolean }) {
  const { badge } = props
  return (
    <span className={css.badgedName}>
      {props.badgeFirst && badge !== null ? <>{badge}{' '}</> : null}
      <span className={css.badgedNameText}>{props.name}</span>
      {props.multiplier === undefined ? null : <>{' '}<span className={css.multiplier}>{props.multiplier}</span></>}
      {!props.badgeFirst && badge !== null ? <>{' '}{badge}</> : null}
    </span>
  )
}

/** One dynamic effort level; undefined means preserve the provider default. */
interface EffortChoice {
  key: string
  effort: string | undefined
  label: string
}

/**
 * Render the composer model seat.
 * @param props - Composer lock, Session hooks, model directory and its route verb, menu slots and locale.
 * @returns the trigger and, while open, the panel.
 */
export function ModelSelect(
  { locked, available, directory, load, select, setRoute, resolveText, t, renderSlot, useProjection, useMobile, useDocumentPortal }:
  ModelSelectInjected & PropsLocale<'model'>
    & Pick<PropsRuntime<'conversation.input.model'>, 'locked' | 'useProjection' | 'useMobile' | 'useDocumentPortal'>
    & Omit<PropsRenderSlots<'conversation.input.model.label' | 'conversation.input.model.teamIcon' | 'conversation.input.model.options' | 'conversation.input.model.pane'>, 'SessionProvider'>,
) {
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const teamEnabled = useProjection('agentTeam', team => team?.enabled === true)
  const mobile = useMobile()
  const Portal = useDocumentPortal()
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>(MAIN_PANE)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [selectionFocus, setSelectionFocus] = useState(false)
  const [routesFlyout, setRoutesFlyout] = useState<RoutesFlyout | null>(null)
  // The route a pin in flight moves to; every route row waits for it.
  const [pendingRoute, setPendingRoute] = useState<{ readonly route: string | null } | null>(null)
  // The in-panel error strip serves catalog loads (its Retry re-runs the
  // load); a rejected SELECTION announces through the transient toast
  // instead, so the strip renders only while the latest failure-capable
  // action was a load.
  const lastActionRef = useRef<'load' | 'select'>('load')
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const groupsRef = useRef<HTMLDivElement | null>(null)
  const routesRef = useRef<HTMLDivElement | null>(null)
  const routeToggleRef = useRef<HTMLButtonElement | null>(null)
  const modelRefs = useRef<(HTMLButtonElement | null)[]>([])
  const focusIntent = useRef<FocusIntent | null>(null)
  const id = useId()
  const anchorStyle: CSSProperties & Record<'--dsh-model-anchor', string> = {
    '--dsh-model-anchor': `--dsh-model-${id.replace(/[^\w-]/g, '')}`,
  }

  const accountProviderName = t('provider.account')
  const groups = useMemo(() => pickerGroups(state.groups, accountProviderName).map(group => ({
    ...group, provider: { id: group.id, name: group.name },
  })), [state.groups, accountProviderName])
  const choices = useMemo(() => groups.flatMap(group => group.models.map(model => ({ group, model }))), [groups])
  const showSearch = choices.length > 4
  const groupIndexes = useMemo(() => groups.map(group => ({
    group, index: new TextSearchIndex(group.models, model => ({ fuzzy: [model.name, model.id], substring: [model.description] })),
  })), [groups])
  const filteredGroups = useMemo(() => groupIndexes.map(({ group, index }) => ({
    ...group, models: index.search(showSearch ? query : ''),
  })).filter(group => group.models.length > 0), [groupIndexes, query, showSearch])
  const visibleModels = useMemo(() => filteredGroups.flatMap(group => group.models.map(model => ({
    provider: group.id, model: model.id,
  }))), [filteredGroups])
  const currentVisibleIndex = visibleModels.findIndex(model =>
    model.provider === state.current?.provider && model.model === state.current.model)
  const activeModelIndex = Math.min(highlightedIndex ?? Math.max(0, currentVisibleIndex), visibleModels.length - 1)
  const selectedIndex = state.current === null
    ? -1
    : choices.findIndex(c => c.group.id === state.current?.provider && c.model.id === state.current.model)
  const currentChoice = choices[selectedIndex]
  const reasoning = currentChoice?.model.reasoning
  const effectiveEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
  const effortLabel = currentChoice === undefined
    ? undefined
    : reasoning === undefined
      ? state.retainedEffort
      : effectiveEffort === undefined
        ? t('effort.providerDefault')
        : reasoning.efforts.find(level => level.id === effectiveEffort)?.name ?? effectiveEffort
  const hidesOff = currentChoice !== undefined && OFF_HIDDEN_PROVIDERS.has(currentChoice.group.id)
  const effortChoices = useMemo<readonly EffortChoice[]>(() => {
    if (reasoning === undefined) return []
    const offered = hidesOff
      ? reasoning.efforts.filter(effort => effort.id !== 'off' || effort.id === reasoning.defaultEffort)
      : reasoning.efforts
    return [
      ...reasoning.defaultEffort === undefined
        ? [{ key: 'provider-default', effort: undefined, label: t('effort.providerDefault') }]
        : [],
      ...offered.map((effort: ModelReasoningEffort) => ({
        key: `effort:${effort.id}`,
        effort: effort.id,
        label: effort.name,
      })),
    ]
  }, [reasoning, hidesOff, t])
  const { pending } = state
  const busy = pending !== null

  const reload = (): void => {
    lastActionRef.current = 'load'
    load()
  }

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      // The portaled panel and group menu are outside the trigger subtree; check all three.
      if (rootRef.current?.contains(event.target as Node) === true) return
      if (menuRef.current?.contains(event.target as Node) === true) return
      if (routesRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
    }
    // WebKit touch taps on non-clickable areas dispatch pointerdown without mousedown.
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('mousedown', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('mousedown', closeOutside)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!showSearch) {
      setQuery('')
      setHighlightedIndex(null)
    }
  }, [showSearch])

  // Opening, leaving a detail pane, and settled selections re-render the rows
  // the keyboard was on; hand the keyboard to the row the intent names.
  const previousShowSearch = useRef(showSearch)
  useEffect(() => {
    const changedSearchMode = previousShowSearch.current !== showSearch
    previousShowSearch.current = showSearch
    const intent = focusIntent.current ?? (changedSearchMode && pane.kind === 'main' ? 'enter' : null)
    if (!open || intent === null) return
    // Settled selections wait until the rows they disabled accept focus again.
    if (typeof intent === 'string' && intent !== 'enter' && (busy || pendingRoute !== null)) return
    focusIntent.current = null
    const menu = menuRef.current
    if (intent === 'enter') {
      if (pane.kind === 'detail') {
        // A detail pane places its own initial focus (autoFocus commits before
        // this effect); otherwise the surface keeps the panel's keys reachable.
        if (menu?.contains(document.activeElement) !== true) (menu ?? triggerRef.current)?.focus()
        return
      }
      if (showSearch && !mobile) {
        searchRef.current?.focus()
        return
      }
      // The checked model is the value in use; without one the panel opens on its first row.
      const checked = groupsRef.current?.querySelector<HTMLElement>('[aria-checked="true"]:not([disabled])')
      const target = checked ?? menu?.querySelector<HTMLElement>(ROW_SELECTOR)
      // Rows a selection in flight disabled cannot take the keyboard; the
      // trigger does, so the panel's keys still reach it.
      ;(target ?? triggerRef.current)?.focus()
      return
    }
    ;(intentTarget(intent, menu, searchRef.current) ?? triggerRef.current)?.focus()
  }, [open, pane, showSearch, mobile, busy, pendingRoute, routesFlyout, state])

  // The group menu belongs to the open main pane.
  useEffect(() => { setRoutesFlyout(null) }, [open, pane])

  // Hand the group menu the keyboard when the keyboard opened it.
  useLayoutEffect(() => {
    const node = routesRef.current
    if (routesFlyout === null || node === null || !routesFlyout.keyboard) return
    const rows = Array.from(node.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not([disabled])'))
    ;(rows.find(row => row.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus()
  }, [routesFlyout])

  useEffect(() => {
    const viewport = groupsRef.current
    if (viewport === null) return
    return observeStickyMenuGroups(viewport)
  }, [available, open, pane, filteredGroups])

  useLayoutEffect(() => {
    if (open && pane.kind === 'main' && activeModelIndex >= 0) {
      modelRefs.current[activeModelIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, pane, activeModelIndex, visibleModels])

  const changeQuery = useCallback((next: string): void => {
    setQuery(next)
    setHighlightedIndex(0)
  }, [])
  const updateQuery = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    changeQuery(event.target.value)
  }, [changeQuery])
  const dismissToast = useCallback((): void => { setToast(null) }, [])

  if (!available) return null

  const show = (): void => {
    setSelectionFocus(false)
    triggerRef.current?.focus()
    setQuery('')
    setHighlightedIndex(null)
    focusIntent.current = 'enter'
    setPane(MAIN_PANE)
    setOpen(true)
    reload()
  }

  const close = (restoreFocus = false): void => {
    setOpen(false)
    setPane(MAIN_PANE)
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const closeAfterSelection = (): void => {
    setSelectionFocus(true)
    close(true)
  }

  const openDetail = (next: ModelMenuPaneRef): void => {
    focusIntent.current = 'enter'
    setPane({ kind: 'detail', pane: next })
  }

  /** Leave a detail pane for the main one, handing the keyboard back to the row that opened it. */
  const back = (from: ModelMenuPaneRef): void => {
    focusIntent.current = from
    setPane(MAIN_PANE)
  }

  const controls: ModelMenuControls = {
    locked: locked || busy,
    dismiss: () => {
      close()
      triggerRef.current?.focus()
    },
    reportFailure: (message) => { setToast({ seq: ++toastSeq.current, text: message }) },
  }

  /** Step through the panel's rows. */
  const moveFocus = (offset: number): void => {
    stepFocus(Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? []), offset)
  }

  /** Move to the next or previous section's entry point, wrapping inside the panel. */
  const moveSection = (offset: number): void => {
    stepFocus(Array.from(menuRef.current?.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])') ?? [])
      .filter(stop => stop.tabIndex >= 0), offset)
  }

  /** Move between the effort levels without choosing one. */
  const moveEffort = (offset: number): boolean => {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || focused.dataset.modelMenuEffort === undefined) return false
    const levels = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[data-model-menu-effort]:not([disabled])') ?? [])
    const at = levels.findIndex(level => level === focused)
    levels[(at + offset + levels.length) % levels.length]?.focus()
    return true
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing || !open) return
    if (pane.kind === 'detail') {
      // A detail pane holds plugin controls: Escape and Shift+Tab leave it, Tab closes the panel.
      if (event.key === 'Escape' || (event.key === 'Tab' && event.shiftKey)) {
        event.preventDefault()
        back(pane.pane)
      } else if (event.key === 'Tab') {
        event.preventDefault()
        close(true)
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        moveFocus(event.key === 'ArrowDown' ? 1 : -1)
      }
      return
    }
    // The group menu takes the keys while it holds focus: arrows move within it, and Left, Escape, and Tab return to its row.
    const flyoutNode = routesRef.current
    if (flyoutNode !== null && flyoutNode.contains(document.activeElement)) {
      if (event.key === 'Escape' || event.key === 'ArrowLeft' || event.key === 'Tab') {
        event.preventDefault()
        leaveRoutes()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        stepFocus(Array.from(flyoutNode.querySelectorAll<HTMLElement>(ROW_SELECTOR)), event.key === 'ArrowDown' ? 1 : -1)
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (routesFlyout === null) close(true)
      else setRoutesFlyout(null)
      return
    }
    if (event.key === 'ArrowRight' && event.target === routeToggleRef.current && routesFlyout === null) {
      event.preventDefault()
      openRoutes(true)
      return
    }
    const inSearch = showSearch && event.target === searchRef.current
    if (inSearch && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      if (!busy && visibleModels.length > 0) {
        const direction = event.key === 'ArrowDown' ? 1 : -1
        setHighlightedIndex((activeModelIndex + direction + visibleModels.length) % visibleModels.length)
      }
      return
    }
    if (inSearch && event.key === 'Enter') {
      event.preventDefault()
      const highlighted = visibleModels[activeModelIndex]
      if (!busy && highlighted !== undefined) choose(highlighted, false)
      return
    }
    // Tab walks the sections and keeps the browser's traversal out while the panel is open.
    if (event.key === 'Tab') {
      event.preventDefault()
      moveSection(event.shiftKey ? -1 : 1)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && moveEffort(event.key === 'ArrowRight' ? 1 : -1)) {
      event.preventDefault()
    }
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    // Clicking explanation text can clear focus without leaving its page.
    if (pane.kind === 'detail' && event.relatedTarget === null) return
    if (rootRef.current?.contains(event.relatedTarget) === true
      || menuRef.current?.contains(event.relatedTarget) === true
      || routesRef.current?.contains(event.relatedTarget) === true) return
    close()
  }

  const settleSelection = (result: Awaited<ReturnType<ModelSelectInjected['select']>>, keepOpen: boolean): void => {
    if (result === undefined) return
    if (result.ok) {
      if (!keepOpen && rootRef.current !== null) closeAfterSelection()
      return
    }
    focusIntent.current = null
    const { error } = result
    toastSeq.current += 1
    setToast({
      seq: toastSeq.current,
      text: error.code === 'session/writer-held'
        ? t('error.sessionInUse')
        : t('error.action', { message: `${error.code}: ${error.message}` }),
    })
  }

  /**
   * Where the keyboard goes once a choice that keeps the panel open settles:
   * back to the search field a pointer choice left it on, or to the control
   * the keyboard chose with. A control the choice disables cannot hold focus
   * meanwhile, so the trigger holds it, without a ring.
   */
  const settleFocus = (control: 'model' | 'effort' | 'route'): void => {
    const active = document.activeElement
    if (active === searchRef.current && searchRef.current !== null) {
      focusIntent.current = 'search'
      return
    }
    if (menuRef.current?.contains(active) !== true && routesRef.current?.contains(active) !== true) return
    focusIntent.current = control
    setSelectionFocus(true)
    triggerRef.current?.focus()
  }

  /** Send a selection; the panel closes once it lands, unless `keepOpen` names the control that made the choice. */
  const submit = (selection: ModelSelection, keepOpen?: 'model' | 'effort'): void => {
    lastActionRef.current = 'select'
    if (keepOpen !== undefined) {
      settleFocus(keepOpen)
    } else {
      // Disabled rows cannot retain focus while a selection is pending.
      setSelectionFocus(true)
      triggerRef.current?.focus()
    }
    void select(selection).then((result) => { settleSelection(result, keepOpen !== undefined) })
  }

  const choose = (selection: ModelSelection, keepOpen: boolean): void => {
    // The group menu lists the choices of the model in use.
    setRoutesFlyout(null)
    if (state.current?.provider === selection.provider && state.current.model === selection.model) {
      if (!keepOpen) closeAfterSelection()
      return
    }
    submit(selection, keepOpen ? 'model' : undefined)
  }

  const chooseEffort = (effort: string | undefined): void => {
    if (state.current === null || effectiveEffort === effort) return
    submit({
      provider: state.current.provider,
      model: state.current.model,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }, 'effort')
  }

  type Choice = (typeof choices)[number]

  /** The routes a model offers a choice between, if any. */
  const routesOf = (model: Choice['model']): NonNullable<Choice['model']['routes']> | undefined =>
    model.routes !== undefined && model.routes.length > 0 ? model.routes : undefined

  /** Open the group menu beside the panel, on whichever side has room, level with the group row. */
  const openRoutes = (keyboard: boolean): void => {
    const toggle = routeToggleRef.current
    const panel = menuRef.current
    if (toggle === null || panel === null) return
    const card = panel.getBoundingClientRect()
    const right = card.right + 6
    const left = right + FLYOUT_WIDTH <= window.innerWidth - 12 ? right : Math.max(12, card.left - 6 - FLYOUT_WIDTH)
    const row = toggle.getBoundingClientRect()
    setRoutesFlyout({ left, top: row.top - 4, bottom: row.bottom + 4, keyboard })
  }

  /** Close the group menu and give the keyboard back to the group row. */
  const leaveRoutes = (): void => {
    setRoutesFlyout(null)
    routeToggleRef.current?.focus()
  }

  /** Pin the current model's route and close the group menu; an unchanged route only closes it. */
  const pickRoute = (choice: Choice, route: string | null): void => {
    settleFocus('route')
    if ((choice.model.route ?? null) === route) {
      setRoutesFlyout(null)
      return
    }
    setPendingRoute({ route })
    void setRoute(choice.group.id, choice.model.id, route).then((result) => {
      setPendingRoute(null)
      if (result.ok) {
        setRoutesFlyout(null)
        return
      }
      setToast({ seq: ++toastSeq.current, text: t('error.route', { message: result.error.message }) })
    })
  }

  /** Automatic routing, then each route, as radio rows; the checked row is the route in use. */
  const routeRows = (choice: Choice, offered: NonNullable<Choice['model']['routes']>) => [
    { id: null, name: t('route.auto'), detail: t('route.autoDetail') },
    ...offered,
  ].map((option) => {
    const checked = (choice.model.route ?? null) === option.id
    return (
      <button
        key={option.id ?? ''}
        type="button"
        role="menuitemradio"
        aria-checked={checked}
        tabIndex={checked ? 0 : -1}
        className={clsx(css.option, checked && css.selected)}
        disabled={busy || pendingRoute !== null}
        onClick={() => { pickRoute(choice, option.id) }}
      >
        <span className={css.optionCopy}>
          <span className={css.modelName}>{option.name}</span>
          {option.detail === undefined ? null : <span className={css.routeDetail}>{option.detail}</span>}
        </span>
        <span className={css.check}>
          {pendingRoute?.route === option.id ? <StateDot state="ongoing" /> : checked ? <IconCheckOutlineRegular /> : null}
        </span>
      </button>
    )
  })

  const waiting = currentChoice === undefined && state.status === 'loading'
  const modelLabel = waiting
    ? t('trigger.loading')
    : currentChoice?.model.name
      ?? t('trigger.fallback')
  const showTeam = teamEnabled && !waiting
  const modelsIcon = <IconDataOutlineRegular size={16} />
  const triggerLabel = effortLabel === undefined ? modelLabel : `${modelLabel} · ${effortLabel}`
  const triggerDescription = showTeam ? `${triggerLabel} · ${t('trigger.team')}` : triggerLabel
  let triggerAria: string
  if (waiting) triggerAria = modelLabel
  else if (currentChoice === undefined) triggerAria = showTeam ? triggerDescription : t('trigger.selectAria')
  else if (showTeam || effortLabel === undefined) triggerAria = t('trigger.aria', { model: triggerDescription })
  else triggerAria = t('trigger.ariaEffort', { model: modelLabel, effort: effortLabel })
  const renderModelLabel = (
    provider: ModelLabelOwner['provider'], model: ModelLabelOwner['model'],
    placement: ModelLabelOwner['placement'], selected: boolean,
  ) => {
    // A model row sets the multiplier apart from the name; the trigger keeps the whole name.
    const split = placement === 'option' ? splitMultiplier(model.name) : { name: model.name }
    const badge = model.badge === undefined
      ? null
      : <Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag>
    return (
      <span data-provider-id={provider.id} data-model-id={model.id}>
        {renderSlot('conversation.input.model.label', {
          provider, model, placement, selected,
        }, {
          fallback: badge === null && split.multiplier === undefined
            ? model.name
            : <DecoratedName name={split.name} multiplier={split.multiplier} badge={badge} badgeFirst={placement === 'trigger'} />,
        })}
      </span>
    )
  }

  const routes = currentChoice === undefined ? undefined : routesOf(currentChoice.model)
  const currentRoute = routes?.find(route => route.id === currentChoice?.model.route)
  const routeName = currentRoute?.name ?? t('route.auto')
  const routeDetail = currentRoute === undefined ? t('route.autoDetail') : currentRoute.detail
  const effortRoving = effortChoices.find(level => level.effort === effectiveEffort)?.key ?? effortChoices[0]?.key
  const grouped = groups.length > 1
  let modelIndex = 0

  const modelRow = (group: (typeof filteredGroups)[number], model: Choice['model']) => {
    const index = modelIndex++
    const selected = state.current?.provider === group.id && state.current.model === model.id
    const vendor = modelVendor(model)
    const tile: CSSProperties | undefined = vendor === undefined ? undefined : { '--dsh-model-tile': vendor.color } as CSSProperties
    return (
      <button
        ref={(node) => { modelRefs.current[index] = node }}
        type="button"
        role="menuitemradio"
        data-model-menu-model=""
        aria-checked={selected}
        id={`${id}-model-${index}`}
        tabIndex={showSearch || index !== activeModelIndex ? -1 : 0}
        onFocus={() => { setHighlightedIndex(index) }}
        data-highlighted={index === activeModelIndex ? '' : undefined}
        className={clsx(css.option, css.modelOption, selected && css.selected, index === activeModelIndex && css.optionActive)}
        onMouseMove={busy || index === activeModelIndex ? undefined : () => {
          if (showSearch) setHighlightedIndex(index)
          else modelRefs.current[index]?.focus()
        }}
        key={`${group.id}\u0000${model.id}`}
        title={model.name}
        disabled={busy}
        // A keyboard activation reports no clicks.
        onClick={(event) => { choose({ provider: group.id, model: model.id }, event.detail !== 0) }}
      >
        <span className={css.tile} style={tile} aria-hidden="true">
          {vendor === undefined
            ? modelInitial(model.name)
            : <svg className={css.mark} viewBox="0 0 24 24"><path d={vendor.mark} fill="currentColor" /></svg>}
        </span>
        <span className={css.optionCopy}>
          <span className={css.modelName}>{renderModelLabel(group.provider, model, 'option', selected)}</span>
        </span>
        {vendor === undefined ? null : <span className={css.vendor} aria-hidden="true">{vendor.name}</span>}
        <span className={css.check}>
          {pending?.provider === group.id && pending.model === model.id
            ? <StateDot state="ongoing" />
            : selected ? <IconCheckOutlineRegular /> : null}
        </span>
      </button>
    )
  }

  return (
    <div
      ref={rootRef}
      className={css.root}
      onKeyDown={onRootKeyDown}
      onBlur={onBlur}
      onMouseDown={(event) => {
        // WebKit blurs a focused row before click unless the button's mousedown
        // keeps focus. Pressing non-focusable panel content (a section label,
        // padding, status text) would move focus to the body and close the
        // panel through onBlur; other focusable controls, which plugin options
        // may render, keep their default focus, and a detail pane keeps the
        // default so its prose stays selectable.
        // A text target has no `closest`, so it matches neither test.
        const target = event.target as Partial<Element>
        if (target.closest?.('button') != null
          || (pane.kind !== 'detail'
            && (menuRef.current?.contains(event.target as Node) === true || routesRef.current?.contains(event.target as Node) === true)
            && target.closest?.('a[href], input, select, textarea, [role="button"], [contenteditable], [tabindex]') === null)
        ) event.preventDefault()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={clsx(css.trigger, showTeam && css.teamMode)}
        style={anchorStyle}
        aria-label={triggerAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        title={triggerDescription}
        aria-busy={busy}
        data-selection-focus={selectionFocus ? '' : undefined}
        onBlur={() => { setSelectionFocus(false) }}
        disabled={locked}
        onClick={() => {
          if (open) {
            close(true)
          } else {
            show()
          }
        }}
      >
        <span className={css.triggerIcon}>
          {showTeam
            ? renderSlot('conversation.input.model.teamIcon', { size: 16 }, { fallback: modelsIcon })
            : modelsIcon}
        </span>
        <span className={css.triggerLabel}>
          {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'trigger', true)}
        </span>
        {showTeam && <span className={css.teamIcon}>{renderSlot('conversation.input.model.teamIcon', { size: 14 })}</span>}
        {effortLabel !== undefined && <span className={css.triggerCaption}>{effortLabel}</span>}
        {busy
          ? <StateDot state="ongoing" />
          : <IconChevronDownOutlineRegular className={clsx(css.chevron, open && css.chevronOpen)} />}
      </button>

      {/* Portaled to the application document's body so the sidebar and
          column overflow clips cannot crop the panel; synthetic events still
          bubble through this React subtree, keeping onKeyDown/onBlur live. */}
      {open && <Portal>
        <MenuSurface
          ref={menuRef}
          data-model-menu=""
          tabIndex={pane.kind === 'detail' ? -1 : undefined}
          id={`${id}-menu`}
          className={clsx(css.menu, pane.kind === 'detail' && css.settingsMenu)}
          style={anchorStyle}
          role="dialog"
          aria-label={pane.kind === 'detail' ? pane.pane.title : t('menu.aria')}
          aria-busy={state.status === 'loading' || busy}
        >
          {pane.kind === 'main' && (
            <>
              {showSearch && <div className={css.searchRow}>
                <Input
                  ref={searchRef}
                  className={clsx(css.search, query !== '' && css.searchWithQuery)}
                  icon={<IconSearchOutlineRegular size={14} />}
                  type="text"
                  role="searchbox"
                  aria-label={t('search.placeholder')}
                  aria-controls={`${id}-models`}
                  aria-activedescendant={activeModelIndex < 0 ? undefined : `${id}-model-${activeModelIndex}`}
                  placeholder={t('search.placeholder')}
                  value={query}
                  readOnly={busy}
                  onChange={updateQuery}
                />
                {query !== '' && (
                  <button
                    type="button"
                    className={css.searchClear}
                    aria-label={t('search.clear')}
                    tabIndex={-1}
                    disabled={busy}
                    onClick={() => {
                      changeQuery('')
                      searchRef.current?.focus()
                    }}
                  >
                    <IconCloseFillRegular />
                  </button>
                )}
              </div>}
              {state.status === 'loading' && (
                <div className={css.status}>{t('status.loading')}</div>
              )}
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('retry')}</button>
                </div>
              )}
              {state.failures.map(failure => (
                <div className={css.warning} key={failure.id}>
                  <span>{t('warning.groupLoad', { name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name, message: failure.message })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('retry')}</button>
                </div>
              ))}
              {!grouped && filteredGroups.length > 0 && (
                <div className={css.sectionLabel} aria-hidden="true">{t('menu.model')}</div>
              )}
              <div
                ref={groupsRef}
                id={`${id}-models`}
                className={clsx(css.groups, 'scrollable')}
                role="menu"
                aria-label={t('menu.model')}
                hidden={filteredGroups.length === 0}
              >
                {grouped
                  ? filteredGroups.map(group => (
                    <MenuGroup key={group.id} label={group.provider.name}>
                      {group.models.map(model => modelRow(group, model))}
                    </MenuGroup>
                  ))
                  : filteredGroups.flatMap(group => group.models.map(model => modelRow(group, model)))}
              </div>
              {state.status === 'ready' && filteredGroups.length === 0 && (
                <div className={css.empty} role="status">{t(choices.length === 0 ? 'empty.models' : 'search.empty')}</div>
              )}

              {currentChoice !== undefined && reasoning !== undefined && (
                <section className={css.section} aria-labelledby={`${id}-effort`}>
                  <div id={`${id}-effort`} className={css.sectionLabel}>{t('menu.effort')}</div>
                  {effortChoices.length === 0
                    ? <div className={css.empty}>{t('empty.efforts')}</div>
                    : (
                      <div role="radiogroup" aria-labelledby={`${id}-effort`} className={css.segments}>
                        {effortChoices.map((level) => {
                          const checked = effectiveEffort === level.effort
                          const sending = pending !== null && pending.provider === state.current?.provider
                            && pending.model === state.current.model && pending.reasoningEffort === level.effort
                          return (
                            <button
                              key={level.key}
                              type="button"
                              role="radio"
                              aria-checked={checked}
                              aria-busy={sending || undefined}
                              tabIndex={level.key === effortRoving ? 0 : -1}
                              data-model-menu-effort={level.key}
                              className={clsx(css.segment, checked && css.segmentChecked)}
                              disabled={busy}
                              onClick={() => { chooseEffort(level.effort) }}
                            >
                              {sending ? <StateDot state="ongoing" /> : null}
                              <span className={css.segmentLabel}>{level.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                </section>
              )}

              {currentChoice !== undefined && routes !== undefined && (
                <section className={css.section}>
                  <button
                    ref={routeToggleRef}
                    type="button"
                    className={clsx(css.routeToggle, routesFlyout !== null && css.routeToggleOpen)}
                    data-model-menu-cell="route"
                    aria-haspopup="menu"
                    aria-expanded={routesFlyout !== null}
                    aria-controls={routesFlyout === null ? undefined : `${id}-routes`}
                    disabled={busy || pendingRoute !== null}
                    onClick={(event) => {
                      // A keyboard activation reports no clicks; it hands the menu the keyboard.
                      if (routesFlyout === null) openRoutes(event.detail === 0)
                      else setRoutesFlyout(null)
                    }}
                  >
                    <span className={css.routeCopy}>
                      <span className={css.routeLabel}>{t('menu.route')}</span>
                      <span className={css.routeValue}>
                        <span className={css.routeName}>{routeName}</span>
                        {routeDetail === undefined ? null : <span className={css.routeValueDetail}>{` · ${routeDetail}`}</span>}
                      </span>
                    </span>
                    <IconChevronRightOutlineRegular className={css.routeChevron} aria-hidden="true" />
                  </button>
                </section>
              )}

              <div className={css.options} role="menu" aria-label={t('menu.options')}>
                {renderSlot('conversation.input.model.options', { ...controls, openPane: openDetail })}
              </div>
            </>
          )}

          {pane.kind === 'detail' && (
            <div className={clsx(css.groups, 'scrollable')}>
              {renderSlot('conversation.input.model.pane', controls, { entryKey: pane.pane.key })}
            </div>
          )}
        </MenuSurface>
      </Portal>}
      {open && pane.kind === 'main' && routesFlyout !== null && currentChoice !== undefined && routes !== undefined && <Portal>
        <MenuSurface
          ref={routesRef}
          id={`${id}-routes`}
          role="menu"
          aria-label={t('route.aria', { model: currentChoice.model.name })}
          className={clsx(css.menu, css.flyout)}
          style={flyoutStyle(routesFlyout, window.innerHeight)}
        >
          {routeRows(currentChoice, routes)}
        </MenuSurface>
      </Portal>}
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          anchor={rootRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null}
          onDone={dismissToast}
        />
      )}
    </div>
  )
}
