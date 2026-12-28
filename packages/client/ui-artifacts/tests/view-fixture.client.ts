/** Shared fixtures of the artifact view specs: versions, boards, comments, and an in-memory data layer. */
import { fireEvent, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  ArtifactAuthor, ArtifactBoard, ArtifactBoardLayout, ArtifactComment, ArtifactCommentInput, ArtifactId, ArtifactSnapshot,
  ArtifactVersion,
} from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import { type Mock, vi } from 'vitest'
import { createBoardViews } from '../src/client/board-views.ts'
import type { ArtifactData } from '../src/client/data.ts'
import type { FrameHandlers, FrameInspection } from '../src/client/frame/bridge.ts'
import { en } from '../src/client/locales.ts'

export const t = makeTranslate(en)
export const ID = 'art_k1_0123abcd' as ArtifactId
/** Board height limit the view specs pass. */
export const LIMIT = 20_000

/**
 * Stand-in for the application's `useTheme` prop, over a snapshot whose active theme has one color scheme.
 * @param colorScheme - the resolved scheme the snapshot carries.
 * @returns the selector hook.
 */
export function themeSource(colorScheme: 'light' | 'dark') {
  const snapshot = { active: { id: colorScheme, colorScheme, tokens: {} } } as Partial<ThemeSnapshot> as ThemeSnapshot
  return <T>(select: (value: ThemeSnapshot) => T): T => select(snapshot)
}

/** Every observer the stand-in `ResizeObserver` created, with the elements it watches. */
export const observers: { readonly callback: () => void; readonly targets: Set<Element> }[] = []

// jsdom has no ResizeObserver; this one runs its callback once per observed element, like the browser's first report.
globalThis.ResizeObserver = class {
  private readonly entry: { readonly callback: () => void; readonly targets: Set<Element> }
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback: () => { callback([], this) }, targets: new Set() }
    observers.push(this.entry)
  }
  observe(target: Element): void {
    this.entry.targets.add(target)
    this.entry.callback()
  }
  unobserve(target: Element): void { this.entry.targets.delete(target) }
  disconnect(): void { this.entry.targets.clear() }
}

/** Nonce every frame gets while the spec mocks `randomUUID` to return it. */
export const NONCE = 'nonce-fixed'

/**
 * Post the runtime's request for the channel from a frame's window, as its document does while it parses. The frame
 * listens from the commit that inserts it, so a spec may post as soon as the frame is in the document.
 * @param frame - the board frame.
 * @param nonce - the nonce the request carries.
 */
export function hello(frame: HTMLElement, nonce = NONCE): void {
  const source = (frame as HTMLIFrameElement).contentWindow
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-hello', nonce }, source }))
}

export function board(id: string, kind: ArtifactBoard['kind'], entry: string, x = 0): ArtifactBoard {
  return { id, name: id.toUpperCase(), kind, entry, width: 400, height: 300, x, y: 0 }
}

/** Fixture versions are made an hour apart, version 1 23 hours before the tests load, so the footer tells them apart. */
const MADE = Date.now() - 24 * 3_600_000

/**
 * The footer's text for a fixture version shown within the hour after the tests load.
 * @param version - the version number.
 * @param author - the author label, such as "by the agent".
 * @returns the footer's save time and author.
 */
export function footer(version: number, author: string): string {
  return `Saved ${String(24 - version)} h ago · ${author}`
}

const AUTHORS: Readonly<Record<'agent' | 'user' | 'restore', ArtifactAuthor>> = {
  agent: { kind: 'agent', sessionId: 's', callId: 'c' }, user: { kind: 'user' }, restore: { kind: 'restore', from: 1 },
}

export function snapshot(
  version: number, boards: ArtifactBoard[], files: Record<string, string>, author: keyof typeof AUTHORS = 'agent', title = 'Todo',
  layout: readonly ArtifactBoardLayout[] = [],
): ArtifactSnapshot {
  return {
    artifact: { id: ID, title, boards: boards.length, kinds: ['html'], head: version, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1, layoutRevision: 0 },
    version: { artifact: ID, version, title, boards, files: [], author: AUTHORS[author], createdAt: MADE + version * 3_600_000 },
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    layout,
  }
}

