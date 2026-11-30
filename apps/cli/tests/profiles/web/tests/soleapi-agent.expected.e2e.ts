/** The packaged Web profile drives native sign-in and one model per protocol, including native web search. */
import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { text as readText } from 'node:stream/consumers'
import { expect, it } from 'vitest'
import { webGet, webRequest, withDefaultWeb } from './default-web-process.ts'

const credential = 'sole_oat_' + 'a'.repeat(43)
const standard = { name: 'Standard', multiplier: '1' }
// reasoningLevels: the site's configured levels ([] = reasoning without configured levels, null = no reasoning).
const models = [
  { id: 'check-messages', path: '/v1/messages', protocol: 'messages', groups: [{ name: 'Promo', multiplier: '0.8' }, standard],
    reasoningLevels: ['none', 'low', 'high', 'turbo'] },
  { id: 'check-responses', path: '/v1/responses', protocol: 'responses', groups: [standard], reasoningLevels: [] },
  { id: 'check-gemini', path: '/v1beta/models/check-gemini:streamGenerateContent', protocol: 'gemini', groups: [standard],
    reasoningLevels: null },
] as const

type Protocol = typeof models[number]['protocol']
type ToolDeclaration = { name?: string; functionDeclarations?: { name: string }[] }
type NativeTool = { type?: string; googleSearch?: unknown }

type Action = 'read' | 'search' | 'text'

function readMarker(protocol: Protocol) { return `soleapi local file read via ${protocol}` }
function searchSource(protocol: Protocol) { return `https://search.test/${protocol}` }
const searchQuery = 'soleapi native search probe'

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
}

function sse(res: ServerResponse, frames: Record<string, unknown>[], events = false) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const frame of frames) {
    if (events) res.write(`event: ${String(frame.type)}\n`)
    res.write(`data: ${JSON.stringify(frame)}\n\n`)
  }
  res.end()
}

function modelReply(res: ServerResponse, protocol: Protocol, action: Action, file: string) {
  const text = `verified-${protocol}`
  const tool = action !== 'text'
  const name = action === 'search' ? 'web_search' : 'read'
  const args = action === 'search' ? { queries: [searchQuery] } : { file_path: file }
  if (protocol === 'messages') {
    sse(res, [
      { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model: 'check-messages',
        content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: tool
        ? { type: 'tool_use', id: `toolu_${action}`, name, input: {} }
        : { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: tool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(args) } : { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ], true)
    return
  }
  if (protocol === 'responses') {
    const item = tool
      ? { type: 'function_call', id: `fc_${action}`, call_id: `call_${action}`, name, arguments: JSON.stringify(args) }
      : { type: 'message', id: 'msg_test', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }
    sse(res, [
      { type: 'response.created', response: { id: 'resp_test' } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_test', status: 'completed',
        output: [item], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } },
    ])
    return
  }
  const parts = tool ? [{ functionCall: { name, args } }] : [{ text }]
  sse(res, [{ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 } }])
}

// The native-search answer each protocol's upstream returns for a non-streaming search request.
function searchReply(res: ServerResponse, protocol: Protocol) {
  const url = searchSource(protocol)
  const text = `searched-${protocol}`
  if (protocol === 'messages') {
    json(res, { content: [
      { type: 'server_tool_use', id: 'srvtoolu_test', name: 'web_search', input: { query: searchQuery } },
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_test',
        content: [{ type: 'web_search_result', url, title: `Result ${protocol}`, encrypted_content: 'x' }] },
      { type: 'text', text, citations: [{ type: 'web_search_result_location', url, title: `Result ${protocol}`, cited_text: 'cited' }] },
    ] })
  } else if (protocol === 'responses') {
    json(res, { output: [
      { type: 'web_search_call', id: 'ws_test', status: 'completed' },
      { type: 'message', content: [{ type: 'output_text', text, annotations: [{ type: 'url_citation', url, title: `Result ${protocol}` }] }] },
    ] })
  } else {
    json(res, { candidates: [{ content: { parts: [{ text }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: url, title: `Result ${protocol}` } }] } }] })
  }
}

// Whether a request body asks for the protocol's native search tool rather than a chat turn.
function nativeSearch(tools: NativeTool[] | undefined): boolean {
  return tools?.some(tool => tool.type === 'web_search_20250305' || tool.type === 'web_search' || tool.googleSearch !== undefined) === true
}

