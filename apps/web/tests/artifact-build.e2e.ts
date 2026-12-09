/**
 * The artifact build animation through the real Web composition, with the artifacts plugins added and a scripted model
 * stream: a streaming creation opens its canvas beside the conversation at once, its boards stay covered while the call
 * is written, named cursors of distinct colours then draw them while the tool card shows the team, the published
 * boards replace the drafts without a blank frame,
 * a JSX page and an edit replay after publication (the edit only its changed units), a pan stops the camera until
 * Follow resumes it, Skip animation ends the drawing at once, turning the animation off plays none, and a reopened
 * artifact never animates.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser, CDPSession, Frame, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { ReplayEntry } from '@deepseek-ai/dsh-llm-replay'
import { launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

const ARTIFACTS = new URL('../../../packages/skill/artifacts/', import.meta.url)
/** The id the creation's result names, which the edit echoes back. */
const CREATED = '{{fromRequest:(art_[a-z0-9]+_[a-f0-9]{8})}}'

/** A landing page of about 150 build units: a header, a hero, 24 feature cards, a pricing table, and a footer. */
const CARDS = Array.from({ length: 24 }, (_, index) => `<div class="card"><h3>Feature ${String(index + 1)}</h3><p>Orbit keeps feature ${String(index + 1)} fast, observable, and easy to roll back.</p><button>Learn more</button></div>`).join('')
const ROWS = Array.from({ length: 8 }, (_, index) => `<tr><td>Plan ${String(index + 1)}</td><td>${String((index + 1) * 9)} USD</td><td>${String((index + 1) * 5)} seats</td></tr>`).join('')
const BODY = '<header><strong>Orbit</strong><nav><a href="#product">Product</a> <a href="#pricing">Pricing</a> <a href="#docs">Docs</a></nav></header>'
  + '<section class="hero"><h1>Ship faster with Orbit</h1><p>Deploy previews, feature flags, and rollbacks in one place.</p><button>Get started</button></section>'
  + `<section class="grid">${CARDS}</section>`
  + `<section><h2>Pricing</h2><table><tr><th>Plan</th><th>Price</th><th>Seats</th></tr>${ROWS}</table></section>`
  + '<footer><p>Made with Orbit.</p></footer>'
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>Orbit</title><style>'
  + 'body{margin:0;font:16px/1.5 system-ui;color:#111}header{display:flex;justify-content:space-between;padding:16px 32px;background:#f4f4f5}'
  + 'section{padding:32px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}'
  + '.card{border:1px solid #ddd;border-radius:8px;padding:16px;background:#fafafa}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:6px}'
  + `</style></head><body>${BODY}</body></html>`
const LANDING = JSON.stringify({
  title: 'Orbit landing',
  files: [{ path: 'index.html', content: PAGE }],
  boards: [
    { id: 'desktop', name: 'Desktop', kind: 'html', entry: 'index.html', width: 1280, height: 800 },
    { id: 'phone', name: 'Phone', kind: 'html', entry: 'index.html', width: 390, height: 844 },
  ],
})
const EDIT = JSON.stringify({ id: CREATED, base_version: 1, edits: [{ path: 'index.html', old_text: 'Ship faster with Orbit', new_text: 'Ship safer with Orbit' }] })
const COUNTER = JSON.stringify({
  title: 'Counter',
  files: [
    { path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="App.jsx"></script></body></html>' },
    { path: 'App.jsx', content: "import { useState } from 'react'\nimport { createRoot } from 'react-dom/client'\nfunction App() {\n  const [count, setCount] = useState(0)\n  return <main style={{ padding: 32 }}><h1>Counter</h1><p>Press the button to count.</p><button onClick={() => setCount(count + 1)}>Clicked {count} times</button></main>\n}\ncreateRoot(document.getElementById('root')).render(<App />)\n" },
  ],
})
const SMALL = (title: string) => JSON.stringify({
  title,
  files: [{ path: 'index.html', content: `<!doctype html><html><body style="margin:0;font:16px system-ui">${CARDS}</body></html>` }],
})

/** One streamed tool call, its arguments split into deltas of `size` characters. */
function call(id: string, name: string, args: string, size = 32): ReplayEntry {
  const callId = brandString<ToolCallId>(id)
  // The placeholder resolves within one delta, so it is never split.
  const pieces = args.includes('{{') ? [args] : Array.from({ length: Math.ceil(args.length / size) }, (_, index) => args.slice(index * size, (index + 1) * size))
  return { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    ...pieces.map(piece => ({ type: 'tool-call-delta' as const, index: 0, id: callId, name, argumentsDelta: piece })),
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: args } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ] }
}

function say(text: string): ReplayEntry {
  return { kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] }
}

