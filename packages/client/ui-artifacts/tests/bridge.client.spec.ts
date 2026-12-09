/** The parent side of the frame channel validates frame messages, saves page storage, and echoes it to sibling frames. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FrameHub, parseInput, READ_ONLY_ASK_ERROR, safeLink, type FrameAccess, type FrameDiagnostic } from '../src/client/frame/bridge.ts'

const open: MessagePort[] = []
afterEach(() => { for (const port of open.splice(0)) port.close() })

/**
 * A stand-in frame window that keeps the port the hub hands over. The request to forward canvas input is counted in
 * `forwarding` rather than listed with the other messages.
 */
function frame() {
  const received: unknown[] = []
  const state = { forwarding: 0 }
  let port: MessagePort | undefined
  const postMessage = vi.fn((message: unknown, _origin: string, transfer?: Transferable[]) => {
    const given = transfer?.[0] as MessagePort
    port = given
    open.push(given)
    given.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data.type === 'forward-input') state.forwarding += 1
      else received.push(event.data)
    }
    expect(message).toMatchObject({ type: 'dsh-artifact-port' })
  })
  const target: Pick<Window, 'postMessage'> = { postMessage: postMessage as Window['postMessage'] }
  return { postMessage, target: target as Window, received, state, send: (data: unknown) => { port!.postMessage(data) } }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function handlers() {
  const diagnostics: FrameDiagnostic[] = []
  const links: string[] = []
  const onDiagnostic = (diagnostic: FrameDiagnostic) => { diagnostics.push(diagnostic) }
  const onOpenLink = (url: string) => { links.push(url) }
  const onAsk = vi.fn(async (prompt: string) => {
    if (prompt === 'refuse') throw new Error('declined')
    if (prompt === 'odd') throw 'odd' as string | Error
    return `answer to ${prompt}`
  })
  const onPageSize = vi.fn()
  const onInput = vi.fn()
  const access: FrameAccess = { mode: 'interactive', handlers: { onDiagnostic, onOpenLink, onAsk, onPageSize, onInput } }
  return { diagnostics, links, onAsk, onPageSize, onInput, access }
}

it('passes valid content height reports to the owner and drops those of a read-only frame', async () => {
  const hub = new FrameHub({ writeStorage: async () => {} })
  const a = frame()
  const ha = handlers()
  hub.connect('art_1', a.target, 'n', ha.access)
  a.send({ type: 'size', height: 2400, viewport: 800 })
  a.send({ type: 'size', height: -1, viewport: 800 })
  a.send({ type: 'size', height: 2400, viewport: Number.POSITIVE_INFINITY })
  a.send({ type: 'size', height: '2400', viewport: 800 })
  a.send({ type: 'size', viewport: 800 })
  a.send({ type: 'size', height: 2400 })
  const b = frame()
  hub.connect('art_1', b.target, 'm', { mode: 'read-only' })
  b.send({ type: 'size', height: 10, viewport: 5 })
  await settle()
  expect(ha.onPageSize.mock.calls).toEqual([[{ height: 2400, viewport: 800 }]])
  expect(b.received).toEqual([])
})

it('hands the nonce and a port to the frame, saves storage writes, and echoes them to the other frames of the artifact', async () => {
  const writeStorage = vi.fn(async () => {})
  const hub = new FrameHub({ writeStorage })
  const a = frame(); const b = frame(); const other = frame()
  const ha = handlers()
  const linkA = hub.connect('art_1', a.target, 'n1', ha.access)
  hub.connect('art_1', b.target, 'n2', handlers().access)
  hub.connect('art_2', other.target, 'n3', handlers().access)
  expect(a.postMessage).toHaveBeenCalledWith({ type: 'dsh-artifact-port', nonce: 'n1' }, '*', [expect.any(MessagePort)])
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'v' }, { key: 'gone', value: null }] })
  await settle()
  expect(writeStorage).toHaveBeenCalledWith('art_1', [{ key: 'k', value: 'v' }, { key: 'gone', value: null }])
  expect(b.received).toEqual([{ type: 'storage-changed', key: 'k', value: 'v' }, { type: 'storage-changed', key: 'gone', value: null }])
  expect(a.received).toEqual([{ type: 'storage-saved', seq: 1 }])
  expect(other.received).toEqual([])
  linkA.disconnect()
  a.send({ type: 'storage', seq: 2, writes: [{ key: 'late', value: '1' }] })
  await settle()
  expect(writeStorage).toHaveBeenCalledTimes(1)
})

