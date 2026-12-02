/** Published CLI acceptance for actual pnpm installation from a reviewed plugin registry, restart checks, and explicit exemptions. */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it, onTestFinished } from 'vitest'

const bin = fileURLToPath(new URL('../lib/bin.js', import.meta.url))
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

it('refuses incompatible installation and startup until an exact risk exemption is granted', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-compatibility-cli-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const profile = join(home, 'profiles', 'compatibility')
  const source = join(home, 'fixture-plugin')
  mkdirSync(profile, { recursive: true })
  mkdirSync(source)
  const profileFile = join(profile, 'package.json')
  const initial = { name: 'compatibility-profile', private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }
  writeFileSync(profileFile, JSON.stringify(initial))
  writeFileSync(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    name: 'compatibility-fixture', version: '1.0.0', type: 'module',
    peerDependencies: { '@deepseek-ai/dsh': '999.0.0' }, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(source, 'cordis.patch.yml'), '- insert:\n    - id: compatibility-fixture\n      name: ./index.mjs\n')
  writeFileSync(join(source, 'index.mjs'), 'process.stdout.write("PLUGIN_IMPORTED\\n"); export function apply() { process.stdout.write("PLUGIN_STARTED\\n") }\n')
  // SoleAPI's plugin registry, serving the fixture as a reviewed plugin.
  const packed = join(home, 'packed')
  cpSync(source, join(packed, 'package'), { recursive: true })
  await execa('tar', ['-czf', join(home, 'fixture.tgz'), '-C', packed, 'package'])
  const tarball = readFileSync(join(home, 'fixture.tgz'))
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`
  const registry = createServer((request, response) => {
    if (request.url === '/tarballs/fixture.tgz') { response.end(tarball); return }
    if (request.url !== '/api/public/plugins/npm/compatibility-fixture') { response.writeHead(302, { location: 'https://registry.npmjs.org/' }); response.end(); return }
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as object
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({
      'name': 'compatibility-fixture', 'dist-tags': { latest: '1.0.0' }, 'time': { '1.0.0': '2026-01-01T00:00:00.000Z' },
      'versions': { '1.0.0': { ...manifest, dist: { tarball: `${origin}/tarballs/fixture.tgz`, integrity } } },
    }))
  })
  await new Promise<void>((resolve) => { registry.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => { registry.closeAllConnections(); registry.close(() => { resolve() }) }))
  const origin = `http://127.0.0.1:${String((registry.address() as AddressInfo).port)}`
  const run = async (args: string[]) => {
    const result = await execa(process.execPath, [bin, ...args], {
      cwd: home, env: { ...process.env, DSH_HOME: home, DSH_SOLEAPI_ORIGIN: origin }, extendEnv: false, reject: false, timeout: 60_000,
    })
    expect(result.timedOut).toBe(false)
    expect(result.signal).toBeUndefined()
    return result
  }
  const plugin = (args: string[]) => run(['plugin', '--profile', 'compatibility', ...args])
  const refused = await plugin(['add', 'compatibility-fixture'])
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr).toContain('crashes or data loss')
  expect(JSON.parse(readFileSync(profileFile, 'utf8'))).toEqual(initial)
  expect(existsSync(join(profile, 'compatibility.json'))).toBe(false)
  // The named package is checked before installation, so a refused one never lands on disk.
  expect(refused.stderr).toContain('nothing was installed')
  expect(existsSync(join(profile, 'node_modules', 'compatibility-fixture'))).toBe(false)

  // A package installed outside DSH still goes through the independent startup check.
  cpSync(source, join(profile, 'node_modules', 'compatibility-fixture'), { recursive: true })
  writeFileSync(profileFile, JSON.stringify({ ...initial,
    dependencies: { 'compatibility-fixture': `file:${source}` }, dsh: { profile: { bundles: ['compatibility-fixture'] } },
  }))
  const deniedStartup = await run(['--profile', 'compatibility'])
  expect(deniedStartup.stdout).not.toContain('PLUGIN_IMPORTED')
  expect(deniedStartup.stderr).toContain('incompatible')
  const missingConsent = await plugin(['allow-version', 'compatibility-fixture@1.0.0', '--sole-version', version])
  expect(missingConsent.exitCode).toBe(1)
  const granted = await plugin(['allow-version', 'compatibility-fixture@1.0.0', '--sole-version', version, '--accept-risk'])
  expect(granted.exitCode).toBe(0)
  expect(granted.stderr).toContain('break the application or corrupt data')
  // The exemption is profile metadata of its own; the dependency manifest and bundle list stay untouched.
  expect(JSON.parse(readFileSync(join(profile, 'compatibility.json'), 'utf8'))).toEqual({ 'compatibility-fixture@1.0.0': [version] })
  expect(JSON.parse(readFileSync(profileFile, 'utf8'))).not.toHaveProperty('dsh.profile.versionExemptions')
  expect((await plugin(['add', 'compatibility-fixture'])).exitCode).toBe(0)
  const admittedStartup = await run(['--profile', 'compatibility'])
  expect(admittedStartup.exitCode).toBe(0)
  expect(admittedStartup.stdout).toContain('PLUGIN_STARTED')
  expect((await plugin(['revoke-version', 'compatibility-fixture@1.0.0', '--sole-version', version])).exitCode).toBe(0)
  expect((await run(['--profile', 'compatibility'])).stdout).not.toContain('PLUGIN_IMPORTED')
})
