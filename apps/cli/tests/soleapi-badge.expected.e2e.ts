import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
const binScript = fileURLToPath(new URL('./fixtures/soleapi-badge/snapshot.ts', import.meta.url))
const configPath = fileURLToPath(new URL('./fixtures/soleapi-badge/cordis.yml', import.meta.url))
const defaultConfigPath = fileURLToPath(new URL('./fixtures/soleapi-badge/default.cordis.yml', import.meta.url))
const tsconfigPath = fileURLToPath(new URL('../../../tsconfig.json', import.meta.url))
const badgeAssetsPath = fileURLToPath(new URL('../../../packages/experimental/skill-badge/assets/', import.meta.url))

describe('SoleAPI badge assembled snapshot', () => {
  it('advertises and loads the opt-in bundled skill through the shipped app', async () => {
    const disabled = await runLoaderSmoke({
      label: 'disabled SoleAPI badge skill snapshot',
      tempDirPrefix: 'headless-snapshot-soleapi-badge-disabled-',
      binScript,
      libBinScript: binScript,
      configPath: defaultConfigPath,
      tsconfigPath,
    })
    const enabled = await runLoaderSmoke({
      label: 'SoleAPI badge skill snapshot',
      tempDirPrefix: 'headless-snapshot-soleapi-badge-',
      binScript,
      libBinScript: binScript,
      configPath,
      tsconfigPath,
    })
    const disabledSnapshot: unknown = JSON.parse(disabled.stdout)
    const enabledSnapshot: unknown = JSON.parse(
      enabled.stdout.replaceAll(badgeAssetsPath, '{{badgeAssetsPath}}'),
    )

    expect(disabled.stderr).toBe('')
    expect(enabled.stderr).toBe('')
    expect(disabledSnapshot).toMatchInlineSnapshot(`
      {
        "catalog": null,
        "result": {
          "content": [
            {
              "text": "Error: skill "soleapi-badge" is unknown or no longer available",
              "type": "text",
            },
          ],
          "error": {
            "info": {
              "code": "SKILL_NOT_FOUND",
              "name": "SkillError",
            },
            "message": "skill "soleapi-badge" is unknown or no longer available",
          },
          "isError": true,
        },
        "summary": null,
      }
    `)
    expect(enabledSnapshot).toMatchInlineSnapshot(`
      {
        "catalog": [
          {
            "text": "<system-reminder>
      A skill is a reusable set of task-specific instructions. The following skills are available in this session:

      <available_skills>
      - \`soleapi-badge\`: Add the official “powered by SoleAPI” badge to documents, pull requests, merge requests, and other content produced with SoleAPI Agent. Use whenever creating a pull request or merge request. Also use when the user asks for a SoleAPI badge, powered-by-SoleAPI attribution, or a reusable SoleAPI badge asset or snippet.
      </available_skills>

      If the user names a skill, or the task clearly matches a skill's description, call the \`skill\` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.
      A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the \`skill\` tool again for that skill.
      </system-reminder>",
            "type": "text",
          },
        ],
        "result": {
          "content": [
            {
              "text": "<skill_content name="soleapi-badge">
      <skill_resources>
      Base directory for this skill: {{badgeAssetsPath}}
      Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.
      </skill_resources>

      <skill_instructions>
      # SoleAPI Badge

      Add the official “powered by SoleAPI” badge without recreating or restyling it.

      ## Assets

      - Local PNG: [\`soleapi-badge.png\`](soleapi-badge.png), 870×120 source image; render at 145×20
      - Shields.io image URL: \`https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D\`
      - Project URL: \`https://soleapi.com\`

      ## Markdown

      Use this linked badge in Markdown:

      \`\`\`markdown
      [![](https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D)](https://soleapi.com)
      \`\`\`

      If attribution should not be linked, use:

      \`\`\`markdown
      ![](https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D)
      \`\`\`

      ## Usage rules

      - For GitHub or GitLab Markdown, use the Shields.io URL and link it to the project URL unless the user asks for an unlinked image.
      - For Feishu and other systems that import remote images unreliably, upload \`soleapi-badge.png\` from this skill directory instead of generating another badge.
      - Keep the badge 20 pixels high and preserve its aspect ratio.
      - Place the badge at the end of the attributed document or section unless the user specifies another position.
      - Do not substitute another color, logo, label, or project URL.

      </skill_instructions>
      </skill_content>",
              "type": "text",
            },
          ],
          "isError": false,
          "value": {
            "content": "# SoleAPI Badge

      Add the official “powered by SoleAPI” badge without recreating or restyling it.

      ## Assets

      - Local PNG: [\`soleapi-badge.png\`](soleapi-badge.png), 870×120 source image; render at 145×20
      - Shields.io image URL: \`https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D\`
      - Project URL: \`https://soleapi.com\`

      ## Markdown

      Use this linked badge in Markdown:

      \`\`\`markdown
      [![](https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D)](https://soleapi.com)
      \`\`\`

      If attribution should not be linked, use:

      \`\`\`markdown
      ![](https://img.shields.io/badge/powered_by-SoleAPI-0061FE?style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTYuMS0uM0M2LjYtLjMgNy40LjEgNy44LjNDOC4yLjUgOC42LjcgOC45LjlDOS4zIDEgOS42IDEuMiAxMCAxLjRDMTAuMiAxLjUgMTAuNCAxLjcgMTAuMSAyQzkuOSAyIDkuNyAyIDkuNiAyLjFDOS4xIDIuMiA4LjcgMi4yIDguMiAyLjNDOCAyLjQgNy43IDIuNCA3LjQgMi41QzcuMiAyLjYgNyAyLjcgNi43IDIuOUw2LjEgMy4yQzUuNyAzLjQgNS4zIDMuNyA0LjggMy45QzQuNiA0LjEgNC4zIDQuMiA0IDQuNEM0IDQuNCAzLjkgNC41IDMuOCA0LjVDMy43IDQuNiAzLjcgNC44IDMuNiA0LjlDMy42IDUuMSAzLjYgNS43IDMuNiA1LjlMMy42IDcuNEMzLjYgNy42IDMuNiA3LjggMy41IDhDMy4zIDguMyAyLjkgOC4zIDIuNiA4LjJDMi4zIDguMSAyLjEgOCAxLjggNy45QzEuNCA3LjggMSA3LjYuNyA3LjRDLjUgNy4yLjQgNyAuNCA2LjhDLjMgNi42LjQgNi40LjMgNi4yTC4zIDUuMkwuMyA0LjJDLjMgMy45LjMgMy43LjQgMy40Qy41IDIuNiAxLjIgMi4zIDEuOCAyQzIuMyAxLjcgMi45IDEuNCAzLjQgMS4xTDQuOS4zTDUuMy4xQzUuNi0uMSA1LjgtLjIgNi4xLS4zWk01LjkgMTIuM0M1LjQgMTIuMyA0LjYgMTEuOSA0LjIgMTEuN0MzLjggMTEuNSAzLjQgMTEuMyAzLjEgMTEuMkMyLjcgMTEgMi40IDEwLjggMiAxMC43QzEuOCAxMC41IDEuNiAxMC4zIDEuOSAxMC4xQzIuMSAxMCAyLjMgMTAgMi40IDEwQzIuOSA5LjkgMy4zIDkuOCAzLjggOS43QzQgOS42IDQuMyA5LjYgNC42IDkuNUM0LjggOS40IDUgOS4zIDUuMyA5LjJMNS45IDguOEM2LjMgOC42IDYuNyA4LjMgNy4yIDguMUM3LjQgNy45IDcuNyA3LjggOCA3LjZDOCA3LjYgOC4xIDcuNSA4LjIgNy41QzguMyA3LjQgOC4zIDcuMiA4LjQgNy4xQzguNCA2LjkgOC40IDYuMyA4LjQgNi4xTDguNCA0LjZDOC40IDQuNCA4LjQgNC4yIDguNSA0QzguNyAzLjcgOS4xIDMuNyA5LjQgMy44QzkuNyAzLjkgOS45IDQgMTAuMiA0LjFDMTAuNiA0LjMgMTEgNC40IDExLjMgNC42QzExLjUgNC44IDExLjYgNSAxMS42IDUuMkMxMS43IDUuNCAxMS42IDUuNiAxMS43IDUuOEwxMS43IDYuOEwxMS43IDcuOEMxMS43IDguMSAxMS43IDguNCAxMS42IDguNkMxMS41IDkuNCAxMC44IDkuNyAxMC4yIDEwQzkuNyAxMC4zIDkuMSAxMC42IDguNiAxMC45TDcuMSAxMS43TDYuNyAxMkM2LjQgMTIuMSA2LjIgMTIuMiA1LjkgMTIuM1oiLz48L3N2Zz4%3D)
      \`\`\`

      ## Usage rules

      - For GitHub or GitLab Markdown, use the Shields.io URL and link it to the project URL unless the user asks for an unlinked image.
      - For Feishu and other systems that import remote images unreliably, upload \`soleapi-badge.png\` from this skill directory instead of generating another badge.
      - Keep the badge 20 pixels high and preserve its aspect ratio.
      - Place the badge at the end of the attributed document or section unless the user specifies another position.
      - Do not substitute another color, logo, label, or project URL.
      ",
            "name": "soleapi-badge",
            "provider": "soleapi-badge",
            "resourceBase": {
              "kind": "directory",
              "path": "{{badgeAssetsPath}}",
            },
          },
        },
        "summary": {
          "description": "Add the official “powered by SoleAPI” badge to documents, pull requests, merge requests, and other content produced with SoleAPI Agent. Use whenever creating a pull request or merge request. Also use when the user asks for a SoleAPI badge, powered-by-SoleAPI attribution, or a reusable SoleAPI badge asset or snippet.",
          "invocation": {
            "modelInvocable": true,
            "userInvocable": true,
          },
          "name": "soleapi-badge",
          "provider": "soleapi-badge",
          "resourceBase": {
            "kind": "directory",
            "path": "{{badgeAssetsPath}}",
          },
          "source": "bundled",
        },
      }
    `)
  }, LOADER_SMOKE_TEST_TIMEOUT_MS * 2)
})
