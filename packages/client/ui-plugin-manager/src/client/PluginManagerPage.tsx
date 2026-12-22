/**
 * Global plugin management: grouped cards for official configuration and
 * optional bundles, the Installed group's cards for the profile's bundles,
 * their row switches, the install dialog with its guide and folded pnpm
 * output, the uninstall confirmation, and the toasts an action's outcome
 * becomes. A bundle's page lists the rows it contributes as the Host runs
 * them; a plugin's configuration renders on its own page through the slots
 * the page declares.
 */

import {
  Fragment, useCallback, useEffect, useId, useMemo, useRef, useState,
  type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react'
import type { PluginInstallFailureKind } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, IconCheckCircleFillRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineMedium,
  IconChevronRightOutlineRegular, IconCloseOutlineMedium,
  IconDownloadOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular,
  IconSearchOutlineRegular, IconWarningOutlineRegular, Input, Menu, MenuItemButton, Modal,
  PluginArtworkDefault, PluginArtworkLoop, PluginArtworkSearch, PluginArtworkSubagent, PluginArtworkTerminal,
  SegmentedControl, SegmentedTabs, type SegmentedTab, StateDot, Switch, Tag, TerminalBlock, Toast, Tooltip,
  type IconProps, type StateDotState, type TerminalBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientEntryState } from '@deepseek-ai/dsh-client-modules/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { DESKTOP_ONLY_BUNDLES, EXTENSION_BUNDLES, HIDDEN_BUNDLES, MORE_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { localizedValues, TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { createNavigationStore } from './navigation-store.ts'
import type { PluginHeaderLayoutFace } from './header-scroll.ts'
import { rowConfigKey, type OfficialItem, type SettingsSectionItem } from './config-ledger.ts'
import type { PluginManagerLocaleKey } from './locales.ts'
import {
  bundleBusy, isInstallPending, rowKey, updateCandidate,
  type InstallInputError, type InstallState, type InstallSubject, type PackageRow, type PackageView,
  type PluginManagerFace, type VersionCheck,
} from './manager-store.ts'
import { managementText, noticeText, packageText, restartText, rowText, type Translate } from './presentation.ts'
import type { PluginPackageRef, PluginRowRef, PluginsSubject, PluginTabSubpage } from './slot-contract.ts'
import type { ConfigPageForm } from './slot-contract.ts'
import { UpdateDialog, VersionSection } from './versions.tsx'
import { BuildApproval } from './BuildApproval.tsx'
import { BundleDetailSection } from './BundleDetailSection.tsx'
import { ClientSyncNotice } from './ClientSyncNotice.tsx'
import { FailureNotice } from './FailureNotice.tsx'
import css from './PluginManagerPage.module.css'

/** Full component props assembled by the main slot renderer. */
export type PluginManagerPageProps =
  PropsRuntime<'main'>
  & PropsLocale<'pluginManager'>
  & PropsRenderSlots<
    | 'plugins.item' | 'plugins.item.control' | 'plugins.bundle.config' | 'plugins.row.config' | 'plugins.bundle.activation'
    | 'plugins.add.actions'
    | 'plugins.detail.actions' | 'plugins.detail.badge' | 'plugins.detail.section'
  >
  & PropsRenderFactories
  & InjectFace<PluginManagerFace & PluginHeaderLayoutFace>
  & InjectFace<ClientSyncFace>
  & InjectFace<PluginInstalledFace>
  & PropsStore<ReturnType<typeof createNavigationStore>>

/** The Installed plugins page's link to the plugin center. */
export interface PluginInstalledFace {
  /** Open the plugin center; the empty list offers it while a plugin contributes a center tab. */
  readonly openCenter: () => void
}


/** Props of the plugin center: the tabs other plugins contribute through `plugins.tab`, such as Discover. */
export type PluginCenterPageProps =
  PropsRuntime<'main'>
  & PropsLocale<'pluginManager'>
  & PropsRenderSlots<'plugins.tab'>
  & InjectFace<PluginManagerFace & PluginHeaderLayoutFace & PluginCenterFace>
  & PropsStore<ReturnType<typeof createNavigationStore>>

/** The plugin center's link to the Installed plugins page. */
export interface PluginCenterFace {
  /**
   * Open a bundle's page on the Installed plugins page.
   * @param packageName - npm package name of the bundle.
   */
  readonly openInstalledPackage: (packageName: string) => void
}

/** This page's client plugin synchronization, read from the page's module system. */
export interface ClientSyncFace {
  readonly hooks: { readonly clientSync: ObservableSnapshot<ClientEntryState> }
  /** Retry the latest client graph without changing the Host composition. */
  readonly retryClient: () => void
}

/** The page's slot renderer, narrowed to the configuration slots. */
type RenderConfig = PluginManagerPageProps['renderSlot']
type ResolveText = PluginManagerFace['resolveText']
type RenderFactory = PluginManagerPageProps['renderFactorySlot']

type RowPhase = NonNullable<PackageRow['phase']>

/** The primary action installs; the adjacent menu offers every add-plugin path. */
function AddPluginMenu({ t, disabled, openInstall, renderSlot }: {
  readonly t: Translate
  readonly disabled: boolean
  readonly openInstall: () => void
  readonly renderSlot: RenderConfig
}): ReactNode {
  const [open, setOpen] = useState(false)
  const onDismiss = useCallback((): void => { setOpen(false) }, [])
  const addPlugin = useCallback((): void => { onDismiss(); openInstall() }, [onDismiss, openInstall])
  const toggleMenu = useCallback((): void => { setOpen(value => !value) }, [])
  const openMenuOnArrowDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (!open && event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) }
  }, [open])
  return (
    <span className={css.addGroup} role="group" aria-label={t('addPlugin')}>
      <Tooltip label={t('addPlugin')} side="bottom" delayMs={500} focusDelayMs={500} portal disabled={disabled}>
        <Button variant="primary" size="sm" className={css.addPrimary} icon={<IconPlusOutlineRegular size={13} />}
          aria-label={t('addPlugin')} disabled={disabled} onClick={addPlugin}>
          <span className={css.toolbarLabel}>{t('addPlugin')}</span>
        </Button>
      </Tooltip>
      <Menu open={open} onClose={onDismiss} align="end" portal autoFocus listClassName={css.addMenu}
        anchor={(
          <Button variant="primary" size="sm" className={css.addMore}
            disabled={disabled} aria-label={t('chooseAddMethod')} aria-haspopup="menu" aria-expanded={open}
            onClick={toggleMenu}
            onKeyDown={openMenuOnArrowDown}>
            <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
          </Button>
        )}>
        <MenuItemButton icon={<IconDownloadOutlineRegular size={14} />} onSelect={addPlugin}>
          <span className={css.addMenuItem}>
            <span>{t('installExisting')}</span>
            <span className={css.addMenuDescription}>{t('installExistingDescription')}</span>
          </span>
        </MenuItemButton>
        {renderSlot('plugins.add.actions', { onDismiss })}
      </Menu>
    </span>
  )
}

/** How long the list marks a package an install just enabled. */
const HIGHLIGHT_MS = 2_400

/**
 * Whether any plugin row this bundle's patch declares is running.
 *
 * A default-hidden bundle's rows may run without the profile selecting it, for example through
 * `cordis.patch.yml`; that run state is the effective enablement the lists offer.
 * @param pkg - the bundle as the Host reports it.
 * @returns whether at least one declared row runs.
 */
function rowsRunning(pkg: PackageView): boolean {
  return pkg.rows.some(row => row.enabled)
}

/**
 * Where an official bundle sits on the Official tab: the `EXTENSION_BUNDLES` in their order, then the bundles neither
 * list ranks, then the held-back `MORE_BUNDLES` in theirs, so Codex and Claude Code stay last.
 * @param name - the bundle's package name.
 * @returns the rank; bundles of equal rank keep the order the Host reported.
 */
function optionalBundleRank(name: string): number {
  const ranked = EXTENSION_BUNDLES.indexOf(name)
  if (ranked >= 0) return ranked
  const heldBack = MORE_BUNDLES.indexOf(name)
  return heldBack < 0 ? EXTENSION_BUNDLES.length : EXTENSION_BUNDLES.length + 1 + heldBack
}

/**
 * Order the official bundles as the Official tab shows them.
 * @param packages - the official bundles the Host offers.
 * @returns the bundles in display order.
 */
function orderOptionalBundles(packages: readonly PackageView[]): PackageView[] {
  return [...packages].sort((a, b) => optionalBundleRank(a.name) - optionalBundleRank(b.name))
}

/** The Installed plugins page's tabs: the bundles the user added, the official bundles, and the built-in settings pages. */
type ListTab = 'mine' | 'official' | 'builtin'

const LIST_TAB_KEYS = {
  mine: 'tabMine',
  official: 'tabOfficial',
  builtin: 'tabBuiltin',
} satisfies Record<ListTab, PluginManagerLocaleKey>

/** The tabs in display order. */
const LIST_TABS = Object.keys(LIST_TAB_KEYS) as readonly ListTab[]

function isListTab(value: string): value is ListTab {
  return (LIST_TABS as readonly string[]).includes(value)
}

/** The status filter over one tab's bundles; `problem` is offered only while a bundle has one. */
type ListFilter = 'all' | 'on' | 'off' | 'update' | 'problem'

const LIST_FILTER_KEYS = {
  all: 'filterAll',
  on: 'filterOn',
  off: 'filterOff',
  update: 'filterUpdate',
  problem: 'filterProblem',
} satisfies Record<ListFilter, PluginManagerLocaleKey>

/** Where an added bundle came from, as its row names it. */
type SourceKind = 'npm' | 'git' | 'local'

const SOURCE_KEYS = {
  npm: 'sourceNpm',
  git: 'sourceGit',
  local: 'sourceLocal',
} satisfies Record<SourceKind, PluginManagerLocaleKey>

/**
 * Name an added bundle's source from its installed spec; official bundles ship with the app and name none.
 * @param pkg - the bundle as the Host reports it.
 * @returns the source kind, or undefined for an official bundle.
 */
function sourceKind(pkg: PackageView): SourceKind | undefined {
  if (pkg.official) return undefined
  const spec = pkg.source ?? pkg.installTarget?.spec ?? ''
  if (spec.startsWith('link:') || spec.startsWith('file:')) return 'local'
  return spec.startsWith('git+') ? 'git' : 'npm'
}

/** Whether a bundle's row reports a problem: a Host error, a failed row, or a selected bundle that is not running. */
function hasProblem(pkg: PackageView): boolean {
  const status = packageStatus(pkg)
  return status === 'problem' || status === 'not-running'
}

/** The rows that need attention lead: problems, then updates, then enabled bundles, then the rest. */
function listRank(pkg: PackageView, newer: string | undefined): number {
  if (hasProblem(pkg)) return 0
  if (newer !== undefined) return 1
  return pkg.enabled ? 2 : 3
}

/** Whether each filter keeps a bundle, given the newer version it offers. */
const FILTER_MATCHES = {
  all: () => true,
  on: pkg => pkg.enabled,
  off: pkg => !pkg.enabled,
  update: (_pkg, newer) => newer !== undefined,
  problem: pkg => hasProblem(pkg),
} satisfies Record<ListFilter, (pkg: PackageView, newer: string | undefined) => boolean>

