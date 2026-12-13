import type { ProviderReasoningDirective } from './reasoning-types'

export const MODEL_PROTOCOLS = ['codex', 'openai', 'openai-responses', 'gemini', 'anthropic'] as const
export type ModelProtocol = typeof MODEL_PROTOCOLS[number]

export type ModelProtocolFamily = 'openai' | 'gemini' | 'anthropic'
export type EmbeddingProtocol = 'openai' | 'gemini'
type ReasoningAdapter = ProviderReasoningDirective['adapter']

interface ModelProtocolTraits {
  family: ModelProtocolFamily
  embedding: EmbeddingProtocol | null
  reasoningAdapters: readonly ReasoningAdapter[]
}

const OPENAI_CHAT_REASONING_ADAPTERS = [
  'openai-reasoning-effort',
  'openai-thinking-budget',
  'siliconflow-v4-thinking',
  'deepseek-v4-thinking',
] as const satisfies readonly ReasoningAdapter[]

export const MODEL_PROTOCOL_TRAITS = {
  codex: { family: 'openai', embedding: null, reasoningAdapters: [] },
  openai: { family: 'openai', embedding: 'openai', reasoningAdapters: OPENAI_CHAT_REASONING_ADAPTERS },
  'openai-responses': { family: 'openai', embedding: 'openai', reasoningAdapters: ['openai-reasoning-effort'] },
  gemini: { family: 'gemini', embedding: 'gemini', reasoningAdapters: ['gemini-thinking-budget', 'gemini-thinking-level'] },
  anthropic: { family: 'anthropic', embedding: null, reasoningAdapters: [] },
} as const satisfies Record<ModelProtocol, ModelProtocolTraits>

export function isModelProtocol(value: unknown): value is ModelProtocol {
  return MODEL_PROTOCOLS.includes(value as ModelProtocol)
}

export function modelProtocolTraits(protocol: unknown): ModelProtocolTraits {
  return MODEL_PROTOCOL_TRAITS[isModelProtocol(protocol) ? protocol : 'openai']
}

const RESPONSES_ENDPOINT_SUFFIXES = ['/responses', '/chat/completions', '/chat'] as const

export function responsesApiRoot(baseUrl: string): URL {
  const root = new URL(baseUrl.trim())
  const path = root.pathname.replace(/\/+$/u, '')
  const suffix = RESPONSES_ENDPOINT_SUFFIXES.find(candidate => path.endsWith(candidate))
  root.pathname = suffix ? path.slice(0, -suffix.length) || '/' : path || '/v1'
  return root
}

export function responsesApiUrl(baseUrl: string, resource: 'responses' | 'models'): URL {
  const url = responsesApiRoot(baseUrl)
  url.pathname = `${url.pathname.replace(/\/$/u, '')}/${resource}`
  return url
}
