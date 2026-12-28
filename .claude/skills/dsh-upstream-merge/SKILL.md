---
name: dsh-upstream-merge
description: Merge a new upstream DeepSeek Harness (deepseek-ai/deepseek-harness) release into this SoleAPI Agent fork while keeping the fork's features and product decisions. Use when the user asks to pull, check, or merge DSH/upstream updates ("拉一下 dsh 更新", "合并上游").
---

# Merge upstream DSH into the SoleAPI Agent fork

This repository (`soleapi/agent`, branch `main`) is a fork of `deepseek-ai/deepseek-harness` (default branch **`master`**, release tags `dsh-v*`). The fork removes DeepSeek-only and maintainer-only parts, rebrands to **SoleAPI Agent**, and adds its own plugins. A merge must bring upstream fixes and APIs in without undoing any of that.

## Fork invariants (never undo)

- **Brand:** product name "SoleAPI Agent"; CLI/launcher `sole` (`pnpm sole`, `apps/desktop/cli/sole`); desktop productName `SoleAPI Agent`, executable/protocol `soleapi-agent`. New upstream copy saying "DeepSeek Harness" becomes "SoleAPI Agent". The "DSH" abbreviation, `DSH_*` env names, and `@deepseek-ai/dsh-*` package names stay. The Windows installer is fork-branded too: `apps/desktop/installer/assets/*.png` (SoleAPI app icon + "SoleAPI" wordmark + `AGENT` badge, light/dark, 1x/2x, and the uninstaller sidebar) keep the fork side on any binary conflict, and new installer locale strings, report file names, and default executable names (`soleapi-agent.exe`) get the brand rewrite; `brand_rewrite.py` does not see binaries. Never rewrite the frozen `LEGACY_SOURCE`/`LEGACY_WEB_SURFACE` prefixes in `packages/context/harness-dev-context/src/index.ts`: they match paragraphs old Sessions logged verbatim (their spec fails if changed).
- **Account/models:** SoleAPI account (`packages/account/soleapi`, `@deepseek-ai/dsh-soleapi`) and the fork's rewrite of `packages/account/deepseek-account` + `ui-settings-account`; no DeepSeek account sign-in, DeepSeek API-key provider, DeepSeek web search/fetch, or DeepSeek cloud speech.
- **Web search:** search runs only through the SoleAPI provider (`searchProvider: soleapi` in `packages/bundle/base/cordis.patch.yml`); fetch through local `http`. Decided 2026-12-21 ("全量去掉 DeepSeek 服务端"): `ui-settings-web-search` is a fixed, read-only page that shows SoleAPI search and local fetch with no menu, save, or controller (no DeepSeek Search/Fetch API, legacy Messages search, billing, count, key, or guide link), `dsh-web` has no DeepSeek model-route preference and `WebSearchRequest` no `llmProvider`, and `DEEPSEEK_SEARCH_BASE_URL` is gone from app-boot. Upstream changes to those areas are taken only where they do not bring DeepSeek search back.
- **Plugins:** installs only through SoleAPI review (upgrade guide `plugins-install-from-soleapi-only`); seven official connectors ship switched off; shipped template bundles list on the Official tab; no plugin-market bundle.
- **Desktop:** nightly-only updates; no desktop-publisher/upload/rollout scripts; animated ASCII welcome background. No `apps/desktop/tests/packaged-chat` smoke or `test:packaged-chat`/`test:installer` scripts: the smoke downloads upstream's GitHub Actions packages and signs in with a DeepSeek API key.
- **CI:** the only workflow is the fork-owned `.github/workflows/soleapi-agent-release.yml`; every push to `main` packages the Windows installer and publishes it to the `agent-nightly-win-x64` release, so a merge pushed to `main` is also a nightly build. Upstream workflows call upstream's private `deepseek-harness/deepseek-harness-check` actions and self-hosted runners, so in this repository they fail at job setup; `prune_removed.py` drops every other `.github/workflows/` file. Also delete files whose only consumer is a dropped workflow, such as a spec that reads a workflow file or a script only a workflow runs.
- **Fork-owned packages** (upstream never has them; restore wholesale from `HEAD` if a merge touches them, then bump only `version`): `packages/account/soleapi`, `packages/client/ui-artifacts`, `packages/client/ui-image-generation`, `packages/skill/artifacts`, `packages/skill/image-generation`. Also fork-owned: SoleAPI badge skill fixture, `.claude/skills/`.
- **Removed trees and packages:** listed in `scripts/fork-policy.json` (`removed_trees`, `removed_package_dirs`, `removed_file_globs` = every README except `vendor/`; all of `docs/` except `docs/upgrade-guide`).
- **Chat preset persona** (`packages/bundle/web-app/presets/chat.patch.yml`): upstream's says it is DeepSeek; the fork uses `你是由 {{model}} 模型驱动的 SoleAPI Agent 助手。` Regenerate `sdk-preset` copies with `pnpm run gen-sdk-preset-patches`.
- **No phoning home to DeepSeek:** `remote-config` (polls `harness.deepseek.com`) stays in the tree but is `disabled: true` in `apps/desktop-host/cordis.patch.yml`. Check every new upstream package for DeepSeek endpoints (`git grep -n 'deepseek\.com' -- packages/<new>/src`) and disable or drop it.
- **No feedback UI or command** (decided 2026-12-24): no Like/Dislike buttons, feedback dialog, Session header "Feedback" item, or `/feedback` command, because nothing receives the feedback; `packages/client/ui-message-feedback` and `packages/feedback/command-feedback` are removed. The `feedback/record` event stays declared in `packages/core/session/src/types.ts` so Sessions that contain it still load. `FeedbackCategory` lives in the kept Host package `message-feedback`, which writes only to the local Session log.
- **Plugin manager** (decided in the v0.4.0-alpha.1 merge): upstream's two-column Installed page is taken, but contributed tabs (Discover) stay on the fork's separate Plugin center page (`openCenter`, entry-customization's "Plugin center" button); the official-bundles sidebar group is labelled "Official" (官方), not upstream's "Experimental", because it holds the shipped template bundles and connectors.
- **Auxiliary models:** the backend (`@deepseek-ai/dsh-auxiliary-model`, slots for titles, translation, Timeline and Auto review) is taken; its settings UI lives in upstream's `ui-settings-models`, which the fork removed, so every task follows Automatic (no deployment candidates, so the conversation's primary model).
- **Desktop Linux names:** `desktopName` `soleapi-agent.desktop`, executable/icon `soleapi-agent`, terminal command `sole` (`~/.local/bin/sole`); no `apps/desktop/config/publishing` and no EdgeOne (`tencentcloud-sdk-nodejs-teo`) dependency.
- `main` is pushed by the user. Merge on a branch in a worktree; never push or merge into `main` without being asked.

