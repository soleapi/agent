---
kind: upgrade-guide
description: "The Web and Desktop message rating buttons, feedback dialog, and /feedback command are removed."
---

# The feedback buttons, dialog, and command are removed

English | [中文](guide.zh.md)

## Change

Web and Desktop no longer show the **Good response** and **Bad response** buttons, the feedback dialog, or the **Feedback** item in the Session header menu. The `/feedback` command is removed from every profile. The packages `@deepseek-ai/dsh-client-ui-message-feedback` and `@deepseek-ai/dsh-command-feedback`, their profile rows `ui-message-feedback` and `command-feedback`, the browser service `feedbackUi`, and the `sessionFeedback` Remote are removed. The `messageFeedback` Remote remains and records only to the local Session log. Sessions that contain feedback events still load.

## Migration

1. Remove any `ui-message-feedback` or `command-feedback` row from profile and home `cordis.patch.yml` files and from `--patch` overlays.
2. Remove dependencies on the two packages and uses of `ctx.feedbackUi`, `ctx.sessionFeedback`, and `recordFeedback`. Import the `FeedbackCategory` type from `@deepseek-ai/dsh-message-feedback/types`. A plugin that needs a rating interface can register its own entry in the `conversation.chat.assistant-actions` slot and call the `messageFeedback` Remote.
