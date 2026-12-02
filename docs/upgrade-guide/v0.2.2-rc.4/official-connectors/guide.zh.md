description: 七个官方连接器随安装附带并默认关闭；CLI 连接器插件通过 `prepare` 准备 CLI 和技能，upstream-skills 句柄改为按需下载。

# 官方连接器随安装附带

## 变更内容

- 安装附带七个连接器 bundle，在插件页默认关闭：飞书（`@deepseek-ai/dsh-feishu`）、企业微信（`@deepseek-ai/dsh-wecom`）、钉钉（`@deepseek-ai/dsh-dingtalk`）、腾讯会议（`@deepseek-ai/dsh-tencent-meeting`）、Notion（`@deepseek-ai/dsh-notion`）、腾讯文档（`@deepseek-ai/dsh-tencent-docs`）和 Linear（`@deepseek-ai/dsh-linear`）。开启时不从任何仓库安装；CLI 连接器在第一次检查账号时下载厂商 CLI 或技能。
- `CliAccountRegistration` 接受 `prepare: CliAccountPreparation`，在每次 `check` 前准备 CLI 或技能。移除 `CliPathContext.ready`：`prepare.ready()` 返回 false 时，CLI 路径不进入运行时上下文。
- `UpstreamSkillsHandle` 移除 `state`、`watch()` 和 `retry()`，新增 `installed()`、`install(signal)` 和 `dispose()`。移除 `UpstreamSkillsState`。在 profile 中，下载的文件放在该 profile 为插件分配的目录里，注册会删除该插件在这里的其他固定版本。

## 迁移

- 设置了 `CliPathContext.ready` 的插件：把检查移到 `prepare.ready()`，把下载移到 `prepare.run(signal)`。
- 读取 `UpstreamSkillsHandle.state` 或调用 `retry()` 的插件：改为调用 `installed()`，并在 `prepare.run` 中 await `install(signal)`。