Record any new product decision the user makes during a merge in this list and in `fork-policy.json`.

## Procedure

Run every command from the merge worktree root. `S=.claude/skills/dsh-upstream-merge/scripts`.

1. **Fetch and assess.**
   ```sh
   git remote get-url upstream || git remote add upstream https://github.com/deepseek-ai/deepseek-harness.git
   git fetch upstream master --tags --no-recurse-submodules
   git log -1 --format=%H refs/remotes/upstream/master; git tag --sort=-creatordate | head   # newest dsh-v* tag
   B=$(git merge-base main refs/remotes/upstream/master); git describe --tags $B              # last merged tag
   gh release view <tag> -R deepseek-ai/deepseek-harness --json body --jq .body              # release notes (zh+en)
   git diff --name-only --diff-filter=A $B <tag> -- 'packages/*/*/package.json'              # new packages
   git merge-tree --write-tree --name-only main <tag> | tail -n +2 | wc -l                   # conflict count
   ```
   Use `refs/remotes/upstream/master` (a stale `refs/upstream/master` also exists). Summarize for the user: worth taking, must be dropped by fork policy, conflict size. Prefer merging a whole release tag over cherry-picking; upstream core refactors make cherry-picks unworkable.

2. **Branch in a worktree.**
   ```sh
   git worktree add .claude/worktrees/merge-<tag> -b merge/upstream-<tag> main
   cd .claude/worktrees/merge-<tag> && git config rerere.enabled true
   git -c merge.renameLimit=20000 merge --no-ff --no-commit <tag>
   ```

