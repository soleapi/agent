import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { Agent, AgentHandle, AgentSetup, CreateAgentFromDataOptions } from '@deepseek-ai/dsh-agent'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, MessageId, MessageSource } from '@deepseek-ai/dsh-llm'
import { buildSessionHeader, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeaderMeta, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { PeerId, Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { describe, expect, it, vi } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import {
  createServiceBackedSession, createSessionTestController, installSessionReadTestServices, mountTestPersistence, storeSession,
} from './test-remote.ts'

const SOURCE: MessageSource = { kind: 'user' }

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await installSessionReadTestServices(ctx)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  return ctx
}

/** The Agent controller with a fixed Agent composition. */
function controllerAgents(ctx: Context, agentPreset?: string): ApiSessionAgentController {
  const agents = new ApiSessionAgentController(ctx)
  vi.spyOn(agents, 'composeAgent').mockResolvedValue({
    ...(agentPreset === undefined ? {} : { agentPreset }), setup: () => {},
  })
  return agents
}

/** Workspace registry stand-in recording archive requests; `archive` decides each outcome. */
function workspaceRegistry(ctx: Context, workspaces: readonly Workspace[] = [], archive = () => Promise.resolve()) {
  const archiveSession = vi.fn<(sessionId: SessionId, options: { stopActivity?: boolean }) => Promise<void>>(archive)
  ctx.provide('workspaceRegistry', { list: () => workspaces, archiveSession } as never)
  return archiveSession
}

/** Agent creation stand-in: records the child data and options, and publishes an Agent recording follow-ups. */
function captureCreation(ctx: Context) {
  const followup = vi.fn<(message: UserMessage) => void>()
  const created: { data?: SessionData; options?: CreateAgentFromDataOptions; events?: readonly { type: string }[] } = {}
  vi.spyOn(ctx.agents, 'createFromData').mockImplementation(async (data: SessionData, options) => {
    created.data = data
    created.options = options
    created.events = await data.readEvents()
    await data.close()
    return { agent: { id: data.header.id, status: 'idle', ctx, followup } as Partial<Agent> as Agent, dispose: () => Promise.resolve() } satisfies AgentHandle
  })
  return { followup, created }
}

/** Append one ordinary user message and return its identity. */
function sendUser(session: Session, content: readonly ContentBlock[]): MessageId {
  const message = createUserMessage({ content, source: { kind: 'user' } })
  session.append('user/message', message, { surfaceOp: 'append' })
  return message.id
}

/** Append one completed Turn opened by an ordinary user message and return its identity. */
function completedTurn(session: Session, turn: number, content: readonly ContentBlock[]): MessageId {
  session.append('turn/start', { turn })
  const id = sendUser(session, content)
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return id
}

async function sourceSession(ctx: Context, id: string, meta: SessionHeaderMeta = {}): Promise<Session> {
  return createServiceBackedSession(ctx, brandString<SessionId>(id), { cwd: '/workspace', ...meta })
}

const FILE: ContentBlock = {
  type: 'file',
  attachment: { attachmentId: brandString<AttachmentId>('attachment-1'), name: 'notes.txt', bytes: 5 },
}

describe('Session message edit', () => {
  it('continues before a later Turn in a rewind child, archives the source, then queues the edited message', async () => {
    const ctx = await baseContext()
    const archive = workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'edit-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const firstTurnEnd = source.seq - 1
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }, FILE])
    const { followup, created } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx, 'minimal'), '/default')

    const result = await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'second, edited' }, SOURCE)

    expect(result).toEqual({ sessionId: created.data?.header.id, sourceArchived: true })
    expect(created.data?.header).toMatchObject({
      origin: 'rewind', parentSession: source.id, agentPreset: 'minimal', cwd: '/workspace', isSeeded: true,
    })
    expect(created.data?.inheritedEventCount).toBe(firstTurnEnd + 1)
    expect(created.events?.at(firstTurnEnd)?.type).toBe('turn/end')
    expect(archive.mock.calls).toEqual([[source.id, { stopActivity: true }]])
    // The text is replaced in place and the attachment is kept.
    expect(followup.mock.calls.map(([message]) => message.content)).toEqual([[{ type: 'text', text: 'second, edited' }, FILE]])
    expect(followup.mock.calls[0]?.[0].source).toEqual(SOURCE)
    expect(archive.mock.invocationCallOrder[0]).toBeLessThan(followup.mock.invocationCallOrder[0]!)
    await ctx.fiber.dispose()
  })

  it('clears the inherited queue before the composed setup runs', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'queue-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const { created } = captureCreation(ctx)
    const order: string[] = []
    const agents = new ApiSessionAgentController(ctx)
    vi.spyOn(agents, 'composeAgent').mockResolvedValue({ setup: () => { order.push('setup') } })
    const controller = new SessionCommandController(ctx, agents, '/default')

    await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'again' }, SOURCE)
    const setup = created.options?.setup as AgentSetup
    const inbox = { clear: () => { order.push('clear') } } as Partial<Agent['inbox']> as Agent['inbox']
    const agent = { inbox } as Partial<Agent> as Agent
    await setup(ctx, agent)
    expect(order).toEqual(['clear', 'setup'])
    await ctx.fiber.dispose()
  })

  it('continues the first Turn from the events recorded before its input', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'first-turn-source')
    source.append('feedback/record', { text: 'before the first turn' })
    const edited = completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const { followup, created } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'first, edited' }, SOURCE)

    expect(created.data?.inheritedEventCount).toBe(1)
    expect(followup.mock.calls.map(([message]) => message.content)).toEqual([[{ type: 'text', text: 'first, edited' }]])
    await ctx.fiber.dispose()
  })

  it('keeps the attachments of a message whose text is cleared', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'attachment-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [FILE, { type: 'text', text: 'see file' }])
    const { followup } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await controller.editMessage({ sessionId: source.id, messageId: edited, text: '' }, SOURCE)

    expect(followup.mock.calls.map(([message]) => message.content)).toEqual([[FILE]])
    await ctx.fiber.dispose()
  })

  it('refuses messages it cannot continue before', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'refusing-source')
    const opening = completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    source.append('turn/start', { turn: 2 })
    sendUser(source, [{ type: 'text', text: 'batched one' }])
    const second = sendUser(source, [{ type: 'text', text: 'batched two' }])
    source.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    const textOnly = completedTurn(source, 3, [{ type: 'text', text: 'third' }])
    const create = vi.spyOn(ctx.agents, 'createFromData')
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    const edit = (messageId: MessageId, text = 'edited') => controller.editMessage({ sessionId: source.id, messageId, text }, SOURCE)

    await expect(edit(opening)).rejects.toMatchObject({
      code: 'session/edit-unavailable', details: { sessionId: source.id, reason: 'no-prefix' },
    })
    await expect(edit(second)).rejects.toMatchObject({ details: { reason: 'not-first-in-turn' } })
    await expect(edit(brandString<MessageId>('missing'))).rejects.toMatchObject({ details: { reason: 'message-not-found' } })
    await expect(edit(textOnly, '   ')).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(controller.editMessage({ sessionId: brandString<SessionId>('absent'), messageId: textOnly, text: 'x' }, SOURCE))
      .rejects.toMatchObject({ code: 'session/not-found' })
    expect(create).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it.each(['side', 'subagent'] as const)('refuses a %s source', async (origin) => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, `${origin}-source`, { origin, parentSession: brandString<SessionId>('parent') })
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await expect(controller.editMessage({ sessionId: source.id, messageId: edited, text: 'x' }, SOURCE))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await ctx.fiber.dispose()
  })

  it('reports an archive failure and still queues the edited message', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx, [], () => Promise.reject(new Error('archive offline')))
    const warn = vi.spyOn(ctx.logger, 'warn')
    const source = await sourceSession(ctx, 'archive-failure-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const { followup } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    const result = await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'again' }, SOURCE)

    expect(result.sourceArchived).toBe(false)
    expect(followup).toHaveBeenCalledOnce()
    expect(warn.mock.calls.join('\n')).toContain('archive offline')
    await ctx.fiber.dispose()
  })

  it('attaches the child to the source Workspace and reports an attachment failure after queuing', async () => {
    const ctx = await baseContext()
    const source = await sourceSession(ctx, 'workspace-source')
    const attachSession = vi.fn(() => Promise.reject(new Error('workspace write failed')))
    const workspace = {
      id: 'workspace-1' as WorkspaceId, sessionIds: [source.id], attachSession,
    } as Partial<Workspace> as Workspace
    workspaceRegistry(ctx, [workspace])
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const { followup, created } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    const failure: unknown = await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'again' }, SOURCE)
      .then(() => undefined, (error: unknown) => error)
    const childId = created.data?.header.id
    expect(childId).toBeDefined()
    expect(failure).toMatchObject({
      code: 'session/workspace-attach-failed', details: { sessionId: childId, workspaceId: 'workspace-1' },
    })
    expect(attachSession).toHaveBeenCalledWith(childId)
    expect(followup).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('refuses a second edit of a source while one is in flight, then accepts another', async () => {
    const ctx = await baseContext()
    let releaseArchive: () => void = () => {}
    const archive = workspaceRegistry(ctx, [], () => new Promise<void>((resolve) => { releaseArchive = resolve }))
    const source = await sourceSession(ctx, 'in-flight-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    const request = { sessionId: source.id, messageId: edited, text: 'again' }

    const first = controller.editMessage(request, SOURCE)
    await vi.waitFor(() => { expect(archive).toHaveBeenCalled() })
    await expect(controller.editMessage(request, SOURCE)).rejects.toMatchObject({
      code: 'session/edit-unavailable', details: { reason: 'in-flight' },
    })
    releaseArchive()
    await first
    const second = controller.editMessage(request, SOURCE)
    await vi.waitFor(() => { expect(archive).toHaveBeenCalledTimes(2) })
    releaseArchive()
    await expect(second).resolves.toMatchObject({ sourceArchived: true })
    await ctx.fiber.dispose()
  })

  it('validates the Remote request and records the resent message as a new user request', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'remote-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const { followup } = captureCreation(ctx)
    const remote = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }), cwd: '/tmp',
    })
    const signal = new AbortController().signal
    const request = { sessionId: source.id, messageId: edited, text: 'again' }

    await expect(remote.editMessage({ ...request, text: 7 } as never, signal)).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(remote.editMessage({ ...request, clientTimeZone: 'Not/A_Real_Zone' }, signal)).rejects.toMatchObject({
      code: 'session/invalid-time-zone', details: { value: 'Not/A_Real_Zone' },
    })
    const aborted = new AbortController()
    aborted.abort()
    await expect(remote.editMessage(request, aborted.signal)).rejects.toThrow()
    expect(followup).not.toHaveBeenCalled()

    await remote.editMessage({ ...request, clientTimeZone: 'UTC' }, signal)
    const recorded = followup.mock.calls[0]?.[0].source
    expect(recorded).toMatchObject({ kind: 'user', clientTimeZone: 'UTC' })
    expect(recorded).toHaveProperty('rpcId', expect.any(String))
    await remote.editMessage(request, signal)
    expect(followup.mock.calls[1]?.[0].source).not.toHaveProperty('clientTimeZone')
    await ctx.fiber.dispose()
  })

  it('continues before queued input and refuses a message admitted outside every Turn', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'queued-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const firstTurnEnd = source.seq - 1
    const outside = sendUser(source, [{ type: 'text', text: 'outside' }])
    const second = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const secondTurnEnd = source.seq - 1
    const queued = createUserMessage({ content: [{ type: 'text', text: 'third' }], source: { kind: 'user' } })
    source.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [queued] })
    const third = completedTurn(source, 3, [{ type: 'text', text: 'third' }])
    const { created } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    const edit = (messageId: MessageId) => controller.editMessage({ sessionId: source.id, messageId, text: 'edited' }, SOURCE)

    await expect(edit(outside)).rejects.toMatchObject({ details: { reason: 'message-not-found' } })
    await edit(second)
    expect(created.data?.inheritedEventCount).toBe(firstTurnEnd + 1)
    await edit(third)
    expect(created.data?.inheritedEventCount).toBe(secondTurnEnd + 1)
    await ctx.fiber.dispose()
  })

  it('adds the edited text after the attachments of a message that had none', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'caption-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [FILE])
    const { followup } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await controller.editMessage({ sessionId: source.id, messageId: edited, text: 'caption' }, SOURCE)
    await controller.editMessage({ sessionId: source.id, messageId: edited, text: '' }, SOURCE)

    expect(followup.mock.calls.map(([message]) => message.content)).toEqual([
      [FILE, { type: 'text', text: 'caption' }],
      [FILE],
    ])
    await ctx.fiber.dispose()
  })

  it('continues a stored source within its persisted events', async () => {
    const ctx = await baseContext()
    await mountTestPersistence(ctx)
    workspaceRegistry(ctx)
    const first = createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } })
    const second = createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } })
    const events: SessionEvent[] = [
      { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
      { type: 'user/message', seq: SessionSeq(1), time: 2, data: first, surfaceOp: 'append' },
      { type: 'turn/end', seq: SessionSeq(2), time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
      { type: 'turn/start', seq: SessionSeq(3), time: 4, data: { turn: 2 } },
      { type: 'user/message', seq: SessionSeq(4), time: 5, data: second, surfaceOp: 'append' },
      { type: 'turn/end', seq: SessionSeq(5), time: 6, data: { turn: 2, reason: { kind: 'completed' } } },
    ]
    const header = await storeSession(ctx, buildSessionHeader(brandString<SessionId>('stored-source'), { cwd: '/workspace' }), events)
    const { followup, created } = captureCreation(ctx)
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')

    await controller.editMessage({ sessionId: header.id, messageId: second.id, text: 'second, edited' }, SOURCE)

    expect(created.data?.inheritedEventCount).toBe(3)
    expect(followup).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('maps observation, Workspace lookup, Agent creation, and queue failures', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'failing-source', { origin: 'rewind', parentSession: brandString<SessionId>('archived') })
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const controller = new SessionCommandController(ctx, controllerAgents(ctx), '/default')
    const edit = () => controller.editMessage({ sessionId: source.id, messageId: edited, text: 'again' }, SOURCE)

    const observe = vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValueOnce(new Error('storage offline'))
    await expect(edit()).rejects.toMatchObject({
      code: 'gateway/internal', message: 'edit source unavailable for session "failing-source": Error: storage offline',
    })
    observe.mockRestore()
    const trace = vi.spyOn(ctx.sessionQuery, 'traceSession').mockRejectedValueOnce(new Error('lineage unavailable'))
    await expect(edit()).rejects.toMatchObject({ code: 'gateway/internal', message: expect.stringContaining('lineage unavailable') as string })
    trace.mockRestore()
    vi.spyOn(ctx.sessionQuery, 'traceSession').mockResolvedValue({ ancestors: [] } as never)
    const create = vi.spyOn(ctx.agents, 'createFromData').mockRejectedValueOnce(new Error('factory failed'))
    await expect(edit()).rejects.toMatchObject({
      code: 'gateway/internal', message: 'failed to edit a message of session "failing-source": Error: factory failed',
    })
    create.mockRestore()
    const { followup } = captureCreation(ctx)
    followup.mockImplementationOnce(() => { throw new Error('inbox closed') })
    await expect(edit()).rejects.toMatchObject({ code: 'session/agent-busy', details: { reason: 'Error: inbox closed' } })
    await ctx.fiber.dispose()
  })

  it('records a non-owner caller on the resent message', async () => {
    const ctx = await baseContext()
    workspaceRegistry(ctx)
    const source = await sourceSession(ctx, 'principal-source')
    completedTurn(source, 1, [{ type: 'text', text: 'first' }])
    const edited = completedTurn(source, 2, [{ type: 'text', text: 'second' }])
    const { followup } = captureCreation(ctx)
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }), cwd: '/tmp',
    })
    const principal = { kind: 'share-viewer', shareId: 'share-1', actor: { subjectId: 'subject-1' } } as Principal
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      request: { namespace: 'session', method: 'editMessage', args: {} },
      service: 'sessionController',
      peer: { id: 'edit-peer' as PeerId, ctx, principal, interactions: 'answer', signal, dispose: async () => {} },
      signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }

    await ctx.extend({ invocation }).sessionController.editMessage(
      { sessionId: source.id, messageId: edited, text: 'again' }, signal,
    )
    expect(followup.mock.calls[0]?.[0].source).toMatchObject({ kind: 'user', principal })
    await ctx.fiber.dispose()
  })
})
