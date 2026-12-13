import { describe, expect, it } from 'vitest'

import { MODEL_PROTOCOLS, MODEL_PROTOCOL_TRAITS } from '../../../src/shared/model-protocols'
import { reasoningAdapterFitsProtocol, type ProviderReasoningDirective } from '../../../src/shared/reasoning-types'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import { LLMFactory } from '../llm-factory'
import { OpenAIProvider } from '../openai-provider'
import { OpenAIResponsesProvider } from '../openai-responses-provider'
import { GeminiProvider } from '../gemini-provider'
import { AnthropicProvider } from '../anthropic-provider'

const model = (protocol: string) => ({
  id: 'm', name: 'm', provider: 'custom', protocol, modelName: 'm', apiKey: 'k', baseUrl: 'https://x.example/v1',
  temperature: 0.7, maxTokens: 64, purposes: ['generation'],
}) as unknown as ModelProfile

const ADAPTERS: ReadonlyArray<ProviderReasoningDirective['adapter']> = [
  'openai-reasoning-effort', 'openai-thinking-budget', 'siliconflow-v4-thinking', 'deepseek-v4-thinking',
  'gemini-thinking-budget', 'gemini-thinking-level',
]

describe('按协议穷举的协议表', () => {
  it('每个协议都有显式条目', () => {
    expect(Object.keys(MODEL_PROTOCOL_TRAITS).sort()).toEqual([...MODEL_PROTOCOLS].sort())
  })

  it.each([
    ['openai', OpenAIProvider],
    ['openai-responses', OpenAIResponsesProvider],
    ['gemini', GeminiProvider],
    ['anthropic', AnthropicProvider],
    [undefined, OpenAIProvider],
  ] as const)('协议 %s 由对应的 provider 处理', (protocol, Provider) => {
    expect(LLMFactory.getProvider(model(protocol as string))).toBeInstanceOf(Provider)
  })

  it('每个推理适配器至少有一个协议接受，Responses 只接受 reasoning.effort', () => {
    for (const adapter of ADAPTERS) {
      expect(MODEL_PROTOCOLS.some(protocol => reasoningAdapterFitsProtocol(protocol, adapter)), adapter).toBe(true)
    }
    expect(ADAPTERS.filter(adapter => reasoningAdapterFitsProtocol('openai-responses', adapter))).toEqual(['openai-reasoning-effort'])
  })
})
