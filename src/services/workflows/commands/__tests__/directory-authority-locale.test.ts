import { afterEach, expect, it, vi } from 'vitest'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { GenerateDirectoryCommand } from '../directory.command'

afterEach(() => vi.unstubAllGlobals())

it('英文书配中文界面时，蓝图命令用中文说明重复定稿', async () => {
  const projectPath = 'C:/novel'
  const projectSession = { projectPath, projectId: 'novel', leaseId: 'lease' }
  vi.stubGlobal('window', { aiNovelAPI: { invoke: vi.fn().mockResolvedValue({
    status: 'invalid', duplicateChapterNumbers: [2],
  }) } })
  const command = new GenerateDirectoryCommand({ mode: 'full' }, {
    expectedProjectPath: projectPath, novelConfig: { totalChapters: 3 },
  })

  await expect(command.execute({
    step: {}, callbacks: { log: vi.fn(), appendText: vi.fn(), setProgress: vi.fn() },
    context: { runId: 'directory', projectPath, projectSession, writingLanguage: 'en-US',
      uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'), data: {}, cancelled: false },
  })).rejects.toThrow(/^权威定稿的第 2 章存在重复记录。请先修复或移除冲突定稿，再继续创作。$/u)
})
