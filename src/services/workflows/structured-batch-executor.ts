import {
  GenerationAttemptError,
  TerminalProviderFailureError,
  GenerationHarnessError,
  PromptBudgetExceededError,
  type GenerationAttemptReceipt,
  type GenerationSession,
  type GenerationTask,
} from '../generation/generation-harness'
import type { TerminalProviderFailureCode } from '../../shared/generation-contract'
import { structuredContractDiagnostic } from '../../shared/structured-contract-diagnostic'
import type { WritingLanguage } from '../../shared/writing-language'
import { errorCodeOf, isRegisteredErrorCode } from '../../i18n/app-errors'
import { failureCode, failureOf, note, type AuthorNote, type Failure } from '../../shared/failure'
import { isWorkflowCancellation, WorkflowCancelledError } from './workflow-cancellation'
import {
  buildStructuredSyntaxRepairTask,
  isRepairableDirectJsonSyntaxFailure,
  preservesStructuredJsonEvidence,
} from './structured-syntax-repair'

export type StructuredItemKey = string | number

export interface StructuredBatchContract<TInput, TOutput> {
  buildTask(input: {
    items: readonly TInput[]
    validatedPrefix: readonly TOutput[]
  }): GenerationTask
  buildCompactSingleTask?(input: {
    item: TInput
    validatedPrefix: readonly TOutput[]
    diagnostic?: { code: string; path: string; field: string }
  }): GenerationTask
  inputKey(input: TInput): StructuredItemKey
  outputKey(output: TOutput): StructuredItemKey
  decode(content: string): readonly TOutput[]
  validateItem(output: TOutput): string | undefined
  syntaxRepairContract?(input: {
    items: readonly TInput[]
    validatedPrefix: readonly TOutput[]
  }): string
}

export type StructuredGenerationFailureReason =
  | 'server_error'
  | 'authentication'
  | 'safety'
  | 'cancelled'
  | 'deadline'
  | 'context_length'
  | 'unknown'

const TERMINAL_FAILURE_REASONS: Readonly<Record<TerminalProviderFailureCode, StructuredGenerationFailureReason>> = {
  GENERATION_CONTEXT_LENGTH_EXCEEDED: 'context_length',
  GENERATION_PROVIDER_AUTH_FAILED: 'authentication',
  CODEX_LOGIN: 'authentication',
  CODEX_LIMIT: 'server_error',
  CODEX_TIMEOUT: 'deadline',
  CODEX_INCOMPLETE: 'server_error',
  CODEX_UNAVAILABLE: 'server_error',
  CODEX_BLOCKED: 'safety',
  CODEX_TOOLS: 'safety',
}

export interface StructuredBatchLimits {
  maxBatchItems: number
  maxCompactSingleFallbacks?: number
}

export interface StructuredBatchReceipt {
  calls: number
  splitCount: number
  requestedTokens: number
  attempts: readonly GenerationAttemptReceipt[]
  acceptedArtifacts: readonly { artifact: GenerationAttemptReceipt['visibleArtifact']; itemKeys: readonly StructuredItemKey[] }[]
  compactSingleFallbackCount?: number
}

export interface StructuredBatchFailure {
  code: 'generation_failed' | 'invalid_output' | 'limit_exceeded' | 'cancelled' | 'deadline'
  failure: Failure
  detail?: string
  reason?: StructuredGenerationFailureReason
    | 'missing_item'
    | 'duplicate_item'
    | 'unexpected_item'
    | 'invalid_item'
    | 'malformed_output'
    | 'output_limit'
    | 'max_calls'
    | 'max_requested_tokens'
    | 'root_budget'
    | 'invalid_limit'
  diagnostic?: {
    code: string
    path: string
    field: string
    actualCharacters?: number
    maxCharacters?: number
  }
  terminal?: TerminalProviderFailureError | WorkflowCancelledError
}

export type StructuredBatchResult<TOutput> =
  | {
      ok: true
      items: readonly TOutput[]
      receipt: StructuredBatchReceipt
    }
  | {
      ok: false
      validatedItems: readonly TOutput[]
      failure: StructuredBatchFailure
      receipt: StructuredBatchReceipt
    }

export interface StructuredBatchExecutor<TInput, TOutput> {
  execute(input: {
    items: readonly TInput[]
    limits: StructuredBatchLimits
    signal?: AbortSignal
  }): Promise<StructuredBatchResult<TOutput>>
}

