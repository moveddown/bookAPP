import { buildStructuredReplacementPrompt } from '../../shared/structured-replacement-prompt'
import { composeVisibleContinuation, CONTINUATION_VISIBLE_TAIL_CHARS } from '../../shared/visible-continuation'
import {
  assertMechanicallyCompleteVisibleText,
  visibleProseUnitCount,
} from '../../shared/visible-text-integrity'
import type { LLMFinishReason } from '../../shared/ipc-channels'
import type { WritingLanguage } from '../../shared/writing-language'
import { localize, type Locale, errorLocaleForRun } from '../../i18n/core'
import type { ErrorDisplayLocale } from '../../i18n/types'
import { promptLanguageText } from '../prompt-language'
import type { GenerationAttemptReceipt } from '../generation/generation-harness'
import { networkFailureNote } from '../generation/prompt-budget-failure'
import { failureText, authorError } from '../../i18n/app-errors'
import { AuthorError, note, type AuthorNote, type Failure, type FailureCode } from '../../shared/failure'
import { stripThinkingTags } from './workflow-utils'
import { WorkflowCancelledError } from './workflow-cancellation'
import { currentInterfaceLocale } from '../../stores/locale-store'

const MAX_BOUNDED_CONTINUATIONS = 7
const MAX_STRUCTURED_CONTINUATIONS = 2
const MAX_TEXT_CONTINUATIONS = 3

export type BoundedCompletionMode = 'append-visible-text' | 'replace-structured-output'

export interface BoundedCompletion {
  content: string
  finishReason: LLMFinishReason
  receipt?: Pick<GenerationAttemptReceipt, 'failureCode' | 'diagnostics'>
}

export type BoundedCompletionFailureCode = Exclude<LLMFinishReason, 'stop'>

export class BoundedCompletionFailure extends AuthorError {
  readonly failureCode: BoundedCompletionFailureCode

  constructor(failureCode: BoundedCompletionFailureCode, failure: Failure, message: string) {
    super(failure, message)
    this.name = 'BoundedCompletionFailure'
    this.failureCode = failureCode
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export function getBoundedCompletionFailureCode(
  error: unknown,
): BoundedCompletionFailureCode | undefined {
  return error instanceof BoundedCompletionFailure ? error.failureCode : undefined
}

export interface BoundedCompletionRequest {
  initial: BoundedCompletion
  mode: BoundedCompletionMode
  maxContinuations: number
  originalPrompt: string
  writingLanguage: WritingLanguage
  uiLocale?: Locale
  interfaceLocale: ErrorDisplayLocale
  sourceText?: string
  preserveCompleteStructuredPrompt?: boolean
  requestContinuation: (prompt: string) => Promise<BoundedCompletion>
  isCancelled?: () => boolean
  redactVisibleText?: (text: string) => string
  mergeVisibleText?: (existing: string, addition: string) => string
  onInterrupted?: (content: string) => void
  failureNote?: (receipt: BoundedCompletion['receipt']) => AuthorNote | undefined
}

export function redactVisibleCompletionText(text: string): string {
  return stripThinkingTags(text)
}

function noVisibleContinuationProgressError(uiLocale: Locale): Error {
  return authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('AI 续写未增加新的可见正文，结果未被保存。请重试或缩短本次修改范围。', 'The AI continuation added no new visible prose, so the result was not saved. Try again or shorten the requested edit.', 'AI が続きを書いても本文が増えなかったため、結果を保存しませんでした。もう一度試すか、修正範囲を狭めてください。') })
}

export function appendVisibleTextContinuation(
  existing: string,
  addition: string,
  redactVisibleText: (text: string) => string = redactVisibleCompletionText,
): string {
  const visibleExisting = redactVisibleText(existing)
  const visibleAddition = redactVisibleText(addition)
  return redactVisibleText(composeVisibleContinuation(visibleExisting, visibleAddition))
}

const FINISH_REASONS_WITH_OWN_NOTE = new Set<LLMFinishReason>(['length', 'content_filter', 'cancelled'])

