/** A build session whose frames the spec emits, for components that only follow a session's frames. */
import type { BuildFrame } from '../src/client/build/scheduler.ts'
import type { BuildListener, BuildSession } from '../src/client/build/session.ts'

/**
 * A frame of one board with nothing drawn yet, with the given fields over it.
 * @param fields - fields to set.
 * @returns the frame.
 */
export function buildFrame(fields: Partial<BuildFrame> = {}): BuildFrame {
  return {
    time: 0, cursors: [], units: [], badges: [], status: [], reveals: [], skeletons: [], done: false,
    boards: [{ id: 'home', name: 'Home', width: 1280, avatars: [], drawn: 0, total: 0 }], ...fields,
  }
}

/**
 * A session the spec drives.
 * @returns the session, the emitter of its next frame (undefined ends it), and its listener count.
 */
export function fakeSession() {
  let current: BuildFrame | undefined
  let finished = false
  const listeners = new Set<BuildListener>()
  const session = {
    get current() { return current },
    get finished() { return finished },
    subscribe: (listener: BuildListener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  } as Pick<BuildSession, 'current' | 'finished' | 'subscribe'> as BuildSession
  const emit = (frame: BuildFrame | undefined): void => {
    current = frame
    if (frame === undefined) finished = true
    for (const listener of [...listeners]) listener(frame)
  }
  return { session, emit, listeners: () => listeners.size }
}
