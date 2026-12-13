import type {
  LLMFinishReason,
  ModelProfile,
  TokenUsage,
} from '../../shared/ipc-channels'
import { hashAuthorText } from '../../shared/source-ref'
import type { CreativeStrategy, GenerationReasoningStage } from '../../shared/reasoning-types'
import {
  GenerationHarnessError,
  type GenerationAttemptReceipt,
  type GenerationExecutionOptions,
  type GenerationHarnessPolicy,
  type GenerationMessage,
  type GenerationOutcome,
  type GenerationOutput,
  type GenerationSession,
  type GenerationTask,
  type PromptBudgetPolicy,
  type PromptBudgetReport,
  type PromptBudgetResultCode,
  type PromptBudgetSectionReport,
  type ResolvedCapabilityEvidence,
  PromptBudgetExceededError,
  GenerationAttemptError,
  safeReceiptPurpose,
} from './generation-harness'

export interface DefaultModelSnapshot {
  revision: string
  model: Pick<
    ModelProfile,
    'id' | 'provider' | 'protocol' | 'modelName' | 'baseUrl' | 'maxTokens' | 'capabilities'
  >
  modelExecutionLeaseId?: string
  endpointFingerprint?: string
  resolvedCapabilities?: ResolvedCapabilityEvidence
}

export interface DefaultModelSource {
  snapshotDefaultModel(): DefaultModelSnapshot | null
}

export const GENERATION_ABSOLUTE_BUDGET_LIMITS = Object.freeze({
  maxAttempts: 32,
  maxRequestedOutputTokens: 147_456,
  maxRequestedOutputTokensPerAttempt: 32_768,
  deadlineMs: 60 * 60_000,
})

export interface PhysicalGenerationPlan {
  attempt: number
  output: GenerationOutput
  maxOutputTokens: number
  contextWindowTokens: number | null
  estimatedInputTokens: number
  deadlineAt: number
  responseFormat?: { type: 'json_object' }
}

export interface PhysicalGenerationRequest {
  modelExecutionLeaseId: string | null
  purpose: string
  creativeStrategy: CreativeStrategy
  reasoningStage: GenerationReasoningStage
  messages: readonly GenerationMessage[]
  plan: Readonly<PhysicalGenerationPlan>
  signal: AbortSignal
  onChunk?: (chunk: string) => void
}

export interface ProviderCompletion {
  content: string
  finishReason?: LLMFinishReason
  usage?: TokenUsage
}

export interface CompletionPort {
  complete(request: PhysicalGenerationRequest): Promise<ProviderCompletion>
}

export interface GenerationHarness {
  openSession(): GenerationSession
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function safeDiagnosticDisplayName(value: string | undefined): string | undefined {
  const printable = value && Array.from(value, character => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 ? ' ' : character
  }).join('')
  const normalized = printable?.replace(/\s+/gu, ' ').trim()
  return normalized ? normalized.slice(0, 128) : undefined
}

