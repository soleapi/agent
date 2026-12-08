/** The artifact frame guard cancels network navigations of artifact frames and frames inside them. */
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it } from 'vitest'
import { ARTIFACT_FRAME_NAME, guardArtifactFrames } from '../src/artifact-frames.ts'

interface FakeFrame { readonly name: string; readonly frameTreeNodeId: number; readonly parent: FakeFrame | null }

function setup() {
  // Frames of the window's frame tree; `create` adds a frame, and a spec removes one as the view does.
  const present = new Set<FakeFrame>()
  const contents = Object.assign(new EventEmitter(), { mainFrame: { get framesInSubtree() { return [...present] } } })
  guardArtifactFrames(contents as Partial<WebContents> as WebContents)
  const create = (frame: FakeFrame | null): void => {
    if (frame !== null) present.add(frame)
    contents.emit('frame-created', {}, { frame })
  }
  const remove = (frame: FakeFrame): void => { present.delete(frame) }
  const navigated = (isMainFrame: boolean): void => { contents.emit('did-frame-navigate', {}, 'blob:x', -1, '', isMainFrame, 1, 1) }
  const navigate = (frame: FakeFrame | null, url: string, isMainFrame = false): boolean => {
    let prevented = false
    contents.emit('will-frame-navigate', { frame, url, isMainFrame, preventDefault: () => { prevented = true } })
    return prevented
  }
  const start = (isMainFrame: boolean, isSameDocument: boolean): void => { contents.emit('did-start-navigation', { isMainFrame, isSameDocument }) }
  return { create, remove, navigated, navigate, start }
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

it('forgets removed frames when a frame is created, so mounting and unmounting frames does not keep their ids', () => {
  const { create, remove, navigate } = setup()
  create(app)
  create(artifact)
  create(nested)
  const thumbnails = Array.from({ length: 100 }, (_, index): FakeFrame =>
    ({ name: ARTIFACT_FRAME_NAME, frameTreeNodeId: 100 + index, parent: app }))
  for (const thumbnail of thumbnails) {
    create(thumbnail)
    expect(navigate(thumbnail, 'https://evil.example/')).toBe(true)
    remove(thumbnail)
  }
  create(other)
  // A navigation event of a frame no longer in the tree cannot happen; reaching the guard shows its id was dropped.
  for (const thumbnail of thumbnails) expect(navigate(thumbnail, 'https://evil.example/')).toBe(false)
  expect(navigate(artifact, 'https://evil.example/')).toBe(true)
  expect(navigate(nested, 'https://evil.example/')).toBe(true)
  // A frame created inside a guarded frame after the sweep is still guarded through its present parent.
  const late: FakeFrame = { name: 'late', frameTreeNodeId: 5, parent: nested }
  create(late)
  expect(navigate(late, 'https://evil.example/')).toBe(true)
})

it('forgets the frames inside a frame\'s previous document when the frame navigates', () => {
  const { create, remove, navigated, navigate } = setup()
  create(app)
  create(artifact)
  create(nested)
  remove(nested)
  navigated(true)
  expect(navigate(nested, 'https://evil.example/')).toBe(true)
  navigated(false)
  expect(navigate(nested, 'https://evil.example/')).toBe(false)
  expect(navigate(artifact, 'https://evil.example/')).toBe(true)
})
