/**
 * Web search through a SoleAPI chat model's native search tool: one non-streaming request per query, its answer and
 * citations normalized to the `ctx.web` search result.
 */
import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import { WebError } from '@deepseek-ai/dsh-web'
import { z } from 'zod'

/** Wire protocol a SoleAPI catalog model is served through. */
export type SearchProtocol = 'messages' | 'responses' | 'gemini'

/** The model one search runs on. */
export interface SearchTarget {
  readonly protocol: SearchProtocol
  /** Catalog model id sent to the gateway. */
  readonly model: string
}

/** A catalog model as search selection reads it. */
export interface SearchCandidate extends SearchTarget {
  /** Site capability: false marks a model whose native search the gateway cannot serve; absent means available. */
  readonly webSearch?: boolean | undefined
}

/**
 * Choose the model one search runs on: the calling turn's model, the configured search model, then the site default,
 * whichever can search first; otherwise the first catalog model the site explicitly marks search-capable.
 * @param catalog - the account's catalog models in site order.
 * @param preferred - ids of the calling turn's model, the configured model, and the site default; undefined entries skip.
 * @returns the chosen model, or undefined when no catalog model can search.
 */
export function chooseSearchModel(
  catalog: readonly SearchCandidate[],
  preferred: readonly (string | undefined)[],
): SearchTarget | undefined {
  const byId = new Map(catalog.map(model => [model.model, model]))
  const chosen = preferred.map(id => id === undefined ? undefined : byId.get(id))
    .find(model => model !== undefined && model.webSearch !== false)
    ?? catalog.find(model => model.webSearch === true)
  return chosen === undefined ? undefined : { protocol: chosen.protocol, model: chosen.model }
}

/** Request options shared by every protocol. */
export interface SearchRequestOptions {
  /** Output token budget of the answer; Messages requires one. */
  readonly maxOutputTokens: number
  /** Upper bound on searches the model may run for one query. */
  readonly maxSearches: number
}

/** A gateway request ready for the authenticated SoleAPI transport. */
export interface SearchHttpRequest {
  /** Path below the SoleAPI origin. */
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

/**
 * Build the instruction one search sends; the query is quoted so its text cannot read as part of the instruction.
 * @param query - the model's search query.
 * @returns the user message text.
 */
export function searchPrompt(query: string): string {
  return 'Search the web for the query below and answer it from the search results only. Keep the answer concise '
    + 'and factual, and do not add information the results do not contain.\n\n'
    + `Query: ${JSON.stringify(query)}`
}

/**
 * Build the native-search request for one query.
 * @param target - protocol and model the search runs on.
 * @param query - the model's search query.
 * @param options - output budget and search count.
 * @returns path, headers, and JSON body of the request.
 */
export function searchRequest(target: SearchTarget, query: string, options: SearchRequestOptions): SearchHttpRequest {
  const text = searchPrompt(query)
  switch (target.protocol) {
    case 'messages':
      return {
        path: '/v1/messages',
        headers: { 'anthropic-version': '2023-06-01' },
        body: {
          model: target.model,
          max_tokens: options.maxOutputTokens,
          messages: [{ role: 'user', content: [{ type: 'text', text }] }],
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: options.maxSearches }],
        },
      }
    case 'responses':
      return {
        path: '/v1/responses',
        headers: {},
        body: {
          model: target.model,
          input: text,
          max_output_tokens: options.maxOutputTokens,
          max_tool_calls: options.maxSearches,
          tools: [{ type: 'web_search' }],
          store: false,
        },
      }
    case 'gemini':
      return {
        path: `/v1beta/models/${encodeURIComponent(target.model)}:generateContent`,
        headers: {},
        body: {
          contents: [{ role: 'user', parts: [{ text }] }],
          tools: [{ googleSearch: {} }],
          generationConfig: { maxOutputTokens: options.maxOutputTokens },
        },
      }
  }
}

const messagesResponse = z.object({
  content: z.array(z.union([
    z.object({
      type: z.literal('text'),
      text: z.string(),
      citations: z.array(z.object({ url: z.string().optional(), title: z.string().nullish(), cited_text: z.string().optional() }))
        .nullish(),
    }),
    z.object({
      type: z.literal('web_search_tool_result'),
      content: z.union([
        z.array(z.object({
          type: z.literal('web_search_result'),
          url: z.string(),
          title: z.string().nullish(),
          page_age: z.string().nullish(),
        })),
        z.object({ type: z.literal('web_search_tool_result_error'), error_code: z.string() }),
      ]),
    }),
    z.object({ type: z.string() }),
  ])),
})

const responsesResponse = z.object({
  output: z.array(z.union([
    z.object({
      type: z.literal('message'),
      content: z.array(z.union([
        z.object({
          type: z.literal('output_text'),
          text: z.string(),
          annotations: z.array(z.union([
            z.object({ type: z.literal('url_citation'), url: z.string(), title: z.string().nullish() }),
            z.object({ type: z.string() }),
          ])).nullish(),
        }),
        z.object({ type: z.string() }),
      ])),
    }),
    z.object({ type: z.string() }),
  ])),
  /** URL-only citations some Responses-compatible upstreams return beside the output. */
  citations: z.array(z.string()).nullish(),
})