it('keeps a read-only frame from saving storage, asking the model, opening links, and reporting problems', async () => {
  const writeStorage = vi.fn(async () => {})
  const hub = new FrameHub({ writeStorage })
  const release = hub.retain('art_1')
  hub.seed('art_1', { k: 'host' })
  const a = frame(); const preview = frame()
  const ha = handlers()
  hub.connect('art_1', a.target, 'n', ha.access)
  const link = hub.connect('art_1', preview.target, 'p', { mode: 'read-only' })
  expect(preview.postMessage).toHaveBeenCalledWith({ type: 'dsh-artifact-port', nonce: 'p' }, '*', [expect.any(MessagePort)])
  preview.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'preview' }] })
  preview.send({ type: 'storage', seq: 2, writes: 'malformed' })
  preview.send({ type: 'diagnostic', level: 'error', message: 'boom' })
  preview.send({ type: 'open-link', url: 'https://example.com/' })
  preview.send({ type: 'ask', id: 1, prompt: 'hi' })
  preview.send({ type: 'ask', prompt: 'no id' })
  await settle()
  expect(writeStorage).not.toHaveBeenCalled()
  expect(hub.storage('art_1')).toEqual({ k: 'host' })
  expect(a.received).toEqual([])
  expect(ha.diagnostics).toEqual([])
  expect(ha.links).toEqual([])
  expect(ha.onAsk).not.toHaveBeenCalled()
  expect(preview.received).toEqual([
    { type: 'storage-saved', seq: 1 },
    { type: 'ask-result', id: 1, ok: false, error: READ_ONLY_ASK_ERROR },
  ])
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'saved' }] })
  await settle()
  expect(writeStorage).toHaveBeenCalledWith('art_1', [{ key: 'k', value: 'saved' }])
  expect(preview.received.at(-1)).toEqual({ type: 'storage-changed', key: 'k', value: 'saved' })
  const inspected = link.inspect(1, 2)
  await vi.waitFor(() => { expect(preview.received.at(-1)).toEqual({ type: 'inspect', id: 1, x: 1, y: 2 }) })
  preview.send({ type: 'inspected', id: 1, scrollX: 0, scrollY: 0 })
  expect(await inspected).toEqual({ scrollX: 0, scrollY: 0 })
  link.disconnect()
  release()
})

it('reports malformed writes and refused saves, and does not echo a refused save', async () => {
  const hub = new FrameHub({ writeStorage: async () => { throw new Error('quota') } })
  const a = frame(); const b = frame()
  const ha = handlers()
  hub.connect('art_1', a.target, 'n', ha.access)
  hub.connect('art_1', b.target, 'm', handlers().access)
  for (const writes of [undefined, [], [{ key: 1, value: 'x' }], [{ key: 'k', value: 2 }], [null], [{ key: 'k' }], Array.from({ length: 1001 }, () => ({ key: 'k', value: 'v' }))]) {
    a.send({ type: 'storage', seq: 1, ...writes === undefined ? {} : { writes } })
  }
  for (const seq of [undefined, 0, 1.5, '1']) a.send({ type: 'storage', ...seq === undefined ? {} : { seq }, writes: [{ key: 'k', value: 'v' }] })
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'v' }] })
  await settle()
  expect(ha.diagnostics.slice(0, 11).every(d => d.message === 'The page sent a malformed storage write.')).toBe(true)
  expect(ha.diagnostics[11]).toEqual({ level: 'error', message: 'Page data was not saved: quota' })
  expect(a.received).toEqual([{ type: 'storage-saved', seq: 1 }])
  expect(b.received).toEqual([])
})

