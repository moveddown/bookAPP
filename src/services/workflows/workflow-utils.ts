import { isCodexError } from '../../shared/codex'
import type { StepCallbacks, WorkflowContext } from '../../stores/workflow-store'
import type { AllInvokeChannels, InvokeChannel, ProjectSessionContext } from '../../shared/ipc-channels'
import { ipc } from '../ipc-client'
import { copyLocale, errorLocaleForRun, localize } from '../../i18n/core'
import { authorError, displayedErrorMessage, errorCodeOf, failureText, reasonOf, resultFailure } from '../../i18n/app-errors'
import { authorOwned, note, type Failure } from '../../shared/failure'
import type { ErrorDisplayLocale, InterfaceLocale } from '../../i18n/types'
import { currentInterfaceLocale } from '../../stores/locale-store'
import { isWorkflowCancellation, WorkflowCancelledError } from './workflow-cancellation'
import { workflowMainProcessError } from './workflow-project-session'
import { describeFinalizationStepError, finalizationStepErrorCode, POST_PROCESS_INTERRUPTED, POST_PROCESS_STEP_FAILED } from '../../shared/finalization-step-error'
import { postProcessStepName } from '../../shared/run-step-names'

export function finalizationStepErrorMessage(
  locale: ErrorDisplayLocale,
  error: unknown,
  text: (zhCNText: string, enUSText: string, jaJPText: string) => string,
): string {
  const message = error instanceof Error ? error.message : error
  return (typeof message === 'string' && describeFinalizationStepError(message, text))
    || displayedErrorMessage(locale, error)
}

function invokeForProjectSession<C extends InvokeChannel>(
  projectSession: ProjectSessionContext | undefined,
  channel: C,
  ...args: AllInvokeChannels[C]['args']
): Promise<AllInvokeChannels[C]['return']> {
  if (!projectSession) {
    throw new Error('GENERATION_PROJECT_SESSION_REQUIRED')
  }
  return ipc.invokeWithProjectSession(projectSession, channel, ...args)
}

export { stripDraftThinkingTags as stripThinkingTags } from '../../shared/draft-visible-text'

export async function withRetry(
  fn: () => Promise<void>,
  maxRetries: number,
  label: string,
  callbacks: StepCallbacks,
  isCancelled: (() => boolean) | undefined,
  interfaceLocale: ErrorDisplayLocale,
): Promise<{ ok: boolean; error?: string; failure?: Failure; attempts: number }> {
  const text = (zhCNText: string, enUSText: string) => localize(copyLocale(interfaceLocale), zhCNText, enUSText)
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (isCancelled?.()) throw new WorkflowCancelledError(text('工作流已取消', 'Workflow was cancelled.'))
    try {
      await fn()
      if (isCancelled?.()) throw new WorkflowCancelledError(text('工作流已取消', 'Workflow was cancelled.'))
      return { ok: true, attempts: attempt + 1 }
    } catch (err) {
      const cancelled = isCancelled?.() === true
      if (cancelled && isWorkflowCancellation(err)) throw new WorkflowCancelledError(text('工作流已取消', 'Workflow was cancelled.'))
      const errMsg = err instanceof Error ? err.message : String(err)
      const code = finalizationStepErrorCode(errMsg) ?? errorCodeOf(err)
      if (attempt < maxRetries && !cancelled && code !== 'GENERATION_PROVIDER_AUTH_FAILED' && !isCodexError(code)) {
        const reason = finalizationStepErrorCode(errMsg) ? '' : displayedErrorMessage(interfaceLocale, err)
        callbacks.log(text(
          `  ${label} 第${attempt + 1}次失败，正在重试...${reason && `（${reason}）`}`,
          `  ${label} failed on attempt ${attempt + 1}; retrying...${reason && ` (${reason})`}`,
        ))
      } else {
        return { ok: false, error: code ?? POST_PROCESS_STEP_FAILED, failure: reasonOf(err), attempts: attempt + 1 }
      }
    }
  }
  return {
    ok: false,
    error: POST_PROCESS_STEP_FAILED,
    attempts: maxRetries + 1,
  }
}

export interface PostProcessStep {
  key: string
  label: string
  critical: boolean
  executor: (callbacks: StepCallbacks, cancellation?: WorkflowContext) => Promise<void>
}

export interface PostProcessStepResult {
  storedLabel: string
  critical: boolean
  ok: boolean
  completedAt?: string
  error?: string
  lastAttemptAt: string
  attemptCount: number
}

export interface PostProcessStatus {
  scope: string
  sourceLabel: string
  createdAt: string
  updatedAt: string
  steps: Record<string, PostProcessStepResult>
  allCriticalPassed: boolean
}

function parseScope(scope: string): { sourceType: string; sourceId: string } {
  const match = scope.match(/^chapter_(\d+)_finalize$/)
  if (match) return { sourceType: 'chapter_finalize', sourceId: match[1] }
  return { sourceType: 'unknown', sourceId: scope }
}

