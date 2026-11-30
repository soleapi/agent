/** SoleAPI grants: credential release, expiry, links, and usage reads. */
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { DeepSeekAccount } from '../src/index.ts'

const ORIGIN = 'https://soleapi.example'
const KEY = credentialKey('soleapi-agent', 'account')

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  vi.restoreAllMocks()
})

async function fixture(grant: { issuer?: string; expiresAt?: number } | undefined) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-account-soleapi-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  if (grant !== undefined) {
    await ctx.credentials.modifyRecord(KEY, () => Promise.resolve({ kind: 'grant', payload: {
      version: 1, token: 'fixture-token', issuer: grant.issuer ?? ORIGIN,
      soleapi: { expiresAt: grant.expiresAt ?? Math.floor(Date.now() / 1000) + 86_400, profile: { name: 'Ada', email: 'ada@example.test' } },
    } }))
  }
  await ctx.plugin(DeepSeekAccount, { platformOrigin: ORIGIN })
  return ctx
}

it('releases the grant as a bearer token only to the configured site origin', async () => {
  const ctx = await fixture({})
  const credential = await ctx.deepseekAccount.resolveRequestCredential(`${ORIGIN}/v1/messages`)
  expect(credential?.headers).toEqual({ authorization: 'Bearer fixture-token' })
  expect(await ctx.deepseekAccount.resolveRequestCredential('https://other.example/v1/messages')).toBeUndefined()
})

it('removes a grant issued by another site or already expired at startup', async () => {
  for (const grant of [{ issuer: 'https://elsewhere.example' }, { expiresAt: Math.floor(Date.now() / 1000) - 1 }]) {
    const ctx = await fixture(grant)
    expect(await ctx.credentials.readRecord(KEY)).toBeUndefined()
    expect((await ctx.deepseekAccount.getState()).status).toBe('signed-out')
  }
})

it('reports site links, the stored expiry, and the profile returned with the grant', async () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 3_600
  const ctx = await fixture({ expiresAt })
  const state = await ctx.deepseekAccount.getState()
  expect(state).toMatchObject({
    status: 'credential-stored', expiresAt,
    links: {
      consoleUrl: `${ORIGIN}/console`, usageUrl: `${ORIGIN}/console/usage`,
      walletUrl: `${ORIGIN}/console/wallet`, topUpUrl: `${ORIGIN}/console/wallet?utm_source=soleapi-agent`,
    },
  })
  expect(await ctx.deepseekAccount.getProfile())
    .toEqual({ status: 'ready', value: { id: null, name: 'Ada', contact: 'ada@example.test' } })
})

it('passes the daily usage series and its zone through with the windows', async () => {
  const period = { cost: '0.31', requests: 21, totalTokens: 58_500, topModels: [{ modelName: 'claude-opus-5', cost: '0.28' }] }
  const daily = [{ date: '2026-11-24', requests: 21, totalTokens: 58_500, cost: '0.31' }]
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    remaining: 3329.61, periods: { today: period, last7d: period, last30d: period }, daily, timezone: 'Asia/Shanghai',
  }))
  const ctx = await fixture({})
  expect(await ctx.deepseekAccount.getBalance()).toEqual({
    status: 'ready', value: [{ currency: 'CNY', balance: '3329.61' }],
    soleapiUsage: { today: period, last7d: period, last30d: period, daily, timezone: 'Asia/Shanghai' },
  })
})

it('reads wallet and usage, and signs out when the site rejects the grant', async () => {
  const period = { cost: '1.5', requests: 2, totalTokens: 30, topModels: [] }
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
    remaining: '42', periods: { today: period, last7d: period, last30d: period },
  }))
  const ctx = await fixture({})
  expect(await ctx.deepseekAccount.getBalance()).toEqual({
    status: 'ready', value: [{ currency: 'CNY', balance: '42' }], soleapiUsage: { today: period, last7d: period, last30d: period },
  })
  expect(fetch.mock.calls[0]![0]).toEqual(new URL('/v1/usage?include=daily', ORIGIN))
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await ctx.deepseekAccount.getBalance()).toBeNull()
  expect(await ctx.credentials.readRecord(KEY)).toBeUndefined()
})
