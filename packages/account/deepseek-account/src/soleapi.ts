/** Wire messages for the soleapi-agent public client. */
import { hostname } from 'node:os'
import { z } from 'zod'
import { AccountUnauthorizedError, PlatformAuthError } from './protocol.ts'

const amount = z.union([z.string().regex(/^-?\d+(?:\.\d+)?$/), z.number()]).transform(String)
const period = z.object({
  cost: amount,
  requests: z.number(),
  totalTokens: z.number(),
  topModels: z.array(z.object({ modelName: z.string(), cost: amount })),
})

const day = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requests: z.number(),
  totalTokens: z.number(),
  cost: amount,
})

/**
 * Validated usage windows and wallet balance returned to a signed-in device. `daily` lists the local days with traffic
 * in the last year and `timezone` names the zone of those days; sites that predate them omit both.
 */
export const soleapiUsage = z.object({
  remaining: amount,
  periods: z.object({ today: period, last7d: period, last30d: period }),
  daily: z.array(day).optional(),
  timezone: z.string().min(1).optional(),
})

/** The browser consent exchange returns a device credential and a safe account snapshot. */
export const soleapiGrant = z.object({
  expiresAt: z.number().int().positive(),
  profile: z.object({ name: z.string(), email: z.string() }),
})
const exchangeEnvelope = z.object({
  code: z.literal(200),
  data: z.object({
    access_token: z.string().regex(/^sole_oat_[A-Za-z0-9_-]{43}$/),
    expires_at: z.number().int().positive(),
    token_type: z.literal('Bearer'),
    profile: soleapiGrant.shape.profile,
  }),
})

/**
 * Build the browser consent destination for one local login attempt.
 * @param origin - configured SoleAPI site origin.
 * @param redirect - exact loopback callback of this attempt.
 * @param state - nonce matched by the loopback handler.
 * @param challenge - base64url SHA-256 proof derived from the local verifier.
 * @returns consent URL containing only public authorization parameters.
 */
export function soleapiConsent(origin: string, redirect: string, state: string, challenge: string): string {
  const url = new URL('/oauth/authorize', origin)
  url.search = new URLSearchParams({
    response_type: 'code', client_id: 'soleapi-agent', redirect_uri: redirect, state,
    code_challenge: challenge, code_challenge_method: 'S256',
    device_name: hostname().replace(/[^\w. -]/g, '').slice(0, 120),
    utm_source: 'soleapi-agent',
  }).toString()
  return url.href
}

/**
 * Redeem an approved code on the configured site.
 * @param origin - configured SoleAPI site origin.
 * @param proof - code and proof bound to the original callback.
 * @param signal - attempt and HTTP request lifetime.
 * @returns credential and account details validated before storage.
 */
export async function exchangeSoleapi(origin: string, proof: {
  code: string
  codeVerifier: string
  redirectUri: string
}, signal: AbortSignal): Promise<{ token: string } & z.infer<typeof soleapiGrant>> {
  const response = await fetch(new URL('/api/public/oauth/token', origin), {
    method: 'POST', redirect: 'error', signal,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'soleapi-agent' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: 'soleapi-agent', code: proof.code,
      code_verifier: proof.codeVerifier, redirect_uri: proof.redirectUri,
    }),
  })
  if (!response.ok) throw new PlatformAuthError(response.status === 400 ? 'expired' : 'network')
  const parsed = exchangeEnvelope.safeParse(await response.json())
  if (!parsed.success) throw new PlatformAuthError('protocol')
  const { access_token: token, expires_at: expiresAt, profile } = parsed.data.data
  if (expiresAt * 1000 <= Date.now()) throw new PlatformAuthError('expired')
  return { token, expiresAt, profile }
}

/**
 * Query wallet and usage for one grant; gateway authorization errors invalidate it.
 * @param origin - configured SoleAPI site origin.
 * @param token - opaque device credential.
 * @param signal - account and HTTP request lifetime.
 * @returns validated wallet and usage data safe for the renderer.
 */
export async function readSoleapiUsage(origin: string, token: string, signal: AbortSignal): Promise<z.infer<typeof soleapiUsage>> {
  const response = await fetch(new URL('/v1/usage?include=daily', origin), {
    redirect: 'error', signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'soleapi-agent' },
  })
  if (response.status === 401) throw new AccountUnauthorizedError()
  if (!response.ok) throw new PlatformAuthError('network')
  const parsed = soleapiUsage.safeParse(await response.json())
  if (!parsed.success) throw new PlatformAuthError('protocol')
  return parsed.data
}

/**
 * Revoke a locally cleared credential on its issuing site.
 * @param origin - configured SoleAPI site origin.
 * @param token - device credential to revoke.
 * @param signal - request lifetime.
 * @returns after successful remote revocation.
 */
export async function revokeSoleapi(origin: string, token: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(new URL('/api/public/oauth/revoke', origin), {
    method: 'POST', redirect: 'error', signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'soleapi-agent' },
  })
  if (!response.ok) throw new PlatformAuthError('network')
}
