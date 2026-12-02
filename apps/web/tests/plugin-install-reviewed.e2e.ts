// A real Host/Remote/browser composition with a controllable package-manager process: the dialog installs only a
// plugin SoleAPI reviewed, at the exact version SoleAPI offers, from SoleAPI's plugin registry, and refuses a name
// SoleAPI did not review and a Git address before pnpm runs.
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, captureStableAria, compareOrRefreshGolden, webSnapshotMode, watchConsole, type WebScaffold } from './scaffold.ts'
import { ZH_BROWSER_LOCALE, stubbedPluginInstallOverlay } from './support.ts'

it('installs a reviewed plugin from SoleAPI and refuses every other source before pnpm runs', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-install-reviewed-'))
  onTestFinished(() => rm(scratch, { recursive: true, force: true }))
  const overlay = join(scratch, 'cordis.patch.yml')
  await writeFile(overlay, stubbedPluginInstallOverlay({ 'reviewed-package': '2.0.0' }))
  let scaffold: WebScaffold | undefined
  try {
    scaffold = await launchWebScaffold({ profile: { packages: [] }, extraOverlayPath: overlay })
    const browser = await chromium.launch()
    try {
      const profile = join(scaffold.harnessHome, 'profiles', 'scaffold')
      // Node stands in for pnpm: every run records its arguments; `view` answers the compatibility check and `add`
      // installs the package it is asked for.
      await writeFile(join(profile, 'view'), `
        require('node:fs').appendFileSync('.pnpm-runs', JSON.stringify([require('node:path').basename(process.argv[1]), ...process.argv.slice(2)]) + '\\n');
        console.log(JSON.stringify({ name: 'reviewed-package', version: '2.0.0' }));
      `)
      await writeFile(join(profile, 'add'), `
        const fs = require('node:fs');
        fs.appendFileSync('.pnpm-runs', JSON.stringify([require('node:path').basename(process.argv[1]), ...process.argv.slice(2)]) + '\\n');
        fs.mkdirSync('node_modules/reviewed-package', { recursive: true });
        fs.writeFileSync('node_modules/reviewed-package/package.json', JSON.stringify({ name: 'reviewed-package', version: '2.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }));
        fs.writeFileSync('node_modules/reviewed-package/cordis.patch.yml', '[]\\n');
        fs.writeFileSync('package.json', JSON.stringify({ ...JSON.parse(fs.readFileSync('package.json', 'utf8')), dependencies: { 'reviewed-package': '2.0.0' } }));
        console.log('Installed reviewed-package');
      `)
      const runs = async (): Promise<string[][]> => (await readFile(join(profile, '.pnpm-runs'), 'utf8').catch(() => ''))
        .split('\n').filter(Boolean).map(line => JSON.parse(line) as string[])
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      await page.waitForSelector('[class*="frame"]')
      if (await page.getByRole('dialog', { name: '设置' }).count() > 0) await page.keyboard.press('Escape')
      await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '已安装插件', exact: true }).click()
      const panel = page.locator('[data-plugin-panel]')
      await panel.getByRole('button', { name: '添加插件', exact: true }).click()
      const dialog = page.getByRole('dialog')
      const packageName = dialog.getByRole('textbox', { name: '插件包名', exact: true })

      // A Git address and a name SoleAPI did not review are refused in the dialog; pnpm never runs.
      await packageName.fill('git+https://github.com/alice/dsh-plugin.git')
      await dialog.getByRole('button', { name: '安装', exact: true }).click()
      await expect.poll(() => packageName.getAttribute('aria-invalid')).toBe('true')
      await packageName.fill('left-pad')
      await dialog.getByRole('button', { name: '安装', exact: true }).click()
      await dialog.getByText(/^只能安装 SoleAPI 插件市场审核过的插件/).waitFor({ timeout: 20_000 })
      const refused = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(fileURLToPath(new URL('./expected/plugin-install-reviewed/refused.expected.md', import.meta.url)), refused, webSnapshotMode())
      expect(await runs()).toEqual([])

      // A reviewed name installs the exact version SoleAPI offers, from SoleAPI, exempt from the release age only itself.
      await packageName.fill('reviewed-package')
      await dialog.getByRole('button', { name: '安装', exact: true }).click()
      await dialog.getByRole('button', { name: '立即启用', exact: true }).waitFor({ timeout: 20_000 })
      expect((await runs()).find(argv => argv[0] === 'add')).toEqual([
        'add', 'reviewed-package@2.0.0', '--save-exact', '--registry=https://soleapi.com/api/public/plugins/npm/',
        '--config.minimumReleaseAgeExclude=reviewed-package',
      ])
      expect(JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))).toMatchObject({ dependencies: { 'reviewed-package': '2.0.0' } })
      const installed = (await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd))
        .split(process.execPath).join('{{node}}')
        .split(scaffold.harnessHome).join('{{harnessHome}}')
        .replace(/operation-[A-Za-z0-9]+/g, 'operation-{{suffix}}')
      await compareOrRefreshGolden(fileURLToPath(new URL('./expected/plugin-install-reviewed/installed.expected.md', import.meta.url)), installed, webSnapshotMode())
      expect(tripwire.pageErrors).toEqual([])
    } finally { await browser.close() }
  } finally {
    await scaffold?.close()
  }
}, 120_000)
