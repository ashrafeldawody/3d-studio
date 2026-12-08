import { describe, expect, it } from 'vitest'
import { looksSmall, useBuildingBlocks } from '../src/main/ai/buildMode'

describe('looksSmall', () => {
  it('spots small and cheap models by name', () => {
    expect(looksSmall('meta-llama/llama-3.1-8b-instruct')).toBe(true)
    expect(looksSmall('nvidia/nemotron-3-nano-omni-30b-a3b-reasoning')).toBe(true)
    expect(looksSmall('openai/gpt-5-mini')).toBe(true)
    expect(looksSmall('qwen/qwen3-235b-a22b')).toBe(false)
    expect(looksSmall('anthropic/claude-sonnet-5.5')).toBe(false)
    expect(looksSmall('google/gemini-3-pro')).toBe(false)
  })

  it('lets the setting win over the guess', () => {
    expect(useBuildingBlocks('auto', true)).toBe(true)
    expect(useBuildingBlocks('code', true)).toBe(false)
    expect(useBuildingBlocks('blocks', false)).toBe(true)
  })
})
