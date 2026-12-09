// @vitest-environment jsdom
/**
 * The artifact tool card follows the call from live progress to a published artifact or a failure, says what happened
 * without a version number, and shows one card per artifact per turn.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ArtifactToolCard, cardMeta, type ArtifactToolCardProps } from '../src/client/ArtifactToolCard.tsx'
import { TurnCards } from '../src/client/turn-cards.ts'
import { FRAME_CSP } from '../src/client/frame/document.ts'
import { en } from '../src/client/locales.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createBuildAnimation, LiveBuilds } from '../src/client/build/live.ts'
import { ABSENT_BUILD_SETTINGS, BUILD_PALETTE } from '../src/client/build/settings.ts'
import { fakeClock, fakeLink, unit } from './build-fixture.client.ts'
import { themeSource } from './view-fixture.client.ts'

vi.mock('../src/client/frame/fonts/font-archivo.ts', () => ({ default: '@font-face{font-family:"Archivo"}' }))
vi.mock('../src/client/frame/fonts/font-inter.ts', () => ({
  get default() {
    throw new Error('offline')
  },
}))

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** The card's inputs at one stage, with only the block fields the card reads. */
interface Stage {
  readonly phase: ArtifactToolCardProps['phase']
  readonly toolName?: string
  readonly block?: { readonly args: PartialArguments; readonly turn?: number } | Pick<ToolResultNode, 'isError' | 'content'> & Partial<Pick<ToolResultNode, 'error' | 'meta' | 'seq'>>
  readonly callId?: string
}

function cardProps(stage: Stage, open: (id: string) => void, turnCards = new TurnCards()): ArtifactToolCardProps {
  return {
    t: makeTranslate(en), open, turnCards, useTheme: themeSource('light'), toolName: 'artifact_create', callId: 'call-1', ...stage,
    block: { seq: 1, ...stage.block ?? { args: PartialArguments.EMPTY } },
  } as Partial<ArtifactToolCardProps> as ArtifactToolCardProps
}

function show(stage: Stage, open = vi.fn()) {
  render(<ArtifactToolCard {...cardProps(stage, open)} />)
  return open
}

/** Text of every card row, in document order. */
const rows = (): (string | null)[] => screen.queryAllByRole('button').map(button => button.textContent)

/** Mount a preparing card and return a function that streams more argument text into it, as the chat republishes. */
function stream(toolName: string, first: string, open = vi.fn()) {
  const args = new PartialArguments()
  args.append(first)
  const view = render(<ArtifactToolCard {...cardProps({ phase: 'preparing', toolName, block: { args } }, open)} />)
  return {
    args,
    view,
    push(fragment: string) {
      args.append(fragment)
      args.refresh()
      view.rerender(<ArtifactToolCard {...cardProps({ phase: 'preparing', toolName, block: { args } }, open)} />)
    },
    rerender(stage: Stage) { view.rerender(<ArtifactToolCard {...cardProps({ toolName, ...stage }, open)} />) },
  }
}

function advance(ms: number): void {
  act(() => { vi.advanceTimersByTime(ms) })
}

const tail = (): string | null => screen.queryByLabelText(en.liveCode)?.textContent ?? null
const frame = (): HTMLIFrameElement | null => document.querySelector('iframe')

const META = { id: 'art_k1_0123abcd', version: 2, title: 'Todo', boards: [{ id: 'main', name: 'Todo', kind: 'html' }], files: [] }

