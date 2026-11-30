/** Pure Discover query and display helpers over market search results. */
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'
import type { MarketIndexSummary, MarketListingEntry, MarketListingVersion, MarketSort } from '@deepseek-ai/dsh-api-remotes/client'
import type { MarketIndexMetadata } from '@deepseek-ai/dsh-plugin-market-index'
import { parseGitMarketIndexSource } from '@deepseek-ai/dsh-plugin-market-index/source'

/** The Discover query: text, filters, and order, without paging. */
export interface DiscoverQuery {
  readonly text: string
  readonly category: string | null
  readonly labels: readonly string[]
  readonly sort: MarketSort
}

/** The query a newly selected index starts with. */
export const INITIAL_QUERY: DiscoverQuery = { text: '', category: null, labels: [], sort: { kind: 'index' } }

/**
 * Replace the query text. Index order becomes relevance order when blank text gains words, and returns when the text
 * becomes blank; an order chosen while text is present stays.
 * @param query - the current query.
 * @param text - the new text.
 * @returns the query with the text and its order.
 */
export function withText(query: DiscoverQuery, text: string): DiscoverQuery {
  const [was, blank] = [query.text.trim() === '', text.trim() === '']
  const sort: MarketSort = was && !blank && query.sort.kind === 'index'
    ? { kind: 'relevance' }
    : blank && query.sort.kind === 'relevance' ? { kind: 'index' } : query.sort
  return { ...query, text, sort }
}

/**
 * Drop filters and the sort key the index no longer declares, so every active choice stays visible in the toolbar.
 * @param query - the current query.
 * @param metadata - the declarations of the index that answered it.
 * @returns the query itself when every id is declared, otherwise a reduced copy.
 */
export function declaredQuery(query: DiscoverQuery, metadata: MarketIndexMetadata): DiscoverQuery {
  const category = query.category !== null && !Object.hasOwn(metadata.categories, query.category) ? null : query.category
  const labels = query.labels.filter(label => Object.hasOwn(metadata.labels, label))
  const sort: MarketSort = query.sort.kind === 'key' && !Object.hasOwn(metadata.sortKeys, query.sort.id) ? { kind: 'index' } : query.sort
  const unchanged = category === query.category && labels.length === query.labels.length && sort === query.sort
  return unchanged ? query : { ...query, category, labels, sort }
}

/** A declaration with its id and its title in the current language. */
export interface DisplayDeclaration<T> {
  readonly id: string
  readonly title: string
  readonly declaration: T
}

/**
 * Order declarations by their localized title, then by id code points.
 * @param declarations - id → declaration with a `title`.
 * @param resolveText - current-language text resolution.
 * @param language - current UI language for collation.
 * @returns declarations in display order.
 */
export function displayDeclarations<T extends { readonly title: LocalizedText }>(
  declarations: Readonly<Record<string, T>>, resolveText: (text: LocalizedText) => string, language: string,
): DisplayDeclaration<T>[] {
  const collator = new Intl.Collator(language)
  return Object.entries(declarations)
    .map(([id, declaration]) => ({ id, title: resolveText(declaration.title), declaration }))
    .sort((a, b) => collator.compare(a.title, b.title) || (a.id < b.id ? -1 : 1))
}

/**
 * The version an entry presents and installs by default: its default version, or its highest version when none is compatible.
 * @param entry - the market entry.
 * @returns the presented version.
 */
export function presentedVersion(entry: MarketListingEntry): MarketListingVersion {
  // The Host lists at least one version and names a listed default.
  return (entry.versions.find(version => version.version === entry.defaultVersion) ?? entry.versions[0]) as MarketListingVersion
}

/** One fact about where an entry installs from, keyed for its localized label. */
export interface SourceFact {
  readonly kind: 'package' | 'registry' | 'repository' | 'commit' | 'directory'
  readonly value: string
}

/**
 * List where a version installs from, so users can check its origin before installing.
 * @param name - the entry's package name.
 * @param version - the version to install.
 * @returns the npm package and registry, or the repository, full commit, and package directory.
 */
