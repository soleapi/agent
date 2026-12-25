/** `sole plugin`: explicit exemptions use the profile lock, and package commands go only through the restricted runner. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getDshRuntimeVersion, initProfile, readProfileManifest, readProfileVersionExemptions } from '@deepseek-ai/dsh-app-boot'
import { DEFAULT_PROFILE_BUNDLES, PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import { PluginCommandError, runPluginCommand, runProfilePnpm } from '@deepseek-ai/dsh-plugin-manager/operations'
import { runPlugin } from '../src/plugin.ts'

vi.mock('../src/profile-boot.ts', () => ({ INSTALL_ANCHOR: '/installation/package.json' }))
vi.mock('@deepseek-ai/dsh-plugin-manager/operations', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-plugin-manager/operations')>(),
  runPluginCommand: vi.fn(),
  runProfilePnpm: vi.fn(),
}))

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'cli-version-exemptions-'))
  vi.stubEnv('DSH_HOME', home)
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  onTestFinished(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.mocked(runPluginCommand).mockReset()
    vi.mocked(runProfilePnpm).mockReset()
    rmSync(home, { recursive: true, force: true })
  })
  return { home, dir: join(home, 'profiles', 'test'), stdout, stderr }
}

it('requires explicit acknowledgement, grants only the exact pair, lists and revokes it without pnpm', async () => {
  const { dir, stdout, stderr } = fixture()
  const runtime = getDshRuntimeVersion()
  expect(await runPlugin('test', ['allow-version', '@example/plugin@1.2.3', '--sole-version', runtime, '--accept-risk'])).toBe(0)
  expect(stderr.mock.calls.map(call => call[0]).join('')).toMatchInlineSnapshot(`
    "sole: warning: allowing incompatible plugin versions can break the application or corrupt data. Approval applies only to the exact package and DSH versions.
    "
  `)
  expect(stderr.mock.invocationCallOrder[0]).toBeLessThan(stdout.mock.invocationCallOrder[0]!)
  expect(readProfileVersionExemptions(dir)).toEqual({ '@example/plugin@1.2.3': [runtime] })
  expect(JSON.parse(readFileSync(join(dir, 'compatibility.json'), 'utf8'))).toEqual({ '@example/plugin@1.2.3': [runtime] })
  expect(await runPlugin('test', ['version-exemptions'])).toBe(0)
  expect(stdout).toHaveBeenLastCalledWith(JSON.stringify({ '@example/plugin@1.2.3': [runtime] }, undefined, 2) + '\n')
  expect(await runPlugin('test', ['revoke-version', '@example/plugin@1.2.3', `--sole-version=${runtime}`])).toBe(0)
  expect(readProfileVersionExemptions(dir)).toEqual({})
  expect(runPluginCommand).not.toHaveBeenCalled()
})

it.each([
  ['allow-version', 'plugin@1.2.3', '--sole-version', 'CURRENT'],
  ['allow-version', 'plugin@1.2.3', '--accept-risk'],
  ['allow-version', 'plugin@^1.2.3', '--sole-version', 'CURRENT', '--accept-risk'],
  ['allow-version', 'plugin@1.2.3', '--sole-version', '999.0.0', '--accept-risk'],
  ['allow-version', 'plugin@1.2.3', '--sole-version', 'CURRENT', '--accept-risk=false'],
  ['allow-version', 'plugin@1.2.3', '--sole-version', 'CURRENT', '--accept-risk', '--accept-risk'],
  ['revoke-version', 'plugin@1.2.3'],
  ['version-exemptions', 'extra'],
])('rejects malformed or unacknowledged exemption command %j', async (...arguments_) => {
  const { dir, stderr } = fixture()
  const args = arguments_.map(value => value === 'CURRENT' ? getDshRuntimeVersion() : value)
  expect(await runPlugin('test', args)).toBe(1)
  expect(stderr).toHaveBeenCalled()
  expect(existsSync(join(dir, 'compatibility.json'))).toBe(false)
  expect(runPluginCommand).not.toHaveBeenCalled()
})

it.each([
  ['web', PROFILE_TEMPLATES.web.bundles],
  ['custom', DEFAULT_PROFILE_BUNDLES],
] as const)('initializes the expected bundles when listing exemptions for %s', async (profile, bundles) => {
  const { home } = fixture()
  expect(await runPlugin(profile, ['version-exemptions'])).toBe(0)
  expect(readProfileManifest(profile, join(home, 'profiles', profile)).dsh?.profile?.bundles).toEqual(bundles)
  expect(runPluginCommand).not.toHaveBeenCalled()
})

it.each([0, 1])('forwards ordinary pnpm output and exit status %s', async (exitCode) => {
  const { stdout, stderr } = fixture()
  vi.mocked(runPluginCommand).mockImplementation(async (_context, _args, options) => {
    options.onOutput?.('pnpm output', 'stdout')
    return { exitCode, output: '', truncated: false, logPath: '/profile/log' }
  })
  expect(await runPlugin('test', ['list'])).toBe(exitCode)
  expect(stdout).toHaveBeenCalledWith('pnpm output')
  if (exitCode === 0) expect(stderr).not.toHaveBeenCalled()
  else expect(stderr).toHaveBeenCalledWith('sole: plugin command failed; diagnostics: /profile/log\n')
})

it('names the exact grant command for each package a compatibility check refused', async () => {
  const { stderr } = fixture()
  vi.mocked(runPluginCommand).mockResolvedValue({
    exitCode: 1, output: '', truncated: false, logPath: '/profile/log',
    incompatible: [{ name: '@example/plugin', version: '1.2.3', runtimeVersion: '0.1.0', requirements: { '@deepseek-ai/dsh': '^9.0.0' } }],
  })
  expect(await runPlugin('test', ['add', '@example/plugin'])).toBe(1)
  expect(stderr.mock.calls.map(call => call[0])).toEqual([
    'sole: to accept the risk, run: sole plugin --profile test allow-version @example/plugin@1.2.3 --sole-version 0.1.0 --accept-risk\n',
    'sole: plugin command failed; diagnostics: /profile/log\n',
  ])
})

it('hands package commands to the restricted runner and retains package diagnostics', async () => {
  const { stderr } = fixture()
  vi.mocked(runPluginCommand).mockResolvedValue({ exitCode: 127, output: '', truncated: false, logPath: '/profile/log' })
  const args = ['add', 'example-plugin']
  expect(await runPlugin('test', args)).toBe(127)
  expect(runPluginCommand).toHaveBeenCalledWith(expect.objectContaining({ profile: 'test' }), args, expect.objectContaining({ execution: 'cli' }))
  expect(stderr.mock.calls.map(call => call[0]).join('')).toContain('pnpm was not found')
})

it('reports a command the runner refuses, such as another source, without a stack', async () => {
  const { stderr } = fixture()
  vi.mocked(runPluginCommand).mockRejectedValue(new PluginCommandError('usage: sole plugin add <name>[@<version>] | remove <name> | list'))
  expect(await runPlugin('test', ['add', 'example-plugin', '--registry=https://registry.npmjs.org/'])).toBe(1)
  expect(stderr.mock.calls.map(call => call[0])).toEqual(['sole: usage: sole plugin add <name>[@<version>] | remove <name> | list\n'])
})

it('propagates a runner failure that is not a refusal', async () => {
  fixture()
  vi.mocked(runPluginCommand).mockRejectedValue(new Error('disk failed'))
  await expect(runPlugin('test', ['list'])).rejects.toThrow('disk failed')
})

it('uses the installation package runtime without changing CLI authentication or output policy', async () => {
  fixture()
  vi.mocked(runPluginCommand).mockResolvedValue({ exitCode: 0, output: '', truncated: false, logPath: '/profile/log' })
  const packageManager = {
    command: '/installation/electron',
    args: ['--expose-internals', '/installation/pnpm.mjs'],
    env: { ELECTRON_RUN_AS_NODE: '1', PATH: '/installation/bin' },
  }
  expect(await runPlugin('test', ['list'], packageManager)).toBe(0)
  expect(runPluginCommand).toHaveBeenCalledWith(
    expect.objectContaining({ profile: 'test' }), ['list'],
    expect.objectContaining({ ...packageManager, execution: 'cli' }),
  )
})

it.each([
  ['list'], ['add', 'example-plugin'],
  ['version-exemptions'],
  ['allow-version', 'example-plugin@1.2.3', '--sole-version', 'CURRENT', '--accept-risk'],
  ['revoke-version', 'example-plugin@1.2.3', '--sole-version', 'CURRENT'],
])('requires Desktop initialization before %j without creating a profile', async (...arguments_) => {
  const { home, stderr } = fixture()
  const args = arguments_.map(value => value === 'CURRENT' ? getDshRuntimeVersion() : value)
  expect(await runPlugin('desktop', args)).toBe(1)
  expect(stderr.mock.calls.map(call => call[0]).join('')).toMatchInlineSnapshot(`
    "sole: Error: Open SoleAPI Agent once to initialize its profile, then fully quit it before running sole plugin --profile desktop.
    "
  `)
  expect(existsSync(join(home, 'profiles', 'desktop'))).toBe(false)
  expect(runPluginCommand).not.toHaveBeenCalled()
  expect(runProfilePnpm).not.toHaveBeenCalled()
})

it('runs Desktop package operations through the restricted runner with bundled pnpm', async () => {
  const { home } = fixture()
  const dir = join(home, 'profiles', 'desktop')
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
  const packageManager = { command: '/installation/electron', args: ['/installation/pnpm.mjs'], env: { ELECTRON_RUN_AS_NODE: '1' } }
  vi.mocked(runPluginCommand).mockResolvedValue({ exitCode: 0, output: '', truncated: false, logPath: '/profile/log' })
  expect(await runPlugin('desktop', ['list'], packageManager)).toBe(0)
  expect(runPluginCommand).toHaveBeenCalledExactlyOnceWith(
    { profile: 'desktop', dir, installAnchor: '/installation/package.json', cwd: process.cwd() }, ['list'],
    expect.objectContaining({ ...packageManager, execution: 'cli' }),
  )
  expect(runProfilePnpm).not.toHaveBeenCalled()
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(manifest)
  expect(existsSync(join(home, 'profiles', 'test'))).toBe(false)
})

it('applies version approvals to the existing Desktop profile without replacing its bundle selection', async () => {
  const { home } = fixture()
  const dir = join(home, 'profiles', 'desktop')
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  const manifest = readFileSync(join(dir, 'package.json'), 'utf8')
  const runtime = getDshRuntimeVersion()
  expect(await runPlugin('desktop', ['allow-version', 'example-plugin@1.2.3', '--sole-version', runtime, '--accept-risk'])).toBe(0)
  expect(readProfileVersionExemptions(dir)).toEqual({ 'example-plugin@1.2.3': [runtime] })
  expect(await runPlugin('desktop', ['version-exemptions'])).toBe(0)
  expect(await runPlugin('desktop', ['revoke-version', 'example-plugin@1.2.3', '--sole-version', runtime])).toBe(0)
  expect(readProfileVersionExemptions(dir)).toEqual({})
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(manifest)
  expect(existsSync(join(dir, 'package.json.lock'))).toBe(false)
  expect(runPluginCommand).not.toHaveBeenCalled()
  expect(runProfilePnpm).not.toHaveBeenCalled()
})