/** The page's tab list: one roving tab stop, with Left/Right and Home/End moving the selection. */
function ListTabs({ id, value, counts, t, onChange }: {
  readonly id: string
  readonly value: ListTab
  readonly counts: Readonly<Record<ListTab, number>>
  readonly t: Translate
  readonly onChange: (tab: ListTab) => void
}): ReactNode {
  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + LIST_TABS.length - 1) % LIST_TABS.length; break
      case 'ArrowRight': next = (index + 1) % LIST_TABS.length; break
      case 'Home': next = 0; break
      case 'End': next = LIST_TABS.length - 1; break
      default: return
    }
    event.preventDefault()
    const tab = LIST_TABS[next] as ListTab
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next).focus()
    onChange(tab)
  }
  return (
    <div role="tablist" aria-label={t('tabsLabel')} className={css.listTabs}>
      {LIST_TABS.map((tab, index) => (
        <button key={tab} type="button" role="tab" id={`${id}-${tab}`} aria-controls={`${id}-${tab}-panel`}
          aria-selected={value === tab} tabIndex={value === tab ? 0 : -1} className={css.listTab}
          onClick={() => { onChange(tab) }} onKeyDown={(event) => { onKeyDown(event, index) }}>
          {t(LIST_TAB_KEYS[tab])}
          <span className={css.listTabCount}>{counts[tab]}</span>
        </button>
      ))}
    </div>
  )
}

/** How long a toast holds: long enough to read a failure that names what broke. */
function toastHoldMs(text: string): number {
  return Math.min(8_000, Math.max(3_000, text.length * 80))
}

const PHASE_KEYS = {
  pending: 'rowPhasePending',
  loading: 'rowPhaseLoading',
  active: 'rowPhaseActive',
  failed: 'rowPhaseFailed',
  unloading: 'rowPhaseUnloading',
} satisfies Record<RowPhase, PluginManagerLocaleKey>

/** Status dot naming a root-fiber phase; loading and unloading are live transitions. */
const PHASE_STATES = {
  pending: 'idle',
  loading: 'ongoing',
  active: 'done',
  failed: 'error',
  unloading: 'ongoing',
} satisfies Record<RowPhase, StateDotState>

/** The count line over a pack's components: the total, then only the states that occur. */
function partsSummary(rows: readonly PackageRow[], t: Translate): string {
  const failed = rows.filter(row => row.phase === 'failed').length
  const off = rows.filter(row => !row.enabled).length
  const running = rows.filter(row => row.enabled && row.phase === 'active').length
  return [
    t('partsCountTotal', { count: String(rows.length) }),
    ...running > 0 ? [t('partsCountRunning', { count: String(running) })] : [],
    ...off > 0 ? [t('partsCountOff', { count: String(off) })] : [],
    ...failed > 0 ? [t('partsCountFailed', { count: String(failed) })] : [],
  ].join(' · ')
}

/** Switching for a pack's rows: which rows have a write in flight, and the write. */
interface RowToggles {
  readonly busy: (row: PackageRow) => boolean
  readonly onSetEnabled: (row: PackageRow, enabled: boolean) => void
}

/** Configuration for a pack's rows: which rows registered a page of their own, and opening it. */
interface RowConfigure {
  readonly has: (row: PackageRow) => boolean
  readonly open: (row: PackageRow) => void
}

/** Rows beyond this count get a filter box above the list. */
const ROW_FILTER_THRESHOLD = 10

/** The size the 36-viewBox plugin artwork renders at inside a card's 40px frame. */
const CARD_ARTWORK_SIZE = 30

/** The size the artwork renders at inside a row's 40px frame. */
const ROW_ARTWORK_SIZE = 30

/** The size the artwork renders at inside a detail page's 56px overview frame. */
const OVERVIEW_ARTWORK_SIZE = 38

/** The artwork of the official plugins that registered their configuration, by registration id. */
const ITEM_ARTWORK = new Map<string, (props: IconProps) => ReactNode>([
  ['shell', PluginArtworkTerminal],
  ['agent-loop', PluginArtworkLoop],
  ['subagent', PluginArtworkSubagent],
  ['web-search', PluginArtworkSearch],
])

/** An official plugin's card and page artwork; plugins without their own get the default. */
function itemArtwork(id: string, icon: string | undefined, size = CARD_ARTWORK_SIZE): ReactNode {
  if (icon !== undefined && !ITEM_ARTWORK.has(id)) return <PackageArtwork src={icon} size={size} />
  const Artwork = ITEM_ARTWORK.get(id) ?? PluginArtworkDefault
  return <Artwork size={size} />
}

/** Manifest images remain isolated from the page DOM; a failed decode keeps the position's default artwork. */
function PackageArtwork({ src, row = false, size = row ? ROW_ARTWORK_SIZE : CARD_ARTWORK_SIZE }: {
  readonly src: string | undefined
  readonly row?: boolean
  readonly size?: number
}): ReactNode {
  const [failedSource, setFailedSource] = useState<string>()
  const Fallback = row ? PluginArtworkSubagent : PluginArtworkDefault
  return src === undefined || src === failedSource
    ? <Fallback size={size} />
    : <img className={css.packageImage} src={src} width={size} height={size} alt="" onError={() => { setFailedSource(src) }} />
}

/** A row's switch: locked, saying why, when the Host refuses to address the row through the profile patch. */
function RowSwitch({ row, title, t, busy, onSetEnabled }: {
  readonly row: PackageRow
  readonly title: string
  readonly t: Translate
  readonly busy: boolean
  readonly onSetEnabled: (row: PackageRow, enabled: boolean) => void
}): ReactNode {
  const locked = row.readOnlyReason !== undefined || row.entryId === undefined
  const change = useCallback((enabled: boolean): void => { onSetEnabled(row, enabled) }, [onSetEnabled, row])
  return (
    <Switch
      checked={row.enabled}
      label={t('partToggle', { name: title })}
      disabled={busy || locked}
      {...row.readOnlyReason === undefined ? {} : { title: managementText({ code: row.readOnlyReason }, t) }}
      onChange={change}
    />
  )
}

/** What a row's state line says: off, or the phase its fiber is in. */
function rowStateText(row: PackageRow, t: Translate): string {
  if (!row.enabled) return t('partOff')
  return row.phase === null ? t('rowStateIdle') : t(PHASE_KEYS[row.phase])
}

/** The dot beside a row: its fiber phase, or idle. */
function rowDotState(row: PackageRow): StateDotState {
  if (!row.enabled || row.phase === null) return 'idle'
  return PHASE_STATES[row.phase]
}

/** A Host metadata diagnostic does not change the package's management permissions. */
function MetadataError({ error, t }: { readonly error: string | undefined; readonly t: Translate }): ReactNode {
  return error === undefined ? null : <p className={css.reason} role="status" data-package-meta-error>{t('metadataError', { error })}</p>
}

/** A failed component keeps its current Host diagnostic beside its controls. */
function RuntimeError({ error, t }: { readonly error: string | undefined; readonly t: Translate }): ReactNode {
  return error === undefined ? null : <p className={css.reason} role="status" data-plugin-runtime-error>{t('reasonLabel')}: {error}</p>
}

/**
 * A pack's rows as a list in the order the pack declares them: a state dot,
 * the row id, one line saying its state, a configure control for a row that
 * registered a page, and, when the pack is on, a switch. A pack like base
 * carries close to a hundred rows, so a long list gets a filter.
 */
