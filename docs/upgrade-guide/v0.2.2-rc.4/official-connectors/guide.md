description: Seven official connectors ship switched off; CLI connector plugins prepare their CLI and skills through `prepare`, and the upstream-skills handle downloads on request.

# Official connectors ship with the installation

## What changed

- The installation ships seven connector bundles switched off on the Plugins page: Feishu (`@deepseek-ai/dsh-feishu`), WeCom (`@deepseek-ai/dsh-wecom`), DingTalk (`@deepseek-ai/dsh-dingtalk`), Tencent Meeting (`@deepseek-ai/dsh-tencent-meeting`), Notion (`@deepseek-ai/dsh-notion`), Tencent Docs (`@deepseek-ai/dsh-tencent-docs`), and Linear (`@deepseek-ai/dsh-linear`). Switching one on installs nothing from a registry; a CLI connector downloads its vendor CLI or skills the first time its account is checked.
- `CliAccountRegistration` accepts `prepare: CliAccountPreparation`, which puts the CLI or its skills in place before each `check`. `CliPathContext.ready` is removed: the CLI path stays out of runtime context while `prepare.ready()` returns false.
- `UpstreamSkillsHandle` drops `state`, `watch()`, and `retry()`, and adds `installed()`, `install(signal)`, and `dispose()`. `UpstreamSkillsState` is removed. In a profile, downloaded files go to that profile's own directory for the plugin, and a registration deletes the plugin's other pins there.

## Migrate

- Plugins that set `CliPathContext.ready`: move the check into `prepare.ready()` and the download into `prepare.run(signal)`.
- Plugins that read `UpstreamSkillsHandle.state` or call `retry()`: call `installed()`, and await `install(signal)` from `prepare.run`.
