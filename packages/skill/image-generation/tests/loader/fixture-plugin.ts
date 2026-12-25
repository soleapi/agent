/** Scripted model and signed-in account for the image generation Loader composition. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'

function call(name: string, args: object): StreamChunk[] {
  const block = { type: 'tool-call' as const, id: brandString<ToolCallId>(`call-${randomUUID()}`), name, arguments: JSON.stringify(args) }
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments },
    { type: 'block-end', index: 0, block },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

const DONE: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'Drawn' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'Drawn' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

/** Load the skill, draw once, then answer; each step follows from the tool results already in the request. */
class ScriptedAdapter extends LlmAdapter {
  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const results = options.messages.filter(message => message.role === 'tool').length
    if (results === 0) yield* call('skill', { name: 'image-generation' })
    else if (results === 1) yield* call('generate_image', { prompt: 'a lighthouse at dusk', aspect_ratio: '3:2' })
    else yield* DONE
  }
}

export const name = 'image-generation-fixtures'
export const inject = ['llm']

/** Register the scripted model and an account whose credential is a fixed agent token for the mock SoleAPI. */
export function apply(ctx: Context): void {
  ctx.llm.registerAdapter(['image-generation-mock'], new ScriptedAdapter())
  ctx.provide('deepseekAccount', {
    endpointFor: async (site: string) => site,
    resolveRequestCredential: async (url: string) => url.startsWith(process.env.DSH_SOLEAPI_ORIGIN ?? '\0')
      ? { headers: { authorization: 'Bearer sole_oat_fixture' }, revoked: new AbortController().signal, reject: async () => {} }
      : undefined,
  } as never)
}