export async function readPostProcessStatus(
  projectPath: string,
  scope: string,
  projectSession?: ProjectSessionContext,
): Promise<PostProcessStatus | null> {
  try {
    const { sourceType, sourceId } = parseScope(scope)
    const run = await invokeForProjectSession(projectSession, 'db:post-process-get-latest-run', sourceType, sourceId, projectPath)
    if (!run) return null

    const steps = await invokeForProjectSession(projectSession, 'db:post-process-get-steps', run.id, projectPath)

    const status: PostProcessStatus = {
      scope,
      sourceLabel: run.sourceLabel,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      allCriticalPassed: run.allCriticalPassed,
      steps: {}
    }

    for (const s of steps) {
      status.steps[s.stepKey] = {
        storedLabel: s.label,
        critical: s.critical,
        ok: s.ok,
        completedAt: s.completedAt || undefined,
        error: s.errorMsg || undefined,
        lastAttemptAt: s.lastAttemptAt || '',
        attemptCount: s.attemptCount
      }
    }

    return status
  } catch {
    return null
  }
}

export async function isAllCriticalPassed(
  projectPath: string,
  scope: string,
  projectSession?: ProjectSessionContext,
): Promise<boolean> {
  const { sourceType, sourceId } = parseScope(scope)
  return await invokeForProjectSession(projectSession, 'db:post-process-is-all-passed', sourceType, sourceId, projectPath)
}

export function getFailedStepLabels(status: PostProcessStatus, locale: InterfaceLocale): string[] {
  return Object.entries(status.steps)
    .filter(([, s]) => !s.ok)
    .map(([key, s]) => postProcessStepName(locale, key, s))
}

export function getChapterFinalizeScope(chapterNumber: number): string {
  return `chapter_${chapterNumber}_finalize`
}

async function markUnstartedStepsInterrupted(projectSession: ProjectSessionContext, runId: string, projectPath: string): Promise<void> {
  try {
    const steps = await invokeForProjectSession(projectSession, 'db:post-process-get-steps', runId, projectPath)
    for (const step of steps) {
      if (step.ok || step.attemptCount > 0 || step.errorMsg) continue
      await invokeForProjectSession(projectSession, 'db:post-process-mark-step-failed', runId, step.stepKey, POST_PROCESS_INTERRUPTED, projectPath)
    }
  } catch {
    return
  }
}

export interface PipelineOptions {
  finalizedSource?: import('../../shared/finalized-continuity').FinalizedSourceIdentity
  retryCount?: number
  onlyFailed?: boolean
  rerun?: readonly string[]
  stopOnFailure?: boolean
  cancellation?: WorkflowContext
  projectSession?: ProjectSessionContext
}