/** Fake Artifact data and the spies on its frame hub that specs inspect. */
export interface FakeData {
  data: ArtifactData
  handlers: FrameHandlers[]
  connect: Mock<(...args: Parameters<ArtifactData['hub']['connect']>) => unknown>
  openLink: Mock
  inspect: Mock<() => Promise<FrameInspection | undefined>>
  disconnect: Mock
  theme: Mock
  viewport: Mock
}

export function fakeData(versions: Record<number, ArtifactSnapshot>, comments: ArtifactComment[] = []): FakeData {
  const handlers: FrameHandlers[] = []
  const inspect = vi.fn(async (): Promise<FrameInspection | undefined> => ({ selector: 'body > h1', snippet: 'Todo', scrollX: 0, scrollY: 10 }))
  const disconnect = vi.fn()
  const theme = vi.fn()
  const viewport = vi.fn()
  const connect = vi.fn((...[, , , access]: Parameters<ArtifactData['hub']['connect']>) => {
    if (access.mode === 'interactive') handlers.push(access.handlers)
    return {
      disconnect, inspect, theme, viewport, draft: vi.fn(), reveal: vi.fn(), endBuild: vi.fn(),
      scan: vi.fn(async () => undefined),
    }
  })
  const openLink = vi.fn()
  let stored = [...comments]
  const data: ArtifactData = {
    comments: vi.fn(async () => stored),
    addComment: vi.fn(async (_id: string, input: ArtifactCommentInput) => {
      if (input.text === 'fail') throw new Error('too long')
      const comment = { ...input, id: `c_${String(stored.length).padStart(8, '0')}`, resolved: false, createdAt: 1 }
      stored = [...stored, comment]
      return comment
    }),
    resolveComments: vi.fn(async (_id: string, ids: readonly string[], resolved: boolean) => {
      if (ids.includes('c_broken00')) throw 'offline' as string | Error
      stored = stored.map(comment => ids.includes(comment.id) ? { ...comment, resolved } : comment)
      return stored
    }),
    reportProblems: vi.fn(),
    layout: vi.fn(async (): Promise<readonly ArtifactBoardLayout[]> => []),
    arrangeBoards: vi.fn(async (_id: string, entries: readonly ArtifactBoardLayout[]): Promise<readonly ArtifactBoardLayout[]> =>
      entries.filter(entry => Object.keys(entry).length > 1)),
    publish: vi.fn(async (): Promise<ArtifactVersion> => { throw new Error('newer version exists') }),
    restore: vi.fn(async () => versions[1]!.version),
    ask: vi.fn(async (_id: string, prompt: string) => `answer: ${prompt}`),
    download: vi.fn(),
    snapshot: vi.fn(async (_id: string, version?: number) => {
      const found = versions[version ?? Math.max(...Object.keys(versions).map(Number))]
      if (found === undefined) throw new Error('missing')
      return found
    }),
    versions: async () => Object.values(versions).map(v => ({ version: v.version.version, author: v.version.author, ...v.version.version === 2 ? { note: 'Rename' } : {}, createdAt: 1 })),
    storage: async () => ({ k: 'v' }),
    hub: { connect, retain: vi.fn(() => vi.fn()), seed: vi.fn(), storage: vi.fn(() => ({ k: 'v' })) } as Pick<ArtifactData['hub'], 'connect' | 'retain' | 'seed' | 'storage'> as ArtifactData['hub'],
    openLink,
    boardViews: createBoardViews(createSnapshotStore<unknown>({})),
  }
  return { data, handlers, connect, openLink, inspect, disconnect, theme, viewport }
}

/**
 * Open the history menu and choose the change of one version, for a history whose versions, numbered from 1, are one
 * change each, as the fixture's versions without turns are.
 * @param version - the version number.
 */
export function pickVersion(version: number): void {
  fireEvent.click(screen.getByRole('button', { name: en.history }))
  const rows = screen.getAllByRole('menuitem').filter(item => item.textContent !== en.restore)
  const row = rows[rows.length - version]
  if (row === undefined) throw new Error(`no history row for version ${String(version)}`)
  fireEvent.click(row)
}

/**
 * Open the overflow menu and choose one action.
 * @param name - the action's label.
 */
export function chooseMore(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: en.more }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}