const script: ReplayEntry[] = [
  call('load-skill', 'skill', JSON.stringify({ name: 'artifacts' })),
  call('create-landing', 'artifact_create', LANDING),
  say('The landing page is ready.'),
  call('edit-landing', 'artifact_edit', EDIT),
  say('The headline is updated.'),
  call('create-counter', 'artifact_create', COUNTER),
  say('The counter is ready.'),
  call('create-followed', 'artifact_create', SMALL('Features')),
  say('The features page is ready.'),
  call('create-still', 'artifact_create', SMALL('Still features')),
  say('The still page is ready.'),
]

/** What the page records on every display frame while a build runs. */
interface Sample {
  readonly time: number
  /** Per board section of the newest canvas: its draft and published frames. */
  readonly boards: Readonly<Record<string, { readonly drafts: number; readonly published: number }>>
  readonly cursors: readonly { readonly label: string; readonly color: string }[]
  readonly avatars: number
  /** Covered draft layers on screen, whose call is still being written. */
  readonly held: number
  /** Team progress rows in tool cards. */
  readonly workers: number
  readonly units: readonly string[]
  readonly transform: string
}

describe.skipIf(webSnapshotMode() === 'record')('web e2e: artifact build animation', () => {
  let directory: string | undefined
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  let page: Page
  let cdp: CDPSession

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'dsh-artifact-build-'))
    const replayOverride = join(directory, 'replay.override.json')
    await writeFile(replayOverride, JSON.stringify(script))
    scaffold = await launchWebScaffold({
      replayFixture: join(directory, 'override-only.jsonl'), replayOverride, paceMs: 25,
      extraOverlayPath: fileURLToPath(new URL('cordis.patch.yml', ARTIFACTS)),
      extraInstallAnchors: [fileURLToPath(new URL('package.json', ARTIFACTS))],
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    watchConsole(page)
    cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
  }, 180_000)

  afterAll(async () => {
    const failures: unknown[] = []
    await browser?.close().catch((error: unknown) => failures.push(error))
    await scaffold?.close().catch((error: unknown) => failures.push(error))
    if (directory !== undefined) await rm(directory, { recursive: true, force: true }).catch((error: unknown) => failures.push(error))
    if (failures.length > 0) throw new AggregateError(failures, 'artifact build cleanup failed')
  })

  /** Send a message and record a sample on every display frame until the turn settles. */
  async function turn(message: string, during?: () => Promise<void>): Promise<Sample[]> {
    await page.evaluate(() => {
      const target = window as { __samples?: unknown[]; __sampling?: boolean }
      target.__samples = []
      target.__sampling = true
      const sample = (): void => {
        if (target.__sampling !== true) return
        const view = [...document.querySelectorAll('section[data-board]')].at(-1)?.parentElement
        const boards: Record<string, { drafts: number; published: number }> = {}
        for (const section of document.querySelectorAll<HTMLElement>('section[data-board]')) {
          boards[section.dataset.board!] = {
            drafts: section.querySelectorAll('iframe[data-draft]').length,
            published: section.querySelectorAll('iframe[data-artifact-board]:not([data-draft])').length,
          }
        }
        target.__samples!.push({
          time: performance.now(),
          boards,
          cursors: [...document.querySelectorAll('[data-build-cursor]')].map(cursor => ({
            label: cursor.textContent ?? '', color: cursor.querySelector('path')?.getAttribute('fill') ?? '',
          })),
          avatars: document.querySelectorAll('[data-build-avatars] > span').length,
          held: document.querySelectorAll('[data-held]:not([data-waiting])').length,
          workers: document.querySelectorAll('[data-build-progress] [data-role]').length,
          units: [...document.querySelectorAll('[data-build-unit]')].map(box => box.getAttribute('data-build-unit') ?? ''),
          transform: view?.style.transform ?? '',
        })
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    const settled = scaffold!.whenTurnSettled(120_000)
    const input = page.locator('[data-composer-input]').first()
    await input.fill(message)
    await input.press('Enter')
    await during?.()
    await settled
    // The animation keeps its pace after the call completes, and ends once every board is drawn.
    await expect.poll(async () => await page.locator('[data-build-overlay]').count(), { timeout: 120_000 }).toBe(0)
    await page.waitForTimeout(400)
    return await page.evaluate(() => {
      const target = window as { __samples?: Sample[]; __sampling?: boolean }
      target.__sampling = false
      return target.__samples ?? []
    })
  }

  /** The published frame of a board on the newest canvas. */
  async function published(board: string): Promise<Frame> {
    const element = page.locator(`section[data-board="${board}"] iframe[data-artifact-board]:not([data-draft])`).last()
    return (await (await element.elementHandle())!.contentFrame())!
  }

  it('opens the canvas as a creation streams, draws with named cursors, and hands over to the published boards', async () => {
    try {
      const before = await cdp.send('Performance.getMetrics')
      const started = Date.now()
      const samples = await turn('Make a landing page for Orbit.')
      const after = await cdp.send('Performance.getMetrics')
      const seconds = (Date.now() - started) / 1000
      const metric = (metrics: typeof before, name: string): number => metrics.metrics.find(item => item.name === name)?.value ?? 0
      // The canvas opened while the call streamed: draft frames showed before any published frame.
      const firstDraft = samples.findIndex(sample => Object.values(sample.boards).some(board => board.drafts > 0))
      const firstPublished = samples.findIndex(sample => Object.values(sample.boards).some(board => board.published > 0))
      expect(firstDraft).toBeGreaterThanOrEqual(0)
      expect(firstPublished).toBeGreaterThan(firstDraft)
      // The boards stayed covered while the call was written, and the cursors drew its page's units only after that.
      const firstHeld = samples.findIndex(sample => sample.held > 0)
      expect(firstHeld).toBeGreaterThanOrEqual(0)
      expect(samples.findIndex(sample => sample.units.some(unit => unit !== '#board'))).toBeGreaterThan(firstHeld)
      // Named cursors of distinct colours drew, and avatars showed beside the board names.
      const cursors = new Map(samples.flatMap(sample => sample.cursors.map(cursor => [cursor.label, cursor.color] as const)))
      expect([...cursors.keys()].some(label => /^(Desktop|Phone|Orbit landing) · (Layout|Copy|Visual|Data)$/u.test(label))).toBe(true)
      expect(new Set(cursors.values()).size).toBeGreaterThanOrEqual(2)
      const together = samples.find(sample => new Set(sample.cursors.map(cursor => cursor.color)).size >= 2)
      expect(together).toBeDefined()
      expect(samples.some(sample => sample.avatars > 0)).toBe(true)
      expect(new Set(samples.flatMap(sample => sample.units)).size).toBeGreaterThan(20)
      // No board was ever blank after its draft appeared: a draft or the published frame showed on every frame.
      for (const board of ['desktop', 'phone']) {
        const seen = samples.filter(sample => sample.boards[board] !== undefined)
        const shown = seen.slice(seen.findIndex(sample => sample.boards[board]!.drafts > 0))
        expect(shown.length).toBeGreaterThan(0)
        expect(shown.every(sample => sample.boards[board]!.drafts + sample.boards[board]!.published > 0)).toBe(true)
        // The published frame was under the draft before the draft left.
        const left = shown.findIndex(sample => sample.boards[board]!.drafts === 0)
        expect(left).toBeGreaterThan(0)
        expect(shown[left - 1]!.boards[board]!.published).toBe(1)
      }
      // The final DOM is the published page, with every unit shown.
      for (const board of ['desktop', 'phone']) {
        const frame = await published(board)
        const body = await frame.evaluate(() => document.body.innerHTML)
        const expected = await frame.evaluate(html => new DOMParser().parseFromString(html, 'text/html').body.innerHTML, PAGE)
        expect(body).toBe(expected)
        expect(await frame.evaluate(() => document.querySelectorAll('[data-dsh-unit]').length)).toBe(0)
      }
      const units = await (await published('desktop')).evaluate(() => document.body.querySelectorAll('*').length)
      const frames = samples.filter(sample => sample.cursors.length > 0)
      const span = frames.length > 1 ? (frames.at(-1)!.time - frames[0]!.time) / 1000 : 0
      const intervals = frames.slice(1).map((sample, index) => sample.time - frames[index]!.time).sort((a, b) => a - b)
      // The animation's cost goes beside the failure shots, for the change's evidence.
      await mkdir(fileURLToPath(new URL('../../../.artifacts/', import.meta.url)), { recursive: true })
      await writeFile(fileURLToPath(new URL('../../../.artifacts/artifact-build-metrics.json', import.meta.url)), JSON.stringify({
        elements: units, animatedSeconds: span, fps: span > 0 ? (frames.length - 1) / span : 0,
        p95FrameMs: intervals[Math.floor(intervals.length * 0.95)] ?? 0,
        mainThreadBusy: (metric(after, 'TaskDuration') - metric(before, 'TaskDuration')) / seconds,
        scriptSecondsPerSecond: (metric(after, 'ScriptDuration') - metric(before, 'ScriptDuration')) / seconds,
      }, null, 2))
      // The card showed the team while the animation played, and hides it once the animation ended.
      expect(samples.some(sample => sample.workers >= 2)).toBe(true)
      expect(await page.locator('[data-build-progress]').count()).toBe(0)
    } catch (error) {
      await saveFailureShot(page, 'artifact-build-create')
      throw error
    }
  }, 180_000)

  it('replays only the units an edit changed', async () => {
    try {
      const before = await (await published('desktop')).evaluate(() => document.querySelector('h1')?.textContent)
      expect(before).toBe('Ship faster with Orbit')
      const samples = await turn('Make the headline about safety.')
      const drawn = new Set(samples.flatMap(sample => sample.units))
      expect(drawn.size).toBeGreaterThan(0)
      expect(drawn.size).toBeLessThanOrEqual(4)
      expect(await (await published('desktop')).evaluate(() => document.querySelector('h1')?.textContent)).toBe('Ship safer with Orbit')
    } catch (error) {
      await saveFailureShot(page, 'artifact-build-edit')
      throw error
    }
  }, 180_000)

  it('replays a page that React builds once it is published', async () => {
    try {
      const samples = await turn('Make a React counter.')
      const replayed = samples.filter(sample =>
        sample.cursors.length > 0 && Object.values(sample.boards).some(board => board.published > 0))
      expect(replayed.length).toBeGreaterThan(0)
      const frame = await published('main')
      expect(await frame.evaluate(() => document.querySelector('h1')?.textContent)).toBe('Counter')
      expect(await frame.evaluate(() => document.querySelectorAll('[data-dsh-unit="hidden"]').length)).toBe(0)
    } catch (error) {
      await saveFailureShot(page, 'artifact-build-jsx')
      throw error
    }
  }, 180_000)

  it('stops following on a pan until Follow resumes it, and skips the rest of the drawing', async () => {
    try {
      let held: string | undefined
      let frozen = false
      let skipped = false
      await turn('Make a features page.', async () => {
        await page.locator('[data-build-cursor]').first().waitFor({ timeout: 30_000 })
        const canvas = page.locator('[data-build-overlay]').locator('xpath=ancestor::*[@role="tabpanel"][1]')
        const box = (await canvas.boundingBox())!
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.wheel(0, 120)
        await page.waitForTimeout(100)
        held = await transform(page)
        await page.waitForTimeout(500)
        frozen = await transform(page) === held
        const follow = page.getByRole('button', { name: 'Follow', exact: true })
        if (await follow.count() > 0) await follow.click()
        await page.getByRole('button', { name: 'Skip animation', exact: true }).click()
        await expect.poll(async () => await page.locator('[data-build-overlay]').count(), { timeout: 2000 }).toBe(0)
        skipped = true
      })
      expect(held).toBeDefined()
      expect(frozen).toBe(true)
      expect(skipped).toBe(true)
    } catch (error) {
      await saveFailureShot(page, 'artifact-build-follow')
      throw error
    }
  }, 180_000)

  it('plays nothing with the animation off, and nothing when an artifact is reopened', async () => {
    try {
      // Turn the animation off from the canvas menu.
      const canvas = page.locator('section[data-board]').last().locator('xpath=ancestor::*[@role="tabpanel"][1]')
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + 8, box.y + box.height - 60, { button: 'right' })
      const toggle = page.getByRole('menuitemcheckbox', { name: 'Build animation' }).or(page.getByRole('menuitem', { name: 'Build animation' }))
      await toggle.click()
      const still = await turn('Make a still features page.')
      expect(still.some(sample => sample.cursors.length > 0)).toBe(false)
      // A reload forgets every live call: reopening an artifact shows it without drafts or cursors.
      await page.reload({ waitUntil: 'load' })
      await page.getByRole('button', { name: 'Artifacts', exact: true }).click({ timeout: 30_000 })
      // Library cards show their pages as they are, with no build in their frames.
      await page.getByText('Orbit landing', { exact: true }).first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      expect(await page.locator('[data-build-overlay], [data-build-cursor], iframe[data-draft]').count()).toBe(0)
      const thumbnails = page.frames().filter(frame => frame !== page.mainFrame())
      expect(thumbnails.length).toBeGreaterThan(0)
      for (const frame of thumbnails) expect(await frame.evaluate(() => document.querySelectorAll('[data-dsh-unit]').length)).toBe(0)
      await page.getByText('Orbit landing', { exact: true }).first().click({ timeout: 30_000 })
      await page.locator('section[data-board="desktop"] iframe[data-artifact-board]').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(1500)
      expect(await page.locator('[data-build-overlay], [data-build-cursor], iframe[data-draft]').count()).toBe(0)
    } catch (error) {
      await saveFailureShot(page, 'artifact-build-off')
      throw error
    }
  }, 180_000)
})

/** The newest canvas plane's transform. */
async function transform(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const plane = [...document.querySelectorAll('section[data-board]')].at(-1)?.parentElement
    return plane?.style.transform ?? ''
  })
}
