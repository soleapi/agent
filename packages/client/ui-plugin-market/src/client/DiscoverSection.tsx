/** Discover: search one plugin market index, read an entry's page, and install or update a version. */
import { useCallback, useEffect, useId, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, FailureNotice, useRetryNotice, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCodeOutlineRegular,
  IconCopyOutlineRegular, IconEllipsisOutlineRegular, IconGlobeOutlineRegular, IconInfoOutlineRegular,
  IconRefreshOutlineRegular, IconSearchOutlineRegular,
  IconSlidersTwoOutlineRegular, IconWarningOutlineRegular, Input, Menu, Modal, Pill,
  PluginArtworkDefault, StateDot, Tag, Tooltip, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MarketCompatibility, MarketListingEntry, MarketListingVersion, MarketSearchResult, MarketSort } from '@deepseek-ai/dsh-api-remotes/client'
import type { DiscoverFace, DiscoverState, ListingFailure, ListingState } from './market-store.ts'
import {
  displayDeclarations, indexLabel, indexMenuItems, installCommand, presentedVersion, sourceFacts, withText,
  type DiscoverQuery, type DisplayDeclaration, type SourceFact,
} from './presentation.ts'
import { PluginDetailSection } from './PluginDetailSection.tsx'
import css from './DiscoverSection.module.css'

/** Props of the Discover tab. */
export type DiscoverSectionProps = PropsRuntime<'plugins.tab'> & PropsLocale<'pluginMarket'> & InjectFace<DiscoverFace>

type Translate = DiscoverSectionProps['t']

/** The injected actions, without the reactive sources the renderer binds as hooks. */
type DiscoverActions = Omit<DiscoverFace, 'hooks'>

/** Typing pause before the query text is sent. */
const TEXT_DELAY_MS = 250
/** Distance below the visible list at which the next page starts loading. */
const PREFETCH_MARGIN = '480px'
/** Artwork size inside the 48px icon frame, as on the Installed tab. */
const ICON = 36
/** Artwork size inside a card's 44px icon frame. */
const CARD_ICON = 32

const FAILURE_KEYS = {
  fetch: 'readFailed',
  invalid: 'readInvalid',
  changed: 'readChanged',
} as const satisfies Record<ListingFailure, string>

const FACT_KEYS = {
  package: 'factPackage',
  registry: 'factRegistry',
  repository: 'factRepository',
  commit: 'factCommit',
  directory: 'factDirectory',
} as const satisfies Record<SourceFact['kind'], string>

function MarketIcon({ src, size }: { readonly src: string | undefined; readonly size: number }): ReactNode {
  const [failed, setFailed] = useState<string>()
  return src === undefined || src === failed
    ? <PluginArtworkDefault size={size} />
    : (
      <img className={css.image} src={src} width={size} height={size} alt="" loading="lazy" referrerPolicy="no-referrer"
        onError={() => { setFailed(src) }} />
    )
}

/**
 * Ask for the next page while armed and the returned ref's element is within `PREFETCH_MARGIN` of the visible list.
 * Each arming asks at most once; without IntersectionObserver only the "Show more" button loads more.
 */
function useLoadOnReach(armed: boolean, more: () => void): (element: HTMLElement | null) => void {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!armed || target === null || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      more()
    }, { scrollMargin: PREFETCH_MARGIN })
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [armed, target, more])
  return setTarget
}

function entryTitle(entry: MarketListingEntry, face: DiscoverActions): string {
  return entry.title === undefined ? entry.name : face.resolveText(entry.title)
}

/** A version chosen for installation, with the entry it belongs to. */
interface InstallChoice {
  readonly entry: MarketListingEntry
  readonly version: MarketListingVersion
}

/** Whether installation accepts a version: compatible, or covered by an exemption. */
function installable(compatibility: MarketCompatibility): boolean {
  return compatibility.compatible || compatibility.exempted
}

/** Whether a version carries a SemVer prerelease suffix. */
function prerelease(version: string): boolean {
  return version.split('+')[0]?.includes('-') === true
}

/** The version Update offers for an entry: the presented one when it updates the installed copy, else the newest stable update. */
function updateTarget(entry: MarketListingEntry): MarketListingVersion | undefined {
  const updates = (version: MarketListingVersion): boolean => version.update && installable(version.compatibility)
  const presented = presentedVersion(entry)
  return updates(presented) ? presented : entry.versions.find(version => updates(version) && !prerelease(version.version))
}

function formatDate(timestamp: number, language: string, style: 'medium' | 'long'): string {
  return new Intl.DateTimeFormat(language, { dateStyle: style }).format(new Date(timestamp * 1000))
}

/** What an entry's card and page do for its actions: install or update a version, or open the installed bundle. */
interface EntryCallbacks {
  readonly onInstall: (version: MarketListingVersion) => void
  readonly onUpdate: (version: MarketListingVersion) => void
  readonly onOpenInstalled: () => void
}

/** Update to one target version. */
function UpdateAction({ target, title, t, onUpdate }: {
  readonly target: MarketListingVersion
  readonly title: string
  readonly t: Translate
  readonly onUpdate: (version: MarketListingVersion) => void
}): ReactNode {
  const update = useCallback((): void => { onUpdate(target) }, [onUpdate, target])
  return (
    <Button variant="outline" size="sm" aria-label={t('updateTitle', { name: title, version: target.version })} onClick={update}>
      {t('update')}
    </Button>
  )
}

