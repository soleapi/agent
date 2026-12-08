/**
 * Library layout in a real browser: the open artifact's header stays one row from 360px to 900px wide, and a page
 * miniature fills its thumbnail from the top with no empty band.
 */
import { JSDOM } from 'jsdom'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import buttonCss from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.module.css'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { DetailHeader } from '../src/client/DetailHeader.tsx'
import { en } from '../src/client/locales.ts'
import { thumbnailFill } from '../src/client/thumbnail.ts'
import libraryCss from '../src/client/LibraryPage.module.css'

let browser: Browser
let styles = ''

/** A CSS module's source with its class selectors renamed to the class names the components render. */
async function moduleStyles(url: URL, classes: Readonly<Record<string, string>>): Promise<string> {
  const text = await readFile(fileURLToPath(url), 'utf8')
  return text.replace(/\.([A-Za-z_][\w-]*)/gu, (match, name: string) => classes[name] === undefined ? match : `.${classes[name]}`)
}

beforeAll(async () => {
  // The menu reads the focused element while it renders, which Node lacks.
  globalThis.document = new JSDOM().window.document
  styles = (await Promise.all([
    moduleStyles(new URL('../../ui-primitives/src/client/Button.module.css', import.meta.url), buttonCss),
    moduleStyles(new URL('../src/client/LibraryPage.module.css', import.meta.url), libraryCss),
  ])).join('\n')
  browser = await chromium.launch()
})

afterAll(async () => { await browser.close() })

const TITLE = 'Quarterly revenue dashboard with regional breakdown and forecast'

/** Show the header of an artifact opened from the library in a page of the given width. */
async function header(width: number): Promise<Page> {
  const markup = renderToStaticMarkup(createElement(DetailHeader, {
    artifact: { title: TITLE, pinned: false }, t: makeTranslate(en), onBack: () => {}, onContinue: () => {}, onPin: () => {},
    onDelete: () => {}, onOpenConversation: () => {},
  }))
  const page = await browser.newPage({ viewport: { width, height: 400 } })
  await page.setContent(`<!doctype html><style>body{margin:0;font:14px system-ui}${styles}</style>`
    + `<div class="${libraryCss.detailPage}" style="height:400px">${markup}</div>`)
  return page
}

it.each([360, 560, 900])('keeps the open artifact\'s header on one row at %ipx', async (width) => {
  const page = await header(width)
  const layout = await page.evaluate(() => {
    const row = document.querySelector('header')!
    const box = row.getBoundingClientRect()
    const title = row.querySelector('h1')!
    const continueButton = [...row.querySelectorAll('button')].find(button => button.textContent !== '')!
    const label = continueButton.querySelector('span:last-child')!.getBoundingClientRect()
    return {
      height: box.height,
      right: box.right,
      controls: [...row.children].map((child) => {
        const rect = child.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom, right: rect.right, height: rect.height }
      }),
      titleCut: title.scrollWidth > title.clientWidth,
      titleWidth: title.clientWidth,
      continueWidth: continueButton.getBoundingClientRect().width,
      labelShown: label.width > 1,
      continueName: continueButton.textContent,
      backName: row.querySelector('button')!.getAttribute('aria-label'),
    }
  })
  await page.close()
  // One row: every control sits within the 28px control height, side by side, inside the header.
  expect(layout.height).toBeLessThanOrEqual(50)
  for (const control of layout.controls) {
    expect(control.height).toBeLessThanOrEqual(28)
    expect(control.right).toBeLessThanOrEqual(layout.right)
  }
  expect(new Set(layout.controls.map(control => Math.round(control.top + control.height / 2))).size).toBe(1)
  expect(layout.backName).toBe(en.back)
  expect(layout.continueName).toBe(en.continueChat)
  // The long title is cut with an ellipsis where the row is too narrow for it, and only the title gives way.
  expect(layout.titleCut).toBe(width < 900)
  expect(layout.titleWidth).toBeGreaterThan(width < 480 ? 150 : 200)
  // Below 480px the continue button keeps only its icon; its label stays its accessible name.
  expect(layout.labelShown).toBe(width >= 480)
  if (width < 480) expect(layout.continueWidth).toBe(28)
  else expect(layout.continueWidth).toBeGreaterThan(100)
}, 30_000)

it.each([[1280, 800], [390, 844], [1600, 300]])('fills a thumbnail with a %ix%i board from its top edge', async (boardWidth, boardHeight) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  await page.setContent(`<!doctype html><style>body{margin:0}${styles}</style><div style="width:301px;padding:20px">`
    + `<div class="${libraryCss.thumb}"><div class="${libraryCss.thumbFrame}" data-loaded style="width:${String(boardWidth)}px;height:${String(boardHeight)}px;background:#08f"></div></div></div>`)
  const size = await page.evaluate(() => {
    const thumb = document.querySelector('div > div')!
    return { width: thumb.clientWidth, height: thumb.clientHeight }
  })
  expect(size.height).toBeCloseTo(size.width * 10 / 16, 0)
  const { scale, left } = thumbnailFill({ width: boardWidth, height: boardHeight }, size)
  const rects = await page.evaluate((transform) => {
    const thumb = document.querySelector('div > div')!
    const frame = thumb.firstElementChild as HTMLElement
    frame.style.transform = transform
    const outer = thumb.getBoundingClientRect()
    const inner = frame.getBoundingClientRect()
    const edges = ({ top, left, right, bottom }: DOMRect) => ({ top, left, right, bottom })
    return { outer: edges(outer), inner: edges(inner) }
  }, `translateX(${String(left)}px) scale(${String(scale)})`)
  await page.close()
  // The thumbnail's border is the only inset; the board covers the rest and starts at its top edge.
  expect(rects.inner.top).toBeCloseTo(rects.outer.top, 0)
  expect(rects.inner.left).toBeLessThanOrEqual(rects.outer.left + 0.5)
  expect(rects.inner.right).toBeGreaterThanOrEqual(rects.outer.right - 0.5)
  expect(rects.inner.bottom).toBeGreaterThanOrEqual(rects.outer.bottom - 1.5)
  if (boardHeight * scale > size.height + 1) expect(rects.inner.left).toBeCloseTo(rects.outer.left, 0)
}, 30_000)