export function createPromptBudgetReport(input: {
  messages: readonly GenerationMessage[]
  policy: PromptBudgetPolicy
  contextWindowTokens: number | null
  estimatedInputTokens?: number
  reservedOutputTokens: number
  modelId: string
}): PromptBudgetReport {
  if (!Number.isSafeInteger(input.policy.limitUtf8Bytes) || input.policy.limitUtf8Bytes <= 0) {
    throw new GenerationHarnessError('INVALID_POLICY', '提示词字节上限必须是正整数。')
  }

  const cursors = new Map<number, number>()
  const sectionEvaluations = input.policy.sections.map((section) => {
    if (
      !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(section.sectionName)
      || !Number.isSafeInteger(section.messageIndex)
      || section.messageIndex < 0
      || !section.finalText
      || (section.limitUtf8Bytes !== undefined
        && (!Number.isSafeInteger(section.limitUtf8Bytes) || section.limitUtf8Bytes <= 0))
    ) {
      throw new GenerationHarnessError('INVALID_POLICY', '提示词预算区段定义无效。')
    }
    const message = input.messages[section.messageIndex]
    if (!message) {
      throw new GenerationHarnessError('INVALID_POLICY', '提示词预算区段未绑定最终请求消息。')
    }
    const cursor = cursors.get(section.messageIndex) ?? 0
    const start = message.content.indexOf(section.finalText, cursor)
    if (start < 0) {
      throw new GenerationHarnessError('INVALID_POLICY', '提示词预算区段与最终请求不一致。')
    }
    cursors.set(section.messageIndex, start + section.finalText.length)
    const displayName = section.sectionName === 'writing-skill'
      ? safeDiagnosticDisplayName(section.displayName)
      : undefined
    return {
      report: Object.freeze({
        sectionName: section.sectionName,
        utf8Bytes: utf8Bytes(section.finalText),
        ...(displayName ? { displayName } : {}),
      }),
      limitUtf8Bytes: section.limitUtf8Bytes,
    }
  })
  const sections: PromptBudgetSectionReport[] = sectionEvaluations.map(section => section.report)

  const totalUtf8Bytes = input.messages.reduce(
    (total, message) => total + utf8Bytes(message.content),
    0,
  )
  const attributedUtf8Bytes = sections.reduce((total, section) => total + section.utf8Bytes, 0)
  const overheadUtf8Bytes = totalUtf8Bytes - attributedUtf8Bytes
  if (overheadUtf8Bytes < 0) {
    throw new GenerationHarnessError('INVALID_POLICY', '提示词预算区段发生重叠。')
  }
  if (overheadUtf8Bytes > 0) {
    sections.push(Object.freeze({
      sectionName: 'prompt-overhead',
      utf8Bytes: overheadUtf8Bytes,
    }))
  }
  const exceededSectionLimits = sectionEvaluations.filter(section => (
    section.limitUtf8Bytes !== undefined
    && section.report.utf8Bytes > section.limitUtf8Bytes
  ))
  const effectiveLimitUtf8Bytes = exceededSectionLimits.length > 0
    ? Math.min(
        input.policy.limitUtf8Bytes,
        ...exceededSectionLimits.map(section => (
          totalUtf8Bytes - section.report.utf8Bytes + section.limitUtf8Bytes!
        )),
      )
    : input.policy.limitUtf8Bytes
  const errorCode: PromptBudgetResultCode = totalUtf8Bytes > effectiveLimitUtf8Bytes
    ? 'PROMPT_BUDGET_EXHAUSTED'
    : 'OK'
  return Object.freeze({
    totalUtf8Bytes,
    limitUtf8Bytes: effectiveLimitUtf8Bytes,
    contextWindowTokens: input.contextWindowTokens,
    ...(input.estimatedInputTokens === undefined ? {} : { estimatedInputTokens: input.estimatedInputTokens }),
    reservedOutputTokens: input.reservedOutputTokens,
    sections: Object.freeze(sections),
    modelId: input.modelId,
    errorCode,
  })
}

function logPromptBudgetReport(report: PromptBudgetReport): void {
  console.info('[GenerationPromptBudget]', report)
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null
}

export function assertGenerationHarnessPolicy(policy: GenerationHarnessPolicy): void {
  if (
    positiveInteger(policy.maxAttempts) === null
    || positiveInteger(policy.maxRequestedOutputTokens) === null
    || positiveInteger(policy.maxRequestedOutputTokensPerAttempt) === null
    || positiveInteger(policy.deadlineMs) === null
  ) {
    throw new GenerationHarnessError('INVALID_POLICY', '生成会话预算必须是正整数。')
  }
  if (
    policy.maxAttempts > GENERATION_ABSOLUTE_BUDGET_LIMITS.maxAttempts
    || policy.maxRequestedOutputTokens > GENERATION_ABSOLUTE_BUDGET_LIMITS.maxRequestedOutputTokens
    || policy.maxRequestedOutputTokensPerAttempt
      > GENERATION_ABSOLUTE_BUDGET_LIMITS.maxRequestedOutputTokensPerAttempt
    || policy.deadlineMs > GENERATION_ABSOLUTE_BUDGET_LIMITS.deadlineMs
  ) {
    throw new GenerationHarnessError('INVALID_POLICY', '生成会话预算超过应用安全上限。')
  }
}

type GenerationModelDescriptor = DefaultModelSnapshot['model']

function freezeModel(model: GenerationModelDescriptor): Readonly<GenerationModelDescriptor> {
  const clone: GenerationModelDescriptor = {
    id: model.id,
    provider: model.provider,
    protocol: model.protocol,
    modelName: model.modelName,
    baseUrl: model.baseUrl,
    maxTokens: model.maxTokens,
    ...(model.capabilities ? { capabilities: { ...model.capabilities } } : {}),
  }
  if (clone.capabilities) Object.freeze(clone.capabilities)
  return Object.freeze(clone)
}

function normalizedBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '')
  try {
    const endpoint = new URL(trimmed)
    endpoint.username = ''
    endpoint.password = ''
    endpoint.hash = ''
    endpoint.search = ''
    return endpoint.toString().replace(/\/+$/u, '')
  } catch {
    return trimmed
  }
}

function endpointFingerprint(model: GenerationModelDescriptor): string {
  return [
    model.protocol,
    model.provider,
    normalizedBaseUrl(model.baseUrl),
    model.modelName.trim(),
  ].join('|')
}

