// @vitest-environment jsdom
/** The artifact tool card follows the call from progress to a published version or a failure. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ArtifactToolCard, cardMeta, type ArtifactToolCardProps } from '../src/client/ArtifactToolCard.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

/** The card's inputs at one stage, with only the result fields the card reads. */
interface Stage {
  readonly phase: ArtifactToolCardProps['phase']
  readonly toolName?: string
  readonly block?: Pick<ToolResultNode, 'isError' | 'content'> & Partial<Pick<ToolResultNode, 'error' | 'meta'>>
}

function cardProps(stage: Stage, open: (id: string) => void): ArtifactToolCardProps {
  return { t: makeTranslate(en), open, toolName: 'artifact_create', ...stage } as Partial<ArtifactToolCardProps> as ArtifactToolCardProps
}

function show(stage: Stage, open = vi.fn()) {
  render(<ArtifactToolCard {...cardProps(stage, open)} />)
  return open
}

const META = { id: 'art_k1_0123abcd', version: 2, title: 'Todo', boards: [{ id: 'main', name: 'Todo', kind: 'html' }], files: [] }

it('reads recorded presentation metadata and rejects other forms', () => {
  expect(cardMeta(META)).toEqual({ id: META.id, version: 2, title: 'Todo', boards: META.boards })
  expect(cardMeta(null)).toBeUndefined()
  expect(cardMeta({ ...META, version: '2' })).toBeUndefined()
  expect(cardMeta({ ...META, boards: [null] })).toBeUndefined()
  expect(cardMeta({ ...META, boards: [{ id: 'a', name: 1, kind: 'html' }] })).toBeUndefined()
})

it('shows progress while creating or updating', () => {
  show({ phase: 'start' })
  expect(screen.getAllByText(en.cardCreating).length).toBeGreaterThan(0)
  cleanup()
  show({ phase: 'preparing', toolName: 'artifact_edit' })
  expect(screen.getAllByText(en.cardEditing).length).toBeGreaterThan(0)
})

it('opens a published artifact beside the conversation', () => {
  const open = show({ phase: 'result', block: { isError: false, content: [], meta: META } })
  expect(screen.getByText('Version 2')).toBeTruthy()
  fireEvent.click(screen.getByRole('button'))
  expect(open).toHaveBeenCalledWith('art_k1_0123abcd')
  cleanup()
  show({ phase: 'result', block: { isError: false, content: [], meta: { ...META, boards: [...META.boards, { id: 'b', name: 'B', kind: 'svg' }] } } })
  expect(screen.getByText('Version 2, 2 boards')).toBeTruthy()
})

it('shows why a call was not published', () => {
  show({ phase: 'result', block: { isError: true, error: { name: 'ToolError', code: 'artifacts/conflict', reason: 'base_version 1 is not the newest version' }, content: [] } })
  expect(screen.getByText(en.cardFailed)).toBeTruthy()
  expect(screen.getByText('base_version 1 is not the newest version')).toBeTruthy()
  cleanup()
  show({ phase: 'result', block: { isError: true, content: [{ type: 'text', text: 'bad edit' }, { type: 'reasoning', text: 'not shown' }] } })
  expect(screen.getByText('bad edit')).toBeTruthy()
  cleanup()
  show({ phase: 'result', block: { isError: true, content: [] } })
  expect(document.querySelectorAll('p')).toHaveLength(1)
})

it('opens a creation it watched finish once, and not an edit or a call that had already finished', () => {
  const open = vi.fn()
  const result: Stage = { phase: 'result', block: { isError: false, content: [], meta: META } }
  const view = render(<ArtifactToolCard {...cardProps({ phase: 'start' }, open)} />)
  expect(open).not.toHaveBeenCalled()
  view.rerender(<ArtifactToolCard {...cardProps(result, open)} />)
  expect(open).toHaveBeenCalledWith(META.id)
  view.rerender(<ArtifactToolCard {...cardProps(result, vi.fn())} />)
  expect(open).toHaveBeenCalledTimes(1)
  cleanup()
  const edit = render(<ArtifactToolCard {...cardProps({ phase: 'start', toolName: 'artifact_edit' }, open)} />)
  edit.rerender(<ArtifactToolCard {...cardProps({ ...result, toolName: 'artifact_edit' }, open)} />)
  cleanup()
  show(result, open)
  expect(open).toHaveBeenCalledTimes(1)
})
