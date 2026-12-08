// @vitest-environment jsdom
/** A menu trigger's tooltip stays down while its menu is open and, after a keyboard close, until pointer or focus leaves the trigger. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ArtifactVersionSummary } from '@deepseek-ai/dsh-artifacts/types'
import { afterEach, expect, it, vi } from 'vitest'
import { ArtifactMenu } from '../src/client/LibraryCard.tsx'
import { en } from '../src/client/locales.ts'
import { MoreMenu, VersionMenu } from '../src/client/Toolbar.tsx'
import { t } from './view-fixture.client.ts'

afterEach(cleanup)

const HISTORY: ArtifactVersionSummary[] = [1, 2].map(version => ({ version, title: 'Todo', author: { kind: 'agent', sessionId: 's', callId: 'c' }, createdAt: 1 }) as ArtifactVersionSummary)

/** The visible tooltip's text; the bubble stays visibility-hidden until it is measured, which jsdom never does. */
const tooltip = (): string | null => screen.queryByRole('tooltip', { hidden: true })?.textContent ?? null

/** Move focus to an element from the keyboard, as Tab does. */
function tabTo(element: HTMLElement): void {
  fireEvent.keyDown(window, { key: 'Tab' })
  act(() => { element.focus() })
}

/** Press a key on the focused element, as a keyboard does. */
function press(key: string): void {
  fireEvent.keyDown(document.activeElement!, { key })
}

it.each([
  ['version menu', () => <VersionMenu history={HISTORY} version={2} head={2} disabled={false} onPick={vi.fn()} onRestore={undefined} t={t} />, en.versionsTooltip, 'Version 2 (latest)'],
  ['overflow menu', () => <MoreMenu onReload={vi.fn()} onDownload={vi.fn()} onPopOut={undefined} t={t} />, en.more, en.more],
  ['artifact menu', () => <ArtifactMenu pinned={false} label={en.more} onPin={vi.fn()} onDelete={vi.fn()} onOpenConversation={undefined} t={t} />, en.more, en.more],
])('keeps the %s trigger\'s tooltip down after the menu closes by Escape or a selection', async (_name, menu, label, name) => {
  render(menu())
  const trigger = screen.getByRole('button', { name })
  tabTo(trigger)
  expect(tooltip()).toBe(label)
  fireEvent.click(trigger)
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(tooltip()).toBeNull()
  // Escape hands focus back to the trigger, which raises its tooltip from the keyboard unless the tooltip stays down.
  press('Escape')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  await act(async () => {})
  expect(tooltip()).toBeNull()
  fireEvent.click(trigger)
  const [row] = within(screen.getByRole('menu')).getAllByRole('menuitem')
  press('ArrowDown')
  fireEvent.click(row!)
  await act(async () => {})
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(tooltip()).toBeNull()
  // Once focus leaves the trigger, coming back shows the tooltip again.
  act(() => { trigger.blur() })
  tabTo(trigger)
  expect(tooltip()).toBe(label)
})

it('lets the tooltip show again once the pointer leaves the trigger after the menu closed', async () => {
  render(<MoreMenu onReload={vi.fn()} onDownload={vi.fn()} onPopOut={undefined} t={t} />)
  const trigger = screen.getByRole('button', { name: en.more })
  fireEvent.click(trigger)
  // Leaving the trigger for the open menu keeps the tooltip down.
  fireEvent.pointerLeave(trigger)
  press('Escape')
  await act(async () => {})
  expect(tooltip()).toBeNull()
  fireEvent.pointerLeave(trigger)
  act(() => { trigger.blur() })
  tabTo(trigger)
  expect(tooltip()).toBe(en.more)
})

it('shows the tooltip on the next hover after a pointer selection closed the menu', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    render(<VersionMenu history={HISTORY} version={2} head={2} disabled={false} onPick={vi.fn()} onRestore={undefined} t={t} />)
    const trigger = screen.getByRole('button', { name: 'Version 2 (latest)' })
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.pointerLeave(trigger)
    const [row] = within(screen.getByRole('menu')).getAllByRole('menuitem')
    fireEvent.pointerDown(row!)
    fireEvent.click(row!)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(tooltip()).toBeNull()
    // The pointer comes back to the trigger without having left it since the menu closed.
    fireEvent.pointerEnter(trigger)
    act(() => { vi.advanceTimersByTime(500) })
    expect(tooltip()).toBe(en.versionsTooltip)
  } finally {
    vi.useRealTimers()
  }
})
