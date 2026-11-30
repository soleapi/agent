/** Public account display options shared by the Host half and the Client half. */
import z from '@deepseek-ai/schemastery'

/** Display options the Host publishes to the account UI. */
export interface AccountDisplayConfig {
  /** Wallet balance in Credits below which the sidebar account entry warns that the balance is running out. */
  lowBalanceCredits: number
}

/** Validate account display options. */
export const AccountDisplayConfig: z<Partial<AccountDisplayConfig>, AccountDisplayConfig> = z.object({
  lowBalanceCredits: z.number().min(0).default(10)
    .description('Wallet balance in Credits below which the sidebar account entry warns that the balance is running out.'),
})

/** Page bootstrap key holding {@link AccountDisplayConfig}; it carries no account data. */
export const ACCOUNT_CONFIG_GLOBAL = '__DSH_ACCOUNT_CONFIG__'