it('reads recorded presentation metadata and rejects other forms', () => {
  expect(cardMeta(META)).toEqual({ id: META.id, version: 2, title: 'Todo', boards: META.boards })
  expect(cardMeta({ ...META, note: 'Fix', changedFiles: 3 })).toEqual({ id: META.id, version: 2, title: 'Todo', boards: META.boards, note: 'Fix', changedFiles: 3 })
  expect(cardMeta({ ...META, note: '', changedFiles: -1 })).toEqual(cardMeta(META))
  expect(cardMeta({ ...META, note: 1, changedFiles: '3' })).toEqual(cardMeta(META))
  expect(cardMeta({ ...META, changedFiles: 1.5 })).toEqual(cardMeta(META))
  expect(cardMeta({ ...META, turn: 4, addedBoards: ['b', 2] })).toEqual({ ...cardMeta(META), turn: 4, addedBoards: ['b'] })
  expect(cardMeta({ ...META, turn: 0, addedBoards: [] })).toEqual(cardMeta(META))
  expect(cardMeta({ ...META, turn: '4', addedBoards: 'b' })).toEqual(cardMeta(META))
  expect(cardMeta(null)).toBeUndefined()
  expect(cardMeta({ ...META, version: '2' })).toBeUndefined()
  expect(cardMeta({ ...META, boards: [null] })).toBeUndefined()
  expect(cardMeta({ ...META, boards: [{ id: 'a', name: 1, kind: 'html' }] })).toBeUndefined()
})