it('keeps well-formed diagnostics and safe links and drops everything else', async () => {
  const hub = new FrameHub({ writeStorage: async () => {} })
  const a = frame()
  const ha = handlers()
  hub.connect('art_1', a.target, 'n', ha.access)
  for (const data of [
    null, 'text', { kind: 'x' }, { type: 'ready' }, { type: 'unknown' },
    { type: 'diagnostic', level: 'warning', message: 'w', source: 's', line: 3 },
    { type: 'diagnostic', level: 'other', message: 'x'.repeat(3000), line: 1.5 },
    { type: 'diagnostic', message: '' },
    { type: 'diagnostic' },
    { type: 'open-link', url: 'https://example.com/a' },
    { type: 'open-link', url: 'javascript:alert(1)' },
    { type: 'open-link', url: 'https://user:pw@example.com/' },
    { type: 'open-link', url: 3 },
  ]) a.send(data)
  await settle()
  expect(ha.diagnostics).toEqual([
    { level: 'warning', message: 'w', source: 's', line: 3 },
    { level: 'error', message: 'x'.repeat(2000) },
  ])
  expect(ha.links).toEqual(['https://example.com/a'])
})

it('reports a non-Error refusal and skips echoes when every frame left during the save', async () => {
  let release!: () => void
  const hub = new FrameHub({ writeStorage: () => new Promise<void>((resolve) => { release = resolve }) })
  const a = frame()
  const ha = handlers()
  const link = hub.connect('art_1', a.target, 'n', ha.access)
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'v' }] })
  await settle()
  link.disconnect()
  release()
  await settle()
  const refusing = new FrameHub({ writeStorage: async () => { throw 'quota' as string | Error } })
  const b = frame()
  const hb = handlers()
  refusing.connect('art_1', b.target, 'n', hb.access)
  b.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'v' }] })
  await settle()
  expect(hb.diagnostics).toEqual([{ level: 'error', message: 'Page data was not saved: quota' }])
})

it('accepts only absolute http and https links without credentials', () => {
  expect(safeLink('http://example.com')).toBe('http://example.com/')
  expect(safeLink('not a url')).toBeUndefined()
  expect(safeLink('file:///etc/passwd')).toBeUndefined()
  expect(safeLink('https://a@example.com')).toBeUndefined()
})

