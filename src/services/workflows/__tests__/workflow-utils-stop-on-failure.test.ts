import { afterEach, describe, expect, it, vi } from 'vitest'

import type { WorkflowContext } from '../../../stores/workflow-store'
import { runPostProcessPipeline } from '../workflow-utils'
import { POST_PROCESS_INTERRUPTED } from '../../../shared/finalization-step-error'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { authorError, failureText } from '../../../i18n/app-errors'

const projectSession = {
  projectId: 'project-1',
  leaseId: 'lease-1',
  projectPath: 'C:/novel',
} as const

function englishContext(): WorkflowContext {
  return {
    runId: 'post-process-en',
    projectPath: projectSession.projectPath,
    projectSession,
    writingLanguage: 'zh-CN',
    uiLocale: 'en-US', interfaceLocale: shown('en-US'),
    data: {},
    cancelled: false,
  }
}

function stubIpcInvoke() {
  const invoke = vi.fn(async (channel: string) => {
    switch (channel) {
      case 'db:post-process-get-latest-run':
        return invoke.mock.calls.filter(([name]) => name === channel).length === 1 ? null : { id: 'run-1' }
      case 'db:post-process-create-run':
        return { success: true, id: 'run-1' }
      case 'db:post-process-get-steps':
        return []
      case 'db:post-process-mark-step-failed':
        return { success: true }
      default:
        throw new Error(`Unexpected IPC channel: ${channel}`)
    }
  })
  vi.stubGlobal('window', {
    aiNovelAPI: {
      invoke,
      on: vi.fn(),
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(),
    },
  })
  return invoke
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('runPostProcessPipeline stopOnFailure', () => {
  const stopReason = async (thrown: unknown) => {
    stubIpcInvoke()
    const stopped = await runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
      { key: 'first', label: 'First step', critical: true, executor: async () => { throw thrown } },
    ], { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    { retryCount: 0, stopOnFailure: true, cancellation: englishContext(), projectSession }).then(() => undefined, (error: unknown) => error)
    return stopped instanceof Error ? stopped.message : String(stopped)
  }

  it('渲染端余下的显示点不把原文交给作者：后处理步骤停下的原因', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const raw = "Unexpected token 'x', \"xx\" is not valid JSON"
    const message = await stopReason(new SyntaxError(raw))
    expect(message).toBe('Post-processing step failed: First step — Something unexpected went wrong. Try again.')
    expect(message).not.toContain(raw)
  })

  it('原来能看到的具体说明逐字保留：后处理步骤停下的原因', async () => {
    expect(await stopReason(authorError(shown('en-US'), { code: 'PROJECT_NOT_OPEN' })))
      .toBe('Post-processing step failed: First step — ' + failureText(shown('en-US'), { code: 'PROJECT_NOT_OPEN' }))
    expect(await stopReason(new Error('FINALIZATION_GENERATION_INCOMPLETE')))
      .toBe('Post-processing step failed: First step — The model did not return a complete result (the connection dropped or the output was cut off). Select Retry to generate this step again.')
  })

  it('persists the failed step and stops before any later post-processing step runs', async () => {
    const invoke = stubIpcInvoke()
    const secondStep = vi.fn(async () => undefined)
    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }

    await expect(runPostProcessPipeline(
      'C:/novel',
      'chapter_2_finalize',
      'Chapter 2 finalization',
      [
        { key: 'first', label: 'First step', critical: true, executor: async () => { throw new Error('provider timeout') } },
        { key: 'second', label: 'Second step', critical: false, executor: secondStep },
      ],
      callbacks,
      { retryCount: 1, stopOnFailure: true, cancellation: englishContext(), projectSession },
    )).rejects.toThrow('Post-processing step failed: First step — Something unexpected went wrong. Try again.')

    const logs = vi.mocked(callbacks.log).mock.calls.flat().join('\n')
    expect(logs).toContain('First step failed on attempt 1; retrying')
    expect(logs).not.toMatch(/⚠️|✅|❌|⏭️|💡/u)

    expect(invoke).toHaveBeenCalledWith(
      'db:post-process-mark-step-failed',
      'run-1',
      'first',
      'POST_PROCESS_STEP_FAILED',
      'C:/novel',
      projectSession,
    )
    expect(secondStep).not.toHaveBeenCalled()
  })

  it('records the steps it never reached as interrupted, so they do not look like they are still running', async () => {
    const invoke = stubIpcInvoke()
    const pending = (stepKey: string) => ({ id: 1, runId: 'run-1', stepKey, label: stepKey, critical: false, ok: false, errorMsg: '', attemptCount: 0, completedAt: '', lastAttemptAt: '' })
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'db:post-process-get-latest-run') return null
      if (channel === 'db:post-process-create-run') return { success: true, id: 'run-1' }
      if (channel === 'db:post-process-get-steps') return [pending('second')] as never
      if (channel === 'db:post-process-mark-step-failed') return { success: true }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })

    await expect(runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
      { key: 'first', label: 'First step', critical: true, executor: async () => { throw new Error('provider timeout') } },
      { key: 'second', label: 'Second step', critical: false, executor: vi.fn(async () => undefined) },
    ], { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    { retryCount: 1, stopOnFailure: true, cancellation: englishContext(), projectSession })).rejects.toThrow('Post-processing step failed')

    expect(invoke).toHaveBeenCalledWith('db:post-process-mark-step-failed', 'run-1', 'second', POST_PROCESS_INTERRUPTED, 'C:/novel', projectSession)
  })

  it('keeps every step and the final summary bound to the id returned by create-run', async () => {
    const createdRunId = 'run-created-in-same-second'
    const unrelatedLatestRunId = 'run-unrelated-latest'
    let getStepsCalls = 0
    const invoke = vi.fn(async (channel: string, ..._args: unknown[]) => {
      void _args
      switch (channel) {
        case 'db:post-process-get-latest-run':
          return { id: unrelatedLatestRunId }
        case 'db:post-process-create-run':
          return { success: true, id: createdRunId }
        case 'db:post-process-get-steps':
          getStepsCalls += 1
          return getStepsCalls === 1
            ? [{
                id: 1,
                runId: createdRunId,
                stepKey: 'only',
                label: 'Only step',
                critical: true,
                ok: false,
                errorMsg: '',
                attemptCount: 0,
                completedAt: '',
                lastAttemptAt: '',
              }]
            : [{
                id: 1,
                runId: createdRunId,
                stepKey: 'only',
                label: 'Only step',
                critical: true,
                ok: true,
                errorMsg: '',
                attemptCount: 1,
                completedAt: '2026-07-25T00:00:00.000Z',
                lastAttemptAt: '2026-07-25T00:00:00.000Z',
              }]
        case 'db:post-process-mark-step-ok':
          return { success: true }
        default:
          throw new Error(`Unexpected IPC channel: ${channel}`)
      }
    })
    vi.stubGlobal('window', {
      aiNovelAPI: {
        invoke,
        on: vi.fn(),
        once: vi.fn(),
        send: vi.fn(),
        setZoomLevel: vi.fn(),
        setZoomFactor: vi.fn(),
        getZoomLevel: vi.fn(),
      },
    })

    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
    const status = await runPostProcessPipeline(
      'C:/novel',
      'chapter_2_finalize',
      'Chapter 2 finalization',
      [{ key: 'only', label: 'Only step', critical: true, executor: async () => undefined }],
      callbacks,
      { retryCount: 0, cancellation: englishContext(), projectSession },
    )

    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:post-process-get-latest-run'))
      .toHaveLength(1)
    expect(invoke).toHaveBeenCalledWith(
      'db:post-process-mark-step-ok',
      createdRunId,
      'only',
      'C:/novel',
      projectSession,
    )
    expect(invoke.mock.calls.filter(([channel, runId]) =>
      channel === 'db:post-process-get-steps' && runId === createdRunId
    )).toHaveLength(2)
    expect(invoke.mock.calls.some(([, runId]) => runId === unrelatedLatestRunId)).toBe(false)
    expect(status.allCriticalPassed).toBe(true)
    expect(status.steps.only.ok).toBe(true)
    const logs = vi.mocked(callbacks.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Initializing post-processing run')
    expect(logs).toContain('Chapter 2 finalization post-processing summary')
    expect(logs).toContain('1/1 succeeded')
    expect(logs).not.toMatch(/初始化后处理跑批|后处理汇总|成功|⚠️|✅|❌|⏭️|💡/u)
  })

  it('正文与定稿线的英文说明不含中文原因或裸码', async () => {
    const invoke = stubIpcInvoke()
    const original = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string) => channel === 'db:post-process-create-run'
      ? { success: false, failure: { code: 'POST_PROCESS_WRITE_FAILED' } }
      : original(channel))
    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
    const failure = await runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
      { key: 'first', label: 'First step', critical: true, executor: async () => undefined },
    ], callbacks, { retryCount: 0, cancellation: englishContext(), projectSession }).then(() => undefined, (error: unknown) => error as Error)
    expect(failure?.message).not.toMatch(/\p{Script=Han}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/u)
    expect(failure?.message).toBe('Failed to create the post-processing run. The finalized chapter text is saved. Post-processing progress could not be saved to the project. Try again.')
  })

  it('fails closed before IPC when no frozen project session is supplied', async () => {
    const invoke = stubIpcInvoke()

    await expect(runPostProcessPipeline(
      'C:/novel',
      'chapter_2_finalize',
      '第2章定稿',
      [],
      { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
      { retryCount: 0 },
    )).rejects.toThrow('后处理缺少冻结项目会话')

    expect(invoke).not.toHaveBeenCalled()
  })

  it('#702 stop message explains a post-processing step code instead of showing it', async () => {
    stubIpcInvoke()
    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }

    const failure = runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
      { key: 'chapter_notes', label: 'Chapter notes', critical: false, executor: async () => { throw new Error('FINALIZATION_GENERATION_INCOMPLETE') } },
    ], callbacks, { retryCount: 1, stopOnFailure: true, cancellation: englishContext(), projectSession })

    await expect(failure).rejects.toThrow('Post-processing step failed: Chapter notes — The model did not return a complete result')
    await expect(failure).rejects.not.toThrow(/FINALIZATION_/u)
  })

  it('#702 the automatic retry log neither shows the code nor gives Retry advice that contradicts the retry under way', async () => {
    for (const code of ['FINALIZATION_GENERATION_INCOMPLETE', 'GENERATION_CONTEXT_LENGTH_EXCEEDED']) {
      stubIpcInvoke()
      const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }

      await expect(runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
        { key: 'chapter_notes', label: 'Chapter notes', critical: false, executor: async () => { throw new Error(code) } },
      ], callbacks, { retryCount: 1, stopOnFailure: true, cancellation: englishContext(), projectSession })).rejects.toThrow()

      const logs = vi.mocked(callbacks.log).mock.calls.flat().join('\n')
      expect(logs).toContain('Chapter notes failed on attempt 1; retrying')
      expect(logs).not.toMatch(/[A-Z]+_[A-Z_]+|Select Retry|[Rr]etrying gives the same result/u)
    }
  })

  it('#702 summary log explains each failed step through the same reason as the step row', async () => {
    const failed = { id: 1, runId: 'run-1', stepKey: 'chapter_notes', label: 'Chapter notes', critical: false, ok: false, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE', attemptCount: 1, completedAt: '', lastAttemptAt: '2026-11-21T00:00:00.000Z' }
    const invoke = stubIpcInvoke()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'db:post-process-get-latest-run') return null
      if (channel === 'db:post-process-create-run') return { success: true, id: 'run-1' }
      if (channel === 'db:post-process-get-steps') return [failed] as never
      if (channel === 'db:post-process-mark-step-failed') return { success: true }
      throw new Error(`Unexpected IPC channel: ${channel}`)
    })
    const callbacks = { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }

    await runPostProcessPipeline('C:/novel', 'chapter_2_finalize', 'Chapter 2 finalization', [
      { key: 'chapter_notes', label: 'Chapter notes', critical: false, executor: async () => { throw new Error('FINALIZATION_GENERATION_INCOMPLETE') } },
    ], callbacks, { retryCount: 0, cancellation: englishContext(), projectSession })

    const logs = vi.mocked(callbacks.log).mock.calls.flat().join('\n')
    expect(logs).toContain('Failed: Chapter plot notes — The model did not return a complete result')
    expect(logs).not.toMatch(/FINALIZATION_/u)
  })
})