function resolveInitialCapabilities(model: Readonly<GenerationModelDescriptor>): ResolvedCapabilityEvidence {
  const legacyMaxOutputTokens = positiveInteger(model.maxTokens)
  const maxOutputTokens = legacyMaxOutputTokens ?? 1
  return {
    contextWindowTokens: null,
    maxOutputTokens,
    reasoning: null,
    structuredOutput: null,
    usage: null,
    source: {
      contextWindowTokens: 'unknown',
      maxOutputTokens: legacyMaxOutputTokens ? 'legacy-profile' : 'unknown',
      featureFlags: 'unknown',
    },
  }
}

function estimateInputTokens(messages: readonly GenerationMessage[]): number {
  return Math.max(1, Math.ceil(messages.reduce((total, message) => total + message.content.length, 0)))
}

function copyCapabilities(capabilities: ResolvedCapabilityEvidence): ResolvedCapabilityEvidence {
  return {
    ...capabilities,
    source: { ...capabilities.source },
  }
}

export function createGenerationHarness(dependencies: {
  modelSource: DefaultModelSource
  completionPort: CompletionPort
  policy: GenerationHarnessPolicy
  creativeStrategy?: CreativeStrategy
  now?: () => number
}): GenerationHarness {
  const { modelSource, completionPort } = dependencies
  const policy = Object.freeze({ ...dependencies.policy })
  const now = dependencies.now ?? Date.now
  const creativeStrategy = dependencies.creativeStrategy ?? 'auto'
  assertGenerationHarnessPolicy(policy)

  return {
    openSession(): GenerationSession {
      const selected = modelSource.snapshotDefaultModel()
      if (!selected) {
        throw new GenerationHarnessError('NO_DEFAULT_MODEL', '未配置默认生成模型。')
      }
      if (!selected.revision.trim()) {
        throw new GenerationHarnessError('INVALID_MODEL_REVISION', '默认模型配置缺少 revision。')
      }

      const modelExecutionLeaseId = selected.modelExecutionLeaseId?.trim() || null
      if (selected.resolvedCapabilities && !modelExecutionLeaseId) {
        throw new GenerationHarnessError(
          'UNTRUSTED_CAPABILITY_EVIDENCE',
          '已解析模型能力必须来自主进程执行租约。',
        )
      }

      const frozenModel = freezeModel(selected.model)
      const frozenIdentity = Object.freeze({
        id: frozenModel.id,
        configurationRevision: selected.revision,
        endpointFingerprint: selected.endpointFingerprint ?? endpointFingerprint(frozenModel),
      })
      const capabilities = selected.resolvedCapabilities
        ? copyCapabilities(selected.resolvedCapabilities)
        : resolveInitialCapabilities(frozenModel)
      const sessionBudget = Object.freeze({
        maxAttempts: policy.maxAttempts,
        maxRequestedOutputTokens: policy.maxRequestedOutputTokens,
        maxRequestedOutputTokensPerAttempt: policy.maxRequestedOutputTokensPerAttempt,
        deadlineAt: now() + policy.deadlineMs,
      })
      let attempts = 0
      let cumulativeRequestedOutputTokens = 0

      const attemptReceipt = (
        purpose: string,
        attempt: number,
        requestedOutputTokens: number,
        finishReason: LLMFinishReason,
        content: string,
        textHash: string,
        usage?: TokenUsage,
        promptBudget?: PromptBudgetReport,
      ): GenerationAttemptReceipt => ({
        purpose: safeReceiptPurpose(purpose),
        visibleArtifact: { artifactId: `test-harness:${attempt}`, attemptId: `test-harness-attempt:${attempt}`,
          revision: content.length ? 1 : 0, textHash },
        model: { ...frozenIdentity },
        capabilities: copyCapabilities(capabilities),
        budget: {
          attempt,
          maxAttempts: sessionBudget.maxAttempts,
          requestedOutputTokens,
          cumulativeRequestedOutputTokens,
          maxRequestedOutputTokens: sessionBudget.maxRequestedOutputTokens,
          maxRequestedOutputTokensPerAttempt: sessionBudget.maxRequestedOutputTokensPerAttempt,
          deadlineAt: sessionBudget.deadlineAt,
        },
        finishReason,
        ...(usage ? { usage: { ...usage } } : {}),
        ...(promptBudget ? { promptBudget } : {}),
      })

      return {
        async complete(
          task: GenerationTask,
          options?: GenerationExecutionOptions,
        ): Promise<GenerationOutcome> {
          if (options?.signal?.aborted) {
            throw new GenerationHarnessError('CANCELLED', '生成请求已取消。')
          }
          if (now() >= sessionBudget.deadlineAt) {
            throw new GenerationHarnessError('DEADLINE_EXHAUSTED', '生成会话已超过截止时间。')
          }
          if (attempts >= sessionBudget.maxAttempts) {
            throw new GenerationHarnessError('ATTEMPT_BUDGET_EXHAUSTED', '生成会话已用尽请求次数。')
          }

          const remainingRequestedTokens = sessionBudget.maxRequestedOutputTokens
            - cumulativeRequestedOutputTokens
          if (remainingRequestedTokens <= 0) {
            throw new GenerationHarnessError(
              'REQUESTED_TOKEN_BUDGET_EXHAUSTED',
              '生成会话已用尽请求输出额度。',
            )
          }

          const estimatedInputTokens = estimateInputTokens(task.messages)
          const maxOutputTokens = Math.min(
            capabilities.maxOutputTokens,
            remainingRequestedTokens,
            sessionBudget.maxRequestedOutputTokensPerAttempt,
          )
          const promptBudget = task.promptBudget
            ? createPromptBudgetReport({
                messages: task.messages,
                policy: task.promptBudget,
                contextWindowTokens: capabilities.contextWindowTokens,
                estimatedInputTokens,
                reservedOutputTokens: maxOutputTokens,
                modelId: frozenIdentity.id,
              })
            : undefined
          if (promptBudget) {
            logPromptBudgetReport(promptBudget)
          }
          if (promptBudget?.errorCode === 'PROMPT_BUDGET_EXHAUSTED') {
            throw new PromptBudgetExceededError(promptBudget)
          }

          const attempt = attempts + 1
          const plan = Object.freeze({
            attempt,
            output: task.output,
            maxOutputTokens,
            contextWindowTokens: capabilities.contextWindowTokens,
            estimatedInputTokens,
            deadlineAt: sessionBudget.deadlineAt,
            ...(task.output === 'structured-data' && capabilities.structuredOutput === true
              ? { responseFormat: { type: 'json_object' as const } }
              : {}),
          })
          attempts = attempt
          cumulativeRequestedOutputTokens += maxOutputTokens

          const controller = new AbortController()
          const remainingMs = Math.max(1, sessionBudget.deadlineAt - now())
          let timeoutId: ReturnType<typeof setTimeout> | undefined
          let termination: 'cancelled' | 'deadline' | null = null
          let rejectTermination: ((reason: GenerationHarnessError) => void) | undefined
          const terminationPromise = new Promise<never>((_resolve, reject) => {
            rejectTermination = reject
            timeoutId = setTimeout(() => {
              termination = 'deadline'
              controller.abort()
              reject(new GenerationHarnessError('DEADLINE_EXHAUSTED', '生成请求超过会话截止时间。'))
            }, remainingMs)
          })
          const cancel = () => {
            termination = 'cancelled'
            controller.abort()
            rejectTermination?.(new GenerationHarnessError('CANCELLED', '生成请求已取消。'))
          }
          options?.signal?.addEventListener('abort', cancel, { once: true })

          let completion: ProviderCompletion
          try {
            completion = await Promise.race([
              completionPort.complete({
                modelExecutionLeaseId,
                purpose: task.purpose,
                creativeStrategy,
                reasoningStage: task.reasoningStage
                  ?? (task.output === 'structured-data' ? 'planning' : 'drafting'),
                messages: task.messages.map(message => Object.freeze({ ...message })),
                plan,
                signal: controller.signal,
                onChunk: options?.onChunk,
              }),
              terminationPromise,
            ])
          } catch {
            const cancellationCode = termination === 'cancelled'
              ? 'CANCELLED'
              : termination === 'deadline'
                ? 'DEADLINE_EXHAUSTED'
                : 'PROVIDER_REQUEST_FAILED'
            throw new GenerationAttemptError(
              cancellationCode,
              cancellationCode === 'CANCELLED'
                ? '生成请求已取消。'
                : cancellationCode === 'DEADLINE_EXHAUSTED'
                  ? '生成请求超过会话截止时间。'
                  : '模型请求失败。',
              attemptReceipt(
                task.purpose,
                attempt,
                maxOutputTokens,
                cancellationCode === 'CANCELLED' ? 'cancelled' : 'error',
                '',
                await hashAuthorText(''),
                undefined,
                promptBudget,
              ),
            )
          } finally {
            if (timeoutId !== undefined) clearTimeout(timeoutId)
            options?.signal?.removeEventListener('abort', cancel)
          }

          const finishReason = completion.finishReason ?? 'unknown'
          const receipt = attemptReceipt(
            task.purpose,
            attempt,
            maxOutputTokens,
            finishReason,
            completion.content,
            await hashAuthorText(completion.content),
            completion.usage,
            promptBudget,
          )

          if (finishReason === 'stop') {
            return {
              status: 'completed',
              content: completion.content,
              finishReason,
              receipt,
            }
          }
          return {
            status: 'incomplete',
            content: completion.content,
            finishReason,
            receipt,
          }
        },
      }
    },
  }
}
