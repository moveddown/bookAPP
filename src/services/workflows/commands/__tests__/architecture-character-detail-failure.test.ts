import { afterEach, expect, it, vi } from 'vitest'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import type { NovelConfig } from '../../../../shared/ipc-channels'
import { useProjectStore } from '../../../../stores/project-store'
import { GenerateCharactersCommand } from '../architecture.command'
import { proposalRuntimeFixture } from './character-proposal-runtime.fixture'
import { fakeRuntimeDependencies } from './workflow-generation-runtime.fixture'

afterEach(() => {
  vi.unstubAllGlobals()
  useProjectStore.setState({ currentProject: null })
})

it('角色详情格式无效时，说明已有角色未变动，并指出格式错误', async () => {
  const projectPath = 'C:/novel'
  const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }
  const novelConfig = { genre: '玄幻', totalChapters: 10, wordsPerChapter: 3000 } as NovelConfig
  useProjectStore.setState({ currentProject: { id: 'novel', path: projectPath, sessionLease: 'lease', novelConfig } as never })
  vi.stubGlobal('window', { aiNovelAPI: { invoke: async (channel: string) => {
    switch (channel) {
      case 'prompt:load-global': return { templates: [], diagnostics: [] }
      case 'fs:check-exists': return false
      case 'db:project-core-get': return { premise: '主角要在城门关闭前找到失踪的同伴。'.repeat(4) }
      default: throw new Error(channel)
    }
  } } })
  const slots = ['林舟', '苏绾', '顾岩'].map((name, i) => ({
    slotId: `slot-${i + 1}`, name, role: i === 0 ? 'protagonist' : 'supporting', relations: [], narrativeDuty: '寻找同伴',
  }))
  const runtime = fakeRuntimeDependencies(async request => ({
    finishReason: 'stop',
    content: request.purpose === 'character-architecture-manifest' ? JSON.stringify({ slots })
      : JSON.stringify({ entries: [{ slotId: 'slot-1', name: '林舟', role: 'protagonist', relationships: [] }] }),
  }))
  const command = new GenerateCharactersCommand({ expectedProjectPath: projectPath, novelConfig }, proposalRuntimeFixture(runtime))
  await expect(command.execute({
    step: {}, callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() },
    context: { runId: 'characters', projectPath, projectSession, writingLanguage: 'zh-CN',
      uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: {}, cancelled: false },
  })).rejects.toThrow(/^已有角色没有变动，角色详情没有生成出来：模型返回的内容格式不对$/u)
})
