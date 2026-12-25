/** Skill admission, the four artifact tools in an Agent loop, model-facing results and failures, and the Remote methods. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import Artifacts, { type Config } from '../src/index.ts'

const TOOLS = ['artifact_check', 'artifact_comments', 'artifact_create', 'artifact_edit', 'artifact_list', 'artifact_read']

function call(name: string, args: object = {}): StreamChunk[] {
  const block = { type: 'tool-call' as const, id: brandString<ToolCallId>(`call-${randomUUID()}`), name, arguments: JSON.stringify(args) }
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments },
    { type: 'block-end', index: 0, block },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

const done: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'Done' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'Done' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  constructor(readonly script: StreamChunk[][]) { super() }
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const next = this.script.shift()
    if (next === undefined) throw new Error('artifact test script exhausted')
    yield* next
  }
}

async function harness(script: StreamChunk[][], config: Partial<Config> = {}, skillTool = true) {
  const ctx = new Context()
  const root = await mkdtemp(join(tmpdir(), 'artifacts-plugin-'))
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }) })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: 'native' } })
  const loop = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(SkillRegistry)
  if (skillTool) await ctx.plugin(ToolSkill)
  const plugin = ctx.plugin(Artifacts, { root: join(root, 'artifacts'), maxFileBytes: 4096, ...config })
  await plugin
  const adapter = new ScriptedAdapter(script)
  ctx.llm.registerAdapter(['fixture'], adapter)
  const agent = await loop.create(brandString<SessionId>(`artifacts-${randomUUID()}`), { provider: 'fixture', model: 'fixture' }, { cwd: root })
  return { ctx, agent, adapter, root, plugin }
}

async function turn(agent: Agent): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Make a page' }], source: { kind: 'user' } }))
  await agent.whenIdle()
}

const declared = (request: GenerateOptions | undefined): string[] =>
  request?.tools?.map(tool => tool.name).filter(name => TOOLS.includes(name)).sort() ?? []

/** Text of the tool results in the last request, in order. */
function results(request: GenerateOptions | undefined): string[] {
  return request?.messages.flatMap(message => message.role === 'tool'
    ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []) ?? []
}

const PAGE = '<!doctype html><title>Todo</title><h1>Todo</h1><script src="app.js"></script>'

