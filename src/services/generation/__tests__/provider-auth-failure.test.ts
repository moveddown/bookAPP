import { fixtureArtifact } from '../../../../test/helpers/generation-outcome'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainOwnedGenerationRuntime, type MainGenerationRunHandle, type MainGenerationRunView, type MainGenerationTransport } from '../generation-runtime'
import type { GenerationOutcome, GenerationTask } from '../generation-harness'
import { knownAppErrorMessage, reasonOf } from '../../../i18n/app-errors'
import { runFailure } from '../../../components/run/run-failure'
import type { WorkflowRun } from '../../../stores/workflow-store'
import { createStructuredBatchExecutor } from '../../workflows/structured-batch-executor'
import { runFinalizationGeneration } from '../../finalization-generation'
import { describeFinalizationStepError, planFinalizationRetry } from '../../../shared/finalization-step-error'
import { classifyGenerationFailure, terminalProviderFailureText } from '../prompt-budget-failure'
import { presentWorkflowFailure } from '../../../components/panels/ai-output-failure-presentation'
import { withRetry } from '../../workflows/workflow-utils'
import { shown } from '../../../i18n/__tests__/shown-locale'

const CODE = 'GENERATION_PROVIDER_AUTH_FAILED'
const handle: MainGenerationRunHandle = { projectId: '项目', epoch: '会话', rootActionId: '动作', runId: '运行' }
const task: GenerationTask = { purpose: 'chapter-draft', output: 'visible-text', messages: [{ role: 'user', content: '写第 9 章' }] }
const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
const project = { projectId: '项目', leaseId: '会话', projectPath: 'C:/projects/旧港' }

const failedOutcome = (failureCode?: string) => ({ status: 'incomplete', content: '', finishReason: 'error', receipt: {
  visibleArtifact: fixtureArtifact(1, ''),
  model: { id: '模型', configurationRevision: 'a'.repeat(64), endpointFingerprint: 'b'.repeat(64) },
  capabilities: { contextWindowTokens: null, maxOutputTokens: 2000, reasoning: null, structuredOutput: null, usage: null, source: { contextWindowTokens: 'unknown', maxOutputTokens: 'legacy-profile', featureFlags: 'unknown' } },
  budget: { attempt: 1, maxAttempts: 32, requestedOutputTokens: 2000, cumulativeRequestedOutputTokens: 2000, maxRequestedOutputTokens: 10000, maxRequestedOutputTokensPerAttempt: 2000, deadlineAt: 50000 },
  finishReason: 'error', ...(failureCode ? { failureCode } : {}),
} }) as GenerationOutcome

function transport(failureCode?: string): MainGenerationTransport {
  return { read: vi.fn(async () => structuredClone(view)),
    execute: vi.fn(async () => ({ outcome: failedOutcome(failureCode), run: structuredClone(view) })),
    cancel: vi.fn(async () => ({ ...structuredClone(view), status: 'cancelled' as const })), subscribe: vi.fn(() => () => {}) }
}

async function complete(failureCode?: string) {
  const runtime = await createMainOwnedGenerationRuntime({ runHandle: handle }, transport(failureCode))
  try { return await runtime.execute(({ session }) => session.complete(task, { invocationNonce: 'call' })) } finally { await runtime.close() }
}

