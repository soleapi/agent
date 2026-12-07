/** Versioned storage, validation, conflicts, page storage, trash, and malformed records of the artifact store. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { applyEdits, checkPath } from '../src/edit.ts'
import { ArtifactStore, type StoreLimits, type VersionInput } from '../src/store.ts'
import type { ArtifactBoard } from '../src/types.ts'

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
