/** Versioned storage, validation, conflicts, page storage, trash, and malformed records of the artifact store. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { applyEdits, checkPath } from '../src/edit.ts'
import { editBoards, layOutBoards, placeBoard, type BoardRequest } from '../src/boards.ts'
import { ArtifactStore, type LayoutReplacement, type StoreLimits, type VersionInput } from '../src/store.ts'
import type { ArtifactBoard, ArtifactBoardLayout } from '../src/types.ts'

const LIMITS: StoreLimits = { maxFiles: 4, maxFileBytes: 64, maxVersionBytes: 128, maxBoards: 2, storageQuotaBytes: 64 }
const AGENT = { kind: 'agent', sessionId: 's1', callId: 'c1' } as const

const board = (patch: Partial<ArtifactBoard> = {}): ArtifactBoard =>
  ({ id: 'main', name: 'Main', kind: 'html', entry: 'index.html', width: 390, height: 844, x: 0, y: 0, ...patch })

const input = (patch: Partial<VersionInput> = {}): VersionInput =>
  ({ title: 'Todo', boards: [board()], files: new Map([['index.html', '<h1>hi</h1>']]), author: AGENT, ...patch })

async function store(limits: StoreLimits = LIMITS): Promise<{ store: ArtifactStore; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'artifacts-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return { store: new ArtifactStore(root, limits), root }
}

describe('artifact store', () => {
  it('creates, publishes, and reads immutable versions', async () => {
    const { store: s } = await store()
    const changes: string[] = []
    s.onChange((id) => { changes.push(id) })
    const { artifact } = await s.create(input({ note: ' first ' }), { sessionId: 's1', workspace: '/w' })
    expect(artifact).toMatchObject({ title: 'Todo', head: 1, boards: 1, kinds: ['html'], sessionId: 's1', workspace: '/w', pinned: false })
    const { version } = await s.publish(artifact.id, 1, base => ({ ...input(), files: new Map([...base.files, ['app.css', 'h1{}']]), title: 'Todo 2' }))
    expect(version).toMatchObject({ version: 2, title: 'Todo 2' })
    expect(version.files.map(file => file.path)).toEqual(['app.css', 'index.html'])
    expect((await s.snapshot(artifact.id, 1)).files).toEqual([{ path: 'index.html', text: '<h1>hi</h1>' }])
    expect((await s.get(artifact.id))?.head).toBe(2)
    expect((await s.versions(artifact.id)).map(summary => summary.version)).toEqual([2, 1])
    expect((await s.versions(artifact.id))[1]?.note).toBe('first')
    expect(changes).toEqual([artifact.id, artifact.id])
  })

  it('stores identical file contents once', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input(), {})
    await s.publish(artifact.id, 1, () => input({ title: 'Renamed' }))
    const shards = await readdir(join(root, 'blobs'))
    expect(shards).toHaveLength(1)
  })

  it('refuses a stale base version and keeps the newest', async () => {
    const { store: s } = await store()
    const { artifact } = await s.create(input(), {})
    await s.publish(artifact.id, 1, () => input())
    await expect(s.publish(artifact.id, 1, () => input())).rejects.toMatchObject({ code: 'ARTIFACT_VERSION_CONFLICT' })
    expect((await s.get(artifact.id))?.head).toBe(2)
  })

  it('serializes concurrent publishes from the same base so exactly one wins', async () => {
    const { store: s } = await store()
    const { artifact } = await s.create(input(), {})
    const outcomes = await Promise.allSettled([s.publish(artifact.id, 1, () => input()), s.publish(artifact.id, 1, () => input())])
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('validates paths, sizes, and boards before writing anything', async () => {
    const { store: s } = await store()
    const cases: [Partial<VersionInput>, string][] = [
      [{ title: ' ' }, 'ARTIFACT_INVALID_REQUEST'],
      [{ files: new Map([['../x.html', 'x']]) }, 'ARTIFACT_INVALID_REQUEST'],
      [{ files: new Map([['index.html', 'x'.repeat(65)]]) }, 'ARTIFACT_TOO_LARGE'],
      [{ files: new Map(['a', 'b', 'c', 'd', 'e'].map(name => [`${name}.html`, 'x'])) }, 'ARTIFACT_TOO_LARGE'],
      [{ files: new Map(['a', 'b', 'c'].map(name => [`${name}.html`, 'x'.repeat(50)])) }, 'ARTIFACT_TOO_LARGE'],
      [{ boards: [] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board(), board({ id: 'b' }), board({ id: 'c' })] }, 'ARTIFACT_TOO_LARGE'],
      [{ boards: [board(), board()] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ id: 'Main' })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ entry: 'missing.html' })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ kind: 'svg' })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ width: 119 })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ height: 4097 })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ x: 100_001 })] }, 'ARTIFACT_INVALID_REQUEST'],
      [{ boards: [board({ name: '' })] }, 'ARTIFACT_INVALID_REQUEST'],
    ]
    for (const [patch, code] of cases) await expect(s.create(input(patch), {})).rejects.toMatchObject({ code })
    expect(await s.list()).toEqual([])
  })

  it('accepts exact limits', async () => {
    const { store: s } = await store()
    const files = new Map([['index.html', 'x'.repeat(64)], ['b.css', 'x'.repeat(64)]])
    await expect(s.create(input({ files }), {})).resolves.toBeDefined()
  })

  it('reports missing artifacts and versions', async () => {
    const { store: s } = await store()
    await expect(s.snapshot('art_zz_0000000a')).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(s.publish('nope', 1, () => input())).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    const { artifact } = await s.create(input(), {})
    await expect(s.version(artifact.id, 2)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(s.version(artifact.id, 0)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
  })

  it('keeps page storage across versions and enforces its quota', async () => {
    const { store: s } = await store()
    const { artifact } = await s.create(input(), {})
    expect(await s.readStorage(artifact.id)).toEqual({})
    await s.writeStorage(artifact.id, [{ key: 'todos', value: '[1]' }, { key: 'tmp', value: 'x' }, { key: 'tmp', value: null }])
    await s.publish(artifact.id, 1, () => input())
    expect(await s.readStorage(artifact.id)).toEqual({ todos: '[1]' })
    await expect(s.writeStorage(artifact.id, [{ key: 'big', value: 'x'.repeat(64) }])).rejects.toMatchObject({ code: 'ARTIFACT_TOO_LARGE' })
    expect(await s.readStorage(artifact.id)).toEqual({ todos: '[1]' })
    await s.writeStorage(artifact.id, [{ key: '__proto__', value: 'p' }, { key: 'constructor', value: 'c' }])
    const stored = await s.readStorage(artifact.id)
    expect(Object.entries(stored)).toEqual([['todos', '[1]'], ['__proto__', 'p'], ['constructor', 'c']])
    expect(Object.getPrototypeOf(stored)).toBe(Object.prototype)
  })

  it('reads damaged page storage as empty', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input(), {})
    for (const text of ['["a"]', '{"a":1}', 'null', '{"a":"b"']) {
      await writeFile(join(root, 'items', artifact.id, 'storage.json'), text)
      expect(await s.readStorage(artifact.id)).toEqual({})
    }
  })

  it('pins, then moves an artifact to the trash', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input(), {})
    expect((await s.setPinned(artifact.id, true)).pinned).toBe(true)
    expect(await s.remove(artifact.id)).toBe(true)
    expect(await s.remove(artifact.id)).toBe(false)
    expect(await s.remove('../etc')).toBe(false)
    expect(await s.list()).toEqual([])
    expect(await readdir(join(root, 'trash'))).toHaveLength(1)
  })

  it('lists the most recently updated first and skips malformed records', async () => {
    const { store: s, root } = await store()
    const first = await s.create(input({ title: 'A' }), {})
    await new Promise(resolve => setTimeout(resolve, 2))
    await s.create(input({ title: 'B' }), {})
    await new Promise(resolve => setTimeout(resolve, 2))
    await s.publish(first.artifact.id, 1, () => input({ title: 'A2' }))
    expect((await s.list()).map(artifact => artifact.title)).toEqual(['A2', 'B'])
    await writeFile(join(root, 'items', first.artifact.id, 'artifact.json'), 'not json')
    expect((await s.list()).map(artifact => artifact.title)).toEqual(['B'])
  })
})

describe('artifact board layout', () => {
  const pair = (): VersionInput => input({ boards: [board(), board({ id: 'side', name: 'Side', x: 500 })] })
  const replacing = (board: string, values: Partial<Omit<LayoutReplacement, 'board'>>): LayoutReplacement =>
    ({ board, position: false, width: false, height: false, ...values })
  const placed = (boards: readonly ArtifactBoard[], layout: readonly ArtifactBoardLayout[]) =>
    boards.map(entry => placeBoard(entry, layout.find(candidate => candidate.board === entry.id)))
  const positions = async (s: ArtifactStore, id: string, version?: number) => {
    const { version: stored, layout } = await s.snapshot(id, version)
    return placed(stored.boards, layout).map(entry => [entry.id, entry.x, entry.y])
  }
  const sizes = async (s: ArtifactStore, id: string) => {
    const { version: stored, layout } = await s.snapshot(id)
    return placed(stored.boards, layout).map(entry => [entry.id, entry.width, entry.height])
  }
  const move = async (s: ArtifactStore, id: string, board: string, x: number, y: number) =>
    await s.arrange(id, [{ board, x, y }])

  it('keeps moved positions for every version without publishing one, and across reopening', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(pair(), {})
    const changes: string[] = []
    s.onChange((id) => { changes.push(id) })
    await new Promise(resolve => setTimeout(resolve, 2))
    expect(await move(s, artifact.id, 'side', 40, -900)).toEqual([{ board: 'side', x: 40, y: -900 }])
    expect(await move(s, artifact.id, 'main', 1, 2)).toEqual([{ board: 'main', x: 1, y: 2 }, { board: 'side', x: 40, y: -900 }])
    expect(changes).toEqual([artifact.id, artifact.id])
    const record = await s.get(artifact.id)
    expect(record?.head).toBe(1)
    expect(record?.updatedAt).toBe(artifact.updatedAt)
    expect([artifact.layoutRevision, record?.layoutRevision]).toEqual([0, 2])
    expect(await s.versions(artifact.id)).toHaveLength(1)
    const later = await s.create(input({ title: 'Later' }), {})
    await new Promise(resolve => setTimeout(resolve, 2))
    await move(s, artifact.id, 'main', 1, 2)
    expect((await s.list()).map(entry => entry.id)).toEqual([later.artifact.id, artifact.id])
    expect(await positions(s, artifact.id)).toEqual([['main', 1, 2], ['side', 40, -900]])
    expect((await s.version(artifact.id)).boards.map(entry => entry.x)).toEqual([0, 500])
    expect(JSON.parse(await readFile(join(root, 'items', artifact.id, 'layout.json'), 'utf8'))).toEqual([{ board: 'main', x: 1, y: 2 }, { board: 'side', x: 40, y: -900 }])

    const reopened = new ArtifactStore(root, LIMITS)
    expect(await positions(reopened, artifact.id)).toEqual([['main', 1, 2], ['side', 40, -900]])
    await reopened.publish(artifact.id, 1, base => ({ ...pair(), boards: base.version.boards, title: 'Next' }))
    expect(await positions(reopened, artifact.id)).toEqual([['main', 1, 2], ['side', 40, -900]])
    expect(await positions(reopened, artifact.id, 1)).toEqual([['main', 1, 2], ['side', 40, -900]])
  })

  it('ignores the position of a board a version lacks and applies it again when the board returns', async () => {
    const { store: s } = await store()
    const { artifact } = await s.create(pair(), {})
    await move(s, artifact.id, 'side', 7, 8)
    await s.publish(artifact.id, 1, () => input())
    expect(await positions(s, artifact.id)).toEqual([['main', 0, 0]])
    expect(await s.layout(artifact.id)).toEqual([{ board: 'side', x: 7, y: 8 }])
    await expect(move(s, artifact.id, 'side', 1, 1)).rejects.toThrow('Version 2 has no board "side".')
    await s.publish(artifact.id, 2, () => pair())
    expect(await positions(s, artifact.id)).toEqual([['main', 0, 0], ['side', 7, 8]])
  })

  it('drops the positions of boards a new version places explicitly', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(pair(), {})
    const unplaced = await s.publish(artifact.id, 1, () => ({ ...pair(), replaces: [replacing('side', { position: true })] }))
    expect(await readdir(join(root, 'items', artifact.id))).not.toContain('layout.json')
    expect(unplaced.artifact.layoutRevision).toBe(0)
    await move(s, artifact.id, 'main', 3, 3)
    await move(s, artifact.id, 'side', 9, 9)
    const placed = await s.publish(artifact.id, 2, () => ({ ...pair(), replaces: [replacing('side', { position: true }), replacing('gone', { position: true }), replacing('main', {})] }))
    expect(placed.artifact.layoutRevision).toBe(3)
    expect((await s.get(artifact.id))?.layoutRevision).toBe(3)
    expect(await s.layout(artifact.id)).toEqual([{ board: 'main', x: 3, y: 3 }])
    expect(await positions(s, artifact.id)).toEqual([['main', 3, 3], ['side', 500, 0]])
  })

  it('shows the boards of an Agent\'s edit where they are laid out, with the user\'s values the edit keeps over them', async () => {
    const { store: s } = await store()
    const { artifact } = await s.create(pair(), {})
    await s.arrange(artifact.id, [{ board: 'main', x: 40, y: -900, width: 600 }, { board: 'side', height: 300 }])
    const page = { kind: 'html', entry: 'index.html' } as const
    const calls: BoardRequest[][] = [
      [{ id: 'main', name: 'Main', ...page, y: 5 }, { id: 'side', name: 'Side', ...page, width: 1000 }],
      [{ id: 'main', name: 'Main', ...page }, { id: 'next', name: 'Next', ...page }],
    ]
    const defaults = { width: 1280, height: 800, gap: 80 }
    for (const [index, boards] of calls.entries()) {
      const before = await s.snapshot(artifact.id)
      const shown = layOutBoards(boards, defaults, placed(before.version.boards, before.layout))
      await s.publish(artifact.id, index + 1, base => ({
        ...input(), ...editBoards(boards, defaults, { boards: base.version.boards, layout: base.layout }),
      }))
      const after = await s.snapshot(artifact.id)
      expect(placed(after.version.boards, after.layout)).toEqual(shown)
    }
    expect(await sizes(s, artifact.id)).toEqual([['main', 600, 844], ['next', 1280, 800]])
    expect(await positions(s, artifact.id)).toEqual([['main', 40, 5], ['next', 1580, 0]])
  })

  it('reads an artifact stored before board positions existed, then moves its boards', async () => {
    const { store: s, root } = await store()
    const id = 'art_old_0123abcd'
    const dir = join(root, 'items', id)
    await mkdir(join(dir, 'versions'), { recursive: true })
    const blob = (await s.create(input(), {})).version.files[0]!
    await writeFile(join(dir, 'artifact.json'), JSON.stringify({ id, title: 'Old', boards: 2, kinds: ['html'], head: 1, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1 }))
    await writeFile(join(dir, 'versions', '1.json'), JSON.stringify({
      artifact: id, version: 1, title: 'Old', boards: pair().boards, files: [blob], author: { kind: 'user' }, createdAt: 1,
    }))
    expect(await s.layout(id)).toEqual([])
    expect(await positions(s, id)).toEqual([['main', 0, 0], ['side', 500, 0]])
    expect((await s.get(id))?.layoutRevision).toBe(0)
    await move(s, id, 'side', 10, 20)
    expect(await positions(s, id)).toEqual([['main', 0, 0], ['side', 10, 20]])
    expect(await s.get(id)).toMatchObject({ head: 1, updatedAt: 1, layoutRevision: 1 })
  })

  it('keeps the turn of an Agent version and reads Agent versions stored before turns were recorded without one', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input({ author: { ...AGENT, turn: 3 } }), {})
    expect((await s.version(artifact.id, 1)).author).toEqual({ ...AGENT, turn: 3 })
    const id = 'art_old_0123abce'
    const dir = join(root, 'items', id)
    await mkdir(join(dir, 'versions'), { recursive: true })
    const blob = (await s.version(artifact.id, 1)).files[0]!
    await writeFile(join(dir, 'artifact.json'), JSON.stringify({ id, title: 'Old', boards: 1, kinds: ['html'], head: 2, pinned: false, openComments: 0, createdAt: 1, updatedAt: 1 }))
    for (const version of [1, 2]) {
      await writeFile(join(dir, 'versions', `${String(version)}.json`), JSON.stringify({
        artifact: id, version, title: 'Old', boards: [board()], files: [blob], author: AGENT, createdAt: version,
      }))
    }
    expect((await s.versions(id)).map(summary => summary.author)).toEqual([AGENT, AGENT])
    // A turn that is not a positive integer makes the version unreadable, like any malformed author.
    await writeFile(join(dir, 'versions', '2.json'), JSON.stringify({
      artifact: id, version: 2, title: 'Old', boards: [board()], files: [blob], author: { ...AGENT, turn: 0 }, createdAt: 2,
    }))
    await expect(s.version(id, 2)).rejects.toThrow('is unreadable')
  })

  it('keeps resized widths and heights with positions, replaces whole entries, and reads them over the version', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(pair(), {})
    // One list saves several boards in one write.
    expect(await s.arrange(artifact.id, [{ board: 'main', width: 1024 }, { board: 'side', x: 5, y: 6, height: 768 }]))
      .toEqual([{ board: 'main', width: 1024 }, { board: 'side', x: 5, y: 6, height: 768 }])
    expect((await s.get(artifact.id))?.layoutRevision).toBe(1)
    expect(await sizes(s, artifact.id)).toEqual([['main', 1024, 844], ['side', 390, 768]])
    expect(await positions(s, artifact.id)).toEqual([['main', 0, 0], ['side', 5, 6]])
    // An entry replaces the board's whole layout; one with only the board id drops it.
    expect(await s.arrange(artifact.id, [{ board: 'main', height: 600 }, { board: 'side', x: 5, y: 6 }]))
      .toEqual([{ board: 'main', height: 600 }, { board: 'side', x: 5, y: 6 }])
    expect(await s.arrange(artifact.id, [{ board: 'main' }, { board: 'side' }])).toEqual([])
    expect(JSON.parse(await readFile(join(root, 'items', artifact.id, 'layout.json'), 'utf8'))).toEqual([])
    // A version that gives a size explicitly drops the user's value of that dimension only.
    await s.arrange(artifact.id, [{ board: 'main', x: 1, y: 1, width: 900, height: 700 }, { board: 'side', width: 300 }])
    const published = await s.publish(artifact.id, 1, () => ({ ...pair(), replaces: [replacing('main', { width: true }), replacing('side', { width: true })] }))
    expect(published.artifact.layoutRevision).toBe(5)
    expect(await s.layout(artifact.id)).toEqual([{ board: 'main', x: 1, y: 1, height: 700 }])
    await s.publish(artifact.id, 2, () => ({ ...pair(), replaces: [replacing('main', { position: true, height: true })] }))
    expect(await s.layout(artifact.id)).toEqual([])
  })

  it('reads a layout.json written before sizes existed, then adds a size to its positions', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(pair(), {})
    await writeFile(join(root, 'items', artifact.id, 'layout.json'), JSON.stringify([{ board: 'main', x: 3, y: 4 }, { board: 'side', x: 9, y: 9 }]))
    expect(await s.layout(artifact.id)).toEqual([{ board: 'main', x: 3, y: 4 }, { board: 'side', x: 9, y: 9 }])
    expect(await sizes(s, artifact.id)).toEqual([['main', 390, 844], ['side', 390, 844]])
    expect(await s.arrange(artifact.id, [{ board: 'side', x: 9, y: 9, width: 600 }])).toEqual([{ board: 'main', x: 3, y: 4 }, { board: 'side', x: 9, y: 9, width: 600 }])
  })

  it('refuses invalid layout changes and reads damaged entries as absent', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(pair(), {})
    const invalid: unknown[] = [
      [{ board: 'side', x: 1.5, y: 0 }], [{ board: 'side', x: 0, y: 100_001 }], [{ board: 'Side' }],
      [{ board: 'side', x: 0, y: 0, z: 1 }], [{ board: 'side', width: 119 }], [{ board: 'side', height: 4097 }],
      [{ board: 'side', width: 300.5 }], [{ board: 'side', x: 0 }], [], Array.from({ length: LIMITS.maxBoards + 1 }, () => ({ board: 'side' })),
    ]
    for (const entries of invalid) {
      await expect(s.arrange(artifact.id, entries as ArtifactBoardLayout[])).rejects.toMatchObject({ code: 'ARTIFACT_INVALID_REQUEST' })
    }
    await expect(move(s, 'art_zz_0000000a', 'side', 0, 0)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(move(s, 'bad', 'side', 0, 0)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(s.layout('art_zz_0000000a')).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    const file = join(root, 'items', artifact.id, 'layout.json')
    for (const text of ['{"side":{"x":1,"y":1}}', 'null', '[{"board":"side"']) {
      await writeFile(file, text)
      expect(await s.layout(artifact.id)).toEqual([])
    }
    await writeFile(file, JSON.stringify([
      { board: 'side', x: 1, y: 1 }, { board: 'main', x: 'a', y: 0 }, 5, { board: 'side', x: 2, y: 2 },
      { board: 'main', x: 4 }, { board: 'main' }, { board: 'main', width: 50 },
    ]))
    expect(await positions(s, artifact.id)).toEqual([['main', 0, 0], ['side', 2, 2]])
    expect(await sizes(s, artifact.id)).toEqual([['main', 390, 844], ['side', 390, 844]])
  })
})

describe('artifact edits', () => {
  const files = new Map([['index.html', '<p>a</p><p>a</p><b>x</b>'], ['app.js', 'let n = 1']])

  it('applies edits in order without changing the input', () => {
    const next = applyEdits(files, [{ oldText: '<b>x</b>', newText: '<b>y</b>' }, { path: 'app.js', oldText: '1', newText: '2' }, { oldText: '<b>y', newText: '<b>z' }], 'index.html')
    expect(next.get('index.html')).toBe('<p>a</p><p>a</p><b>z</b>')
    expect(next.get('app.js')).toBe('let n = 2')
    expect(files.get('app.js')).toBe('let n = 1')
  })

  it('refuses missing, ambiguous, empty, and unaddressed edits', () => {
    expect(() => applyEdits(files, [{ oldText: 'nope', newText: '' }], 'index.html')).toThrow(expect.objectContaining({ code: 'ARTIFACT_EDIT_NOT_FOUND' }))
    expect(() => applyEdits(files, [{ oldText: '<p>a</p>', newText: '' }], 'index.html')).toThrow(expect.objectContaining({ code: 'ARTIFACT_EDIT_AMBIGUOUS' }))
    expect(() => applyEdits(files, [{ oldText: '', newText: 'x' }], 'index.html')).toThrow(expect.objectContaining({ code: 'ARTIFACT_INVALID_REQUEST' }))
    expect(() => applyEdits(files, [{ path: 'x.css', oldText: 'a', newText: 'b' }], 'index.html')).toThrow(expect.objectContaining({ code: 'ARTIFACT_EDIT_NOT_FOUND' }))
    expect(() => applyEdits(files, [{ oldText: 'a', newText: 'b' }], undefined)).toThrow(expect.objectContaining({ code: 'ARTIFACT_INVALID_REQUEST' }))
  })

  it('accepts relative paths and refuses escaping or hidden ones', () => {
    for (const path of ['index.html', 'js/app.js', 'a_b-c.1.css']) expect(checkPath(path)).toBe(path)
    for (const path of ['', '/abs.html', '../up.html', 'a/../b', '.env', 'a//b', 'x'.repeat(201), 'a b.html']) {
      expect(() => checkPath(path)).toThrow(expect.objectContaining({ code: 'ARTIFACT_INVALID_REQUEST' }))
    }
  })
})

describe('artifact store file system failures', () => {
  it('reads an invalid id as absent and refuses a version without files', async () => {
    const { store: s } = await store()
    expect(await s.get('../escape')).toBeUndefined()
    await expect(s.create(input({ files: new Map() }), {})).rejects.toMatchObject({ code: 'ARTIFACT_INVALID_REQUEST' })
  })

  it('reports an unreadable version file instead of treating it as missing', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input(), {})
    await writeFile(join(root, 'items', artifact.id, 'versions', '1.json'), '{"artifact":"other"}')
    await expect(s.version(artifact.id)).rejects.toThrow(`version 1 of ${artifact.id} is unreadable`)
  })

  it('propagates file system errors other than a missing path', async () => {
    const listing = await store()
    await writeFile(join(listing.root, 'items'), 'not a directory')
    await expect(listing.store.list()).rejects.toMatchObject({ code: 'ENOTDIR' })

    const record = await store()
    const { artifact } = await record.store.create(input(), {})
    await rm(join(record.root, 'items', artifact.id, 'artifact.json'))
    await mkdir(join(record.root, 'items', artifact.id, 'artifact.json'))
    await expect(record.store.get(artifact.id)).rejects.toMatchObject({ code: 'EISDIR' })

    const blobs = await store()
    const hash = createHash('sha256').update('<h1>hi</h1>').digest('hex')
    await mkdir(join(blobs.root, 'blobs'), { recursive: true })
    await writeFile(join(blobs.root, 'blobs', hash.slice(0, 2)), 'not a directory')
    await expect(blobs.store.create(input(), {})).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('validates comments, caps how many an artifact keeps, and refuses damaged comments', async () => {
    const { store: s, root } = await store()
    const { artifact } = await s.create(input(), {})
    const comment = { version: 1, board: 'main', text: 'hi', anchor: { x: 1, y: 2 } }
    await expect(s.addComment(artifact.id, { ...comment, text: '  ' })).rejects.toThrow('Invalid comment: text ')
    await expect(s.addComment(artifact.id, { ...comment, anchor: { x: Number.NaN, y: 0 } })).rejects.toMatchObject({ code: 'ARTIFACT_INVALID_REQUEST' })
    await expect(s.addComment(artifact.id, { ...comment, anchor: { x: 0, y: 0, extra: 1 } as typeof comment.anchor })).rejects.toMatchObject({ code: 'ARTIFACT_INVALID_REQUEST' })
    await expect(s.addComment('bad', comment)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    const full = Array.from({ length: 500 }, (_, index) => ({ ...comment, id: `c_${index.toString(16).padStart(8, '0')}`, resolved: true, createdAt: 1 }))
    await writeFile(join(root, 'items', artifact.id, 'comments.json'), JSON.stringify(full))
    await expect(s.addComment(artifact.id, comment)).rejects.toMatchObject({ code: 'ARTIFACT_TOO_LARGE' })
    await writeFile(join(root, 'items', artifact.id, 'comments.json'), '[{"id":1}]')
    await expect(s.comments(artifact.id)).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
    await expect(s.comments('art_zz_0000000a')).rejects.toMatchObject({ code: 'ARTIFACT_NOT_FOUND' })
  })
})
