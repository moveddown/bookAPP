import type {
  LLMFinishReason,
  ModelExecutionCapabilityEvidenceSource,
  TokenUsage,
} from '../../shared/ipc-channels'
import type { GenerationReasoningStage } from '../../shared/reasoning-types'
import { isTerminalProviderFailure, type GenerationFailureCode, type TerminalProviderFailureCode } from '../../shared/generation-contract'

export type GenerationOutput = 'visible-text' | 'structured-data'

export interface GenerationMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface GenerationTask {
  purpose: string
  budgetDemand?: import('./task-budget-planner').TaskBudgetDemand
  reasoningStage?: GenerationReasoningStage
  output: GenerationOutput
  messages: readonly GenerationMessage[]
  promptBudget?: PromptBudgetPolicy
  maxTokens?: never
  maxOutputTokens?: never
  responseFormat?: never
  thinking?: never
  plan?: never
}

export interface PromptBudgetSection {
  sectionName: string
  messageIndex: number
  finalText: string
  limitUtf8Bytes?: number
  displayName?: string
}

export interface PromptBudgetPolicy {
  limitUtf8Bytes: number
  sections: readonly PromptBudgetSection[]
}

export interface PromptBudgetSectionReport {
  sectionName: string
  utf8Bytes: number
  displayName?: string
}

export type PromptBudgetResultCode = 'OK' | 'PROMPT_BUDGET_EXHAUSTED'

export interface PromptBudgetReport {
  totalUtf8Bytes: number
  limitUtf8Bytes: number
  contextWindowTokens?: number | null
  estimatedInputTokens?: number
  reservedOutputTokens: number
  sections: readonly PromptBudgetSectionReport[]
  modelId: string
  errorCode: PromptBudgetResultCode
}

export interface GenerationHarnessPolicy {
  maxAttempts: number
  maxRequestedOutputTokens: number
  maxRequestedOutputTokensPerAttempt: number
  deadlineMs: number
}

export type CapabilityEvidenceSource = ModelExecutionCapabilityEvidenceSource

export interface ResolvedCapabilityEvidence {
  contextWindowTokens: number | null
  maxOutputTokens: number
  reasoning: boolean | null
  structuredOutput: boolean | null
  usage: boolean | null
  source: {
    contextWindowTokens: CapabilityEvidenceSource
    maxOutputTokens: CapabilityEvidenceSource
    featureFlags: CapabilityEvidenceSource
  }
}

export interface FrozenGenerationModelIdentity {
  id: string
  configurationRevision: string
  endpointFingerprint: string
}

export interface GenerationAttemptReceipt {
  diagnostics?: import('../../shared/generation-contract').GenerationTransportDiagnostics
  visibleArtifact: { artifactId: string; attemptId: string; revision: number; textHash: string }
  purpose?: string
  model: FrozenGenerationModelIdentity
  capabilities: ResolvedCapabilityEvidence
  budget: {
    attempt: number
    maxAttempts: number
    requestedOutputTokens: number
    cumulativeRequestedOutputTokens: number
    maxRequestedOutputTokens: number
    maxRequestedOutputTokensPerAttempt: number
    deadlineAt: number
  }
  finishReason: LLMFinishReason
  failureCode?: GenerationFailureCode
  retryWithLearnedWindow?: true
  usage?: TokenUsage
  promptBudget?: PromptBudgetReport
}

export { isTerminalProviderFailure }

export class TerminalProviderFailureError extends Error {
  constructor(readonly code: TerminalProviderFailureCode, readonly receipt: GenerationAttemptReceipt) {
    super(code)
    this.name = 'TerminalProviderFailureError'
  }
}

export function throwIfTerminalProviderFailure(receipt: GenerationAttemptReceipt): void {
  if (isTerminalProviderFailure(receipt.failureCode)) throw new TerminalProviderFailureError(receipt.failureCode, receipt)
}

export function throwIfLastAttemptTerminal(diagnostics: readonly { runId?: string; failureCode?: string | null }[] | undefined, runId: string): void {
  const failureCode = diagnostics?.filter(diagnostic => diagnostic.runId === runId).at(-1)?.failureCode
  if (isTerminalProviderFailure(failureCode)) throw new Error(failureCode)
}

export type GenerationOutcome =
  | {
      status: 'completed'
      content: string
      finishReason: 'stop'
      receipt: GenerationAttemptReceipt
    }
  | {
      status: 'incomplete'
      content: string
      finishReason: Exclude<LLMFinishReason, 'stop'>
      receipt: GenerationAttemptReceipt
    }

export interface GenerationExecutionOptions {
  invocationNonce?: string
  signal?: AbortSignal
  onChunk?: (chunk: string) => void
}

export interface GenerationSession {
  complete(task: GenerationTask, options?: GenerationExecutionOptions): Promise<GenerationOutcome>
}

export class GenerationHarnessError extends Error {
  constructor(
    readonly code:
      | 'NO_DEFAULT_MODEL'
      | 'INVALID_MODEL_REVISION'
      | 'UNTRUSTED_CAPABILITY_EVIDENCE'
      | 'INVALID_POLICY'
      | 'ATTEMPT_BUDGET_EXHAUSTED'
      | 'REQUESTED_TOKEN_BUDGET_EXHAUSTED'
      | 'PROMPT_BUDGET_EXHAUSTED'
      | 'DEADLINE_EXHAUSTED'
      | 'CANCELLED'
      | 'PROVIDER_REQUEST_FAILED',
    message: string,
  ) {
    super(message)
    this.name = 'GenerationHarnessError'
  }
}

export class PromptBudgetExceededError extends GenerationHarnessError {
  constructor(
    readonly report: PromptBudgetReport,
    message = '提示词预算不足，请缩短主要占用区段后重试。',
  ) {
    super('PROMPT_BUDGET_EXHAUSTED', message)
    this.name = 'PromptBudgetExceededError'
  }
}

export class GenerationAttemptError extends GenerationHarnessError {
  constructor(
    code: 'CANCELLED' | 'DEADLINE_EXHAUSTED' | 'PROVIDER_REQUEST_FAILED',
    message: string,
    readonly receipt: GenerationAttemptReceipt,
  ) {
    super(code, message)
    this.name = 'GenerationAttemptError'
  }
}

export function safeReceiptPurpose(purpose: string): string {
  return /^[a-z0-9][a-z0-9:_-]{0,127}$/u.test(purpose) ? purpose : 'unknown'
}
