/** Shared fixtures of the artifact view specs: versions, boards, comments, and an in-memory data layer. */
import { act, fireEvent, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  ArtifactAuthor, ArtifactBoard, ArtifactBoardPosition, ArtifactComment, ArtifactCommentInput, ArtifactId, ArtifactSnapshot,
  ArtifactVersion,
} from '@deepseek-ai/dsh-artifacts/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import { vi } from 'vitest'
import { createBoardViews } from '../src/client/board-views.ts'
import type { ArtifactData } from '../src/client/data.ts'
import type { FrameAccess, FrameHandlers, FrameInspection } from '../src/client/frame/bridge.ts'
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
 * Post the runtime's request for the channel from a frame's window, as its document does while it parses.
 * @param frame - the board frame.
 * @param nonce - the nonce the request carries.
 */
export function hello(frame: HTMLElement, nonce = NONCE): void {
  const source = (frame as HTMLIFrameElement).contentWindow
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'dsh-artifact-hello', nonce }, source }))
}

/**
 * Let React run the effects of renders that happened while a query waited, such as the one that inserted a frame, so
 * the frame listens for its document's request before a spec posts one.
 * @returns after those effects ran.
 */
export async function settled(): Promise<void> {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

export function board(id: string, kind: ArtifactBoard['kind'], entry: string, x = 0): ArtifactBoard {
  return { id, name: id.toUpperCase(), kind, entry, width: 400, height: 300, x, y: 0 }
}

const AUTHORS: Readonly<Record<'agent' | 'user' | 'restore', ArtifactAuthor>> = {
  agent: { kind: 'agent', sessionId: 's', callId: 'c' }, user: { kind: 'user' }, restore: { kind: 'restore', from: 1 },
}

export function snapshot(version: number, boards: ArtifactBoard[], files: Record<string, string>, author: keyof typeof AUTHORS = 'agent', title = 'Todo'): ArtifactSnapshot {
  return {
    artifact: { id: ID, title, boards: boards.length, kinds: ['html'], head: version, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1 },
    version: { artifact: ID, version, title, boards, files: [], author: AUTHORS[author], createdAt: 1 },
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  }
}

export function fakeData(versions: Record<number, ArtifactSnapshot>, comments: ArtifactComment[] = []) {
  const handlers: FrameHandlers[] = []
  const inspect = vi.fn(async (): Promise<FrameInspection | undefined> => ({ selector: 'body > h1', snippet: 'Todo', scrollX: 0, scrollY: 10 }))
  const disconnect = vi.fn()
  const theme = vi.fn()
  const connect = vi.fn((_artifact: string, _target: Window, _nonce: string, access: FrameAccess) => {
    if (access.mode === 'interactive') handlers.push(access.handlers)
    return { disconnect, inspect, theme }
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
    layout: vi.fn(async (): Promise<readonly ArtifactBoardPosition[]> => []),
    moveBoard: vi.fn(async (_id: string, board: string, x: number, y: number): Promise<readonly ArtifactBoardPosition[]> =>
      [{ board, x, y }]),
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
  return { data, handlers, connect, openLink, inspect, disconnect, theme }
}

/**
 * Open the version menu and choose one version.
 * @param version - the version number the row starts with.
 */
export function pickVersion(version: number): void {
  fireEvent.click(screen.getByRole('button', { name: /^Version \d+/u }))
  const row = screen.getAllByRole('menuitem').find(item => item.textContent.startsWith(`v${String(version)}`))
  if (row === undefined) throw new Error(`no menu row for v${String(version)}`)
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