function incompleteCompletionNote(finishReason: LLMFinishReason, receipt: BoundedCompletion['receipt'] | undefined): AuthorNote {
  switch (finishReason) {
    case 'length':
      return note(
        'AI 输出达到本次请求长度限制，尚未完整生成。请缩短本次任务或拆分为更小批次后重试。',
        'AI output reached this request length limit and is not yet complete. Shorten the task or split it into smaller batches, then try again.',
        'AI の出力が長さの上限に達し、生成が途中で止まりました。今回の作業を短くするか、小分けにしてから、もう一度お試しください。',
      )
    case 'content_filter':
      return note('AI 输出因内容限制而未完成，结果未被保存。', 'AI output was stopped by content restrictions, so the result was not saved.', '内容の制限により AI の生成が途中で止まったため、結果を保存しませんでした。')
    case 'cancelled':
      return note('AI 生成已取消，结果未被保存。', 'AI generation was cancelled, so the result was not saved.', 'AI の生成をキャンセルしたため、結果を保存しませんでした。')
    default:
      return networkFailureNote(receipt)
        ?? note('AI 未正常完成生成，结果未被保存。', 'AI generation did not complete normally, so the result was not saved.', 'AI の生成が正常に完了しなかったため、結果を保存しませんでした。')
  }
}

function failureWithoutFallbackNote(
  finishReason: LLMFinishReason,
  receipt: BoundedCompletion['receipt'] | undefined,
  failure: { code?: FailureCode; note?: AuthorNote },
  fallback: AuthorNote,
): Failure {
  if (!failure.code) return { note: fallback }
  const diagnosed = failure.note ?? (receipt?.diagnostics && !FINISH_REASONS_WITH_OWN_NOTE.has(finishReason) ? networkFailureNote(receipt) : undefined)
  return diagnosed ? { code: failure.code, note: diagnosed } : { code: failure.code }
}

export function createBoundedCompletionError(
  finishReason: LLMFinishReason,
  receipt: BoundedCompletion['receipt'] | undefined,
  interfaceLocale: ErrorDisplayLocale,
  failure: { code?: FailureCode; note?: AuthorNote } = {},
): BoundedCompletionFailure {
  const failureCode: BoundedCompletionFailureCode = finishReason === 'stop' ? 'unknown' : finishReason
  const shown = failure.note ?? incompleteCompletionNote(finishReason, receipt)
  return new BoundedCompletionFailure(failureCode, failureWithoutFallbackNote(finishReason, receipt, failure, shown), failureText(interfaceLocale, { note: shown }))
}

function continuationLimitExceededError(maxContinuations: number, uiLocale: Locale): Error {
  const locale = errorLocaleForRun(uiLocale, currentInterfaceLocale())
  return authorError(locale, { note: maxContinuations === 1
    ? note('AI 输出连续达到本次请求长度限制，已自动续写 {count} 次，尚未完整生成。请缩短本次任务，或拆分为更小批次后重试。',
      'AI output repeatedly reached this request length limit. Automatic continuation ran {count} time, but the output is not yet complete. Shorten the task or split it into smaller batches, then try again.',
      '出力の長さが上限に達し、AI が自動で {count} 回続きを書きましたが、まだ未完成です。今回の作業を短くするか、小分けにしてから、もう一度お試しください。', { count: maxContinuations })
    : note('AI 输出连续达到本次请求长度限制，已自动续写 {count} 次，尚未完整生成。请缩短本次任务，或拆分为更小批次后重试。',
      'AI output repeatedly reached this request length limit. Automatic continuation ran {count} times, but the output is not yet complete. Shorten the task or split it into smaller batches, then try again.',
      '出力の長さが上限に達し、AI が自動で {count} 回続きを書きましたが、まだ未完成です。今回の作業を短くするか、小分けにしてから、もう一度お試しください。', { count: maxContinuations }) })
}

function assertNotCancelled(uiLocale: Locale, isCancelled?: () => boolean): void {
  if (isCancelled?.()) throw new WorkflowCancelledError(localize(uiLocale, '工作流已取消', 'Workflow was cancelled.'))
}

function modeContinuationLimit(mode: BoundedCompletionMode): number {
  return mode === 'replace-structured-output'
    ? MAX_STRUCTURED_CONTINUATIONS
    : MAX_TEXT_CONTINUATIONS
}

function assertValidContinuationLimit(
  mode: BoundedCompletionMode,
  maxContinuations: number,
  uiLocale: Locale,
): void {
  if (
    !Number.isSafeInteger(maxContinuations)
    || maxContinuations < 0
    || maxContinuations > MAX_BOUNDED_CONTINUATIONS
  ) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`自动续写次数必须是 0 到 {MAX_BOUNDED_CONTINUATIONS} 的整数。请缩短任务或提高模型最大输出 Tokens 后重试。`, `The automatic-continuation limit must be an integer from 0 to {MAX_BOUNDED_CONTINUATIONS}. Shorten the task or increase the maximum output tokens, then try again.`, `自動で続きを書く回数は 0 から {MAX_BOUNDED_CONTINUATIONS} までの整数で指定してください。作業を短くするか、モデルの「最大出力 token 数」を増やしてから、もう一度お試しください。`, { MAX_BOUNDED_CONTINUATIONS }) })
  }
  const modeLimit = modeContinuationLimit(mode)
  if (maxContinuations > modeLimit) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(
      '当前输出类型最多自动续写 {modeLimit} 次。请缩短本次任务、提高模型最大输出 Tokens，或拆分为更小批次后重试。',
      'This output type allows at most {modeLimit} automatic continuations. Shorten the task, increase the maximum output tokens, or split it into smaller batches and try again.',
      'この出力形式で自動で続きを書けるのは {modeLimit} 回までです。作業を短くするか、モデルの「最大出力 token 数」を増やすか、作業を小分けにしてから、もう一度お試しください。',
      { modeLimit },
    ) })
  }
}

