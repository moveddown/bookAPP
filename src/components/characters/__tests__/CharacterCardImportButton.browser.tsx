import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { CharacterCardImportButton } from '../CharacterCardImportButton'
import { toast } from '../../ui/Toast'
import { useProjectStore } from '../../../stores/project-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { selectCopy } from '../../../i18n/core'
import { SETTINGS_PAGES } from '../../stage/settings/settings-pages'
import type { ProjectData } from '../../../shared/ipc-channels'
import type { PlanningMaterial } from '../../../services/knowledge-service'

const extractedMaterials = vi.hoisted(() => [] as PlanningMaterial[][])
vi.mock('../../../services/workflows/planning-material-workflow', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../services/workflows/planning-material-workflow')>()
  return {
    ...actual,
    createPlanningMaterialCharacterExtractionWorkflow: (...args: Parameters<typeof actual.createPlanningMaterialCharacterExtractionWorkflow>) => {
      extractedMaterials.push([...args[0].materials])
      return actual.createPlanningMaterialCharacterExtractionWorkflow(...args)
    },
  }
})

const project = { id: 'paste', path: 'C:\\novels\\paste', sessionLease: 'lease-1', novelConfig: { writingLanguage: 'zh-CN' } } as ProjectData
const model = { id: 'model', name: 'Test model', modelName: 'test', baseUrl: 'https://example.invalid', purposes: ['generation'] } as ReturnType<typeof useLLMStore.getState>['models'][number]
const planner = { id: 'planner', name: 'Planner', modelName: 'planner-1', baseUrl: 'https://planner.example.invalid', purposes: ['generation'] } as ReturnType<typeof useLLMStore.getState>['models'][number]
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const originals = { project: useProjectStore.getState(), locale: useLocaleStore.getState(), llm: useLLMStore.getState(), workflow: useWorkflowStore.getState() }
let root: Root
let container: HTMLDivElement
let start: ReturnType<typeof vi.fn<ReturnType<typeof useWorkflowStore.getState>['startWorkflow']>>
let invoke: ReturnType<typeof vi.fn>
let testLease = 0

function button(label: string) {
  const result = [...document.querySelectorAll('button')].find(node => node.textContent === label || node.getAttribute('aria-label') === label)
  expect(result, label).toBeTruthy()
  return result!
}
async function click(label: string) {
  await act(async () => button(label).click())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
}
async function paste(value: string) {
  await act(async () => page.getByRole('textbox', { name: '角色卡全文' }).fill(value))
}

beforeEach(async () => {
  vi.clearAllMocks()
  extractedMaterials.length = 0
  project.sessionLease = `lease-${++testLease}`
  invoke = vi.fn().mockResolvedValue(null)
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn() } })
  start = vi.fn<ReturnType<typeof useWorkflowStore.getState>['startWorkflow']>().mockResolvedValue('failed-run')
  useLocaleStore.setState({ locale: 'zh-CN', initialized: true })
  useProjectStore.setState({ currentProject: project })
  setActiveProjectSessionContext({ projectId: project.id, projectPath: project.path, leaseId: project.sessionLease! })
  useLLMStore.setState({ models: [model], defaultModelId: model.id })
  useWorkflowStore.setState({ startWorkflow: start, history: [], getResourceConflict: () => null })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<CharacterCardImportButton projectKey={project.path} />))
  await click('粘贴 / 导入角色卡')
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useProjectStore.setState(originals.project)
  useLocaleStore.setState(originals.locale)
  useLLMStore.setState(originals.llm)
  useWorkflowStore.setState(originals.workflow)
  vi.restoreAllMocks()
})

