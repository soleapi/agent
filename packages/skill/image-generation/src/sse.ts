/** Server-sent event reading for streamed image responses. */

/** One server-sent event: its `event` name, empty when absent, and its joined `data` lines. */
export interface ServerSentEvent {
  readonly event: string
  readonly data: string
}

/**
 * Read the events of a `text/event-stream` body in arrival order.
 * @param body - response body; it is released when iteration ends.
 * @returns the events; an event still open when the body ends is yielded last.
 */
export async function * readEvents(body: ReadableStream<Uint8Array>): AsyncIterable<ServerSentEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  let data: string[] = []
  const dispatch = (): ServerSentEvent | undefined => {
    const result = data.length === 0 ? undefined : { event, data: data.join('\n') }
    event = ''
    data = []
    return result
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r\n|\r|\n/u)
      // The last piece may be an incomplete line until the stream ends.
      buffer = done ? '' : lines.pop() ?? ''
      for (const line of lines) {
        if (line === '') {
          const next = dispatch()
          if (next !== undefined) yield next
          continue
        }
        if (line.startsWith(':')) continue
        const colon = line.indexOf(':')
        const field = colon === -1 ? line : line.slice(0, colon)
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /u, '')
        if (field === 'event') event = value
        else if (field === 'data') data.push(value)
      }
      if (done) {
        const last = dispatch()
        if (last !== undefined) yield last
        return
      }
    }
  }
  finally {
    await reader.cancel().catch(() => undefined)
  }
}
