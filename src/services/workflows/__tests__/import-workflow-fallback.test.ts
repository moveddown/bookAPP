import { afterEach, expect, it, vi } from 'vitest'
import { shown } from '../../../i18n/__tests__/shown-locale'
import type { ImportRunSnapshot } from '../../../shared/import-run'
import { useProjectStore } from '../../../stores/project-store'
import { createImportWorkflow } from '../import-workflow'

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
})

it.each([
  ['db:import-run-start-resume', '无法开始或继续这次导入：出了意外问题，暂时说不清原因。请再试一次。'],
  ['kb:import-reference-text', '第 1 章参照文本未能写入知识库：出了意外问题，暂时说不清原因。请再试一次。'],
])('%s 只返回通用码时显示当前步骤的说明', async (failedChannel, expected) => {
  const projectPath = 'C:/novel'
  const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }
  const run: ImportRunSnapshot = {
    id: 'import-1', purpose: 'reference', rootRunId: 'import-1', effectNamespace: 'import:reference:import-1',
    sourceDisplay: [], locale: 'zh-CN', stage: 'knowledge', status: 'running', completedBatches: {},
    resumable: true, cancelRequested: false, totalChapters: 1, totalContentSize: 2, manifestChapterCount: 1,
    manifestContentSize: 2, manifestWordCount: 2, completedChapters: 0, createdAt: '', updatedAt: '',
  }
  const execution = { owner: 'owner', epoch: 1, expiresAt: Number.MAX_SAFE_INTEGER }
  vi.stubGlobal('window', { aiNovelAPI: { invoke: async (channel: string) => {
    if (channel === failedChannel) return { success: false, failure: { code: 'IPC_HANDLER_FAILED' } }
    switch (channel) {
      case 'db:import-run-get': return run
      case 'db:import-run-start-resume': return { success: true, start: { run, execution } }
      case 'db:import-run-renew-execution': return { success: true, execution }
      case 'db:import-run-list-chapters': return [{ number: 1, title: '开篇', content: '正文', contentFingerprint: 'c'.repeat(64), contentSize: 2 }]
      case 'db:import-run-fail': return { success: true, run: { ...run, status: 'failed' } }
      default: throw new Error(channel)
    }
  } } })
  useProjectStore.setState({ currentProject: { id: 'novel', path: projectPath, sessionLease: 'lease' } as never })
  const workflow = createImportWorkflow({ projectPath, projectSession, run, executionOwner: execution.owner })
  const step = workflow.steps[0]

  await expect(step.executor({ ...step, id: 'knowledge', status: 'running', logs: [] }, {
    runId: run.id, projectPath, projectSession, writingLanguage: 'zh-CN', uiLocale: 'zh-CN',
    interfaceLocale: shown('zh-CN'), data: {}, cancelled: false,
  }, { log: vi.fn(), appendText: vi.fn(), setProgress: vi.fn() })).rejects.toThrow(expect.objectContaining({ message: expected }))
})