3. **Deleted-by-us (DU) conflicts.** Nearly all are files the fork removed; keep the deletion. But rename detection can pair a genuinely new upstream file with a fork-deleted one; list DU paths absent from the base and take `--theirs` for the ones that belong to kept/new packages:
   ```sh
   git status --porcelain | grep '^DU' | cut -c4- > /tmp/du.txt
   while read f; do git cat-file -e "$B:$f" 2>/dev/null || echo "$f"; done < /tmp/du.txt
   git checkout --theirs -- <new kept paths> && git add -- <same>
   git rm -q --pathspec-from-file=<the rest>
   ```
   UD (fork modified, upstream deleted): decide per file (e.g. a patch for an old dependency version is dropped if the new version fixes it).

4. **Prune and auto-resolve.**
   ```sh
   python3 -I $S/prune_removed.py            # drops upstream additions under removed trees/packages/READMEs
   python3 -I $S/resolve_conflicts.py        # package.json description/version and dependency-line hunks
   python3 -I $S/audit_dependency_bumps.py $B --fix   # restores fork dependency bumps upstream lowered
   ```
   Then restore fork-owned packages: `git checkout HEAD -- <fork-owned dirs>`, bump their `version` to the new upstream version, and check `git diff --cached --name-status HEAD -- $(git diff --name-only --diff-filter=A $B HEAD)`; any fork-added file changed by the merge, other than a real fork rename of an upstream file (`sole-doc` ← `dsh-doc`, `apps/desktop/cli/sole` ← `dsh`, `soleapi-badge` fixture), is a rename mispairing to revert.

5. **Manual conflicts.** Resolve source conflicts by area, fork decisions first, upstream structure and fixes otherwise. Use `git show :1:/:2:/:3:<path>` and `git log $B..HEAD -- <path>` vs `git log $B..<tag> -- <path>`. Parallel subagents work if each owns disjoint files and none runs `git add` (index lock). Root `package.json`: keep the fork side for removed features (website, benchmarks, snapshot tests, review-ownership/issue scripts, `--stage-dsh-docs`).

6. **Non-conflicting fallout.** Search for references to removed packages and DeepSeek-only features that upstream added in files without conflicts:
   ```sh
   git grep -l -F -f <(python3 -c "import json;print('\n'.join(json.load(open('$S/fork-policy.json'))['removed_package_names']))") -- . ':!pnpm-lock.yaml' ':!docs/upgrade-guide' ':!.claude'
   python3 -I $S/brand_rewrite.py descriptions
   python3 -I $S/brand_rewrite.py new-lines --list     # review, then run without --list
   ```
   Also grep new upstream persona/prompt text for DeepSeek identity claims.

7. **Generated files and lockfile.** Take `--theirs` for generated catalogs and the lockfile, then regenerate after sources are resolved: `pnpm install` (rewrites `pnpm-lock.yaml`), `pnpm run gen-tsconfig-paths`, `pnpm run gen-sdk-preset-patches`, `tsx scripts/gen-cordis-catalog.ts` (api/slot catalogs), the `sole-doc` references generator, and any `verify-*` gate that reports a stale generated file.