const failedDraft = (error: string): WorkflowRun => {
  const failure = reasonOf(new Error(error))
  return { id: '运行', title: '第 9 章 · 写稿', type: 'chapter_creation', status: 'failed',
    uiLocale: 'zh-CN', writingLanguage: 'zh-CN', projectPath: 'C:/projects/旧港', projectSession: null, chapterWordsTarget: 4000,
    currentStepIndex: 0, createdAt: '2026-12-10T00:00:00.000Z', ...(failure ? { failure } : {}),
    steps: [{ id: 'draft', name: { key: 'chapter.draft' }, status: 'failed', logs: [], ...(failure ? { failure } : {}), result: '' }] }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('#1197 模型服务拒绝 API Key', () => {
  it('运行时以密钥被拒的码失败，不当作普通未完成', async () => {
    const error = await complete(CODE).catch((reason: unknown) => reason) as { code?: string; receipt?: { failureCode?: string } }
    expect(error.code).toBe(CODE)
    expect(error.receipt?.failureCode).toBe(CODE)
  })

  it.each([
    ['zh-CN', ['拒绝了 API Key', '账户余额不足', '「设置」', '「AI 模型」']],
    ['en-US', ['rejected the API key', 'account balance', 'Settings > AI models']],
    ['ja-JP', ['API Key を拒否', '残高不足', '「AIモデル」']],
  ] as const)('%s 文案说明是密钥问题并指向设置，不再说没有返回完整结果', (locale, phrases) => {
    const message = knownAppErrorMessage(shown(locale), new Error(CODE))!
    for (const phrase of phrases) expect(message).toContain(phrase)
    expect(message).toBe(knownAppErrorMessage(shown(locale), new Error(`Error invoking remote method 'generation:execute': Error: ${CODE}`)))
    expect(message).not.toBe(knownAppErrorMessage(shown(locale), new Error('GENERATION_PROVIDER_FAILED')))
  })

  it('写稿卡片显示密钥说明', () => {
    const { presentation } = runFailure(failedDraft(`Error invoking remote method 'generation:execute': Error: ${CODE}`), shown('zh-CN'))
    expect(presentation.reason).toContain('拒绝了 API Key')
    expect(presentation.reason).not.toContain('没有返回完整结果')
  })

  it('审稿卡片显示密钥说明，不被 HTTP 401 诊断覆盖', () => {
    const presentation = presentWorkflowFailure(undefined, `Error invoking remote method 'generation:execute': Error: ${CODE}`, shown('zh-CN'), false, undefined,
      { operation: 'review-chapter', diagnostics: { startedAt: 1, elapsedMs: 20, httpStatus: 401, phase: 'response', endReason: 'failed', errorCode: 'HTTP_ERROR', visibleEvents: 0, reasoningEvents: 0, firstResponseMs: 20, lastResponseMs: 20, lastOutputMs: null } })
    expect(presentation.reason).toContain('拒绝了 API Key')
    expect(presentation.reason).not.toContain('HTTP 401')
  })

  it('剧情线等直接显示服务商拒绝说明的入口也认得密钥被拒', () => {
    expect(terminalProviderFailureText(new Error(CODE), shown('zh-CN'))).toContain('拒绝了 API Key')
    expect(terminalProviderFailureText(new Error('GENERATION_PROVIDER_FAILED'), shown('zh-CN'))).toBeUndefined()
    expect(classifyGenerationFailure(CODE, 'error')).toBe('provider-auth')
  })

  it('蓝图等结构化批次以密钥被拒失败，归为鉴权原因，只发一次', async () => {
    const runtime = await createMainOwnedGenerationRuntime({ runHandle: handle }, transport(CODE))
    const result = await runtime.execute(({ session }) => createStructuredBatchExecutor<number, { chapterNumber: number }>({ writingLanguage: 'zh-CN',
      session: { complete: (input, options) => session.complete(input, { ...options, invocationNonce: 'call' }) },
      contract: { buildTask: ({ items }) => ({ purpose: 'chapter-blueprints', output: 'structured-data', messages: [{ role: 'user', content: JSON.stringify(items) }] }),
        inputKey: item => item, outputKey: item => item.chapterNumber, decode: content => JSON.parse(content), validateItem: () => undefined },
    }).execute({ items: [1], limits: { maxBatchItems: 10 } }))
    await runtime.close()
    expect(result).toMatchObject({ ok: false, failure: { reason: 'authentication', failure: { code: CODE } }, receipt: { calls: 1 } })
  })

  it('定稿后处理以密钥被拒失败，说明去设置改密钥，并保留手动重试', async () => {
    const source = { finalizationId: '定稿', draftId: 1, chapterNumber: 1, contentHash: 'a'.repeat(64) }
    const slot = { source, stepKey: 'chapter_notes' as const }
    const stored = { view: { handle, artifacts: [], status: 'running', ledger: { physicalRequests: 0 } }, attemptCount: 0, modelId: '模型', context: { slot }, sourceStatus: 'current' }
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'finalization-generation:read') return null
      if (channel === 'finalization-generation:begin') return stored
      if (channel === 'finalization-generation:execute') return { run: stored.view, outcome: failedOutcome(CODE) }
      throw new Error(channel)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke, on: () => () => {} } })
    await expect(runFinalizationGeneration({ session: project, slot, modelId: () => '模型', cancelled: () => false })).rejects.toThrow(CODE)
    expect(describeFinalizationStepError(CODE, zh => zh)).toContain('拒绝了 API Key')
    expect(describeFinalizationStepError(CODE, zh => zh)).toContain('账户余额不足')
    expect(describeFinalizationStepError(CODE, zh => zh)).toContain('再点「重试」')
    expect([...planFinalizationRetry({ chapter_notes: { ok: false, error: CODE } }).rows.keys()]).toEqual(['chapter_notes'])
  })

  it('定稿后处理遇到密钥被拒不自动重试；其他失败仍自动重试', async () => {
    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
    const rejected = vi.fn(async () => { throw new Error(CODE) })
    await expect(withRetry(rejected, 2, '章节要点', callbacks, undefined, shown('zh-CN'))).resolves.toMatchObject({ ok: false, error: CODE, attempts: 1 })
    expect(rejected).toHaveBeenCalledTimes(1)
    const flaky = vi.fn(async () => { throw new Error('GENERATION_PROVIDER_FAILED') })
    await expect(withRetry(flaky, 2, '章节要点', callbacks, undefined, shown('zh-CN'))).resolves.toMatchObject({ ok: false, attempts: 3 })
    expect(flaky).toHaveBeenCalledTimes(3)
  })
})