function RowsSection({ rows, t, resolveText, toggle, configure }: {
  readonly rows: readonly PackageRow[]
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly toggle?: RowToggles | undefined
  readonly configure?: RowConfigure | undefined
}): ReactNode {
  const [filter, setFilter] = useState('')
  // Rows display one language; matching covers every language a value carries.
  const rowIndex = useMemo(() => new TextSearchIndex(rows, row => ({
    fuzzy: [row.rowId, row.moduleName, ...localizedValues(row.meta?.title)],
    substring: localizedValues(row.meta?.description),
  })), [rows])
  const shown = rowIndex.search(filter).map(row => ({ row, ...rowText(row, resolveText) }))
  const editFilter = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setFilter(event.target.value) }, [])
  return (
    <section className={`${css.detailSection} ${css.panel}`} data-plugin-rows>
      <div className={css.sectionHead}>
        <h4 className={css.sectionTitle}>{t('partsLabel')}</h4>
        {rows.length === 0 ? null : <span className={css.sectionCount}>{partsSummary(rows, t)}</span>}
      </div>
      {rows.length === 0 ? <p className={css.status}>{t('partsEmpty')}</p> : null}
      {rows.length > ROW_FILTER_THRESHOLD
        ? (
          <Input
            type="search"
            className={css.partsFilter as string}
            placeholder={t('partsFilter')}
            aria-label={t('partsFilter')}
            value={filter}
            onChange={editFilter}
          />
        )
        : null}
      {rows.length > 0 && shown.length === 0 ? <p className={css.status}>{t('partsFilterEmpty')}</p> : null}
      {shown.length === 0
        ? null
        : (
          <ul className={css.rows}>
            {shown.map(({ row, title, description }) => (
              <li
                key={row.rowId}
                className={css.row}
                data-plugin-row={row.entryId ?? row.rowId}
                {...row.phase === 'failed' ? { 'data-state': 'failed' } : row.enabled ? {} : { 'data-state': 'off' }}
              >
                <div className={css.rowLine}>
                  <span className={css.rowIcon} aria-hidden="true"><PackageArtwork key={row.meta?.icon} src={row.meta?.icon} row /></span>
                  <div className={css.rowMain}>
                    {configure?.has(row) === true
                      ? (
                        <button type="button" className={css.rowOpen} aria-label={t('configureRow', { name: title })} onClick={() => { configure.open(row) }}>
                          <span className={css.rowId}>{title}</span>
                          <IconChevronRightOutlineRegular className={css.rowOpenIcon} aria-hidden="true" />
                        </button>
                      )
                      : <span className={css.rowId}>{title}</span>}
                    {description === undefined ? null : <span className={css.rowModule}>{description}</span>}
                    {title === row.rowId ? null : <code className={css.rowModule}>{row.rowId}</code>}
                    {title === row.moduleName ? null : <code className={css.rowModule}>{row.moduleName}</code>}
                  </div>
                  <span className={css.rowState}>
                    <StateDot state={rowDotState(row)} />
                    {rowStateText(row, t)}
                  </span>
                  {toggle === undefined
                    ? null
                    : <RowSwitch
                      row={row} title={title} t={t} busy={toggle.busy(row)}
                      onSetEnabled={toggle.onSetEnabled}
                    />}
                </div>
                <MetadataError error={row.meta?.error} t={t} />
                <RuntimeError error={row.diagnostic} t={t} />
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

/** Declared install source and versions; unavailable files retain their recorded dependency spec. */
/** Whether a bundle's page lists where it comes from: a bundle the profile neither installed nor offers has nothing to say. */
function showsSource(pkg: PackageView): boolean {
  return pkg.source !== undefined || pkg.installed || pkg.availability !== 'installation' || pkg.optional
}

function SourceSection({ pkg, t }: { readonly pkg: PackageView; readonly t: Translate }): ReactNode {
  if (!showsSource(pkg)) return null
  return (
    <section className={`${css.detailSection} ${css.panel}`} data-plugin-source>
      <h4 className={css.sectionTitle}>{t('sourceTitle')}</h4>
      <dl className={css.facts}>
        <div>
          <dt>{t('sourceSpec')}</dt>
          <dd>{pkg.source !== undefined ? <code>{pkg.source}</code> : pkg.availability === 'missing'
            ? t(pkg.installed ? 'statusMissingFiles' : 'sourceNotInstalled') : t('sourceBuiltIn')}</dd>
        </div>
        {pkg.version === undefined
          ? null
          : (
            <div>
              <dt>{t('sourceVersion')}</dt>
              <dd>{pkg.version}</dd>
            </div>
          )}
        {pkg.installTarget === undefined ? null : (
          <>
            <div>
              <dt>{t('sourceTargetSpec')}</dt>
              <dd><code>{pkg.installTarget.spec}</code></dd>
            </div>
            <div>
              <dt>{t('sourceTargetVersion')}</dt>
              <dd>{pkg.installTarget.version}</dd>
            </div>
          </>
        )}
      </dl>
    </section>
  )
}

/**
 * A bundle's enable switch on its card and its page: locked, saying why, for
 * one the Host protects; off and locked for one it cannot read.
 */
function EnableSwitch({ pkg, title, t, busy, onSetEnabled }: {
  readonly pkg: PackageView
  readonly title: string
  readonly t: Translate
  readonly busy: boolean
  readonly onSetEnabled: (enabled: boolean) => void
}): ReactNode {
  return (
    <span className={css.bundleToggle}>
      <span className={css.toggleProgress} role="status">
        <span className={css.progressAnnouncement}>{busy ? t('applyingChange', { name: title }) : ''}</span>
        {busy ? <StateDot state="ongoing" /> : null}
      </span>
      <Switch
        checked={pkg.enabled}
        label={t('enableToggle', { name: title })}
        disabled={busy || pkg.readOnlyReason !== undefined || (!pkg.enabled && pkg.error !== undefined
          && (pkg.error.code === 'unsupported-platform' || !(pkg.availability === 'missing' && pkg.installTarget !== undefined)))}
        {...pkg.readOnlyReason === undefined ? {} : { title: managementText({ code: pkg.readOnlyReason }, t) }}
        onChange={onSetEnabled}
      />
    </span>
  )
}

/** The status one card carries: running, off, not running because the Host skipped a selected bundle's layer, or another problem. */
type PackageStatus = 'running' | 'disabled' | 'not-running' | 'problem'

/** The tag each status shows beside the title on a card and on its page; running and off show none. */
const STATUS_TAG_KEYS = {
  'running': undefined,
  'disabled': undefined,
  'not-running': 'statusNotRunning',
  'problem': 'statusProblem',
} satisfies Record<PackageStatus, PluginManagerLocaleKey | undefined>

/** A selected bundle the Host reports an error for is not running when none of its rows has a live entry. */
function packageStatus(pkg: PackageView): PackageStatus {
  if (pkg.enabled && pkg.error !== undefined && pkg.rows.every(row => row.entryId === undefined)) return 'not-running'
  if (pkg.error !== undefined || (pkg.enabled && pkg.rows.some(row => row.phase === 'failed'))) return 'problem'
  return pkg.enabled ? 'running' : 'disabled'
}

/** The danger tag a status carries. */
function StatusTag({ status, t }: { readonly status: PackageStatus; readonly t: Translate }): ReactNode {
  const key = STATUS_TAG_KEYS[status]
  return key === undefined ? null : <Tag className={css.statusTag} tone="danger">{t(key)}</Tag>
}

/** The head every card shares: the artwork, the name that opens the page beside its tags, its one-liner, and what sits at the end. */
function CardHead({ title, t, onOpen, icon, tags, description, end }: {
  readonly title: string
  readonly t: Translate
  readonly onOpen: () => void
  readonly icon: ReactNode
  readonly tags?: ReactNode
  readonly description: ReactNode
  readonly end: ReactNode
}): ReactNode {
  const descriptionId = useId()
  return (
    <div className={css.cardHead}>
      <span className={css.cardIcon} aria-hidden="true">{icon}</span>
      <div className={css.cardMain}>
        <div className={css.titleRow}>
          <button type="button" className={`${css.cardTitle} ${css.cardOpen}`} aria-label={t('openDetail', { name: title })} aria-describedby={description === undefined ? undefined : descriptionId} onClick={onOpen}>{title}</button>
          {tags}
        </div>
        {description === undefined ? null : <span className={css.cardDesc} id={descriptionId}>{description}</span>}
      </div>
      <div className={css.cardEnd}>{end}</div>
    </div>
  )
}

/** The page header row; it owns the window drag over its own box. */
function PageHead({ children }: { readonly children: ReactNode }): ReactNode {
  return <header className={css.pageHead} data-window-drag>{children}</header>
}

/** First-read placeholders share the core configuration group's card and text-line layout. */
function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <section className={css.group} role="status" aria-label={label} data-plugin-loading>
      <div className={css.groupHead} aria-hidden="true">
        <span className={`${css.groupTitle} ${css.skeletonText} ${css.skeletonHeading}`}>
          <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
        </span>
      </div>
      <ul className={css.cards} aria-hidden="true">
        {[0, 1, 2, 3].map(index => (
          <li key={index} className={css.card}>
            <div className={css.cardHead}>
              <span className={`${css.cardIcon} ${css.skeletonFill} ${css.skeletonIcon}`} />
              <div className={css.cardMain}>
                <div className={css.titleRow}>
                  <span className={`${css.cardTitle} ${css.skeletonText} ${css.skeletonTitle}`}>
                    <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
                  </span>
                </div>
                <span className={`${css.cardDesc} ${css.skeletonText} ${css.skeletonDescription}`}>
                  <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
                </span>
              </div>
              <div className={`${css.cardEnd} ${css.skeletonActions}`} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The crumb row every detail page starts with: the page it leads back to, a separator, then this page's title. */
function DetailTop({ t, crumbLabel, crumbText, current, onBack }: {
  readonly t: Translate
  readonly crumbLabel: string
  readonly crumbText: string
  readonly current: string
  readonly onBack: () => void
}): ReactNode {
  return (
    <div className={css.detailTop} data-window-drag>
      <nav className={css.centerCrumbs} aria-label={t('centerCrumbs')}>
        <button type="button" className={css.crumb} aria-label={crumbLabel} onClick={onBack}>
          <IconChevronDownOutlineRegular className={css.crumbIcon} aria-hidden="true" />
          <span>{crumbText}</span>
        </button>
        <span className={css.crumbSeparator} aria-hidden="true" />
        <span className={css.crumbCurrent} aria-current="page">{current}</span>
      </nav>
    </div>
  )
}

/**
 * The card that opens every detail page: the artwork, the title with its tags over the identity line, the actions at
 * the end, then the one-liner and the problems the Host reports.
 */
function DetailOverview({ icon, title, tags, identity, actions, description, children }: {
  readonly icon: ReactNode
  readonly title: string
  readonly tags?: ReactNode
  readonly identity?: ReactNode
  readonly actions: ReactNode
  readonly description: ReactNode
  readonly children?: ReactNode
}): ReactNode {
  return (
    <section className={css.overview} data-plugin-overview>
      <div className={css.overviewHead}>
        <span className={css.overviewIcon} aria-hidden="true">{icon}</span>
        <div className={css.overviewMain}>
          <div className={css.titleRow}>
            <h3 className={css.detailTitle}>{title}</h3>
            {tags}
          </div>
          {identity}
        </div>
        {actions}
      </div>
      {description}
      {children}
    </section>
  )
}

/** The registry version a finished version check offers for a package, when it offers one. */
function versionUpdate(check: VersionCheck | undefined): string | undefined {
  return check?.phase === 'done' ? updateCandidate(check.list)?.version : undefined
}

/**
 * The newer version a bundle can move to: a finished registry check's candidate, or the version the Host's install
 * target names.
 * @param pkg - the bundle as the Host reports it.
 * @param check - its registry version check, when one ran.
 * @returns the newer version, or undefined when none is offered.
 */
function newerVersion(pkg: PackageView, check: VersionCheck | undefined): string | undefined {
  return versionUpdate(check) ?? (updateAvailable(pkg) ? pkg.installTarget?.version : undefined)
}

function updateAvailable(pkg: PackageView): boolean {
  const target = pkg.installTarget
  // An update removes the installed package first, so a package that cannot be removed offers none.
  if (!pkg.installed || !pkg.removable || pkg.availability === 'installation' || target === undefined) return false
  return pkg.version !== target.version
    || ((target.spec.startsWith('link:') || pkg.source?.startsWith('link:') === true) && pkg.source !== target.spec)
}

/**
 * One package as a card that opens its page: its name, its one-liner, its tags, its bundle switch, and why the Host
 * skipped it or does not support its platform.
 */
function PackageCard({ pkg, t, resolveText, busy, highlighted, newer, onOpen, onSetEnabled }: {
  readonly pkg: PackageView
  /** The newer version a registry check or the Host's install target offers. */
  readonly newer: string | undefined
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly busy: boolean
  readonly highlighted: boolean
  readonly onOpen: (pkg: PackageView) => void
  readonly onSetEnabled: (pkg: PackageView, enabled: boolean) => void
}): ReactNode {
  const { title, description, beta } = packageText(pkg, resolveText)
  const status = packageStatus(pkg)
  const source = sourceKind(pkg)
  const open = useCallback((): void => { onOpen(pkg) }, [onOpen, pkg])
  const setEnabled = useCallback((enabled: boolean): void => { onSetEnabled(pkg, enabled) }, [onSetEnabled, pkg])
  return (
    <li
      className={`${css.card} ${css.cardLink}`}
      data-plugin-package={pkg.name}
      data-plugin-status={status}
      {...highlighted ? { 'data-plugin-highlight': '' } : {}}
    >
      <CardHead
        title={title}
        t={t}
        onOpen={open}
        icon={<PackageArtwork key={pkg.meta?.icon} src={pkg.meta?.icon} />}
        tags={(
          <>
            {pkg.version === undefined ? null : <span className={css.cardVersion}>{t('versionTag', { version: pkg.version })}</span>}
            {source === undefined ? null : <span className={css.cardSource}>{t(SOURCE_KEYS[source])}</span>}
            {beta ? <Tag className={css.statusTag} tone="info">{t('statusBeta')}</Tag> : null}
            <StatusTag status={status} t={t} />
            {pkg.availability === 'missing' ? <Tag className={css.statusTag}>{t(pkg.installed ? 'statusMissingFiles' : 'statusNotInstalled')}</Tag> : null}
            {newer === undefined ? null : <Tag className={css.statusTag} tone="info">{t('updateTo', { version: newer })}</Tag>}
          </>
        )}
        description={description}
        end={(
          <>
            <EnableSwitch pkg={pkg} title={title} t={t} busy={busy} onSetEnabled={setEnabled} />
            <IconChevronRightOutlineRegular size={16} className={css.cardChevron} aria-hidden="true" />
          </>
        )}
      />
      <MetadataError error={pkg.meta?.error} t={t} />
      {/* The card names an incompatibility without its requirement list; the page lists them. */}
      {pkg.error !== undefined && (status === 'not-running' || pkg.error.code === 'unsupported-platform')
        ? <p className={css.reason} role="status">{managementText({ ...pkg.error, incompatible: [] }, t)}</p>
        : null}
    </li>
  )
}

/**
 * One official plugin as a card that opens its page: its icon, its title from
 * the registration, and the one-liner the entry renders in its summary view.
 */
function ItemCard({ item, icon, t, onOpen, renderSlot }: {
  readonly icon?: string | undefined
  readonly item: OfficialItem
  readonly t: Translate
  readonly onOpen: (id: string) => void
  readonly renderSlot: RenderConfig
}): ReactNode {
  const { id } = item
  const open = useCallback((): void => { onOpen(id) }, [id, onOpen])
  return (
    <li className={`${css.card} ${css.cardLink}`} data-plugin-item={item.id}>
      <CardHead title={item.label} t={t} onOpen={open} icon={itemArtwork(item.id, icon)} description={renderSlot('plugins.item', { view: 'summary' }, { only: item.id })}
        end={(
          <>
            {renderSlot('plugins.item.control', {}, { entryKey: item.id })}
            <IconChevronRightOutlineRegular size={16} className={css.cardChevron} aria-hidden="true" />
          </>
        )} />
    </li>
  )
}

/** One row as the detail slots see it. */
function rowRef(row: PackageRow): PluginRowRef {
  return { rowId: row.rowId, moduleName: row.moduleName, enabled: row.enabled }
}

/** One bundle as the detail slots see it. */
function packageRef(pkg: PackageView): PluginPackageRef {
  return {
    name: pkg.name,
    ...pkg.version === undefined ? {} : { version: pkg.version },
    installed: pkg.installed,
    availability: pkg.availability,
    official: pkg.official,
    enabled: pkg.enabled,
    rows: pkg.rows.map(rowRef),
  }
}

/**
 * An official plugin's page: the crumb back to the cards, its icon with the
 * contributed actions, its title with the contributed badges over its
 * one-liner, the form the entry renders, and the contributed sections.
 */
function ItemDetail({ item, icon, t, onBack, renderSlot, form }: {
  readonly icon?: string | undefined
  readonly item: OfficialItem
  readonly t: Translate
  readonly onBack: () => void
  readonly renderSlot: RenderConfig
  readonly form: ConfigPageForm | undefined
}): ReactNode {
  const subject: PluginsSubject = { kind: 'item', id: item.id }
  return (
    <div className={css.detail} data-plugin-item-detail={item.id}>
      <DetailTop t={t} crumbLabel={t('backToList')} crumbText={t('crumbRoot')} current={item.label} onBack={onBack} />
      <DetailOverview
        icon={itemArtwork(item.id, icon, OVERVIEW_ARTWORK_SIZE)}
        title={item.label}
        tags={renderSlot('plugins.detail.badge', { subject })}
        actions={(
          <div className={css.detailActions}>
            {renderSlot('plugins.item.control', {}, { entryKey: item.id })}
            {renderSlot('plugins.detail.actions', { subject })}
          </div>
        )}
        description={<p className={css.detailDesc}>{renderSlot('plugins.item', { view: 'summary' }, { only: item.id })}</p>}
      />
      <div className={css.detailSections}>
        <section className={css.detailSection} data-plugin-config>
          {renderSlot('plugins.item', { view: 'page', form }, { only: item.id })}
        </section>
        {renderSlot('plugins.detail.section', { subject })}
      </div>
    </div>
  )
}

/**
 * A row's configuration page keeps its technical identity beside local package
 * text and the form supplied by its configuration entry.
 */
function RowDetail({ pkg, row, t, resolveText, onBack, renderSlot, renderFactory, form, sections }: {
  readonly pkg: PackageView
  readonly row: PackageRow
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly onBack: (pkg: PackageView) => void
  readonly renderSlot: RenderConfig
  readonly renderFactory: RenderFactory
  readonly form: ConfigPageForm | undefined
  /** The settings pages the row's module registered, shown when the row registers no configuration of its own. */
  readonly sections: readonly SettingsSectionItem[]
}): ReactNode {
  const { title } = packageText(pkg, resolveText)
  const { title: rowTitle, description } = rowText(row, resolveText)
  const key = rowConfigKey(pkg.name, row.rowId)
  const subject: PluginsSubject = { kind: 'row', pkg: packageRef(pkg), row: rowRef(row) }
  const back = useCallback((): void => { onBack(pkg) }, [onBack, pkg])
  return (
    <div className={css.detail} data-plugin-row-detail={key}>
      <DetailTop t={t} crumbLabel={t('backToPackage', { name: title })} crumbText={title} current={rowTitle} onBack={back} />
      <DetailOverview
        icon={<PackageArtwork key={row.meta?.icon} src={row.meta?.icon} row size={OVERVIEW_ARTWORK_SIZE} />}
        title={rowTitle}
        tags={renderSlot('plugins.detail.badge', { subject })}
        identity={(
          <p className={css.detailName}>
            {rowTitle === row.rowId ? null : <code>{row.rowId}</code>}
            <code>{row.moduleName}</code>
          </p>
        )}
        actions={<div className={css.detailActions}>{renderSlot('plugins.detail.actions', { subject })}</div>}
        description={<p className={css.detailDesc}>{description ?? renderSlot('plugins.row.config', { view: 'summary' }, { entryKey: key })}</p>}
      >
        <MetadataError error={row.meta?.error} t={t} />
        <RuntimeError error={row.diagnostic} t={t} />
      </DetailOverview>
      <div className={css.detailSections} data-plugin-config>
        {renderSlot('plugins.row.config', { view: 'page', form }, { entryKey: key })}
        {sections.map(section => <Fragment key={section.id}>{renderFactory('settings.section.view', { id: section.id, close: back })}</Fragment>)}
        {renderSlot('plugins.detail.section', { subject })}
      </div>
    </div>
  )
}

/** The package page's primary action for one newer registry version; its own component keeps the click handler stable. */
function UpdateVersionButton({ version, t, busy, onUpdate }: {
  readonly version: string
  readonly t: Translate
  readonly busy: boolean
  readonly onUpdate: (version: string) => void
}) {
  const update = useCallback((): void => { onUpdate(version) }, [onUpdate, version])
  return (
    <Button variant="primary" size="sm" icon={<IconRefreshOutlineRegular size={13} />}
      disabled={busy} aria-label={t('versionsUpdateLabel', { version })} onClick={update}>
      {t('versionsUpdateLabel', { version })}
    </Button>
  )
}

/**
 * One package's page: the crumb back to the list; its icon with its switch
 * and, for a package the profile installed or a selection the Host can remove, uninstall; its title beside its
 * version tag, its beta tag, and its problem or not-running tag; the package name the title
 * stands for; its one-liner; the Host's problem when it reports one; the
 * configuration the bundle registered for itself; its rows with their switches
 * and configure controls, unless the Host reports an error and no rows; and where it comes from.
 */
function PackageDetail({
  pkg, t, resolveText, busy, rowBusy, configured, configure, sections, renderSlot, renderFactory, versions, detail,
  onBack, onSetEnabled, onUninstall, onUpdate, onSetRowEnabled, onEnsureVersions, onCheckVersions, onUpdateVersion,
}: {
  readonly pkg: PackageView
  /** The package's version check, when one started. */
  readonly versions: VersionCheck | undefined
  /** The bundle's detail document section, shown first among the page's sections. */
  readonly detail: ReactNode
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly busy: boolean
  /** Whether a row has a write in flight. */
  readonly rowBusy: (row: PackageRow) => boolean
  /** Whether the bundle registered a configuration of its own. */
  readonly configured: boolean
  readonly configure: RowConfigure
  /**
   * The settings pages the bundle's own package registered, shown when the bundle has no configuration and no listed
   * row's module is that package.
   */
  readonly sections: readonly SettingsSectionItem[]
  readonly renderSlot: RenderConfig
  readonly renderFactory: RenderFactory
  readonly onBack: () => void
  readonly onSetEnabled: (pkg: PackageView, enabled: boolean) => void
  readonly onUninstall: (pkg: PackageView) => void
  readonly onUpdate: (pkg: PackageView) => void
  readonly onSetRowEnabled: (row: PackageRow, enabled: boolean) => void
  /** Check a package's versions unless a check already started. */
  readonly onEnsureVersions: (packageName: string) => void
  readonly onCheckVersions: (pkg: PackageView) => void
  /** Ask before installing one listed newer version. */
  readonly onUpdateVersion: (pkg: PackageView, version: string) => void
}): ReactNode {
  const { title, description, beta } = packageText(pkg, resolveText)
  const newer = versionUpdate(versions)
  const status = packageStatus(pkg)
  const subject: PluginsSubject = { kind: 'bundle', pkg: packageRef(pkg) }
  const source = sourceKind(pkg)
  // Versions and source facts sit beside the page's sections; a bundle with neither keeps one column.
  const aside = pkg.update === 'registry' || showsSource(pkg)
  const setEnabled = useCallback((enabled: boolean): void => { onSetEnabled(pkg, enabled) }, [onSetEnabled, pkg])
  const uninstall = useCallback((): void => { onUninstall(pkg) }, [onUninstall, pkg])
  const update = useCallback((): void => { onUpdate(pkg) }, [onUpdate, pkg])
  const checkVersions = useCallback((): void => { onCheckVersions(pkg) }, [onCheckVersions, pkg])
  const updateVersion = useCallback((version: string): void => { onUpdateVersion(pkg, version) }, [onUpdateVersion, pkg])
  return (
    <div className={css.detail} data-plugin-detail={pkg.name}>
      <DetailTop t={t} crumbLabel={t('backToList')} crumbText={t('crumbRoot')} current={title} onBack={onBack} />
      <DetailOverview
        icon={<PackageArtwork key={pkg.meta?.icon} src={pkg.meta?.icon} size={OVERVIEW_ARTWORK_SIZE} />}
        title={title}
        tags={(
          <>
            {pkg.version === undefined ? null : <Tag className={css.versionTag} tone="neutral">{t('versionTag', { version: pkg.version })}</Tag>}
            {beta ? <Tag className={css.statusTag} tone="info">{t('statusBeta')}</Tag> : null}
            <StatusTag status={status} t={t} />
            {pkg.availability === 'missing' ? <Tag className={css.statusTag}>{t(pkg.installed ? 'statusMissingFiles' : 'statusNotInstalled')}</Tag> : null}
            {updateAvailable(pkg) || newer !== undefined ? <Tag className={css.statusTag} tone="info">{t('statusUpdateAvailable')}</Tag> : null}
            {renderSlot('plugins.detail.badge', { subject })}
          </>
        )}
        identity={(
          <p className={css.detailName}>
            <code data-plugin-name>{pkg.name}</code>
            {source === undefined ? null : <span>{t(SOURCE_KEYS[source])}</span>}
          </p>
        )}
        actions={(
          <div className={css.detailActions}>
            {renderSlot('plugins.detail.actions', { subject })}
            {updateAvailable(pkg) ? (
              <Button variant="outline" size="sm" icon={<IconRefreshOutlineRegular size={13} />}
                disabled={busy} aria-label={t('updateLabel', { name: title })} onClick={update}>
                {t('update')}
              </Button>
            ) : null}
            {newer === undefined ? null : (
              <UpdateVersionButton version={newer} t={t} busy={busy} onUpdate={updateVersion} />
            )}
            {pkg.installed || pkg.removable
              ? (
                <Button
                  variant="outline"
                  size="sm"
                  className={css.danger}
                  icon={<IconTrashOutlineRegular size={13} />}
                  aria-label={t('uninstallLabel', { name: title })}
                  disabled={busy || !pkg.removable || pkg.readOnlyReason !== undefined}
                  onClick={uninstall}
                >
                  {t('uninstall')}
                </Button>
              )
              : null}
            <EnableSwitch pkg={pkg} title={title} t={t} busy={busy} onSetEnabled={setEnabled} />
          </div>
        )}
        description={description === undefined ? null : <p className={css.detailDesc}>{description}</p>}
      >
        <MetadataError error={pkg.meta?.error} t={t} />
        {pkg.error === undefined ? null : <p className={css.reason} role="status">{t('reasonLabel')}: {managementText(pkg.error, t)}</p>}
        {pkg.readOnlyReason === undefined ? null : <p className={css.reason} role="status">{managementText({ code: pkg.readOnlyReason }, t)}</p>}
      </DetailOverview>
      <div className={css.detailColumns} {...aside ? {} : { 'data-single': '' }}>
        <div className={css.detailSections}>
          {detail}
          {configured
            ? (
              <section className={css.detailSection} data-plugin-config>
                {renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey: pkg.name })}
              </section>
            )
            : null}
          {sections.map(section => (
            <section key={section.id} className={css.detailSection} data-plugin-config>
              {renderFactory('settings.section.view', { id: section.id, close: onBack })}
            </section>
          ))}
          {/* A Host error with no rows can mean the Host never read the patch, so the page does not claim the bundle has no components. */}
          {pkg.availability === 'missing' || (pkg.error !== undefined && pkg.rows.length === 0) ? null : (<RowsSection
            rows={pkg.rows}
            t={t}
            resolveText={resolveText}
            toggle={pkg.enabled ? { busy: row => busy || rowBusy(row), onSetEnabled: onSetRowEnabled } : undefined}
            configure={configure}
          />)}
          {renderSlot('plugins.detail.section', { subject })}
        </div>
        {aside
          ? (
            <div className={css.detailAside}>
              <VersionSection
                pkg={pkg} check={versions} t={t} busy={busy}
                onEnsure={onEnsureVersions} onCheck={checkVersions} onUpdate={updateVersion}
              />
              <SourceSection pkg={pkg} t={t} />
            </div>
          )
          : null}
      </div>
    </div>
  )
}

/** Output lines an install run's terminal shows before its middle folds: the first and last six of a long pnpm log. */
const INSTALL_TERMINAL_LINES = 12

/** The install terminal's display copy, from the tab's dictionary. */
function terminalLabels(t: Translate): TerminalBlockLabels {
  return {
    commandLine: line => t('terminalCommandLine', { n: String(line) }),
    /* v8 ignore next -- the Host reports a killed pnpm as a null exit code, never a signal name; the label interface needs one */
    signal: signal => t('terminalSignal', { signal }),
    exitCode: code => t('terminalExitCode', { code: String(code) }),
    noExitCode: t('terminalNoExitCode'),
    running: t('terminalRunning'),
    failed: t('terminalFailed'),
    done: t('terminalDone'),
    copy: t('terminalCopy'),
    copied: t('terminalCopied'),
    noOutput: t('terminalNoOutput'),
    collapseAria: t('terminalCollapseAria'),
    collapse: t('terminalCollapse'),
    expandAria: hidden => t('terminalExpandAria', { n: String(hidden) }),
    expand: hidden => t('terminalExpand', { n: String(hidden) }),
  }
}

/** The sentence under the field for a spec the check refused. */
const INPUT_PROBLEM_KEYS = {
  'invalid-spec': 'installProblemInvalid',
  'already-installed': 'installProblemInstalled',
  'shipped': 'installProblemShipped',
  'not-reviewed': 'installProblemNotReviewed',
  'not-found': 'installProblemNotFound',
  'not-a-bundle': 'installProblemNotBundle',
  'network': 'installProblemNetwork',
  'unknown': 'installProblemUnknown',
} satisfies Record<InstallInputError['problem'], PluginManagerLocaleKey>

/** One row of the install guide: a spec form's title, its example, and where the person finds it. */
interface GuideExample {
  readonly key: string
  readonly titleKey: PluginManagerLocaleKey
  readonly exampleKey: PluginManagerLocaleKey
  readonly hintKey: PluginManagerLocaleKey
}

/** The spec form the install guide shows, with an example the person can drop into the field. */
const GUIDE_EXAMPLES = [
  { key: 'id', titleKey: 'installGuideIdTitle', exampleKey: 'installGuideIdExample', hintKey: 'installGuideIdHint' },
] as const satisfies readonly GuideExample[]

/** One guide row: a spec form's title and hint, its example, and the button that drops the example into the field. */
function GuideExampleRow({ title, hint, example, disabled, t, onFill }: {
  readonly title: string
  readonly hint: string
  readonly example: string
  readonly disabled: boolean
  readonly t: Translate
  readonly onFill: (text: string) => void
}) {
  const fill = useCallback((): void => { onFill(example) }, [example, onFill])
  return (
    <li className={css.guideItem}>
      <div className={css.guideMain}>
        <span className={css.guideTitle}>{title}</span>
        <span className={css.guideHint}>{hint}</span>
        <span className={css.guideExample}>
          <span className={css.guideExampleLabel}>{t('installGuideExampleLabel')}</span>
          <code>{example}</code>
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={t('installGuideFillAria', { example })}
        disabled={disabled}
        onClick={fill}
      >
        {t('installGuideFill')}
      </Button>
    </li>
  )
}

/** The one-line reading of a classified pnpm failure. */
const FAILURE_KIND_KEYS = {
  'pnpm-missing': 'installFailurePnpmMissing',
  'timeout': 'installFailureTimeout',
  'not-found': 'installFailureNotFound',
  'no-matching-version': 'installFailureNoMatchingVersion',
  'network': 'installFailureNetwork',
  'disk-full': 'installFailureDiskFull',
  'permission': 'installFailurePermission',
  'build-blocked': 'installFailureBuildBlocked',
  'integrity': 'installFailureIntegrity',
  'unknown': 'installFailureGeneric',
} satisfies Record<PluginInstallFailureKind, PluginManagerLocaleKey>


/** The heading of each screen past the spec. */
const SCREEN_TITLE_KEYS = {
  starting: 'installStarting',
  running: 'installingTitle',
  cancelling: 'installCancelling',
  applying: 'installApplying',
  unconfirmed: 'installUnconfirmedTitle',
  unknown: 'installUnknownTitle',
  done: 'installedTitle',
  failed: 'installFailedTitle',
} satisfies Record<Exclude<InstallState['phase'], 'idle' | 'checking'>, PluginManagerLocaleKey>

/** The sentence under the field for a refused spec. */
function inputProblemSentence(problem: InstallInputError, t: Translate): string {
  return t(INPUT_PROBLEM_KEYS[problem.problem], { reason: problem.reason })
}

/**
 * The failed screen's one line: a pnpm failure by its kind, a refusal by its
 * code, any other failure in the Host's words; the run's output stays behind the details.
 */
function failureText(failure: InstallState['failure'], t: Translate): string {
  if (failure === null) return t('installFailureGeneric')
  // A compatibility refusal is the package's own answer, whatever pnpm's exit classified the run as.
  if (failure.error?.code === 'incompatible-version') return managementText({ ...failure.error, installing: true }, t)
  // Blocked scripts the Host could not name leave the person to allow them in the profile's pnpm settings by hand.
  if (failure.kind === 'build-blocked' && !failure.pendingBuilds?.length) return t('installFailureBuildBlockedManual')
  if (failure.kind !== undefined) return t(FAILURE_KIND_KEYS[failure.kind])
  if (failure.error !== undefined) return managementText(failure.error, t)
  if (failure.reason !== '') return failure.reason
  // An enabled install that failed applying the bundle names that step, never the install command it already finished.
  return failure.stage === 'enable' && failure.enabled === true ? t('installFailedEnabling') : t('installFailureGeneric')
}

interface SubjectLines {
  readonly spec: string
  readonly title: string
  readonly description?: string | undefined
  readonly version?: string | undefined
  /** A confirmed version is named by its tab, so the spec follows as reference text. */
  readonly showSpec: boolean
}

/** The package an install is about: its name, one-liner, version, and, when `showSpec` is set, its spec. */
function SubjectBlock({ lines, t }: { readonly lines: SubjectLines; readonly t: Translate }): ReactNode {
  return (
    <div className={css.subject} data-install-subject={lines.spec}>
      <p className={css.subjectName}>{lines.title}</p>
      {lines.description === undefined ? null : <p className={css.subjectDesc}>{lines.description}</p>}
      {lines.version === undefined ? null : <p className={css.subjectMeta}>{t('installVersion', { version: lines.version })}</p>}
      {lines.showSpec ? <p className={css.subjectSpec}>{lines.spec}</p> : null}
    </div>
  )
}

/** The checked package as the Host read it before installing; a confirmed version keeps its tab's name and version. */
function SubjectCard({ subject, confirmed, t }: {
  readonly subject: InstallSubject
  readonly confirmed: InstallState['confirmed']
  readonly t: Translate
}): ReactNode {
  return (
    <SubjectBlock t={t} lines={{
      spec: subject.spec,
      title: confirmed?.title ?? subject.name,
      description: subject.description,
      version: subject.version ?? confirmed?.version,
      showSpec: confirmed !== undefined,
    }} />
  )
}

/** Track one install field's composition, including Safari's 10ms post-composition Enter window. */
function useInstallComposition(active: boolean) {
  const composition = useRef({ active: false, until: 0 })
  useEffect(() => { composition.current = { active: false, until: 0 } }, [active])
  return {
    onCompositionStart: () => { composition.current.active = true },
    onCompositionEnd: () => { composition.current = { active: false, until: Date.now() + 10 } },
    onBlur: () => { composition.current = { active: false, until: 0 } },
    isComposing: (event: KeyboardEvent) => event.isComposing || Reflect.get(event, 'keyCode') === 229
      || composition.current.active || Date.now() < composition.current.until,
  }
}

/**
 * The install dialog: the spec and its check, then the installing, installed,
 * and failed screens over the same subject card. A failed run that left
 * install scripts undecided shows them for approval in place of plain retry.
 */
function InstallDialog({
  install, t, onClose, onEditSpec, onRun, onCancel, onReconcile, onToggleDetails, onEnableNow, onApproveBuilds,
}: {
  readonly install: InstallState
  readonly t: Translate
  readonly onClose: () => void
  readonly onEditSpec: (text: string) => void
  readonly onRun: () => void
  readonly onCancel: () => void
  readonly onReconcile: () => void
  readonly onToggleDetails: () => void
  readonly onEnableNow: () => void
  readonly onApproveBuilds: () => void
}): ReactNode {
  const errorId = useId()
  const guideId = useId()
  const [guideOpen, setGuideOpen] = useState(false)
  const { phase } = install
  const specComposition = useInstallComposition(install.open && phase === 'idle')
  if ((phase === 'idle' || phase === 'checking') && install.confirmed !== undefined) {
    // A confirmed spec has no form to return to: the dialog names the plugin and version above the spec, with its
    // check, a refusal with a retry, or, after a cancelled run, Install.
    const checking = phase === 'checking'
    const problem = install.inputError
    return (
      <Modal
        open={install.open}
        onClose={onClose}
        title={t(problem === null ? 'installConfirmedTitle' : 'installConfirmedRefused')}
        closeLabel={t('close')}
        className={css.installDialog as string}
        footer={checking ? undefined : (
          <>
            <Button variant="outline" onClick={onClose}>{t('close')}</Button>
            <Button variant="primary" autoFocus onClick={onRun}>{t(problem === null ? 'installRun' : 'retry')}</Button>
          </>
        )}
      >
        <div className={css.installBody} data-install-phase={phase}>
          <SubjectBlock t={t} lines={{ spec: install.spec, ...install.confirmed, showSpec: true }} />
          {checking
            ? <p className={`${css.status} ${css.statusWithDot}`} role="status"><StateDot state="ongoing" />{t('installChecking')}</p>
            : problem === null
              ? null
              : (
                <p className={css.inputError} role="alert">{inputProblemSentence(problem, t)}</p>
              )}
        </div>
      </Modal>
    )
  }
  if (phase === 'idle' || phase === 'checking') {
    const checking = phase === 'checking'
    const empty = install.spec.trim() === ''
    const inputSentence = install.inputError === null ? null : inputProblemSentence(install.inputError, t)
    return (
      <Modal
        open={install.open}
        onClose={onClose}
        title={t('installTitle')}
        closeLabel={t('close')}
        description={t('installDescription')}
        className={css.installDialog as string}
        contentClassName={css.installContent as string}
        footer={(
          <div className={css.installFooter}>
            <p className={css.installSafety} role="note">
              <IconWarningOutlineRegular size={14} aria-hidden="true" />
              <span className={css.installSafetyText}>
                <span>{t('installGuideSafety')}</span>
                <span>{t('installUpgradeNotice')}</span>
              </span>
            </p>
            <Button variant="primary" className={css.wide} disabled={checking || empty} aria-busy={checking} onClick={onRun}>
              {checking ? <StateDot state="ongoing" /> : null}
              {t(checking ? 'installChecking' : 'installRun')}
            </Button>
          </div>
        )}
      >
        <div className={css.installBody}>
          <div className={css.installField}>
            <input
              type="text"
              data-modal-autofocus
              value={install.spec}
              placeholder={t('installSpecPlaceholder')}
              disabled={checking}
              aria-label={t('installSpecLabel')}
              aria-invalid={install.inputError !== null}
              aria-describedby={inputSentence !== null ? errorId : undefined}
              onChange={(event) => { onEditSpec(event.currentTarget.value) }}
              onCompositionStart={specComposition.onCompositionStart}
              onCompositionEnd={specComposition.onCompositionEnd}
              onBlur={specComposition.onBlur}
              onKeyDown={(event) => {
                if (specComposition.isComposing(event.nativeEvent)) return
                if (event.key === 'Enter' && !empty && !checking) onRun()
              }}
            />
          </div>
          {inputSentence === null
            ? null
            : <p id={errorId} className={css.inputError} role="alert">{inputSentence}</p>}
          <div className={css.optionsRow}>
            <button
              type="button"
              className={css.guideToggle}
              aria-expanded={guideOpen}
              aria-controls={guideId}
              onClick={() => { setGuideOpen(open => !open) }}
            >
              <IconChevronDownOutlineRegular className={css.guideChevron} aria-hidden="true" />
              <span>{t(guideOpen ? 'installGuideHide' : 'installGuideToggle')}</span>
            </button>
          </div>
          {guideOpen
            ? (
              <div id={guideId} className={css.guide} data-install-guide>
                <ol className={css.guideList}>
                  {GUIDE_EXAMPLES.map(({ key, titleKey, exampleKey, hintKey }) => (
                    <GuideExampleRow
                      key={key} t={t} title={t(titleKey)} hint={t(hintKey)} example={t(exampleKey)}
                      disabled={checking} onFill={onEditSpec}
                    />
                  ))}
                </ol>
              </div>
            )
            : null}
        </div>
      </Modal>
    )
  }
  const heading = t(phase === 'done' && install.subject?.bundled ? 'installBundledTitle' : SCREEN_TITLE_KEYS[phase])
  const pending = isInstallPending(phase)
  // A settled screen whose install never reported a run can say the details received no terminal output.
  const settledDetails = phase === 'failed' || phase === 'done' || phase === 'unknown'
  const cancellable = phase === 'starting' || phase === 'running' || phase === 'unconfirmed'
  const stoppable = cancellable || phase === 'failed' || phase === 'unknown'
  const failure = install.failure
  const uncertainty = failure?.uncertainty
  const uncertaintyText = failure?.uncertainty === undefined ? null : t(({
    result: 'installResultUnconfirmed',
    cancellation: phase === 'applying' ? 'installApplyingCancellationError' : 'installCancelUnconfirmed',
    acceptance: 'installAwaitingAcceptance',
  } as const)[failure.uncertainty], { reason: failure.reason })
  const pendingBuilds = phase === 'failed' ? install.failure?.pendingBuilds ?? [] : []
  const approvable = pendingBuilds.length > 0
  const firstRun = install.runs[0]
  const subject = install.subject
  return (
    <Modal open={install.open} onClose={onClose} title={heading} headless className={css.installDialog as string}>
      <div className={css.wizard} data-install-phase={phase}>
        <div className={css.wizardHead}>
          {phase === 'done' || (install.confirmed !== undefined && !pending)
            ? <span />
            : (
              <button type="button" className={css.wizardBack} aria-label={t(install.confirmed !== undefined ? 'cancel' : pending ? 'installCancelAndEdit' : 'installEditAria')}
                disabled={!stoppable} onClick={onCancel}>
                <IconChevronLeftOutlineMedium aria-hidden="true" />
                <span>{t(install.confirmed !== undefined ? 'cancel' : pending ? 'installCancelAndEdit' : 'installEdit')}</span>
              </button>
            )}
          <button
            type="button"
            className={css.wizardClose}
            aria-label={t(cancellable ? 'installCloseCancels' : 'close')}
            onClick={onClose}
          >
            <IconCloseOutlineMedium size={14} />
          </button>
        </div>
        <div className={css.wizardScroll}>
          <div className={css.wizardHero}>
            <span className={css.wizardIcon} data-state={pending ? 'ongoing' : phase === 'done' ? 'done' : 'error'} aria-hidden="true">
              {pending
                ? <StateDot state="ongoing" size={28} />
                : phase === 'done'
                  ? <IconCheckCircleFillRegular size={28} />
                  : <IconWarningOutlineRegular size={28} />}
            </span>
            <h2 className={css.wizardTitle} role={phase === 'failed' ? 'alert' : 'status'}>{heading}</h2>
            {phase === 'done' && subject?.bundled ? <p className={css.wizardSub}>{t('installBundledDescription')}</p> : null}
            {phase === 'failed' ? <p className={css.wizardSub}>{failureText(install.failure, t)}</p> : null}
            {phase === 'failed' && failure?.stage === 'enable' && failure.enabled === true
              && (failure.error !== undefined || failure.reason !== '')
              ? <p className={css.wizardSub}>{t('installFailedEnabling')}</p>
              : null}
            {uncertaintyText === null ? null : <p className={css.wizardSub} role="alert">{uncertaintyText}</p>}
            {phase === 'unknown' ? <p className={css.wizardSub}>{t('installUnknownDescription')}</p> : null}
          </div>
          {subject === null
            ? null
            : <SubjectCard subject={phase === 'done' && install.installedVersion !== null ? { ...subject, version: install.installedVersion } : subject} confirmed={install.confirmed} t={t} />}
          {approvable
            ? <BuildApproval names={pendingBuilds} t={t} onApprove={onApproveBuilds} />
            : null}
          {phase === 'done' && install.installed === null
            ? <p className={css.result} role="status">{t('installDoneNothing')}</p>
            : null}
          {phase === 'done' && install.restartRequired
            ? <p className={css.resultWarn} role="status">{restartText('installDoneRestart', install.restartReason, t)}</p>
            : null}
          {phase === 'done' && install.approvedBuilds.length > 0
            ? <p className={css.result} role="status">{t('installDoneApproved', { names: install.approvedBuilds.join(', ') })}</p>
            : null}
          <div className={css.wizardFoot}>
            {subject?.bundled ? null : (
              <button type="button" className={css.detailsToggle} aria-expanded={install.detailsOpen} onClick={onToggleDetails}>
                <span>{t(install.detailsOpen ? 'installDetailsHide' : 'installDetailsShow')}</span>
                <IconChevronDownOutlineRegular className={css.detailsChevron} aria-hidden="true" />
              </button>
            )}
            {uncertainty === 'result' ? <Button variant="outline" size="sm" className={css.footAction} onClick={onReconcile}>{t('installReconcile')}</Button> : null}
            {pending
              ? (
                <Button variant="outline" size="sm" className={css.footAction} disabled={!cancellable} onClick={onCancel}>
                  {t(phase === 'cancelling' ? 'installCancelling' : 'installCancel')}
                </Button>
              )
              : null}
            {phase === 'failed' && !approvable
              ? (
                <span className={css.wizardActions}>
                  <Button variant="primary" size="sm" className={css.footAction} onClick={onRun}>{t('installRetry')}</Button>
                </span>
              )
              : null}
          </div>
          {install.detailsOpen
            ? (
              <div className={css.detailsBody}>
                {firstRun !== undefined
                  ? <p className={css.installLocation}>{t('installLocation', { dir: firstRun.cwd })}</p>
                  : settledDetails
                    ? <p className={css.installLocation}>{t('installDetailsNoOutput')}</p>
                    : null}
                {install.runs.map((run) => {
                  return (
                    <div key={run.jobId} className={css.run}>
                      <TerminalBlock
                        command={run.command}
                        output={run.output}
                        running={run.exitCode === undefined}
                        exitCode={run.exitCode}
                        maxLines={INSTALL_TERMINAL_LINES}
                        labels={{ ...terminalLabels(t), ...phase === 'cancelling' ? { failed: t('installCancelledShort') } : {} }}
                        className={css.terminal}
                      />
                    </div>
                  )
                })}
                {install.logPath === null
                  ? null
                  : <p className={css.installLocation}>{t('installLogPath', { path: install.logPath })}</p>}
              </div>
            )
            : null}
        </div>
        {phase !== 'done'
          ? null
          : install.installed !== null && install.subject?.selection === undefined
            ? <Button variant="primary" className={css.wide} disabled={install.enabling} aria-busy={install.enabling} onClick={onEnableNow}>{t('installEnableNow')}</Button>
            : <Button variant="primary" className={css.wide} onClick={onClose}>{t('installClose')}</Button>}
      </div>
    </Modal>
  )
}

/** The confirmation an uninstall waits on. */
function ConfirmDialog({ name, t, onConfirm, onCancel }: {
  readonly name: string
  readonly t: Translate
  readonly onConfirm: () => void
  readonly onCancel: () => void
}): ReactNode {
  return (
    <Modal
      open
      onClose={onCancel}
      title={t('confirmUninstallTitle', { name })}
      closeLabel={t('close')}
      description={t('confirmUninstallDescription')}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" className={css.dangerButton} onClick={onConfirm}>
            {t('confirmUninstall')}
          </Button>
        </>
      )}
    />
  )
}

/** Render the plugin manager: the official plugins and installed bundles, their pages, the install dialog, and the confirmation. */
export function PluginManagerPage(props: PluginManagerPageProps): ReactNode {
  const { t, ensure, renderSlot, resolveText } = props
  const configurations = props.useConfigurations(snapshot => snapshot.view?.namespaces)
  const formFor = (id: string): ConfigPageForm | undefined => {
    if (!configurations?.some(view => view.ns === id)) return undefined
    const form = props.configForm<Record<string, unknown>>(id)
    return { state: form.getSnapshot(), mutate: (ops, revision) => form.mutate(ops, revision) }
  }
  const state = props.usePluginManager(snapshot => snapshot)
  const ledger = props.useConfigLedger(snapshot => snapshot)
  // What is open; a package that leaves the list (uninstalled) drops back to the cards.
  const view = props.useStore(state => state.view), { setView, setTab } = props.actions
  const storedTab = props.useStore(state => state.tab)
  const tab: ListTab = isListTab(storedTab) ? storedTab : 'mine'
  const [filter, setFilter] = useState<ListFilter>('all')
  const [query, setQuery] = useState('')
  const selectTab = useCallback((next: ListTab): void => {
    setTab(next)
    setFilter('all')
    setQuery('')
  }, [setTab])
  const listId = useId()
  const centerTabs = props.usePluginTabs(snapshot => snapshot.length)
  const bundleDetails = props.useBundleDetails(snapshot => snapshot)
  const language = props.useLocale(snapshot => snapshot.active)
  const [activation, setActivation] = useState<string | null>(null)
  const [headerRef] = useState(props.createHeaderRef)
  useEffect(() => { ensure() }, [ensure])
  // Installation highlights visible cards without changing the user's current page; the list shows the bundle's tab.
  const { highlight, clearHighlight } = { highlight: state.highlight, clearHighlight: props.clearHighlight }
  const highlightedOfficial = highlight === null ? undefined : state.packages.find(pkg => pkg.name === highlight)?.official
  useEffect(() => {
    if (highlightedOfficial !== undefined) setTab(highlightedOfficial ? 'official' : 'mine')
  }, [highlightedOfficial, setTab])
  useEffect(() => {
    if (highlight === null) return
    const card = document.querySelector(`[data-plugin-package="${highlight}"]`)
    if (card !== null && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const timer = setTimeout(clearHighlight, HIGHLIGHT_MS)
    return () => { clearTimeout(timer) }
  }, [highlight, clearHighlight])
  const noticeLine = state.notice === null || state.notice.kind === 'refresh-failed' ? null : noticeText(state.notice, t)

  const desktop = 'dshDesktop' in globalThis
  const listed = state.packages.filter(pkg => !HIDDEN_BUNDLES.has(pkg.name)
    && (desktop || !DESKTOP_ONLY_BUNDLES.has(pkg.name))
    && (pkg.listedByDefault !== false || pkg.enabled || pkg.installed || rowsRunning(pkg))
    && (pkg.installed || pkg.official || pkg.error !== undefined))
  const mine = listed.filter(pkg => !pkg.official)
  const official = listed.filter(pkg => pkg.official)
  const officialOrdered = orderOptionalBundles(official)
  const newerOf = (pkg: PackageView): string | undefined => newerVersion(pkg, state.versions[pkg.name])
  const tabPackages = tab === 'mine' ? mine : tab === 'official' ? officialOrdered : []
  const problems = tabPackages.filter(hasProblem).length
  const activeFilter: ListFilter = filter === 'problem' && problems === 0 ? 'all' : filter
  const filterCount = (key: ListFilter): number => tabPackages.filter(pkg => FILTER_MATCHES[key](pkg, newerOf(pkg))).length
  const filtered = tabPackages
    .map((pkg, index) => ({ pkg, index, newer: newerOf(pkg) }))
    .filter(({ pkg, newer }) => FILTER_MATCHES[activeFilter](pkg, newer))
    .sort((a, b) => listRank(a.pkg, a.newer) - listRank(b.pkg, b.newer) || a.index - b.index)
    .map(({ pkg }) => pkg)
  const shownPackages = query.trim() === ''
    ? filtered
    : new TextSearchIndex(filtered, pkg => ({
      fuzzy: [pkg.name, ...localizedValues(pkg.meta?.title)],
      substring: localizedValues(pkg.meta?.description),
    })).search(query)
  const enabledCount = listed.filter(pkg => pkg.enabled).length
  const loaded = state.status === 'ready' || state.status === 'error'
  const refreshing = state.refreshStatus === 'refreshing'
  const openPkg = view.kind === 'package' || view.kind === 'row'
    ? listed.find(pkg => pkg.name === view.name)
    : undefined
  const openItem = view.kind === 'item' ? ledger.items.find(item => item.id === view.id) : undefined
  // A plugin's settings page also shows on the listed row whose module registered it, or else on the bundle whose
  // package registered it, when that row or bundle registers no configuration of its own; Settings shows it either way.
  const rowModules = new Set(listed.flatMap(pkg => pkg.rows.map(row => row.moduleName)))
  const sectionsOf = (pkg: PackageView, row: PackageRow): readonly SettingsSectionItem[] =>
    ledger.rows.has(rowConfigKey(pkg.name, row.rowId)) ? [] : ledger.sections.filter(section => section.module === row.moduleName)
  const bundleSections = (pkg: PackageView): readonly SettingsSectionItem[] => ledger.bundles.has(pkg.name) || rowModules.has(pkg.name)
    ? []
    : ledger.sections.filter(section => section.module === pkg.name)
  const openRow = view.kind === 'row' && openPkg !== undefined ? openPkg.rows.find(row => row.rowId === view.rowId) : undefined
  const showsCards = openPkg === undefined && openItem === undefined
  const activated = listed.find(pkg => pkg.name === activation && pkg.enabled && !state.busy.includes(pkg.name))
  const editQuery = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.target.value) }, [])
  const showProblems = useCallback((): void => { setFilter('problem') }, [])
  const setBundleEnabled = useCallback((name: string, enabled: boolean): void => {
    setActivation(enabled ? name : null)
    props.setEnabled(name, enabled)
  }, [props])
  const setRowEnabled = useCallback((row: PackageRow, enabled: boolean): void => {
    /* v8 ignore next -- a row without a live entry has its switch disabled */
    if (row.entryId !== undefined) props.setRowEnabled(row.entryId, enabled)
  }, [props])
  const backToList = useCallback((): void => { setView({ kind: 'list' }) }, [setView])
  const rowInFlight = useCallback(
    (row: PackageRow): boolean => row.entryId !== undefined && state.busy.includes(rowKey(row.entryId)),
    [state.busy],
  )
  const enableInstalledNow = useCallback((): void => {
    setActivation(state.install.installed)
    props.enableInstalled()
  }, [props, state.install.installed])
  const openPackage = useCallback((pkg: PackageView): void => {
    setActivation(null)
    setView({ kind: 'package', name: pkg.name })
  }, [setView])
  const openItemCard = useCallback((id: string): void => { setView({ kind: 'item', id }) }, [setView])
  const backToPackage = useCallback((pkg: PackageView): void => {
    setView({ kind: 'package', name: pkg.name })
  }, [setView])
  const setPackageEnabled = useCallback((pkg: PackageView, enabled: boolean): void => {
    setBundleEnabled(pkg.name, enabled)
  }, [setBundleEnabled])
  const uninstallPackage = useCallback((pkg: PackageView): void => { props.uninstall(pkg.name) }, [props])
  const updatePackage = useCallback((pkg: PackageView): void => { props.update(pkg.name) }, [props])
  const checkPackageVersions = useCallback((pkg: PackageView): void => { props.checkVersions(pkg.name) }, [props])
  const updatePackageVersion = useCallback((pkg: PackageView, version: string): void => {
    props.openUpdate(pkg.name, version)
  }, [props])
  const configure = (pkg: PackageView): RowConfigure => ({
    has: row => ledger.rows.has(rowConfigKey(pkg.name, row.rowId)) || sectionsOf(pkg, row).length > 0,
    open: (row) => { setView({ kind: 'row', name: pkg.name, rowId: row.rowId }) },
  })
  const updatePkg = state.update === null ? undefined : state.packages.find(pkg => pkg.name === state.update?.packageName)
  const packageBusy = (pkg: PackageView): boolean => bundleBusy(state, pkg.name)
  const packageCard = (pkg: PackageView): ReactNode => (
    <PackageCard
      key={pkg.name}
      pkg={pkg}
      t={t}
      resolveText={resolveText}
      busy={packageBusy(pkg)}
      highlighted={state.highlight === pkg.name}
      newer={newerOf(pkg)}
      onOpen={openPackage}
      onSetEnabled={setPackageEnabled}
    />
  )
  const rowIcons = new Map(state.packages.flatMap(pkg =>
    pkg.rows.flatMap(row => row.meta?.icon ? [[row.rowId, row.meta.icon] as const] : [])))
  const basicCards = ledger.items.map(item => (
    <ItemCard key={`item:${item.id}`} icon={rowIcons.get(item.id)} item={item} t={t} renderSlot={renderSlot} onOpen={openItemCard} />
  ))
  const filterOptions = (problems > 0 ? ['all', 'on', 'off', 'update', 'problem'] as const : ['all', 'on', 'off', 'update'] as const)
    .map(key => ({ value: key, label: `${t(LIST_FILTER_KEYS[key])} ${filterCount(key)}` }))
  const listBody = (): ReactNode => {
    if (tab === 'builtin') return basicCards.length === 0 ? null : <ul className={css.cards}>{basicCards}</ul>
    if (tab === 'mine' && mine.length === 0) {
      return (
        <div className={css.emptyCard}>
          <p className={css.emptyTitle}>{t('emptyMineTitle')}</p>
          <p className={css.emptyBody}>{t('emptyMineBody')}</p>
          <div className={css.emptyActions}>
            {centerTabs > 0 ? <Button variant="outline" size="sm" onClick={props.openCenter}>{t('goToCenter')}</Button> : null}
            <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13} />} disabled={!loaded} onClick={props.openInstall}>{t('addPlugin')}</Button>
          </div>
        </div>
      )
    }
    return shownPackages.length === 0
      ? (
        <div className={css.emptyCard}>
          <p className={css.emptyTitle}>{t('emptyFiltered')}</p>
          <p className={css.emptyBody}>{t('emptyFilteredHint')}</p>
        </div>
      )
      : <ul className={css.cards}>{shownPackages.map(packageCard)}</ul>
  }

  return (
    <section className={css.page} data-plugin-panel aria-busy={state.status === 'loading' || refreshing}>
      <div className={css.pageBody} data-plugin-body>
        {showsCards
          ? (
            <div
              className={`${css.pageBar} ${css.pageBarWithTabs}`}
              data-plugin-bar
              ref={headerRef}
            >
              <PageHead>
                <div className={css.pageHeading}>
                  <h1 className={css.pageTitle} data-plugin-header-part="title">{t('title')}</h1>
                  <div className={css.pageIntro} data-plugin-header-part="intro">
                    <span>{t('summary', { total: String(listed.length), enabled: String(enabledCount) })}</span>
                  </div>
                </div>
                <div className={css.toolbar} data-plugin-toolbar data-plugin-header-part="toolbar">
                  <Tooltip label={t('refresh')} delayMs={500} focusDelayMs={500} side="bottom" portal disabled={!loaded || refreshing}>
                    <Button variant="outline" size="sm" className={css.addButton} aria-label={t('refresh')} aria-busy={refreshing}
                      disabled={!loaded || refreshing} onClick={props.refresh}
                      icon={refreshing ? <StateDot state="ongoing" size={13} /> : <IconRefreshOutlineRegular size={13} />} />
                  </Tooltip>
                  {state.install.requestId === undefined
                    ? <AddPluginMenu t={t} disabled={!loaded} openInstall={props.openInstall} renderSlot={renderSlot} />
                    : (
                      <Tooltip label={t('installViewTask')} side="bottom" delayMs={500} focusDelayMs={500} portal disabled={!loaded}>
                        <Button variant="primary" size="sm" className={css.addButton} icon={<IconPlusOutlineRegular size={13} />}
                          aria-label={t('installViewTask')} disabled={!loaded} onClick={props.openInstall}>
                          <span className={css.toolbarLabel}>{t('installViewTask')}</span>
                        </Button>
                      </Tooltip>
                    )}
                </div>
                <div className={css.pageTabs} data-plugin-header-part="tabs">
                  <ListTabs id={listId} value={tab} t={t} onChange={selectTab}
                    counts={{ mine: mine.length, official: official.length, builtin: ledger.items.length }} />
                </div>
              </PageHead>
            </div>
          )
          : null}
        <ClientSyncNotice sync={props.useClientSync(snapshot => snapshot)} t={t} retry={props.retryClient} />
        {showsCards && !loaded ? (
          <div className={css.installedPanel}>
            {state.status === 'loading' ? <ListSkeleton label={t('loading')} /> : null}
            {state.status === 'unavailable' ? (
              <p className={`${css.status} ${css.statusWithDot}`} role="status">
                <StateDot state="idle" />{t('unavailable')}
              </p>
            ) : null}
          </div>
        ) : null}
        {state.notice === null || noticeLine === null
          ? null
          : (
            <Toast
              key={state.notice.seq}
              text={noticeLine}
              icon={<IconWarningOutlineRegular />}
              holdMs={toastHoldMs(noticeLine)}
              onDone={props.dismissNotice}
            />
          )}
        {!showsCards && state.status === 'error' && !refreshing
          ? (
            <FailureNotice message={t(state.refreshStatus === 'failed' ? 'refreshError' : 'error')} retryLabel={t('retry')} onRetry={props.refresh} />
          )
          : null}
        {loaded && openPkg !== undefined && openRow !== undefined
          ? (
            <RowDetail
              pkg={openPkg}
              row={openRow}
              form={formFor(openRow.rowId)}
              sections={sectionsOf(openPkg, openRow)}
              renderFactory={props.renderFactorySlot}
              t={t}
              resolveText={resolveText}
              renderSlot={renderSlot}
              onBack={backToPackage}
            />
          )
          : null}
        {loaded && openPkg !== undefined && openRow === undefined
          ? (
            <PackageDetail
              pkg={openPkg}
              t={t}
              resolveText={resolveText}
              busy={packageBusy(openPkg)}
              rowBusy={rowInFlight}
              configured={ledger.bundles.has(openPkg.name)}
              configure={configure(openPkg)}
              sections={bundleSections(openPkg)}
              renderFactory={props.renderFactorySlot}
              renderSlot={renderSlot}
              detail={(
                <BundleDetailSection name={openPkg.name} version={openPkg.version} fromNpm={openPkg.availability === 'missing'}
                  language={language} details={bundleDetails} t={t}
                  load={props.loadDetail} retry={props.retryDetail} image={props.detailImage} />
              )}
              onBack={backToList}
              onSetEnabled={setPackageEnabled}
              onUninstall={uninstallPackage}
              onUpdate={updatePackage}
              onSetRowEnabled={setRowEnabled}
              versions={state.versions[openPkg.name]}
              onEnsureVersions={props.ensureVersions}
              onCheckVersions={checkPackageVersions}
              onUpdateVersion={updatePackageVersion}
            />
          )
          : null}
        {loaded && openItem !== undefined
          ? <ItemDetail icon={rowIcons.get(openItem.id)} form={formFor(openItem.id)} item={openItem}
            t={t} renderSlot={renderSlot} onBack={backToList} />
          : null}
        {loaded && showsCards
          ? (
            <div className={css.installedPanel} role="tabpanel" id={`${listId}-${tab}-panel`} aria-labelledby={`${listId}-${tab}`}>
              {tab !== 'builtin' && tabPackages.length > 0 ? (
                <div className={css.listTools}>
                  <div className={css.listSearch}>
                    <Input type="search" icon={<IconSearchOutlineRegular />} aria-label={t('searchLabel')}
                      placeholder={t('searchPlaceholder')} value={query} onChange={editQuery} />
                  </div>
                  <SegmentedControl id={`${listId}-filter`} className={css.listFilter} label={t('filterLabel')}
                    value={activeFilter} options={filterOptions} onChange={setFilter} />
                </div>
              ) : null}
              {tab !== 'builtin' && problems > 0 && activeFilter !== 'problem' ? (
                <div className={css.problemBanner} role="status">
                  <IconWarningOutlineRegular size={15} aria-hidden="true" />
                  <span>{t('problemsBanner', { count: String(problems) })}</span>
                  <Button variant="ghost" size="sm" className={css.problemOnly} onClick={showProblems}>{t('problemsOnly')}</Button>
                </div>
              ) : null}
              <div id={`${listId}-filter-${activeFilter}-panel`} aria-labelledby={`${listId}-filter-${activeFilter}`}>
                {listBody()}
              </div>
              {/* A failed package read trails the list it left incomplete. */}
              {state.status === 'error' && !refreshing
                ? (
                  <div className={css.failure}>
                    <p className={css.statusWithDot} role="alert">
                      <StateDot state="error" />{t(state.refreshStatus === 'failed' ? 'refreshError' : 'error')}
                    </p>
                    <Button variant="outline" size="sm" onClick={props.refresh}>{t('retry')}</Button>
                  </div>
                )
                : null}
            </div>
          )
          : null}
        {activated !== undefined && !state.install.open
          ? renderSlot('plugins.bundle.activation', {
            packageName: activated.name,
            onDismiss: () => { setActivation(null) },
            onOpenDetails: () => {
              setActivation(null)
              setView({ kind: 'package', name: activated.name })
            },
          }, { entryKey: activated.name }) : null}
      </div>
      {state.update === null ? null : (
        <UpdateDialog
          update={state.update}
          title={updatePkg === undefined ? state.update.packageName : packageText(updatePkg, resolveText).title}
          t={t}
          onRun={props.runUpdate}
          onClose={props.closeUpdate}
          onToggleOutput={props.toggleUpdateOutput}
          onApproveBuilds={props.approveUpdateBuildsAndRetry}
        />
      )}
      <InstallDialog
        install={state.install}
        t={t}
        onClose={props.closeInstall}
        onEditSpec={props.editInstallSpec}
        onRun={props.runInstall}
        onCancel={props.cancelInstall}
        onReconcile={props.reconcileInstall}
        onToggleDetails={props.toggleInstallDetails}
        onEnableNow={enableInstalledNow}
        onApproveBuilds={props.approveBuildsAndRetry}
      />
      {state.confirm === null
        ? null
        : (
          <ConfirmDialog
            name={packageText(
              state.packages.find(pkg => pkg.name === state.confirm?.packageName) ?? { name: state.confirm.packageName },
              resolveText,
            ).title}
            t={t}
            onConfirm={props.confirm}
            onCancel={props.cancelConfirm}
          />
        )}
    </section>
  )
}

/**
 * Render the plugin center: the first contributed tab, or a tab list once several plugins contribute one, with the
 * install and update dialogs their entries open.
 * @param props - the page's runtime, contributed tabs, install actions, and navigation store.
 * @returns the plugin center page.
 */
export function PluginCenterPage(props: PluginCenterPageProps): ReactNode {
  const { t, renderSlot } = props
  const state = props.usePluginManager(snapshot => snapshot)
  const tabs = props.usePluginTabs(snapshot => snapshot)
  const selectedTab = props.useStore(snapshot => snapshot.tab)
  const { setTab } = props.actions
  // A selected tab that left the ledger falls back to the first remaining one.
  const tab = tabs.some(item => item.id === selectedTab) ? selectedTab : tabs[0]?.id
  useEffect(() => { if (tab !== undefined && tab !== selectedTab) setTab(tab) }, [tab, selectedTab, setTab])
  const tabsId = useId()
  const [headerRef] = useState(props.createHeaderRef)
  const { ensure } = props
  useEffect(() => { ensure() }, [ensure])
  // A tab's own page replaces the heading with a crumb row and starts at the top.
  const [subpage, setSubpage] = useState<PluginTabSubpage | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const onSubpage = subpage !== null
  // A page a tab draws itself through `openPage`: it shows only while the tab that opened it stays selected.
  const [tabPage, setTabPage] = useState<{ readonly tab: string; readonly page: string } | undefined>(undefined)
  const page = tabPage !== undefined && tabPage.tab === tab ? tabPage.page : undefined
  const tabLabel = tabs.find(item => item.id === tab)?.label ?? ''
  const closePage = useCallback((): void => {
    setTabPage(undefined)
    setSubpage(null)
  }, [])
  const openPage = useCallback((key: string): void => {
    if (tab === undefined) return
    setTabPage({ tab, page: key })
    setSubpage({ title: tabLabel, onBack: closePage })
  }, [tab, tabLabel, closePage])
  // Leaving the tab closes the page it opened, crumb included.
  useEffect(() => {
    if (tabPage !== undefined && tabPage.tab !== tab) closePage()
  }, [tabPage, tab, closePage])
  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.scrollTop = 0
  }, [onSubpage])
  const tabItem = (item: { readonly id: string; readonly label: string }): SegmentedTab => ({
    value: item.id, label: item.label, id: `${tabsId}-${item.id}`, panelId: `${tabsId}-${item.id}-panel`,
  })
  const updatePkg = state.update === null ? undefined : state.packages.find(pkg => pkg.name === state.update?.packageName)
  return (
    <section className={css.page} data-plugin-panel>
      <div className={css.pageBody} data-plugin-body ref={bodyRef}>
        {subpage === null
          ? (
            <div className={`${css.pageBar}${tabs.length > 1 ? ` ${css.pageBarWithTabs}` : ''}`} data-plugin-bar ref={headerRef}>
              <PageHead>
                <div className={css.pageHeading}>
                  <h1 className={css.pageTitle} data-plugin-header-part="title">{t('centerTitle')}</h1>
                  <div className={css.pageIntro} data-plugin-header-part="intro"><span>{t('centerIntro')}</span></div>
                </div>
                {tabs[0] !== undefined && tabs.length > 1 && tab !== undefined
                  ? (
                    <div className={css.pageTabs} data-plugin-header-part="tabs">
                      <SegmentedTabs size="sm" className={css.pageTabList} label={t('tabsLabel')} value={tab}
                        onChange={setTab} items={[tabItem(tabs[0]), ...tabs.slice(1).map(tabItem)]} />
                    </div>
                  )
                  : null}
              </PageHead>
            </div>
          )
          : (
            <div className={css.centerTop} data-window-drag>
              <nav className={css.centerCrumbs} aria-label={t('centerCrumbs')}>
                <button type="button" className={css.crumb} aria-label={t('backToCenter')} onClick={subpage.onBack}>
                  <IconChevronDownOutlineRegular className={css.crumbIcon} aria-hidden="true" />
                  <span>{t('centerTitle')}</span>
                </button>
                <span className={css.crumbSeparator} aria-hidden="true" />
                <span className={css.crumbCurrent} aria-current="page">{subpage.title}</span>
              </nav>
            </div>
          )}
        {tab === undefined ? null : (
          <div className={css.tabPanel}
            {...tabs.length > 1 && subpage === null
              ? { role: 'tabpanel', id: `${tabsId}-${tab}-panel`, 'aria-labelledby': `${tabsId}-${tab}` }
              : {}}>
            {renderSlot('plugins.tab', {
              install: props.installFrom,
              update: props.openTabUpdate,
              openPackage: props.openInstalledPackage,
              setSubpage,
              page,
              openPage,
              closePage,
            }, { only: tab })}
          </div>
        )}
      </div>
      {state.update === null ? null : (
        <UpdateDialog
          update={state.update}
          title={updatePkg === undefined ? state.update.packageName : packageText(updatePkg, props.resolveText).title}
          t={t}
          onRun={props.runUpdate}
          onClose={props.closeUpdate}
          onToggleOutput={props.toggleUpdateOutput}
          onApproveBuilds={props.approveUpdateBuildsAndRetry}
        />
      )}
      <InstallDialog
        install={state.install}
        t={t}
        onClose={props.closeInstall}
        onEditSpec={props.editInstallSpec}
        onRun={props.runInstall}
        onCancel={props.cancelInstall}
        onReconcile={props.reconcileInstall}
        onToggleDetails={props.toggleInstallDetails}
        onEnableNow={props.enableInstalled}
        onApproveBuilds={props.approveBuildsAndRetry}
      />
    </section>
  )
}