8. **Verify.** `pnpm run typecheck`, `pnpm run build:artifacts`, `pnpm run build:check`, `pnpm run lint`, `pnpm run hygiene`, then `pnpm run test` (a whole-release merge is repository-wide). Fix fallout in the fork's own packages (they must follow upstream API changes listed in `docs/upgrade-guide/<versions>`). Always compare against `main` before fixing: run the same failing specs and gates in the main checkout (`cd <repo> && pnpm -s vitest run <files>` / `pnpm -s run <gate>`) and diff gate output; report what already failed on `main` separately.
   - **New upstream ratchet gates** (inventory baselines such as nested ternaries, typed errors, deprecated APIs) reject fork code they never recorded. Rebaseline with `NODE_OPTIONS=--max-old-space-size=8192 pnpm exec tsx $S/rebaseline-ratchets.ts <tag> [--write]`: it keeps upstream's entries plus findings in fork-changed files and refuses to write if a file identical to upstream has an unrecorded finding (a real regression). `pnpm run verify-css-selectors --prune` retires stale CSS entries.
   - **Upstream tests that hardcode `~/.dsh`** fail because the fork's home is `~/.soleapi-agent` (`DSH_HOME_DIR_NAME`); project-level `.dsh/skills` keeps its name. Update the home paths in new tests.
   - **New lint rules** may reject fork components; prefer fixing small sites, and for large fork-only components add a narrow `.oxlintrc.json` override with a TODO (then bump the override count in `scripts/lint-rule-fingerprint.spec.ts`).
   - Tests with real git/pnpm subprocesses (`scripts/build.spec.ts`, `plugin-market/tests/repository-cache.spec.ts`) time out under full-suite load; rerun them alone before treating them as failures.

### Known failures on `main` (as of 2026-12-14; recheck, do not attribute to a merge)

- Hygiene gates: `rescope-vendor:check` (reads removed `docs/cookbook`), `constraints`, `verify-package-dependencies`, `verify-product-use`, `verify-client-packages`, `verify-no-unknown-casts` (image-generation, test-support), `verify-plugin-entry-exports`.
- Specs: `ui-theme` style checks against fork CSS (artifacts, image-generation), `apps/web/tests/app-icons.spec.ts`, `agent-instructions.spec.ts` and `shell-env.spec.ts` (`~/.dsh` home), plus environment-sensitive `spawn-runner`, `ssh/helper-processes`, `session-persistence-jsonl/generation`.
- `exec-host-ssh*` loader specs need Node `>=26.13.1` locally (Homebrew node 26.15.0 since 2026-12-15).
- `sole --profile headless` never activates the SoleAPI provider (`soleapi` waits for `credentials`, `deepseekAccount`), so headless real-API runs fail; verify provider changes in the web profile.
- `scripts/client-bundle-chunk-deps.client.spec.ts` (2 cases) fails with code identical to upstream v0.3.0-rc.1.

9. **Commit.** One merge commit `Merge upstream deepseek-harness <tag>`, body listing what was taken, what fork policy dropped, and follow-ups (format of `git show -s 4c4ece9e2f`). Leave pushing and merging into `main` to the user.

## History

