import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import type { ProjectData } from '../../shared/ipc-channels'
import {
  registerEditorExitSaveHandler,
  useEditorStore,
} from '../editor-store'
import { translate } from '../../i18n/core'
import { useLocaleStore } from '../locale-store'
import { useProjectStore } from '../project-store'
import { useWorkflowStore } from '../workflow-store'
import { confirmLeaveSettings } from '../../components/settings/unsaved-settings'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  alertError: vi.fn(),
  confirm: vi.fn(async () => true),
  openInkPrompt: vi.fn<(options: { message: string; title?: string; signal?: AbortSignal }) => Promise<boolean>>(async () => true),
  onProjectOpening: vi.fn(),
  onProjectOpened: vi.fn(async (): Promise<{ warnings: string[] } | undefined> => undefined),
  disableProjectBindingsPreservingDrafts: vi.fn(),
  onProjectClosed: vi.fn(async (projectPath: string | null) => {
    const { useEditorStore } = await import('../editor-store')
    if (projectPath) useEditorStore.getState().clearProjectTabs(projectPath)
    else useEditorStore.getState().clearTabs()
  }),
}))

vi.mock('../../services/ipc-client', () => ({
  ipc: {
    invoke: mocks.invoke,
    invokeWithProjectSession: (_context: unknown, channel: string, ...args: unknown[]) => (
      channel === 'fs:check-exists' ? Promise.resolve(false) : mocks.invoke(channel, ...args)
    ),
  },
}))

vi.mock('../../components/settings/unsaved-settings', { spy: true })

vi.mock('../../components/ui/AlertDialog', () => ({
  alertError: mocks.alertError,
}))

vi.mock('../../components/ui/Confirm', () => ({
  confirm: mocks.confirm,
}))

vi.mock('../../components/ui/InkPrompt', async importOriginal => ({
  ...await importOriginal<typeof import('../../components/ui/InkPrompt')>(),
  openInkPrompt: mocks.openInkPrompt,
}))

vi.mock('../../services/project-service', () => ({
  disableProjectBindingsPreservingDrafts: mocks.disableProjectBindingsPreservingDrafts,
  onProjectOpening: mocks.onProjectOpening,
  onProjectOpened: mocks.onProjectOpened,
  onProjectClosed: mocks.onProjectClosed,
}))