/** The one action an entry offers in its current state; Install chooses its default version, and Update its update target. */
function EntryAction({ entry, title, t, onInstall, onUpdate, onOpenInstalled }: {
  readonly entry: MarketListingEntry
  readonly title: string
  readonly t: Translate
} & EntryCallbacks): ReactNode {
  const { status } = entry.installation
  const target = updateTarget(entry)
  const version = presentedVersion(entry)
  const install = useCallback((): void => { onInstall(version) }, [onInstall, version])
  if (target !== undefined) return <UpdateAction target={target} title={title} t={t} onUpdate={onUpdate} />
  if (status !== 'not-installed') {
    return (
      <Button variant="ghost" size="sm" className={css.installed} icon={<IconCheckOutlineRegular size={13} />}
        aria-label={t('openInstalled', { name: title })} onClick={onOpenInstalled}>
        {t(status === 'update-available' ? 'statusUpdate' : status === 'provided' ? 'statusProvided' : 'statusInstalled')}
      </Button>
    )
  }
  if (!version.compatibility.compatible && !version.compatibility.exempted) {
    return (
      <Tooltip label={t('noCompatibleVersion', { runtime: version.compatibility.runtimeVersion })} side="bottom" portal delayMs={300}>
        <Button variant="outline" size="sm" className={css.blocked} aria-disabled="true" aria-label={t('installTitle', { name: title })}>
          {t('install')}
        </Button>
      </Tooltip>
    )
  }
  return <Button variant="primary" size="sm" aria-label={t('installTitle', { name: title })} onClick={install}>{t('install')}</Button>
}

/**
 * One entry as a card: artwork, title and author beside its action, two lines of description, then its category,
 * labels, version, measures, and date.
 */
function EntryCard({ entry, t, face, language, labels, categories, measures, onOpen, onInstall, onUpdate, onOpenInstalled }: {
  readonly entry: MarketListingEntry
  readonly t: Translate
  readonly face: DiscoverActions
  readonly language: string
  readonly labels: readonly DisplayDeclaration<unknown>[]
  readonly categories: readonly DisplayDeclaration<unknown>[]
  /** The index's declared sort keys, shown with the entry's own values. */
  readonly measures: readonly DisplayDeclaration<unknown>[]
  readonly onOpen: () => void
} & EntryCallbacks): ReactNode {
  const title = entryTitle(entry, face)
  const version = presentedVersion(entry)
  const date = formatDate(version.publishTimestamp, language, 'medium')
  const byline = entry.author ?? (title === entry.name ? undefined : entry.name)
  const category = categories.find(item => item.id === entry.metadata.category)
  const compact = new Intl.NumberFormat(language, { notation: 'compact' })
  return (
    <li className={css.card} data-market-entry={entry.name}>
      <div className={css.cardHead}>
        <span className={css.icon} aria-hidden="true"><MarketIcon src={entry.icon} size={CARD_ICON} /></span>
        <div className={css.main}>
          <button type="button" className={css.cardOpen} aria-label={t('openEntry', { name: title })} onClick={onOpen}>{title}</button>
          {byline === undefined ? null : <span className={css.byline}>{byline}</span>}
        </div>
        <div className={css.cardEnd}>
          <EntryAction entry={entry} title={title} t={t} onInstall={onInstall} onUpdate={onUpdate} onOpenInstalled={onOpenInstalled} />
        </div>
      </div>
      {entry.description === undefined ? null : <span className={css.description}>{face.resolveText(entry.description)}</span>}
      <div className={css.cardFoot}>
        {category === undefined ? null : <span className={css.category}>{category.title}</span>}
        {labels.filter(label => entry.metadata.labels.includes(label.id)).map(label => <Tag key={label.id}>{label.title}</Tag>)}
        <span className={css.version}>{version.version}</span>
        {measures.flatMap((measure) => {
          const value = entry.metadata.sortKeys[measure.id]
          return value === undefined ? [] : [<span key={measure.id}>{measure.title} {compact.format(value)}</span>]
        })}
        <span className={css.date}>{date}</span>
      </div>
    </li>
  )
}

/** One row of the version list: its state tags, and Update for a newer version of a registry copy or Install while nothing is installed. */
function VersionRow({ entry, version, title, t, language, onInstall, onUpdate }: {
  readonly entry: MarketListingEntry
  readonly version: MarketListingVersion
  readonly title: string
  readonly t: Translate
  readonly language: string
  readonly onInstall: (version: MarketListingVersion) => void
  readonly onUpdate: (version: MarketListingVersion) => void
}): ReactNode {
  const current = entry.installation.installedVersion === version.version
  const { compatibility } = version
  const accepted = installable(compatibility)
  const update = useCallback((): void => { onUpdate(version) }, [onUpdate, version])
  const install = useCallback((): void => { onInstall(version) }, [onInstall, version])
  return (
    <li className={css.versionRow} data-market-version={version.version}>
      <div className={css.main}>
        <div className={css.titleRow}>
          <span className={css.strong}>{version.version}</span>
          {version.version === entry.defaultVersion ? <Tag tone="info">{t('versionDefault')}</Tag> : null}
          {prerelease(version.version) ? <Tag tone="neutral">{t('versionPrerelease')}</Tag> : null}
          {current ? <Tag tone="success">{t('versionInstalled')}</Tag> : null}
          {compatibility.compatible ? null : <Tag tone="warning">{t(compatibility.exempted ? 'versionExempted' : 'versionIncompatible')}</Tag>}
        </div>
        <span className={css.meta}>
          {compatibility.compatible
            ? formatDate(version.publishTimestamp, language, 'medium')
            : compatibility.exempted
              ? t('exempted')
              : t('incompatible', { runtime: compatibility.runtimeVersion, range: Object.values(compatibility.requirements).join(' ') })}
        </span>
      </div>
      {accepted && version.update ? (
        <Button variant="ghost" size="sm" aria-label={t('updateTitle', { name: title, version: version.version })}
          onClick={update}>
          {t('update')}
        </Button>
      ) : null}
      {/* Installation never goes over an installed copy; only an update replaces it. */}
      {accepted && entry.installation.status === 'not-installed' ? (
        <Button variant="ghost" size="sm" aria-label={t('installVersionTitle', { name: title, version: version.version })}
          onClick={install}>
          {t('install')}
        </Button>
      ) : null}
    </li>
  )
}

/** How an entry's page offers it: install a compatible version, nothing compatible, update, or an installed state. */
type DetailStatus =
  | { readonly kind: 'install'; readonly versions: readonly MarketListingVersion[] }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'update'; readonly target: MarketListingVersion | undefined }
  | { readonly kind: 'installed' }
  | { readonly kind: 'different' }
  | { readonly kind: 'provided' }

