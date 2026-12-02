/** Asking SoleAPI's plugin registry whether a name is a reviewed plugin, against a local HTTP registry. */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readReviewedPackage, selectVersion, type Packument } from '../src/reviewed.ts'

const DOCUMENT = {
  'name': '@scope/reviewed',
  'dist-tags': { latest: '1.2.0', next: '2.0.0-beta.1', stale: '0.0.1' },
  'versions': { '1.0.0': { name: '@scope/reviewed' }, '1.2.0': { name: '@scope/reviewed', description: 'Reviewed' }, '2.0.0-beta.1': {}, 'broken': 7 },
  'time': { '1.0.0': '2026-01-01T00:00:00.000Z', 'modified': 3 },
}

let server: Server
let registry: string
/** Paths the registry was asked for, in order. */
const asked: string[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    asked.push(request.url ?? '')
    switch (request.url) {
      case '/npm/@scope%2freviewed': response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(DOCUMENT)); return
      case '/npm/zod': response.writeHead(302, { location: 'https://registry.npmjs.org/zod' }); response.end(); return
      case '/npm/withdrawn': response.writeHead(404); response.end('{"error":"Not found"}'); return
      case '/npm/down': response.writeHead(503); response.end(); return
      case '/npm/teapot': response.writeHead(418); response.end(); return
      case '/npm/garbled': response.end('{not json'); return
      case '/npm/array': response.end('[]'); return
      case '/npm/slow': return // never answers
    }
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  registry = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/npm/`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => { server.close((error) => { if (error === undefined) resolve(); else reject(error) }) })
})

describe('readReviewedPackage', () => {
  it('reads a reviewed plugin\'s package document, keeping only well-formed versions and times', async () => {
    const answer = await readReviewedPackage(registry, '@scope/reviewed', { timeoutMs: 5000 })
    expect(asked.at(-1)).toBe('/npm/@scope%2freviewed')
    expect(answer).toEqual({
      status: 'reviewed',
      packument: {
        'dist-tags': DOCUMENT['dist-tags'],
        'versions': { '1.0.0': { name: '@scope/reviewed' }, '1.2.0': { name: '@scope/reviewed', description: 'Reviewed' }, '2.0.0-beta.1': {} },
        'time': { '1.0.0': '2026-01-01T00:00:00.000Z' },
      },
    })
  })

  it('reads an empty document as one without versions', async () => {
    expect(await readReviewedPackage(registry, 'array', { timeoutMs: 5000 }))
      .toEqual({ status: 'reviewed', packument: { 'dist-tags': {}, 'versions': {}, 'time': {} } })
  })

  it('refuses a name the registry redirects to a public registry, without following the redirect', async () => {
    expect(await readReviewedPackage(registry, 'zod', { timeoutMs: 5000 }))
      .toEqual({ status: 'refused', problem: 'not-reviewed', reason: 'zod is not a plugin reviewed on SoleAPI' })
  })

  it('refuses a plugin SoleAPI does not offer now', async () => {
    expect(await readReviewedPackage(registry, 'withdrawn', { timeoutMs: 5000 }))
      .toEqual({ status: 'refused', problem: 'not-found', reason: 'SoleAPI does not offer withdrawn now' })
  })

  it('reads a server error as a network problem and any other status as unknown', async () => {
    expect(await readReviewedPackage(registry, 'down', { timeoutMs: 5000 }))
      .toMatchObject({ status: 'refused', problem: 'network', reason: expect.stringContaining('HTTP 503') as string })
    expect(await readReviewedPackage(registry, 'teapot', { timeoutMs: 5000 }))
      .toMatchObject({ status: 'refused', problem: 'unknown', reason: expect.stringContaining('HTTP 418') as string })
  })

  it('refuses an unreadable package document', async () => {
    expect(await readReviewedPackage(registry, 'garbled', { timeoutMs: 5000 }))
      .toMatchObject({ status: 'refused', problem: 'unknown', reason: expect.stringContaining('unreadable package document') as string })
  })

  it('reports an unreachable registry, a timeout, and a cancellation as network problems', async () => {
    expect(await readReviewedPackage('http://127.0.0.1:1/npm/', 'x', { timeoutMs: 5000 }))
      .toMatchObject({ status: 'refused', problem: 'network' })
    expect(await readReviewedPackage(registry, 'slow', { timeoutMs: 100 }))
      .toMatchObject({ status: 'refused', problem: 'network' })
    expect(await readReviewedPackage(registry, 'slow', { timeoutMs: 5000, signal: AbortSignal.abort() }))
      .toMatchObject({ status: 'refused', problem: 'network' })
  })
})

describe('selectVersion', () => {
  const packument: Packument = {
    'dist-tags': { latest: '1.2.0', next: '2.0.0-beta.1', stale: '0.0.1' },
    'versions': { '1.0.0': {}, '1.2.0': {}, '2.0.0-beta.1': {} },
    'time': {},
  }

  it('reads latest, a tag, an exact version, or a range\'s highest match', () => {
    expect(selectVersion(packument, undefined)).toBe('1.2.0')
    expect(selectVersion(packument, 'next')).toBe('2.0.0-beta.1')
    expect(selectVersion(packument, '1.0.0')).toBe('1.0.0')
    expect(selectVersion(packument, '^1.0.0')).toBe('1.2.0')
  })

  it('names nothing for a tag on a withdrawn version, an unmatched range, or an invalid one', () => {
    expect(selectVersion(packument, 'stale')).toBeUndefined()
    expect(selectVersion(packument, '^3.0.0')).toBeUndefined()
    expect(selectVersion(packument, 'not a range')).toBeUndefined()
    expect(selectVersion({ ...packument, 'dist-tags': {} }, undefined)).toBeUndefined()
  })
})