describe('角色卡导入入口', () => {
  it('发送前需同意，返回后保留全文且不启动工作流', async () => {
    await paste('姓名：林舟\n背景：旧港调查员')
    await click('AI 提取并预览')
    expect(document.body.textContent).toContain(model.baseUrl)
    await click('返回')
    expect(start).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')?.value).toContain('旧港调查员')
  })

  it('使用已有提取工作流与逐步确认，失败不丢失粘贴内容', async () => {
    await paste('姓名：林舟')
    await click('AI 提取并预览')
    await click('发送并提取')
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      generationModelId: model.id,
      projectSession: { projectId: project.id, projectPath: project.path, leaseId: project.sessionLease },
      steps: [expect.objectContaining({ name: { key: 'planning.generate-character-candidates' } }), expect.objectContaining({ name: { key: 'planning.confirm-character-cards' } })],
    }), true)
    expect(document.querySelector('textarea')?.value).toBe('姓名：林舟')
  })

  it.each([
    { uiLocale: 'en-US', writingLanguage: 'zh-CN', fileName: '粘贴的角色卡.txt', extract: 'Extract and preview with AI', send: 'Send and extract' },
    { uiLocale: 'zh-CN', writingLanguage: 'en-US', fileName: 'Pasted character cards.txt', extract: 'AI 提取并预览', send: '发送并提取' },
  ] as const)('界面 $uiLocale、作品 $writingLanguage：粘贴材料按作品写作语言命名后送去提取', async ({ uiLocale, writingLanguage, fileName, extract, send }) => {
    await paste('姓名：林舟')
    await act(async () => {
      useLocaleStore.setState({ locale: uiLocale })
      useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, writingLanguage } } })
    })
    await click(extract)
    await click(send)
    expect(extractedMaterials).toEqual([[{ fileName, text: '姓名：林舟' }]])
  })

  it('按规划环节指定的模型征求同意并发送', async () => {
    useLLMStore.setState({ models: [model, planner], defaultModelId: model.id, stageModelIds: { planning: planner.id } })
    await paste('姓名：林舟')
    await click('AI 提取并预览')
    expect(document.body.textContent).toContain(planner.baseUrl)
    expect(document.body.textContent).not.toContain(model.baseUrl)
    await click('发送并提取')
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ generationModelId: planner.id }), true)
  })

  it('没有模型时给出设置指引并保留输入', async () => {
    useLLMStore.setState({ models: [], defaultModelId: null })
    await paste('姓名：林舟')
    await click('AI 提取并预览')
    expect(document.body.textContent).toContain('设置 → AI 模型')
    expect(start).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')?.value).toBe('姓名：林舟')
  })

  it.each([
    { interfaceLocale: 'zh-CN', locale: 'zh-CN', extract: 'AI 提取并预览', path: (settings: string, models: string) => `${settings} → ${models}` },
    { interfaceLocale: 'en-US', locale: 'en-US', extract: 'Extract and preview with AI', path: (settings: string, models: string) => `${settings} → ${models}` },
    { interfaceLocale: 'ja-JP', locale: 'en-US', extract: 'AIで抽出・プレビュー', path: (settings: string, models: string) => `「${settings}」→「${models}」` },
  ] as const)('界面 $interfaceLocale 没有模型时，指引用设置里实际显示的入口名', async ({ interfaceLocale, locale, extract, path }) => {
    const warning = vi.spyOn(toast, 'warning').mockImplementation(() => {})
    useLLMStore.setState({ models: [], defaultModelId: null })
    await paste('姓名：林舟')
    await act(async () => useLocaleStore.setState({ interfaceLocale, locale }))
    await click(extract)
    const modelsPage = SETTINGS_PAGES.find(spec => spec.id === 'llm')!
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(path(selectCopy(interfaceLocale, '设置', 'Settings', '設定'), selectCopy(interfaceLocale, ...modelsPage.name))))
    expect(start).not.toHaveBeenCalled()
  })

  it('确认外发时导航离开，回来后仍恢复粘贴内容和已选文件', async () => {
    invoke.mockImplementation((channel: string) => Promise.resolve(channel === 'dialog:select-knowledge-files'
      ? [{ grantId: 'grant', displayName: '角色.txt' }]
      : { success: true, content: '姓名：林舟' }))
    await paste('姓名：江澜')
    await click('选择文件')
    await click('AI 提取并预览')
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<CharacterCardImportButton projectKey={project.path} />))
    await click('粘贴 / 导入角色卡')
    expect(document.querySelector('textarea')?.value).toBe('姓名：江澜')
    expect(document.body.textContent).toContain('角色.txt')
  })

  it('文件读取期间同路径项目重新打开，不将旧文件带入新会话', async () => {
    let resolve!: (result: { success: true; content: string }) => void
    const reopenedLease = `${project.sessionLease}-reopened`
    invoke.mockImplementation((channel: string) => channel === 'dialog:select-knowledge-files'
      ? Promise.resolve([{ grantId: 'grant', displayName: '旧项目私有角色.txt' }])
      : new Promise(done => { resolve = done }))
    await paste('姓名：旧项目角色')
    await click('选择文件')
    await act(async () => {
      setActiveProjectSessionContext({ projectId: project.id, projectPath: project.path, leaseId: reopenedLease })
      useProjectStore.setState({ currentProject: { ...project, sessionLease: reopenedLease } })
      resolve({ success: true, content: '旧项目内容' })
    })
    await click('粘贴 / 导入角色卡')
    expect(document.body.textContent).not.toContain('旧项目私有角色.txt')
    expect(document.querySelector('textarea')?.value).toBe('')
    expect(start).not.toHaveBeenCalled()
  })

  it('文件选择只读取授权文件，不自动发送；提取成功后清空临时输入', async () => {
    invoke.mockImplementation((channel: string) => Promise.resolve(channel === 'dialog:select-knowledge-files'
      ? [{ grantId: 'grant', displayName: '角色.txt' }]
      : { success: true, content: '姓名：林舟' }))
    await paste('姓名：林舟')
    await click('选择文件')
    expect(document.body.textContent).toContain('角色.txt')
    expect(start).not.toHaveBeenCalled()
    start.mockImplementation(async () => {
      useWorkflowStore.setState({ history: [{ id: 'ok', status: 'completed' } as ReturnType<typeof useWorkflowStore.getState>['history'][number]] })
      return 'ok'
    })
    await click('AI 提取并预览')
    await click('发送并提取')
    expect(start).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<CharacterCardImportButton projectKey={project.path} />))
    await click('粘贴 / 导入角色卡')
    expect(document.body.textContent).not.toContain('角色.txt')
    expect(document.querySelector('textarea')?.value).toBe('')
  })

  it('全部暂不采用后保留粘贴原文并准确提示未写入角色', async () => {
    const warning = vi.spyOn(toast, 'warning').mockImplementation(() => {})
    const success = vi.spyOn(toast, 'success').mockImplementation(() => {})
    await paste('姓名：未采用的林舟')
    start.mockImplementation(async () => {
      useWorkflowStore.setState({ history: [{ id: 'kept', status: 'completed',
        characterProposalChoices: { proposalBatchId: 'batch', revision: 0, relationships: [],
          selections: [{ selectionKey: 'candidate', action: 'keep-unresolved' }] },
      } as unknown as ReturnType<typeof useWorkflowStore.getState>['history'][number]] })
      return 'kept'
    })
    await click('AI 提取并预览')
    await click('发送并提取')
    await vi.waitFor(() => expect(document.querySelector('textarea')?.value).toBe('姓名：未采用的林舟'))
    expect(warning).toHaveBeenCalledWith('未采用任何角色，输入内容已保留。')
    expect(success).not.toHaveBeenCalled()
  })

  it('旧任务完成时不会清空重挂载后编辑的新草稿', async () => {
    let resolveRun!: (runId: string) => void
    start.mockImplementation(() => new Promise(resolve => { resolveRun = resolve }))
    invoke.mockImplementation((channel: string) => Promise.resolve(channel === 'dialog:select-knowledge-files'
      ? [{ grantId: 'grant', displayName: '新角色.txt' }]
      : { success: true, content: '姓名：林舟' }))
    await paste('姓名：旧角色')
    await click('AI 提取并预览')
    await click('发送并提取')
    expect(start).toHaveBeenCalledOnce()

    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => root.render(<CharacterCardImportButton projectKey={project.path} />))
    await click('粘贴 / 导入角色卡')
    await paste('姓名：新角色')
    await click('选择文件')

    useWorkflowStore.setState({ history: [{ id: 'completed-run', status: 'completed' } as ReturnType<typeof useWorkflowStore.getState>['history'][number]] })
    await act(async () => resolveRun('completed-run'))
    await vi.waitFor(() => expect(document.querySelector('textarea')?.value).toBe('姓名：新角色'))
    expect(document.body.textContent).toContain('新角色.txt')
  })

  it('日文界面从入口按钮打开导入弹窗并展示发送确认的模型与端点', async () => {
    await click('暂不导入')
    await act(async () => useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' }))
    await click('貼り付け／インポート')
    await act(async () => page.getByRole('textbox', { name: 'キャラクターカードの全文' }).fill('名前：林舟'))
    await click('AIで抽出・プレビュー')
    expect(document.body.textContent).toContain('AIでカードを抽出')
    expect(document.body.textContent).toContain(model.name)
    expect(document.body.textContent).toContain(model.baseUrl)
    await click('戻る')
    expect(start).not.toHaveBeenCalled()
    expect(document.querySelector('textarea')?.value).toBe('名前：林舟')
  })
})