/** The page's offer for an entry; an update the Plugins page can run comes before every installed state. */
function detailStatus(entry: MarketListingEntry): DetailStatus {
  const target = updateTarget(entry)
  if (target !== undefined) return { kind: 'update', target }
  switch (entry.installation.status) {
    case 'not-installed': {
      const versions = entry.versions.filter(version => installable(version.compatibility))
      return versions.length === 0 ? { kind: 'blocked' } : { kind: 'install', versions }
    }
    case 'update-available': return { kind: 'update', target: undefined }
    case 'installed': return { kind: 'installed' }
    case 'different-version': return { kind: 'different' }
    case 'provided': return { kind: 'provided' }
  }
}

/** How long a copy button reads as copied. */
const COPIED_MS = 1500

/** Copy text to the clipboard; the flag reads true for a moment after a copy succeeds. */
function useCopy(): readonly [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const timer = setTimeout(() => { setCopied(false) }, COPIED_MS)
    return () => { clearTimeout(timer) }
  }, [copied])
  const copy = useCallback((text: string): void => { void writeClipboard(text).then((ok) => { if (ok) setCopied(true) }) }, [])
  return [copied, copy]
}

/** Open an absolute http(s) address outside the app. */
function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** The host of an address, or the address as written when it does not parse. */
function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : url
}

/** Where a version installs from, as one short line. */
function sourceLine(version: MarketListingVersion, t: Translate): string {
  const { source } = version
  if (source.type === 'git') return t('sourceGit', { repository: hostOf(source.url) })
  return source.registry === undefined ? t('sourceNpmDefault') : t('sourceNpm', { registry: hostOf(source.registry) })
}

/** The note under an entry's description: an available update, an installed copy of another version, or incompatibility. */
function DetailNotice({ entry, status, t, language }: {
  readonly entry: MarketListingEntry
  readonly status: DetailStatus
  readonly t: Translate
  readonly language: string
}): ReactNode {
  const presented = presentedVersion(entry)
  const installed = entry.installation.installedVersion
  const { compatibility } = presented
  let tone: 'info' | 'warning'
  let text: string
  switch (status.kind) {
    case 'update': {
      const version = status.target ?? presented
      const values = { version: version.version, date: formatDate(version.publishTimestamp, language, 'medium') }
      tone = 'info'
      text = installed === undefined ? t('updateNoticeUnknown', values) : t('updateNotice', { ...values, installed })
      break
    }
    case 'different':
      tone = 'info'
      text = installed === undefined
        ? t('differentNoticeUnknown', { version: presented.version })
        : t('differentNotice', { installed, version: presented.version })
      break
    case 'blocked':
    case 'install':
      if (compatibility.compatible) return null
      tone = 'warning'
      text = compatibility.exempted
        ? t('exempted')
        : t('blockedNotice', { runtime: compatibility.runtimeVersion, range: Object.values(compatibility.requirements).join(' ') })
      break
    case 'installed':
    case 'provided':
      return null
  }
  return (
    <p className={css.detailNotice} data-tone={tone} role="note">
      {tone === 'warning' ? <IconWarningOutlineRegular size={15} aria-hidden="true" /> : <IconInfoOutlineRegular size={15} aria-hidden="true" />}
      <span>{text}</span>
    </p>
  )
}

/** Versions the page lists before the person asks for all of them. */
const VERSIONS_SHOWN = 3

