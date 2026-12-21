/**
 * Display identity of the company behind a catalog model, read from the model's
 * id and name, and the price multiplier a SoleAPI display name ends with. Both
 * only decorate model rows; selection never reads them.
 */

/** The company behind a model as the model menu shows it: its name, its tile letter, and its tile color. */
export interface ModelVendor {
  /** Company name shown at the end of the row; a proper noun, so not localized. */
  readonly name: string
  /** One letter drawn on the row's tile. */
  readonly initial: string
  /** Tile fill as a CSS color. */
  readonly color: string
}

/** Known companies, first match wins; a pattern matches the model id or display name. */
const VENDORS: readonly (ModelVendor & { readonly pattern: RegExp })[] = [
  { pattern: /claude|anthropic/i, name: 'Anthropic', initial: 'C', color: '#d97757' },
  { pattern: /gpt|openai|codex|(?:^|[^a-z])o[1-9](?:$|[^a-z0-9])/i, name: 'OpenAI', initial: 'O', color: '#16181d' },
  { pattern: /gemini|gemma|google/i, name: 'Google', initial: 'G', color: '#3c7cf2' },
  { pattern: /deepseek/i, name: 'DeepSeek', initial: 'D', color: '#4d6bfe' },
  { pattern: /glm|zhipu|z-ai/i, name: 'Zhipu', initial: 'Z', color: '#3f4fd8' },
  { pattern: /qwen|qwq|tongyi/i, name: 'Qwen', initial: 'Q', color: '#615ced' },
  { pattern: /kimi|moonshot/i, name: 'Moonshot', initial: 'K', color: '#16181d' },
  { pattern: /grok|xai/i, name: 'xAI', initial: 'X', color: '#16181d' },
  { pattern: /mistral|codestral|devstral|magistral/i, name: 'Mistral', initial: 'M', color: '#f2622e' },
  { pattern: /minimax/i, name: 'MiniMax', initial: 'M', color: '#e2306c' },
  { pattern: /doubao|bytedance/i, name: 'ByteDance', initial: 'D', color: '#2f5cf6' },
  { pattern: /llama/i, name: 'Meta', initial: 'M', color: '#0866ff' },
]

/**
 * The company behind a model, when its id or name names a known one.
 * @param model - the catalog model's id and display name.
 * @returns the company's display identity, or undefined for an unknown model.
 */
export function modelVendor(model: { readonly id: string; readonly name: string }): ModelVendor | undefined {
  const found = VENDORS.find(vendor => vendor.pattern.test(model.id) || vendor.pattern.test(model.name))
  return found === undefined ? undefined : { name: found.name, initial: found.initial, color: found.color }
}

/**
 * The letter a model's tile shows: its company's, else the first letter or digit of its name.
 * @param model - the catalog model's id and display name.
 * @returns one uppercase character, or an empty string for a name without letters or digits.
 */
export function modelInitial(model: { readonly id: string; readonly name: string }): string {
  return modelVendor(model)?.initial ?? /[\p{L}\p{N}]/u.exec(model.name)?.[0]?.toUpperCase() ?? ''
}

/** A display name ending in a price multiplier such as ` ×0.8`. */
const MULTIPLIER = /^(.*\S)\s+(×\d+(?:\.\d+)?)$/u

/**
 * Split the price multiplier a SoleAPI display name ends with from the name before it.
 * @param name - the model's display name.
 * @returns the name without the multiplier, and the multiplier (`×0.8`) when the name ends with one.
 */
export function splitMultiplier(name: string): { readonly name: string; readonly multiplier?: string } {
  const [, base, multiplier] = MULTIPLIER.exec(name) ?? []
  return base === undefined || multiplier === undefined ? { name } : { name: base, multiplier }
}