it('asks the frame about a point and settles unanswered, malformed, and closed inspections', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const link = hub.connect('art_1', a.target, 'n', handlers().access)
    const answered = link.inspect(5, 6)
    await vi.waitFor(() => { expect(a.received).toEqual([{ type: 'inspect', id: 1, x: 5, y: 6 }]) })
    a.send({ type: 'inspected', id: 99, scrollX: 0, scrollY: 0 })
    a.send({ type: 'inspected', scrollX: 0, scrollY: 0 })
    a.send({ type: 'inspected', id: 1, selector: 'body > h1', snippet: 'Todo'.repeat(100), scrollX: 0, scrollY: 40 })
    expect(await answered).toEqual({ selector: 'body > h1', snippet: 'Todo'.repeat(50), scrollX: 0, scrollY: 40 })
    const malformed = link.inspect(1, 1)
    await vi.waitFor(() => { expect(a.received).toHaveLength(2) })
    a.send({ type: 'inspected', id: 2, selector: '', snippet: '', scrollX: Number.NaN, scrollY: 0 })
    expect(await malformed).toBeUndefined()
    const noScrollY = link.inspect(1, 1)
    await vi.waitFor(() => { expect(a.received).toHaveLength(3) })
    a.send({ type: 'inspected', id: 3, scrollX: 0, scrollY: 'top' })
    expect(await noScrollY).toBeUndefined()
    const bare = link.inspect(1, 1)
    await vi.waitFor(() => { expect(a.received).toHaveLength(4) })
    a.send({ type: 'inspected', id: 4, selector: '', scrollX: 1, scrollY: 2 })
    expect(await bare).toEqual({ scrollX: 1, scrollY: 2 })
    const late = link.inspect(1, 1)
    vi.advanceTimersByTime(1000)
    expect(await late).toBeUndefined()
    const closed = link.inspect(1, 1)
    link.disconnect()
    expect(await closed).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('passes page requests to the owner and answers with the result or the refusal', async () => {
  const hub = new FrameHub({ writeStorage: async () => {} })
  const a = frame()
  const ha = handlers()
  const link = hub.connect('art_1', a.target, 'n', ha.access)
  a.send({ type: 'ask', prompt: 'no id' })
  a.send({ type: 'ask', id: 1, prompt: 'hi' })
  a.send({ type: 'ask', id: 2, prompt: 'refuse' })
  a.send({ type: 'ask', id: 3, prompt: 'odd' })
  a.send({ type: 'ask', id: 4, prompt: 7 })
  a.send({ type: 'ask', id: 5, prompt: 'x'.repeat(100_001) })
  await settle()
  expect(ha.onAsk.mock.calls.map(call => call[0])).toEqual(['hi', 'refuse', 'odd'])
  expect(a.received).toEqual(expect.arrayContaining([
    { type: 'ask-result', id: 1, ok: true, text: 'answer to hi' },
    { type: 'ask-result', id: 2, ok: false, error: 'declined' },
    { type: 'ask-result', id: 3, ok: false, error: 'odd' },
    { type: 'ask-result', id: 4, ok: false, error: 'The request must be text of at most 100000 characters.' },
    { type: 'ask-result', id: 5, ok: false, error: 'The request must be text of at most 100000 characters.' },
  ]))
  expect(a.received).toHaveLength(5)
  let release!: (text: string) => void
  ha.onAsk.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  a.send({ type: 'ask', id: 6, prompt: 'slow' })
  await settle()
  link.disconnect()
  release('too late')
  await settle()
  expect(a.received).toHaveLength(5)
})

it('saves one batch at a time per artifact, merges a frame\'s writes meanwhile, and echoes in save order', async () => {
  const saves: { writes: unknown; release: () => void }[] = []
  const writeStorage = vi.fn((_artifact: string, writes: unknown) => new Promise<void>((resolve) => {
    saves.push({ writes, release: resolve })
  }))
  const hub = new FrameHub({ writeStorage })
  const release = hub.retain('art_1')
  hub.seed('art_1', { k: '0' })
  const a = frame(); const b = frame()
  hub.connect('art_1', a.target, 'n', handlers().access)
  hub.connect('art_1', b.target, 'm', handlers().access)
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: '1' }] })
  await settle()
  b.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: '2' }] })
  b.send({ type: 'storage', seq: 2, writes: [{ key: 'x', value: 'y' }, { key: 'k', value: '3' }] })
  await settle()
  hub.seed('art_1', { stale: 'read' })
  expect(saves).toHaveLength(1)
  saves[0]!.release()
  await settle()
  expect(saves.map(save => save.writes)).toEqual([[{ key: 'k', value: '1' }], [{ key: 'x', value: 'y' }, { key: 'k', value: '3' }]])
  expect(b.received).toEqual([{ type: 'storage-changed', key: 'k', value: '1' }])
  saves[1]!.release()
  await settle()
  expect(a.received).toEqual([
    { type: 'storage-saved', seq: 1 }, { type: 'storage-changed', key: 'x', value: 'y' }, { type: 'storage-changed', key: 'k', value: '3' },
  ])
  expect(b.received.at(-1)).toEqual({ type: 'storage-saved', seq: 2 })
  expect(hub.storage('art_1')).toEqual({ k: '3', x: 'y' })
  hub.seed('art_1', { k: 'host' })
  expect(hub.storage('art_1')).toEqual({ k: 'host' })
  release()
  release()
  expect(hub.storage('art_1')).toEqual({})
})