function EntryDetail({ entry, listing, t, face, hooks, language, categories, labels, measures, onInstall, onUpdate, onOpenInstalled }: {
  readonly entry: MarketListingEntry
  readonly listing: MarketSearchResult
  readonly t: Translate
  readonly face: DiscoverActions
  /** The detail section's bound hooks. */
  readonly hooks: Pick<DiscoverSectionProps, 'useDetails' | 'useLocale'>
  readonly language: string
  readonly categories: readonly DisplayDeclaration<unknown>[]
  readonly labels: readonly DisplayDeclaration<unknown>[]
  /** The index's declared sort keys, shown with the entry's own values. */
  readonly measures: readonly DisplayDeclaration<unknown>[]
} & EntryCallbacks): ReactNode {
  const title = entryTitle(entry, face)
  const presented = presentedVersion(entry)
  const status = detailStatus(entry)
  const [picked, setPicked] = useState<string>()
  const [menu, setMenu] = useState<'versions' | 'more' | null>(null)
  const [allVersions, setAllVersions] = useState(false)
  const [copied, copy] = useCopy()
  const ids = useId()
  const description = entry.description === undefined ? undefined : face.resolveText(entry.description)
  const installedKind = status.kind === 'installed' || status.kind === 'different' || status.kind === 'provided'
    || (status.kind === 'update' && entry.installation.status !== 'not-installed')
  const installedVersion = installedKind ? entry.installation.installedVersion : undefined
  const choices = status.kind === 'install' ? status.versions : []
  // Installation starts from the presented version when it is installable, else from the newest installable one.
  const chosen = choices.find(version => version.version === picked)
    ?? (choices.includes(presented) ? presented : choices[0]) ?? presented
  // The command installs what the main action would: the chosen version, the update target, or the presented one.
  const commandVersion = status.kind === 'update' ? status.target ?? presented : chosen
  const command = listing.profile === undefined ? undefined : installCommand(listing.profile, commandVersion.install.spec)
  const category = categories.find(item => item.id === entry.metadata.category)
  const shownLabels = labels.filter(label => entry.metadata.labels.includes(label.id))
  const compact = new Intl.NumberFormat(language, { notation: 'compact' })
  const { compatibility } = presented
  const moreItems = [
    ...command === undefined ? [] : [{ id: 'copy', label: t('copyCommand'), icon: <IconCopyOutlineRegular size={14} /> }],
    ...entry.homepage === undefined ? [] : [{ id: 'homepage', label: t('openHomepage'), icon: <IconGlobeOutlineRegular size={14} /> }],
    ...entry.repository === undefined ? [] : [{ id: 'repository', label: t('openSourceCode'), icon: <IconCodeOutlineRegular size={14} /> }],
    ...installedKind ? [{ id: 'manage', label: t('manageInstalled'), icon: <IconSlidersTwoOutlineRegular size={14} /> }] : [],
  ]
  const { homepage, repository } = entry
  const chooseMore = useCallback((id: string): void => {
    setMenu(null)
    if (id === 'copy' && command !== undefined) copy(command)
    else if (id === 'homepage' && homepage !== undefined) openExternal(homepage)
    else if (id === 'repository' && repository !== undefined) openExternal(repository.url)
    else if (id === 'manage') onOpenInstalled()
  }, [command, copy, homepage, repository, onOpenInstalled])
  const closeMenu = useCallback((): void => { setMenu(null) }, [])
  const pickVersion = useCallback((id: string): void => { setPicked(id); setMenu(null) }, [])
  const toggleVersions = useCallback((): void => { setMenu(open => open === 'versions' ? null : 'versions') }, [])
  const toggleMore = useCallback((): void => { setMenu(open => open === 'more' ? null : 'more') }, [])
  const installChosen = useCallback((): void => { onInstall(chosen) }, [onInstall, chosen])
  const pendingTarget = status.kind === 'update' ? status.target : undefined
  const runUpdate = useCallback((): void => {
    if (pendingTarget === undefined) onOpenInstalled()
    else onUpdate(pendingTarget)
  }, [pendingTarget, onOpenInstalled, onUpdate])
  const copyCommand = useCallback((): void => { if (command !== undefined) copy(command) }, [command, copy])
  const toggleAllVersions = useCallback((): void => { setAllVersions(all => !all) }, [])
  const manage = <Button variant="outline" className={css.detailOutline} onClick={onOpenInstalled}>{t('manage')}</Button>
  let primary: ReactNode
  switch (status.kind) {
    case 'install':
      primary = (
        <>
          {choices.length < 2 ? null : (
            <Menu open={menu === 'versions'} onClose={closeMenu} portal autoFocus align="end" selectedId={chosen.version}
              items={choices.map(version => ({
                id: version.version,
                label: (
                  <span className={css.pickItem}>
                    <span className={css.mono}>{t('versionLabel', { version: version.version })}</span>
                    {version.version === entry.defaultVersion ? <Tag tone="info">{t('versionDefault')}</Tag> : null}
                    {prerelease(version.version) ? <Tag tone="neutral">{t('versionPrerelease')}</Tag> : null}
                  </span>
                ),
              }))}
              onSelect={pickVersion}
              anchor={(
                <Button variant="outline" className={css.detailOutline} aria-haspopup="menu" aria-expanded={menu === 'versions'}
                  aria-label={t('pickVersion', { version: chosen.version })} onClick={toggleVersions}>
                  <span className={css.mono}>{t('versionLabel', { version: chosen.version })}</span>
                  <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
                </Button>
              )} />
          )}
          <Button variant="primary" aria-label={t('installVersionTitle', { name: title, version: chosen.version })}
            onClick={installChosen}>
            {t('install')}
          </Button>
        </>
      )
      break
    case 'blocked':
      primary = <Button variant="outline" className={css.detailOutline} disabled>{t('versionIncompatible')}</Button>
      break
    case 'update': {
      const version = status.target ?? presented
      primary = (
        <>
          <Button variant="primary" aria-label={t('updateTitle', { name: title, version: version.version })}
            onClick={runUpdate}>
            {t('updateTo', { version: version.version })}
          </Button>
          {entry.installation.status === 'not-installed' ? null : manage}
        </>
      )
      break
    }
    case 'installed':
    case 'different':
    case 'provided':
      primary = (
        <>
          <span className={css.installedState}>
            <IconCheckOutlineRegular size={14} aria-hidden="true" />
            {t(status.kind === 'provided' ? 'statusProvided' : 'statusInstalled')}
          </span>
          {manage}
        </>
      )
      break
  }
  const shownVersions = allVersions ? entry.versions : entry.versions.slice(0, VERSIONS_SHOWN)
  return (
    <div className={css.detail} data-market-detail={entry.name}>
      <section className={css.overview} aria-labelledby={`${ids}-title`}>
        <div className={css.overviewHead}>
          <span className={css.overviewIcon} aria-hidden="true"><MarketIcon src={entry.icon} size={ICON} /></span>
          <div className={css.overviewMain}>
            <div className={css.titleRow}>
              <h1 id={`${ids}-title`} className={css.detailTitle}>{title}</h1>
              <span className={css.versionTag}>{t('versionLabel', { version: installedVersion ?? presented.version })}</span>
              {status.kind === 'provided' ? <Tag tone="info">{t('statusProvided')}</Tag> : null}
            </div>
            {entry.author === undefined && title === entry.name ? null : (
              <div className={css.overviewByline}>
                {entry.author === undefined ? null : <span>{entry.author}</span>}
                {title === entry.name ? null : <span className={css.mono}>{entry.name}</span>}
              </div>
            )}
          </div>
          <div className={css.detailActions}>
            {primary}
            {moreItems.length === 0 ? null : (
              <Menu open={menu === 'more'} onClose={closeMenu} portal autoFocus align="end" items={moreItems}
                onSelect={chooseMore}
                anchor={(
                  <Button variant="outline" className={css.detailIconButton} aria-label={t('moreActions')} aria-haspopup="menu"
                    aria-expanded={menu === 'more'} onClick={toggleMore}
                    icon={<IconEllipsisOutlineRegular size={16} />} />
                )} />
            )}
          </div>
        </div>
        {description === undefined ? null : <p className={css.detailDescription}>{description}</p>}
        <div className={css.detailMeta}>
          {category === undefined ? null : <span className={css.category}>{category.title}</span>}
          {shownLabels.map(label => <Tag key={label.id}>{label.title}</Tag>)}
          {category === undefined && shownLabels.length === 0 ? null : <span className={css.metaDivider} aria-hidden="true" />}
          <span className={css.metaFacts}>
            {measures.flatMap((measure) => {
              const value = entry.metadata.sortKeys[measure.id]
              return value === undefined ? [] : [<span key={measure.id}>{measure.title} {compact.format(value)}</span>]
            })}
            <span>{t('updatedOn', { date: formatDate(presented.publishTimestamp, language, 'long') })}</span>
            <span className={css.compatibility} data-compatible={compatibility.compatible}>
              {compatibility.compatible
                ? <IconCheckOutlineRegular size={13} aria-hidden="true" />
                : <IconWarningOutlineRegular size={13} aria-hidden="true" />}
              {t(compatibility.compatible ? 'compatible' : compatibility.exempted ? 'versionExempted' : 'versionIncompatible')}
            </span>
          </span>
        </div>
        <DetailNotice entry={entry} status={status} t={t} language={language} />
      </section>
      <div className={css.detailColumns}>
        <article className={css.readme} aria-labelledby={`${ids}-readme`}>
          <header className={css.readmeHead}>
            <h2 id={`${ids}-readme`} className={css.cardTitle}>{t('readmeTitle')}</h2>
            <span className={css.readmeMeta}>{t('readmeVersion', { version: presented.version })}</span>
          </header>
          <div className={css.readmeBody}>
            <PluginDetailSection request={{ url: listing.url, name: entry.name, version: presented.version, npm: presented.source.type === 'npm' }}
              lead={{ title, name: entry.name, description }} t={t}
              loadDetail={face.loadDetail} retryDetail={face.retryDetail} detailImage={face.detailImage}
              useDetails={hooks.useDetails} useLocale={hooks.useLocale} />
          </div>
        </article>
        <aside className={css.detailAside} aria-label={t('asideLabel')}>
          <section className={css.asideCard} aria-labelledby={`${ids}-install`}>
            <h2 id={`${ids}-install`} className={css.cardTitle}>{t(installedKind ? 'installedInfoTitle' : 'installInfoTitle')}</h2>
            <dl className={css.asideRows}>
              {installedVersion === undefined ? null : (
                <div><dt>{t('installedVersion')}</dt><dd className={css.mono}>{t('versionLabel', { version: installedVersion })}</dd></div>
              )}
              <div><dt>{t('sourceLabel')}</dt><dd>{sourceLine(commandVersion, t)}</dd></div>
            </dl>
            {command === undefined ? null : (
              <div className={css.command}>
                <div className={css.commandHead}>
                  <span>{t('commandTitle')}</span>
                  <Button variant="ghost" size="sm" className={css.copyButton} data-copied={copied}
                    icon={copied ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />}
                    aria-label={t('copyCommand')} onClick={copyCommand}>
                    {t(copied ? 'copied' : 'copy')}
                  </Button>
                </div>
                <code className={css.commandText}>{command}</code>
                <p className={css.commandHint}>{t('commandHint', { profile: listing.profile as string })}</p>
              </div>
            )}
          </section>
          <section className={css.asideCard} aria-labelledby={`${ids}-versions`}>
            <h2 id={`${ids}-versions`} className={css.cardTitle}>
              {t('versionsTitle')}
              <span className={css.cardCount}>{entry.versions.length}</span>
            </h2>
            <ul className={css.versions} aria-label={t('versionsLabel', { name: title })}>
              {shownVersions.map(item => (
                <VersionRow key={item.version} entry={entry} version={item} title={title} t={t} language={language}
                  onInstall={onInstall} onUpdate={onUpdate} />
              ))}
            </ul>
            {entry.versions.length <= VERSIONS_SHOWN ? null : (
              <Button variant="ghost" size="sm" className={css.versionsToggle} aria-expanded={allVersions}
                onClick={toggleAllVersions}>
                {allVersions ? t('collapseVersions') : t('showAllVersions', { count: String(entry.versions.length) })}
              </Button>
            )}
          </section>
          <section className={css.asideCard} aria-labelledby={`${ids}-facts`}>
            <h2 id={`${ids}-facts`} className={css.cardTitle}>{t('detailsTitle')}</h2>
            <dl className={css.facts}>
              {entry.author === undefined ? null : <div><dt>{t('factAuthor')}</dt><dd>{entry.author}</dd></div>}
              {category === undefined ? null : <div><dt>{t('factCategory')}</dt><dd>{category.title}</dd></div>}
              {entry.metadata.keywords.length === 0 ? null : (
                <div><dt>{t('factKeywords')}</dt><dd className={css.keywords}>{entry.metadata.keywords.map(keyword => <span key={keyword}>{keyword}</span>)}</dd></div>
              )}
              {entry.homepage === undefined ? null : (
                <div>
                  <dt>{t('factHomepage')}</dt>
                  <dd><a className={css.link} href={entry.homepage} target="_blank" rel="noopener noreferrer">{entry.homepage}</a></dd>
                </div>
              )}
              {entry.repository === undefined ? null : (
                <div>
                  <dt>{t('factSourceCode')}</dt>
                  <dd>
                    <a className={css.link} href={entry.repository.url} target="_blank" rel="noopener noreferrer">{entry.repository.url}</a>
                    {entry.repository.directory === undefined ? null : <> <code>{entry.repository.directory}</code></>}
                  </dd>
                </div>
              )}
              {sourceFacts(entry.name, presented).map(fact => (
                <div key={fact.kind}><dt>{t(FACT_KEYS[fact.kind])}</dt><dd><code>{fact.value}</code></dd></div>
              ))}
              <div><dt>{t('factPublished')}</dt><dd>{formatDate(presented.publishTimestamp, language, 'long')}</dd></div>
              <div><dt>{t('factMarket')}</dt><dd>{face.resolveText(listing.title)}</dd></div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  )
}

