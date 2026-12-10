// @vitest-environment jsdom
/**
 * The user sees an artifact's latest state and its history as changes, never a version number: not in the header, the
 * history menu, the older-version notice, the footer, comments, the download name, or any copy. The tool card's own
 * test covers the card.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ArtifactView } from '../src/client/ArtifactView.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from '../src/client/locales.ts'
import { board, fakeData, ID, LIMIT, pickVersion, snapshot, t } from './view-fixture.client.ts'

vi.mock('@deepseek-ai/dsh-util-crypto', async original => ({ ...await original<object>(), randomUUID: () => 'nonce-fixed' }))

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:frame')
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

/** A version number as copy writes one: "v3", "V12", "version 3", or "Version 3". */
const VERSION_NUMBER = /\bv\d+\b|\bversion\s*\d/iu

/** Every text, accessible name, and tooltip label in the document, open menus included. */
function visibleStrings(): string[] {
  const labels = [...document.querySelectorAll('[aria-label], [title]')].flatMap(element =>
    [element.getAttribute('aria-label'), element.getAttribute('title')].filter(value => value !== null))
  return [document.body.textContent, ...labels]
}

it('keeps version numbers out of every locale\'s copy', () => {
  for (const locale of [en, zh, ja, es, fr, de, ru, pt]) {
    for (const [key, text] of Object.entries(locale)) {
      expect(text, key).not.toMatch(/\{version\}|\bv\{/u)
    }
  }
})

it('shows no version number in the header, history menu, older-version notice, footer, comments, or download name', async () => {
  const comment = { id: 'c_00000000', version: 3, board: 'main', text: 'Bigger', anchor: { x: 1, y: 1 }, resolved: false, createdAt: 1 }
  const versions = Object.fromEntries([1, 2, 3].map(version =>
    [version, snapshot(version, [board('main', 'markdown', 'a.md')], { 'a.md': `text ${String(version)}` }, version === 3 ? 'user' : 'agent')]))
  const { data } = fakeData(versions, [comment])
  render(<ArtifactView theme="light" pageHeightLimit={LIMIT} id={ID} head={3} openComments={1} data={data} t={t} />)
  expect(await screen.findByText('text 3')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Comments (1 open)' }))
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  expect(screen.getAllByRole('menuitem')).toHaveLength(3)
  for (const text of visibleStrings()) expect(text).not.toMatch(VERSION_NUMBER)
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  pickVersion(1)
  expect(await screen.findByText('text 1')).toBeTruthy()
  expect(screen.getByText(en.olderVersion)).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.code }))
  for (const text of visibleStrings()) expect(text).not.toMatch(VERSION_NUMBER)
  fireEvent.click(screen.getByRole('button', { name: en.more }))
  fireEvent.click(screen.getByRole('menuitem', { name: en.download }))
  await waitFor(() => { expect(data.download).toHaveBeenCalled() })
  expect(vi.mocked(data.download).mock.calls[0]![0]).not.toMatch(VERSION_NUMBER)
})
