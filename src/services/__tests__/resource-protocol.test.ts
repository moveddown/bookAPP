import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseResourceUri, formatResourceUri, resourceWriteAllowed } from '../../shared/project-paths'
import { readResourceContent, writeCoreContent } from '../resource-protocol'
import { ipc } from '../ipc-client'
import { useEditorStore } from '../../stores/editor-store'

vi.mock('../ipc-client', () => ({ ipc: { invokeWithProjectSession: vi.fn() } }))
const session = { projectId: '合成项目', leaseId: '本次租约', projectPath: 'C:/合成小说' }
beforeEach(() => { vi.mocked(ipc.invokeWithProjectSession).mockReset(); useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} }) })
describe('资源地址与正文读取', () => {
  it('拒绝旧草稿地址', () => {
    const uri = 'vela://draft/1'
    expect(resourceWriteAllowed(uri)).toBe(false)
    expect(parseResourceUri(uri)).toBeNull()
  })
  it.each([
    'core/premise', 'core/worldbuilding', 'core/characters', 'core/synopsis',
    'draft/1', 'manuscript/2', 'revision/3', 'review/4',
    'draft/ch3', 'draft/ch3/v2', 'draft/ch3/v2/review0', 'recovery/abc_1',
  ])('解析再格式化保留地址 %s', suffix => {
    const uri = `ai-novel://${suffix}`
    expect(formatResourceUri(parseResourceUri(uri)!)).toBe(uri)
  })
  it.each(['draft/1junk', 'draft/0', 'draft/-1', 'draft/1/../../core/premise', 'draft/9007199254740992', 'core/constructor', 'core/__proto__', 'draft/1?x=2', 'draft/%31', 'draft/1#x', 'draft/ch1/v0', 'recovery/../secret'])('拒绝越权或不完整地址%s', suffix => {
    expect(parseResourceUri(`ai-novel://${suffix}`)).toBeNull()
    expect(resourceWriteAllowed(`ai-novel://${suffix}`)).toBe(false)
  })
  it('formatter禁止非法ID；五资源类型权限不混成文件写', () => {
    expect(() => formatResourceUri({ kind: 'draft', id: NaN })).toThrow()
    expect(resourceWriteAllowed('ai-novel://draft/1')).toBe(true)
    expect(resourceWriteAllowed('ai-novel://core/premise')).toBe(true)
    for (const suffix of ['manuscript/1', 'revision/1', 'review/1', 'core/characters']) expect(resourceWriteAllowed(`ai-novel://${suffix}`)).toBe(false)
    expect(parseResourceUri('C:/小说/正文.md')).toBeNull()
  })
  it.each([['draft', 'db:draft-get-full'], ['manuscript', 'db:draft-get-full'], ['revision', 'db:revision-get-full'], ['review', 'db:review-get-full']] as const)('%s只走指定DB领域读取', async (kind, channel) => {
    vi.mocked(ipc.invokeWithProjectSession).mockResolvedValueOnce({ content: '中文原文' } as never)
    await expect(readResourceContent(`ai-novel://${kind}/1`, session)).resolves.toBe('中文原文')
    expect(ipc.invokeWithProjectSession).toHaveBeenCalledExactlyOnceWith(session, channel, 1, session.projectPath)
  })
  it('非法与只读资源在IPC前拒绝写入，规范core只改允许字段', async () => {
    for (const uri of ['ai-novel://core/characters', 'ai-novel://core/constructor']) expect(await writeCoreContent(uri, '草稿', session)).toBe(false)
    expect(ipc.invokeWithProjectSession).not.toHaveBeenCalled()
    await expect(readResourceContent('ai-novel://draft/1garbage', session)).rejects.toThrow('INVALID_RESOURCE_URI')
    vi.mocked(ipc.invokeWithProjectSession).mockResolvedValueOnce({ success: true } as never)
    expect(await writeCoreContent('ai-novel://core/premise', '作者文字', session)).toBe(true)
    expect(ipc.invokeWithProjectSession).toHaveBeenCalledWith(session, 'db:project-core-update', { premise: '作者文字' }, session.projectPath)
  })
  it('同一草稿复开，dirty正文/基准/代次不丢；项目不串', () => {
    useEditorStore.setState({ tabs: [{ id: '旧tab', name: '旧章', type: 'chapter', projectKey: session.projectPath, filePath: 'ai-novel://draft/1', content: '尚未保存的中文', savedContent: '旧正文', dirty: true, contentRevision: 9 }], activeTabId: '旧tab' })
    useEditorStore.getState().openFile({ id: '新tab', name: '新章', type: 'chapter', projectKey: session.projectPath, filePath: 'ai-novel://draft/1', content: '磁盘正文' })
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ filePath: 'ai-novel://draft/1', content: '尚未保存的中文', savedContent: '旧正文', dirty: true, contentRevision: 9 })
    useEditorStore.getState().openFile({ id: '别项目', name: '别章', type: 'chapter', projectKey: 'C:/另一小说', filePath: 'ai-novel://draft/1', content: '别项目正文' })
    expect(useEditorStore.getState().tabs).toHaveLength(2)
    expect(useEditorStore.getState().tabs[1]?.filePath).toBe('ai-novel://draft/1')
  })
})

it('原来能看到的具体说明逐字保留：读不到资源时作者仍看到这一句', async () => {
  const { caughtFailure, failureText } = await import('../../i18n/app-errors')
  const { note } = await import('../../shared/failure')
  const { shown } = await import('../../i18n/__tests__/shown-locale')
  vi.mocked(ipc.invokeWithProjectSession).mockResolvedValueOnce(null as never)
  const error = await readResourceContent('ai-novel://draft/1', session).then(() => undefined, (caught: unknown) => caught)
  expect(failureText(shown('en-US'), caughtFailure(error), { fallback: note('兜底', 'Fallback.', '予備の説明です。') })).toBe('This item does not exist or could not be read.')
})
