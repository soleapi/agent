import { describe, expect, it } from 'vitest'
import { modelInitial, modelVendor, splitMultiplier } from '../src/client/vendor.ts'

describe('modelVendor', () => {
  it.each([
    ['claude-sonnet-4-5', 'Anthropic', 'C', '#d97757'],
    ['gpt-5', 'OpenAI', 'O', '#16181d'],
    ['codex-mini', 'OpenAI', 'O', '#16181d'],
    ['o3', 'OpenAI', 'O', '#16181d'],
    ['openai/o4-mini', 'OpenAI', 'O', '#16181d'],
    ['gemini-2.5-pro', 'Google', 'G', '#3c7cf2'],
    ['gemma-3', 'Google', 'G', '#3c7cf2'],
    ['deepseek-v4-flash', 'DeepSeek', 'D', '#4d6bfe'],
    ['glm-4.6', 'Zhipu', 'Z', '#3f4fd8'],
    ['qwen3-coder', 'Qwen', 'Q', '#615ced'],
    ['kimi-k2', 'Moonshot', 'K', '#16181d'],
    ['grok-4', 'xAI', 'X', '#16181d'],
    ['devstral-medium', 'Mistral', 'M', '#f2622e'],
    ['minimax-m2', 'MiniMax', 'M', '#e2306c'],
    ['doubao-seed-1.6', 'ByteDance', 'D', '#2f5cf6'],
    ['llama-3.3-70b', 'Meta', 'M', '#0866ff'],
  ])('names the company behind %s', (id, name, initial, color) => {
    expect(modelVendor({ id, name: id })).toStrictEqual({ name, initial, color })
  })

  it('matches the display name when the id names no company', () => {
    expect(modelVendor({ id: 'route-7', name: 'Claude Haiku' })?.name).toBe('Anthropic')
  })

  it('takes the first company that matches, in table order', () => {
    expect(modelVendor({ id: 'claude-via-openai', name: 'Claude' })?.name).toBe('Anthropic')
  })

  it.each(['proto1', 'o10', 'mystery', 'Same model'])('knows no company behind %s', (id) => {
    expect(modelVendor({ id, name: id })).toBeUndefined()
  })
})

describe('modelInitial', () => {
  it.each([
    [{ id: 'gpt-5', name: 'GPT-5' }, 'O'],
    [{ id: 'mystery', name: 'mystery 2' }, 'M'],
    [{ id: 'seven', name: '7b chat' }, '7'],
    [{ id: 'unicode', name: '«ñandú»' }, 'Ñ'],
    [{ id: 'symbols', name: '***' }, ''],
  ])('draws %j as %j', (model, initial) => {
    expect(modelInitial(model)).toBe(initial)
  })
})

describe('splitMultiplier', () => {
  it.each([
    ['MiniMax ×0.6', { name: 'MiniMax', multiplier: '×0.6' }],
    ['Claude Opus 4.5  ×2', { name: 'Claude Opus 4.5', multiplier: '×2' }],
    ['Gateway ×1.25', { name: 'Gateway', multiplier: '×1.25' }],
  ])('splits the multiplier off %j', (name, split) => {
    expect(splitMultiplier(name)).toStrictEqual(split)
  })

  it.each(['DeepSeek-V4-Flash', 'Model×0.6', '×0.6', 'Model ×', 'Model x0.6', 'Model ×0.6 ', 'Model ×.5'])('keeps %j whole', (name) => {
    expect(splitMultiplier(name)).toStrictEqual({ name })
  })
})