describe('artifacts plugin', () => {
  it('adds the tools after the skill loads, then creates, edits, reads, and lists', async () => {
    const { ctx, agent, adapter, root } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Todo', files: [{ path: 'index.html', content: PAGE }, { path: 'app.js', content: 'let n = 1' }] }),
      done,
    ])
    await turn(agent)
    expect(declared(adapter.requests[0])).toEqual([])
    expect(declared(adapter.requests[1])).toEqual(TOOLS)
    expect(adapter.requests[1]?.tools?.find(tool => tool.name === 'artifact_check')?.description).toBe(
      'Report the errors and warnings an artifact\'s pages raised while the user viewed its newest version, such as script errors, JSX syntax errors, imports of packages that are not bundled, missing files, or requests the offline sandbox blocked.',
    )
    const [created] = await ctx.artifacts.store.list()
    expect(created).toMatchObject({ title: 'Todo', head: 1, boards: 1, kinds: ['html'], sessionId: agent.session.id, workspace: root })
    const id = created!.id
    expect(results(adapter.requests[2]).at(-1)).toBe([
      `Published ${id} "Todo" version 1, shown to the user beside the conversation as one board.`,
      'Files: app.js (9 bytes), index.html (77 bytes).',
      `To change it, call artifact_edit with id ${id} and base_version 1.`,
    ].join('\n'))
    const version = await ctx.artifacts.store.version(id)
    expect(version.boards).toEqual([{ id: 'main', name: 'Todo', kind: 'html', entry: 'index.html', width: 1280, height: 800, x: 0, y: 0 }])
    expect(version.author).toMatchObject({ kind: 'agent', sessionId: agent.session.id })

    adapter.script.push(
      call('artifact_edit', { id, base_version: 1, edits: [{ old_text: '<h1>Todo</h1>', new_text: '<h1>Tasks</h1>' }, { path: 'app.js', old_text: '1', new_text: '2' }], title: 'Tasks', note: 'Rename' }),
      call('artifact_read', { id, path: 'app.js' }),
      call('artifact_read', { id }),
      call('artifact_list', { query: 'task' }),
      done,
    )
    await turn(agent)
    const texts = results(adapter.requests.at(-1))
    expect(texts.at(-4)).toContain(`Published ${id} "Tasks" version 2`)
    expect(texts.at(-3)).toBe(`${id} "Tasks", version 2 of 2, app.js lines 1-1 of 1:\nlet n = 2`)
    expect(texts.at(-2)).toContain('- main "Todo": html, index.html, 1280x800 at (0, 0)')
    expect(texts.at(-1)).toMatch(new RegExp(`^- ${id} "Tasks": version 2, 1 board, updated `, 'u'))
    expect((await ctx.artifacts.store.snapshot(id)).files.find(file => file.path === 'index.html')?.text).toContain('<h1>Tasks</h1>')
    const metas = agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' && event.data.meta !== undefined ? [event.data.meta] : [])
    expect(metas).toEqual([
      { id, version: 1, title: 'Todo', boards: [{ id: 'main', name: 'Todo', kind: 'html' }], files: [{ path: 'app.js', bytes: 9 }, { path: 'index.html', bytes: 77 }], turn: 1 },
      { id, version: 2, title: 'Tasks', boards: [{ id: 'main', name: 'Todo', kind: 'html' }], files: [{ path: 'app.js', bytes: 9 }, { path: 'index.html', bytes: 78 }], note: 'Rename', changedFiles: 2, turn: 2 },
    ])
  })

  it.each([[true, 1], [false, 0]])('tells an Agent to load the skill for page requests only while it has the skill tool (%s)', async (skillTool, sections) => {
    const { agent, adapter } = await harness([done], {}, skillTool)
    await turn(agent)
    const system = adapter.requests[0]?.messages.flatMap(message => message.role === 'system'
      ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []) ?? []
    expect(system.filter(text => text.includes('call `skill` with the name `artifacts` before any other tool'))).toHaveLength(sections)
  })

  it('records the turn of each Agent version and the boards an edit adds, and no turn for a call outside one', async () => {
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Todo', files: [{ path: 'index.html', content: '<p>a</p>' }], note: 'Layout' }),
    ])
    let created: string | undefined
    // The model writes the artifact in three calls of one turn; the edits need the id the creation returns.
    ctx.artifacts.store.onChange((id) => {
      if (created !== undefined) return
      created = id
      adapter.script.push(
        call('artifact_edit', { id, base_version: 1, edits: [{ old_text: 'a', new_text: 'b' }], note: 'Copy' }),
        call('artifact_edit', { id, base_version: 2, write: [{ path: 'phone.html', content: '<p>p</p>' }], note: 'Phone', boards: [
          { id: 'main', name: 'Desktop', kind: 'html', entry: 'index.html' },
          { id: 'phone', name: 'Phone', kind: 'html', entry: 'phone.html', width: 390, height: 844 },
        ] }),
        done,
      )
    })
    await turn(agent)
    const id = created!
    expect((await ctx.artifacts.store.versions(id)).map(({ author }) => author.kind === 'agent' && [author.sessionId, author.turn]))
      .toEqual([[agent.session.id, 1], [agent.session.id, 1], [agent.session.id, 1]])
    const metas = agent.session.snapshotEvents().flatMap(event => event.type === 'tool/result' && event.data.meta !== undefined ? [event.data.meta] : [])
    expect(metas).toMatchObject([{ version: 1, turn: 1 }, { version: 2, turn: 1 }, { version: 3, turn: 1, addedBoards: ['phone'] }])
    expect(metas.map(meta => 'addedBoards' in (meta as object))).toEqual([false, false, true])
    // The model-facing result still names the version to edit from.
    expect(results(adapter.requests.at(-1)).at(-1)).toContain(`call artifact_edit with id ${id} and base_version 3.`)
    const exec = { callId: brandString<ToolCallId>('call-direct'), signal: new AbortController().signal, agent } as ToolRunContext
    await ctx.tools.get('artifact_edit')!.execute({ id, base_version: 3, title: 'Later' }, exec)
    expect((await ctx.artifacts.store.version(id)).author).toEqual({ kind: 'agent', sessionId: agent.session.id, callId: 'call-direct' })
  })

  it('lays out boards left to right and pages long files', async () => {
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', {
        title: 'Login', files: [{ path: 'phone.html', content: 'a\nb\nc' }, { path: 'desktop.html', content: 'x' }],
        boards: [{ id: 'phone', name: 'Phone', kind: 'html', entry: 'phone.html', width: 390, height: 844 }, { id: 'desktop', name: 'Desktop', kind: 'html', entry: 'desktop.html' }],
      }),
      done,
    ])
    await turn(agent)
    const [created] = await ctx.artifacts.store.list()
    const version = await ctx.artifacts.store.version(created!.id)
    expect(version.boards.map(board => [board.id, board.x, board.y, board.width, board.height])).toEqual([['phone', 0, 0, 390, 844], ['desktop', 470, 0, 1280, 800]])
    expect(results(adapter.requests.at(-1)).at(-1)).toContain('as 2 boards on a canvas (phone, desktop)')
    adapter.script.push(call('artifact_read', { id: created!.id, path: 'phone.html', offset: 2, limit: 1 }), done)
    await turn(agent)
    expect(results(adapter.requests.at(-1)).at(-1)).toBe(`${created!.id} "Login", version 1 of 1, phone.html lines 2-2 of 3:\nb\nMore lines follow; read again with offset 3.`)
  })

  it('serves the board defaults the Client lays out a running call\'s boards with', async () => {
    const { ctx } = await harness([], { defaultBoardWidth: 1024, defaultBoardHeight: 700, boardGap: 40 })
    expect(await ctx.artifacts.boardDefaults()).toEqual({ width: 1024, height: 700, gap: 40 })
  })

  it('reports conflicts, bad edits, and invalid input to the model without publishing', async () => {
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Page', files: [{ path: 'index.html', content: '<p>a</p><p>a</p>' }] }),
      done,
    ])
    await turn(agent)
    const [created] = await ctx.artifacts.store.list()
    const id = created!.id
    adapter.script.push(
      call('artifact_edit', { id, base_version: 0, edits: [{ old_text: 'x', new_text: 'y' }] }),
      call('artifact_edit', { id, base_version: 1, edits: [{ old_text: '<p>a</p>', new_text: '' }] }),
      call('artifact_edit', { id, base_version: 1 }),
      call('artifact_create', { title: 'Bad', files: [{ path: 'notes.txt', content: 'x' }] }),
      call('artifact_create', { title: 'Big', files: [{ path: 'index.html', content: 'x'.repeat(4097) }] }),
      call('artifact_read', { id: 'art_zz_0000000a' }),
      done,
    )
    await turn(agent)
    const texts = results(adapter.requests.at(-1)).join('\n')
    expect(texts).toContain('base_version 0 is not the newest version')
    expect(texts).toContain('old_text occurs more than once')
    expect(texts).toContain('Give at least one of edits, write, remove, boards, or title.')
    expect(texts).toContain('No file can be shown')
    expect(texts).toContain('index.html is 4097 bytes')
    expect(texts).toContain('No artifact art_zz_0000000a')
    expect((await ctx.artifacts.store.list()).map(artifact => [artifact.title, artifact.head])).toEqual([['Page', 1]])
  })

  it('follows the library and serves snapshots and page storage through the Remote methods', async () => {
    const { ctx, agent } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Chart', files: [{ path: 'chart.svg', content: '<svg/>' }] }),
      done,
    ])
    const lifetime = new AbortController()
    const follow = ctx.artifacts.follow(lifetime.signal)[Symbol.asyncIterator]()
    expect((await follow.next()).value).toEqual([])
    await turn(agent)
    const listing = (await follow.next()).value as { id: string; kinds: string[] }[]
    expect(listing).toHaveLength(1)
    expect(listing[0]?.kinds).toEqual(['svg'])
    const id = listing[0]!.id
    expect((await ctx.artifacts.snapshot(id)).files).toEqual([{ path: 'chart.svg', text: '<svg/>' }])
    expect(await ctx.artifacts.versions(id)).toHaveLength(1)
    await ctx.artifacts.writeStorage(id, [{ key: 'k', value: 'v' }])
    expect(await ctx.artifacts.storage(id)).toEqual({ k: 'v' })
    await expect(ctx.artifacts.writeStorage(id, [{ key: 'k', value: 'x'.repeat(6 * 1024 * 1024) }])).rejects.toMatchObject({ code: 'artifacts/storage-quota' })
    await expect(ctx.artifacts.snapshot(id, 9)).rejects.toMatchObject({ code: 'artifacts/not-found' })
    expect((await ctx.artifacts.pin(id, true)).pinned).toBe(true)
    await ctx.artifacts.delete(id)
    await expect(ctx.artifacts.delete(id)).rejects.toMatchObject({ code: 'artifacts/not-found' })
    lifetime.abort()
    await follow.return?.()
  })

  it('keeps board moves and resizes out of the version history and shows the model where boards are and their sizes', async () => {
    const boards = [{ id: 'phone', name: 'Phone', kind: 'html', entry: 'a.html', width: 390, height: 844 }, { id: 'desktop', name: 'Desktop', kind: 'html', entry: 'b.html' }]
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Login', files: [{ path: 'a.html', content: 'a' }, { path: 'b.html', content: 'b' }], boards }),
      done,
    ])
    await turn(agent)
    const [created] = await ctx.artifacts.store.list()
    const id = created!.id
    const lifetime = new AbortController()
    const follow = ctx.artifacts.follow(lifetime.signal)[Symbol.asyncIterator]()
    await follow.next()
    expect(await ctx.artifacts.arrangeBoards(id, [{ board: 'desktop', x: 600, y: 120 }])).toEqual([{ board: 'desktop', x: 600, y: 120 }])
    // A move reaches the library without changing the artifact's place in it.
    expect(((await follow.next()).value as { id: string; head: number }[])[0])
      .toMatchObject({ id, head: 1, updatedAt: created!.updatedAt, layoutRevision: 1 })
    lifetime.abort()
    await follow.return?.()
    expect(await ctx.artifacts.versions(id)).toHaveLength(1)
    expect(await ctx.artifacts.layout(id)).toEqual([{ board: 'desktop', x: 600, y: 120 }])
    const snapshot = await ctx.artifacts.snapshot(id)
    // The snapshot carries the version as stored and the layout separately.
    expect(snapshot.version.boards.map(board => [board.id, board.x, board.y])).toEqual([['phone', 0, 0], ['desktop', 470, 0]])
    expect(snapshot.layout).toEqual([{ board: 'desktop', x: 600, y: 120 }])
    await expect(ctx.artifacts.arrangeBoards(id, [{ board: 'tablet', x: 0, y: 0 }])).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.arrangeBoards(id, [{ board: 'phone', x: 0.5, y: 0 }])).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.arrangeBoards(id, [{ board: 'phone', width: 100 }])).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.arrangeBoards(id, [])).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.arrangeBoards('art_zz_0000000a', [{ board: 'phone' }])).rejects.toMatchObject({ code: 'artifacts/not-found' })
    await expect(ctx.artifacts.layout('art_zz_0000000a')).rejects.toMatchObject({ code: 'artifacts/not-found' })

    // One call moves the phone and resizes both boards for viewing.
    expect(await ctx.artifacts.arrangeBoards(id, [
      { board: 'phone', x: -50, y: 10, width: 430 },
      { board: 'desktop', x: 600, y: 120, width: 1024, height: 768 },
    ])).toEqual([{ board: 'desktop', x: 600, y: 120, width: 1024, height: 768 }, { board: 'phone', x: -50, y: 10, width: 430 }])
    expect((await ctx.artifacts.store.get(id))?.layoutRevision).toBe(2)
    adapter.script.push(
      call('artifact_read', { id }),
      call('artifact_edit', { id, base_version: 1, edits: [{ path: 'a.html', old_text: 'a', new_text: 'A' }], boards: [...boards.slice(0, 1), { ...boards[1], x: 2000 }] }),
      call('artifact_read', { id }),
      done,
    )
    await turn(agent)
    let texts = results(adapter.requests.at(-1))
    expect(texts.at(-3)).toContain([
      'Boards:',
      '- phone "Phone": html, a.html, 430x844 at (-50, 10), placed there by the user, resized by the user from its own 390x844',
      '- desktop "Desktop": html, b.html, 1024x768 at (600, 120), placed there by the user, resized by the user from its own 1280x800',
      'The user resized boards to view them at other sizes; a width or height you give a board in artifact_edit replaces the user\'s.',
      'Files:',
    ].join('\n'))
    // The edit gives the phone's size, which drops the user's width, and the desktop board's x, which drops the user's
    // position but keeps the user's y and size.
    expect(texts.at(-1)).toContain([
      'Boards:',
      '- phone "Phone": html, a.html, 390x844 at (-50, 10), placed there by the user',
      '- desktop "Desktop": html, b.html, 1024x768 at (2000, 120), resized by the user from its own 1280x800',
    ].join('\n'))
    expect(await ctx.artifacts.layout(id)).toEqual([{ board: 'desktop', width: 1024, height: 768 }, { board: 'phone', x: -50, y: 10 }])
    expect((await ctx.artifacts.store.version(id, 2)).boards.map(board => [board.x, board.y])).toEqual([[0, 0], [2000, 120]])

    const restored = await ctx.artifacts.restore(id, 1, 2)
    expect(restored.boards.map(board => [board.id, board.x])).toEqual([['phone', 0], ['desktop', 470]])
    expect((await ctx.artifacts.snapshot(id)).layout).toHaveLength(2)
    // An explicit height clears only the user's height of that board.
    adapter.script.push(call('artifact_edit', { id, base_version: 3, boards: [boards[0], { ...boards[1], height: 900 }] }), call('artifact_read', { id }), done)
    await turn(agent)
    texts = results(adapter.requests.at(-1))
    expect(texts.at(-1)).toContain([
      '- phone "Phone": html, a.html, 390x844 at (-50, 10), placed there by the user',
      '- desktop "Desktop": html, b.html, 1024x900 at (470, 0), resized by the user from its own 1280x900',
      'The user resized boards',
    ].join('\n'))
    // A y alone drops the user's position and keeps the user's x; the desktop board keeps the height version 4 gave it.
    adapter.script.push(call('artifact_edit', { id, base_version: 4, boards: [{ ...boards[0], y: 5 }, { ...boards[1], width: 1280 }] }), call('artifact_read', { id }), done)
    await turn(agent)
    texts = results(adapter.requests.at(-1))
    expect(texts.at(-1)).toContain('- phone "Phone": html, a.html, 390x844 at (-50, 5)\n- desktop "Desktop": html, b.html, 1280x900 at (470, 0)\nFiles:')
    expect(await ctx.artifacts.layout(id)).toEqual([])
  })

  it('keeps the size and position of boards an edit restates, and places new boards beside every board shown', async () => {
    const page = { kind: 'html', entry: 'index.html' }
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Shop', files: [{ path: 'index.html', content: 'a' }, { path: 'bean.html', content: 'b' }], boards: [
        { id: 'desktop', name: 'Desktop', ...page, width: 1280, height: 800 }, { id: 'mobile', name: 'Phone', ...page, width: 390, height: 844 },
      ] }),
      done,
    ])
    await turn(agent)
    const id = (await ctx.artifacts.store.list())[0]!.id
    const geometry = async () => (await ctx.artifacts.store.version(id)).boards
      .map(board => [board.id, board.width, board.height, board.x, board.y])
    // Renaming the boards restates them without sizes or positions; a board given only a width keeps its height and place.
    adapter.script.push(call('artifact_edit', { id, base_version: 1, boards: [
      { id: 'desktop', name: 'Landing desktop', ...page }, { id: 'mobile', name: 'Landing phone', ...page, width: 430 },
    ] }), done)
    await turn(agent)
    expect(await geometry()).toEqual([['desktop', 1280, 800, 0, 0], ['mobile', 430, 844, 1360, 0]])
    // New boards without positions go right of the board the user moved, one after the other.
    await ctx.artifacts.arrangeBoards(id, [{ board: 'mobile', x: 3000, y: 900 }])
    adapter.script.push(call('artifact_edit', { id, base_version: 2, boards: [
      { id: 'desktop', name: 'Landing desktop', ...page }, { id: 'mobile', name: 'Landing phone', ...page },
      { id: 'bean-desktop', name: 'Bean desktop', kind: 'html', entry: 'bean.html' },
      { id: 'bean-mobile', name: 'Bean phone', kind: 'html', entry: 'bean.html', width: 390, height: 844 },
    ] }), call('artifact_read', { id }), done)
    await turn(agent)
    expect(await geometry()).toEqual([
      ['desktop', 1280, 800, 0, 0], ['mobile', 430, 844, 1360, 0], ['bean-desktop', 1280, 800, 3510, 0], ['bean-mobile', 390, 844, 4870, 0],
    ])
    expect(results(adapter.requests.at(-1)).at(-1)).toContain([
      '- mobile "Landing phone": html, index.html, 430x844 at (3000, 900), placed there by the user',
      '- bean-desktop "Bean desktop": html, bean.html, 1280x800 at (3510, 0)',
      '- bean-mobile "Bean phone": html, bean.html, 390x844 at (4870, 0)',
    ].join('\n'))
    // A board that returns takes none of the layout the user gave it before an edit removed it.
    await ctx.artifacts.arrangeBoards(id, [{ board: 'bean-mobile', x: -2000, y: 0, width: 600 }])
    adapter.script.push(
      call('artifact_edit', { id, base_version: 3, boards: [{ id: 'desktop', name: 'Landing desktop', ...page }] }),
      call('artifact_edit', { id, base_version: 4, boards: [
        { id: 'desktop', name: 'Landing desktop', ...page }, { id: 'bean-mobile', name: 'Bean phone', kind: 'html', entry: 'bean.html' },
      ] }),
      done,
    )
    await turn(agent)
    expect(await geometry()).toEqual([['desktop', 1280, 800, 0, 0], ['bean-mobile', 1280, 800, 1360, 0]])
    expect(await ctx.artifacts.layout(id)).toEqual([{ board: 'mobile', x: 3000, y: 900 }])
  })

  it('refuses a relative root at load', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: 'native' } })
    await ctx.plugin(SkillRegistry)
    await expect(ctx.plugin(Artifacts, { root: 'relative' })).rejects.toThrow('root must be an absolute path')
  })

  it('refuses a file limit above the version limit at load', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: 'native' } })
    await ctx.plugin(SkillRegistry)
    await expect(ctx.plugin(Artifacts, { root: '/abs', maxFileBytes: 2 * 1024 * 1024, maxVersionBytes: 1024 * 1024 })).rejects.toThrow('maxFileBytes must not exceed maxVersionBytes')
  })

  it('does not add the tools for a skill outside the activation list', async () => {
    const { agent, adapter } = await harness([call('skill', { name: 'artifacts' }), done], { activationSkills: ['other'] })
    await turn(agent)
    expect(declared(adapter.requests[1])).toEqual([])
  })

  it('adds the tools when the user invokes the skill directly, only for the Agent of that session', async () => {
    const { ctx, agent } = await harness([])
    const admitted = (target: Agent) => ctx.tools.getAll(target).map(tool => tool.name).filter(name => TOOLS.includes(name)).sort()
    const invocation = () => createUserMessage({
      content: [{ type: 'text', text: 'artifacts instructions' }], source: { kind: 'skill-invocation', name: 'artifacts', form: 'instructions' },
    })
    const get = vi.spyOn(ctx.agents, 'get').mockReturnValue(undefined)
    agent.session.append('user/message', invocation(), { surfaceOp: 'append' })
    get.mockRestore()
    expect(admitted(agent)).toEqual([])
    agent.session.append('user/message', invocation(), { surfaceOp: 'append' })
    expect(admitted(agent)).toEqual(TOOLS)
  })

  it('keeps the tools of an Agent whose requests already declare them when the plugin reloads', async () => {
    const { ctx, agent, adapter, root, plugin } = await harness([call('skill', { name: 'artifacts' }), call('artifact_list', {}), done])
    await turn(agent)
    await plugin.dispose()
    await ctx.plugin(Artifacts, { root: join(root, 'artifacts') })
    adapter.script.push(call('artifact_list', {}), done)
    await turn(agent)
    expect(declared(adapter.requests.at(-1))).toEqual(TOOLS)
    expect(results(adapter.requests.at(-1)).at(-1)).toBe('The library has no artifacts.')
  })

  it('ends the library stream when the Client stops observing', async () => {
    const { ctx } = await harness([])
    const lifetime = new AbortController()
    const follow = ctx.artifacts.follow(lifetime.signal)[Symbol.asyncIterator]()
    expect((await follow.next()).value).toEqual([])
    const pending = follow.next()
    lifetime.abort()
    expect(await pending).toEqual({ done: true, value: undefined })
    await expect(ctx.artifacts.storage('art_zz_0000000a')).rejects.toMatchObject({ code: 'artifacts/not-found' })
    await expect(ctx.artifacts.writeStorage('art_zz_0000000a', [{ key: 'k', value: 'v' }])).rejects.toMatchObject({ code: 'artifacts/not-found' })
  })

  it('refuses to create or edit outside an Agent step', async () => {
    const { ctx } = await harness([])
    const exec = { callId: brandString<ToolCallId>('call-direct'), signal: new AbortController().signal } as ToolRunContext
    await expect(ctx.tools.get('artifact_create')!.execute({ title: 'x', files: [{ path: 'a.md', content: 'x' }] }, exec))
      .rejects.toMatchObject({ name: 'ToolContextUnavailableError' })
    await expect(ctx.tools.get('artifact_edit')!.execute({ id: 'art_zz_0000000a', base_version: 1, title: 'x' }, exec))
      .rejects.toMatchObject({ name: 'ToolContextUnavailableError' })
  })

  it('presents each call by what it does', async () => {
    const { ctx } = await harness([])
    const present = (name: string, args: object) => ctx.tools.get(name)?.presentCall?.(args)
    expect(present('artifact_create', { title: 'Todo', files: [] })).toMatchObject({ title: 'Create artifact: Todo', kind: 'edit' })
    expect(present('artifact_edit', { id: 'a', base_version: 1 })).toMatchObject({ title: 'Edit artifact a', kind: 'edit' })
    expect(present('artifact_read', { id: 'a' })).toMatchObject({ title: 'Read artifact a', kind: 'read' })
    expect(present('artifact_read', { id: 'a', path: 'x.md' })).toMatchObject({ title: 'Read artifact a x.md', kind: 'read' })
    expect(present('artifact_list', {})).toMatchObject({ title: 'List artifacts', kind: 'search' })
    expect(present('artifact_list', { query: 'todo' })).toMatchObject({ title: 'Find artifacts: todo', kind: 'search' })
    expect(present('artifact_check', { id: 'a' })).toMatchObject({ title: 'Check artifact a', kind: 'read' })
    expect(present('artifact_comments', { id: 'a' })).toMatchObject({ title: 'Read comments on a', kind: 'read' })
  })

  it('asks for boards before files, so the Client draws every board while the files stream', async () => {
    const { ctx } = await harness([])
    const order = (name: string) => {
      const properties = ctx.tools.get(name)?.parameters['properties']
      return typeof properties === 'object' && properties !== null ? Object.keys(properties) : []
    }
    expect(order('artifact_create')).toEqual(['title', 'boards', 'files', 'note'])
    expect(order('artifact_edit')).toEqual(['id', 'base_version', 'boards', 'edits', 'write', 'remove', 'title', 'note'])
  })

  it('writes, removes, and re-lays out files, reads user versions, and pages the library', async () => {
    const two = [{ id: 'a', name: 'A', kind: 'html', entry: 'a.html' }, { id: 'b', name: 'B', kind: 'html', entry: 'b.html' }]
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_list', { limit: 0 }),
      call('artifact_list', {}),
      call('artifact_create', { title: 'Dup', files: [{ path: 'a.html', content: 'x' }, { path: 'a.html', content: 'y' }] }),
      call('artifact_create', { title: 'Pair', files: [{ path: 'a.html', content: 'a' }, { path: 'b.html', content: 'b' }, { path: 'old.js', content: '' }], boards: two, note: 'Two layouts' }),
      call('artifact_create', { title: 'Solo', files: [{ path: 'notes.md', content: '# n' }] }),
      done,
    ])
    await turn(agent)
    const [solo, pair] = await ctx.artifacts.store.list()
    adapter.script.push(
      call('artifact_edit', { id: pair!.id, base_version: 1, edits: [{ path: 'b.html', old_text: 'b', new_text: 'B' }], write: [{ path: 'c.js', content: 'c' }], remove: ['old.js'] }),
      call('artifact_list', { limit: 1 }),
      call('artifact_edit', { id: pair!.id, base_version: 2, remove: ['missing.js'] }),
      call('artifact_edit', { id: pair!.id, base_version: 2, boards: [two[0]] }),
      call('artifact_list', { query: ' zzz ' }),
      done,
    )
    await turn(agent)
    let texts = results(adapter.requests.at(-1))
    expect(texts[1]).toContain('limit must be a positive integer.')
    expect(texts[2]).toBe('The library has no artifacts.')
    expect(texts[3]).toContain('"a.html" is given more than once.')
    expect(texts.at(-5)).toContain(`Published ${pair!.id} "Pair" version 2, shown to the user beside the conversation as 2 boards on a canvas (a, b).`)
    expect(texts.at(-4)).toMatch(new RegExp(`^- ${pair!.id} "Pair": version 2, 2 boards, updated .*\\n1 more not shown\\.$`, 'u'))
    expect(texts.at(-3)).toContain('remove: the version has no file "missing.js".')
    expect(texts.at(-2)).toContain(`Published ${pair!.id} "Pair" version 3, shown to the user beside the conversation as one board.`)
    expect(texts.at(-1)).toBe('No artifact title contains "zzz".')
    expect((await ctx.artifacts.store.snapshot(pair!.id)).files.map(file => [file.path, file.text])).toEqual([['a.html', 'a'], ['b.html', 'B'], ['c.js', 'c']])
    const edits = agent.session.snapshotEvents().flatMap((event) => {
      const meta = event.type === 'tool/result' ? event.data.meta : undefined
      return typeof meta === 'object' && meta !== null && 'changedFiles' in meta ? [[meta.changedFiles, 'note' in meta]] : []
    })
    expect(edits).toEqual([[3, false], [0, false]])

    await ctx.artifacts.store.publish(solo!.id, 1, base => ({ title: base.version.title, boards: base.version.boards, files: new Map([['notes.md', '# user']]), author: { kind: 'user' } }))
    adapter.script.push(
      call('artifact_read', { id: solo!.id }),
      call('artifact_read', { id: solo!.id, path: 'gone.md' }),
      call('artifact_read', { id: solo!.id, path: 'notes.md', offset: 0 }),
      call('artifact_list', { query: 'SOL' }),
      done,
    )
    await turn(agent)
    texts = results(adapter.requests.at(-1))
    expect(texts.at(-4)).toMatch(/The user edited this version directly\.$/u)
    expect(texts.at(-3)).toContain('Version 2 has no file "gone.md".')
    expect(texts.at(-2)).toContain('offset and limit must be positive integers.')
    expect(texts.at(-1)).toMatch(new RegExp(`^- ${solo!.id} "Solo": version 2, 1 board, updated [^\\n]*$`, 'u'))
  })

  it('publishes user changes, keeps comments, and reports page problems to the model', async () => {
    const { ctx, agent, adapter } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Todo', files: [{ path: 'index.html', content: PAGE }, { path: 'app.js', content: 'x' }] }),
      done,
    ])
    await turn(agent)
    const [created] = await ctx.artifacts.store.list()
    const id: string = created!.id
    const missing = 'art_zz_0000000a'

    const published = await ctx.artifacts.publish(id, 1, { files: [{ path: 'app.js', content: null }, { path: 'style.css', content: 'a{}' }], title: 'Mine', note: 'Tweak' })
    expect(published).toMatchObject({ version: 2, title: 'Mine', author: { kind: 'user' }, note: 'Tweak' })
    expect(published.files.map(file => file.path)).toEqual(['index.html', 'style.css'])
    expect((await ctx.artifacts.publish(id, 2, {})).title).toBe('Mine')
    await expect(ctx.artifacts.publish(id, 1, { title: 'Late' })).rejects.toMatchObject({ code: 'artifacts/conflict', details: { id, head: 3 } })
    await expect(ctx.artifacts.publish(missing, 1, { title: 'x' })).rejects.toMatchObject({ code: 'artifacts/not-found' })
    await expect(ctx.artifacts.publish(id, 3, { files: [{ path: '../x', content: 'x' }] })).rejects.toMatchObject({ code: 'artifacts/invalid' })
    const restored = await ctx.artifacts.restore(id, 1, 3)
    expect(restored).toMatchObject({ version: 4, title: 'Todo', author: { kind: 'restore', from: 1 } })
    expect(restored.files.map(file => file.path)).toEqual(['app.js', 'index.html'])
    await expect(ctx.artifacts.restore(id, 9, 4)).rejects.toMatchObject({ code: 'artifacts/not-found', details: { version: 9 } })
    await ctx.artifacts.publish(id, 4, { title: 'Mine' })

    const anchor = { x: 10.4, y: 20.6, selector: 'h1', snippet: 'Todo' }
    const first = await ctx.artifacts.addComment(id, { version: 5, board: 'main', text: ' Bigger title ', anchor })
    expect(first).toMatchObject({ text: 'Bigger title', resolved: false, anchor })
    await ctx.artifacts.addComment(id, { version: 5, board: 'main', text: 'Move this', anchor: { x: 1, y: 2 } })
    await ctx.artifacts.addComment(id, { version: 5, board: 'main', text: 'Here', anchor: { x: 1, y: 2, selector: 'p', snippet: '' } })
    await expect(ctx.artifacts.addComment(id, { version: 5, board: 'nope', text: 'x', anchor: { x: 0, y: 0 } })).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.addComment(id, { version: 9, board: 'main', text: 'x', anchor: { x: 0, y: 0 } })).rejects.toMatchObject({ code: 'artifacts/not-found', details: { version: 9 } })
    await expect(ctx.artifacts.resolveComments(id, ['c_00000000'], true)).rejects.toMatchObject({ code: 'artifacts/not-found' })
    expect((await ctx.artifacts.store.get(id))?.openComments).toBe(3)
    expect(await ctx.artifacts.comments(id)).toHaveLength(3)

    adapter.script.push(call('artifact_check', { id }), call('artifact_check', { id: missing }), done)
    await turn(agent)
    let texts = results(adapter.requests.at(-1))
    expect(texts.at(-2)).toBe(`Version 5 of ${id} has not run in the user's view yet. Its pages run when the user looks at it beside the conversation.`)
    expect(texts.at(-1)).toContain(`No artifact ${missing}.`)

    await ctx.artifacts.reportProblems(id, 4, 'main', [{ level: 'error', message: 'old' }])
    await ctx.artifacts.reportProblems(id, 5, 'main', [])
    await ctx.artifacts.reportProblems(id, 4, 'main', [{ level: 'error', message: 'stale' }])
    adapter.script.push(call('artifact_check', { id }), done)
    await turn(agent)
    expect(results(adapter.requests.at(-1)).at(-1)).toBe(`Version 5 of ${id} ran in the user's view without errors or warnings.`)
    await ctx.artifacts.reportProblems(id, 5, 'main', [
      { level: 'error', message: 'boom'.repeat(400), line: 12 }, { level: 'warning', message: 'slow', line: 1.5 }, { level: 'warning', message: 'zero', line: 0 },
    ])
    await expect(ctx.artifacts.reportProblems(id, 6, 'main', [])).rejects.toMatchObject({ code: 'artifacts/not-found' })
    await expect(ctx.artifacts.reportProblems(missing, 1, 'main', [])).rejects.toMatchObject({ code: 'artifacts/not-found' })

    adapter.script.push(
      call('artifact_check', { id }),
      call('artifact_comments', { id }),
      call('artifact_comments', { id, resolve: [first.id] }),
      call('artifact_comments', { id, resolve: [] }),
      done,
    )
    await turn(agent)
    texts = results(adapter.requests.at(-1))
    expect(texts.at(-4)).toBe(`Version 5 of ${id} reported these problems in the user's view:\n- main: error: ${'boom'.repeat(250)} (line 12)\n- main: warning: slow\n- main: warning: zero`)
    expect(texts.at(-3)).toMatch(new RegExp(`^Open comments on ${id}:\n- c_[a-f0-9]{8}, board main, version 5, on h1 \\("Todo"\\): Bigger title\n- c_[a-f0-9]{8}, board main, version 5, at \\(1, 2\\): Move this\n- c_[a-f0-9]{8}, board main, version 5, on p: Here$`, 'u'))
    expect(texts.at(-2)).toMatch(new RegExp(`^Resolved ${first.id}\.\nOpen comments on ${id}:\n- c_[a-f0-9]{8}, board main, version 5, at`, 'u'))
    expect(texts.at(-1)).not.toContain('Bigger title')
    const rest = (await ctx.artifacts.comments(id)).filter(comment => !comment.resolved).map(comment => comment.id)
    await ctx.artifacts.resolveComments(id, rest, true)
    adapter.script.push(call('artifact_comments', { id }), call('artifact_comments', { id, resolve: [first.id] }), done)
    await turn(agent)
    texts = results(adapter.requests.at(-1))
    expect(texts.at(-2)).toBe(`${id} has no open comments.`)
    expect(texts.at(-1)).toBe(`Resolved ${first.id}.\n${id} has no open comments.`)
    expect((await ctx.artifacts.store.get(id))?.openComments).toBe(0)
  })

  it('answers page requests with the configured model, within limits, and logs each one', async () => {
    const { ctx, agent, adapter, root } = await harness([
      call('skill', { name: 'artifacts' }),
      call('artifact_create', { title: 'Quiz', files: [{ path: 'index.html', content: PAGE }] }),
      done,
    ], { askProvider: 'fixture', askModel: 'fixture', askPerMinute: 3, askMaxPromptChars: 10 })
    await turn(agent)
    const [created] = await ctx.artifacts.store.list()
    const id: string = created!.id
    const signal = new AbortController().signal
    adapter.script.push(done)
    expect(await ctx.artifacts.ask(id, 'Question?', signal)).toBe('Done')
    expect(adapter.requests.at(-1)).toMatchObject({ purpose: 'artifact-ask', maxTokens: 2000 })
    expect(adapter.requests.at(-1)).not.toHaveProperty('tools')
    expect(adapter.requests.at(-1)?.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'Question?' }] }])
    await expect(ctx.artifacts.ask(id, '  ', signal)).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.ask(id, 'x'.repeat(11), signal)).rejects.toMatchObject({ code: 'artifacts/invalid' })
    await expect(ctx.artifacts.ask('art_zz_0000000a', 'x', signal)).rejects.toMatchObject({ code: 'artifacts/not-found' })
    adapter.script.push([{ type: 'finish', reason: { kind: 'error', failure: { code: 'server', message: 'overloaded' } } }] as StreamChunk[])
    const failed = ctx.artifacts.ask(id, 'Again', signal)
    await expect(failed).rejects.toMatchObject({ code: 'artifacts/ask-failed' })
    await expect(failed).rejects.toThrow('overloaded')
    await expect(ctx.artifacts.ask(id, 'No script', signal)).rejects.toMatchObject({ code: 'artifacts/ask-failed' })
    await expect(ctx.artifacts.ask(id, 'Too many', signal)).rejects.toMatchObject({ code: 'artifacts/rate-limited', details: { perMinute: 3 } })
    const log = (await readFile(join(root, 'artifacts', 'items', id, 'asks.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { kind: string })
    expect(log.map(line => line.kind)).toEqual(['request', 'answer', 'request', 'failure', 'request', 'failure'])
    expect(log[0]).toMatchObject({ artifact: id, provider: 'fixture', model: 'fixture', prompt: 'Question?', maxTokens: 2000 })
  })

  it('refuses page requests until a model is configured, and a half-configured route at load', async () => {
    const { ctx, plugin } = await harness([])
    await expect(ctx.artifacts.ask('art_zz_0000000a', 'x', new AbortController().signal)).rejects.toMatchObject({ code: 'artifacts/ask-disabled' })
    await plugin.dispose()
    await expect(ctx.plugin(Artifacts, { root: '/abs', askProvider: 'fixture' })).rejects.toThrow('set askProvider and askModel together')
  })
})