it('keeps storage while a save runs after every view released it, and forgets seeds no view keeps', async () => {
  let finish!: () => void
  const hub = new FrameHub({ writeStorage: () => new Promise<void>((resolve) => { finish = resolve }) })
  hub.seed('art_1', { k: 'v' })
  expect(hub.storage('art_1')).toEqual({})
  const release = hub.retain('art_1')
  const second = hub.retain('art_1')
  const a = frame()
  hub.connect('art_1', a.target, 'n', handlers().access)
  a.send({ type: 'storage', seq: 1, writes: [{ key: 'k', value: 'w' }] })
  await settle()
  release()
  second()
  expect(hub.storage('art_1')).toEqual({})
  finish()
  await settle()
  expect(hub.storage('art_1')).toEqual({})
  const again = hub.retain('art_1')
  hub.seed('art_1', { k: 'v' })
  hub.retain('art_2')()
  expect(hub.storage('art_1')).toEqual({ k: 'v' })
  again()
})

it('tells interactive and read-only frames the application theme and the board viewport until their channel closes', async () => {
  const hub = new FrameHub({ writeStorage: vi.fn(async () => {}) })
  const a = frame(); const preview = frame()
  const link = hub.connect('art_1', a.target, 'n1', handlers().access)
  const previewLink = hub.connect('art_1', preview.target, 'n2', { mode: 'read-only' })
  link.theme('dark')
  link.viewport({ width: 1280, height: 800 })
  previewLink.theme('light')
  previewLink.viewport(null)
  await settle()
  expect(a.received).toEqual([{ type: 'theme', theme: 'dark' }, { type: 'viewport', viewport: { width: 1280, height: 800 } }])
  expect(preview.received).toEqual([{ type: 'theme', theme: 'light' }, { type: 'viewport', viewport: null }])
  link.disconnect()
  link.theme('light')
  link.viewport(null)
  await settle()
  expect(a.received).toHaveLength(2)
})

