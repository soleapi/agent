import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillBadge from '@deepseek-ai/dsh-skill-badge'

describe('dsh-skill-badge', () => {
  it('registers and disposes the bundled badge skill', async () => {
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const fiber = await ctx.plugin(SkillBadge)
    const resourcePath = fileURLToPath(new URL('../assets/', import.meta.url))

    expect(await ctx.skills.list()).toEqual([{
      name: 'soleapi-badge',
      description: 'Add the official “powered by SoleAPI” badge to documents, pull requests, merge requests, and other content produced with SoleAPI Agent. Use whenever creating a pull request or merge request. Also use when the user asks for a SoleAPI badge, powered-by-SoleAPI attribution, or a reusable SoleAPI badge asset or snippet.',
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'soleapi-badge',
      source: 'bundled',
      resourceBase: { kind: 'directory', path: resourcePath },
    }])
    const loaded = await ctx.skills.get('soleapi-badge')
    expect(loaded?.content).toContain('Keep the badge 20 pixels high')
    expect(loaded?.resourceBase).toEqual({ kind: 'directory', path: resourcePath })

    await fiber.dispose()
    expect(await ctx.skills.list()).toEqual([])
  })

  it('presents the component as SoleAPI with the bundle tag artwork in both locales', async () => {
    expect(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))).toMatchObject({
      icon: './icon.svg',
      exports: { './locale/*.json': './locale/*.json' },
    })
    for (const language of ['en', 'zh']) {
      expect(JSON.parse(await readFile(new URL(`../locale/${language}.json`, import.meta.url), 'utf8')))
        .toMatchObject({ meta: { title: 'SoleAPI' } })
    }
    expect(await readFile(new URL('../icon.svg', import.meta.url), 'utf8'))
      .toBe(await readFile(new URL('../../badge-skill-bundle/icon.svg', import.meta.url), 'utf8'))
  })

  it('ships the official 798×120 PNG unchanged', async () => {
    const image = await readFile(new URL('../assets/soleapi-badge.png', import.meta.url))
    expect(image.readUInt32BE(16)).toBe(798)
    expect(image.readUInt32BE(20)).toBe(120)
    expect(createHash('sha256').update(image).digest('hex')).toBe(
      'cc0d1350aa993b9a1c30342cf144e3080e5473bf321f453f53d7f3e39b38671f',
    )
  })
})
