/** Page model requests keep only answer text and report every failure, including non-Error throws and aborted calls. */
import type { Context } from '@deepseek-ai/cordis'
import type { PreparedLlmCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import { expect, it, vi } from 'vitest'
import { PageAsk, type AskRecord } from '../src/ask.ts'

const SETTINGS = { provider: 'p', model: 'm', maxPromptChars: 100, maxOutputTokens: 10, perMinute: 10 }

/** A prepared call that only streams; PageAsk reads nothing else from it. */
function fakeLlm(prepare: () => Promise<Pick<PreparedLlmCall, 'stream'> & { config: object }>): Pick<Context['llm'], 'prepareCall'> {
  return { prepareCall: vi.fn(async () => await prepare() as Partial<PreparedLlmCall> as PreparedLlmCall) }
}

it('joins text blocks and skips reasoning', async () => {
  const chunks: StreamChunk[] = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const ask = new PageAsk(fakeLlm(async () => ({ config: {}, async *stream() { yield* chunks } })), SETTINGS, async () => {})
  expect(await ask.ask('a', 'q', new AbortController().signal)).toBe('answer')
})

it('reports an aborted call and a non-Error failure', async () => {
  const records: AskRecord[] = []
  const aborted: StreamChunk[] = [{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'aborted', message: 'stopped' } } }]
  const log = async (record: AskRecord): Promise<void> => { records.push(record) }
  const stopped = new PageAsk(fakeLlm(async () => ({ config: {}, async *stream() { yield* aborted } })), SETTINGS, log)
  await expect(stopped.ask('a', 'q', new AbortController().signal)).rejects.toThrow('The model request failed: stopped')
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a provider may reject with a non-Error value
  const broken = new PageAsk(fakeLlm(() => Promise.reject('no route')), SETTINGS, log)
  await expect(broken.ask('a', 'q', new AbortController().signal)).rejects.toThrow('The model request failed: no route')
  expect(records.map(record => record.kind)).toEqual(['request', 'failure', 'failure'])
})
