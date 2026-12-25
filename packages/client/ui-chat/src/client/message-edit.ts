/** Sends sent-message edits to the Host and opens the Session that replaces the edited conversation. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { MessageId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { UserMessageEditOutcome } from './contract/slots.ts'

/**
 * Owns the edits issued from one Chat registration. An edit calls `session.editMessage`, retries archiving the
 * source when the Host archive failed, waits until the Client lists the replacing Session, and opens it while
 * the main view still shows the source or no Session; a main view that moved to another Session keeps it, with
 * the replacement listed. A replacement whose Workspace attachment failed is published, so it opens as well.
 * After disposal, a response that lands touches nothing.
 */
export class MessageEdits {
  private closed = false
  /** Waits for the Host's announcement of a replacing Session, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client scope holding the `session` Remote, the Session list, and the Workspace view. */
  constructor(private readonly ctx: Context) {}

  /** Stop handing replacements over; an edit already sent settles on the Host without further effect here. */
  dispose(): void {
    this.closed = true
    for (const release of this.waiting) release()
  }

  /**
   * Edit one sent message of `sessionId` and continue in the Session that replaces it.
   * @param sessionId - conversation that holds the message.
   * @param messageId - the edited message.
   * @param text - replacement text.
   * @returns `sent` once the replacement holds the edited message, `refused` with the Host's reason, or `failed`.
   */
  async edit(sessionId: SessionId, messageId: MessageId, text: string): Promise<UserMessageEditOutcome> {
    const { ctx } = this
    const result = await ctx.remote.session.editMessage({
      sessionId, messageId, text, clientTimeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
    if (this.released()) return { kind: 'failed' }
    let childId: SessionId
    if (result.ok) {
      childId = result.value.sessionId
    } else if (result.error.code === 'session/workspace-attach-failed') {
      childId = result.error.details.sessionId
      ctx.logger.error(`ui-chat: the edit of session "${sessionId}" continues in an unattached Session`, result.error)
    } else if (result.error.code === 'session/edit-unavailable') {
      return { kind: 'refused', reason: result.error.details.reason }
    } else {
      ctx.logger.error(`ui-chat: a message of session "${sessionId}" was not edited`, result.error)
      return { kind: 'failed' }
    }
    if (result.ok && !result.value.sourceArchived) {
      await ctx.uiWorkspace.archiveSession(sessionId, { stopActivity: true }).catch((error: unknown) => {
        if (!this.released()) ctx.logger.error(`ui-chat: edited session "${sessionId}" could not be archived`, error)
      })
    }
    await this.listed(childId)
    if (this.released()) return { kind: 'sent' }
    const viewed = this.viewed()
    if (viewed === undefined || viewed === sessionId || viewed === childId) ctx.uiWorkspace.openSession(childId)
    return { kind: 'sent' }
  }

  /** Read the release state again after each await, as disposal may land during any of them. */
  private released(): boolean {
    return this.closed
  }

  /** The Session the main view shows, marked by its `mainView` retention; undefined with none, as after an archive. */
  private viewed(): SessionId | undefined {
    return Object.values(this.ctx.sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
  }

  /* jscpd:ignore-start -- the wait matches the side conversation's, whose control is private to it. */
  /**
   * Wait until the Client lists the Session, which opening it requires. The Host announces it over its event
   * stream, which has no order against the edit response; disposal releases the wait.
   */
  private listed(childId: SessionId): Promise<void> {
    if (this.released()) return Promise.resolve()
    const { list } = this.ctx.sessions
    if (list.getSnapshot().byId[childId] !== undefined) return Promise.resolve()
    return new Promise((resolve) => {
      const release = (): void => { unsubscribe(); this.waiting.delete(release); resolve() }
      const unsubscribe = list.subscribe(() => { if (list.getSnapshot().byId[childId] !== undefined) release() })
      this.waiting.add(release)
    })
  }
  /* jscpd:ignore-end */
}
