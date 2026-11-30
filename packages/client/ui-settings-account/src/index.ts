/** Host half of the account UI: publishes the validated display options to the page. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { AccountDisplayConfig, ACCOUNT_CONFIG_GLOBAL } from './account-config.ts'

/** Deployment options of the account UI. */
export type Config = AccountDisplayConfig
/** Validation of the account UI options. */
export const Config = AccountDisplayConfig

/**
 * Publish the display options before browser plugins activate.
 * @param ctx - Host context collecting page initialization data.
 * @param config - validated display options.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: ACCOUNT_CONFIG_GLOBAL, value: { lowBalanceCredits: config.lowBalanceCredits } satisfies AccountDisplayConfig })
  })
}
