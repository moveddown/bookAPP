import { modelProtocolTraits } from './model-protocols'

export const CREATIVE_STRATEGIES = [
  'auto',
  'fluent-drafting',
  'consistency-first',
  'deep-planning',
] as const

export type CreativeStrategy = typeof CREATIVE_STRATEGIES[number]

export const REASONING_STAGES = ['drafting', 'planning', 'review', 'general', 'extraction'] as const
export type GenerationReasoningStage = typeof REASONING_STAGES[number]

export const REASONING_EFFORTS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = typeof REASONING_EFFORTS[number]
export type EffectiveReasoningEffort = ReasoningEffort
export type ReasoningOverride = 'auto' | ReasoningEffort

export type ReasoningResolutionStatus = 'mapped' | 'capped' | 'forced' | 'unsupported'

export const GEMINI_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high'] as const
export type GeminiThinkingLevel = typeof GEMINI_THINKING_LEVELS[number]

export function isGeminiThinkingLevel(value: unknown): value is GeminiThinkingLevel {
  return GEMINI_THINKING_LEVELS.includes(value as GeminiThinkingLevel)
}

export function reasoningAdapterFitsProtocol(protocol: unknown, adapter: ProviderReasoningDirective['adapter']): boolean {
  return modelProtocolTraits(protocol).reasoningAdapters.includes(adapter)
}

export type ProviderReasoningDirective =
  | {
      adapter: 'siliconflow-v4-thinking'
      reasoningEffort: 'off' | 'high' | 'max'
    }
  | {
      adapter: 'openai-reasoning-effort'
      reasoningEffort: string
    }
  | {
      adapter: 'gemini-thinking-budget'
      thinkingBudget: number
    }
  | {
      adapter: 'gemini-thinking-level'
      thinkingLevel: GeminiThinkingLevel
    }
  | {
      adapter: 'openai-thinking-budget'
      thinkingBudget: number
    }
  | {
      adapter: 'deepseek-v4-thinking'
      thinking: 'disabled'
    }
  | {
      adapter: 'deepseek-v4-thinking'
      thinking: 'enabled'
      reasoningEffort?: 'low' | 'high' | 'max'
    }

export interface VerifiedReasoningMapping {
  adapter: ProviderReasoningDirective['adapter']
  supportedEfforts: readonly EffectiveReasoningEffort[]
  providerValues: Readonly<Partial<Record<EffectiveReasoningEffort, string | number>>>
  requestAliases?: Readonly<Partial<Record<ReasoningEffort, EffectiveReasoningEffort>>>
}

export function isReasoningMapping(value: unknown): value is VerifiedReasoningMapping {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const mapping = value as VerifiedReasoningMapping
  if (!['openai-reasoning-effort', 'openai-thinking-budget', 'deepseek-v4-thinking', 'siliconflow-v4-thinking', 'gemini-thinking-budget', 'gemini-thinking-level'].includes(mapping.adapter)
    || !Array.isArray(mapping.supportedEfforts) || !mapping.supportedEfforts.length
    || mapping.supportedEfforts.length > REASONING_EFFORTS.length
    || new Set(mapping.supportedEfforts).size !== mapping.supportedEfforts.length
    || !mapping.providerValues || typeof mapping.providerValues !== 'object' || Array.isArray(mapping.providerValues)) return false
  if (Object.keys(mapping).some(key => !['adapter', 'supportedEfforts', 'providerValues', 'requestAliases'].includes(key))) return false
  if (Object.keys(mapping.providerValues).some(key => !mapping.supportedEfforts.includes(key as ReasoningEffort))) return false
  for (const effort of mapping.supportedEfforts as readonly ReasoningEffort[]) {
    if (!REASONING_EFFORTS.includes(effort)) return false
    const wire = mapping.providerValues[effort]
    if (mapping.adapter === 'openai-reasoning-effort') {
      if (typeof wire !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(wire)) return false
      if (effort === 'off' && !['off', 'none', 'disabled'].includes(wire)) return false
    } else if (mapping.adapter === 'gemini-thinking-budget' || mapping.adapter === 'openai-thinking-budget') {
      if (typeof wire !== 'number' || !Number.isSafeInteger(wire) || wire < 0 || effort === 'off' && wire !== 0) return false
      if (mapping.adapter === 'openai-thinking-budget' && effort !== 'off' && wire === 0) return false
    } else if (mapping.adapter === 'gemini-thinking-level') {
      if (!isGeminiThinkingLevel(wire) || (effort === 'off') !== (wire === 'minimal')) return false
    } else if (mapping.adapter === 'deepseek-v4-thinking') {
      if (typeof wire !== 'string' || (effort === 'off' ? wire !== 'disabled' : !['enabled', 'low', 'high', 'max'].includes(wire))) return false
    } else if (!['high', 'max'].includes(effort) || wire !== effort) return false
  }
  if (mapping.requestAliases !== undefined) {
    if (!mapping.requestAliases || typeof mapping.requestAliases !== 'object' || Array.isArray(mapping.requestAliases)) return false
    for (const [request, effective] of Object.entries(mapping.requestAliases)) {
      if (!REASONING_EFFORTS.includes(request as ReasoningEffort)
        || !mapping.supportedEfforts.includes(effective)
        || request === 'off' && effective !== 'off') return false
    }
  }
  return true
}

export interface ReasoningPolicyResolution {
  requested: ReasoningEffort
  effective: EffectiveReasoningEffort | null
  status: ReasoningResolutionStatus
  source: 'project-strategy' | 'model-override'
  providerDirective?: ProviderReasoningDirective
}
