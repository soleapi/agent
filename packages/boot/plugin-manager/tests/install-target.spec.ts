/** What an installation request may install: Official catalog targets, reviewed plugins, and nothing else. */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as officialTarget from '../src/official-install-target.ts'
import { installArguments, resolveInstallTarget, type InstallTargetOptions } from '../src/install-target.ts'

const OFFICIAL = '@deepseek-ai/dsh-subagent-codex'
const REVIEWED = {
  'dist-tags': { latest: '1.2.0' },
  'versions': { '1.0.0': { name: 'dsh-reviewed' }, '1.2.0': { name: 'dsh-reviewed' } },
  'time': {},
}

let server: Server
let options: InstallTargetOptions
const asked: string[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    asked.push(request.url ?? '')
    if (request.url === '/npm/dsh-reviewed') { response.end(JSON.stringify(REVIEWED)); return }
    if (request.url === '/npm/dsh-untagged') { response.end(JSON.stringify({ ...REVIEWED, 'dist-tags': {} })); return }
    response.writeHead(302, { location: 'https://registry.npmjs.org/' })
    response.end()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const registry = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/npm/`
  options = { registry, installAnchor: '/install/apps/cli/package.json', runtimeVersion: '3.1.0', timeoutMs: 5000 }
})

afterEach(() => {
  vi.restoreAllMocks()
  asked.length = 0
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => { server.close((error) => { if (error === undefined) resolve(); else reject(error) }) })
})

describe('resolveInstallTarget', () => {
  it('installs an Official bundle at the version the installation offers, by name, version, or offered spec', async () => {
    const offer = vi.spyOn(officialTarget, 'officialBundleInstallTarget')
      .mockImplementation(name => ({ spec: `link:/checkout/${name}`, version: '3.1.0' }))
    for (const request of [OFFICIAL, `${OFFICIAL}@3.1.0`, ` link:/checkout/${OFFICIAL} `]) {
      expect(await resolveInstallTarget(request, options), request)
        .toEqual({ target: { name: OFFICIAL, version: '3.1.0', spec: `link:/checkout/${OFFICIAL}` } })
    }
    expect(offer).toHaveBeenCalledWith(OFFICIAL, options.installAnchor, '3.1.0')
    expect(asked).toEqual([])
  })

  it('refuses a linked spec no Official entry offers as a local path', async () => {
    vi.spyOn(officialTarget, 'officialBundleInstallTarget').mockImplementation(name => ({ spec: `link:/checkout/${name}`, version: '3.1.0' }))
    expect(await resolveInstallTarget('link:/home/alice/dsh-plugin', options)).toMatchObject({ refused: { problem: 'invalid-spec' } })
  })

  it('asks SoleAPI for an Official name at a version the installation does not offer, which it does not review', async () => {
    vi.spyOn(officialTarget, 'officialBundleInstallTarget').mockReturnValue({ spec: `${OFFICIAL}@3.1.0`, version: '3.1.0' })
    expect(await resolveInstallTarget(`${OFFICIAL}@9.9.9`, options))
      .toEqual({ refused: { problem: 'not-reviewed', reason: `${OFFICIAL} is not a plugin reviewed on SoleAPI` } })
    expect(await resolveInstallTarget(`${OFFICIAL}@3.1.0`, options))
      .toEqual({ target: { name: OFFICIAL, version: '3.1.0', spec: `${OFFICIAL}@3.1.0` } })
  })

  it('resolves a reviewed plugin to one exact version on SoleAPI', async () => {
    expect(await resolveInstallTarget('dsh-reviewed', options))
      .toEqual({ target: { name: 'dsh-reviewed', version: '1.2.0', spec: 'dsh-reviewed@1.2.0', packument: REVIEWED } })
    expect(await resolveInstallTarget('dsh-reviewed@~1.0.0', options))
      .toMatchObject({ target: { name: 'dsh-reviewed', version: '1.0.0', spec: 'dsh-reviewed@1.0.0' } })
    expect(asked).toEqual(['/npm/dsh-reviewed', '/npm/dsh-reviewed'])
  })

  it('refuses a version SoleAPI does not offer, and a name it did not review', async () => {
    expect(await resolveInstallTarget('dsh-reviewed@2', options))
      .toEqual({ refused: { problem: 'not-found', reason: 'SoleAPI offers no version of dsh-reviewed matching 2' } })
    expect(await resolveInstallTarget('dsh-untagged', options))
      .toEqual({ refused: { problem: 'not-found', reason: 'SoleAPI offers no version of dsh-untagged matching latest' } })
    expect(await resolveInstallTarget('left-pad', options))
      .toEqual({ refused: { problem: 'not-reviewed', reason: 'left-pad is not a plugin reviewed on SoleAPI' } })
  })

  it('refuses every other source before asking any registry', async () => {
    for (const request of [
      'github:alice/dsh-plugin', 'git+https://github.com/alice/dsh-plugin.git#main', 'https://example.com/dsh-plugin.tgz',
      '/home/alice/dsh-plugin', 'file:/home/alice/dsh-plugin', 'dsh-alias@npm:left-pad@1.3.0',
    ]) {
      expect(await resolveInstallTarget(request, options), request).toEqual({
        refused: { problem: 'invalid-spec', reason: 'plugins install only by package name, from the plugins SoleAPI reviewed' },
      })
    }
    expect(await resolveInstallTarget('./relative', options)).toMatchObject({ refused: { problem: 'invalid-spec' } })
    expect(await resolveInstallTarget('  ', options)).toMatchObject({ refused: { problem: 'invalid-spec' } })
    expect(asked).toEqual([])
  })
})

describe('installArguments', () => {
  it('adds the exact spec from the plugin registry, saved exactly, exempt from the release age only itself', () => {
    expect(installArguments({ name: 'dsh-reviewed', version: '1.2.0', spec: 'dsh-reviewed@1.2.0' }, 'https://soleapi.com/api/public/plugins/npm/'))
      .toEqual([
        'add', 'dsh-reviewed@1.2.0', '--save-exact', '--registry=https://soleapi.com/api/public/plugins/npm/',
        '--config.minimumReleaseAgeExclude=dsh-reviewed',
      ])
  })

  it('pins a scoped target\'s scope to the plugin registry, so a scope registry in .npmrc cannot replace it', () => {
    expect(installArguments({ name: '@acme/dsh-reviewed', version: '1.2.0', spec: '@acme/dsh-reviewed@1.2.0' }, 'https://soleapi.com/api/public/plugins/npm/'))
      .toEqual([
        'add', '@acme/dsh-reviewed@1.2.0', '--save-exact', '--registry=https://soleapi.com/api/public/plugins/npm/',
        '--config.@acme:registry=https://soleapi.com/api/public/plugins/npm/', '--config.minimumReleaseAgeExclude=@acme/dsh-reviewed',
      ])
  })
})
