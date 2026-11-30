/**
 * Detail documents a SoleAPI plugin catalog stores: the README the catalog's own plugin page shows, read through its
 * public API, with relative images resolved in the repository the catalog names for that README.
 */
import { DetailFailure, fetchBody, joinPath, type DetailFiles, type RemoteFileOptions } from '@deepseek-ai/dsh-plugin-detail'
import { repositoryFiles, type RepositoryFileOptions } from './detail-files.ts'
import { repositoryOf } from './detail.ts'

/** A document a catalog returned, with the files its relative images resolve in. */
export interface CatalogDocument {
  readonly markdown: string
  readonly files: DetailFiles
  /** Path of the document inside `files`. */
  readonly path: string
}

/** Reads one plugin's stored document from a catalog. */
export interface CatalogSource {
  /** Identity of the read: the catalog, the package, and the language. */
  readonly key: string
  /**
   * Read the stored document.
   * @param signal - cancellation of the read.
   * @returns the document, or undefined when the catalog lists no such package or stores no README for it.
   * @throws {DetailFailure} `network` when the catalog does not answer, `invalid` when an answer is not the catalog API's.
   */
  read(signal: AbortSignal): Promise<CatalogDocument | undefined>
}

/** Largest catalog API answer in bytes; a README the catalog stores is far smaller. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024

/** Search results asked for at once; the package name is an exact query, so its plugin ranks first. */
const SEARCH_PAGE_SIZE = 50

const absent = (): Promise<undefined> => Promise.resolve(undefined)

/** Files of a document whose catalog names no readable repository: every relative image is absent. */
const NO_FILES: DetailFiles = { key: 'none', read: absent, readme: absent }

/** The `data` of a catalog API answer, or undefined for a 404; any other answer is a failure. */
async function answer(url: string, signal: AbortSignal, options: RemoteFileOptions): Promise<unknown> {
  const body = await fetchBody(url, MAX_ANSWER_BYTES, signal, options)
  if (!body.ok) {
    if (body.status === 404) return undefined
    throw new DetailFailure('network', `${url} answered HTTP ${String(body.status)}`)
  }
  try {
    return (JSON.parse(new TextDecoder().decode(body.bytes)) as { data?: unknown } | null)?.data
  } catch (error) {
    throw new DetailFailure('invalid', `${url} answered with no JSON: ${(error as Error).message}`, { cause: error })
  }
}

/**
 * The stored document of one package in the SoleAPI catalog at `origin`: the catalog's search finds the plugin whose
 * package is `name`, then its detail answer carries the README in the language the catalog picks for `language`.
 * @param origin - the catalog's origin, such as `https://soleapi.com`.
 * @param name - the package name.
 * @param language - the display language; its primary subtag is the catalog's `locale`.
 * @param options - deadline, service lifetime, and the repository reads images use.
 * @returns the source.
 */
export function catalogSource(origin: string, name: string, language: string, options: RepositoryFileOptions): CatalogSource {
  const api = `${origin}/api/public/plugins`
  const locale = language.split('-')[0] as string
  return {
    key: `catalog:${origin}:${name}:${locale}`,
    async read(signal) {
      const found = await answer(`${api}?keyword=${encodeURIComponent(name)}&pageSize=${String(SEARCH_PAGE_SIZE)}`, signal, options)
      const list = (found as { list?: unknown } | undefined)?.list
      if (!Array.isArray(list)) throw new DetailFailure('invalid', `${api} answered a search with no plugin list`)
      const slug = (list as { slug?: unknown; name?: unknown }[]).find(plugin => plugin.name === name)?.slug
      if (typeof slug !== 'string') return undefined
      const detail = await answer(`${api}/${encodeURIComponent(slug)}?locale=${encodeURIComponent(locale)}`, signal, options) as {
        readme?: unknown
        readmeBase?: { repositoryUrl?: unknown; commit?: unknown; path?: unknown }
      } | undefined
      if (typeof detail?.readme !== 'string' || detail.readme.trim() === '') return undefined
      const base = detail.readmeBase
      const repository = typeof base?.repositoryUrl === 'string' ? repositoryOf(base.repositoryUrl) : undefined
      const commit = typeof base?.commit === 'string' && base.commit !== '' ? base.commit : undefined
      const dir = typeof base?.path === 'string' ? base.path.replace(/^\/+|\/+$/gu, '') : ''
      return {
        markdown: detail.readme,
        files: repository === undefined ? NO_FILES : repositoryFiles(repository, commit, options),
        path: joinPath(dir, 'README.md'),
      }
    },
  }
}