describe('while a call runs', () => {
  it('shows generic progress before any argument arrives', () => {
    show({ phase: 'start' })
    expect(screen.getAllByText(en.cardCreating).length).toBeGreaterThan(0)
    expect(tail()).toBeNull()
    cleanup()
    show({ phase: 'preparing', toolName: 'artifact_edit' })
    expect(screen.getAllByText(en.cardEditing).length).toBeGreaterThan(0)
  })

  it('updates the title, the file being written, its size, and the code tail as arguments stream', () => {
    const call = stream('artifact_create', '{"title":"To')
    expect(screen.getAllByText('Creating "To"…').length).toBeGreaterThan(0)
    call.push('do","files":[{"path":"index.html","content":"<h1>')
    // Within the interval after the mount the card keeps the shown progress, then shows the newest.
    expect(screen.getAllByText('Creating "To"…').length).toBeGreaterThan(0)
    advance(250)
    expect(screen.getAllByText('Creating "Todo"…').length).toBeGreaterThan(0)
    expect(screen.getByText('Writing index.html')).toBeTruthy()
    expect(screen.getByText('4 B')).toBeTruthy()
    expect(tail()).toBe('<h1>')
    const lines = Array.from({ length: 20 }, (_, index) => `<p>${String(index)}</p>`)
    advance(1000)
    call.push(`Todo</h1>\\n${lines.join('\\n')}`)
    // A change after a quiet interval shows at once.
    expect(tail()).toBe(lines.slice(8).join('\n'))
    call.push('\\n<p>end</p>')
    expect(tail()).toBe(lines.slice(8).join('\n'))
    advance(250)
    expect(tail()).toBe([...lines.slice(9), '<p>end</p>'].join('\n'))
    call.push(`${'x'.repeat(2048)}"},{"path":"style.css","content":"body{color:red}`)
    advance(250)
    expect(screen.getByText('Writing style.css')).toBeTruthy()
    expect(screen.getByText('15 B')).toBeTruthy()
    expect(tail()).toBe('body{color:red}')
    call.push('/* é */'.repeat(200))
    advance(250)
    expect(screen.getByText('1.6 KB')).toBeTruthy()
  })

  it('updates at most once per 250 milliseconds however often arguments arrive', () => {
    const call = stream('artifact_create', '{"title":"T","files":[{"path":"a.md","content":"')
    let shown = tail()
    let changes = 0
    for (let step = 0; step < 40; step++) {
      call.push(`${String(step)}\\n`)
      advance(25)
      if (tail() !== shown) { changes++; shown = tail() }
    }
    // 1000 ms of arguments: one immediate change, then one per interval.
    expect(changes).toBeLessThanOrEqual(5)
    expect(changes).toBeGreaterThanOrEqual(4)
  })

  it('names the files an edit changes and shows the newest text', () => {
    const call = stream('artifact_edit', '{"id":"art_k1_0123abcd","base_version":1,"edits":[{"path":"index.html","old_text":"a","new_text":"<b>bold')
    expect(screen.getAllByText('Editing index.html').length).toBeGreaterThan(0)
    expect(tail()).toBe('<b>bold')
    expect(screen.queryByText(/^Writing/u)).toBeNull()
    expect(frame()).toBeNull()
    call.push('</b>"}],"write":[{"path":"app.js","content":"let n = 1')
    advance(250)
    expect(screen.getAllByText('Editing index.html, app.js').length).toBeGreaterThan(0)
    expect(tail()).toBe('let n = 1')
  })

  it('never throws on malformed or truncated arguments', () => {
    const call = stream('artifact_create', '{"title":"T","files":[{"path":"index.html","content":"<p>\\')
    expect(tail()).toBe('<p>')
    call.push('q bad escape"} ] ] }')
    advance(250)
    expect(tail()).toBe('<p>')
    expect(screen.getAllByText('Creating "T"…').length).toBeGreaterThan(0)
    cleanup()
    const edit = stream('artifact_edit', '{"edits": [{"path": 12, "new_text": {"x": [}')
    edit.push('"remove": [null, "a.js"')
    advance(250)
    expect(screen.getAllByText(en.cardEditing).length).toBeGreaterThan(0)
    cleanup()
    show({ phase: 'start', block: { args: PartialArguments.fromText('not json at all') } })
    expect(screen.getAllByText(en.cardCreating).length).toBeGreaterThan(0)
    cleanup()
    // An escaped emoji cut between its surrogates, and references that are not valid URLs.
    stream('artifact_create', `{"title":"T","files":[{"path":"a.svg","content":"<svg>\\ud83d"},{"path":"index.html","content":${JSON.stringify('<img src="100%.svg"><img src="/\\["><img src="a.svg"><p>ok')}`)
    expect(frame()?.getAttribute('srcdoc')).toContain('<p>ok</p>')
  })

  it('previews a page being created without scripts or network, at most twice a second', () => {
    const call = stream('artifact_create', '{"title":"T","files":[{"path":"style.css","content":"h1{color:red}"},{"path":"index.html","content":"<link rel=stylesheet href=style.css><h1>Hel')
    const preview = frame()
    expect(preview).not.toBeNull()
    expect(preview!.getAttribute('sandbox')).toBe('')
    expect(preview!.getAttribute('sandbox')).not.toContain('allow-scripts')
    expect(preview!.title).toBe('Live preview of index.html')
    const doc = new DOMParser().parseFromString(preview!.getAttribute('srcdoc')!, 'text/html')
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content')).toBe(FRAME_CSP)
    expect(doc.querySelector('style')?.textContent).toBe('h1{color:red}')
    expect(doc.querySelector('h1')?.textContent).toBe('Hel')
    call.push('lo</h1><script>parent.x = 1</script><link rel=dns-prefetch href=//leak.example><p>more')
    advance(250)
    // The code tail moved on; the preview waits for its own interval.
    expect(tail()).toContain('<p>more')
    expect(frame()!.getAttribute('srcdoc')).not.toContain('more')
    advance(250)
    const later = frame()!.getAttribute('srcdoc')!
    expect(later).toContain('<p>more</p>')
    expect(later).not.toContain('<script')
    expect(later).not.toContain('<link')
    fireEvent.click(screen.getByRole('button', { name: en.livePreview }))
    expect(frame()).toBeNull()
    expect(screen.getByRole('button', { name: en.livePreview }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: en.livePreview }))
    expect(frame()).not.toBeNull()
    call.rerender({ phase: 'result', block: { isError: false, content: [], meta: { ...META, version: 1 } } })
    expect(frame()).toBeNull()
    expect(tail()).toBeNull()
  })

  it('previews a page with the bundled fonts its files name once they load, and keeps them when another fails', async () => {
    const styles = (): string[] => [...new DOMParser().parseFromString(frame()!.getAttribute('srcdoc')!, 'text/html').querySelectorAll('style')].map(style => style.textContent)
    const call = stream('artifact_create', '{"title":"T","files":[{"path":"index.html","content":"<h1 style=\\"font-family: Archivo\\">Hi')
    expect(styles()).toEqual([])
    await act(async () => {})
    expect(styles()).toEqual(['@font-face{font-family:"Archivo"}'])
    call.push('</h1><p style=\\"font-family: Inter\\">text')
    advance(500)
    await act(async () => {})
    expect(frame()!.getAttribute('srcdoc')).toContain('text</p>')
    expect(styles()).toEqual(['@font-face{font-family:"Archivo"}'])
    cleanup()
    // A card that unmounts before its fonts load drops them.
    stream('artifact_create', '{"title":"T","files":[{"path":"index.html","content":"<h1 style=\\"font-family: Archivo\\">Hi')
    cleanup()
    await act(async () => {})
  })

  it('previews the html file a board names as its entry rather than index.html', () => {
    const call = stream('artifact_create', '{"title":"T","files":[{"path":"index.html","content":"<p>home</p>"},{"path":"login.html","content":"<p>login</p>"}]')
    expect(frame()!.title).toBe('Live preview of index.html')
    call.push(',"boards":[{"id":"login","name":"Login","kind":"html","entry":"login.html"}]')
    advance(500)
    expect(frame()!.title).toBe('Live preview of login.html')
    expect(frame()!.getAttribute('srcdoc')).toContain('<p>login</p>')
  })

  it('offers no preview before an HTML file is written', () => {
    stream('artifact_create', '{"title":"T","files":[{"path":"notes.md","content":"# a')
    expect(frame()).toBeNull()
    expect(screen.queryByRole('button', { name: en.livePreview })).toBeNull()
  })
})

