// @vitest-environment jsdom
/** The code panel keeps a usable file and drops stale comparisons and withdrawn saves. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ArtifactFileContent } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, expect, it, vi } from 'vitest'
import { CodePanel, versionDiff } from '../src/client/CodePanel.tsx'
import { en } from '../src/client/locales.ts'
import { t } from './view-fixture.client.ts'

afterEach(cleanup)

const history = [{ version: 1, author: { kind: 'user' }, createdAt: 1 }, { version: 2, author: { kind: 'user' }, createdAt: 1 }] as const
const files = (...paths: string[]) => paths.map(path => ({ path, text: `text of ${path}` })) as [ArtifactFileContent, ...ArtifactFileContent[]]

it('lists added, changed, and removed files in path order', () => {
  expect(versionDiff(new Map([['b', '1'], ['c', 'same'], ['d', 'x']]), new Map([['a', 'new'], ['b', '2'], ['c', 'same']]))).toEqual([
    { path: 'a', oldText: null, newText: 'new' },
    { path: 'b', oldText: '1', newText: '2' },
    { path: 'd', oldText: 'x', newText: '' },
  ])
})

it('falls back to the first file when the picked one leaves, and hides saving once it is withdrawn', () => {
  const save = vi.fn(async () => {})
  const view = render(<CodePanel version={2} files={files('a.html', 'b.css')} history={history} load={vi.fn()} save={save} t={t} />)
  fireEvent.change(screen.getByRole('combobox', { name: en.fileLabel }), { target: { value: 'b.css' } })
  view.rerender(<CodePanel version={2} files={files('a.html')} history={history} load={vi.fn()} save={save} t={t} />)
  expect(screen.getByText('text of a.html')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.edit }))
  view.rerender(<CodePanel version={2} files={files('a.html')} history={history} load={vi.fn()} t={t} />)
  expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Contents of a.html' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(screen.queryByRole('button', { name: en.edit })).toBeNull()
})

it('ignores a comparison that settles after the user moved on', async () => {
  let fail!: (error: Error) => void
  const load = vi.fn((version: number) => version === 1
    ? new Promise<ReadonlyMap<string, string>>((_resolve, reject) => { fail = reject })
    : Promise.resolve(new Map([['a.html', 'other']])))
  render(<CodePanel version={2} files={files('a.html')} history={[...history, { version: 3, author: { kind: 'user' }, createdAt: 1 }]} load={load} t={t} />)
  const compare = screen.getByRole('combobox', { name: en.compareLabel })
  fireEvent.change(compare, { target: { value: '1' } })
  fireEvent.change(compare, { target: { value: '3' } })
  fail(new Error('gone'))
  expect((await screen.findAllByText('a.html')).length).toBeGreaterThan(0)
  expect(screen.queryByText(en.compareFailed)).toBeNull()
})
