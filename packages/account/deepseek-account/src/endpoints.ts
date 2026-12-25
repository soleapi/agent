/** The endpoints the SoleAPI site publishes for model requests, in the site's order; the first is its default. */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: `ctx.storageDomain`.
import type {} from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { PlatformAuthError, platformOrigin } from './protocol.ts'
import type { AccountEndpoint } from './types.ts'

const published = z.object({ code: z.literal(200), data: z.object({ list: z.array(z.object({ name: z.string(), url: z.string() })) }) })
const saved = z.object({ site: z.string(), list: z.array(z.object({ name: z.string(), url: z.string() })) })

/** The last list read from the site, kept so a selected endpoint still works while the site itself is unreachable. */
const domain = {
  name: 'soleapi_endpoints', version: 1, tables: {},
  global: { schema: saved, initial: { site: '', list: [] } },
}

/** Site address and limits of the list. */
export interface EndpointListOptions {
  /** SoleAPI site origin publishing the list. */
  readonly site: string
  /** Accept loopback HTTP endpoints of a development site. */
  readonly allowLoopbackHttp: boolean
  /** Deadline for one read. */
  readonly requestTimeoutMs: number
  /** Age at which a use of the list reads it again. */
  readonly refreshMs: number
  /** Called after a read replaced the list with a different one. */
  readonly changed: () => void
}

/** Reads the site's endpoint list and remembers which origins the account credential may be sent to. */
export class EndpointList {
  private list: readonly AccountEndpoint[] | undefined
  private readAt = 0
  private pending: Promise<void> | undefined
  // Origins of earlier lists stay accepted, so a request that started before a change keeps its credential.
  private readonly origins = new Set<string>()
  private save: ((list: readonly AccountEndpoint[]) => void) | undefined

  /** @param options - site address, limits, and change callback. @param lifetime - aborted when the account service closes. */
  constructor(private readonly options: EndpointListOptions, private readonly lifetime: AbortSignal) {
    this.origins.add(options.site)
  }

  /**
   * Keep the list on disk while the storage service is mounted; without it, the list lasts for this run.
   * @param ctx - plugin context owning the storage registration.
   */
  persist(ctx: Context): void {
    ctx.inject(['storageDomain'], async (scoped) => {
      const store = await scoped.storageDomain.open(domain)
      const last = store.global.get()
      // A list read from the site while the storage opened is newer than the saved one.
      if (this.list === undefined && last.site === this.options.site) this.accept(last.list)
      this.save = (list) => {
        store.global.set({ site: this.options.site, list: [...list] }).catch((_error: unknown) => {
          // The list in memory still serves this run; the next read saves again.
        })
      }
      if (this.readAt > 0 && this.list !== undefined) this.save(this.list)
      scoped.effect(() => async () => {
        this.save = undefined
        await store.close()
      }, 'account: saved endpoints')
    })
  }

  /**
   * Whether the account credential may be sent to an origin.
   * @param origin - request destination.
   * @returns true for the site and every endpoint it published to this run.
   */
  accepts(origin: string): boolean {
    return this.origins.has(origin)
  }

  /**
   * Resolve the origin model requests are sent to. A known list answers at once and is read again in the background when
   * old; only the first use waits for the site.
   * @param selected - endpoint URL chosen in Settings; empty follows the site's default.
   * @returns the selected endpoint while the site lists it, else the site's first one, else the site itself.
   */
  async resolve(selected: string): Promise<string> {
    if (this.list === undefined) await this.read()
    else if (Date.now() - this.readAt >= this.options.refreshMs) void this.read()
    const list = this.list ?? []
    return (list.find(entry => entry.url === selected) ?? list[0])?.url ?? this.options.site
  }

  /**
   * Read the site's current list for display.
   * @returns the current list, or the last known one while the site is unreachable.
   * @throws PlatformAuthError when no list was ever read.
   */
  async current(): Promise<readonly AccountEndpoint[]> {
    await this.read()
    if (this.list === undefined) throw new PlatformAuthError('network')
    return this.list
  }

  /** Join or start one read; a failed read keeps the last list, and the next use tries again. */
  private read(): Promise<void> {
    this.pending ??= this.fetchList().catch((_error: unknown) => {
      // `resolve` and `current` report or replace a list that was never read.
    }).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async fetchList(): Promise<void> {
    const response = await fetch(new URL('/api/public/access-endpoints', this.options.site), {
      redirect: 'error', headers: { 'user-agent': 'soleapi-agent' },
      signal: AbortSignal.any([this.lifetime, AbortSignal.timeout(this.options.requestTimeoutMs)]),
    })
    if (!response.ok) throw new PlatformAuthError('network')
    const before = this.list
    this.accept(published.parse(await response.json()).data.list)
    this.readAt = Date.now()
    if (JSON.stringify(this.list) === JSON.stringify(before)) return
    this.save?.(this.list ?? [])
    if (before !== undefined) this.options.changed()
  }

  /** Replace the list, leaving out addresses the credential must not be sent to, such as plain HTTP. */
  private accept(entries: readonly AccountEndpoint[]): void {
    this.list = entries.flatMap(({ name, url }) => {
      try { return [{ name, url: platformOrigin(url, this.options.allowLoopbackHttp) }] }
      catch (_unusableAddress) { return [] }
    })
    for (const { url } of this.list) this.origins.add(url)
  }
}