function project(key: 'A' | 'B' | 'C'): ProjectData {
  return {
    id: key,
    name: key,
    path: `C:\\novels\\${key}`,
    sessionLease: `lease-${key}`,
    novelConfig: {
      genre: '玄幻',
      subGenre: '',
      targetAudience: '全龄',
      totalChapters: 3,
      wordsPerChapter: 3000,
      plotStructure: 'three_act',
      narrativePOV: 'third_limited',
      coreOutline: '',
      worldSetting: '',
      goldenFinger: '',
      protagonistProfile: '',
      globalGuidance: '',
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

function projectSession(key: 'A' | 'B' | 'C') {
  const value = project(key)
  return {
    projectId: value.id,
    leaseId: value.sessionLease!,
    projectPath: value.path,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(next => { resolve = next })
  return { promise, resolve }
}

function trackPrompts() {
  const openTitles = new Set<string>()
  const acknowledgers = new Map<string, () => void>()
  const show = (title: string, signal?: AbortSignal) => new Promise<boolean>(resolve => {
    if (signal?.aborted) return resolve(false)
    const finish = (value: boolean) => {
      if (!openTitles.delete(title)) return
      acknowledgers.delete(title)
      resolve(value)
    }
    openTitles.add(title)
    acknowledgers.set(title, () => finish(true))
    signal?.addEventListener('abort', () => finish(false), { once: true })
  })
  mocks.openInkPrompt.mockImplementation(options => show(options.title ?? '', options.signal))
  mocks.alertError.mockImplementation((_message: string, options?: { title?: string; signal?: AbortSignal }) => (
    show(options?.title ?? '', options?.signal).then(() => undefined)
  ))
  onTestFinished(() => {
    mocks.openInkPrompt.mockReset()
    mocks.alertError.mockReset()
  })
  return {
    openTitles,
    acknowledge: (title: string) => acknowledgers.get(title)!(),
  }
}

const LOAD_ERROR_TITLE = '项目已打开，部分数据加载失败'
const SEALED_TITLE = '有 AI 生成记录读不出'

beforeEach(() => {
  vi.clearAllMocks()
  useEditorStore.getState().clearTabs()
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({
    currentProject: project('A'),
    loading: false,
    projectSessionEpoch: 0,
  })
  useEditorStore.setState({
    tabs: [{
      id: 'a-tab',
      name: 'A',
      type: 'outline',
      projectKey: project('A').path,
      dirty: false,
    }],
    activeTabId: 'a-tab',
    draftLedgers: {},
  })
  useWorkflowStore.setState({
    activeRuns: [],
    history: [],
    globalLogs: [],
    waitingRuns: {},
  })
})

/** 没标记的失败显示的通用说明；原文只进日志。 */
const GENERIC = '出了意外问题，暂时说不清原因。请再试一次。'

describe('project close lifecycle', () => {
  it('imports a recognized shelf project through its source grant and opens only the new copy', async () => {
    mocks.confirm.mockResolvedValueOnce(true)
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) return {
        success: false, project: null, requestToken: args[1], activeProjectPath: project('A').path,
        databaseRestored: true, dbReady: true, errorCode: 'PROJECT_LEGACY_IMPORT_REQUIRED',
        legacyImportSource: { grantId: 'old-B-grant', displayName: 'B' },
      }
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'new-copy-target' }
      if (channel === 'project:import-legacy-copy') return { state: 'ready', projectId: 'C', targetRoot: project('C').path }
      if (channel === 'project:open' && args[0] === project('C').path) return {
        success: true, project: project('C'), requestToken: args[1], activeProjectPath: project('C').path,
        databaseRestored: true, dbReady: true,
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`Unexpected channel ${channel}`)
    })
    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('project:import-legacy-copy', 'old-B-grant', 'new-copy-target')
    expect(mocks.invoke).not.toHaveBeenCalledWith('dialog:select-legacy-project')
    expect(useProjectStore.getState().currentProject).toEqual(project('C'))
    expect(mocks.alertError).not.toHaveBeenCalled()
  })

  it('副本建好之后才出错时，提示副本已建立和去哪打开，不说没有导入', async () => {
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'dialog:select-project-restore-target') return { grantId: 'new-copy-target' }
      if (channel === 'project:import-legacy-copy') return { state: 'ready', projectId: 'C', targetRoot: project('C').path }
      throw new Error(`Unexpected channel ${channel}`)
    })
    vi.mocked(confirmLeaveSettings).mockRejectedValueOnce(new Error('settings guard failed'))

    await expect(useProjectStore.getState().importLegacyProject({ grantId: 'old-B-grant', displayName: 'B' })).resolves.toBe(false)

    const notice = useProjectStore.getState().legacyImportNotice
    expect(notice).toContain('副本已建立')
    expect(notice).toContain('打开作品')
    expect(notice).toContain(project('C').path)
    expect(notice).not.toContain('没有导入')
  })

  it.each(['confirmation', 'target'])('keeps the active project when legacy import is cancelled at %s', async cancelAt => {
    mocks.confirm.mockResolvedValueOnce(cancelAt !== 'confirmation')
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') return {
        success: false, project: null, requestToken: args[1], activeProjectPath: project('A').path,
        databaseRestored: true, dbReady: true, errorCode: 'PROJECT_LEGACY_IMPORT_REQUIRED',
        legacyImportSource: { grantId: 'old-B-grant', displayName: 'B' },
      }
      if (channel === 'dialog:select-project-restore-target') return null
      throw new Error(`Unexpected channel ${channel}`)
    })
    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)
    expect(useProjectStore.getState().currentProject).toEqual(project('A'))
    expect(useEditorStore.getState().tabs[0].id).toBe('a-tab')
    expect(mocks.invoke.mock.calls.some(([channel]) => channel === 'project:import-legacy-copy')).toBe(false)
    expect(mocks.alertError).not.toHaveBeenCalled()
  })

  it('does not start an old import after another project opens while its confirmation is pending', async () => {
    const choice = deferred<boolean>()
    mocks.confirm.mockReturnValueOnce(choice.promise)
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) return {
        success: false, project: null, requestToken: args[1], activeProjectPath: project('A').path,
        databaseRestored: true, dbReady: true, errorCode: 'PROJECT_LEGACY_IMPORT_REQUIRED',
        legacyImportSource: { grantId: 'old-B-grant', displayName: 'B' },
      }
      if (channel === 'project:open') return {
        success: true, project: project('C'), requestToken: args[1], activeProjectPath: project('C').path,
        databaseRestored: true, dbReady: true,
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`Unexpected channel ${channel}`)
    })
    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalled())
    await expect(useProjectStore.getState().openProject(project('C').path)).resolves.toBe(true)
    choice.resolve(true)
    await expect(opening).resolves.toBe(false)
    expect(mocks.invoke.mock.calls.some(([channel]) => channel === 'project:import-legacy-copy')).toBe(false)
    expect(useProjectStore.getState().currentProject).toEqual(project('C'))
  })
  it('keeps the current project and tabs when a dirty editor has no safe save handler', async () => {
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map(tab => ({ ...tab, dirty: true, content: '未保存正文' })),
    }))

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useProjectStore.getState().currentProject).toEqual(project('A'))
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '未保存正文', dirty: true }),
    ])
  })

  it('rejects a project switch when the source lease changes while exit-save is pending', async () => {
    const saving = deferred<void>()
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map(tab => ({
        ...tab,
        dirty: true,
        content: '保存前正文',
        contentRevision: 1,
      })),
    }))
    registerEditorExitSaveHandler({
      tabId: 'a-tab',
      type: 'outline',
      projectKey: project('A').path,
      save: async () => {
        await saving.promise
        useEditorStore.getState().settleTabSave('a-tab', {
          content: '保存前正文',
          contentRevision: 1,
        })
      },
    })

    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce())
    useProjectStore.setState({
      currentProject: { ...project('A'), sessionLease: 'lease-A-reopened' },
    })
    useEditorStore.getState().updateTabContent('a-tab', '保存期间新输入')
    saving.resolve()

    await expect(opening).resolves.toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '保存期间新输入', dirty: true }),
    ])
  })

  it('keeps the old tabs when the source lease changes after a successful exit-save', async () => {
    const saving = deferred<void>()
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map(tab => ({
        ...tab,
        dirty: true,
        content: '已安全保存的正文',
        contentRevision: 1,
      })),
    }))
    registerEditorExitSaveHandler({
      tabId: 'a-tab',
      type: 'outline',
      projectKey: project('A').path,
      save: async () => {
        await saving.promise
        useEditorStore.getState().settleTabSave('a-tab', {
          content: '已安全保存的正文',
          contentRevision: 1,
        })
      },
    })

    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce())
    useProjectStore.setState({
      currentProject: { ...project('A'), sessionLease: 'lease-A-reopened' },
    })
    saving.resolve()

    await expect(opening).resolves.toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '已安全保存的正文', dirty: false }),
    ])
  })

  it('blocks a project switch when an editor draft ledger is malformed', async () => {
    useEditorStore.setState({ draftLedgers: { config: '{broken' } })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useEditorStore.getState().draftLedgers.config).toBe('{broken')
    expect(useProjectStore.getState().currentProject).toEqual(project('A'))
  })

  it('invalidates a saved transition when the author edits during workflow cancellation', async () => {
    const cancelled = deferred<void>()
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map(tab => ({
        ...tab,
        dirty: true,
        content: '已保存版本',
        contentRevision: 1,
      })),
    }))
    registerEditorExitSaveHandler({
      tabId: 'a-tab',
      type: 'outline',
      projectKey: project('A').path,
      save: async () => {
        useEditorStore.getState().settleTabSave('a-tab', {
          content: '已保存版本',
          contentRevision: 1,
        })
      },
    })
    useWorkflowStore.setState({
      activeRuns: [{ projectPath: project('A').path, status: 'running' }] as never,
    })
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    ).mockReturnValue(cancelled.promise)

    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledOnce())
    useEditorStore.getState().updateTabContent('a-tab', '等待期间的新输入')
    cancelled.resolve()

    await expect(opening).resolves.toBe(false)
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useEditorStore.getState().tabs[0]).toMatchObject({
      content: '等待期间的新输入',
      dirty: true,
    })
    cancelSpy.mockRestore()
  })

  it('does not cancel an active workflow or switch projects when confirmation is declined', async () => {
    useWorkflowStore.setState({
      activeRuns: [{ projectPath: project('A').path, status: 'running' }] as never,
    })
    mocks.confirm.mockResolvedValueOnce(false)
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    ).mockResolvedValue()

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(mocks.confirm).toHaveBeenCalledOnce()
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'project:open',
      expect.anything(),
      expect.anything(),
      expect.anything(),
    )
    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
    cancelSpy.mockRestore()
  })

  it.each(['create', 'close'] as const)(
    'does not cancel an active workflow when %s confirmation is declined',
    async (operation) => {
      useWorkflowStore.setState({
        activeRuns: [{ projectPath: project('A').path, status: 'running' }] as never,
      })
      mocks.confirm.mockResolvedValueOnce(false)
      const cancelSpy = vi.spyOn(
        useWorkflowStore.getState(),
        'cancelProjectWorkflowsAndWait',
      ).mockResolvedValue()

      const result = operation === 'create'
        ? useProjectStore.getState().createProject({
            name: 'B',
            parentGrantId: 'parent-grant',
            genre: '玄幻',
            targetAudience: '全龄',
          })
        : useProjectStore.getState().closeProject()

      await expect(result).resolves.toBe(false)
      expect(mocks.confirm).toHaveBeenCalledOnce()
      expect(cancelSpy).not.toHaveBeenCalled()
      expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
      cancelSpy.mockRestore()
    },
  )

  it('increments the project session epoch for every successful open, including the same path', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('A'),
          requestToken: args[1],
          activeProjectPath: project('A').path,
          databaseRestored: true,
          dbReady: true,
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('A').path)).resolves.toBe(true)
    expect(useProjectStore.getState().projectSessionEpoch).toBe(1)
    await expect(useProjectStore.getState().openProject(project('A').path)).resolves.toBe(true)
    expect(useProjectStore.getState().projectSessionEpoch).toBe(2)
  })

  it('waits for a cancelled project workflow to really exit before closing the database', async () => {
    const executor = deferred<void>()
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'db:close') return { success: true }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    const workflow = useWorkflowStore.getState().startWorkflow({
      type: 'chapter_creation',
      title: 'A background task',
      projectPath: project('A').path,
      projectSession: projectSession('A'),
      steps: [{
        name: { key: 'chapter.draft' },
        executor: async () => executor.promise,
      }],
    })
    await vi.waitFor(() => expect(useWorkflowStore.getState().activeRuns).toHaveLength(1))

    const closing = useProjectStore.getState().closeProject()
    await vi.waitFor(() => {
      expect(useWorkflowStore.getState().activeRuns[0]?.status).toBe('cancelling')
    })
    expect(mocks.invoke).not.toHaveBeenCalledWith('db:close', project('A').path)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)

    executor.resolve()
    await workflow
    await expect(closing).resolves.toBe(true)
    expect(mocks.invoke).toHaveBeenCalledWith('db:close', project('A').path)
    expect(mocks.onProjectClosed).toHaveBeenCalledWith(project('A').path)
    expect(useEditorStore.getState().tabs).toEqual([])
    expect(useProjectStore.getState().currentProject).toBeNull()
  })

  it('keeps other projects tabs and draft ledgers when closing the current project', async () => {
    const aPath = project('A').path
    const bPath = project('B').path
    useEditorStore.setState({
      tabs: [
        { id: 'a-tab', name: 'A', type: 'config', projectKey: aPath, dirty: true },
        { id: 'b-tab', name: 'B', type: 'config', projectKey: bPath, dirty: true },
      ],
      activeTabId: 'a-tab',
      draftLedgers: {
        config: JSON.stringify({
          version: 1,
          projects: [
            { projectKey: aPath, baseValue: {}, draftValue: { genre: 'A' } },
            { projectKey: bPath, baseValue: {}, draftValue: { genre: 'B' } },
          ],
        }),
      },
    })
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    mocks.invoke.mockResolvedValue({ success: true })

    await expect(useProjectStore.getState().closeProject()).resolves.toBe(true)

    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'b-tab', projectKey: bPath, dirty: true }),
    ])
    expect(JSON.parse(useEditorStore.getState().draftLedgers.config).projects).toEqual([
      expect.objectContaining({ projectKey: bPath }),
    ])
    expect(useEditorStore.getState().activeTabId).toBe('b-tab')
  })

  it('treats database close as committed even when renderer cleanup fails', async () => {
    mocks.invoke.mockResolvedValue({ success: true })
    mocks.onProjectClosed.mockRejectedValueOnce(new Error('renderer cleanup failed'))

    await expect(useProjectStore.getState().closeProject()).resolves.toBe(true)

    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining(GENERIC),
      expect.objectContaining({ title: '项目已关闭，界面清理未完成' }),
    )
  })

  it('keeps project state and tabs when database close reports a business failure', async () => {
    mocks.invoke.mockResolvedValue({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })

    await expect(useProjectStore.getState().closeProject()).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
    expect(mocks.alertError).toHaveBeenCalledWith(
      '没能关闭项目，请再试一次。',
      expect.objectContaining({ title: '关闭项目失败' }),
    )
  })

  it('defers an explicit discard until database close succeeds', async () => {
    useEditorStore.setState((state) => ({
      tabs: state.tabs.map(tab => ({ ...tab, content: '仍需保留', dirty: true })),
    }))
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    mocks.invoke.mockResolvedValue({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })

    await expect(useProjectStore.getState().closeProject()).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject).toEqual(project('A'))
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '仍需保留', dirty: true }),
    ])
  })

  it('detaches without clearing drafts when new edits arrive while project:open is pending', async () => {
    const openResult = deferred<{
      success: boolean
      project: ProjectData
      activeProjectPath: string
    }>()
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return openResult.promise.then(result => ({ ...result, requestToken: args[1] }))
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'project:open',
      project('B').path,
      expect.any(String),
      project('A').path,
    ))
    useEditorStore.getState().updateTabContent('a-tab', '打开等待期间的新正文')
    openResult.resolve({
      success: true,
      project: project('B'),
      activeProjectPath: project('B').path,
    })

    await expect(opening).resolves.toBe(false)
    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '打开等待期间的新正文', dirty: true }),
    ])
    expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
    expect(mocks.onProjectOpening).not.toHaveBeenCalled()
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
  })

  it('detaches without clearing drafts when new edits arrive while db:close is pending', async () => {
    const closeResult = deferred<{ success: boolean }>()
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'db:close') return closeResult.promise
      throw new Error(`unexpected IPC: ${channel}`)
    })

    const closing = useProjectStore.getState().closeProject()
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'db:close',
      project('A').path,
    ))
    useEditorStore.getState().updateTabContent('a-tab', '关闭等待期间的新正文')
    closeResult.resolve({ success: true })

    await expect(closing).resolves.toBe(false)
    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(useEditorStore.getState().tabs).toEqual([
      expect.objectContaining({ id: 'a-tab', content: '关闭等待期间的新正文', dirty: true }),
    ])
    expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
  })

  it('quiesces project A workflows before switching the main-process database to B', async () => {
    const executor = deferred<void>()
    let openCalled = false
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        openCalled = true
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    const workflow = useWorkflowStore.getState().startWorkflow({
      type: 'chapter_creation',
      title: 'A background task',
      projectPath: project('A').path,
      projectSession: projectSession('A'),
      steps: [{
        name: { key: 'chapter.draft' },
        executor: async () => executor.promise,
      }],
    })
    await vi.waitFor(() => expect(useWorkflowStore.getState().activeRuns).toHaveLength(1))

    const opening = useProjectStore.getState().openProject(project('B').path)
    await vi.waitFor(() => {
      expect(useWorkflowStore.getState().activeRuns[0]?.status).toBe('cancelling')
    })
    expect(openCalled).toBe(false)

    executor.resolve()
    await workflow
    await expect(opening).resolves.toBe(true)
    expect(openCalled).toBe(true)
    expect(useWorkflowStore.getState().activeRuns).toEqual([])
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
  })

  it('quiesces the current project before asking the main process to create a new database', async () => {
    const executor = deferred<void>()
    let createCalled = false
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        createCalled = true
        return {
          success: true,
          projectId: 'B',
          projectPath: project('B').path,
          requestToken: args[1],
          activeProjectPath: project('A').path,
        }
      }
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    const workflow = useWorkflowStore.getState().startWorkflow({
      type: 'chapter_creation',
      title: 'A background task',
      projectPath: project('A').path,
      projectSession: projectSession('A'),
      steps: [{
        name: { key: 'chapter.draft' },
        executor: async () => executor.promise,
      }],
    })
    await vi.waitFor(() => expect(useWorkflowStore.getState().activeRuns).toHaveLength(1))

    const creating = useProjectStore.getState().createProject({
      name: 'B',
      parentGrantId: 'parent-grant',
      genre: '玄幻',
      targetAudience: '全龄',
    })
    await vi.waitFor(() => {
      expect(useWorkflowStore.getState().activeRuns[0]?.status).toBe('cancelling')
    })
    expect(createCalled).toBe(false)

    executor.resolve()
    await workflow
    await expect(creating).resolves.toBe(true)
    expect(createCalled).toBe(true)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
  })

  it('does not create from a stale project snapshot when a newer open wins during quiescence', async () => {
    const executor = deferred<void>()
    const pendingOpen = deferred<{
      success: boolean
      project: ProjectData
      requestToken: string
      activeProjectPath: string
      databaseRestored: boolean
      dbReady: boolean
    }>()
    let createCalled = false
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        createCalled = true
        throw new Error('stale create must not reach the main process')
      }
      if (channel === 'project:open') {
        return pendingOpen.promise.then(result => ({
          ...result,
          requestToken: args[1] as string,
        }))
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    const workflow = useWorkflowStore.getState().startWorkflow({
      type: 'chapter_creation',
      title: 'A background task',
      projectPath: project('A').path,
      projectSession: projectSession('A'),
      steps: [{
        name: { key: 'chapter.draft' },
        executor: async () => executor.promise,
      }],
    })
    await vi.waitFor(() => expect(useWorkflowStore.getState().activeRuns).toHaveLength(1))

    const creating = useProjectStore.getState().createProject({
      name: 'C',
      parentGrantId: 'parent-grant',
      genre: '玄幻',
      targetAudience: '全龄',
    })
    await vi.waitFor(() => {
      expect(useWorkflowStore.getState().activeRuns[0]?.status).toBe('cancelling')
    })
    const opening = useProjectStore.getState().openProject(project('B').path)

    executor.resolve()
    await workflow
    await expect(creating).resolves.toBe(false)
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'project:open',
      project('B').path,
      expect.any(String),
      project('A').path,
    ))
    expect(useProjectStore.getState().loading).toBe(true)
    expect(mocks.alertError).not.toHaveBeenCalled()
    expect(createCalled).toBe(false)

    pendingOpen.resolve({
      success: true,
      project: project('B'),
      requestToken: '',
      activeProjectPath: project('B').path,
      databaseRestored: true,
      dbReady: true,
    })
    await expect(opening).resolves.toBe(true)
    expect(useProjectStore.getState().loading).toBe(false)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
  })

  it('detaches when an old open switched the main database but the newer open failed before IPC', async () => {
    const oldOpenResult = deferred<{
      success: boolean
      project: ProjectData
      requestToken: string
      activeProjectPath: string
      databaseRestored: boolean
      dbReady: boolean
    }>()
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    )
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('cancel timeout'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return oldOpenResult.promise.then(result => ({
          ...result,
          requestToken: args[1] as string,
        }))
      }
      if (channel === 'project:open') {
        throw new Error('new open must fail before IPC')
      }
      if (channel === 'project:get-runtime-context') {
        return { activeProjectPath: project('B').path, dbReady: true }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        'project:open',
        project('B').path,
        expect.any(String),
        project('A').path,
      ))

      const openingC = useProjectStore.getState().openProject(project('C').path)
      await expect(openingC).resolves.toBe(false)
      expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)

      oldOpenResult.resolve({
        success: true,
        project: project('B'),
        requestToken: '',
        activeProjectPath: project('B').path,
        databaseRestored: true,
        dbReady: true,
      })
      await expect(openingB).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject).toBeNull()
      expect(useEditorStore.getState().tabs).toHaveLength(1)
      expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).toHaveBeenCalledWith(
        expect.stringContaining('过期的项目打开结果'),
        expect.objectContaining({ title: '项目数据库状态不一致，已停用项目' }),
      )
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('detaches when an accepted open becomes stale while renderer project opening is pending', async () => {
    const rendererOpening = deferred<void>()
    mocks.onProjectOpening.mockImplementationOnce(async () => rendererOpening.promise)
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    )
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('cancel timeout'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          databaseRestored: true,
          dbReady: true,
        }
      }
      if (channel === 'project:open') {
        throw new Error('new open must fail before IPC')
      }
      if (channel === 'project:get-runtime-context') {
        return { activeProjectPath: project('B').path, dbReady: true }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.onProjectOpening).toHaveBeenCalledWith(
        projectSession('B'),
      ))

      const openingC = useProjectStore.getState().openProject(project('C').path)
      await expect(openingC).resolves.toBe(false)
      expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)

      rendererOpening.resolve()
      await expect(openingB).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject).toBeNull()
      expect(useEditorStore.getState().tabs).toHaveLength(1)
      expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).toHaveBeenCalledWith(
        expect.stringContaining('过期的项目打开结果'),
        expect.objectContaining({ title: '项目数据库状态不一致，已停用项目' }),
      )
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('keeps a newer successful project bound when an accepted older open resumes', async () => {
    const rendererOpening = deferred<void>()
    mocks.onProjectOpening.mockImplementationOnce(async () => rendererOpening.promise)
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    ).mockResolvedValue()
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          databaseRestored: true,
          dbReady: true,
        }
      }
      if (channel === 'project:open' && args[0] === project('C').path) {
        return {
          success: true,
          project: project('C'),
          requestToken: args[1],
          activeProjectPath: project('C').path,
          databaseRestored: true,
          dbReady: true,
        }
      }
      if (channel === 'project:get-runtime-context') {
        return { activeProjectPath: project('C').path, dbReady: true }
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.onProjectOpening).toHaveBeenCalledWith(
        projectSession('B'),
      ))

      const openingC = useProjectStore.getState().openProject(project('C').path)
      await expect(openingC).resolves.toBe(true)
      expect(useProjectStore.getState().currentProject?.path).toBe(project('C').path)

      rendererOpening.resolve()
      await expect(openingB).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject?.path).toBe(project('C').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).not.toHaveBeenCalled()
      expect(mocks.invoke).toHaveBeenCalledWith('project:get-runtime-context')
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('uses the current renderer identity when the live-context query resolves', async () => {
    const rendererOpening = deferred<void>()
    const openingCResult = deferred<{
      success: boolean
      project: ProjectData
      requestToken: string
      activeProjectPath: string
      databaseRestored: boolean
      dbReady: boolean
    }>()
    const runtimeContext = deferred<{
      activeProjectPath: string
      dbReady: boolean
    }>()
    mocks.onProjectOpening.mockImplementationOnce(async () => rendererOpening.promise)
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    ).mockResolvedValue()
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          databaseRestored: true,
          dbReady: true,
        }
      }
      if (channel === 'project:open' && args[0] === project('C').path) {
        return openingCResult.promise.then(result => ({
          ...result,
          requestToken: args[1] as string,
        }))
      }
      if (channel === 'project:get-runtime-context') return runtimeContext.promise
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.onProjectOpening).toHaveBeenCalledWith(
        projectSession('B'),
      ))
      const openingC = useProjectStore.getState().openProject(project('C').path)
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        'project:open',
        project('C').path,
        expect.any(String),
        project('A').path,
      ))

      rendererOpening.resolve()
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        'project:get-runtime-context',
      ))
      openingCResult.resolve({
        success: true,
        project: project('C'),
        requestToken: '',
        activeProjectPath: project('C').path,
        databaseRestored: true,
        dbReady: true,
      })
      await expect(openingC).resolves.toBe(true)

      runtimeContext.resolve({
        activeProjectPath: project('C').path,
        dbReady: true,
      })
      await expect(openingB).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject?.path).toBe(project('C').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).not.toHaveBeenCalled()
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('停用项目的提示等清理完才定语言：清理期间切到日文，登记的原因按日文说明', async () => {
    const oldOpenResult = deferred<{ success: boolean; project: ProjectData; requestToken: string; activeProjectPath: string; databaseRestored: boolean; dbReady: boolean }>()
    const cancelSpy = vi.spyOn(useWorkflowStore.getState(), 'cancelProjectWorkflowsAndWait')
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('cancel timeout'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return oldOpenResult.promise.then(result => ({ ...result, requestToken: args[1] as string }))
      }
      if (channel === 'project:open') throw new Error('new open must fail before IPC')
      if (channel === 'project:get-runtime-context') throw new Error('PROJECT_NOT_OPEN')
      throw new Error(`unexpected IPC: ${channel}`)
    })
    mocks.disableProjectBindingsPreservingDrafts.mockImplementationOnce(() => {
      useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    })
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('project:open', project('B').path, expect.any(String), project('A').path))
      await expect(useProjectStore.getState().openProject(project('C').path)).resolves.toBe(false)
      oldOpenResult.resolve({ success: true, project: project('B'), requestToken: '', activeProjectPath: project('B').path, databaseRestored: true, dbReady: true })
      await expect(openingB).resolves.toBe(false)

      expect(mocks.alertError).toHaveBeenCalledWith(
        expect.stringContaining(translate('ja-JP', 'error.projectNotOpen')),
        expect.objectContaining({ title: 'データベースの状態を確認できず、プロジェクトを無効にしました' }),
      )
    } finally {
      cancelSpy.mockRestore()
      useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
    }
  })

  it('detaches conservatively when the live project context cannot be queried', async () => {
    const oldOpenResult = deferred<{
      success: boolean
      project: ProjectData
      requestToken: string
      activeProjectPath: string
      databaseRestored: boolean
      dbReady: boolean
    }>()
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    )
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('cancel timeout'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open' && args[0] === project('B').path) {
        return oldOpenResult.promise.then(result => ({
          ...result,
          requestToken: args[1] as string,
        }))
      }
      if (channel === 'project:open') {
        throw new Error('new open must fail before IPC')
      }
      if (channel === 'project:get-runtime-context') {
        throw new Error('runtime context unavailable')
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    useEditorStore.setState({
      tabs: [
        {
          id: 'config-a',
          name: '小说配置',
          type: 'config',
          projectKey: project('A').path,
          dirty: true,
        },
        {
          id: 'characters-a',
          name: '角色卡',
          type: 'character',
          projectKey: project('A').path,
          dirty: true,
        },
        {
          id: 'chapter-a',
          name: '第一章',
          type: 'chapter',
          projectKey: project('A').path,
          content: '未保存正文',
          savedContent: '旧正文',
          dirty: true,
        },
      ],
      activeTabId: 'chapter-a',
      draftLedgers: {
        config: JSON.stringify({
          version: 1,
          projects: [{ projectKey: project('A').path, draftValue: { genre: '未保存配置' } }],
        }),
        'character-editor-drafts': JSON.stringify({
          version: 1,
          projects: [{ projectKey: project('A').path, draftValue: [{ name: '未保存角色' }] }],
        }),
      },
    })
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    try {
      const openingB = useProjectStore.getState().openProject(project('B').path)
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        'project:open',
        project('B').path,
        expect.any(String),
        project('A').path,
      ))

      const openingC = useProjectStore.getState().openProject(project('C').path)
      await expect(openingC).resolves.toBe(false)
      oldOpenResult.resolve({
        success: true,
        project: project('B'),
        requestToken: '',
        activeProjectPath: project('B').path,
        databaseRestored: true,
        dbReady: true,
      })
      await expect(openingB).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject).toBeNull()
      expect(useEditorStore.getState().tabs).toHaveLength(3)
      expect(useEditorStore.getState().tabs.every(tab => tab.dirty)).toBe(true)
      expect(useEditorStore.getState().draftLedgers).toHaveProperty('config')
      expect(useEditorStore.getState().draftLedgers).toHaveProperty('character-editor-drafts')
      expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).toHaveBeenCalledWith(
        expect.stringContaining(GENERIC),
        expect.objectContaining({ title: '无法确认项目数据库状态，已停用项目' }),
      )
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('detaches when an old create cannot roll back and the newer open failed before IPC', async () => {
    const createResult = deferred<{
      success: boolean
      projectId: string
      requestToken: string
      activeProjectPath: string
      databaseRestored: boolean
      dbReady: boolean
      error: string
    }>()
    const cancelSpy = vi.spyOn(
      useWorkflowStore.getState(),
      'cancelProjectWorkflowsAndWait',
    )
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error('cancel timeout'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        return createResult.promise.then(result => ({
          ...result,
          requestToken: args[1] as string,
        }))
      }
      if (channel === 'project:open') {
        throw new Error('new open must fail before IPC')
      }
      if (channel === 'project:get-runtime-context') {
        return { activeProjectPath: project('C').path, dbReady: true }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    try {
      const creating = useProjectStore.getState().createProject({
        name: 'C',
        parentGrantId: 'parent-grant',
        genre: '玄幻',
        targetAudience: '全龄',
      })
      await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
        'project:create',
        expect.objectContaining({ name: 'C' }),
        expect.any(String),
        project('A').path,
      ))

      const openingB = useProjectStore.getState().openProject(project('B').path)
      await expect(openingB).resolves.toBe(false)
      expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)

      createResult.resolve({
        success: false,
        projectId: '',
        requestToken: '',
        activeProjectPath: project('C').path,
        databaseRestored: false,
        dbReady: false,
        error: 'create failed; rollback failed',
      })
      await expect(creating).resolves.toBe(false)

      expect(useProjectStore.getState().currentProject).toBeNull()
      expect(useEditorStore.getState().tabs).toHaveLength(1)
      expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
      expect(mocks.onProjectClosed).not.toHaveBeenCalled()
      expect(mocks.alertError).toHaveBeenCalledWith(
        expect.stringContaining('过期的项目创建结果'),
        expect.objectContaining({ title: '项目数据库状态不一致，已停用项目' }),
      )
    } finally {
      cancelSpy.mockRestore()
    }
  })

  it('keeps the old renderer project bound when project creation fails', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        return {
          success: false,
          projectId: '',
          requestToken: args[1],
          activeProjectPath: project('A').path,
          databaseRestored: true,
          dbReady: true,
          error: 'PROJECT_CREATE_FAILED',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().createProject({
      name: 'B',
      parentGrantId: 'parent-grant',
      genre: '玄幻',
      targetAudience: '全龄',
    })).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(mocks.onProjectOpening).not.toHaveBeenCalled()
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining('没能新建作品'),
      expect.objectContaining({ title: '新建作品失败' }),
    )
  })

  it('shows the actionable localized storage-path error returned by project creation', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        return {
          success: false,
          projectId: '',
          requestToken: args[1],
          activeProjectPath: project('A').path,
          databaseRestored: true,
          dbReady: true,
          errorCode: 'PROJECT_STORAGE_PATH_UNSUPPORTED',
          error: 'native storage detail',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().createProject({
      name: 'B',
      parentGrantId: 'parent-grant',
      genre: '玄幻',
      targetAudience: '全龄',
    })).resolves.toBe(false)

    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining('请把项目文件夹移到靠近磁盘根目录的位置'),
      expect.objectContaining({ title: '新建作品失败' }),
    )
  })

  it('detaches the renderer when project creation cannot restore the old database', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:create') {
        return {
          success: false,
          projectId: '',
          requestToken: args[1],
          activeProjectPath: project('B').path,
          databaseRestored: false,
          dbReady: false,
          error: 'PROJECT_CREATE_FAILED',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().createProject({
      name: 'B',
      parentGrantId: 'parent-grant',
      genre: '玄幻',
      targetAudience: '全龄',
    })).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
    const [message, options] = mocks.alertError.mock.calls.at(-1)!
    expect(message).toMatch(/没能新建作品[\s\S]*原来开着的《A》已关闭/u)
    expect(message).not.toMatch(/PROJECT_|主进程|可编辑状态|数据库/u)
    expect(options).toEqual(expect.objectContaining({ title: '新建作品失败' }))
  })

  it('detaches the renderer when project open cannot restore the old database', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: false,
          project: null,
          requestToken: args[1],
          activeProjectPath: project('B').path,
          databaseRestored: false,
          dbReady: false,
          error: 'open failed; rollback failed',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(mocks.disableProjectBindingsPreservingDrafts).toHaveBeenCalledWith(project('A').path)
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining('原来开着的《A》已关闭。'),
      expect.objectContaining({ title: '打开作品失败' }),
    )
  })

  it('打开失败且原来那本书没能恢复：说打开失败的原因，再说原来那本书已关闭，不露码和内部说法', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: false, project: null, requestToken: args[1], activeProjectPath: null,
          databaseRestored: false, dbReady: false, errorCode: 'PROJECT_OPEN_DAMAGED', error: 'PROJECT_OPEN_DAMAGED',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject).toBeNull()
    const [message, options] = mocks.alertError.mock.calls.at(-1)!
    expect(message).toMatch(/损坏[\s\S]*「从本地存档恢复副本」[\s\S]*原来开着的《A》已关闭/u)
    expect(message).not.toMatch(/PROJECT_|主进程|可编辑状态|数据库/u)
    expect(options).toEqual(expect.objectContaining({ title: '打开作品失败' }))
  })

  it('keeps the old renderer project bound when project open fails but rollback succeeds', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: false,
          project: null,
          requestToken: args[1],
          activeProjectPath: project('A').path,
          databaseRestored: true,
          dbReady: true,
          error: 'PROJECT_OPERATION_FAILED',
          failure: { code: 'PROJECT_OPERATION_FAILED' },
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(mocks.onProjectClosed).not.toHaveBeenCalled()
    expect(mocks.alertError).toHaveBeenCalledWith(
      '出了意外问题，暂时说不清原因。请再试一次。',
      expect.objectContaining({ title: '打开作品失败' }),
    )
  })

  it('作品文件暂时被占用时，说保住了什么，并指出再点「打开《书名》」，不露 SqliteError', async () => {
    const failure = (args: unknown[]) => ({
      success: false, project: null, requestToken: args[1], activeProjectPath: project('A').path,
      databaseRestored: true, dbReady: true, errorCode: 'PROJECT_OPEN_FILES_BUSY', error: 'PROJECT_OPEN_FILES_BUSY',
    })
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') return failure(args)
      throw new Error(`unexpected IPC: ${channel}`)
    })
    useProjectStore.setState({ recentProjects: [{ name: '灯塔', path: project('B').path, updatedAt: '' }] as never })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(false)

    expect(mocks.alertError).toHaveBeenLastCalledWith(
      '已保存的内容没有受影响。作品文件暂时被占用，这次没能打开。稍等几秒，再点「打开《灯塔》」。',
      expect.objectContaining({ title: '打开作品失败' }),
    )
  })

  it('经「打开作品」选文件夹打开时书架上没有书名，下一步不提按钮里的书名', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: false, project: null, requestToken: args[1], activeProjectPath: project('A').path,
          databaseRestored: true, dbReady: true, errorCode: 'PROJECT_OPEN_IO_FAILED', error: 'PROJECT_OPEN_IO_FAILED',
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    useProjectStore.setState({ recentProjects: [] })

    await expect(useProjectStore.getState().openProject({ grantId: 'picked', displayName: 'B' })).resolves.toBe(false)

    expect(mocks.alertError).toHaveBeenLastCalledWith(
      '这次没能读取作品文件。稍等几秒，再打开一次。',
      expect.objectContaining({ title: '打开作品失败' }),
    )
  })

  it('reports a visible partial-load warning but returns success after the core project is opened', async () => {
    mocks.onProjectOpened.mockRejectedValueOnce(new Error('draft index unavailable'))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining(GENERIC),
      expect.objectContaining({ title: '项目已打开，部分数据加载失败' }),
    )
  })

  it('打开作品不列作品根目录', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return { success: true, project: project('B'), requestToken: args[1], activeProjectPath: project('B').path }
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    const channels = mocks.invoke.mock.calls.map(([channel]) => channel)
    expect(channels).toContain('project:open')
    expect(channels).not.toContain('fs:list-dir')
    expect(mocks.alertError).not.toHaveBeenCalled()
  })

  it.each([
    ['this open sealed two generations', 2, 1],
    ['nothing was sealed', 0, 0],
    ['an older main process sent no count', undefined, 0],
  ])('opens the project and notices sealed generations once when %s', async (_case, sealedGenerationCount, notices) => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          sealedGenerationCount,
        }
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    expect(mocks.openInkPrompt).toHaveBeenCalledTimes(notices)
    if (notices) {
      expect(mocks.openInkPrompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'notice', message: expect.stringMatching(/(?<!\d)2 条/u) }))
      expect(mocks.openInkPrompt.mock.calls[0]![0].message).not.toContain('重新生成')
    }
    expect(mocks.alertError).not.toHaveBeenCalled()
  })

  it('does not notice again when the next open sealed nothing', async () => {
    let sealedGenerationCount = 2
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          sealedGenerationCount,
        }
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    expect(mocks.openInkPrompt).toHaveBeenCalledOnce()

    sealedGenerationCount = 0
    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mocks.openInkPrompt).toHaveBeenCalledOnce()
  })

  it('shows the sealed-generation notice only after the author acknowledges the partial-load error', async () => {
    let acknowledge!: () => void
    mocks.alertError.mockReturnValueOnce(new Promise<void>(resolve => { acknowledge = resolve }))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          sealedGenerationCount: 2,
        }
      }
      if (channel === 'project:recent-list') throw new Error('recent list unavailable')
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringContaining(GENERIC),
      expect.objectContaining({ title: '项目已打开，部分数据加载失败' }),
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mocks.openInkPrompt).not.toHaveBeenCalled()

    acknowledge()
    await vi.waitFor(() => expect(mocks.openInkPrompt).toHaveBeenCalledOnce())
    expect(mocks.openInkPrompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'notice', message: expect.stringMatching(/(?<!\d)2 条/u) }))
  })

  it('still notices sealed generations when opening another book failed and this book stayed open', async () => {
    let acknowledge!: () => void
    mocks.alertError.mockReturnValueOnce(new Promise<void>(resolve => { acknowledge = resolve }))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        if (args[0] === project('C').path) {
          return { success: false, project: null, requestToken: args[1], activeProjectPath: project('B').path, error: 'C unavailable' }
        }
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          sealedGenerationCount: 2,
        }
      }
      if (channel === 'project:recent-list') throw new Error('recent list unavailable')
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    await expect(useProjectStore.getState().openProject(project('C').path)).resolves.toBe(false)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)

    acknowledge()
    await vi.waitFor(() => expect(mocks.openInkPrompt).toHaveBeenCalledOnce())
    expect(mocks.openInkPrompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'notice', message: expect.stringMatching(/(?<!\d)2 条/u) }))
  })

  function openBookWithLoadErrorAndSealed(otherBook: () => Promise<unknown>) {
    let recentListFails = true
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        if (args[0] === project('C').path) return otherBook().then(result => ({ requestToken: args[1], ...result as object }))
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          sealedGenerationCount: 2,
        }
      }
      if (channel === 'project:recent-list') {
        if (recentListFails) {
          recentListFails = false
          throw new Error('recent list unavailable')
        }
        return []
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
  }
  const openedC = { success: true, project: project('C'), activeProjectPath: project('C').path, sealedGenerationCount: 0 }

  it("closes this book's sealed-generation notice when another book that was still opening commits under it", async () => {
    const prompts = trackPrompts()
    const releaseC = deferred<void>()
    openBookWithLoadErrorAndSealed(() => releaseC.promise.then(() => openedC))

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    const openingC = useProjectStore.getState().openProject(project('C').path)
    prompts.acknowledge(LOAD_ERROR_TITLE)
    await vi.waitFor(() => expect([...prompts.openTitles]).toEqual([SEALED_TITLE]))
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)

    releaseC.resolve()
    await expect(openingC).resolves.toBe(true)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('C').path)
    expect([...prompts.openTitles]).toEqual([])
  })

  it("closes this book's load error when another book opens while it is still showing", async () => {
    const prompts = trackPrompts()
    openBookWithLoadErrorAndSealed(async () => openedC)

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    expect([...prompts.openTitles]).toEqual([LOAD_ERROR_TITLE])
    await expect(useProjectStore.getState().openProject(project('C').path)).resolves.toBe(true)

    expect([...prompts.openTitles]).toEqual([])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([...prompts.openTitles]).toEqual([])
  })

  it("keeps this book's sealed-generation notice when the other book was still opening and then failed", async () => {
    const prompts = trackPrompts()
    const releaseC = deferred<void>()
    openBookWithLoadErrorAndSealed(() => releaseC.promise.then(() => ({ success: false, project: null, activeProjectPath: project('B').path, error: 'C unavailable' })))

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    const openingC = useProjectStore.getState().openProject(project('C').path)
    prompts.acknowledge(LOAD_ERROR_TITLE)
    await vi.waitFor(() => expect([...prompts.openTitles]).toEqual([SEALED_TITLE]))

    releaseC.resolve()
    await expect(openingC).resolves.toBe(false)
    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
    expect([...prompts.openTitles]).toEqual([SEALED_TITLE, '打开作品失败'])
  })

  it("keeps this book's notices while the same session saves a new project snapshot", async () => {
    const prompts = trackPrompts()
    openBookWithLoadErrorAndSealed(async () => openedC)

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, characterStates: '林岚受伤' } }))
    expect([...prompts.openTitles]).toEqual([LOAD_ERROR_TITLE])
    prompts.acknowledge(LOAD_ERROR_TITLE)
    await vi.waitFor(() => expect([...prompts.openTitles]).toEqual([SEALED_TITLE]))
  })

  it("closes this book's sealed-generation notice when the book is closed", async () => {
    const prompts = trackPrompts()
    openBookWithLoadErrorAndSealed(async () => openedC)

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)
    prompts.acknowledge(LOAD_ERROR_TITLE)
    await vi.waitFor(() => expect([...prompts.openTitles]).toEqual([SEALED_TITLE]))
    useProjectStore.setState({ currentProject: null })

    expect([...prompts.openTitles]).toEqual([])
  })

  it('shows the sealed-generation notice only after the author closes the duplicate-finalization repair notice', async () => {
    let closeRepairNotice!: (value: boolean) => void
    mocks.openInkPrompt.mockReturnValueOnce(new Promise<boolean>(resolve => { closeRepairNotice = resolve }))
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          finalizationRepair: { status: 'checked', chapters: [
            { chapterNumber: 3, keptDraftId: 9, keptVersion: 2, cleanupRegistered: false,
              superseded: [{ draftId: 7, version: 1, knowledgeDocumentId: '', targetFileName: '' }] },
          ] },
          sealedGenerationCount: 2,
        }
      }
      if (channel === 'project:recent-list') return []
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mocks.openInkPrompt).toHaveBeenCalledOnce()
    expect(mocks.openInkPrompt.mock.calls[0]![0].message).toContain('第 3 章')

    closeRepairNotice(true)
    await vi.waitFor(() => expect(mocks.openInkPrompt).toHaveBeenCalledTimes(2))
    expect(mocks.openInkPrompt.mock.calls[1]![0].message).toMatch(/(?<!\d)2 条/u)
  })

  it('opens the project and tells the author once when the duplicate-finalization repair failed', async () => {
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
          finalizationRepair: { status: 'failed', error: 'SQLITE_BUSY: database is locked' },
        }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
    expect(mocks.alertError).toHaveBeenCalledOnce()
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringMatching(/重复的定稿没能修复，后面的章节可能写不了；下次打开项目会再试一次。$/u),
      expect.objectContaining({ title: '项目已打开，部分数据加载失败' }),
    )
    expect(mocks.alertError.mock.calls[0]![0]).not.toMatch(/SQLITE_BUSY|database is locked|原因：/u)
  })

  it('keeps the committed project open and continues Layer 2 when the recent-project list fails', async () => {
    mocks.onProjectOpened.mockResolvedValueOnce({ warnings: ['角色卡加载失败'] })
    mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'project:open') {
        return {
          success: true,
          project: project('B'),
          requestToken: args[1],
          activeProjectPath: project('B').path,
        }
      }
      if (channel === 'project:recent-list') throw new Error('recent list unavailable')
      throw new Error(`unexpected IPC: ${channel}`)
    })

    await expect(useProjectStore.getState().openProject(project('B').path)).resolves.toBe(true)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('B').path)
    expect(mocks.onProjectOpened).toHaveBeenCalledOnce()
    expect(mocks.alertError).toHaveBeenCalledWith(
      expect.stringMatching(/出了意外问题[\s\S]*角色卡加载失败/),
      expect.objectContaining({ title: '项目已打开，部分数据加载失败' }),
    )
  })

  it('detaches the renderer when failed deletion cannot restore the active database', async () => {
    mocks.invoke.mockResolvedValueOnce({
      success: false,
      directoryDeleted: false,
      databaseRestored: false,
      error: 'PROJECT_DELETE_FAILED',
    })

    await expect(useProjectStore.getState().deleteProject(project('A').path)).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject).toBeNull()
    expect(mocks.onProjectClosed).toHaveBeenCalledWith(project('A').path)
    expect(useEditorStore.getState().tabs).toEqual([])
    const [message, options] = mocks.alertError.mock.calls.at(-1)!
    expect(message).toMatch(/没删完[\s\S]*《A》已关闭[\s\S]*删掉这个文件夹[\s\S]*「从最近项目移除…」/u)
    expect(message).not.toMatch(/PROJECT_|数据库|继续写入|已停用/u)
    expect(options).toEqual(expect.objectContaining({ title: '删除作品失败' }))
  })

  it('删除没删完、作品恢复回来：说没删完、作品还开着、关掉占用的程序再删一次', async () => {
    mocks.invoke.mockResolvedValueOnce({
      success: false,
      directoryDeleted: false,
      databaseRestored: true,
      error: 'PROJECT_DELETE_FILES_BUSY',
    })

    await expect(useProjectStore.getState().deleteProject(project('A').path)).resolves.toBe(false)

    expect(useProjectStore.getState().currentProject?.path).toBe(project('A').path)
    const [message, options] = mocks.alertError.mock.calls.at(-1)!
    expect(message).toMatch(/没删完[\s\S]*作品还开着[\s\S]*再删除一次/u)
    expect(message).not.toMatch(/PROJECT_|数据库|已关闭/u)
    expect(options).toEqual(expect.objectContaining({ title: '删除作品失败' }))
  })
})