function ConfirmDialog({ choice, t, face, onCancel, onConfirm }: {
  readonly choice: InstallChoice | null
  readonly t: Translate
  readonly face: DiscoverActions
  readonly onCancel: () => void
  readonly onConfirm: (choice: InstallChoice) => void
}): ReactNode {
  return choice === null ? null : <ConfirmBody choice={choice} t={t} face={face} onCancel={onCancel} onConfirm={onConfirm} />
}

function ConfirmBody({ choice, t, face, onCancel, onConfirm }: {
  readonly choice: InstallChoice
  readonly t: Translate
  readonly face: DiscoverActions
  readonly onCancel: () => void
  readonly onConfirm: (choice: InstallChoice) => void
}): ReactNode {
  const { entry, version } = choice
  const title = entryTitle(entry, face)
  const confirm = useCallback((): void => { onConfirm(choice) }, [choice, onConfirm])
  return (
    <Modal open onClose={onCancel} title={t('confirmTitle', { name: title })} closeLabel={t('close')} className={css.dialog as string}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" autoFocus onClick={confirm}>{t('install')}</Button>
        </>
      )}>
      <div className={css.dialogBody}>
        <div className={css.confirmHead}>
          <span className={css.icon} aria-hidden="true"><MarketIcon src={entry.icon} size={ICON} /></span>
          <div className={css.main}>
            <span className={css.strong}>{title}</span>
            <span className={css.meta}>{version.version}</span>
          </div>
        </div>
        <dl className={css.facts}>
          {entry.author === undefined ? null : <div><dt>{t('factAuthor')}</dt><dd>{entry.author}</dd></div>}
          {sourceFacts(entry.name, version).map(fact => (
            <div key={fact.kind}><dt>{t(FACT_KEYS[fact.kind])}</dt><dd><code>{fact.value}</code></dd></div>
          ))}
        </dl>
        {version.compatibility.compatible ? null : (
          <p className={css.notice} role="note"><IconWarningOutlineRegular size={14} aria-hidden="true" /><span>{t('exempted')}</span></p>
        )}
        <p className={css.notice} role="note"><IconWarningOutlineRegular size={14} aria-hidden="true" /><span>{t('installTrust')}</span></p>
      </div>
    </Modal>
  )
}

