/** Whole-page boards grow to their page's height, except pages whose height follows the frame's. */
import { expect, it } from 'vitest'
import { ABSENT_PAGE_HEIGHT_LIMIT, followPage, initialPageHeight, type PageHeight } from '../src/client/page-height.ts'

const BASE = 800
const LIMIT = 20_000

/**
 * Run the report loop between a page and its board until the board stops changing: the page measures its content at
 * the board's displayed height, and the board follows the report.
 * @param content - the page's content height at a viewport height; the reported scroll height is never below the
 *   viewport, as in a browser.
 * @param limit - the board height limit.
 * @returns the final state and how many reports changed it.
 */
function settle(content: (viewport: number) => number, limit = LIMIT): { state: PageHeight; changes: number } {
  let state = initialPageHeight(BASE)
  for (let changes = 0; changes < 10; changes += 1) {
    const viewport = state.shown
    const next = followPage(state, { height: Math.max(viewport, content(viewport)), viewport }, BASE, limit)
    if (next === state) return { state, changes }
    state = next
  }
  throw new Error('the board kept changing')
}

it('grows a normal flowing page to its content height', () => {
  expect(settle(() => 2400)).toEqual({ state: { phase: 'settled', shown: 2400, content: 2400 }, changes: 2 })
})

it('keeps a body with min-height: 100vh stable, short or long', () => {
  expect(settle(viewport => viewport)).toEqual({ state: { phase: 'settled', shown: BASE, content: BASE }, changes: 0 })
  expect(settle(viewport => Math.max(viewport, 2000))).toEqual({ state: { phase: 'settled', shown: 2000, content: 2000 }, changes: 2 })
  // A first child's 16px margin collapses through the body, so the page is always 16px taller than the viewport.
  expect(settle(viewport => viewport + 16)).toEqual({ state: { phase: 'fixed', shown: BASE }, changes: 2 })
  // With 2400px of content the margin is a constant: the board grows to the page and the margin scrolls inside.
  expect(settle(viewport => Math.max(viewport, 2400) + 16)).toEqual({ state: { phase: 'settled', shown: 2433, content: 2449 }, changes: 3 })
})

it('keeps a page of several height: 100vh sections at its set height instead of growing without end', () => {
  expect(settle(viewport => viewport * 3)).toEqual({ state: { phase: 'fixed', shown: BASE }, changes: 2 })
  // A header above one full-viewport section follows the frame height the same way.
  expect(settle(viewport => 64 + viewport)).toEqual({ state: { phase: 'fixed', shown: BASE }, changes: 2 })
})

it('keeps a one-screen app with html, body { height: 100% } at its set height', () => {
  expect(settle(viewport => viewport)).toEqual({ state: { phase: 'settled', shown: BASE, content: BASE }, changes: 0 })
})

it('grows a page with a short viewport-sized part to where its content meets the frame', () => {
  // A 40vh hero above 2000px of content meets the frame at 2000 / 0.6.
  expect(settle(viewport => 0.4 * viewport + 2000)).toEqual({ state: { phase: 'settled', shown: 3334, content: 3334 }, changes: 3 })
})

it('stops at the limit and lets a longer page scroll inside the board', () => {
  expect(settle(() => 50_000)).toEqual({ state: { phase: 'settled', shown: LIMIT, content: 50_000 }, changes: 2 })
  expect(settle(viewport => 0.4 * viewport + 19_000)).toEqual({ state: { phase: 'settled', shown: LIMIT, content: 27_000 }, changes: 3 })
  // A page that follows the frame height is still recognised at the limit.
  expect(settle(viewport => viewport * 30)).toEqual({ state: { phase: 'fixed', shown: BASE }, changes: 2 })
  // A limit below the set height never shrinks the board.
  expect(settle(() => 5000, 500)).toEqual({ state: { phase: 'settled', shown: BASE, content: 5000 }, changes: 1 })
})

it('ignores reports measured at another viewport height and grows again when settled content grows', () => {
  const probing = followPage(initialPageHeight(BASE), { height: 1200, viewport: 800 }, BASE, LIMIT)
  expect(probing).toEqual({ phase: 'probing', shown: 1200, from: BASE, before: 1200 })
  // Measured before the frame took its new height.
  expect(followPage(probing, { height: 1500, viewport: 800 }, BASE, LIMIT)).toBe(probing)
  const settled = followPage(probing, { height: 1200.4, viewport: 1200 }, BASE, LIMIT)
  expect(settled).toEqual({ phase: 'settled', shown: 1200, content: 1200.4 })
  expect(followPage(settled, { height: 1200, viewport: 1200 }, BASE, LIMIT)).toBe(settled)
  expect(followPage(settled, { height: 1700.5, viewport: 1200 }, BASE, LIMIT)).toEqual({ phase: 'probing', shown: 1701, from: 1200, before: 1700.5 })
  const fixed: PageHeight = { phase: 'fixed', shown: BASE }
  expect(followPage(fixed, { height: 5000, viewport: BASE }, BASE, LIMIT)).toBe(fixed)
})

it('uses the Config default while the Host sends no limit', () => {
  expect(ABSENT_PAGE_HEIGHT_LIMIT).toBe(20_000)
})