describe('once a call settles', () => {
  it('opens a published artifact beside the conversation and says it was created, without a version number', () => {
    const open = show({ phase: 'result', block: { isError: false, content: [], meta: META } })
    expect(rows()).toEqual([`Todo${en.cardCreated}${en.open}`])
    fireEvent.click(screen.getByRole('button'))
    expect(open).toHaveBeenCalledWith('art_k1_0123abcd')
    cleanup()
    show({ phase: 'result', block: { isError: false, content: [], meta: { ...META, boards: [...META.boards, { id: 'b', name: 'B', kind: 'svg' }] } } })
    expect(screen.getByText('Created · 2 boards')).toBeTruthy()
  })

  it('shows no version number on a finished card', () => {
    const meta = { ...META, version: 7, note: 'Darker header', changedFiles: 2, turn: 4 }
    for (const toolName of ['artifact_create', 'artifact_edit']) {
      show({ phase: 'result', toolName, block: { isError: false, content: [], meta } })
      const labels = [...document.querySelectorAll('[aria-label], [title]')].map(element => element.getAttribute('aria-label') ?? element.getAttribute('title'))
      for (const text of [document.body.textContent, ...labels]) expect(text).not.toMatch(/\bv\d+\b|\bversion\s*\d/iu)
      expect(document.body.textContent).toContain('Todo')
      cleanup()
    }
  })

  it('says what an edit did, and still shows older edit results', () => {
    const edit = (meta: object) => { show({ phase: 'result', toolName: 'artifact_edit', block: { isError: false, content: [], meta } }) }
    edit({ ...META, version: 3, note: 'Darker header', changedFiles: 2 })
    expect(rows()).toEqual([`TodoUpdated · Darker header${en.open}`])
    cleanup()
    edit({ ...META, version: 3, changedFiles: 0 })
    expect(screen.getByText(en.cardUpdated)).toBeTruthy()
    cleanup()
    edit({ ...META, version: 3, note: 'Phone', boards: [...META.boards, { id: 'phone', name: 'Phone', kind: 'html' }], addedBoards: ['phone'] })
    expect(screen.getByText('Added board Phone')).toBeTruthy()
    cleanup()
    const boards = [...META.boards, { id: 'phone', name: 'Phone', kind: 'html' }, { id: 'tablet', name: 'Tablet', kind: 'html' }]
    edit({ ...META, version: 3, boards, addedBoards: ['phone', 'tablet', 'gone'] })
    expect(screen.getByText('Added boards Phone, Tablet')).toBeTruthy()
    cleanup()
    edit(META)
    expect(screen.getByText(en.cardUpdated)).toBeTruthy()
    expect(screen.getByText('Todo')).toBeTruthy()
  })

  it('shows one card per artifact per turn, at the turn\'s first call, as the newest call left the artifact', () => {
    const cards = new TurnCards()
    const result = (callId: string, seq: number, toolName: string, meta: object): ArtifactToolCardProps =>
      cardProps({ phase: 'result', toolName, callId, block: { isError: false, content: [], seq, meta } }, vi.fn(), cards)
    const other = { ...META, id: 'art_k1_99999999', title: 'Chart', turn: 2 }
    const view = render(
      <>
        <ArtifactToolCard {...result('c1', 10, 'artifact_create', { ...META, turn: 2, note: 'First part' })} />
        <ArtifactToolCard {...result('c2', 12, 'artifact_create', other)} />
        <ArtifactToolCard {...result('c3', 14, 'artifact_edit', { ...META, version: 3, title: 'Tasks', turn: 2, note: 'Second part' })} />
      </>,
    )
    // The second artifact of the turn keeps its own card; the edit of the first one updates the first card in place.
    expect(rows()).toEqual([`Tasks${en.cardCreated}${en.open}`, `Chart${en.cardCreated}${en.open}`])
    view.rerender(
      <>
        <ArtifactToolCard {...result('c1', 10, 'artifact_create', { ...META, turn: 2, note: 'First part' })} />
        <ArtifactToolCard {...result('c2', 12, 'artifact_create', other)} />
        <ArtifactToolCard {...result('c3', 14, 'artifact_edit', { ...META, version: 3, title: 'Tasks', turn: 2, note: 'Second part' })} />
        <ArtifactToolCard {...result('c4', 20, 'artifact_edit', { ...META, version: 4, title: 'Tasks', turn: 3, note: 'Next turn' })} />
        <ArtifactToolCard {...result('c5', 22, 'artifact_edit', { ...META, version: 5, title: 'Tasks', turn: 3, note: 'Last part' })} />
      </>,
    )
    // A later turn's edits are a new card of their own, saying what that turn changed.
    expect(rows()).toEqual([`Tasks${en.cardCreated}${en.open}`, `Chart${en.cardCreated}${en.open}`, `TasksUpdated · Last part${en.open}`])
    cleanup()
    // Results recorded before turns were each keep their own card.
    render(
      <>
        <ArtifactToolCard {...result('c1', 10, 'artifact_edit', { ...META, note: 'One' })} />
        <ArtifactToolCard {...result('c2', 11, 'artifact_edit', { ...META, version: 3, note: 'Two' })} />
      </>,
    )
    expect(rows()).toEqual([`TodoUpdated · One${en.open}`, `TodoUpdated · Two${en.open}`])
  })

  it('shows a later edit of the turn running on the turn\'s card instead of a card of its own', () => {
    const cards = new TurnCards()
    const first = cardProps({ phase: 'result', callId: 'c1', block: { isError: false, content: [], seq: 10, meta: { ...META, turn: 2 } } }, vi.fn(), cards)
    const args = new PartialArguments()
    const running = (callId: string, turn: number, toolName = 'artifact_edit', stream = args): ArtifactToolCardProps =>
      cardProps({ phase: 'preparing', toolName, callId, block: { args: stream, turn } }, vi.fn(), cards)
    args.append('{"id":"art_k1_0123ab')
    const view = render(<><ArtifactToolCard {...first} /><ArtifactToolCard key="c2" {...running('c2', 2)} /></>)
    // Before the id is complete, the edit of a turn that already published shows nothing of its own.
    expect(rows()).toEqual([`Todo${en.cardCreated}${en.open}`])
    expect(screen.queryByText(en.cardEditing)).toBeNull()
    const rerender = (second: ArtifactToolCardProps): void => {
      view.rerender(<><ArtifactToolCard {...first} /><ArtifactToolCard key={second.callId} {...second} /></>)
    }
    args.append('cd","base_version":1,"edits":[{"path":"index.html","new_text":"<b>')
    args.refresh()
    rerender(running('c2', 2))
    expect(rows()).toEqual([`Todo${en.cardUpdating}${en.open}`])
    advance(250)
    rerender(running('c2', 2))
    expect(rows()).toEqual([`TodoEditing index.html${en.open}`])
    expect(tail()).toBeNull()
    // Once published, the edit's card stays empty and the turn's card shows the artifact as the edit left it.
    rerender(cardProps({ phase: 'result', toolName: 'artifact_edit', callId: 'c2', block: { isError: false, content: [], seq: 12, meta: { ...META, version: 3, title: 'Tasks', turn: 2, note: 'Second part' } } }, vi.fn(), cards))
    expect(rows()).toEqual([`Tasks${en.cardCreated}${en.open}`])
    // An edit of another artifact, a creation, and an edit in a turn that published nothing yet each show their own card.
    const other = new PartialArguments()
    other.append('{"id":"art_other","edits":[')
    rerender(running('c3', 2, 'artifact_edit', other))
    expect(screen.getByText(en.cardEditing)).toBeTruthy()
    rerender(running('c4', 2, 'artifact_create', new PartialArguments()))
    expect(screen.getByText(en.cardCreating)).toBeTruthy()
    const later = new PartialArguments()
    later.append('{"id":"art_k1_0123ab')
    rerender(running('c5', 3, 'artifact_edit', later))
    expect(screen.getByText(en.cardEditing)).toBeTruthy()
    // A running edit that unmounts stops showing on the turn's card.
    rerender(running('c6', 2))
    expect(rows()).toEqual([`TasksEditing index.html${en.open}`])
    view.rerender(<ArtifactToolCard {...first} />)
    expect(rows()).toEqual([`Tasks${en.cardCreated}${en.open}`])
  })

  it('shows why a call was not published', () => {
    show({ phase: 'result', block: { isError: true, error: { name: 'ArtifactError', code: 'ARTIFACT_EDIT_NOT_FOUND', reason: 'old_text was not found in index.html' }, content: [] } })
    expect(screen.getByText(en.cardFailed)).toBeTruthy()
    expect(screen.getByText('old_text was not found in index.html')).toBeTruthy()
    cleanup()
    // A version conflict's reason names version numbers for the model; the card says what happened without them.
    const reason = 'base_version 1 is not the newest version of art_k1_0123abcd; the newest is 3. Read version 3 and redo the change on it.'
    show({ phase: 'result', toolName: 'artifact_edit', block: { isError: true, error: { name: 'ArtifactVersionConflictError', code: 'ARTIFACT_VERSION_CONFLICT', reason }, content: [{ type: 'text', text: reason }] } })
    expect(screen.getByText(en.cardConflict)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/\bversion\s*\d|\d/iu)
    cleanup()
    show({ phase: 'result', block: { isError: true, content: [{ type: 'text', text: 'bad edit' }, { type: 'reasoning', text: 'not shown' }] } })
    expect(screen.getByText('bad edit')).toBeTruthy()
    cleanup()
    show({ phase: 'result', block: { isError: true, content: [] } })
    expect(document.querySelectorAll('p')).toHaveLength(1)
  })

  it('opens a creation or an edit it watched finish once, and not a call that had already finished', () => {
    for (const toolName of ['artifact_create', 'artifact_edit']) {
      const open = vi.fn()
      const result: Stage = { phase: 'result', toolName, block: { isError: false, content: [], meta: META } }
      const view = render(<ArtifactToolCard {...cardProps({ phase: 'start', toolName }, open)} />)
      expect(open).not.toHaveBeenCalled()
      view.rerender(<ArtifactToolCard {...cardProps(result, open)} />)
      expect(open).toHaveBeenCalledWith(META.id)
      view.rerender(<ArtifactToolCard {...cardProps(result, vi.fn())} />)
      expect(open).toHaveBeenCalledTimes(1)
      cleanup()
      show(result, open)
      expect(open).toHaveBeenCalledTimes(1)
      cleanup()
      const failed = vi.fn()
      const failing = render(<ArtifactToolCard {...cardProps({ phase: 'start', toolName }, failed)} />)
      failing.rerender(<ArtifactToolCard {...cardProps({ phase: 'result', toolName, block: { isError: true, content: [] } }, failed)} />)
      expect(failed).not.toHaveBeenCalled()
      cleanup()
    }
  })
})