describe('project character-state persistence boundary', () => {
  it('does not publish character states in memory when persistence fails', async () => {
    mocks.invoke.mockResolvedValue({ success: false, error: 'disk full' })

    await useProjectStore.getState().updateCharacterStates('uncommitted')

    expect(useProjectStore.getState().currentProject?.characterStates).toBe('')
    expect(mocks.alertError).toHaveBeenCalledWith(
      '没能保存角色状态，请再试一次。',
      expect.objectContaining({ title: '保存角色状态失败' }),
    )
  })

  it('publishes character states only after the matching project is persisted', async () => {
    const saving = deferred<{ success: boolean }>()
    mocks.invoke.mockReturnValue(saving.promise)

    const update = useProjectStore.getState().updateCharacterStates('persisted')
    expect(useProjectStore.getState().currentProject?.characterStates).toBe('')

    saving.resolve({ success: true })
    await update
    expect(useProjectStore.getState().currentProject?.characterStates).toBe('persisted')
  })
})

it.each([false, true])('preserves foreign drafts while closing the current project, own dirty=%s', async ownDirty => {
  const foreign = { id: 'foreign', name: 'B', type: 'outline' as const, projectKey: project('B').path, dirty: true }
  useEditorStore.setState(state => ({ tabs: [...state.tabs.map(tab => ({ ...tab, dirty: ownDirty })), foreign] }))
  registerEditorExitSaveHandler({ tabId: 'a-tab', type: 'outline', projectKey: project('A').path,
    save: async () => useEditorStore.getState().markTabSaved('a-tab') })
  mocks.invoke.mockResolvedValue({ success: true })
  await expect(useProjectStore.getState().closeProject()).resolves.toBe(true)
  expect(useEditorStore.getState().tabs).toEqual([foreign])
  expect(mocks.confirm).toHaveBeenCalledTimes(ownDirty ? 1 : 0)
})

it('reopens the saved config after discarding edits to the same project', async () => {
  useProjectStore.getState().updateNovelConfig({ coreOutline: 'discard this outline' })
  mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  mocks.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'project:open') return { success: true, project: project('A'), requestToken: args[1], activeProjectPath: project('A').path, databaseRestored: true, dbReady: true }
    return { success: true }
  })
  await expect(useProjectStore.getState().openProject(project('A').path)).resolves.toBe(true)
  expect(useProjectStore.getState().currentProject?.novelConfig.coreOutline).toBe(project('A').novelConfig.coreOutline)
  expect(JSON.parse(useEditorStore.getState().draftLedgers.config).projects).toEqual([])
})
