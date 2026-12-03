description: The seven official connectors ship with the installation switched off; switching one on installs nothing from a registry.

# Official connectors ship with the installation

## What changed

- The installation ships Feishu (`@deepseek-ai/dsh-feishu`), WeCom (`@deepseek-ai/dsh-wecom`), DingTalk (`@deepseek-ai/dsh-dingtalk`), Tencent Meeting (`@deepseek-ai/dsh-tencent-meeting`), Notion (`@deepseek-ai/dsh-notion`), Tencent Docs (`@deepseek-ai/dsh-tencent-docs`), and Linear (`@deepseek-ai/dsh-linear`) switched off. `OPTIONAL_BUNDLES` names them, and `pluginManager.listBundles()` reports each with `optional: true` and `availability: 'installation'`.
- The Plugins page, the Connectors tab, and connector cards switch a shipped connector on through its selection; none of them installs it from SoleAPI's plugin registry. A CLI connector still downloads its vendor CLI or skills the first time its account is checked.

## Migrate

- Profiles that installed a connector from SoleAPI's plugin registry keep that copy. Remove it with `sole plugin remove <name>` to use the copy the installation ships.
