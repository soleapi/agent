/** The artifact frame guard cancels network navigations of artifact frames and frames inside them. */
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { ARTIFACT_FRAME_NAME, guardArtifactFrames } from '../src/artifact-frames.ts'

interface FakeFrame { readonly name: string; readonly frameTreeNodeId: number; readonly parent: FakeFrame | null }

function setup() {
  const contents = new EventEmitter()
  guardArtifactFrames(contents as Partial<WebContents> as WebContents)
  const create = (frame: FakeFrame | null): void => { contents.emit('frame-created', {}, { frame }) }
  const navigate = (frame: FakeFrame | null, url: string, isMainFrame = false): boolean => {
    let prevented = false
    contents.emit('will-frame-navigate', { frame, url, isMainFrame, preventDefault: () => { prevented = true } })
    return prevented
  }
  const start = (isMainFrame: boolean, isSameDocument: boolean): void => { contents.emit('did-start-navigation', { isMainFrame, isSameDocument }) }
  return { create, navigate, start }
}

const app: FakeFrame = { name: '', frameTreeNodeId: 1, parent: null }
const artifact: FakeFrame = { name: ARTIFACT_FRAME_NAME, frameTreeNodeId: 2, parent: app }
const nested: FakeFrame = { name: 'inner', frameTreeNodeId: 3, parent: artifact }
const other: FakeFrame = { name: 'preview', frameTreeNodeId: 4, parent: app }

it('cancels navigations of artifact frames and their children except to blob documents', () => {
  const { create, navigate } = setup()
  for (const frame of [null, app, artifact, nested, other]) create(frame)
  expect(navigate(artifact, 'https://evil.example/?d=secret')).toBe(true)
  expect(navigate(artifact, 'data:text/html,x')).toBe(true)
  expect(navigate(artifact, 'not a url')).toBe(true)
  expect(navigate(nested, 'http://127.0.0.1:1/')).toBe(true)
  expect(navigate(artifact, 'blob:dsh-app://app/0f1e')).toBe(false)
  // A page that renames its frame stays guarded.
  expect(navigate({ ...artifact, name: 'renamed' }, 'https://evil.example/')).toBe(true)
  expect(navigate(other, 'https://example.com/')).toBe(false)
  expect(navigate(null, 'https://example.com/')).toBe(false)
  expect(navigate(artifact, 'https://example.com/', true)).toBe(false)
})

it('forgets the frames of an application document that navigated away', () => {
  const { create, navigate, start } = setup()
  create(artifact)
  start(false, false)
  start(true, true)
  expect(navigate(artifact, 'https://evil.example/')).toBe(true)
  start(true, false)
  expect(navigate(artifact, 'https://evil.example/')).toBe(false)
})
