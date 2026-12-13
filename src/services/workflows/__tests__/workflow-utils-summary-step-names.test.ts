import { afterEach, expect, it, vi } from 'vitest'

import { shown } from '../../../i18n/__tests__/shown-locale'
import type { WorkflowContext } from '../../../stores/workflow-store'
import { getFailedStepLabels, runPostProcessPipeline } from '../workflow-utils'

const projectSession = { projectId: 'project-1', leaseId: 'lease-1', projectPath: 'C:/novel' } as const

const storedRow = (stepKey: string, label: string, ok: boolean) => ({
  stepKey, label, ok, critical: false, completedAt: ok ? '2026-12-01T00:00:00.000Z' : '', errorMsg: '', lastAttemptAt: '', attemptCount: 1,
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('中文运行修复英文界面时落库的后处理：汇总日志里的步骤名按本次运行的语言写', async () => {
  let charactersOk = false
  const invoke = vi.fn(async (channel: string) => {
    switch (channel) {
      case 'db:post-process-get-latest-run':
        return { id: 'run-1', triggerSourceType: 'chapter', triggerSourceId: '2', sourceLabel: 'Chapter 2', allCriticalPassed: false, createdAt: '', updatedAt: '' }
      case 'db:post-process-get-steps':
        return [storedRow('kb_import', 'Import into knowledge base', true), storedRow('character_cards', 'Update character state', charactersOk)]
      case 'db:post-process-mark-step-ok':
        charactersOk = true
        return { success: true }
      default:
        throw new Error(`Unexpected IPC channel: ${channel}`)
    }
  })
  vi.stubGlobal('window', { aiNovelAPI: { invoke, on: vi.fn(), once: vi.fn(), send: vi.fn() } })
  const context: WorkflowContext = {
    runId: 'repair-zh', projectPath: projectSession.projectPath, projectSession, writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: {}, cancelled: false,
  }
  const log = vi.fn()

  await runPostProcessPipeline('C:/novel', 'chapter_2_finalize', '第 2 章', [
    { key: 'kb_import', label: '导入知识库', critical: false, executor: async () => {} },
    { key: 'character_cards', label: '角色状态更新', critical: false, executor: async () => {} },
  ], { log, setProgress: vi.fn(), appendText: vi.fn() }, { retryCount: 0, onlyFailed: true, cancellation: context, projectSession })

  const lines = log.mock.calls.map(([line]) => String(line))
  expect(lines).toContain('  成功：导入知识库')
  expect(lines).toContain('  成功：角色状态更新')
  expect(lines.join('\n')).not.toMatch(/Import into knowledge base|Update character state/)
})

it('失败步骤清单按当前界面语言取名，库里已退役的键显示存下的原文', () => {
  const status = { scope: 'chapter_2_finalize', sourceLabel: '第 2 章', createdAt: '', updatedAt: '', allCriticalPassed: false, steps: {
    chapter_notes: { storedLabel: '章节剧情要点', critical: false, ok: false, lastAttemptAt: '', attemptCount: 1 },
    style_analysis: { storedLabel: '文风分析', critical: false, ok: false, lastAttemptAt: '', attemptCount: 1 },
    kb_import: { storedLabel: '导入知识库', critical: true, ok: true, lastAttemptAt: '', attemptCount: 1 },
  } }
  expect(getFailedStepLabels(status, 'en-US')).toEqual(['Chapter plot notes', '文风分析'])
  expect(getFailedStepLabels(status, 'ja-JP')).toEqual(['章のプロット要点', '文风分析'])
})
