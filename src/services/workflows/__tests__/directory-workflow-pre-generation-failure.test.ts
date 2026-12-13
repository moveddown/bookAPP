import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { authorError } from '../../../i18n/app-errors'
import { useProjectStore } from '../../../stores/project-store'
import type { WorkflowContext } from '../../../stores/workflow-store'
import * as prompts from '../../prompt-templates'
import { GenerateDirectoryCommand } from '../commands/directory.command'
import { createDirectoryWorkflow } from '../directory-workflow'

const projectPath = 'C:/novel'
const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }

beforeEach(() => {
  useProjectStore.setState({ currentProject: {
    id: 'novel', path: projectPath, sessionLease: 'lease', novelConfig: { totalChapters: 1 },
  } as never })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
})

function generate() {
  const workflow = createDirectoryWorkflow({ mode: 'full' }, projectPath, projectSession, 'zh-CN')
  const step = workflow.steps[1]
  const context: WorkflowContext = { runId: 'directory', projectPath, projectSession, writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: { architecture: '故事前提' }, cancelled: false }
  return step.executor({ ...step, id: 'generate', status: 'running', logs: [] }, context,
    { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() })
}

it('生成开始前缺少章节蓝图模板，说明原有蓝图未改动和去哪里恢复', async () => {
  vi.stubGlobal('window', { aiNovelAPI: { invoke: vi.fn().mockResolvedValue({
    status: 'empty', gaps: [], nextChapterNumber: 1,
  }) } })
  vi.spyOn(prompts, 'resolvePromptTemplate').mockResolvedValue(undefined)
  await expect(generate()).rejects.toThrow(/^原有蓝图未改动。找不到章节蓝图的提示词，请到设置的「提示词模板」里恢复默认后重试。$/u)
})

it('生成开始后失败且没有恢复稿，说明原有蓝图未改动', async () => {
  vi.stubGlobal('window', { aiNovelAPI: { invoke: vi.fn().mockResolvedValue(null) } })
  vi.spyOn(GenerateDirectoryCommand.prototype, 'execute').mockImplementation(async ({ context }) => {
    context.mainGenerationRunHandle = { projectId: 'novel', epoch: 'lease', rootActionId: 'root', runId: 'generation' }
    throw authorError(context.interfaceLocale, { code: 'GENERATION_STORAGE_FAILED' })
  })
  await expect(generate()).rejects.toThrow(/^原有蓝图未改动。蓝图生成失败，请点「AI 生成蓝图」重试。$/u)
})
