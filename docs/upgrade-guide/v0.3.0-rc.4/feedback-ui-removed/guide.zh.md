---
kind: upgrade-guide
description: "Web 和 Desktop 移除消息评价按钮、反馈弹窗和 /feedback 命令。"
---

# 移除反馈按钮、弹窗和命令

[English](guide.md) | 中文

## 变更

Web 和 Desktop 不再显示“好的回答”和“有问题的回答”按钮、反馈弹窗，以及会话标题菜单中的“反馈”项。所有 profile 都移除了 `/feedback` 命令。`@deepseek-ai/dsh-client-ui-message-feedback` 和 `@deepseek-ai/dsh-command-feedback` 两个包、对应的 profile 行 `ui-message-feedback` 和 `command-feedback`、浏览器服务 `feedbackUi` 以及 `sessionFeedback` Remote 已移除。`messageFeedback` Remote 保留，只写入本地会话日志。包含反馈事件的会话仍可正常加载。

## 迁移

1. 从 profile 和主目录的 `cordis.patch.yml` 以及 `--patch` 覆盖文件中删除 `ui-message-feedback` 和 `command-feedback` 行。
2. 删除对这两个包的依赖，以及对 `ctx.feedbackUi`、`ctx.sessionFeedback` 和 `recordFeedback` 的使用。`FeedbackCategory` 类型改从 `@deepseek-ai/dsh-message-feedback/types` 导入。需要评价界面的插件可以在 `conversation.chat.assistant-actions` slot 中注册自己的条目，并调用 `messageFeedback` Remote。
