/**
 * Display identity of the company behind a catalog model, read from the model's
 * id and name, and the price multiplier a SoleAPI display name ends with. Both
 * only decorate model rows; selection never reads them.
 */
import {
  siBytedance, siClaude, siDeepseek, siGooglegemini, siKimi, siMeta, siMinimax, siMistralai, siQwen,
} from 'simple-icons'
import { GROK_MARK, OPENAI_MARK, ZAI_MARK } from './vendor-marks.ts'

/** The company behind a model as the model menu shows it: its name, its logo, and its tile color. */
export interface ModelVendor {
  /** Company name shown at the end of the row; a proper noun, so not localized. */
  readonly name: string
  /** Logo drawn on the row's tile, as SVG path data on a 24-unit grid. */
  readonly mark: string
  /** Tile fill as a CSS color. */
  readonly color: string
}

/** Known companies, first match wins; a pattern matches the model id or display name. */
const VENDORS: readonly (ModelVendor & { readonly pattern: RegExp })[] = [
  { pattern: /claude|anthropic/i, name: 'Anthropic', mark: siClaude.path, color: '#d97757' },
  { pattern: /gpt|openai|codex|(?:^|[^a-z])o[1-9](?:$|[^a-z0-9])/i, name: 'OpenAI', mark: OPENAI_MARK, color: '#16181d' },
  { pattern: /gemini|gemma|google/i, name: 'Google', mark: siGooglegemini.path, color: '#3c7cf2' },
  { pattern: /deepseek/i, name: 'DeepSeek', mark: siDeepseek.path, color: '#4d6bfe' },
  { pattern: /glm|zhipu|z-ai/i, name: 'Zhipu', mark: ZAI_MARK, color: '#3f4fd8' },
  { pattern: /qwen|qwq|tongyi/i, name: 'Qwen', mark: siQwen.path, color: '#615ced' },
  { pattern: /kimi|moonshot/i, name: 'Moonshot', mark: siKimi.path, color: '#16181d' },
  { pattern: /grok|xai/i, name: 'xAI', mark: GROK_MARK, color: '#16181d' },
  { pattern: /mistral|codestral|devstral|magistral/i, name: 'Mistral', mark: siMistralai.path, color: '#f2622e' },
  { pattern: /minimax/i, name: 'MiniMax', mark: siMinimax.path, color: '#e2306c' },
  { pattern: /doubao|bytedance/i, name: 'ByteDance', mark: siBytedance.path, color: '#2f5cf6' },
  { pattern: /llama/i, name: 'Meta', mark: siMeta.path, color: '#0866ff' },
]

/**
 * The company behind a model, when its id or name names a known one.
 * @param model - the catalog model's id and display name.
 * @returns the company's display identity, or undefined for an unknown model.
 */
export function modelVendor(model: { readonly id: string; readonly name: string }): ModelVendor | undefined {
  const found = VENDORS.find(vendor => vendor.pattern.test(model.id) || vendor.pattern.test(model.name))
  return found === undefined ? undefined : { name: found.name, mark: found.mark, color: found.color }
}

/**
 * The letter on the tile of a model whose company is unknown: the first letter or digit of its name.
 * @param name - the model's display name.
 * @returns one uppercase character, or an empty string for a name without letters or digits.
 */
export function modelInitial(name: string): string {
  return /[\p{L}\p{N}]/u.exec(name)?.[0]?.toUpperCase() ?? ''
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
