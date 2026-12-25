/** SoleAPI account service; browser approval never bypasses local cancellation. */
import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { promises as streamPromises } from 'node:stream'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import type { AccountDetails, AccountRequestCredential, AccountView, AccountEndpoint, AccountUpdate, SignInAttemptId, SignInAttemptView } from './types.ts'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import { EndpointList } from './endpoints.ts'
import { exchangeSoleapi, soleapiConsent, soleapiGrant, readSoleapiUsage, revokeSoleapi } from './soleapi.ts'
import { AccountUnauthorizedError, PlatformAuthError, platformOrigin, loginOrigin } from './protocol.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { deepseekAccount: DeepSeekAccount }
  interface Events {
    /** Local grant removal has completed. After the listeners return, the `revoked` signal of that grant's request credentials aborts.
     * @mode emit
     */
    'deepseek-account/signed-out'(): void
    /** Settings selected another endpoint, or the site changed its list; {@link DeepSeekAccount.endpointFor} already follows it.
     * @mode emit
     */
    'deepseek-account/endpoint-updated'(): void
  }
}


const grant = z.object({ version: z.literal(1), token: z.string().min(1), issuer: z.url(), soleapi: soleapiGrant })
const KEY = credentialKey('soleapi-agent', 'account')

/** Deployment site and request deadlines. */
export interface Config {
  /** SoleAPI site origin serving browser consent, the account API, and the list of endpoints for model requests. */
  platformOrigin?: string
  /**
   * URL of the published endpoint model requests are sent to; empty, or an endpoint the site no longer lists, follows the
   * site's default. Settings changes it without remounting.
   */
  endpoint?: string
  /** Age at which the site's endpoint list is read again. */
  endpointRefreshMs?: number
  /** Allow HTTP only on loopback for local development sites. */
  allowLoopbackHttp?: boolean
  /** Deadline for each account HTTP request. */
  requestTimeoutMs?: number
  /** Deadline for wallet and usage queries; timeout returns a failed balance outcome. */
  balanceTimeoutMs?: number
  /** Upper bound for the entire local attempt. */
  attemptTimeoutMs?: number
}
/** Deployment choices after defaults; `endpoint` follows Settings writes. */
interface ResolvedConfig extends Required<Omit<Config, 'endpoint'>> {
  /** URL of the published endpoint model requests are sent to, as Settings last wrote it; empty follows the site default. */
  endpoint: Volatile<string>
}
/** Validated deployment choices. */
const Config: Schema<Config, ResolvedConfig> = Schema.object({
  platformOrigin: Schema.string().default('https://soleapi.com'),
  endpoint: Schema.string().default('').volatile(),
  endpointRefreshMs: Schema.number().min(1_000).max(86_400_000).default(600_000),
  allowLoopbackHttp: Schema.boolean().default(false),
  requestTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
  balanceTimeoutMs: Schema.number().min(1).max(120_000).default(30_000),
  attemptTimeoutMs: Schema.number().min(1).max(3_600_000).default(600_000),
})

interface Attempt {
  view: SignInAttemptView
  controller: AbortController
  done: Promise<void>
  running: Promise<void>
  origin: string
  loginSource: 'web' | 'desktop'
  disposeCallback?: () => boolean
  callback?: ServerResponse
  completionUrl?: string
}

/** Account login, credentials, and client-safe Remote operations. */
export class DeepSeekAccount extends TypertRemoteService {
  static inject = ['credentials', 'authorization']
  static Config = Config
  private readonly origin: string
  private readonly endpoint: Volatile<string>
  private readonly endpointList: EndpointList
  private expirationTimer: ReturnType<typeof setTimeout> | undefined
  private readonly requestTimeout: number
  private readonly balanceTimeout: number
  private readonly attemptTimeout: number
  private readonly logoutLifetime = new AbortController()
  private readonly revocations = new Set<Promise<void>>()
  private attempt: Attempt | undefined
  private readonly listeners = new Set<(kind: 'snapshot' | 'credentials-changed') => void>()
  private readonly runningTaskReports = new Set<() => boolean>()
  private detailsLifetime = new AbortController()
  /** Aborted at the next sign-out; request credentials of the current sign-in carry its signal. */
  private signedOut = new AbortController()
  private closed = false
  private removing: Promise<AccountView> | undefined