describe('forwarded canvas input', () => {
  const key = { key: '=', code: 'Equal', shiftKey: false, ctrlKey: true, metaKey: false, altKey: false, repeat: false }
  const wheel = { clientX: 10, clientY: 20, deltaX: 0, deltaY: -3, deltaMode: 0, ctrlKey: true, metaKey: false, shiftKey: false }

  it('asks only interactive frames to forward input, and passes valid key, wheel, and pan messages to the owner', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const ha = handlers()
    hub.connect('art_1', a.target, 'n', ha.access)
    const preview = frame()
    hub.connect('art_1', preview.target, 'p', { mode: 'read-only' })
    a.send({ type: 'key', phase: 'down', ...key })
    a.send({ type: 'key', phase: 'up', ...key, key: ' ', code: 'Space', ctrlKey: false })
    a.send({ type: 'key', phase: 'down', ...key, repeat: true })
    a.send({ type: 'key', phase: 'up', ...key })
    a.send({ type: 'key', phase: 'up', ...key, key: '-', code: 'Minus', ctrlKey: false })
    a.send({ type: 'wheel', ...wheel })
    a.send({ type: 'wheel', ...wheel, deltaMode: 2, deltaY: 10_000, clientX: -1_000_000 })
    a.send({ type: 'pan', phase: 'start', screenX: 1, screenY: 2 })
    a.send({ type: 'pan', phase: 'move', screenX: 3.5, screenY: -4 })
    a.send({ type: 'pan', phase: 'end', screenX: 3.5, screenY: -4 })
    await settle()
    expect(a.state.forwarding).toBe(1)
    expect(preview.state.forwarding).toBe(0)
    expect(ha.onInput.mock.calls.map(([input]: unknown[]) => input)).toEqual([
      { kind: 'key', phase: 'down', ...key },
      { kind: 'key', phase: 'up', ...key, key: ' ', code: 'Space', ctrlKey: false },
      { kind: 'key', phase: 'down', ...key, repeat: true },
      { kind: 'key', phase: 'up', ...key },
      { kind: 'key', phase: 'up', ...key, key: '-', code: 'Minus', ctrlKey: false },
      { kind: 'wheel', ...wheel },
      { kind: 'wheel', ...wheel, deltaMode: 2, deltaY: 10_000, clientX: -1_000_000 },
      { kind: 'pan', phase: 'start', screenX: 1, screenY: 2 },
      { kind: 'pan', phase: 'move', screenX: 3.5, screenY: -4 },
      { kind: 'pan', phase: 'end', screenX: 3.5, screenY: -4 },
    ])
  })

  it('drops malformed and out-of-range input, keys that are no canvas shortcut, repeated releases, and releases of keys other than Space and zoom keys', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const ha = handlers()
    hub.connect('art_1', a.target, 'n', ha.access)
    const malformed: unknown[] = [
      { type: 'key', phase: 'down', ...key, key: 'a', code: 'KeyA', ctrlKey: false },
      { type: 'key', phase: 'down', ...key, key: 'w', code: 'KeyW' },
      { type: 'key', phase: 'up', ...key, key: 'Escape', code: 'Escape', ctrlKey: false },
      { type: 'key', phase: 'up', ...key, key: 'v', code: 'KeyV', ctrlKey: false },
      { type: 'key', phase: 'up', ...key, repeat: true },
      { type: 'key', phase: 'down', ...key, repeat: 'true' },
      { type: 'key', phase: 'down', ...key, repeat: undefined },
      { type: 'key', phase: 'press', ...key },
      { type: 'key', ...key },
      { type: 'key', phase: 'down', ...key, key: 'x'.repeat(33) },
      { type: 'key', phase: 'down', ...key, code: 'x'.repeat(33) },
      { type: 'key', phase: 'down', ...key, key: 61 },
      { type: 'key', phase: 'down', ...key, code: undefined },
      { type: 'key', phase: 'down', ...key, shiftKey: 'false' },
      { type: 'key', phase: 'down', ...key, ctrlKey: 1 },
      { type: 'key', phase: 'down', ...key, metaKey: null },
      { type: 'key', phase: 'down', ...key, altKey: undefined },
      { type: 'wheel', ...wheel, clientX: Number.NaN },
      { type: 'wheel', ...wheel, clientY: 1_000_001 },
      { type: 'wheel', ...wheel, deltaX: Number.POSITIVE_INFINITY },
      { type: 'wheel', ...wheel, deltaY: -10_001 },
      { type: 'wheel', ...wheel, deltaY: '3' },
      { type: 'wheel', ...wheel, deltaMode: 3 },
      { type: 'wheel', ...wheel, deltaMode: '0' },
      { type: 'wheel', ...wheel, ctrlKey: 'yes' },
      { type: 'wheel', ...wheel, metaKey: undefined },
      { type: 'wheel', ...wheel, shiftKey: 0 },
      { type: 'wheel' },
      { type: 'pan', phase: 'drag', screenX: 1, screenY: 1 },
      { type: 'pan', phase: 'move', screenX: 2e6, screenY: 1 },
      { type: 'pan', phase: 'move', screenX: 1 },
      { type: 'pan' },
    ]
    for (const message of malformed) a.send(message)
    await settle()
    expect(ha.onInput).not.toHaveBeenCalled()
    expect(ha.diagnostics).toEqual([])
    expect(parseInput({ type: 'other' })).toBeUndefined()
  })

  it('drops input from a read-only frame, such as a library thumbnail', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const ha = handlers()
    hub.connect('art_1', frame().target, 'n', ha.access)
    const preview = frame()
    hub.connect('art_1', preview.target, 'p', { mode: 'read-only' })
    preview.send({ type: 'key', phase: 'down', ...key })
    preview.send({ type: 'wheel', ...wheel })
    preview.send({ type: 'pan', phase: 'start', screenX: 1, screenY: 2 })
    await settle()
    expect(ha.onInput).not.toHaveBeenCalled()
    expect(preview.received).toEqual([])
  })
})

