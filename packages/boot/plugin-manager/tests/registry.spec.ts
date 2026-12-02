/** The one registry plugins install from, and the form registries compare in: pure, table-driven. */

import { describe, expect, it } from 'vitest'
import { DEFAULT_SOLEAPI_ORIGIN, normalizeRegistry, pluginRegistry } from '../src/registry.ts'

const MIRROR = 'https://registry.npmmirror.com/'

describe('normalizeRegistry', () => {
  it('parses an http(s) URL into pnpm\'s comparison form: lower-case host, trailing slash', () => {
    expect(normalizeRegistry('https://REGISTRY.npmmirror.com')).toBe(MIRROR)
    expect(normalizeRegistry('http://npm.corp.example:4873/prefix')).toBe('http://npm.corp.example:4873/prefix/')
    expect(normalizeRegistry(MIRROR)).toBe(MIRROR)
  })

  it('refuses anything but an http(s) URL', () => {
    for (const url of ['registry.npmmirror.com', 'ftp://x/', 'file:///tmp', '', 'https://']) {
      expect(() => normalizeRegistry(url), url).toThrow(/http\(s\) URL/)
    }
  })
})

describe('pluginRegistry', () => {
  it('is SoleAPI\'s plugin registry when no origin is named', () => {
    expect(DEFAULT_SOLEAPI_ORIGIN).toBe('https://soleapi.com')
    expect(pluginRegistry()).toBe('https://soleapi.com/api/public/plugins/npm/')
    expect(pluginRegistry('')).toBe('https://soleapi.com/api/public/plugins/npm/')
    expect(pluginRegistry('  ')).toBe('https://soleapi.com/api/public/plugins/npm/')
  })

  it('follows a named SoleAPI origin, with or without a trailing slash', () => {
    expect(pluginRegistry('https://staging.soleapi.com')).toBe('https://staging.soleapi.com/api/public/plugins/npm/')
    expect(pluginRegistry('http://127.0.0.1:2222/')).toBe('http://127.0.0.1:2222/api/public/plugins/npm/')
  })

  it('refuses an origin that is not an http(s) URL', () => {
    expect(() => pluginRegistry('soleapi.com')).toThrow(/http\(s\) URL/)
  })
})