it('authorizes, streams all three protocols through one provider, searches natively, and clears a revoked grant', async (test) => {
  let consent: URL | undefined
  let workspace = ''
  let catalogReady = false
  let revoked = false
  const requests: Array<{ protocol: Protocol; input: string; userAgent: string | undefined }> = []
  const searches: Array<{ protocol: Protocol; model: string | undefined; query: string }> = []
  const attempts = new Map<Protocol, number>()
  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname
      if (path === '/api/public/oauth/token') {
        const form = new URLSearchParams(await readText(req))
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
        if (form.get('client_id') !== 'soleapi-agent' || form.get('grant_type') !== 'authorization_code'
          || consent?.searchParams.get('code_challenge') !== challenge
          || consent.searchParams.get('redirect_uri') !== form.get('redirect_uri')) {
          json(res, {}, 400)
          return
        }
        json(res, { code: 200, data: { access_token: credential, token_type: 'Bearer',
          expires_at: Math.floor(Date.now() / 1000) + 3600, profile: { name: 'Test account', email: 't****@example.test' } } })
        return
      }
      if (req.headers.authorization !== `Bearer ${credential}` || revoked) {
        res.setHeader('x-soleapi-auth-status', 'invalid_grant')
        json(res, {}, 401)
        return
      }
      if (path === '/v1/agent/models') {
        if (!catalogReady) { json(res, {}, 503); return }
        json(res, { defaultModel: models[0].id, models: models.map(model => ({ id: model.id, name: model.id, protocol: model.protocol,
          contextWindow: 64_000, maxOutputTokens: 4_096, capabilities: { reasoning: model.reasoningLevels !== null },
          // A model without reasoning omits the field, as a backend predating it does.
          reasoningLevels: model.reasoningLevels ?? undefined, groups: model.groups })) })
        return
      }
      if (path === '/v1/usage') {
        const period = { cost: '1.25', requests: 1, totalTokens: 4, topModels: [] }
        json(res, { remaining: '5', periods: { today: period, last7d: period, last30d: period } })
        return
      }
      const geminiSearch = /^\/v1beta\/models\/([^/:]+):generateContent$/.exec(path)
      const model = models.find(model => model.path === path || (geminiSearch !== null && model.id === geminiSearch[1]))
      if (model === undefined) { json(res, { path }, 404); return }
      const input = await readText(req)
      const body = JSON.parse(input) as { model?: string; tools?: NativeTool[] }
      if (geminiSearch !== null || nativeSearch(body.tools)) {
        searches.push({ protocol: model.protocol, model: body.model ?? geminiSearch?.[1], query: input })
        searchReply(res, model.protocol)
        return
      }
      if (!input.includes(model.id) && model.protocol !== 'gemini') { json(res, {}, 400); return }
      requests.push({ protocol: model.protocol, input, userAgent: req.headers['user-agent'] })
      // Inspect the tools offered on this request. Older messages may also mention the tool.
      const { tools } = JSON.parse(input) as { tools?: ToolDeclaration[] }
      const offers = (name: string) => tools?.some(tool => tool.name === name
        || tool.functionDeclarations?.some(declaration => declaration.name === name)) === true
      const hasTools = offers('read') && offers('web_search')
      const index = attempts.get(model.protocol) ?? 0
      if (hasTools) attempts.set(model.protocol, index + 1)
      const action: Action = !hasTools ? 'text' : index === 0 ? 'read' : index === 1 ? 'search' : 'text'
      modelReply(res, model.protocol, action, join(workspace, `probe-${model.protocol}.txt`))
    })().catch(() => { res.destroy() })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  test.onTestFinished(() => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  }))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('SoleAPI test service has no TCP address')
  const origin = `http://127.0.0.1:${address.port}`

  await withDefaultWeb(test, async ({ root, url }) => {
    const auth = await webGet(url, test.signal)
    const authCookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
    if (authCookie === undefined) throw new Error('Web profile did not issue a cookie')
    const cookie = authCookie
    async function rpc<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
      const rpcId = randomUUID()
      const signal = AbortSignal.any([test.signal, AbortSignal.timeout(12_000)])
      const response = await webRequest(new URL(`/api/${method}`, url), signal, {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
      }).catch((error: unknown) => { throw new Error(`${method} request did not finish`, { cause: error }) })
      expect(response.status, method).toBe(200)
      const wire = JSON.parse(response.text) as { result: { ok: true; value: T } | { ok: false; error: unknown } }
      if (!wire.result.ok) throw new Error(`${method}: ${JSON.stringify(wire.result.error)}`)
      return wire.result.value
    }
    type Account = { status: string; attempt?: { authorizeUrl?: string; phase: string } }
    expect((await rpc<Account>('account/getState')).status).toBe('signed-out')
    await rpc('account/startSignIn', { callbackOrigin: new URL(url).origin, loginSource: 'web' })
    let launch: string | undefined
    await expect.poll(async () => {
      launch = (await rpc<Account>('account/getState')).attempt?.authorizeUrl
      return launch
    }).toMatch(/\/oauth\/authorize\?/)
    if (launch === undefined) throw new Error('SoleAPI consent URL was not published')
    consent = new URL(launch)
    expect(consent.origin).toBe(origin)
    const callback = new URL(consent.searchParams.get('redirect_uri') ?? '')
    callback.searchParams.set('code', 'test-code')
    callback.searchParams.set('state', consent.searchParams.get('state') ?? '')
    const browser = await webGet(callback, AbortSignal.any([test.signal, AbortSignal.timeout(12_000)]))
    expect(browser.status).toBe(302)
    expect(new URL(browser.headers.location ?? '').pathname).toBe('/oauth/authorized')
    expect((await rpc<Account>('account/getState')).status).toBe('credential-stored')
    expect(await rpc('account/getBalance')).toMatchObject({ status: 'ready', value: [{ balance: '5' }] })
    type CatalogModel = { id: string; name: string; reasoning?: { efforts: Array<{ id: string }> } }
    type Catalog = { groups: Array<{ id: string; models: CatalogModel[] }> }
    expect(await rpc<Catalog>('session/modelCatalog')).toMatchObject({ groups: [{ id: 'soleapi', models: [{ id: 'auto' }] }] })
    catalogReady = true
    await rpc('session/initializeDefaultModel')
    const listing = await rpc<Catalog>('session/modelCatalog')
    expect(listing.groups.map(group => group.id)).toEqual(['soleapi'])
    expect(listing.groups[0]?.models.map(model => model.id)).toEqual(models.map(model => model.id))
    expect(listing.groups[0]?.models.map(model => model.name))
      .toEqual(['check-messages', 'check-responses ×1', 'check-gemini ×1'])
    // Site levels win ("none" is "off", unknown words drop); without them a model outside the vendor catalog gets low…high.
    expect(listing.groups[0]?.models.map(model => model.reasoning?.efforts.map(effort => effort.id)))
      .toEqual([['off', 'low', 'high'], ['low', 'medium', 'high'], undefined])
    const { sessionId } = await rpc<{ sessionId: string }>('session/create', { request: { cwd: root } })

    for (const model of models) {
      await rpc('session/selectModel', { request: { sessionId, provider: 'soleapi', model: model.id } })
      await rpc('session/prompt', { request: { sessionId, requestId: `soleapi-${randomUUID()}`,
        mode: 'queue', content: [{ type: 'text', text: 'Read the test file, search the web, and report the result' }] } })
      await expect.poll(async () => JSON.stringify(await rpc('session/page', {
        request: { address: { kind: 'session', sessionId }, maxMessages: 12 },
      })), { timeout: 20_000 }).toContain(`verified-${model.protocol}`)
      await expect.poll(() => requests.some(request => request.protocol === model.protocol &&
        request.input.includes(readMarker(model.protocol))), { message: `read result sent through ${model.protocol}` }).toBe(true)
      // The search ran on the selected model through its own protocol, and its cited source reached the model.
      await expect.poll(() => searches.some(search => search.protocol === model.protocol), { message: `search through ${model.protocol}` })
        .toBe(true)
      expect(searches.filter(search => search.protocol === model.protocol).map(search => search.model)).toEqual([model.id])
      expect(searches.find(search => search.protocol === model.protocol)?.query).toContain(searchQuery)
      await expect.poll(() => requests.some(request => request.protocol === model.protocol
        && request.input.includes(searchSource(model.protocol))), { message: `search result sent through ${model.protocol}` }).toBe(true)
    }
    expect(requests.every(request => request.userAgent === 'soleapi-agent')).toBe(true)
    revoked = true
    expect(await rpc('account/getBalance')).toBeNull()
    expect((await rpc<Account>('account/getState')).status).toBe('signed-out')
  }, { env: { DSH_SOLEAPI_ORIGIN: origin }, prepare: async (root) => {
    workspace = root
    await Promise.all(models.map(model => writeFile(join(root, `probe-${model.protocol}.txt`), readMarker(model.protocol))))
  } })
})
