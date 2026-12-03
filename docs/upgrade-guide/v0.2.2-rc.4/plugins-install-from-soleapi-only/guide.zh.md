description: 插件只能按包名从 SoleAPI 插件市场安装；npm 源选择、Git、tarball、本地路径与自定义市场索引来源均已移除。

# 插件只能从 SoleAPI 插件市场安装

## 变更内容

- `pluginManager.installBundle(spec, options)`、`plugin_manager` 工具的 `install_bundle` 与 `sole plugin add` 只接受包名，可带 `@版本`、tag 或范围。包名必须是 SoleAPI 审核通过的插件（或安装自带的官方 bundle）。它在 `https://soleapi.com/api/public/plugins/npm/` 上解析为一个确切版本，pnpm 从该源以 `--save-exact` 安装。Git 地址、tarball、本地路径、`npm:` 别名与未经 SoleAPI 审核的包名一律拒绝（`invalid-spec`、`not-reviewed`）。
- `sole plugin` 只运行 `add <包名>[@<版本>]`、`remove <包名>`、`list` 与版本豁免命令；其他 pnpm 参数（包括 `--registry`）一律拒绝。
- 移除：`plugin-manager` 配置项 `registry`、`fallbackRegistries`、`githubConnectionTimeoutMs`、`gitTransportTimeoutMs`、`versionLookupConcurrency`；`pluginManager.registries()`；安装选项 `registry`、`saveExact`、`expected`；类型 `InspectOptions`、`ListVersionsOptions`、`Registry`、`PluginRegistries`、`RegistryAttempt`、`InstallSpecKind`；`ChangeResult.registries` 与 `failedAt`；`PluginInstallProgress.attempt`；导出函数 `pinnedGitOrigin`；Git 更新（`BundleInfo.update` 只剩 `'registry'`，`UpdateBundleOptions` 只有 `requestId`）。
- 签名变化：`inspect(spec, signal?)` 返回 `{ status: 'accepted', name, version, description? }`；`listVersions(name, signal?)` 的结果不再带 `registry` 与 `attempts`。
- 新增：`pluginManager.installLocalBundle(directory, options)`，供自己生成了该目录的进程内调用方使用；它不是 Remote 方法，没有工具或命令能调用它。`ManagementError` 新增代码 `not-reviewed`。
- 插件市场：移除配置项 `indexes`、`pluginMarket.setIndexes`、`plugin-market/changed` 事件、`plugin-market/settings-unavailable` 错误与 `MarketIndexSummary.fixed`；只列出部署方配置的 `fixedIndexes`。`MarketListingVersion.update` 标记从源安装的副本可更新到的更高 npm 版本。
- `DSH_SOLEAPI_ORIGIN` 用于 SoleAPI 自己的测试环境，同时改变插件源与市场索引的地址。

## 迁移

- profile：从 `plugin-manager` 行删除 `registry`、`fallbackRegistries`、`githubConnectionTimeoutMs`、`gitTransportTimeoutMs`、`versionLookupConcurrency`，从 `plugin-market` 行删除 `indexes`。
- 从 Git、tarball、本地路径或其他源安装的插件仍会加载，但不能再更新或重装；请卸载，再按包名安装 SoleAPI 上架的版本。
- 插件作者：发布到 npm 或 GitHub 仓库，在 SoleAPI 控制台「我的插件」投稿；审核通过后即可按包名安装。
- 使用已移除选项与类型的调用方：只传包名，并按收窄后的结果读取。