- 2026-12-02 `4c4ece9e2f`: merged v0.2.3-alpha.3 (first merge after the fork's squashed initial commit).
- 2026-12-14 `merge/upstream-v0.3.0-rc.1`: merged v0.3.0-rc.1 (1502 upstream commits). Rename mispairings found: fork packages artifacts/image-generation/soleapi paired with deleted read-aloud/llm-deepseek-api-key packages. Retired fork patches `@earendil-works__pi-ai@1.3.0.patch` and `@google__genai@2.21.0.patch`: pi-ai 1.9.0 passes `options.fetch` to `@google/genai` 3.6.1 `httpOptions.fetch` natively (verified with a stub fetch against the installed adapter). Dropped new `deepseek-chat-import` (moved to `packages/account/`) and `telemetry/host-environment` (no consumer once telemetry is gone); `remote-config` kept but disabled. The merge-time lint exception for fork components under the new `react-perf/jsx-no-new-function-as-prop` rule was removed on 2026-12-15 after the components moved their handlers to `useCallback`/`useMemo` and small item components; fork components must satisfy upstream lint rules directly, without exceptions.
- 2026-12-18: that merge had also added five upstream workflows (`plugin-compat`, `plugin-compat-publish`, `dsh-internal-release`, `dsh-linux-arm-runtime`, `linux-package`); the scheduled `plugin-compat-publish` failed daily because the fork cannot access `deepseek-harness/deepseek-harness-check`. Removed them with `scripts/linux-package-workflow.spec.ts` and `scripts/internal-linux-arm-runtime.py`, and added `.github/workflows` to `removed_trees`.
- 2026-12-25 `merge/upstream-v0.4.0-alpha.1` (worktree `.claude/worktrees/merge-v0.4.0-alpha.1`): merged v0.4.0-alpha.1 (851 upstream commits, includes v0.3.0-rc.5). 2049 conflicted paths, 1794 of them fork-deleted (DU); about 140 real conflicts, resolved by area with three parallel subagents (plugin manager, desktop, account/search/model). Notes for next time: in zsh quote `"REV:path"` (`$T:s…` triggers history modifiers); `resolve_conflicts.py` can keep a dependency line next to a conflict (it kept `dsh-workflow-ptc`), so `pnpm install` must succeed before moving on; a subagent's `pnpm -s vitest` triggered pnpm's auto-install and rewrote the lockfile, so tell subagents to call `./node_modules/.bin/vitest`; upstream re-adds root `package.json` scripts the fork deleted when it reorders them (check every `scripts` entry points at an existing file); upstream's Cordis service-key separator change (`.` → `:`) needed fork-owned `ui-artifacts`/`ui-image-generation` updates (`verify-cordis-service-keys`); fork tests that build `Workspace`/`WorkspaceView` needed upstream's `defaultEnvironmentId`; the fork's edit-message fork path moved to `AgentStartOptions` (no `mode`). Dropped: `scripts/review-workbench`, Web product analytics, `auxiliary-models.e2e.ts` (tests the removed Models page), orphan cot-translation expected outputs, DeepSeek contact questionnaire (`ui-settings-account/src/config.ts`), `scripts/scan-long-comments.*` (doc-only review tool). Test fallout worth remembering: taking upstream's lockfile re-resolves fork-bumped ranges to the newest release (shiki jumped to 4.8.2 and broke ui-primitives' Go grammar patch); compare resolved versions with HEAD's lockfile and pin drifted families back through a temporary exact specifier plus a second `pnpm install`. The Typert catalog truncates declarations at 1500 characters, so the fork's legacy `SessionEventMap` members (kept so old Sessions load) must stay at the end of the interface. New upstream specs hardcode upstream copy the fork rebrands (identity prompt, `Current DSH file policy`, hero headline, CUA hints) and read the removed `snapshots/` tree; move needed fixtures into the package's `tests/fixtures`.
- 2026-12-28 `merge/upstream-v0.4.0-rc.1` (worktree `.claude/worktrees/merge-v0.4.0-rc.1`): merged v0.4.0-rc.1 (includes alpha.2 and alpha.3, 281 upstream commits) after the user asked to take the new features and every breaking change. 898 conflicted paths: 769 fork-deleted (DU, all kept deleted; the one path absent from the base was upstream's rename of a fork-deleted spec), 20 real conflicts, and the five fork-owned packages mispaired again (`soleapi` with `llm-deepseek-api-key`). Dropped: `apps/desktop/tests/packaged-chat` (now in `removed_trees`), `scripts/api-map-master.spec.ts` (reads a dropped workflow), re-added `verify-doc-refs`/`verify-subsystem-pages` scripts. `audit_dependency_bumps.py` kept `tsrs` at the fork's `7.1.0-beta.tsrs5` because it compared every digit; it now orders a prerelease before its release, and `tsrs` must move with `typescript7` (7.1.0 with 7.1.2). Shiki drifted to 4.8.2 again and was pinned back to 4.6.1. TypeScript 7 is now the default compiler: it reported TS2883 on an exported fixture whose inferred type named `@vitest/spy` (annotate the return type) and made one `ctx.get` assertion in `ui-artifacts` unnecessary. The stricter `verify-css-selectors` rejects `> * + *` and `li + li`; use `> span:not(:first-child)` (the subject needs a type or class). Test fallout: upstream's Electron PTC spec still used a top-level `return`, which scoped-repl rejects (it runs only on macOS with Electron installed); `cua-platform.spec.ts` must turn `ui-cua` on because the fork defaults it off; new specs expect the `DeepSeek Harness` client title and the removed `product-analytics` package.
