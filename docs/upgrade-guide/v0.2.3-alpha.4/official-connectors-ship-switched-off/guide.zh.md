description: 七个官方连接器随安装附带并默认关闭；开启时不从任何仓库安装。

# 官方连接器随安装附带

## 变更内容

- 安装附带飞书（`@deepseek-ai/dsh-feishu`）、企业微信（`@deepseek-ai/dsh-wecom`）、钉钉（`@deepseek-ai/dsh-dingtalk`）、腾讯会议（`@deepseek-ai/dsh-tencent-meeting`）、Notion（`@deepseek-ai/dsh-notion`）、腾讯文档（`@deepseek-ai/dsh-tencent-docs`）和 Linear（`@deepseek-ai/dsh-linear`），默认关闭。`OPTIONAL_BUNDLES` 列出它们，`pluginManager.listBundles()` 报告每个连接器为 `optional: true`、`availability: 'installation'`。
- 插件页、连接器标签页和连接器卡片通过选择开启随附的连接器，都不会从 SoleAPI 插件仓库安装。CLI 连接器仍会在第一次检查账号时下载厂商 CLI 或技能。

## 迁移

- 已从 SoleAPI 插件仓库安装过连接器的 profile 会保留那份副本。用 `sole plugin remove <name>` 移除后，改用安装附带的副本。