describe('build units', () => {
  const unit = { id: '1.0:h1', kind: 'heading', x: 80, y: 168, width: 600, height: 84, text: 37, digest: '0a1b2c3d' }

  it('passes validated unit batches to the frame\'s build handlers and reports malformed ones', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const onUnits = vi.fn()
    const onMalformed = vi.fn()
    hub.connect('art_1', a.target, 'n', { mode: 'read-only' }, { onUnits, onMalformed })
    a.send({ type: 'units', units: [unit], removed: ['0:nav'] })
    a.send({ type: 'units', units: [{ ...unit, x: Number.NaN }], removed: [] })
    a.send({ type: 'units', units: [{ ...unit, kind: 'script' }], removed: [] })
    a.send({ type: 'units', removed: [] })
    await settle()
    expect(onUnits.mock.calls).toEqual([[{ units: [unit], removed: ['0:nav'] }]])
    expect(onMalformed).toHaveBeenCalledTimes(3)
  })

  it('drops the units of a frame without build handlers', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const ha = handlers()
    hub.connect('art_1', a.target, 'n', ha.access)
    a.send({ type: 'units', units: [unit], removed: [] })
    await settle()
    expect(ha.diagnostics).toEqual([])
  })

  it('sends draft text, placeholders, reveals, and the end of the build to the frame', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const link = hub.connect('art_1', a.target, 'n', { mode: 'read-only' }, { onUnits: vi.fn(), onMalformed: vi.fn() })
    link.draft({ html: '<h1>Hi', styles: { 'a.css': 'h1{}' }, fonts: '', scripts: {} })
    link.skeleton(['1.0:h1'])
    link.reveal([{ id: '1.0:h1', ms: 300 }])
    link.endBuild()
    await settle()
    expect(a.received).toEqual([
      { type: 'draft', html: '<h1>Hi', styles: { 'a.css': 'h1{}' }, fonts: '', scripts: {} },
      { type: 'build-skeleton', units: ['1.0:h1'] },
      { type: 'build-reveal', units: [{ id: '1.0:h1', ms: 300 }] },
      { type: 'build-end' },
    ])
  })
})

describe('scans', () => {
  const unit = { id: '1.0:h1', kind: 'heading', x: 80, y: 168, width: 600, height: 84, text: 37, digest: '0a1b2c3d' }

  it('asks the frame for its units and settles unanswered, malformed, and closed scans', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const link = hub.connect('art_1', a.target, 'n', { mode: 'read-only' })
    const answered = link.scan()
    const malformed = link.scan()
    await settle()
    expect(a.received).toEqual([{ type: 'build-scan', id: 1 }, { type: 'build-scan', id: 2 }])
    a.send({ type: 'scanned', id: 99, units: [unit] })
    a.send({ type: 'scanned', units: [unit] })
    a.send({ type: 'scanned', id: 1, units: [unit] })
    a.send({ type: 'scanned', id: 2 })
    expect(await answered).toEqual([unit])
    expect(await malformed).toBeUndefined()
    const closed = link.scan()
    link.disconnect()
    expect(await closed).toBeUndefined()
  })

  it('settles a scan the frame never answers after a second', async () => {
    vi.useFakeTimers()
    try {
      const hub = new FrameHub({ writeStorage: async () => {} })
      const link = hub.connect('art_1', frame().target, 'n', { mode: 'read-only' })
      const unanswered = link.scan()
      await vi.advanceTimersByTimeAsync(1000)
      expect(await unanswered).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes a read-only frame\'s page size to its build', async () => {
    const hub = new FrameHub({ writeStorage: async () => {} })
    const a = frame()
    const onPageSize = vi.fn()
    hub.connect('art_1', a.target, 'n', { mode: 'read-only' }, { onUnits: vi.fn(), onMalformed: vi.fn(), onPageSize })
    a.send({ type: 'size', height: 900, viewport: 800 })
    await settle()
    expect(onPageSize).toHaveBeenCalledWith({ height: 900, viewport: 800 })
  })
})
