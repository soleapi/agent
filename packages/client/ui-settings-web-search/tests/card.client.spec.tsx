// @vitest-environment jsdom
/** The web search and fetch page as the Plugins page renders it: a fixed list naming who runs each capability. */

import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSearchCard, type WebSearchCardProps } from '../src/client/WebSearchCard.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: keyof typeof en) => en[key]) as WebSearchCardProps['t']

function renderPage(view: 'page' | 'summary' = 'page') {
  render(<WebSearchCard {...{ view, t } as WebSearchCardProps} />)
}

/** The capability row a screen reader reaches by its name. */
const row = (name: string) => within(screen.getByRole('listitem', { name }))

describe('WebSearchCard', () => {
  it('renders its one-liner alone in the summary view', () => {
    renderPage('summary')
    expect(document.body.textContent).toBe(en.description)
  })

  it('lists web search on SoleAPI, then web fetch on this computer, each with its explanation', () => {
    renderPage()
    expect(screen.getAllByRole('listitem').map(item => item.getAttribute('aria-labelledby'))).toEqual([
      'plugin-config-web-search-name', 'plugin-config-web-fetch-name',
    ])
    expect(row(en.searchName).getByText(en.searchProvider)).toBeTruthy()
    expect(row(en.searchName).getByText(en.searchDetail).tagName).toBe('P')
    expect(row(en.fetchName).getByText(en.fetchProvider)).toBeTruthy()
    expect(row(en.fetchName).getByText(en.fetchDetail).tagName).toBe('P')
  })

  it('offers no control: nothing to choose, save, or retry', () => {
    renderPage()
    expect(screen.queryAllByRole('button')).toEqual([])
    expect(screen.queryAllByRole('combobox')).toEqual([])
    expect(screen.queryAllByRole('textbox')).toEqual([])
  })

  it('hides the row glyphs from assistive technology', () => {
    renderPage()
    for (const item of screen.getAllByRole('listitem')) {
      expect(item.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
      expect(item.firstElementChild?.querySelector('svg')).toBeTruthy()
    }
  })

  it('names the shipped providers in the page copy', () => {
    expect([en.title, en.searchName, en.searchProvider, en.fetchName, en.fetchProvider])
      .toEqual(['Web search and fetch', 'Web search', 'SoleAPI', 'Web fetch', 'This computer'])
    expect([zh.title, zh.searchName, zh.searchProvider, zh.fetchName, zh.fetchProvider])
      .toEqual(['网页搜索与获取', '网页搜索', 'SoleAPI', '网页获取', '本机'])
  })

  it('names SoleAPI as the search provider and no DeepSeek provider in any language', () => {
    for (const dictionary of [en, zh, ja, es, fr, de, ru, pt]) {
      expect(dictionary.searchProvider).toBe('SoleAPI')
      expect(Object.values(dictionary).join('\n')).not.toMatch(/deepseek/i)
    }
  })
})