export function sourceFacts(name: string, version: MarketListingVersion): SourceFact[] {
  const { source } = version
  if (source.type === 'npm') {
    return [
      { kind: 'package', value: `${name}@${version.version}` },
      ...source.registry === undefined ? [] : [{ kind: 'registry' as const, value: source.registry }],
    ]
  }
  return [
    { kind: 'repository', value: source.url },
    { kind: 'commit', value: source.commit },
    ...source.path === undefined ? [] : [{ kind: 'directory' as const, value: source.path }],
  ]
}

/**
 * Name an index source: its market title once read, otherwise its host.
 * @param index - the configured source.
 * @param resolveText - current-language text resolution.
 * @returns the display name; a URL the browser cannot parse is shown as written.
 */
export function indexLabel(index: MarketIndexSummary, resolveText: (text: LocalizedText) => string): string {
  if (index.title !== undefined) return resolveText(index.title)
  return URL.canParse(index.url) ? new URL(index.url).host : index.url
}

interface GitHubIndexName {
  readonly label: string
  readonly location: string
}

function githubIndexName(index: MarketIndexSummary, resolveText: (text: LocalizedText) => string): GitHubIndexName | undefined {
  if (!URL.canParse(index.url)) return undefined
  const { host, protocol, pathname } = new URL(index.url)
  if (host === 'github.com' && /^git\+(?:https|ssh):$/u.test(protocol)) {
    const repository = /^\/([\w.-]+\/[\w.-]+)\.git$/u.exec(pathname)?.[1]
    if (repository === undefined) return undefined
    try {
      const { ref = 'HEAD', path } = parseGitMarketIndexSource(index.url)
      return { label: `github:${repository}`, location: `${ref}:${path}` }
    } catch (_invalidGitSource) {
      return undefined
    }
  }
  if (host === 'raw.githubusercontent.com' && /^https?:$/u.test(protocol)) {
    const prefix = /^\/[\w.-]+\/[\w.-]+\/(?=[^/]+\/[^/])/u.exec(pathname)?.[0]
    if (prefix === undefined) return undefined
    const source = `github:${prefix.slice(1, -1)}`
    const label = index.title === undefined ? source : `${resolveText(index.title)} · ${source}`
    return { label, location: pathname.slice(prefix.length) }
  }
  return undefined
}

function repeatedLabels(items: readonly { readonly label: string }[]): Set<string> {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const { label } of items) {
    if (seen.has(label)) repeated.add(label)
    seen.add(label)
  }
  return repeated
}

/**
 * Label the Discover selector and its menu in source order. Titled Raw indexes keep their localized title.
 * Duplicate GitHub labels include the file location, then an ordinal if the location still matches.
 * @param indexes - the configured sources in display order.
 * @param resolveText - current-language text resolution.
 * @returns menu items identified by their configured source URLs.
 */
export function indexMenuItems(
  indexes: readonly MarketIndexSummary[], resolveText: (text: LocalizedText) => string,
): { readonly id: string; readonly label: string }[] {
  const items = indexes.map((index) => {
    const github = githubIndexName(index, resolveText)
    return { id: index.url, label: github?.label ?? indexLabel(index, resolveText), location: github?.location }
  })
  const duplicates = repeatedLabels(items)
  const named = items.map(item => item.location !== undefined && duplicates.has(item.label)
    ? { ...item, label: `${item.label} · ${item.location}` } : item)
  const repeated = repeatedLabels(named)
  const positions = new Map<string, number>()
  return named.map(({ id, label, location }) => {
    if (location === undefined || !repeated.has(label)) return { id, label }
    const position = (positions.get(label) ?? 0) + 1
    positions.set(label, position)
    return { id, label: `${label} (${position})` }
  })
}

/** What an entry's page header already shows, which the opening of its document need not repeat. */
export interface DocumentLead {
  readonly title: string
  readonly name: string
  readonly description?: string | undefined
}