describe('with live builds', () => {
  function registry() {
    const time = fakeClock()
    const openCall = vi.fn()
    const builds = new LiveBuilds({
      openCall, settings: () => ABSENT_BUILD_SETTINGS, animation: createBuildAnimation(createSnapshotStore<unknown>(true)),
      defaults: () => new Promise(() => {}), clock: time.clock, reducedMotion: () => false, palette: BUILD_PALETTE,
    })
    return { builds, openCall, ...time }
  }
  const live = (stage: Stage, builds: LiveBuilds, open: (id: string) => void, callId = 'c') =>
    <ArtifactToolCard {...cardProps(stage, open)} builds={builds} callId={callId} sessionId={'s' as ArtifactToolCardProps['sessionId']} />

  it('reports the call as it runs, shows the team in place of the preview, and leaves a creation on the canvas it opened', () => {
    const { builds, openCall, advance: tick } = registry()
    const open = vi.fn()
    const args = new PartialArguments()
    args.append('{"title":"Site","files":[{"path":"index.html","content":"<h1>Hi')
    const view = render(live({ phase: 'preparing', block: { args } }, builds, open))
    const call = builds.call('c')!
    expect(call.text.title).toBe('Site')
    expect(openCall).toHaveBeenCalledWith(call)
    const { link } = fakeLink()
    act(() => {
      const handle = builds.session(call, 'stream').board({ id: 'main', name: 'Site', width: 1280, height: 800 }, { frame: true })
      handle.attach(link)
      handle.onUnits({ units: Array.from({ length: 20 }, (_value, index) => unit(`${String(index)}:p`, index * 120)), removed: [] })
      tick(100)
    })
    expect(screen.getByRole('group', { name: en.buildTeam })).toBeTruthy()
    expect(frame()).toBeNull()
    expect(tail()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.livePreview }))
    expect(tail()).not.toBeNull()
    // Nothing is drawn while the call is written; once its arguments are complete, its units are planned.
    act(() => { tick(2000) })
    expect(call.written).toBe(false)
    expect(link.reveal).not.toHaveBeenCalled()
    view.rerender(live({ phase: 'start', block: { args } }, builds, open))
    expect([call.written, call.phase]).toEqual([true, 'running'])
    act(() => { tick(3000) })
    expect(link.reveal).toHaveBeenCalled()
    expect(screen.getByText(en.cardCreatingTitle.replace('{title}', 'Site'))).toBeTruthy()
    view.rerender(live({ phase: 'result', block: { isError: false, content: [], meta: { ...META, version: 1 } } }, builds, open))
    expect(call.published).toEqual({ id: META.id, version: 1 })
    expect(open).not.toHaveBeenCalled()
    // The drawing goes on after the call published: the card keeps the team and says the artifact is being drawn.
    act(() => { tick(5000) })
    expect(screen.getByRole('group', { name: en.buildTeam })).toBeTruthy()
    expect(rows()).toEqual([`Todo${en.cardDrawing}${en.open}`])
    // Skipping the animation ends it at once, and the card sums up what the turn did.
    act(() => { call.active()!.stop() })
    expect(screen.queryByRole('group', { name: en.buildTeam })).toBeNull()
    expect(rows()).toEqual([`Todo${en.cardCreated}${en.open}`])
  })

  it('shows a later edit\'s team on the turn\'s card while the edit runs and until its animation ends', () => {
    const { builds, advance: tick } = registry()
    const cards = new TurnCards()
    const card = (stage: Stage, callId: string) => (
      <ArtifactToolCard key={callId} {...cardProps({ ...stage, callId }, vi.fn(), cards)} builds={builds} callId={callId} sessionId={'s' as ArtifactToolCardProps['sessionId']} />
    )
    const first = card({ phase: 'result', block: { isError: false, content: [], seq: 10, meta: { ...META, turn: 2 } } }, 'c1')
    const args = new PartialArguments()
    args.append('{"id":"art_k1_0123abcd","base_version":1,"edits":[{"path":"index.html","new_text":"<b>')
    const view = render(<>{first}{card({ phase: 'preparing', toolName: 'artifact_edit', block: { args, turn: 2 } }, 'c2')}</>)
    expect(screen.queryByRole('group', { name: en.buildTeam })).toBeNull()
    act(() => {
      builds.session(builds.call('c2')!, 'stream').board({ id: 'main', name: 'Todo', width: 1280, height: 800 }, { frame: true })
      tick(100)
    })
    // The edit's own card shows nothing; the turn's card shows its team beside what it edits.
    expect(screen.getAllByRole('group', { name: en.buildTeam })).toHaveLength(1)
    expect(rows()).toEqual([`TodoEditing index.html${en.open}`])
    const result = { isError: false, content: [], seq: 12, meta: { ...META, version: 3, turn: 2, note: 'Second part' } }
    view.rerender(<>{first}{card({ phase: 'result', toolName: 'artifact_edit', block: result }, 'c2')}</>)
    expect(rows()).toEqual([`Todo${en.cardDrawing}${en.open}`])
    expect(screen.getAllByRole('group', { name: en.buildTeam })).toHaveLength(1)
    act(() => { tick(10_000) })
    expect(screen.queryByRole('group', { name: en.buildTeam })).toBeNull()
    expect(rows()).toEqual([`Todo${en.cardCreated}${en.open}`])
  })

  it('opens a live edit once published, reports a failure, and reports nothing for a call it never saw run', () => {
    const { builds, advance: tick } = registry()
    const open = vi.fn()
    const args = new PartialArguments()
    args.append('{"id":"art_k1_0123abcd","write":[{"path":"index.html","content":"<h1>')
    const edit = render(live({ phase: 'preparing', toolName: 'artifact_edit', block: { args } }, builds, open, 'e'))
    act(() => {
      builds.session(builds.call('e')!, 'stream').board({ id: 'main', name: 'Todo', width: 1280, height: 800 }, { frame: true })
      tick(100)
    })
    expect(screen.getByRole('button', { name: en.livePreview })).toBeTruthy()
    edit.rerender(live({ phase: 'result', toolName: 'artifact_edit', block: { isError: false, content: [], meta: META } }, builds, open, 'e'))
    expect(open).toHaveBeenCalledWith(META.id)
    cleanup()
    const failing = render(live({ phase: 'preparing', block: { args: PartialArguments.EMPTY } }, builds, open, 'f'))
    failing.rerender(live({ phase: 'result', block: { isError: true, content: [] } }, builds, open, 'f'))
    expect(builds.call('f')!.phase).toBe('failed')
    cleanup()
    render(live({ phase: 'result', block: { isError: false, content: [], meta: META } }, builds, open, 'old'))
    expect(builds.call('old')).toBeUndefined()
  })

  it('reports its call\'s turn, and leaves the call abandoned when it unmounts before the call ends', () => {
    const { builds, openCall } = registry()
    const broken = render(live({ phase: 'preparing', block: { args: PartialArguments.EMPTY, turn: 2 } }, builds, vi.fn(), 'broken'))
    expect(builds.call('broken')!.turn).toBe(2)
    // The transcript drops the call of the broken request; the retried request's call takes over.
    broken.unmount()
    render(live({ phase: 'preparing', block: { args: PartialArguments.EMPTY, turn: 2 } }, builds, vi.fn(), 'retry'))
    expect([builds.call('broken'), builds.call('retry')!.supersedes]).toEqual([undefined, ['broken']])
    expect(openCall).toHaveBeenLastCalledWith(builds.call('retry'))
  })
})