  /** @param ctx - Host with authorization and credentials services. @param config - deployment options resolved by `Config`. */
  constructor(ctx: Context, config: ResolvedConfig) {
    super(ctx, 'deepseekAccount', { namespace: 'account' })
    // Cordis resolves the config with `Config`; resolving again would detach `endpoint` from Settings updates.
    this.origin = platformOrigin(config.platformOrigin, config.allowLoopbackHttp)
    this.endpoint = config.endpoint
    this.endpointList = new EndpointList({
      site: this.origin, allowLoopbackHttp: config.allowLoopbackHttp,
      requestTimeoutMs: config.requestTimeoutMs, refreshMs: config.endpointRefreshMs,
      changed: () => { ctx.emit('deepseek-account/endpoint-updated') },
    }, this.logoutLifetime.signal)
    this.endpointList.persist(ctx)
    this.requestTimeout = config.requestTimeoutMs
    this.balanceTimeout = config.balanceTimeoutMs
    this.attemptTimeout = config.attemptTimeoutMs
    ctx.on('loader/volatile-update', (paths) => {
      if (paths.some(path => path[0] === 'endpoint')) ctx.emit('deepseek-account/endpoint-updated')
    })
    ctx.authorization.registerFlow({
      key: KEY, label: 'SoleAPI', methods: [{ id: 'browser', label: 'SoleAPI' }],
      run: (session) => {
        const attempt = this.attempt
        if (attempt === undefined) return Promise.reject(new PlatformAuthError('protocol'))
        attempt.running = this.run(session, attempt)
        return attempt.running
      },
    })
    ctx.on('credentials/record-updated', (key) => {
      if (key !== KEY) return
      this.invalidateDetails()
      void this.trackExpiration().catch(() => {
        // The next credential read reports storage failures.
      })
      this.changed('credentials-changed')
    })
    ctx.effect(() => async () => {
      this.closed = true
      this.logoutLifetime.abort()
      clearTimeout(this.expirationTimer)
      this.invalidateDetails()
      const active = this.attempt
      if (active !== undefined) {
        if (active.view.phase !== 'committing') active.controller.abort()
        await active.done
      }
      await this.removing
      await Promise.all(this.revocations)
      this.changed('snapshot')
    }, 'account: active attempt lifetime')
  }