export async function runPostProcessPipeline(
  projectPath: string,
  scope: string,
  sourceLabel: string,
  steps: PostProcessStep[],
  callbacks: StepCallbacks,
  options?: PipelineOptions,
): Promise<PostProcessStatus> {
  const retryCount = options?.retryCount ?? 2
  const onlyFailed = options?.onlyFailed ?? false
  const stopOnFailure = options?.stopOnFailure ?? false
  const cancellation = options?.cancellation
  const uiLocale = cancellation?.uiLocale ?? 'zh-CN'
  const interfaceLocale = cancellation?.interfaceLocale ?? errorLocaleForRun(uiLocale, currentInterfaceLocale())
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  const projectSession = options?.projectSession ?? cancellation?.projectSession ?? undefined
  const assertNotCancelled = () => {
    if (cancellation?.cancelled) {
      throw new WorkflowCancelledError(text('工作流已取消', 'Workflow was cancelled.'))
    }
  }

  assertNotCancelled()
  if (!projectSession) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('后处理缺少冻结项目会话，已拒绝项目数据访问', 'Post-processing is missing a frozen project session, so project data access was denied.', '開始時のプロジェクトのセッションが記録されていないため、後処理でプロジェクトデータにアクセスできませんでした。') })
  }
  const { sourceType, sourceId } = parseScope(scope)

  let run = await invokeForProjectSession(projectSession, 'db:post-process-get-latest-run', sourceType, sourceId, projectPath)

  if (!onlyFailed || !run) {
    callbacks.log(text(
      '  初始化后处理跑批...',
      '  Initializing post-processing run...',
    ))
    assertNotCancelled()
    const createRes = await invokeForProjectSession(projectSession, 'db:post-process-create-run', {
      triggerSourceType: sourceType,
      triggerSourceId: sourceId,
      sourceLabel,
      steps: steps.map(s => ({ key: s.key, label: s.label, critical: s.critical })),
      ...(options?.finalizedSource ? { finalizedSource: options.finalizedSource } : {})
    }, projectPath)
    if (!createRes.success || !createRes.id) {
      throw workflowMainProcessError(interfaceLocale, resultFailure(createRes), '创建跑批失败', 'Failed to create the post-processing run.', '後処理の一括実行を開始できませんでした。')
    }
    const createdAt = new Date().toISOString()
    run = {
      id: createRes.id,
      triggerSourceType: sourceType,
      triggerSourceId: sourceId,
      sourceLabel,
      allCriticalPassed: false,
      createdAt,
      updatedAt: createdAt,
    }
  }

  const runId = run.id
  try {
    const runSteps = await invokeForProjectSession(projectSession, 'db:post-process-get-steps', runId, projectPath)
    assertNotCancelled()
    const stepMap = new Map((runSteps as unknown as Array<Record<string, unknown>>).map((s) => [s.stepKey, s]))

    for (const step of steps) {
      assertNotCancelled()
      const existingStep = stepMap.get(step.key)

      if (onlyFailed && existingStep?.ok && !options?.rerun?.includes(step.key)) {
        callbacks.log(text(
          `  ${step.label} — 已成功，跳过`,
          `  ${step.label} already succeeded; skipping`,
        ))
        continue
      }

      const result = await withRetry(
        () => step.executor(callbacks, cancellation),
        retryCount,
        step.label,
        callbacks,
        () => cancellation?.cancelled === true,
        interfaceLocale,
      )

      if (result.ok) {
        assertNotCancelled()
        const markResult = await invokeForProjectSession(projectSession, 'db:post-process-mark-step-ok', runId, step.key, projectPath)
        if (!markResult.success) {
          throw workflowMainProcessError(interfaceLocale, resultFailure(markResult), '记录后处理成功状态失败', 'Failed to record the successful post-processing state.', '後処理が成功したことを記録できませんでした。')
        }
      } else {
        const stepError = result.error || POST_PROCESS_STEP_FAILED
        const markResult = await invokeForProjectSession(
          projectSession,
          'db:post-process-mark-step-failed',
          runId,
          step.key,
          stepError,
          projectPath,
        )
        if (!markResult.success) {
          throw workflowMainProcessError(interfaceLocale, resultFailure(markResult), '记录后处理失败状态失败', 'Failed to record the failed post-processing state.', '後処理が失敗したことを記録できませんでした。')
        }
        if (stopOnFailure) {
          const reason = describeFinalizationStepError(stepError, text) ?? failureText(interfaceLocale, result.failure)
          throw authorError(interfaceLocale, { note: note('后处理步骤失败：{label} — {reason}', 'Post-processing step failed: {label} — {reason}', '後処理の「{label}」に失敗しました。理由は「{reason}」です。', { label: authorOwned(step.label), reason: authorOwned(reason) }) })
        }
      }
    }

    assertNotCancelled()
  } catch (error) {
    await markUnstartedStepsInterrupted(projectSession, runId, projectPath)
    throw error
  }
  const finalSteps = await invokeForProjectSession(projectSession, 'db:post-process-get-steps', runId, projectPath)
  const status: PostProcessStatus = {
    scope,
    sourceLabel: run.sourceLabel,
    createdAt: run.createdAt,
    updatedAt: new Date().toISOString(),
    allCriticalPassed: finalSteps
      .filter(step => step.critical)
      .every(step => step.ok),
    steps: {},
  }
  for (const step of finalSteps) {
    status.steps[step.stepKey] = {
      storedLabel: step.label,
      critical: step.critical,
      ok: step.ok,
      completedAt: step.completedAt || undefined,
      error: step.errorMsg || undefined,
      lastAttemptAt: step.lastAttemptAt || '',
      attemptCount: step.attemptCount,
    }
  }

  const failedSteps = Object.values(status.steps).filter(s => !s.ok)
  const successSteps = Object.values(status.steps).filter(s => s.ok)

  callbacks.log('')
  callbacks.log(text(
    `${sourceLabel} 后处理汇总`,
    `${sourceLabel} post-processing summary`,
  ))
  const stepName = (key: string) => postProcessStepName(uiLocale, key, status.steps[key])
  for (const [key, r] of Object.entries(status.steps)) {
    const reason = r.ok ? '' : ` — ${finalizationStepErrorMessage(interfaceLocale, r.error, text)}`
    callbacks.log(text(
      `  ${r.ok ? '成功' : '失败'}：${stepName(key)}${reason}`,
      `  ${r.ok ? 'Succeeded' : 'Failed'}: ${stepName(key)}${reason}`,
    ))
  }
  callbacks.log(text(
    `${successSteps.length}/${Object.keys(status.steps).length} 成功`,
    `${successSteps.length}/${Object.keys(status.steps).length} succeeded`,
  ))

  if (failedSteps.length > 0) {
    const failedLabels = Object.keys(status.steps).filter(key => !status.steps[key].ok).map(stepName).join(uiLocale === 'en-US' ? ', ' : '、')
    callbacks.log(text(
      `以下后处理步骤失败：${failedLabels}`,
      `The following post-processing steps failed: ${failedLabels}`,
    ))
    if (failedSteps.some(s => s.critical)) {
      callbacks.log(text(
        '存在关键步骤失败，后续流程可能被阻断。请在对应页面使用「重试」功能修复',
        'A critical step failed and may block later work. Use Retry on the corresponding page to repair it.',
      ))
    }
  }

  return status
}
