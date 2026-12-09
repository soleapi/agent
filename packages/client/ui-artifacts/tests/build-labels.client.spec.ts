/** Build animation copy and settings: cursor labels and status lines in English and Chinese, and the Config values read now. */
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { describe, expect, it } from 'vitest'
import { cursorLabel, cursorName, roleName, statusText } from '../src/client/build/labels.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE, buildSettings, type BuildConfig } from '../src/client/build/settings.ts'
import { en, zh } from '../src/client/locales.ts'
import { Config } from '../src/index.ts'

const t = makeTranslate(en)
const tZh = makeTranslate(zh)

describe('labels', () => {
  it('names each cursor by its board and role, and numbers a role\'s helpers after its unnumbered lead', () => {
    expect(cursorLabel('Home', 'layout', 1, t)).toBe('Home · Layout')
    expect(['layout', 'copy', 'visual', 'data'].map(role => roleName(role as 'layout', t))).toEqual(['Layout', 'Copy', 'Visual', 'Data'])
    expect(['layout', 'copy', 'visual', 'data'].map(role => roleName(role as 'layout', tZh))).toEqual(['结构', '文案', '视觉', '数据'])
    expect(cursorLabel('首页', 'copy', 1, tZh)).toBe('首页 · 文案')
    expect(cursorLabel('桌面 1280', 'copy', 2, tZh)).toBe('桌面 1280 · 文案 2')
    expect(cursorLabel('Home', 'copy', 3, t)).toBe('Home · Copy 3')
    expect([1, 2].map(rank => cursorName('visual', rank, t))).toEqual(['Visual', 'Visual 2'])
  })

  it('describes what a cursor does', () => {
    expect(statusText({ state: 'waiting', count: 0 }, t)).toBe(en.buildWaiting)
    expect(statusText({ state: 'between', count: 3 }, t)).toBe(en.buildBetween)
    expect(statusText({ state: 'drawing', count: 1, kind: 'heading', section: 'Hero' }, t)).toBe('Drawing Hero · heading')
    expect(statusText({ state: 'drawing', count: 1, kind: 'row' }, t)).toBe(en.buildDrawingKind.replace('{kind}', 'table row'))
    expect(statusText({ state: 'done', count: 39 }, t)).toBe('Done · 39 elements')
    expect(statusText({ state: 'done', count: 1 }, t)).toBe(en.buildDoneOne)
  })
})

describe('settings', () => {
  it('reads each Config value, with the defaults while the Host sends none', () => {
    const absent: BuildConfig = Object.fromEntries([
      'buildUpdateInterval', 'buildUnitLimit', 'buildSpeed', 'buildCatchUpLimit', 'buildLagSeconds', 'buildFinishSeconds', 'buildCursorLimit',
      'buildSettleMs', 'buildHoldLimitMs', 'buildLinkWaitMs',
    ]
      .map(key => [key, { get: () => undefined }])) as Record<keyof BuildConfig, { get: () => undefined }>
    expect(buildSettings(absent)).toEqual(ABSENT_BUILD_SETTINGS)
    expect(buildSettings(Config({ buildSpeed: 2, buildSettleMs: 50 }))).toEqual({ ...ABSENT_BUILD_SETTINGS, speed: 2, settleMs: 50 })
    expect(buildSettings(Config({ buildFinishSeconds: 30, buildCursorLimit: 1 })))
      .toEqual({ ...ABSENT_BUILD_SETTINGS, finishSeconds: 30, cursorLimit: 1 })
    expect(buildSettings(Config({}))).toEqual(ABSENT_BUILD_SETTINGS)
  })

  it('gives eight distinct cursor colors', () => {
    expect(new Set(BUILD_PALETTE).size).toBe(8)
  })

  it.each([
    ['buildUpdateInterval', [16, 2000], [15, 20.5, 2001]],
    ['buildUnitLimit', [20, 2000], [19, 2001, 100.5]],
    ['buildSpeed', [0.25, 4], [0.2, 4.5]],
    ['buildCatchUpLimit', [1, 10], [0.5, 11]],
    ['buildLagSeconds', [0.5, 600], [0.4, 601]],
    ['buildFinishSeconds', [1, 600], [0.9, 601]],
    ['buildCursorLimit', [1, 12], [0, 13, 2.5]],
    ['buildSettleMs', [50, 5000], [49, 5001, 60.5]],
    ['buildHoldLimitMs', [100, 10_000], [99, 10_001]],
    ['buildLinkWaitMs', [1000, 600_000], [999, 600_001]],
  ] as const)('validates %s', (key, accepted, rejected) => {
    for (const value of accepted) expect(Config({ [key]: value })[key].get()).toBe(value)
    for (const value of [...rejected, Number.NaN]) expect(() => Config({ [key]: value })).toThrow()
  })
})
