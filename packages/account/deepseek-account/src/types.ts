/** Client-safe account state; credentials never cross this projection. */
import type {} from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Identity of one local login attempt, unrelated to the platform request ID. */
export type SignInAttemptId = Branded<'SignInAttemptId'>
/**
 * Safe failure codes rendered through the caller's locale dictionary.
 * `no-response`: fetch returned no Response; `network`: HTTP or account-detail retrieval failure.
 * `protocol`: invalid response or authorization data; `expired`: authorization expired;
 * `storage`: local credential access or commit failed.
 */
export type SignInErrorCode = 'no-response' | 'network' | 'protocol' | 'expired' | 'storage'
/** Latest login attempt, including terminal outcomes until the next attempt. */
export interface SignInAttemptView {
  readonly id: SignInAttemptId
  readonly phase: 'initializing' | 'waiting-browser' | 'exchanging' | 'committing' | 'succeeded' | 'cancelled' | 'expired' | 'failed'
  readonly authorizeUrl?: string
  readonly expiresAt?: number
  readonly errorCode?: SignInErrorCode
}
/** Browser destinations on the configured site; never carry tokens. */
export interface AccountLinks {
  /** Account console home. */
  readonly consoleUrl: string
  /** Usage statistics page. */
  readonly usageUrl: string
  /** Wallet page. */
  readonly walletUrl: string
  /** Wallet top-up entry. */
  readonly topUpUrl: string
}
/** Stored-account presence is not a claim that the server has validated its token. */
export interface AccountView {
  readonly status: 'signed-out' | 'credential-stored'
  readonly links: AccountLinks
  readonly expiresAt?: number
  readonly attempt: SignInAttemptView | null
}

/** Ordered account stream item; every item carries the latest safe state. */
export interface AccountUpdate {
  /** Initial state and progress use snapshot; credential writes and removal use credentials-changed. */
  readonly type: 'snapshot' | 'credentials-changed'
  readonly state: AccountView
}

/** Account identifier; SoleAPI grants carry none. */
export type AccountUserId = Branded<'AccountUserId'>
/** Display identity returned with the grant. */
export interface AccountProfile {
  readonly id: AccountUserId | null
  readonly name: string | null
  readonly contact: string | null
  /** Profile image URL, absent when no picture is configured. */
  readonly avatarUrl?: string | null
}
/** Wallet balance; decimal strings retain server precision. */
export interface AccountWallet {
  readonly currency: 'CNY' | 'USD'
  readonly balance: string
}
/** Three account-local billing windows shown by soleapi-agent, plus the daily series when the site reports it. */
export interface SoleapiUsage {
  readonly today: SoleapiUsagePeriod
  readonly last7d: SoleapiUsagePeriod
  readonly last30d: SoleapiUsagePeriod
  /** Local days with traffic in the last year, oldest first; absent when the site does not report them. */
  readonly daily?: readonly SoleapiUsageDay[]
  /** IANA zone whose local days the windows and `daily` use; absent when the site does not report it. */
  readonly timezone?: string
}

/** Requests, token total, and spend in Credits for one local day. */
export interface SoleapiUsageDay {
  /** Local date in `YYYY-MM-DD` form. */
  readonly date: string
  readonly requests: number
  readonly totalTokens: number
  readonly cost: string
}

/** Count, token total, and spend in Credits for one billing window. */
export interface SoleapiUsagePeriod {
  readonly cost: string
  readonly requests: number
  readonly totalTokens: number
  readonly topModels: readonly { readonly modelName: string; readonly cost: string }[]
}

/** Independent query outcomes allow profile and balance failures to render separately. */
export interface AccountDetails {
  readonly profile: { readonly status: 'ready'; readonly value: AccountProfile } | { readonly status: 'failed' }
  readonly balance: { readonly status: 'ready'; readonly value: readonly AccountWallet[]; readonly soleapiUsage?: SoleapiUsage } | { readonly status: 'failed' }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Server rejection removed the current account credential; this notification is not replayed.
     * @mode emit
     */
    'deepseek-account/session-expired'(): void
  }
}

/** One address the site publishes for model requests. */
export interface AccountEndpoint {
  /** Name an administrator gave it on the site. */
  name: string
  /** Origin, without a path or trailing slash. */
  url: string
}

/**
 * The account credential released for one request destination, as the request
 * carries it. Host-only: it holds the token and never crosses the Remote.
 */
export interface AccountRequestCredential {
  /** Request headers carrying the account token. */
  readonly headers: Readonly<Record<string, string>>
  /**
   * Remove the stored token after the destination rejected it, unless a newer
   * sign-in replaced it. The removal runs on the account service mounted when
   * this is called, so a reload between the request and the rejection does
   * not keep the token; without a mounted service the token stays for the
   * next one to reject. Storage failures are contained: the caller reports
   * the destination's rejection, and the next rejection retries the removal.
   * @returns settlement after the removal attempt.
   */
  reject(): Promise<void>
  /**
   * Aborts when the account signs out of the sign-in this token belongs to, by the user or after a rejection, once
   * `deepseek-account/signed-out` listeners have run. A consumer ends the request that carries the token. It stays
   * unaborted when the account service that released it has been unloaded, because no sign-out reaches it then.
   */
  readonly revoked: AbortSignal
}