const CANCELLED = note('生成已取消', 'Generation was cancelled.', '生成をキャンセルしました。')
const ITEM_INVALID = note('模型返回的内容格式不对', 'The model returned content in the wrong format.', '生成した項目が所定の形式に合っていません。')
const GENERATION_FAILED = note('模型请求失败，请重试。', 'The model request failed. Try again.', 'モデルへのリクエストが失敗しました。もう一度お試しください。')
const DEADLINE = note('生成超过了时限，请重试。', 'Generation ran past its time limit. Try again.', '生成の制限時間を超えました。もう一度お試しください。')
const INTERNAL = note('应用内部出错，这次没有生成，请重试。', 'An internal app error stopped this generation. Try again.', 'アプリ内部のエラーのため、生成できませんでした。もう一度お試しください。')

function incompleteReplyNote(reason: StructuredGenerationFailureReason): AuthorNote {
  if (reason === 'cancelled') return CANCELLED
  if (reason === 'server_error') return GENERATION_FAILED
  return note('模型的回复没有正常结束，请重试。', "The model's reply did not finish normally. Try again.", 'モデルの応答が正常に終わりませんでした。もう一度お試しください。')
}

export function createStructuredBatchExecutor<TInput, TOutput>(dependencies: {
  contract: StructuredBatchContract<TInput, TOutput>
  session: Pick<GenerationSession, 'complete'>
  writingLanguage: WritingLanguage
  onAttempt?: (receipt: GenerationAttemptReceipt) => void
}): StructuredBatchExecutor<TInput, TOutput> {
  const { contract, session, writingLanguage } = dependencies

  class ExecutionFailure extends Error {
    constructor(readonly failure: StructuredBatchFailure) {
      super(failure.code)
    }
  }
  const receiptStop = (receipt: GenerationAttemptReceipt): ExecutionFailure | undefined => {
    const code = receipt.failureCode
    if (code === 'ROOT_BUDGET_EXHAUSTED') return new ExecutionFailure({ code: 'deadline', reason: 'deadline', failure: { code } })
    if (code === 'GENERATION_STORAGE_FAILED') return new ExecutionFailure({ code: 'generation_failed', reason: 'server_error', failure: { code } })
    return undefined
  }

  return {
    async execute(input) {
      const attemptReceipts: GenerationAttemptReceipt[] = []
      const acceptedArtifacts: { artifact: GenerationAttemptReceipt['visibleArtifact']; itemKeys: readonly StructuredItemKey[] }[] = []
      const receipt: StructuredBatchReceipt = {
        calls: 0,
        splitCount: 0,
        requestedTokens: 0,
        attempts: attemptReceipts,
        acceptedArtifacts,
        compactSingleFallbackCount: 0,
      }
      const validated: TOutput[] = []
      let repairUsed = false
      const compactFallbackKeys = new Set<StructuredItemKey>()
      const recordAttempt = (attempt: GenerationAttemptReceipt): void => {
        attemptReceipts.push(attempt)
        receipt.calls = attemptReceipts.length
        receipt.requestedTokens += attempt.budget.requestedOutputTokens
        dependencies.onAttempt?.(attempt)
      }

      if (!Number.isInteger(input.limits.maxBatchItems) || input.limits.maxBatchItems < 1) {
        return {
          ok: false,
          validatedItems: [],
          failure: {
            code: 'limit_exceeded',
            reason: 'invalid_limit',
            failure: { note: INTERNAL },
            detail: `maxBatchItems=${input.limits.maxBatchItems}`,
          },
          receipt,
        }
      }
      const maxCompactSingleFallbacks = input.limits.maxCompactSingleFallbacks ?? 0
      if (!Number.isInteger(maxCompactSingleFallbacks) || maxCompactSingleFallbacks < 0) {
        return {
          ok: false,
          validatedItems: [],
          failure: {
            code: 'limit_exceeded',
            reason: 'invalid_limit',
            failure: { note: INTERNAL },
            detail: `maxCompactSingleFallbacks=${maxCompactSingleFallbacks}`,
          },
          receipt,
        }
      }

      const executeBatch = async (
        items: readonly TInput[],
        compact?: { diagnostic?: { code: string; path: string; field: string } },
      ): Promise<void> => {
        if (input.signal?.aborted) {
          throw new ExecutionFailure({
            code: 'cancelled',
            reason: 'cancelled',
            failure: { note: CANCELLED },
          })
        }
        let builtTask: GenerationTask
        if (compact) {
          try {
            builtTask = contract.buildCompactSingleTask!({
              item: items[0]!,
              validatedPrefix: [...validated],
              ...(compact.diagnostic ? { diagnostic: compact.diagnostic } : {}),
            })
          } catch {
            throw new ExecutionFailure({
              code: 'invalid_output',
              reason: 'invalid_item',
              failure: { note: INTERNAL },
              detail: 'buildCompactSingleTask threw',
            })
          }
        } else {
          builtTask = contract.buildTask({
            items: [...items],
            validatedPrefix: [...validated],
          })
        }
        const task = {
          ...builtTask,
          reasoningStage: 'planning' as const,
          budgetDemand: { kind: 'structured-items' as const, writingLanguage, requestedItems: items.length },
        }
        if (task.output !== 'structured-data') {
          throw new ExecutionFailure({
            code: 'invalid_output',
            reason: 'invalid_item',
            failure: { note: INTERNAL },
            detail: `${compact ? 'buildCompactSingleTask' : 'buildTask'} output=${task.output}`,
          })
        }

        let outcome: Awaited<ReturnType<GenerationSession['complete']>>
        try {
          outcome = await session.complete(task, { signal: input.signal })
        } catch (error) {
          const match = error instanceof Error ? /TASK_BUDGET_SCOPE_SPLIT_REQUIRED:(\d+)(?:\b|$)/u.exec(error.message) : null
          const selected = match ? Number(match[1]) : 0
          if (Number.isSafeInteger(selected) && selected > 0 && selected < items.length) {
            receipt.splitCount += 1
            await executeBatch(items.slice(0, selected))
            await executeBatch(items.slice(selected))
            return
          }
          throw error
        }
        recordAttempt(outcome.receipt)
        if (input.signal?.aborted) {
          throw new ExecutionFailure({
            code: 'cancelled',
            reason: 'cancelled',
            failure: { note: CANCELLED },
          })
        }
        const singleItemKey = items.length === 1 ? contract.inputKey(items[0]!) : undefined
        const canUseCompactFallback = (
          items.length === 1
          && singleItemKey !== undefined
          && Boolean(contract.buildCompactSingleTask)
          && !compactFallbackKeys.has(singleItemKey)
          && compactFallbackKeys.size < maxCompactSingleFallbacks
        )
        const runCompactFallback = async (
          diagnostic?: { code: string; path: string; field: string },
        ): Promise<void> => {
          compactFallbackKeys.add(singleItemKey!)
          receipt.compactSingleFallbackCount = compactFallbackKeys.size
          await executeBatch(items, { ...(diagnostic ? { diagnostic } : {}) })
        }
        if (
          outcome.status === 'incomplete'
          && outcome.finishReason === 'length'
          && canUseCompactFallback
        ) {
          await runCompactFallback()
          return
        }
        if (outcome.status === 'incomplete') {
          const stop = receiptStop(outcome.receipt)
          if (stop) throw stop
          if (outcome.finishReason !== 'length') {
            const reason: StructuredGenerationFailureReason = outcome.finishReason === 'content_filter'
              ? 'safety'
              : outcome.finishReason === 'cancelled'
                ? 'cancelled'
                : outcome.finishReason === 'error'
                  ? 'server_error'
                  : 'unknown'
            throw new ExecutionFailure({
              code: reason === 'cancelled' ? 'cancelled' : 'generation_failed',
              reason,
              failure: { note: incompleteReplyNote(reason) },
              detail: `finishReason=${outcome.finishReason}`,
            })
          }
          if (items.length <= 1) {
            throw new ExecutionFailure({
              code: 'limit_exceeded',
              reason: 'output_limit',
              failure: { note: note('一项内容就超出了模型输出上限。请在模型的「高级设置」调大「最大输出 Tokens」或换输出上限更大的模型后重试。', "A single item exceeded the model's output limit. Raise Max output tokens in the model's Advanced settings or switch to a model with a larger output limit, then try again.", '1 項目だけでモデルの出力上限を超えました。モデルの「詳細設定」で「最大出力 token 数」を増やすか、出力上限の大きいモデルに替えてから再試行してください。') },
            })
          }
          const midpoint = Math.floor(items.length / 2)
          receipt.splitCount += 1
          await executeBatch(items.slice(0, midpoint))
          await executeBatch(items.slice(midpoint))
          return
        }

        let candidateReceipt = outcome.receipt
        let candidateContent = outcome.content
        let syntaxRepairApplied = false
        if (isRepairableDirectJsonSyntaxFailure(candidateContent)) {
          const originalContract = task.messages
            .map(message => `[${message.role}]\n${message.content}`)
            .join('\n\n')
          let repairContract: string
          try {
            repairContract = contract.syntaxRepairContract?.({ items: [...items], validatedPrefix: [...validated] }) ?? originalContract
          } catch {
            throw new ExecutionFailure({
              code: 'invalid_output',
              reason: 'malformed_output',
              failure: { note: INTERNAL },
              detail: 'syntaxRepairContract threw',
            })
          }
          if (!repairUsed) {
            repairUsed = true
            syntaxRepairApplied = true
            let repaired: Awaited<ReturnType<GenerationSession['complete']>>
            try {
              repaired = await session.complete(
                buildStructuredSyntaxRepairTask(task, repairContract, outcome.content, writingLanguage),
                { signal: input.signal },
              )
            } catch (error) {
              const split = error instanceof Error ? /TASK_BUDGET_SCOPE_SPLIT_REQUIRED:(\d+)(?:\b|$)/u.exec(error.message) : null
              const selected = split ? Number(split[1]) : 0
              if (Number.isSafeInteger(selected) && selected > 0 && selected < items.length) {
                repairUsed = false
                receipt.splitCount += 1
                await executeBatch(items.slice(0, selected))
                await executeBatch(items.slice(selected))
                return
              }
              throw error
            }
            recordAttempt(repaired.receipt)
            if (input.signal?.aborted || repaired.finishReason === 'cancelled') {
              throw new ExecutionFailure({
                code: 'cancelled',
                reason: 'cancelled',
                failure: { note: CANCELLED },
              })
            }
            if (repaired.status === 'incomplete') {
              const stop = receiptStop(repaired.receipt)
              if (stop) throw stop
              if (repaired.finishReason === 'length') {
                if (items.length > 1) {
                  const midpoint = Math.floor(items.length / 2)
                  receipt.splitCount += 1
                  await executeBatch(items.slice(0, midpoint))
                  await executeBatch(items.slice(midpoint))
                  return
                }
                if (canUseCompactFallback) {
                  await runCompactFallback()
                  return
                }
                throw new ExecutionFailure({
                  code: 'limit_exceeded',
                  reason: 'output_limit',
                  failure: { note: note('修正格式时超出了模型输出上限。请在模型的「高级设置」调大「最大输出 Tokens」或换输出上限更大的模型后重试。', "Fixing the format exceeded the model's output limit. Raise Max output tokens in the model's Advanced settings or switch to a model with a larger output limit, then try again.", '形式の修正中にモデルの出力上限を超えました。モデルの「詳細設定」で「最大出力 token 数」を増やすか、出力上限の大きいモデルに替えてから再試行してください。') },
                })
              }
              const repairReason: StructuredGenerationFailureReason = repaired.finishReason === 'content_filter'
                ? 'safety'
                : repaired.finishReason === 'error'
                  ? 'server_error'
                  : 'unknown'
              throw new ExecutionFailure({
                code: 'generation_failed',
                reason: repairReason,
                failure: { note: note('修正格式时模型的回复没有正常结束，请重试。', "The model's reply did not finish normally while fixing the format. Try again.", '形式の修正中にモデルの応答が正常に終わりませんでした。もう一度お試しください。') },
                detail: `syntaxRepair finishReason=${repaired.finishReason}`,
              })
            }
            if (!preservesStructuredJsonEvidence(candidateContent, repaired.content)) {
              if (items.length > 1) {
                const midpoint = Math.floor(items.length / 2)
                receipt.splitCount += 1
                await executeBatch(items.slice(0, midpoint))
                await executeBatch(items.slice(midpoint))
                return
              }
              throw new ExecutionFailure({
                code: 'invalid_output',
                reason: 'malformed_output',
                failure: { note: note('修正格式时改动了内容，已放弃这次修正，请重试。', 'Fixing the format changed the content, so the fix was discarded. Try again.', '構文の修正で内容まで変わったため、修正を採用しませんでした。もう一度お試しください。') },
              })
            }
            candidateContent = repaired.content
            candidateReceipt = repaired.receipt
          }
        }
        let decoded: readonly TOutput[]
        try {
          decoded = contract.decode(candidateContent)
          if (!Array.isArray(decoded)) throw new TypeError('decoder did not return an array')
        } catch (error) {
          const diagnostic = structuredContractDiagnostic(error)
          if (items.length > 1) {
            const midpoint = Math.floor(items.length / 2)
            receipt.splitCount += 1
            await executeBatch(items.slice(0, midpoint))
            await executeBatch(items.slice(midpoint))
            return
          }
          if (canUseCompactFallback) {
            await runCompactFallback(
              diagnostic
                ? {
                    code: diagnostic.code,
                    path: diagnostic.path,
                    field: diagnostic.field,
                  }
                : undefined,
            )
            return
          }
          throw new ExecutionFailure({
            code: 'invalid_output',
            reason: diagnostic
              ? 'invalid_item'
              : syntaxRepairApplied
                ? 'malformed_output'
                : 'invalid_item',
            failure: diagnostic
              ? { note: ITEM_INVALID }
              : { note: syntaxRepairApplied
                ? note('模型返回的内容修正一次后仍读不出', "The model's output still could not be read after one fix.", '構文を 1 回修正しても、生成したデータを所定の形式で読み取れませんでした。')
                : note('模型返回的内容读不出', "The model's output could not be read.", '生成したデータを所定の形式で読み取れませんでした。') },
            ...(diagnostic ? { detail: diagnostic.message } : {}),
            ...(diagnostic
              ? {
                  diagnostic: {
                    code: diagnostic.code,
                    path: diagnostic.path,
                    field: diagnostic.field,
                    ...(diagnostic.actualCharacters !== undefined
                      ? { actualCharacters: diagnostic.actualCharacters }
                      : {}),
                    ...(diagnostic.maxCharacters !== undefined
                      ? { maxCharacters: diagnostic.maxCharacters }
                      : {}),
                  },
                }
              : {}),
          })
        }
        for (const output of decoded) {
          let error: string | undefined
          try {
            error = contract.validateItem(output)
          } catch {
            throw new ExecutionFailure({
              code: 'invalid_output',
              reason: 'invalid_item',
              failure: { note: ITEM_INVALID },
            })
          }
          if (error) {
            throw new ExecutionFailure({
              code: 'invalid_output',
              reason: 'invalid_item',
              failure: { note: ITEM_INVALID },
              detail: error,
            })
          }
        }
        const decodedKeys = decoded.map(output => contract.outputKey(output))
        const duplicateKeys = decodedKeys.filter((key, index) => decodedKeys.indexOf(key) !== index)
        if (duplicateKeys.length > 0) {
          throw new ExecutionFailure({
            code: 'invalid_output',
            reason: 'duplicate_item',
            failure: { note: note('模型返回了重复的条目，请重试。', 'The model returned duplicate items. Try again.', '生成したデータに同じ対象項目が複数あります。もう一度お試しください。') },
            detail: `duplicate=${[...new Set(duplicateKeys)].join(',')}`,
          })
        }
        const outputKeys = new Set(decodedKeys)
        const expectedKeys = items.map(item => contract.inputKey(item))
        const expectedKeySet = new Set(expectedKeys)
        const unexpectedKeys = decodedKeys.filter(key => !expectedKeySet.has(key))
        if (unexpectedKeys.length > 0) {
          throw new ExecutionFailure({
            code: 'invalid_output',
            reason: 'unexpected_item',
            failure: { note: note('模型返回了这次范围以外的条目，请重试。', 'The model returned items outside this request. Try again.', '生成したデータに今回の対象範囲外の項目が含まれています。もう一度お試しください。') },
            detail: `unexpected=${[...new Set(unexpectedKeys)].join(',')}`,
          })
        }
        const missingKeys = expectedKeys
          .filter(key => !outputKeys.has(key))
        if (missingKeys.length > 0) {
          if (syntaxRepairApplied && items.length > 1) {
            const midpoint = Math.floor(items.length / 2)
            receipt.splitCount += 1
            await executeBatch(items.slice(0, midpoint))
            await executeBatch(items.slice(midpoint))
            return
          }
          if (syntaxRepairApplied && canUseCompactFallback) {
            await runCompactFallback()
            return
          }
          throw new ExecutionFailure({
            code: 'invalid_output',
            reason: syntaxRepairApplied ? 'malformed_output' : 'missing_item',
            failure: { note: syntaxRepairApplied
              ? note('修正格式后仍缺少部分条目，请重试。', 'Some items were still missing after fixing the format. Try again.', '構文を修正したデータに必要な項目が足りません。もう一度お試しください。')
              : note('模型返回的内容缺少部分条目，请重试。', "The model's reply is missing some items. Try again.", '生成したデータに必要な項目が足りません。もう一度お試しください。') },
            detail: `${syntaxRepairApplied ? 'syntaxRepair ' : ''}missing=${missingKeys.join(',')}`,
          })
        }
        const outputByKey = new Map(
          decoded.map(output => [contract.outputKey(output), output] as const),
        )
        validated.push(...expectedKeys.map(key => outputByKey.get(key)!))
        acceptedArtifacts.push({ artifact: { ...candidateReceipt.visibleArtifact }, itemKeys: [...expectedKeys] })
      }

      try {
        const maxBatchItems = input.limits.maxBatchItems
        for (let offset = 0; offset < input.items.length; offset += maxBatchItems) {
          await executeBatch(input.items.slice(offset, offset + maxBatchItems))
        }
        return { ok: true, items: validated, receipt }
      } catch (error) {
        if (error instanceof PromptBudgetExceededError) throw error
        if (!(error instanceof ExecutionFailure) && error instanceof Error && error.message.includes('ROOT_BUDGET_EXHAUSTED')) {
          const failure: Failure = { code: 'ROOT_BUDGET_EXHAUSTED', note: note('本任务预算已用完；已完成的完整项目保留，剩余范围尚未发送。', 'The task budget is exhausted. Completed items are preserved; the remaining scope was not sent.', '今回の生成は上限に達しました。完成した項目は残っており、残りの範囲はまだ送信していません。') }
          return { ok: false, validatedItems: validated, failure: { code: 'limit_exceeded', reason: 'root_budget', failure }, receipt }
        }
        let failure: StructuredBatchFailure
        if (error instanceof ExecutionFailure) {
          failure = error.failure
        } else if (error instanceof TerminalProviderFailureError) {
          recordAttempt(error.receipt)
          failure = { code: 'generation_failed', reason: TERMINAL_FAILURE_REASONS[error.code], failure: { code: error.code }, terminal: error }
        } else if (error instanceof GenerationAttemptError) {
          recordAttempt(error.receipt)
          if (error.code === 'CANCELLED') {
            failure = { code: 'cancelled', reason: 'cancelled', failure: { note: CANCELLED }, detail: error.code }
          } else if (error.code === 'DEADLINE_EXHAUSTED') {
            failure = { code: 'deadline', reason: 'deadline', failure: { note: DEADLINE }, detail: error.code }
          } else {
            failure = { code: 'generation_failed', reason: 'server_error', failure: { note: GENERATION_FAILED }, detail: error.code }
          }
        } else if (error instanceof GenerationHarnessError) {
          if (error.code === 'ATTEMPT_BUDGET_EXHAUSTED') {
            failure = { code: 'limit_exceeded', reason: 'max_calls', failure: { note: note('这次生成的请求次数用完了，请重试。', 'This generation used up its request attempts. Try again.', '今回の生成でリクエスト回数の上限に達しました。もう一度お試しください。') }, detail: error.code }
          } else if (error.code === 'REQUESTED_TOKEN_BUDGET_EXHAUSTED') {
            failure = { code: 'limit_exceeded', reason: 'max_requested_tokens', failure: { note: note('这次生成的输出额度用完了，请重试。', 'This generation used up its output allowance. Try again.', '今回の生成でリクエストできる出力量の上限に達しました。もう一度お試しください。') }, detail: error.code }
          } else if (error.code === 'DEADLINE_EXHAUSTED') {
            failure = { code: 'deadline', reason: 'deadline', failure: { note: DEADLINE }, detail: error.code }
          } else if (error.code === 'CANCELLED') {
            failure = { code: 'cancelled', reason: 'cancelled', failure: { note: CANCELLED }, detail: error.code }
          } else {
            failure = { code: 'generation_failed', reason: 'unknown', failure: { note: GENERATION_FAILED }, detail: error.code }
          }
        } else {
          const code = failureCode(errorCodeOf(error))
          const named = code === 'GENERATION_PROMPT_INVALID' ? failureOf(error) : undefined
          failure = { code: 'generation_failed', reason: 'server_error',
            failure: named?.note ? named
              : code && isRegisteredErrorCode(code) ? { code } : code ? { code, note: GENERATION_FAILED } : { note: GENERATION_FAILED } }
        }
        if (failure.code === 'cancelled' || isWorkflowCancellation(error)) {
          failure = { ...failure, code: 'cancelled', reason: 'cancelled',
            terminal: new WorkflowCancelledError(writingLanguage === 'zh-CN' ? '工作流已取消' : 'Workflow was cancelled.') }
        }
        return { ok: false, failure, receipt, validatedItems: [...validated] }
      }
    },
  }
}
