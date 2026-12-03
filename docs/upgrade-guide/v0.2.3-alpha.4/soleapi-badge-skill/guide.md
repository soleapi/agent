description: The badge skill adds a “powered by SoleAPI” badge, and its skill name changes from `dsh-badge` to `soleapi-badge`.

# The badge skill adds a SoleAPI badge

## What changed

- The skill of `@deepseek-ai/dsh-skill-badge` is named `soleapi-badge` instead of `dsh-badge`. It adds a “powered by SoleAPI” badge linked to `https://soleapi.com`, and its resource directory holds `soleapi-badge.png` instead of `dsh-badge.png`.

## Migrate

- Prompts, agent presets, and automations that name `dsh-badge` name `soleapi-badge` instead.