  async [Service.init](): Promise<void> {
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined) return
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const parsed = grant.safeParse(record.payload)
    if (!parsed.success) throw new PlatformAuthError('storage')
    const valid = parsed.data.issuer === this.origin && parsed.data.soleapi.expiresAt * 1000 > Date.now()
    if (!valid) {
      await this.ctx.credentials.deleteRecord(KEY)
      return
    }
    await this.trackExpiration()
  }

  private async trackExpiration(): Promise<void> {
    const generation = this.detailsLifetime
    const stored = await this.readCurrentGrant(generation)
    if (this.detailsLifetime !== generation || this.closed) return
    clearTimeout(this.expirationTimer)
    if (stored === null) return
    const remaining = stored.soleapi.expiresAt * 1000 - Date.now()
    this.expirationTimer = setTimeout(() => {
      void (remaining > 2_147_483_647 ? this.trackExpiration() : this.rejectToken(stored.token)).catch(() => {
        // A later request checks the same expiry and can retry cleanup.
      })
    }, Math.min(2_147_483_647, Math.max(0, remaining)))
    this.expirationTimer.unref()
  }

  /**
   * Read stored-account presence and the latest login attempt.
   * @returns a snapshot without credentials or PKCE secrets.
   */
  @Remote
  async getState(): Promise<AccountView> {
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record !== undefined && (record.kind !== 'grant' || !grant.safeParse(record.payload).success)) {
      throw new PlatformAuthError('storage')
    }
    const expiresAt = record?.kind === 'grant' ? grant.parse(record.payload).soleapi.expiresAt : undefined
    const attempt = this.attempt?.view ?? null
    return {
      status: record === undefined ? 'signed-out' : 'credential-stored',
      // Credential removal can notify watchers before sign-out finishes clearing the attempt.
      attempt: record === undefined && attempt?.phase === 'succeeded' ? null : attempt,
      ...expiresAt === undefined ? {} : { expiresAt },
      links: {
        consoleUrl: new URL('/console', this.origin).href,
        usageUrl: new URL('/console/usage', this.origin).href,
        walletUrl: new URL('/console/wallet', this.origin).href,
        topUpUrl: new URL('/console/wallet?utm_source=soleapi-agent', this.origin).href,
      },
    }
  }

  /**
   * Read the account profile the site returned with the stored grant.
   * @returns profile outcome, or null if signed out or the grant changed during the read.
   */
  @Remote
  async getProfile(): Promise<AccountDetails['profile'] | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null || lifetime.signal.aborted) return null
    return { status: 'ready', value: { id: null, name: stored.soleapi.profile.name, contact: stored.soleapi.profile.email } }
  }

  /**
   * Query the wallet balance and usage windows independently of profile data.
   * @returns balance outcome, or null if signed out or the grant changed during the query.
   */
  @Remote
  async getBalance(): Promise<AccountDetails['balance'] | null> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored === null || lifetime.signal.aborted) return null
    try {
      const usage = await readSoleapiUsage(this.origin, stored.token,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.balanceTimeout)]))
      return this.detailsLifetime === lifetime
        ? {
          status: 'ready', value: [{ currency: 'CNY', balance: usage.remaining }],
          soleapiUsage: {
            ...usage.periods,
            ...usage.daily === undefined ? {} : { daily: usage.daily },
            ...usage.timezone === undefined ? {} : { timezone: usage.timezone },
          },
        }
        : null
    } catch (error) {
      if (this.detailsLifetime !== lifetime) return null
      if (error instanceof AccountUnauthorizedError) {
        await this.expireCredential(stored.token, lifetime)
        return null
      }
      return { status: 'failed' }
    }
  }

  /**
   * Remove an inference-rejected token only while it still matches the stored login.
   * @param token - token captured by the rejected inference request.
   * @returns after matching credentials are removed and the expiry notification is emitted.
   */
  private async rejectToken(token: string): Promise<void> {
    const lifetime = this.detailsLifetime
    const stored = await this.readCurrentGrant(lifetime)
    if (stored?.token !== token || this.detailsLifetime !== lifetime) return
    await this.expireCredential(token, lifetime)
  }

  private async expireCredential(token: string, lifetime: AbortController): Promise<void> {
    this.removing ??= (async () => {
      if (this.attempt !== undefined) await this.cancelSignIn(this.attempt.view.id)
      const record = await this.ctx.credentials.readRecord(KEY)
      if (this.closed || this.detailsLifetime !== lifetime || record?.kind !== 'grant') return this.getState()
      const current = grant.parse(record.payload)
      if (current.token !== token || current.issuer !== this.origin) return this.getState()
      await this.ctx.credentials.deleteRecord(KEY)
      this.ctx.emit('deepseek-account/session-expired')
      this.attempt = undefined
      this.publishSignedOut()
      this.changed('snapshot')
      return this.getState()
    })().finally(() => { this.removing = undefined })
    await this.removing
  }

  private async readCurrentGrant(lifetime: AbortController): Promise<z.infer<typeof grant> | null> {
    if (this.closed) return null
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined || lifetime.signal.aborted) return null
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const parsed = grant.safeParse(record.payload)
    if (!parsed.success) throw new PlatformAuthError('storage')
    // A private origin override must never forward a grant issued by another environment.
    if (parsed.data.issuer !== this.origin) throw new PlatformAuthError('protocol')
    return parsed.data
  }

  /**
   * Resolve where a provider configured for `site` sends its model requests. Host-only.
   * @param site - SoleAPI origin the provider is configured with.
   * @returns the endpoint selected in Settings, or the site's default, when `site` is this account's site; otherwise `site`.
   */
  async endpointFor(site: string): Promise<string> {
    return site === this.origin ? await this.endpointList.resolve(this.endpoint.get()) : site
  }

  /**
   * List the endpoints the site publishes for model requests.
   * @returns the site's list in its order, the default first; empty when the site configures none.
   */
  @Remote
  async listEndpoints(): Promise<AccountEndpoint[]> {
    return [...await this.endpointList.current()]
  }

  /**
   * Resolve a credential only for the site and the endpoints it published.
   * @param url - actual request destination or API base URL.
   * @returns stored token, or undefined for other origins or a signed-out account.
   */
  private async resolveToken(url: string): Promise<string | undefined> {
    if (this.closed || this.removing !== undefined) return undefined
    const destination = new URL(url)
    if (!this.endpointList.accepts(destination.origin) || destination.username || destination.password) return undefined
    const record = await this.ctx.credentials.readRecord(KEY)
    if (record === undefined) return undefined
    if (record.kind !== 'grant') throw new PlatformAuthError('storage')
    const result = grant.safeParse(record.payload)
    if (!result.success) throw new PlatformAuthError('storage')
    // Development grants cannot authenticate production model or file requests.
    if (result.data.issuer !== this.origin) return undefined
    if (result.data.soleapi.expiresAt * 1000 <= Date.now()) {
      await this.rejectToken(result.data.token)
      return undefined
    }
    return result.data.token
  }

  /**
   * Release the account credential for one request to `url` as the request
   * carries it, together with its invalidation, which runs on the account
   * service mounted when it is called, and the signal this service aborts
   * when it signs out of that credential. Host-only.
   * @param url - actual request destination or API base URL.
   * @returns the request credential, or undefined for other origins or a signed-out account.
   */
  async resolveRequestCredential(url: string): Promise<AccountRequestCredential | undefined> {
    // Captured before the token is read, so a sign-out that completes during the read aborts this credential's signal.
    const revoked = this.signedOut.signal
    const token = await this.resolveToken(url)
    if (token === undefined) return undefined
    // The destination answers after a reload may have replaced this instance, so the rejection runs on the account
    // service mounted at that time; without one, the grant stays for the next mounted service to reject.
    const { ctx } = this
    return {
      headers: { authorization: `Bearer ${token}` },
      revoked,
      reject: async () => {
        try { await ctx.get('deepseekAccount')?.rejectToken(token) }
        catch (_credentialRemovalFailed) { /* The destination's rejection is the failure to report; the next rejection retries. */ }
      },
    }
  }

  /**
   * Join an active attempt or start browser authorization.
   * @param callbackOrigin - browser-accessible loopback HTTP origin, including any SSH local port.
   * @param loginSource - initiating UI, used to return from a failed exchange.
   * @returns the initial snapshot without waiting for browser approval.
   */
  @Remote
  async startSignIn(callbackOrigin: string, loginSource: 'web' | 'desktop'): Promise<AccountView> {
    if (this.removing !== undefined) await this.removing
    const origin = loginOrigin(callbackOrigin)
    if (new URL(origin).hostname === '[::1]') throw new PlatformAuthError('protocol')
    if (this.closed) throw new PlatformAuthError('protocol')
    if (this.attempt !== undefined && ['initializing', 'waiting-browser', 'exchanging', 'committing'].includes(this.attempt.view.phase)) {
      return this.getState()
    }
    const previous = this.attempt
    if (previous !== undefined) {
      await previous.done
      // Disposal can close the provider while the previous attempt settles.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (this.closed) throw new PlatformAuthError('protocol')
      if (this.attempt !== previous) return this.getState()
    }
    const attempt: Attempt = {
      origin, loginSource,
      view: { id: randomUUID() as SignInAttemptId, phase: 'initializing' },
      controller: new AbortController(), done: Promise.resolve(), running: Promise.resolve(),
    }
    this.attempt = attempt
    attempt.done = this.ctx.authorization.begin({
      key: KEY, signal: attempt.controller.signal,
      interaction: { notify: () => undefined, prompt: () => Promise.reject(new PlatformAuthError('protocol')) },
    }).then((outcome) => {
      this.update(attempt, { phase: outcome.status === 'authorized' ? 'succeeded' : 'cancelled' })
      if (outcome.status === 'authorized' && attempt.completionUrl !== undefined) {
        attempt.callback?.writeHead(302, { location: attempt.completionUrl, 'cache-control': 'no-store' }).end()
      } else attempt.callback?.writeHead(204, { 'cache-control': 'no-store' }).end()
    }).catch((error: unknown) => {
      const code = error instanceof PlatformAuthError ? error.code : 'protocol'
      console.error('[deepseek-account] sign-in failed', { errorCode: code })
      this.update(attempt, { phase: code === 'expired' ? 'expired' : 'failed', errorCode: code })
      this.finishFailedCallback(attempt)
    }).then(async () => {
      // begin() may report cancellation before the HTTP work observes its signal.
      await attempt.running.catch(() => undefined)
      if (attempt.callback !== undefined) {
        await streamPromises.finished(attempt.callback, { cleanup: true }).catch(() => undefined)
      }
      attempt.disposeCallback?.()
    })
    this.changed('snapshot')
    return this.getState()
  }

  /**
   * Cancel only the named attempt; committing attempts settle before returning.
   * @param attemptId - attempt identity from this Host.
   * @returns state after cancellation or an already-started commit.
   */
  @Remote
  async cancelSignIn(attemptId: SignInAttemptId): Promise<AccountView> {
    const attempt = this.attempt
    if (attempt?.view.id === attemptId) {
      if (attempt.view.phase !== 'committing') {
        attempt.controller.abort()
        this.ctx.authorization.cancel(KEY)
      }
      await attempt.done
    }
    return this.getState()
  }

  /**
   * Remove the local grant while retaining API keys; the site revokes it in the background.
   * @returns the signed-out state after local removal; remote failures never restore the grant.
   */
  @Remote
  signOut(): Promise<AccountView> {
    this.removing ??= (async () => {
      if (this.closed) throw new PlatformAuthError('protocol')
      if (this.attempt !== undefined) await this.cancelSignIn(this.attempt.view.id)
      const record = await this.ctx.credentials.readRecord(KEY)
      if (record !== undefined) {
        if (record.kind !== 'grant') throw new PlatformAuthError('storage')
        const parsed = grant.safeParse(record.payload)
        if (!parsed.success) throw new PlatformAuthError('storage')
        if (parsed.data.issuer !== this.origin) throw new PlatformAuthError('protocol')
        await this.ctx.credentials.deleteRecord(KEY)
        this.revoke(parsed.data.token)
      }
      this.attempt = undefined
      this.publishSignedOut()
      this.changed('snapshot')
      return this.getState()
    })().finally(() => { this.removing = undefined })
    return this.removing
  }

  /**
   * Register a report of running work that signing out would interrupt. The
   * plugin billing the account to a model route registers one from within
   * `ctx.effect()`; without any report nothing is known to be running.
   * @param report - answers whether such work is running now.
   * @returns the disposer removing the report.
   */
  registerRunningTaskReport(report: () => boolean): () => void {
    this.runningTaskReports.add(report)
    return () => { this.runningTaskReports.delete(report) }
  }

  /**
   * Inspect running work before sign-out.
   * @returns whether a registered report says a running task uses the account; false without reports.
   */
  @Remote
  hasRunningAccountTasks(): boolean {
    for (const report of this.runningTaskReports) if (report()) return true
    return false
  }

  /**
   * Subscribe to live credential expiry without replay.
   * @param signal - subscription lifetime; provider disposal also ends it.
   * @returns expiry notifications emitted during the subscription.
   */
  @Remote({ mode: 'stream' })
  async *watchExpiry(signal: AbortSignal): AsyncIterable<'session-expired'> {
    const lifetime = AbortSignal.any([signal, this.logoutLifetime.signal])
    let pending = 0
    let wake: (() => void) | undefined
    const stop = this.ctx.on('deepseek-account/session-expired', () => { pending++; wake?.() })
    const abort = (): void => { wake?.() }
    lifetime.addEventListener('abort', abort, { once: true })
    try {
      while (!lifetime.aborted) {
        if (pending > 0) { pending--; yield 'session-expired'; continue }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      stop()
      lifetime.removeEventListener('abort', abort)
    }
  }

  /**
   * Subscribe to ordered updates including a complete initial snapshot.
   * @param signal - subscription lifetime; ending it never cancels login.
   * @returns complete state with snapshot or credentials-changed event type; credential changes take priority when updates coalesce.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<AccountUpdate> {
    let pending: AccountUpdate['type'] | undefined = 'snapshot'
    let wake: (() => void) | undefined
    const changed = (kind: 'snapshot' | 'credentials-changed'): void => {
      if (kind === 'credentials-changed' || pending === undefined) {
        pending = kind === 'credentials-changed' ? kind : 'snapshot'
      }
      wake?.()
    }
    const abort = (): void => { wake?.() }
    this.listeners.add(changed)
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!this.closed && !signal.aborted) {
        if (pending !== undefined) {
          const type = pending
          pending = undefined
          const lifetime = this.detailsLifetime
          const state = await this.getState()
          // A credential write during the read owns the next event and its replacement state.
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Abort or disposal can occur during the state read.
          if (lifetime !== this.detailsLifetime || signal.aborted || this.closed) continue
          yield { type, state }
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      this.listeners.delete(changed)
      signal.removeEventListener('abort', abort)
    }
  }

  private revoke(token: string): void {
    if (this.closed) return
    const signal = AbortSignal.any([this.logoutLifetime.signal, AbortSignal.timeout(this.requestTimeout)])
    const revocation = revokeSoleapi(this.origin, token, signal)
      .catch(() => {
        // Local sign-out remains committed if the device endpoint is unavailable.
      })
      .finally(() => { this.revocations.delete(revocation) })
    this.revocations.add(revocation)
  }

  /**
   * Announce a completed sign-out. Listeners run first, so a turn they cancel records that cause before the requests
   * still carrying the signed-out token end. A listener that throws does not keep those requests open.
   */
  private publishSignedOut(): void {
    const signedOut = this.signedOut
    this.signedOut = new AbortController()
    try { this.ctx.emit('deepseek-account/signed-out') }
    finally { signedOut.abort() }
  }

  private invalidateDetails(): void {
    this.detailsLifetime.abort()
    this.detailsLifetime = new AbortController()
  }

  private changed(kind: 'snapshot' | 'credentials-changed'): void {
    for (const listener of this.listeners) listener(kind)
  }

  private update(attempt: Attempt, value: Partial<SignInAttemptView>): void {
    const { authorizeUrl: _url, ...rest } = attempt.view
    attempt.view = { ...rest, ...value }
    this.changed('snapshot')
  }

  private async run(session: AuthorizationSession, attempt: Attempt): Promise<void> {
    const webServer = this.ctx.get('webServer')
    if (webServer === undefined) throw new PlatformAuthError('protocol')
    const callbackOrigin = new URL(attempt.origin)
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const code = Promise.withResolvers<string>()
    // Callback requests may precede initialization settlement; the rejection is observed immediately.
    void code.promise.catch(() => undefined)
    const deadline = new AbortController()
    const expiresAt = Date.now() + this.attemptTimeout
    const signal = AbortSignal.any([session.signal, deadline.signal])
    const timer = setTimeout(() => { deadline.abort() }, this.attemptTimeout)
    const abort = (): void => { code.reject(new PlatformAuthError('expired')) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      attempt.disposeCallback = this.ctx.on('webserver/request', async (req, res, next) => {
        let receivedOrigin: URL
        try { receivedOrigin = new URL(`http://${req.headers.host ?? ''}`) }
        catch { await next(); return }
        if (receivedOrigin.href !== callbackOrigin.href) { await next(); return }
        let url: URL
        try { url = new URL(req.url ?? '/', callbackOrigin) }
        catch { res.writeHead(400, { 'cache-control': 'no-store' }).end(); return }
        if (url.origin !== callbackOrigin.origin || url.pathname !== '/oauth/callback') { await next(); return }
        const receivedCode = url.searchParams.get('code')
        const receivedState = url.searchParams.get('state') ?? ''
        const validState = Buffer.byteLength(receivedState) === Buffer.byteLength(state)
          && timingSafeEqual(Buffer.from(receivedState), Buffer.from(state))
        if (req.method === 'GET' && validState && url.searchParams.getAll('state').length === 1
          && url.searchParams.get('error') === 'access_denied' && receivedCode === null
          && !signal.aborted && attempt.view.phase === 'waiting-browser') {
          attempt.callback = res
          attempt.controller.abort()
          return
        }
        if (req.method !== 'GET' || !validState || !receivedCode
          || url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1) {
          res.writeHead(400, { 'cache-control': 'no-store' }).end(); return
        }
        if (signal.aborted || attempt.callback !== undefined || attempt.view.phase !== 'waiting-browser') {
          res.writeHead(410, { 'cache-control': 'no-store' }).end(); return
        }
        attempt.callback = res
        code.resolve(receivedCode)
      })
      signal.throwIfAborted()
      const redirectUri = `${attempt.origin}/oauth/callback`
      this.update(attempt, { phase: 'waiting-browser', authorizeUrl: soleapiConsent(this.origin, redirectUri, state, challenge), expiresAt })
      const receivedCode = await code.promise
      signal.throwIfAborted()
      this.update(attempt, { phase: 'exchanging' })
      const result = await exchangeSoleapi(this.origin, { code: receivedCode, codeVerifier: verifier, redirectUri },
        AbortSignal.any([signal, AbortSignal.timeout(this.requestTimeout)]))
      if (signal.aborted) {
        this.revoke(result.token)
        signal.throwIfAborted()
      }
      attempt.completionUrl = new URL('/oauth/authorized', this.origin).href
      this.update(attempt, { phase: 'committing' })
      clearTimeout(timer)
      try {
        await session.commit({ kind: 'grant', payload: {
          version: 1, token: result.token, issuer: this.origin,
          soleapi: { expiresAt: result.expiresAt, profile: result.profile },
        } })
      } catch {
        this.revoke(result.token)
        throw new PlatformAuthError('storage')
      }
    } catch (error) {
      if (deadline.signal.aborted) throw new PlatformAuthError('expired')
      throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      // begin() settles the browser response and removes only this attempt's callback listener.
    }
  }

  private finishFailedCallback(attempt: Attempt): void {
    if (attempt.loginSource === 'web') {
      const nonce = randomBytes(16).toString('base64url')
      const message = 'Sign-in failed. Close this tab and try again in the original tab. 登录失败，请关闭此标签页并在原页面重试。'
      attempt.callback?.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`,
        'referrer-policy': 'no-referrer',
      }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${message}</title>`
        + `<body><p>${message}</p><script nonce="${nonce}">window.close()</script></body></html>`)
    } else {
      // Native account subscribers focus the login window; retain the browser's site document.
      attempt.callback?.writeHead(204, { 'cache-control': 'no-store' }).end()
    }
  }
}
export default DeepSeekAccount