const geminiResponse = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional() })).nullish() }).nullish(),
    groundingMetadata: z.object({
      groundingChunks: z.array(z.object({ web: z.object({ uri: z.string(), title: z.string().nullish() }).nullish() }))
        .nullish(),
      groundingSupports: z.array(z.object({
        segment: z.object({ text: z.string().nullish() }).nullish(),
        groundingChunkIndices: z.array(z.number().int()).nullish(),
      })).nullish(),
    }).nullish(),
  })).nullish(),
})

/** Ordered, URL-deduplicated sources; a later sighting only fills fields the first one lacked. */
class SourceList {
  private readonly byUrl = new Map<string, { url: string; title?: string; snippet?: string; publishedAt?: string }>()

  add(url: string, fields: {
    title?: string | null | undefined
    snippet?: string | null | undefined
    publishedAt?: string | null | undefined
  }): void {
    if (!/^https?:\/\//i.test(url)) return
    const entry = this.byUrl.get(url) ?? { url }
    if (entry.title === undefined && fields.title) entry.title = fields.title
    if (entry.snippet === undefined && fields.snippet) entry.snippet = fields.snippet
    if (entry.publishedAt === undefined && fields.publishedAt) entry.publishedAt = fields.publishedAt
    this.byUrl.set(url, entry)
  }

  list(): WebSearchSource[] {
    return [...this.byUrl.values()]
  }
}

function result(text: string, sources: WebSearchSource[]): WebSearchResult {
  const content = text.trim()
  return { ...content === '' ? {} : { content }, sources, truncated: false }
}

function malformed(protocol: SearchProtocol, error: z.ZodError): never {
  throw new WebError(`SoleAPI ${protocol} search response is malformed`, 'WEB_PROVIDER_FAILED', { cause: error })
}

/**
 * Read the answer text and cited sources from a native-search response.
 * @param protocol - protocol the request used.
 * @param json - parsed response body.
 * @returns the answer and its sources, in citation order.
 */
export function parseSearchResponse(protocol: SearchProtocol, json: unknown): WebSearchResult {
  const sources = new SourceList()
  switch (protocol) {
    case 'messages': {
      const parsed = messagesResponse.safeParse(json)
      if (!parsed.success) return malformed(protocol, parsed.error)
      let text = ''
      const errors: string[] = []
      for (const block of parsed.data.content) {
        if (block.type === 'text' && 'text' in block) {
          text += block.text
          for (const citation of block.citations ?? []) {
            if (citation.url !== undefined) sources.add(citation.url, { title: citation.title, snippet: citation.cited_text })
          }
        } else if (block.type === 'web_search_tool_result' && 'content' in block) {
          if (Array.isArray(block.content)) {
            for (const item of block.content) sources.add(item.url, { title: item.title, publishedAt: item.page_age })
          } else errors.push(block.content.error_code)
        }
      }
      const found = sources.list()
      if (found.length === 0 && errors.length > 0) {
        throw new WebError(`SoleAPI search failed: ${errors.join(', ')}`, 'WEB_PROVIDER_FAILED')
      }
      return result(text, found)
    }
    case 'responses': {
      const parsed = responsesResponse.safeParse(json)
      if (!parsed.success) return malformed(protocol, parsed.error)
      let text = ''
      for (const item of parsed.data.output) {
        if (item.type !== 'message' || !('content' in item)) continue
        for (const part of item.content) {
          if (part.type !== 'output_text' || !('text' in part)) continue
          text += part.text
          for (const annotation of part.annotations ?? []) {
            if (annotation.type === 'url_citation' && 'url' in annotation) sources.add(annotation.url, { title: annotation.title })
          }
        }
      }
      for (const url of parsed.data.citations ?? []) sources.add(url, {})
      return result(text, sources.list())
    }
    case 'gemini': {
      const parsed = geminiResponse.safeParse(json)
      if (!parsed.success) return malformed(protocol, parsed.error)
      const candidate = parsed.data.candidates?.[0]
      const text = (candidate?.content?.parts ?? []).map(part => part.text ?? '').join('')
      const chunks = candidate?.groundingMetadata?.groundingChunks ?? []
      const snippets = new Map<number, string>()
      for (const support of candidate?.groundingMetadata?.groundingSupports ?? []) {
        const segment = support.segment?.text
        if (!segment) continue
        for (const index of support.groundingChunkIndices ?? []) if (!snippets.has(index)) snippets.set(index, segment)
      }
      chunks.forEach((chunk, index) => {
        if (chunk.web) sources.add(chunk.web.uri, { title: chunk.web.title, snippet: snippets.get(index) })
      })
      return result(text, sources.list())
    }
  }
}
