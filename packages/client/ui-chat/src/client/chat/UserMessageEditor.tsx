/** In-place editor that replaces a sent user message's text bubble while the message is being edited. */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button, InlineEditor } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ChatKey } from '../locale.ts'
import type { ChatViewSlotProps, UserMessageEditOutcome } from '../contract/slots.ts'
import css from './UserMessageEditor.module.css'

/** Failure copy for each settled outcome the editor stays open for. */
function failureKey(outcome: Exclude<UserMessageEditOutcome, { kind: 'sent' }>): ChatKey {
  if (outcome.kind === 'failed') return 'message.edit.failed'
  switch (outcome.reason) {
    case 'not-first-in-turn': return 'message.edit.notFirstInTurn'
    case 'no-prefix': return 'message.edit.noPrefix'
    case 'in-flight': return 'message.edit.inFlight'
    case 'message-not-found': return 'message.edit.failed'
  }
}

/**
 * Render the editor for one sent message: the autofocused inline editor with its caret after the text, the
 * notice that sending replaces the reply and removes later messages, and Cancel and Send buttons. Enter sends,
 * Shift+Enter breaks the line, Enter during IME composition does nothing, and Escape cancels. Send stays
 * unavailable while the text is unchanged, while it is blank and the message keeps no attachment, and while an
 * edit is being sent. A refused or failed edit keeps the editor open with its draft and shows why.
 * @param props - original text, whether attachments are kept, the submit and cancel verbs, and the translator.
 * @returns the editor.
 */
export function UserMessageEditor({ initialText, keepsAttachments, onSubmit, onCancel, t }: {
  initialText: string
  /** Whether the message carries attachments the resent message keeps, so blank text can still be sent. */
  keepsAttachments: boolean
  onSubmit: (text: string) => Promise<UserMessageEditOutcome>
  onCancel: () => void
  t: ChatViewSlotProps['t']
}) {
  const ref = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  const [text, setText] = useState(initialText)
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<ChatKey | null>(null)
  const sendable = !sending && text !== initialText && (text.trim() !== '' || keepsAttachments)

  useLayoutEffect(() => {
    mounted.current = true
    // The inline editor focused its textarea on mount; the caret goes after the text to continue it.
    const input = ref.current?.querySelector('textarea')
    input?.setSelectionRange(input.value.length, input.value.length)
    return () => { mounted.current = false }
  }, [])

  const submit = useCallback((): void => {
    if (!sendable) return
    setSending(true)
    setFailure(null)
    void onSubmit(text).then((outcome) => {
      // A sent edit replaces this conversation; the owner closes or unmounts the editor.
      if (!mounted.current || outcome.kind === 'sent') return
      setSending(false)
      setFailure(failureKey(outcome))
    })
  }, [onSubmit, sendable, text])
  const cancel = useCallback((): void => {
    if (!sending) onCancel()
  }, [onCancel, sending])

  return (
    <div ref={ref} className={css.editor} data-message-editor="">
      <InlineEditor
        value={text}
        label={t('message.edit.label')}
        className={css.input}
        onChange={setText}
        onSave={submit}
        onCancel={cancel}
      />
      <div className={css.footer}>
        <span className={failure === null ? css.hint : css.failure} role={failure === null ? undefined : 'alert'}>
          {t(failure ?? 'message.edit.hint')}
        </span>
        <div className={css.buttons}>
          <Button variant="outline" size="sm" disabled={sending} onClick={onCancel}>
            {t('message.edit.cancel')}
          </Button>
          <Button variant="primary" size="sm" disabled={!sendable} onClick={submit}>
            {t('message.edit.send')}
          </Button>
        </div>
      </div>
    </div>
  )
}