function buildTextContinuationPrompt(
  originalPrompt: string,
  visibleText: string,
  writingLanguage: WritingLanguage,
): string {
  const visibleTail = visibleText.slice(-CONTINUATION_VISIBLE_TAIL_CHARS)
  return promptLanguageText(
    writingLanguage,
    `上一轮文本因长度限制而中断。请继续完成原始任务。\n\n`
      + `【原始任务】\n${originalPrompt}\n\n`
      + `【已完成可见文本末尾】\n${visibleTail || '（没有可用输出）'}\n\n`
      + `【硬性要求】\n`
      + `- 只输出新增的可见文本，不要复述、总结、解释、Markdown 或思考过程。\n`
      + `- 从已完成文本的末尾自然续写，完成原始任务。`,
    `The previous text stopped at the length limit. Continue and complete the original task.\n\n`
      + `[Original task]\n${originalPrompt}\n\n`
      + `[End of the completed visible text]\n${visibleTail || '(no visible output)'}\n\n`
      + `[Requirements]\n`
      + `- Output only new visible prose. Do not repeat, summarize, explain, use Markdown, or reveal reasoning.\n`
      + `- Continue naturally from the end of the completed text and finish the original task.`,
  )
}

export async function completeBoundedCompletion(request: BoundedCompletionRequest): Promise<string> {
  const uiLocale = request.uiLocale ?? 'zh-CN'
  assertValidContinuationLimit(request.mode, request.maxContinuations, uiLocale)
  const redact = request.redactVisibleText ?? redactVisibleCompletionText
  const merge = request.mergeVisibleText ?? appendVisibleTextContinuation
  let content = redact(request.initial.content)
  let finishReason = request.initial.finishReason
  let receipt = request.initial.receipt
  let continuationCount = 0

  while (finishReason !== 'stop') {
    assertNotCancelled(uiLocale, request.isCancelled)
    if (finishReason !== 'length') throw createBoundedCompletionError(finishReason, receipt, request.interfaceLocale, { note: request.failureNote?.(receipt) })
    if (continuationCount >= request.maxContinuations) {
      request.onInterrupted?.(content)
      throw continuationLimitExceededError(request.maxContinuations, uiLocale)
    }

    let continuationPrompt: string
    let next: BoundedCompletion
    try {
      continuationPrompt = request.mode === 'replace-structured-output'
        ? buildStructuredReplacementPrompt(
            request.originalPrompt,
            content,
            request.writingLanguage,
          )
        : buildTextContinuationPrompt(
            request.originalPrompt,
            content,
            request.writingLanguage,
          )
      next = await request.requestContinuation(continuationPrompt)
    } catch (error) {
      request.onInterrupted?.(content)
      throw error
    }
    assertNotCancelled(uiLocale, request.isCancelled)
    continuationCount += 1
    const nextVisible = redact(next.content)
    if (request.mode === 'replace-structured-output') {
      content = nextVisible
    } else {
      const merged = merge(content, nextVisible)
      if (visibleProseUnitCount(merged) <= visibleProseUnitCount(content)) {
        request.onInterrupted?.(content)
        throw next.finishReason === 'stop' || next.finishReason === 'length'
          ? noVisibleContinuationProgressError(uiLocale)
          : createBoundedCompletionError(next.finishReason, next.receipt, request.interfaceLocale, { note: request.failureNote?.(next.receipt) })
      }
      content = merged
    }
    finishReason = next.finishReason
    receipt = next.receipt
  }

  assertNotCancelled(uiLocale, request.isCancelled)
  if (request.mode === 'append-visible-text') {
    try {
      assertMechanicallyCompleteVisibleText(content, request.interfaceLocale, request.sourceText)
    } catch (error) {
      request.onInterrupted?.(content)
      throw error
    }
  }
  return content
}
