import { expect, it, vi } from 'vitest'
import type { DraftMeta } from '../../../electron/repositories/draft-repository'
import { readResourceContent } from '../../services/resource-protocol'
import { getActiveProjectSessionContext, setActiveProjectSessionContext } from '../../shared/project-session-context'
import { useEditorStore } from '../editor-store'
import { openDraftTab } from '../open-draft-tab'

vi.mock('../../services/resource-protocol', () => ({ readResourceContent: vi.fn() }))

it('用草稿 id 生成同一个资源地址读取正文和打开标签', async () => {
  const session = { projectId: 'book', leaseId: 'lease', projectPath: 'C:/书' }
  const draft: DraftMeta = {
    id: 11, chapterNumber: 3, version: 2, status: 'draft', source: 'write', contentId: 11, wordCount: 2,
    sourceDependencies: [], dependenciesStale: false, finalizationId: null,
    createdAt: '2026-12-01', updatedAt: '2026-12-01',
  }
  const previousSession = getActiveProjectSessionContext()
  const openFile = vi.spyOn(useEditorStore.getState(), 'openFile').mockImplementation(() => {})
  setActiveProjectSessionContext(session)
  vi.mocked(readResourceContent).mockResolvedValue('正文')
  try {
    await openDraftTab(draft, '第 3 章', session)

    expect(readResourceContent).toHaveBeenCalledWith('ai-novel://draft/11', session)
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({
      id: 'ai-novel://draft/11', filePath: 'ai-novel://draft/11', content: '正文',
    }))
  } finally {
    setActiveProjectSessionContext(previousSession)
    openFile.mockRestore()
  }
})
