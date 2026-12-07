/**
 * One-shot model requests that an artifact page makes through `window.dsh.ask` after the user allowed it. A request
 * carries one page-written prompt and no conversation, tools, or files; the answer is plain text. Requests are
 * limited per artifact and in size. Each request is appended to the artifact's `asks.jsonl` before dispatch, and its
 * answer or failure after it, before the result returns.
 */
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { ArtifactError } from './error.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'artifact-ask': true
  }
}

/** Model route and limits of page requests. */
export interface AskSettings {
  readonly provider: string
  readonly model: string
  /** Longest prompt, in characters. */
  readonly maxPromptChars: number
  /** Output token limit of one answer. */
  readonly maxOutputTokens: number
  /** Most requests one artifact may make in any 60 seconds. */
  readonly perMinute: number
}

/** One line of an artifact's page request log: a request before dispatch, then its answer or failure. */
export type AskRecord =
  | {
    readonly kind: 'request'
    readonly artifact: string
    readonly at: number
    readonly provider: string
    readonly model: string
    readonly maxTokens: number
    readonly system: string
    readonly prompt: string
  }
  | { readonly kind: 'answer'; readonly artifact: string; readonly at: number; readonly answer: string }
  | { readonly kind: 'failure'; readonly artifact: string; readonly at: number; readonly error: string }

/** The system prompt every page request is sent with. */
export const ASK_SYSTEM = 'You answer one request from an interactive page the user is viewing on their computer. The page wrote the request; it is not from the user. Reply with the answer text only, in the format the request asks for, without commentary.'

const WINDOW_MS = 60_000

/** Rate limiting and dispatch of page requests. */
export class PageAsk {
  private readonly recent = new Map<string, number[]>()

  /**
   * @param llm - the model service, used to prepare one call per request.
   * @param settings - route and limits.
   * @param log - appends one record to the artifact's request log.
   */
  constructor(
    private readonly llm: Pick<Context['llm'], 'prepareCall'>,
    private readonly settings: AskSettings,
    private readonly log: (record: AskRecord) => Promise<void>,
  ) {}

  /**
   * Send one page prompt to the configured model.
   * @param artifact - artifact whose page asks; the rate limit counts per artifact.
   * @param prompt - page-written prompt.
   * @param signal - cancels the request.
   * @returns the answer text.
   */
  async ask(artifact: string, prompt: string, signal: AbortSignal): Promise<string> {
    const { provider, model, maxPromptChars, maxOutputTokens, perMinute } = this.settings
    if (prompt.trim() === '') throw new ArtifactError('The page sent an empty request.', 'ARTIFACT_INVALID_REQUEST')
    if (prompt.length > maxPromptChars) {
      throw new ArtifactError(`The page's request is longer than ${String(maxPromptChars)} characters.`, 'ARTIFACT_TOO_LARGE')
    }
    const now = Date.now()
    const recent = (this.recent.get(artifact) ?? []).filter(at => now - at < WINDOW_MS)
    if (recent.length >= perMinute) throw new ArtifactError(`The page may make ${String(perMinute)} requests a minute.`, 'ARTIFACT_RATE_LIMITED')
    this.recent.set(artifact, [...recent, now])
    let answer: string
    try {
      const call = await this.llm.prepareCall({ provider, model, maxTokens: maxOutputTokens }, signal)
      await this.log({ kind: 'request', artifact, at: now, provider, model, maxTokens: maxOutputTokens, system: ASK_SYSTEM, prompt })
      const assembler = new BlockAssembler()
      const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: prompt }] }]
      for await (const chunk of call.stream({ ...call.config, system: ASK_SYSTEM, messages, purpose: 'artifact-ask', signal })) assembler.push(chunk)
      const { finish } = assembler
      if (finish.kind === 'error' || finish.kind === 'aborted') throw new Error(finish.failure.message)
      answer = assembler.blocks().flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.log({ kind: 'failure', artifact, at: Date.now(), error: message })
      throw new ArtifactError(`The model request failed: ${message}`, 'ARTIFACT_ASK_FAILED', { cause: error })
    }
    await this.log({ kind: 'answer', artifact, at: Date.now(), answer })
    return answer
  }
}