/** Text of a Markdown line without quote markers, emphasis, inline code, link and image syntax, or HTML tags. */
function plainLine(line: string): string {
  return line
    .replace(/^(?:\s*>)+/u, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^>]+>/gu, '')
    .replace(/[`*_~]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Names of document languages a README links between, as in `简体中文 | English`. */
const LANGUAGE_NAME = /^(?:简体中文|繁體中文|繁体中文|中文|english|日本語|한국어|español|français|deutsch|русский|português)$/iu

/** A license notice line, as in `MIT License` or `License: Apache-2.0`. */
const LICENSE_LINE = /^(?:license\s*[:：]\s*\S.*|(?:mit|isc|bsd[\w.-]*|apache[\w .-]*|l?gpl[\w.-]*|mpl[\w.-]*)\s+license|license)$/iu

/** Whether a line only links elsewhere: badges, bare links, a language switch, or a license notice. */
function decorationLine(line: string): boolean {
  const withoutImages = line.replace(/!\[[^\]]*\]\([^)]*\)/gu, '').replace(/<img\b[^>]*>/giu, '')
  const text = plainLine(withoutImages)
  if (text === '' || LICENSE_LINE.test(text)) return true
  const parts = text.split(/\s*[|·/｜]\s*/u).filter(part => part !== '')
  return parts.length > 1 && parts.every(part => LANGUAGE_NAME.test(part))
}

/**
 * Comparable form of a block's text: plain text without whitespace, which a line break inside a paragraph adds or
 * drops between CJK words, without trailing punctuation, in lower case.
 */
function comparable(lines: readonly string[]): string {
  return lines.map(plainLine).join('').replace(/\s+/gu, '').replace(/[。.!！]+$/u, '').toLowerCase()
}

/** The text of a level-1 heading line, in ATX form. */
function headingText(line: string): string | undefined {
  return /^#\s+(.+?)(?:\s+#+)?\s*$/u.exec(line)?.[1]
}

/**
 * Remove the opening of a plugin document that repeats its page header: before the first block that says something
 * new, drop a level-1 heading naming the plugin, a paragraph or quote repeating its description, and blocks made only
 * of badges, links, a language switch, or a license notice. Nothing from the first kept block on changes.
 * @param markdown - the document.
 * @param lead - the title, package name, and description the header shows.
 * @returns the document without the repeated opening; empty when nothing else remains.
 */
export function trimDocumentLead(markdown: string, lead: DocumentLead): string {
  const names = new Set([comparable([lead.title]), comparable([lead.name])])
  const description = lead.description === undefined ? undefined : comparable([lead.description])
  const lines = markdown.split(/\r?\n/u)
  let start = 0
  for (;;) {
    while (start < lines.length && (lines[start] as string).trim() === '') start++
    const first = lines[start]
    if (first === undefined) break
    const heading = headingText(first)
    if (heading !== undefined) {
      // A heading ends its block, so the lines under it are judged on their own.
      if (!names.has(comparable([heading]))) break
      start++
      continue
    }
    let end = start
    while (end < lines.length && (lines[end] as string).trim() !== '' && headingText(lines[end] as string) === undefined) end++
    const block = lines.slice(start, end)
    const prose = !/^\s*(?:#|```|~~~|[-*+]\s|\d+[.)]\s|\||    )/u.test(first)
    if (!prose || !(block.every(decorationLine) || (description !== undefined && comparable(block) === description))) break
    start = end
  }
  return lines.slice(start).join('\n')
}

/** Characters a POSIX shell word may hold without quoting. */
const SHELL_SAFE = /^[\w@%+=:,./-]+$/u

/** Quote one word for a POSIX shell. */
function shellWord(value: string): string {
  return SHELL_SAFE.test(value) ? value : `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * The `sole` command line that installs a version into a profile, as the Plugins page's own installation would.
 * @param profile - the profile name.
 * @param target - the version's install spec and registry.
 * @returns the command, with each argument quoted for a POSIX shell when it needs quoting.
 */
export function installCommand(
  profile: string, target: { readonly spec: string; readonly registry?: string | undefined },
): string {
  const registry = target.registry === undefined ? [] : [`--registry=${shellWord(target.registry)}`]
  return ['sole', 'plugin', '--profile', shellWord(profile), 'add', shellWord(target.spec), ...registry].join(' ')
}
