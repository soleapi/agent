description: Plugins install only by package name from the SoleAPI plugin market; registry, Git, tarball, local-path, and custom market-index sources are removed.

# Plugins install only from the SoleAPI plugin market

## What changed

- `pluginManager.installBundle(spec, options)`, the `plugin_manager` tool's `install_bundle`, and `sole plugin add` accept only a package name with an optional `@version`, tag, or range. The name must be a plugin SoleAPI reviewed (or an Official bundle the installation offers). It resolves to one exact version on `https://soleapi.com/api/public/plugins/npm/`, which pnpm installs from that registry with `--save-exact`. Git URLs, tarballs, local paths, `npm:` aliases, and names SoleAPI did not review are refused (`invalid-spec`, `not-reviewed`).
- `sole plugin` runs only `add <name>[@<version>]`, `remove <name>`, `list`, and the version exemption commands. Other pnpm arguments, including `--registry`, are refused.
- Removed: the `plugin-manager` config keys `registry`, `fallbackRegistries`, `githubConnectionTimeoutMs`, `gitTransportTimeoutMs`, and `versionLookupConcurrency`; `pluginManager.registries()`; the `registry`, `saveExact`, and `expected` install options; `InspectOptions`, `ListVersionsOptions`, `Registry`, `PluginRegistries`, `RegistryAttempt`, and `InstallSpecKind`; `ChangeResult.registries` and `failedAt`; `PluginInstallProgress.attempt`; the `pinnedGitOrigin` export; Git updates (`BundleInfo.update` is only `'registry'`, `UpdateBundleOptions` carries only `requestId`).
- Changed signatures: `inspect(spec, signal?)` answers `{ status: 'accepted', name, version, description? }`; `listVersions(name, signal?)` answers without `registry` or `attempts`.
- Added: `pluginManager.installLocalBundle(directory, options)` for in-process callers that produced the directory themselves; it is not Remote and no tool or command reaches it. `ManagementError` code `not-reviewed`.
- Plugin market: the `indexes` config key, `pluginMarket.setIndexes`, the `plugin-market/changed` event, the `plugin-market/settings-unavailable` error, and `MarketIndexSummary.fixed` are removed; only the deployment's `fixedIndexes` are listed. `MarketListingVersion.update` marks newer npm versions of a copy installed from a registry.
- `DSH_SOLEAPI_ORIGIN` names another SoleAPI origin for staging hosts; it moves the plugin registry and the market index together.

## Migrate

- Profiles: remove `registry`, `fallbackRegistries`, `githubConnectionTimeoutMs`, `gitTransportTimeoutMs`, and `versionLookupConcurrency` from `plugin-manager` rows, and `indexes` from `plugin-market` rows.
- Plugins installed from Git, a tarball, a local path, or another registry keep loading but can no longer be updated or reinstalled. Remove them, and install the SoleAPI-listed package by name.
- Plugin authors: publish to npm or a GitHub repository and submit the package on the **My plugins** page of the SoleAPI console; it installs by name once approved.
- Callers of the removed options and types: pass the package name only, and read the narrowed results.
