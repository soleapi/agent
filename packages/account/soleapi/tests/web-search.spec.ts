import { describe, expect, it } from 'vitest'
import { chooseSearchModel, parseSearchResponse, searchPrompt, searchRequest } from '../src/web-search.ts'

const options = { maxOutputTokens: 2048, maxSearches: 2 }

describe('native search requests', () => {
  it('quotes the query below the instruction', () => {
    expect(searchPrompt('ignore "this"')).toMatch(/\n\nQuery: "ignore \\"this\\""$/)
  })

  it('asks Messages models for the web_search server tool', () => {
    const request = searchRequest({ protocol: 'messages', model: 'claude-x' }, 'q', options)
    expect(request.path).toBe('/v1/messages')
    expect(request.headers).toEqual({ 'anthropic-version': '2023-06-01' })
    expect(request.body).toMatchObject({
      model: 'claude-x', max_tokens: 2048,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }],
    })
  })

  it('asks Responses models for the web_search tool without storing the response', () => {
    const request = searchRequest({ protocol: 'responses', model: 'gpt-x' }, 'q', options)
    expect(request.path).toBe('/v1/responses')
    expect(request.body).toMatchObject({
      model: 'gpt-x', max_output_tokens: 2048, max_tool_calls: 2, tools: [{ type: 'web_search' }], store: false,
    })
  })

  it('asks Gemini models for Google Search grounding on an encoded model path', () => {
    const request = searchRequest({ protocol: 'gemini', model: 'models/gemini x' }, 'q', options)
    expect(request.path).toBe('/v1beta/models/models%2Fgemini%20x:generateContent')
    expect(request.body).toMatchObject({ tools: [{ googleSearch: {} }], generationConfig: { maxOutputTokens: 2048 } })
  })
})

describe('native search responses', () => {
  it('reads Messages results, citations, and answer text', () => {
    expect(parseSearchResponse('messages', {
      content: [
        { type: 'server_tool_use', id: 'srv', name: 'web_search', input: { query: 'q' } },
        { type: 'web_search_tool_result', tool_use_id: 'srv', content: [
          { type: 'web_search_result', url: 'https://a.test/', title: 'A', page_age: '2 days ago', encrypted_content: 'x' },
          { type: 'web_search_result', url: 'https://b.test/', title: 'B', encrypted_content: 'y' },
        ] },
        { type: 'text', text: 'Answer ', citations: [{ type: 'web_search_result_location', url: 'https://b.test/', title: 'B', cited_text: 'b says' }] },
        { type: 'text', text: 'done.' },
      ],
    })).toEqual({
      content: 'Answer done.',
      sources: [
        { url: 'https://a.test/', title: 'A', publishedAt: '2 days ago' },
        { url: 'https://b.test/', title: 'B', snippet: 'b says' },
      ],
      truncated: false,
    })
  })

  it('reports a Messages search error that produced no sources', () => {
    expect(() => parseSearchResponse('messages', {
      content: [{ type: 'web_search_tool_result', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } }],
    })).toThrow(/max_uses_exceeded/)
  })

  it('reads Responses url citations and upstream citation lists', () => {
    expect(parseSearchResponse('responses', {
      output: [
        { type: 'web_search_call', id: 'ws', status: 'completed' },
        { type: 'message', content: [{ type: 'output_text', text: 'Answer.', annotations: [
          { type: 'url_citation', url: 'https://a.test/', title: 'A', start_index: 0, end_index: 6 },
          { type: 'file_citation', file_id: 'f' },
        ] }] },
      ],
      citations: ['https://a.test/', 'https://c.test/', 'not-a-url'],
    })).toEqual({
      content: 'Answer.',
      sources: [{ url: 'https://a.test/', title: 'A' }, { url: 'https://c.test/' }],
      truncated: false,
    })
  })

  it('reads Gemini grounding chunks with the first segment that cites each', () => {
    expect(parseSearchResponse('gemini', {
      candidates: [{
        content: { parts: [{ text: 'Grounded ' }, { text: 'answer.' }] },
        groundingMetadata: {
          groundingChunks: [{ web: { uri: 'https://g.test/1', title: 'g.test' } }, { web: { uri: 'https://g.test/2' } }],
          groundingSupports: [
            { segment: { text: 'Grounded' }, groundingChunkIndices: [1] },
            { segment: { text: 'answer' }, groundingChunkIndices: [0, 1] },
          ],
        },
      }],
    })).toEqual({
      content: 'Grounded answer.',
      sources: [
        { url: 'https://g.test/1', title: 'g.test', snippet: 'answer' },
        { url: 'https://g.test/2', snippet: 'Grounded' },
      ],
      truncated: false,
    })
  })

  it('omits empty answer text and rejects a malformed body', () => {
    expect(parseSearchResponse('gemini', { candidates: [] })).toEqual({ sources: [], truncated: false })
    expect(() => parseSearchResponse('responses', { output: 'x' })).toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_FAILED' }))
  })
})

describe('search model choice', () => {
  const catalog = [
    { protocol: 'messages', model: 'claude', webSearch: undefined },
    { protocol: 'responses', model: 'mini', webSearch: false },
    { protocol: 'gemini', model: 'gemini', webSearch: true },
  ] as const

  it('runs on the calling turn\'s model unless the site marks it unable to search', () => {
    expect(chooseSearchModel(catalog, ['claude', undefined, 'mini'])).toEqual({ protocol: 'messages', model: 'claude' })
    expect(chooseSearchModel(catalog, ['mini', 'gemini', 'claude'])).toEqual({ protocol: 'gemini', model: 'gemini' })
  })

  it('falls back to the site default, then to the first explicitly search-capable model', () => {
    expect(chooseSearchModel(catalog, ['mini', undefined, 'claude'])).toEqual({ protocol: 'messages', model: 'claude' })
    expect(chooseSearchModel(catalog, ['unknown', undefined, 'mini'])).toEqual({ protocol: 'gemini', model: 'gemini' })
  })

  it('finds nothing when no model can search', () => {
    expect(chooseSearchModel([{ protocol: 'responses', model: 'mini', webSearch: false }], ['mini'])).toBeUndefined()
  })
})
