import { afterEach, expect, it, vi } from 'vitest'
import { runFailure } from '../../components/run/run-failure'
import { shown } from '../../i18n/__tests__/shown-locale'
import { failureText } from '../../i18n/app-errors'
import { PromptBudgetExceededError } from '../../services/generation/generation-harness'
import { formatPromptBudgetFailure } from '../../services/generation/prompt-budget-failure'
import { useProjectStore } from '../project-store'
import { useWorkflowStore } from '../workflow-store'

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
  useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
})

it('预算不足时，运行记录说明请求未发出，失败面板仍显示完整预算报告', async () => {
  const projectPath = 'C:/novel'
  const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }
  useProjectStore.setState({ currentProject: { id: 'novel', path: projectPath, sessionLease: 'lease', novelConfig: {} } as never })
  vi.stubGlobal('window', { aiNovelAPI: { invoke: async (channel: string) => {
    if (channel === 'skills:list-user') return []
    if (channel === 'fs:check-exists') return false
    throw new Error(channel)
  }, on: vi.fn(() => () => {}) } })
  const error = new PromptBudgetExceededError({
    totalUtf8Bytes: 13000, limitUtf8Bytes: 12000, reservedOutputTokens: 4096,
    sections: [{ sectionName: 'global-guidance', utf8Bytes: 13000 }],
    modelId: 'writer', errorCode: 'PROMPT_BUDGET_EXHAUSTED',
  })
  await useWorkflowStore.getState().startWorkflow({
    type: 'architecture_generation', title: '生成角色', projectPath, projectSession, uiLocale: 'zh-CN',
    steps: [{ name: { key: 'chapter.draft' }, executor: async () => { throw error } }],
  })
  const run = useWorkflowStore.getState().history[0]!
  const locale = shown('zh-CN')
  const { presentation } = runFailure(run, locale)
  expect(presentation.heading).toBe('提示词预算不足')
  expect(presentation.reason).toBe(formatPromptBudgetFailure(error.report, 'zh-CN'))
  expect(failureText(locale, run.failure)).toBe('提示词超出长度上限，请求没有发出。请缩短设定、步骤指导或生成范围后重试。')
})
