/** Navigation guard that keeps artifact pages in an application window from navigating to the network. */
import type { WebContents } from 'electron'

/**
 * Name the artifact view gives each page frame (`ArtifactFrame` in `@deepseek-ai/dsh-client-ui-artifacts`). A page can
 * rename its own frame, so the guard reads the name only when the frame is created, before the page runs.
 */
export const ARTIFACT_FRAME_NAME = 'dsh-artifact'

/**
 * Cancel every navigation of an artifact frame, or of a frame inside one, to anything but a `blob:` document. The
 * frame policy of an artifact page blocks its requests but cannot stop the page from navigating itself, which would
 * carry data in the address; the cancellation happens before the request starts. The view replaces a page's document
 * only with a new `blob:` address, so those navigations proceed.
 *
 * The guard keeps the frame tree node ids of artifact frames and the frames inside them. Electron reports no frame
 * removal, so each frame creation and each frame navigation drops the ids no frame of the window has any longer: frames
 * the view removed, such as library thumbnails that left the view, and frames inside a document that navigated away.
 * The guarded ids therefore never outnumber the window's guarded frames by more than the frames removed since the last
 * creation or navigation.
 * @param contents - Application window contents; the guard lasts as long as the contents.
 */
export function guardArtifactFrames(contents: WebContents): void {
  // Frame tree node ids stay fixed across a frame's navigations and are not reused while the browser runs.
  const guarded = new Set<number>()
  const forgetRemoved = (): void => {
    if (guarded.size === 0) return
    const present = new Set(contents.mainFrame.framesInSubtree.map(frame => frame.frameTreeNodeId))
    for (const id of guarded) {
      if (!present.has(id)) guarded.delete(id)
    }
  }
  contents.on('frame-created', (_event, { frame }) => {
    forgetRemoved()
    if (frame === null) return
    const parent = frame.parent
    if (frame.name === ARTIFACT_FRAME_NAME || (parent !== null && guarded.has(parent.frameTreeNodeId))) {
      guarded.add(frame.frameTreeNodeId)
    }
  })
  contents.on('will-frame-navigate', (event) => {
    const frame = event.frame
    if (event.isMainFrame || frame === null || !guarded.has(frame.frameTreeNodeId)) return
    if (!URL.canParse(event.url) || new URL(event.url).protocol !== 'blob:') event.preventDefault()
  })
  // A frame that navigated discards the frames inside its previous document.
  contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame) => {
    if (!isMainFrame) forgetRemoved()
  })
  // A new application document discards every frame of the previous one.
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) guarded.clear()
  })
}