function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <ul className={css.cards} role="status" aria-label={label} aria-busy="true">
      {[0, 1, 2, 3].map(index => (
        <li key={index} className={css.card} aria-hidden="true">
          <span className={`${css.icon} ${css.skeletonFill}`} />
          <div className={css.main}>
            <span className={`${css.skeletonBar} ${css.skeletonTitle} ${css.skeletonFill}`} />
            <span className={`${css.skeletonBar} ${css.skeletonDescription} ${css.skeletonFill}`} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** The toolbar menu that is open; at most one is. */
type OpenMenu = 'market' | 'sort' | 'filter' | null

/** The sort menu id of a sort. */
function sortMenuId(sort: MarketSort): string {
  return sort.kind === 'key' ? `key:${sort.id}` : sort.kind
}

/** Whether a query selects every plugin of the index. */
function unfiltered(query: DiscoverQuery): boolean {
  return query.text.trim() === '' && query.category === null && query.labels.length === 0
}

/** The list-level actions an entry binds to itself. */
interface ListActions {
  readonly onInstall: (choice: InstallChoice) => void
  readonly onUpdate: (choice: InstallChoice) => void
  readonly openPackage: (name: string) => void
}

/** An opened entry's page, with the list actions bound to that entry. */
function EntryPage({ entry, listing, t, face, hooks, language, categories, labels, measures, onInstall, onUpdate, openPackage }: {
  readonly entry: MarketListingEntry
  readonly listing: MarketSearchResult
  readonly t: Translate
  readonly face: DiscoverActions
  readonly hooks: Pick<DiscoverSectionProps, 'useDetails' | 'useLocale'>
  readonly language: string
  readonly categories: readonly DisplayDeclaration<unknown>[]
  readonly labels: readonly DisplayDeclaration<unknown>[]
  readonly measures: readonly DisplayDeclaration<unknown>[]
} & ListActions): ReactNode {
  const { name } = entry
  const install = useCallback((version: MarketListingVersion): void => { onInstall({ entry, version }) }, [entry, onInstall])
  const update = useCallback((version: MarketListingVersion): void => { onUpdate({ entry, version }) }, [entry, onUpdate])
  const openInstalled = useCallback((): void => { openPackage(name) }, [name, openPackage])
  return (
    <EntryDetail entry={entry} listing={listing} t={t} face={face} hooks={hooks} language={language}
      categories={categories} labels={labels} measures={measures}
      onInstall={install} onUpdate={update} onOpenInstalled={openInstalled} />
  )
}

/** One result card, with the list actions bound to its entry. */
function EntryCardRow({ entry, t, face, language, labels, categories, measures, onOpen, onInstall, onUpdate, openPackage }: {
  readonly entry: MarketListingEntry
  readonly t: Translate
  readonly face: DiscoverActions
  readonly language: string
  readonly labels: readonly DisplayDeclaration<unknown>[]
  readonly categories: readonly DisplayDeclaration<unknown>[]
  readonly measures: readonly DisplayDeclaration<unknown>[]
  readonly onOpen: (entry: MarketListingEntry) => void
} & ListActions): ReactNode {
  const open = useCallback((): void => { onOpen(entry) }, [entry, onOpen])
  const install = useCallback((version: MarketListingVersion): void => { onInstall({ entry, version }) }, [entry, onInstall])
  const update = useCallback((version: MarketListingVersion): void => { onUpdate({ entry, version }) }, [entry, onUpdate])
  const openInstalled = useCallback((): void => { openPackage(entry.name) }, [entry.name, openPackage])
  return (
    <EntryCard entry={entry} t={t} face={face} language={language} labels={labels} categories={categories} measures={measures}
      onOpen={open} onInstall={install} onUpdate={update} onOpenInstalled={openInstalled} />
  )
}

/** One category filter pill; `null` selects every category. */
function CategoryPill({ id, active, onSelect, children }: {
  readonly id: string | null
  readonly active: boolean
  readonly onSelect: (id: string | null) => void
  readonly children: ReactNode
}): ReactNode {
  const choose = useCallback((): void => { onSelect(id) }, [id, onSelect])
  return <Pill className={css.categoryPill} active={active} aria-pressed={active} onClick={choose}>{children}</Pill>
}

function Browser({ state, listing, t, face, hooks, language, onInstall, onUpdate, openPackage, setSubpage }: {
  readonly state: DiscoverState
  readonly listing: ListingState
  readonly t: Translate
  readonly face: DiscoverActions
  readonly hooks: Pick<DiscoverSectionProps, 'useDetails' | 'useLocale'>
  readonly language: string
  readonly onInstall: (choice: InstallChoice) => void
  readonly onUpdate: (choice: InstallChoice) => void
  readonly openPackage: (name: string) => void
  readonly setSubpage: DiscoverSectionProps['setSubpage']
}): ReactNode {
  const { query, value } = listing
  const [text, setText] = useState(query.text)
  const [menu, setMenu] = useState<OpenMenu>(null)
  const { message, ...feedback } = useRetryNotice(listing.failure === null ? undefined : t(FAILURE_KEYS[listing.failure]),
    listing.status === 'loading' || listing.status === 'more', face.retry)
  const [opened, setOpened] = useState<MarketListingEntry | null>(null)
  useEffect(() => {
    if (text === query.text) return undefined
    const timer = setTimeout(() => { face.search(withText(query, text)) }, TEXT_DELAY_MS)
    return () => { clearTimeout(timer) }
  }, [text, query, face])
  const declarations = useMemo(() => ({
    categories: value === null ? [] : displayDeclarations(value.metadata.categories, face.resolveText, language),
    labels: value === null ? [] : displayDeclarations(value.metadata.labels, face.resolveText, language),
    sortKeys: value === null ? [] : displayDeclarations(value.metadata.sortKeys, face.resolveText, language),
  }), [value, face, language])
  // A reload keeps the opened plugin current while its page is loaded.
  const openEntry = opened === null || value === null ? undefined : value.entries.find(entry => entry.name === opened.name) ?? opened
  // The page heads an opened plugin with a crumb back to this list.
  const subpageTitle = openEntry === undefined ? undefined : entryTitle(openEntry, face)
  useEffect(() => {
    if (subpageTitle === undefined) return undefined
    setSubpage({ title: subpageTitle, onBack: () => { setOpened(null) } })
    return () => { setSubpage(null) }
  }, [subpageTitle, setSubpage])
  // Reaching the end of the list loads the next page; a page that leaves the end in view loads another.
  const reachMore = useLoadOnReach(listing.status === 'ready' && value !== null && value.nextOffset !== null, face.more)
  const { sortKeys } = declarations
  const chooseSort = useCallback((id: string): void => {
    setMenu(null)
    const { sort } = query
    if (id === 'direction' && (sort.kind === 'published' || sort.kind === 'key')) {
      face.search({ ...query, sort: { ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' } })
      return
    }
    if (id === 'index' || id === 'relevance') {
      face.search({ ...query, sort: { kind: id } })
      return
    }
    if (id === 'published') {
      face.search({ ...query, sort: { kind: 'published', direction: 'desc' } })
      return
    }
    const key = sortKeys.find(item => `key:${item.id}` === id)
    /* v8 ignore next -- every other menu id names a declared sort key */
    if (key !== undefined) face.search({ ...query, sort: { kind: 'key', id: key.id, direction: key.declaration.order } })
  }, [face, query, sortKeys])
  const closeMenu = useCallback((): void => { setMenu(null) }, [])
  const toggleFilter = useCallback((): void => { setMenu(open => open === 'filter' ? null : 'filter') }, [])
  const toggleSort = useCallback((): void => { setMenu(open => open === 'sort' ? null : 'sort') }, [])
  const toggleMarket = useCallback((): void => { setMenu(open => open === 'market' ? null : 'market') }, [])
  const editText = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setText(event.target.value) }, [])
  const toggleLabel = useCallback((id: string): void => {
    const labels = query.labels.includes(id) ? query.labels.filter(label => label !== id) : [...query.labels, id]
    face.search({ ...query, labels })
  }, [face, query])
  const chooseIndex = useCallback((id: string): void => {
    setMenu(null)
    face.select(id)
  }, [face])
  const chooseCategory = useCallback((category: string | null): void => { face.search({ ...query, category }) }, [face, query])
  if (openEntry !== undefined && value !== null) {
    return (
      <EntryPage entry={openEntry} listing={value} t={t} face={face} hooks={hooks} language={language}
        categories={declarations.categories} labels={declarations.labels} measures={declarations.sortKeys}
        onInstall={onInstall} onUpdate={onUpdate} openPackage={openPackage} />
    )
  }
  const indexItems = indexMenuItems(state.indexes, face.resolveText)
  const market = indexItems.find(item => item.id === listing.url)?.label ?? indexLabel({ url: listing.url }, face.resolveText)
  const { sort } = query
  const sortOptions = [
    ...query.text.trim() === '' ? [] : [{ id: 'relevance', label: t('sortRelevance') }],
    { id: 'index', label: t('sortDefault') },
    { id: 'published', label: t('sortPublished') },
    ...declarations.sortKeys.map(item => ({ id: `key:${item.id}`, label: item.title })),
  ]
  // The Controller drops a sort key the index no longer declares, and relevance follows the text.
  const sortName = (sortOptions.find(option => option.id === sortMenuId(sort)) as { label: string }).label
  const directed = sort.kind === 'published' || sort.kind === 'key'
  const busy = listing.status === 'loading' && value !== null
  return (
    <>
      <div className={css.toolbar} data-discover-toolbar>
        <Input className={css.search as string} type="search" icon={<IconSearchOutlineRegular size={16} />} value={text}
          placeholder={t('search')} aria-label={t('search')} onChange={editText} />
        {declarations.labels.length === 0 ? null : (
          <Menu open={menu === 'filter'} onClose={closeMenu} portal autoFocus align="end" selectedIds={query.labels}
            items={declarations.labels.map(item => ({ id: item.id, label: item.title }))}
            onSelect={toggleLabel}
            anchor={(
              <Button variant="outline" className={css.toolButton} aria-haspopup="menu" aria-expanded={menu === 'filter'}
                icon={<IconSlidersTwoOutlineRegular size={16} />} onClick={toggleFilter}>
                {query.labels.length === 0 ? t('filter') : t('filterCount', { count: String(query.labels.length) })}
              </Button>
            )} />
        )}
        <Menu open={menu === 'sort'} onClose={closeMenu} portal autoFocus align="end" selectedId={sortMenuId(sort)}
          items={sortOptions}
          {...directed
            ? { footer: [{ id: 'direction', label: t(sort.direction === 'asc' ? 'switchToDescending' : 'switchToAscending') }] }
            : {}}
          onSelect={chooseSort}
          anchor={(
            <Button variant="outline" className={css.toolButton} aria-haspopup="menu" aria-expanded={menu === 'sort'}
              onClick={toggleSort}>
              {t('sortBy', { sort: sortName })}
              <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
            </Button>
          )} />
        <Tooltip label={t('refresh')} side="bottom" portal delayMs={500} focusDelayMs={500}>
          <Button variant="outline" className={css.toolIconButton} aria-label={t('refresh')} disabled={listing.status === 'loading'}
            onClick={face.refresh} icon={busy ? <StateDot state="ongoing" /> : <IconRefreshOutlineRegular size={16} />} />
        </Tooltip>
        <Menu open={menu === 'market'} onClose={closeMenu} portal autoFocus align="end" selectedId={listing.url}
          items={indexItems.map(({ id, label }) => ({ id, label: <span className={css.indexMenuName}>{label}</span> }))}
          onSelect={chooseIndex}
          anchor={(
            <Button variant="outline" className={css.toolIconButton} aria-haspopup="menu" aria-expanded={menu === 'market'}
              aria-label={t('marketMenu', { market })} title={market} onClick={toggleMarket}
              icon={<IconEllipsisOutlineRegular size={16} />} />
          )} />
      </div>
      {declarations.categories.length === 0 ? null : (
        <div className={css.categories} role="group" aria-label={t('categoriesLabel')}>
          <CategoryPill id={null} active={query.category === null} onSelect={chooseCategory}>{t('allCategories')}</CategoryPill>
          {declarations.categories.map(item => (
            <CategoryPill key={item.id} id={item.id} active={query.category === item.id} onSelect={chooseCategory}>
              {item.title}
            </CategoryPill>
          ))}
        </div>
      )}
      {message === undefined ? null : (
        <FailureNotice message={message} retryLabel={t('retry')} {...feedback} />
      )}
      {value === null
        // Without a read to show, the page waits under the skeleton unless the read failed.
        ? message === undefined ? <ListSkeleton label={t('loading')} /> : null
        : value.total === 0
          // Results are published together with the query they answer.
          ? message === undefined && <p className={css.muted}>{t(unfiltered(listing.answered as DiscoverQuery) ? 'emptyIndex' : 'noMatches')}</p>
          : (
            <>
              <ul className={css.cards} aria-busy={busy}>
                {value.entries.map(entry => (
                  <EntryCardRow key={entry.name} entry={entry} t={t} face={face} language={language} labels={declarations.labels}
                    categories={declarations.categories} measures={declarations.sortKeys}
                    onOpen={setOpened} onInstall={onInstall} onUpdate={onUpdate} openPackage={openPackage} />
                ))}
              </ul>
              {value.nextOffset === null
                ? null
                : (
                  <div ref={reachMore} className={css.more}>
                    <Button variant="outline" size="sm" disabled={listing.status !== 'ready'} onClick={face.more}
                      {...listing.status === 'more' ? { icon: <StateDot state="ongoing" /> } : {}}>
                      {t('showMore')}
                    </Button>
                  </div>
                )}
            </>
          )}
    </>
  )
}

/** Render the Discover tab of the Plugins page. */
export function DiscoverSection(props: DiscoverSectionProps): ReactNode {
  const { t, install, update, openPackage, setSubpage } = props
  const face: DiscoverActions = props
  const state = props.useDiscover(snapshot => snapshot)
  const language = props.useLocale(snapshot => snapshot.active)
  const [confirming, setConfirming] = useState<InstallChoice | null>(null)
  useEffect(() => { props.ensure() }, [props.ensure])
  /* The Plugins page confirms an update in its own dialog, which names both versions. */
  const updateEntry = useCallback(({ entry, version }: InstallChoice): void => {
    update({ packageName: entry.name, version: version.version })
  }, [update])
  const cancelInstall = useCallback((): void => { setConfirming(null) }, [])
  const confirmInstall = useCallback(({ entry, version }: InstallChoice): void => {
    setConfirming(null)
    install({ spec: version.install.spec, title: entryTitle(entry, face), version: version.version })
  }, [install, face])
  let body: ReactNode
  const { message, ...feedback } = useRetryNotice(state.status === 'error' ? t('sourcesFailed') : undefined,
    state.status === 'loading', props.reload)
  if (message !== undefined) {
    body = <FailureNotice message={message} retryLabel={t('retry')} {...feedback} />
  } else if (state.status === 'idle' || state.status === 'loading') {
    body = <ListSkeleton label={t('loading')} />
  } else if (state.listing === null) {
    body = (
      <div className={css.empty}>
        <PluginArtworkDefault size={48} />
        <p className={css.emptyTitle}>{t('emptyTitle')}</p>
        <p className={css.muted}>{t('emptyDescription')}</p>
      </div>
    )
  } else {
    body = (
      <Browser key={state.listing.url} state={state} listing={state.listing} t={t} face={face}
        hooks={{ useDetails: props.useDetails, useLocale: props.useLocale }} language={language}
        onInstall={setConfirming} onUpdate={updateEntry} openPackage={openPackage} setSubpage={setSubpage} />
    )
  }
  return (
    <div className={css.section} data-plugin-tab="discover">
      {body}
      <ConfirmDialog choice={confirming} t={t} face={face} onCancel={cancelInstall} onConfirm={confirmInstall} />
    </div>
  )
}
