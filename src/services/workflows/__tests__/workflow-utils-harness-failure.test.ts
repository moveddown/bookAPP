import { afterEach, expect, it, vi } from 'vitest'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { GenerationHarnessError } from '../../generation/generation-harness'
import { runPostProcessPipeline } from '../workflow-utils'

afterEach(() => vi.unstubAllGlobals())

it('定稿后处理用尽生成额度时，保留步骤名和已登记的停止原因', async () => {
  const projectPath = 'C:/novel'
  const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }
  vi.stubGlobal('window', { aiNovelAPI: { invoke: async (channel: string) => {
    switch (channel) {
      case 'db:post-process-get-latest-run': return null
      case 'db:post-process-create-run': return { success: true, id: 'run' }
      case 'db:post-process-get-steps': return []
      case 'db:post-process-mark-step-failed': return { success: true }
      default: throw new Error(channel)
    }
  } } })

  await expect(runPostProcessPipeline(projectPath, 'chapter_2_finalize', '第 2 章定稿', [{
    key: 'chapter_notes', label: '章节笔记', critical: true,
    executor: async () => { throw new GenerationHarnessError('ATTEMPT_BUDGET_EXHAUSTED', '生成次数已用完') },
  }], { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }, {
    projectSession, retryCount: 0, stopOnFailure: true,
    cancellation: { runId: 'finalize', projectPath, projectSession, writingLanguage: 'zh-CN',
      uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: {}, cancelled: false },
  })).rejects.toThrow(/^后处理步骤失败：章节笔记 — 这项生成已停止、暂停或用完了额度，不能再向模型发请求。需要时请重新生成。$/u)
})
