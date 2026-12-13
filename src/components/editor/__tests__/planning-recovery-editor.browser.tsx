import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BlueprintRecoveryDiagnostic, GenerationRecoveryContext } from '../../../shared/generation-owner-contract'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { plotOutlineConfirmedPrefix, plotOutlineRecoveryDraft, renderPlotOutlineRange } from '../../../shared/plot-outline-contract'
import type { ProjectData } from '../../../shared/ipc-channels'
import { openPlanningRecoveryDraft, registerEditorExitSaveHandler, saveDirtyEditorChangesForExit, useEditorStore } from '../../../stores/editor-store'
import { useProjectStore } from '../../../stores/project-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { useLLMStore } from '../../../stores/llm-store'
import { globalEventBus } from '../../../shared/event-bus'
import ArchFileViewer from '../ArchFileViewer'
import StageArchitecture from '../../stage/architecture/StageArchitecture'
import StageBlueprint from '../../stage/blueprint/StageBlueprint'
import RunSheet from '../../stage/run/RunSheet'
import BlueprintRecovery from '../../stage/blueprint/BlueprintRecovery'
import StageWorkspace from '../../stage/StageWorkspace'

const session = { projectId: 'recovery-project', leaseId: 'lease-1', projectPath: 'C:\\synthetic\\planning-recovery' }
const handle = { projectId: session.projectId, epoch: 'epoch-original', rootActionId: 'root-1', runId: 'run-1' }
const project: ProjectData = {
  id: session.projectId, sessionLease: session.leaseId, name: 'Recovery', path: session.projectPath,
  novelConfig: { genre: '', subGenre: '', targetAudience: '', totalChapters: 3, wordsPerChapter: 2000,
    plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '' },
  characterStates: '', createdAt: '', updatedAt: '',
}
const sourceExpected = { synopsis: '', premise: '原前提', charactersArch: '', worldbuilding: '', genre: '', totalChapters: 3,
  wordsPerChapter: 2000, writingLanguage: 'zh-CN' as const, plotStructure: 'three_act', narrativePov: 'third_limited', globalGuidance: '' }
function fixture(kind: 'outline' | 'blueprint'): GenerationRecoveryContext {
  const common: GenerationRecoveryContext = {
    modelId: 'model', handle, operation: kind === 'outline' ? 'generate-plot-outline' : 'generate-directory', authorInputs: [],
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [], composition: null,
    lastCompositionFinishReason: 'length', attemptedPurposes: ['normal', 'compact'], draftSave: { kind: 'absent' },
    planningContinuation: { sourceHandle: handle, remainingRange: { from: 1, to: 3 }, targetUnits: 600, state: 'ready' },
  }
  if (kind === 'blueprint') return { ...common, blueprintRecovery: { sourceHandle: handle, leaseEpoch: session.leaseId,
    draft: '[{"chapterNumber":1,"title":"未完成', editRange: { from: 1, to: 3 }, writeState: 'ready', saved: null } }
  return { ...common, plotOutline: { protocol: 'chapter-outline-v3', range: { from: 1, to: 3 }, content: { maxAttemptsPerChapter: 2 },
    targetUnits: 600, cursor: { kind: 'stopped', chapterNumber: 1, reason: 'attempts-exhausted' }, sourceExpected: { ...sourceExpected },
    confirmedPrefix: '', composition: null },
  plotOutlineRecovery: { sourceHandle: handle, leaseEpoch: session.leaseId, draft: '# 情节大纲\n\n## 第1章：未完成\n', completeChapters: [], writeState: { kind: 'ready' }, saved: null, inFormalOutline: false, rejectedReply: null } }
}
const blueprintText = JSON.stringify([{ chapterNumber: 1, title: '雨夜', role: '建置', purpose: '寻找证据', keyEvents: '找到信件',
  characters: ['沈砺'], relationships: [], suspenseHook: '信封有新线索', userGuidance: '保留作者指示', notes: '作者笔记', notesUpdatedAt: '2026-10-04T00:00:00Z' }])
let root: Root
let container: HTMLDivElement
let context: GenerationRecoveryContext
let invoke: ReturnType<typeof vi.fn>
let rejectSave: string | undefined
let pendingSave: (() => Promise<unknown>) | undefined
let savedPayload: unknown
let showCandidate: boolean
const initialEditor = useEditorStore.getState()
const initialProject = useProjectStore.getState()
const initialWorkflow = useWorkflowStore.getState()
const initialLLM = useLLMStore.getState()
;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
beforeEach(() => {
  context = fixture('outline'); rejectSave = undefined; pendingSave = undefined; savedPayload = undefined; showCandidate = false
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: project })
  useWorkflowStore.setState({ activeRuns: [], history: [] })
  useLLMStore.setState({ models: [{ id: 'model', purposes: ['generation'] }] as never, defaultModelId: 'model' })
  useLocaleStore.setState({ locale: 'zh-CN', initialized: true })
  setActiveProjectSessionContext(session)
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'generation:read-context') return context
    if (channel === 'db:project-core-synopsis-commit' || channel === 'db:blueprint-commit-range') {
      savedPayload = args[0]
      if (pendingSave) return pendingSave()
      return rejectSave ? { success: false, failure: { code: rejectSave } } : { success: true }
    }
    if (channel === 'db:project-core-get') return { ...sourceExpected, title: 'Recovery', synopsis: '完整大纲'.repeat(30), premise: '完整故事前提'.repeat(20), worldbuilding: '世界设定'.repeat(20) }
    if (channel === 'generation:list') return showCandidate ? [{ handle, status: 'failed', artifacts: [], candidates: [] }] : []
    if (channel === 'generation:list-recovery') return { planning: showCandidate ? [context] : [], editors: [], reviews: [], batches: [], drafts: [], partial: false }
    if (channel === 'generation:find-blueprint-recovery') return showCandidate && context.blueprintRecovery ? context : null
    if (channel === 'db:recovery-candidate-list') return []
    if (channel === 'skills:list-user' || channel === 'db:blueprint-get-all') return []
    if (channel === 'fs:check-exists') return false
    if (channel === 'fs:read-json') return { success: true, data: showCandidate ? { synopsis_incomplete: true, synopsis_generation_handle: handle } : {} }
    if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
    if (channel === 'db:character-roster-read') return { status: 'ready', renderedMarkdown: '沈砺', entries: [] }
    if (channel === 'db:character-get-all') return [{ id: 'character-1', name: '沈砺' }]
    if (channel === 'db:draft-authority-sequence') return { status: 'empty', lastChapterNumber: 0, nextChapterNumber: 1, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) }
    if (channel === 'generation:restart') throw new Error('RESTART_BOUNDARY_OBSERVED')
    throw new Error(`Unexpected IPC ${channel}`)
  })
  Object.assign(window, { aiNovelAPI: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn() } })
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount()); container.remove()
  useEditorStore.getState().clearTabs()
  useEditorStore.setState(initialEditor); useProjectStore.setState(initialProject); useWorkflowStore.setState(initialWorkflow)
  useLLMStore.setState(initialLLM)
  setActiveProjectSessionContext(null); Reflect.deleteProperty(window, 'aiNovelAPI'); vi.restoreAllMocks()
})
async function render(kind: 'outline' | 'blueprint') {
  openPlanningRecoveryDraft(context, session.projectPath, '恢复稿')
  const tab = useEditorStore.getState().tabs[0]
  await act(async () => root.render(kind === 'outline'
    ? <ArchFileViewer tabId={tab.id} filePath="ai-novel://core/synopsis" projectKey={session.projectPath} content={tab.content ?? ''} savedContent={tab.savedContent ?? ''} />
    : <BlueprintRecovery tab={tab} projectKey={session.projectPath} />))
  await vi.waitFor(() => expect(container.querySelector('.cm-editor')).not.toBeNull())
}
function editor(): EditorView {
  const element = container.querySelector<HTMLElement>('.cm-editor')
  const view = element && EditorView.findFromDOM(element)
  if (!view) throw new Error('Missing editor')
  return view
}
async function edit(value: string) { await act(async () => { const view = editor(); view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } }) }) }
function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent === label)
  if (!found) throw new Error(`Missing button ${label}`)
  return found
}
async function setEnd(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="number"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function noModel() { expect(invoke.mock.calls.some(([channel]) => channel === 'generation:execute' || channel === 'generation:begin' || channel === 'generation:restart')).toBe(false) }

describe('planning recovery editors', () => {
  it('日文界面保存恢复大纲失败时写明「復元したアウトラインの保存」', async () => {
    const original = useLocaleStore.getState()
    onTestFinished(() => useLocaleStore.setState(original))
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    await render('outline')
    await edit(renderPlotOutlineRange('## 第1章：雨夜\n找到信件。', { from: 1, to: 1 }, sourceExpected))
    pendingSave = async () => ({ success: false })
    await act(async () => button('復元したアウトラインを保存').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('復元したアウトラインの保存に失敗しました。もう一度お試しください。')
  })

  it('日文界面的蓝图恢复页用日文单位写每章目标', async () => {
    const original = useLocaleStore.getState()
    onTestFinished(() => useLocaleStore.setState(original))
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    await render('blueprint')
    await vi.waitFor(() => expect(container.textContent).toContain('1章あたりの目標は600字です。'))
    expect(container.textContent).not.toContain('600characters')
  })

  it('新外壳里蓝图恢复稿标签打开纸墨恢复页：保存终点、保存与继续两个按钮、原始候选，保存只按作者选的终点写入', async () => {
    context = fixture('blueprint')
    openPlanningRecoveryDraft(context, session.projectPath, '蓝图恢复稿')
    await act(async () => root.render(<StageWorkspace library={false} focus={false} />))
    await vi.waitFor(() => expect(container.querySelector('.cm-editor')).not.toBeNull())
    const page = container.querySelector('[aria-label="蓝图恢复"]')!
    expect(page.querySelector('h1')?.textContent).toBe('补齐中断的蓝图')
    expect(page.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('1')
    expect(page.querySelector('details pre')?.textContent).toBe(context.blueprintRecovery!.draft)
    expect(button('继续生成缺少的章节').disabled).toBe(false)
    await edit(blueprintText)
    await act(async () => button('保存恢复蓝图').click())
    expect(savedPayload).toMatchObject({ mode: 'replace-range', startChapter: 1, endChapter: 1 })
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: blueprintText, dirty: false })
    noModel()
  })
  it('恢复稿解析不出模型原值、作者清空一项时，保存后说明哪章哪些衔接项保留了库里已定的值、去哪里改', async () => {
    context = fixture('blueprint')
    await render('blueprint')
    const [chapter] = JSON.parse(blueprintText)
    await edit(JSON.stringify([{ ...chapter, startState: '雨夜开场', endState: '作者改的终点' }]))
    pendingSave = async () => ({ success: true, receipt: { snapshot: [{ ...chapter,
      startState: '雨夜开场', endState: '库里定好的终点', povCharacter: '沈砺' }] } })
    await act(async () => button('保存恢复蓝图').click())
    const keptText = () => [...container.querySelectorAll('.pi-notice')]
      .find(item => item.querySelector('.pi-notice-title')?.textContent === '这些衔接项保留了原先定好的内容')
      ?.querySelector('.pi-notice-text')?.textContent
    expect(keptText()).toBe('本章终点：第 1 章；视角人物：第 1 章。要改请到章节蓝图的「前后衔接与视角」里改。')
    await act(async () => root.render(null))
    const tab = useEditorStore.getState().tabs[0]
    await act(async () => root.render(<BlueprintRecovery tab={tab} projectKey={session.projectPath} />))
    await vi.waitFor(() => expect(container.textContent).toContain('本次恢复已保存'))
    expect(keptText(), '切走再切回恢复页，提示仍在').toBe('本章终点：第 1 章；视角人物：第 1 章。要改请到章节蓝图的「前后衔接与视角」里改。')
  })

  it('模型原值能解析且非空、作者把它清空时，库里已定的值保留并提示', async () => {
    context = fixture('blueprint')
    const [chapter] = JSON.parse(blueprintText)
    context = { ...context, blueprintRecovery: { ...context.blueprintRecovery!, draft: JSON.stringify([{ ...chapter, endState: '模型写的终点' }]) } }
    await render('blueprint')
    await edit(blueprintText)
    pendingSave = async () => ({ success: true, receipt: { snapshot: [{ ...chapter, endState: '库里定好的终点' }] } })
    await act(async () => button('保存恢复蓝图').click())
    await vi.waitFor(() => expect(container.textContent).toContain('本章终点：第 1 章。要改请到章节蓝图的「前后衔接与视角」里改。'))
  })

  it('多章都保留了同一项时，按衔接项归并章号，提示长度不随章数逐章变长', async () => {
    context = fixture('blueprint')
    await render('blueprint')
    const [chapter] = JSON.parse(blueprintText)
    const chapters = [1, 2, 3].map(chapterNumber => ({ ...chapter, chapterNumber, endState: `作者改的第${chapterNumber}章终点` }))
    await edit(JSON.stringify(chapters))
    await setEnd('3')
    pendingSave = async () => ({ success: true, receipt: { snapshot: chapters.map(item => ({ ...item, endState: `库里第${item.chapterNumber}章终点` })) } })
    await act(async () => button('保存恢复蓝图').click())
    await vi.waitFor(() => expect(container.textContent).toContain('本章终点：第 1、2、3 章。要改请到章节蓝图的「前后衔接与视角」里改。'))
  })

  it('模型没写、作者也没动的衔接项被库里的值补上，作者自己改的值照写入时，保存后不提示保留', async () => {
    context = fixture('blueprint')
    const [chapter] = JSON.parse(blueprintText)
    context = { ...context, blueprintRecovery: { ...context.blueprintRecovery!, draft: blueprintText } }
    await render('blueprint')
    await edit(JSON.stringify([{ ...chapter, endState: '作者新写的终点' }]))
    pendingSave = async () => ({ success: true, receipt: { snapshot: [{ ...chapter,
      endState: '作者新写的终点', povCharacter: '沈砺' }] } })
    await act(async () => button('保存恢复蓝图').click())
    await vi.waitFor(() => expect(container.textContent).toContain('本次恢复已保存'))
    expect(container.textContent).not.toContain('保留了原先定好的内容')
  })

  it('蓝图恢复页打开时读不出恢复上下文：提示给通用说明，主进程原文不进提示', async () => {
    context = fixture('blueprint')
    openPlanningRecoveryDraft(context, session.projectPath, '蓝图恢复稿')
    const plain = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:read-context') throw new Error('恢复上下文读取失败')
      return plain(channel, ...args)
    })
    const tab = useEditorStore.getState().tabs[0]
    await act(async () => root.render(<BlueprintRecovery tab={tab} projectKey={session.projectPath} />))
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe('出了意外问题，暂时说不清原因。请再试一次。'))
    noModel()
  })
  it('英文界面下保存恢复蓝图被拒、又没带原因时，提示也是英文', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    context = fixture('blueprint')
    await render('blueprint')
    await edit(blueprintText)
    pendingSave = async () => ({ success: false })
    await act(async () => button('Save recovered blueprints').click())
    const alert = await vi.waitFor(() => {
      const found = container.querySelector('[role="alert"]')?.textContent
      expect(found).toBeTruthy()
      return found!
    })
    expect(alert).toBe('Could not save the recovered blueprints. Something unexpected went wrong. Try again.')
    expect(useEditorStore.getState().tabs[0].dirty).toBe(true)
    noModel()
  })
  it('英文界面下恢复稿不合蓝图格式时，按英文说明哪个字段出了什么问题，不带中文诊断前缀（#474）', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    context = fixture('blueprint')
    await render('blueprint')
    await edit(JSON.stringify([{ ...JSON.parse(blueprintText)[0], relationships: undefined }]))
    await act(async () => button('Save recovered blueprints').click())
    const alert = await vi.waitFor(() => {
      const found = container.querySelector('[role="alert"]')?.textContent
      expect(found).toBeTruthy()
      return found!
    })
    expect(alert).toMatch(/relationships/u)
    expect(alert).toMatch(/missing/iu)
    expect(alert).not.toMatch(/\p{Script=Han}/u)
    expect(savedPayload).toBeUndefined()
  })
  it('英文界面下主进程拒绝保存时，提示只给英文说明（#474）', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    context = fixture('blueprint')
    await render('blueprint')
    await edit(blueprintText)
    rejectSave = 'BLUEPRINT_WRITE_FAILED'
    await act(async () => button('Save recovered blueprints').click())
    const alert = await vi.waitFor(() => {
      const found = container.querySelector('[role="alert"]')?.textContent
      expect(found).toBeTruthy()
      return found!
    })
    expect(alert).toMatch(/^Could not save the recovered blueprints/u)
    expect(alert).not.toMatch(/\p{Script=Han}/u)
  })
  it('英文界面下读恢复上下文被主进程以错误码拒绝时，不露 Electron 通道前缀与原码（#474）', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    context = fixture('blueprint')
    openPlanningRecoveryDraft(context, session.projectPath, 'Blueprint recovery')
    const plain = invoke.getMockImplementation() as (channel: string, ...args: unknown[]) => Promise<unknown>
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'generation:read-context') throw new Error("Error invoking remote method 'generation:read-context': Error: GENERATION_PROJECT_SESSION_STALE")
      return plain(channel, ...args)
    })
    const tab = useEditorStore.getState().tabs[0]
    await act(async () => root.render(<BlueprintRecovery tab={tab} projectKey={session.projectPath} />))
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/switched or reopened/iu))
    expect(container.querySelector('[role="alert"]')?.textContent).not.toMatch(/Error invoking|GENERATION_/u)
  })

  it.each(['button', 'workflow'] as const)('reports a rejected recovery refresh from %s', async source => {
    await render('outline')
    invoke.mockRejectedValueOnce(new Error('Recovery context reload failed'))
    await act(async () => {
      if (source === 'button') {
        container.querySelector<HTMLButtonElement>('button[title="重新读取恢复状态"]')!.click()
      } else {
        globalEventBus.emit('WORKFLOW_COMPLETE', { type: 'architecture_generation', projectPath: session.projectPath, projectSession: session, runId: 'completed-recovery' })
      }
    })
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe('出了意外问题，暂时说不清原因。请再试一次。'))
    noModel()
  })

  it('reports a blueprint resource conflict without adding a failed continuation', async () => {
    context = fixture('blueprint')
    await render('blueprint')
    await act(async () => useWorkflowStore.setState({ activeRuns: [{
      id: 'running-blueprint', type: 'directory', title: '正在生成蓝图', status: 'running',
      projectPath: session.projectPath, projectSession: session, resourceKeys: ['blueprints'],
      writingLanguage: 'zh-CN', uiLocale: 'zh-CN', currentStepIndex: 0, steps: [], createdAt: '',
    }] }))
    await act(async () => button('继续生成缺少的章节').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('正在生成蓝图')
    expect(useWorkflowStore.getState().history).toHaveLength(0)
    noModel()
  })

  for (const language of ['zh-CN', 'en-US'] as const) {
    for (const keepTail of [true, false]) {
      it(`outline author tail ${language} saves an author-completed chapter with ${keepTail ? 'old' : 'deleted'} machine progress`, async () => {
        const english = language === 'en-US'
        const title = english ? '# Plot Outline' : '# 情节大纲'
        const body = english ? '## Chapter 1: Rain\nThe author keeps every clue.\n\n> Author note: preserve this quotation.' : '## 第1章：雨夜\n作者保留每一条线索。\n\n> 作者笔记：保留这段引文。'
        const authored = english ? '## Chapter 2: Dawn\nThe author finishes this chapter.' : '## 第2章：黎明\n作者自己写完这一章。'
        const oldTail = english ? '> This outline covers chapters 1-1 of 3; the remaining chapters will be generated in later batches.' : '> 本大纲已覆盖至第 1 章（全书 3 章），其余章节将在后续批次继续生成。'
        const newTail = english ? '> This outline covers chapters 1-2 of 3; the remaining chapters will be generated in later batches.' : '> 本大纲已覆盖至第 2 章（全书 3 章），其余章节将在后续批次继续生成。'
        context = fixture('outline')
        if (!context.plotOutline || !context.plotOutlineRecovery) throw new Error('Missing outline fixture')
        context.plotOutline.sourceExpected.writingLanguage = language
        context.plotOutline.composition = { algorithm: 'chapter-outline-v3', text: body, textHash: 'a'.repeat(64), artifactIds: ['chapter-1'], sources: [], chapters: [{ chapterNumber: 1, artifactIds: ['chapter-1'], textHash: 'a'.repeat(64) }] }
        context.plotOutline.cursor = { kind: 'stopped', chapterNumber: 2, reason: 'attempts-exhausted' }
        context.plotOutlineRecovery.completeChapters = [1]
        const prefix = `${title}\n\n${body}`
        context.plotOutlineRecovery.draft = `${prefix}\n\n${oldTail}`
        await render('outline')
        await edit(`${prefix}\n\n${authored}` + (keepTail ? `\n\n${oldTail}` : ''))
        await setEnd('2')
        await act(async () => button('保存恢复大纲').click())
        const expected = `${prefix}\n\n${authored}\n\n${newTail}`
        expect(savedPayload).toMatchObject({ synopsis: expected, expected: context.plotOutline.sourceExpected, authorRecovery: { committedRange: { from: 1, to: 2 } } })
        expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: expected, savedContent: expected, dirty: false })
        expect(editor().state.doc.toString()).toBe(expected)
        await act(async () => editor().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })))
        expect(invoke.mock.calls.filter(([name]) => name === 'db:project-core-synopsis-commit')).toHaveLength(1)
        noModel()
      })
    }
  }
  it('作者在自己补的第 2 章末尾写了一行第 3 章的说明句、保存到第 2 章：作者那一行逐字保留，文末补第 2 章的说明', async () => {
    context = fixture('outline')
    if (!context.plotOutline || !context.plotOutlineRecovery) throw new Error('Missing outline fixture')
    context.plotOutline.sourceExpected.totalChapters = 4
    const note = (n: number) => `> 本大纲已覆盖至第 ${n} 章（全书 4 章），其余章节将在后续批次继续生成。`
    const prefix = '# 情节大纲\n\n## 第1章：雨夜\n作者保留每一条线索。'
    context.plotOutline.composition = { algorithm: 'chapter-outline-v3', text: '## 第1章：雨夜\n作者保留每一条线索。', textHash: 'a'.repeat(64), artifactIds: ['chapter-1'], sources: [], chapters: [{ chapterNumber: 1, artifactIds: ['chapter-1'], textHash: 'a'.repeat(64) }] }
    context.plotOutline.cursor = { kind: 'stopped', chapterNumber: 2, reason: 'attempts-exhausted' }
    context.plotOutlineRecovery.completeChapters = [1]
    context.plotOutlineRecovery.draft = `${prefix}\n\n${note(1)}`
    await render('outline')
    await edit(`${prefix}\n\n## 第2章：黎明\n作者自己写完这一章。\n\n${note(3)}`)
    await setEnd('2')
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toMatchObject({ synopsis: `${prefix}\n\n## 第2章：黎明\n作者自己写完这一章。\n\n${note(3)}\n\n${note(2)}`, authorRecovery: { committedRange: { from: 1, to: 2 } } })
    noModel()
  })
  it('末章末尾抄了第 1 章的说明、终点选大纲现有最后一章原样保存：抄录逐字保留，文末补终点的说明（#1167）', async () => {
    context = fixture('outline')
    if (!context.plotOutline || !context.plotOutlineRecovery) throw new Error('Missing outline fixture')
    const note = (n: number) => `> 本大纲已覆盖至第 ${n} 章（全书 6 章），其余章节将在后续批次继续生成。`
    const chapter = (n: number, who: string) => `## 第${n}章：${who}${n}\n${who}写的第${n}章。`
    const synopsis = ['# 情节大纲', chapter(1, 'AI'), chapter(2, 'AI'), chapter(3, 'AI'), note(3), chapter(4, '作者'), chapter(5, '作者'), note(1)].join('\n\n')
    const outline = context.plotOutline
    outline.sourceExpected = { ...outline.sourceExpected, synopsis, totalChapters: 6 }
    outline.range = { from: 4, to: 5 }
    outline.confirmedPrefix = plotOutlineConfirmedPrefix(outline.sourceExpected, outline.range)
    outline.composition = { algorithm: 'chapter-outline-v3', text: chapter(4, '新'), textHash: 'a'.repeat(64), artifactIds: ['chapter-4'], sources: [], chapters: [{ chapterNumber: 4, artifactIds: ['chapter-4'], textHash: 'a'.repeat(64) }] }
    outline.cursor = { kind: 'stopped', chapterNumber: 5, reason: 'attempts-exhausted' }
    context.plotOutlineRecovery.completeChapters = [4]
    const draft = plotOutlineRecoveryDraft(outline)
    context.plotOutlineRecovery.draft = draft
    await render('outline')
    await setEnd('5')
    await act(async () => button('保存恢复大纲').click())
    expect(draft.endsWith(`${chapter(5, '作者')}\n\n${note(1)}`)).toBe(true)
    expect(savedPayload).toMatchObject({ synopsis: `${draft}\n\n${note(5)}`, authorRecovery: { committedRange: { from: 4, to: 5 } } })
    noModel()
  })
  it('生成中打开恢复稿、之后又写好一章才停下：作者在打开时的恢复稿里补第 2 章后保存，换掉的是打开时文末那条说明', async () => {
    context = fixture('outline')
    if (!context.plotOutline || !context.plotOutlineRecovery) throw new Error('Missing outline fixture')
    const note = (n: number) => `> 本大纲已覆盖至第 ${n} 章（全书 4 章），其余章节将在后续批次继续生成。`
    const chapter = (n: number, who: string) => `## 第${n}章：${who}${n}\n${who}写的第${n}章。`
    const composed = (...ns: number[]) => ({ algorithm: 'chapter-outline-v3' as const, text: ns.map(n => chapter(n, '新')).join('\n\n'), textHash: 'a'.repeat(64), artifactIds: ns.map(n => `chapter-${n}`), sources: [],
      chapters: ns.map(chapterNumber => ({ chapterNumber, artifactIds: [`chapter-${chapterNumber}`], textHash: 'a'.repeat(64) })) })
    context.plotOutline.sourceExpected.totalChapters = 4
    context.plotOutline.range = { from: 1, to: 4 }
    const opening = structuredClone(context)
    opening.plotOutline!.composition = composed(1)
    opening.plotOutline!.cursor = { kind: 'request', chapterNumber: 2, attempt: 'normal' }
    opening.plotOutlineRecovery!.completeChapters = [1]
    opening.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'in-flight' }
    opening.plotOutlineRecovery!.draft = plotOutlineRecoveryDraft(opening.plotOutline!)
    expect(opening.plotOutlineRecovery!.draft).toBe(`# 情节大纲\n\n${chapter(1, '新')}\n\n${note(1)}`)
    context.plotOutline.composition = composed(1, 2)
    context.plotOutline.cursor = { kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' }
    context.plotOutlineRecovery.completeChapters = [1, 2]
    context.plotOutlineRecovery.draft = plotOutlineRecoveryDraft(context.plotOutline)
    openPlanningRecoveryDraft(opening, session.projectPath, '恢复稿')
    const tab = useEditorStore.getState().tabs[0]
    await act(async () => root.render(<ArchFileViewer tabId={tab.id} filePath="ai-novel://core/synopsis" projectKey={session.projectPath} content={tab.content ?? ''} savedContent={tab.savedContent ?? ''} />))
    await vi.waitFor(() => expect(container.querySelector('.cm-editor')).not.toBeNull())
    await edit(`# 情节大纲\n\n${chapter(1, '新')}\n\n${chapter(2, '作者')}\n\n${note(1)}`)
    await setEnd('2')
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toMatchObject({ synopsis: `# 情节大纲\n\n${chapter(1, '新')}\n\n${chapter(2, '作者')}\n\n${note(2)}`, authorRecovery: { committedRange: { from: 1, to: 2 } } })
    noModel()
  })
  it('outline author tail preserves an edited quotation instead of treating it as machine progress', async () => {
    context = fixture('outline')
    const authored = '# 情节大纲\n\n## 第1章：雨夜\n作者正文。\n\n> 本大纲已覆盖至第 2 章（全书 3 章），其余章节将在后续批次继续生成。作者要求保留。'
    await render('outline'); await edit(authored)
    await act(async () => button('保存恢复大纲').click())
    const expected = authored + '\n\n> 本大纲已覆盖至第 1 章（全书 3 章），其余章节将在后续批次继续生成。'
    expect(savedPayload).toMatchObject({ synopsis: expected })
    expect(editor().state.doc.toString()).toBe(expected)
    noModel()
  })
  it.each([false, true])('outline author tail retains the existing outside prefix and rejects changes=%s', async changed => {
    context = fixture('outline')
    if (!context.plotOutline || !context.plotOutlineRecovery) throw new Error('Missing outline fixture')
    const existing = '# 情节大纲\n\n## 第1章：原章\n不可改写的原文。\n\n> 本大纲已覆盖至第 1 章（全书 3 章），其余章节将在后续批次继续生成。'
    context.plotOutline.sourceExpected.synopsis = existing
    context.plotOutline.range = { from: 2, to: 3 }
    context.plotOutline.confirmedPrefix = '## 第1章：原章\n不可改写的原文。'
    context.plotOutlineRecovery.draft = '# 情节大纲\n\n## 第1章：原章\n不可改写的原文。\n\n## 第2章：恢复\n截断\n\n> 本大纲已覆盖至第 2 章（全书 3 章），其余章节将在后续批次继续生成。'
    await render('outline')
    const authored = '# 情节大纲\n\n## 第1章：原章\n' + (changed ? '被篡改的原文。' : '不可改写的原文。') + '\n\n## 第2章：恢复\n作者补齐的正文。'
    await edit(authored)
    await act(async () => button('保存恢复大纲').click())
    if (changed) {
      expect(savedPayload).toBeUndefined()
      expect(editor().state.doc.toString()).toBe(authored)
      expect(useEditorStore.getState().tabs[0].dirty).toBe(true)
    } else {
      expect(savedPayload).toMatchObject({ synopsis: authored + '\n\n> 本大纲已覆盖至第 2 章（全书 3 章），其余章节将在后续批次继续生成。' })
      expect(useEditorStore.getState().tabs[0].dirty).toBe(false)
    }
    noModel()
  })
  it.each([false, true])('outline author tail freezes canonical payload across lost ACK and later edits=%s', async laterEdit => {
    context = fixture('outline')
    await render('outline')
    const authored = '# 情节大纲\n\n## 第1章：雨夜\n作者补齐的正文。'
    const canonical = authored + '\n\n> 本大纲已覆盖至第 1 章（全书 3 章），其余章节将在后续批次继续生成。'
    await edit(authored)
    pendingSave = async () => { throw new Error('IPC_ACK_LOST_AFTER_COMMIT') }
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toMatchObject({ synopsis: canonical })
    const first = structuredClone(savedPayload)
    const later = authored + '\n作者在回包丢失后继续输入。'
    if (laterEdit) await edit(later)
    await act(async () => root.render(null))
    await render('outline')
    pendingSave = async () => ({ success: true })
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toEqual(first)
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: laterEdit ? later : canonical, savedContent: canonical, dirty: laterEdit })
    expect(editor().state.doc.toString()).toBe(laterEdit ? later : canonical)
    noModel()
  })
  it.each([
    { kind: 'retired', code: 'GENERATION_BLUEPRINTS_CLEARED', reason: '蓝图已清空，旧恢复稿不能保存或续接' },
    { kind: 'invalid', code: 'GENERATION_DIRECTORY_PROGRESS_INVALID', reason: '蓝图生成进度校验失败，旧恢复稿不能保存或续接' },
    { kind: 'invalid', code: 'GENERATION_BLUEPRINT_AUTHOR_RECEIPT_INVALID', reason: '蓝图作者保存记录校验失败，旧恢复稿不能保存或续接' },
  ] satisfies (Omit<BlueprintRecoveryDiagnostic, 'runId'> & { reason: string })[])('unavailable blueprint $code keeps editable text without replaying a pending save', async diagnostic => {
    context = fixture('blueprint')
    await render('blueprint')
    const original = useEditorStore.getState().tabs[0].originalContent
    await edit(blueprintText)
    pendingSave = async () => { throw new Error('IPC_ACK_LOST_AFTER_COMMIT') }
    await act(async () => button('保存恢复蓝图').click())
    expect(useEditorStore.getState().tabs[0].planningSaveSnapshot?.status).toBe('pending')
    expect(invoke.mock.calls.filter(([name]) => name === 'db:blueprint-commit-range')).toHaveLength(1)
    if (!context.blueprintRecovery) throw new Error('Missing blueprint recovery')
    context = { ...context, planningContinuation: undefined, blueprintRecovery: {
      ...context.blueprintRecovery, writeState: 'unavailable', editRange: null, saved: null,
      diagnostic: { runId: handle.runId, kind: diagnostic.kind, code: diagnostic.code },
    } }
    await act(async () => root.render(null))
    await render('blueprint')
    expect(container.textContent).toContain(diagnostic.reason)
    expect(container.querySelector('details pre')?.textContent).toBe(original)
    expect(editor().state.doc.toString()).toBe(blueprintText)
    expect(button('保存恢复蓝图').disabled).toBe(true)
    expect(button('继续生成缺少的章节').disabled).toBe(true)
    const later = blueprintText + '\n作者保留的修改'
    await edit(later)
    const data = new DataTransfer()
    await act(async () => {
      const view = editor(); view.focus(); view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
      view.contentDOM.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(data.getData('text/plain')).toBe(later)
    await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow() })
    expect(invoke.mock.calls.filter(([name]) => name === 'db:blueprint-commit-range')).toHaveLength(1)
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: later, originalContent: original, dirty: true })
    noModel()
  })
  for (const kind of ['outline', 'blueprint'] as const) {
    const channel = kind === 'outline' ? 'db:project-core-synopsis-commit' : 'db:blueprint-commit-range'
    const validText = () => kind === 'outline' ? renderPlotOutlineRange('## 第1章：雨夜\n找到信件。', { from: 1, to: 1 }, sourceExpected) : blueprintText
    const recordAuthorReceipt = () => {
      context = structuredClone(context)
      const operationId = useEditorStore.getState().tabs[0].planningSaveOperationId
      if (!operationId) throw new Error('Missing operation ID')
      const receipt = { operationId, sourceHandle: handle, requestedRange: { from: 1, to: 3 }, committedRange: { from: 1, to: 1 }, remainingRange: { from: 2, to: 3 } }
      if (context.plotOutlineRecovery) {
        context.plotOutlineRecovery.saved = { ...receipt, kind: 'author-edit', synopsisHash: 'a'.repeat(64), payloadHash: 'b'.repeat(64), idempotent: false }
        context.plotOutlineRecovery.writeState = { kind: 'blocked', reason: 'author-saved' }
      }
      if (context.blueprintRecovery) {
        context.blueprintRecovery.saved = { ...receipt, kind: 'blueprint-author-edit', payloadHash: 'a'.repeat(64) }
        context.blueprintRecovery.writeState = 'author-saved'
        context.blueprintRecovery.editRange = { from: 2, to: 3 }
      }
      context.planningContinuation = { sourceHandle: handle, remainingRange: { from: 2, to: 3 }, targetUnits: 600, state: 'ready' }
    }
    const shortcutSave = async () => {
      await act(async () => editor().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })))
    }
    for (const retry of ['button', 'shortcut', 'exit', 'new-lease'] as const) {
      it(`${kind} lost save ACK retries frozen content after remount via ${retry}`, async () => {
        context = fixture(kind); await render(kind); await edit(validText())
        const original = useEditorStore.getState().tabs[0].originalContent
        let first: unknown
        pendingSave = async () => {
          first = structuredClone(savedPayload)
          recordAuthorReceipt()
          throw new Error('IPC_ACK_LOST_AFTER_COMMIT')
        }
        await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
        const later = validText().replace('找到信件', '找到新的信件')
        await edit(later)
        await act(async () => {
          const input = container.querySelector('input[type="number"]')
          if (!(input instanceof HTMLInputElement)) throw new Error('Missing range input')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '2')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => root.render(null))
        if (retry === 'new-lease') {
          setActiveProjectSessionContext({ ...session, leaseId: 'lease-2' })
          useProjectStore.setState({ currentProject: { ...project, sessionLease: 'lease-2' } })
          if (context.plotOutlineRecovery) context.plotOutlineRecovery.leaseEpoch = 'lease-2'
          if (context.blueprintRecovery) context.blueprintRecovery.leaseEpoch = 'lease-2'
        }
        await render(kind)
        pendingSave = async () => ({ success: true })
        if (retry === 'exit') {
          await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow('保存期间仍有未保存修改') })
        } else if (retry === 'shortcut') await shortcutSave()
        else await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
        await vi.waitFor(() => expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(2))
        const expected = structuredClone(first)
        if (retry === 'new-lease') {
          if (!expected || typeof expected !== 'object' || !('authorRecovery' in expected)
            || !expected.authorRecovery || typeof expected.authorRecovery !== 'object') throw new Error('Missing author recovery request')
          Object.assign(expected.authorRecovery, { leaseEpoch: 'lease-2' })
        }
        expect(savedPayload, JSON.stringify({ first, second: savedPayload })).toEqual(expected)
        expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: later, savedContent: validText(), originalContent: original, dirty: true })
        await shortcutSave()
        expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(2)
        expect(useEditorStore.getState().tabs[0]).toMatchObject({ savedContent: validText(), dirty: true })
        const data = new DataTransfer()
        await act(async () => {
          const view = editor(); view.focus(); view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
          view.contentDOM.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data }))
        })
        expect(data.getData('text/plain')).toBe(later)
        expect(button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').disabled).toBe(true)
        noModel()
      })
    }
    it(`${kind} invalid first text can be corrected before any submission freezes`, async () => {
      context = fixture(kind); await render(kind); await edit('未完成内容')
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(0)
      await edit(validText())
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(1)
      expect(useEditorStore.getState().tabs[0]).toMatchObject({ savedContent: validText(), dirty: false }); noModel()
    })
    it(`${kind} a late ACK from an old lease leaves its snapshot retryable`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      let finish: ((value: unknown) => void) | undefined
      pendingSave = () => new Promise(resolve => { finish = resolve })
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      await vi.waitFor(() => expect(finish).toBeDefined())
      const first = structuredClone(savedPayload)
      const later = validText().replace('找到信件', '找到新的信件')
      await edit(later)
      recordAuthorReceipt()
      setActiveProjectSessionContext({ ...session, leaseId: 'lease-2' })
      if (context.plotOutlineRecovery) context.plotOutlineRecovery.leaseEpoch = 'lease-2'
      if (context.blueprintRecovery) context.blueprintRecovery.leaseEpoch = 'lease-2'
      await act(async () => {
        useProjectStore.setState({ currentProject: { ...project, sessionLease: 'lease-2' } })
        finish?.({ success: true })
      })
      await act(async () => root.render(null))
      await render(kind)
      pendingSave = async () => ({ success: true })
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(2)
      expect(savedPayload).toMatchObject({ authorRecovery: { leaseEpoch: 'lease-2' } })
      if (!first || typeof first !== 'object' || !('authorRecovery' in first)
        || !first.authorRecovery || typeof first.authorRecovery !== 'object') throw new Error('Missing author recovery request')
      Object.assign(first.authorRecovery, { leaseEpoch: 'lease-2' })
      expect(savedPayload).toEqual(first)
      expect(useEditorStore.getState().tabs[0]).toMatchObject({ savedContent: validText(), content: later, dirty: true }); noModel()
    })
    it(`${kind} explicit uncommitted rejection permits corrected text on retry`, async () => {
      context = fixture(kind); rejectSave = 'GENERATION_SOURCE_CHANGED'; await render(kind); await edit(validText())
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(useEditorStore.getState().tabs[0].dirty).toBe(true)
      const later = validText().replace('找到信件', '找到新的信件')
      await edit(later); rejectSave = undefined
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(2)
      expect(savedPayload).toMatchObject(kind === 'outline' ? { synopsis: later } : { blueprints: [{ keyEvents: '找到新的信件' }] })
      expect(useEditorStore.getState().tabs[0]).toMatchObject({ savedContent: later, dirty: false }); noModel()
    })
    it(`${kind} a rejected replay cannot release an earlier unknown submission`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      pendingSave = async () => { throw new Error('IPC_ACK_UNKNOWN') }
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      const first = structuredClone(savedPayload)
      await edit(validText().replace('找到信件', '找到新的信件'))
      pendingSave = async () => ({ success: false, failure: { code: 'IPC_HANDLER_FAILED' } })
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(savedPayload).toEqual(first)
      expect(useEditorStore.getState().tabs[0].savedContent).toBe('')
      pendingSave = async () => ({ success: true })
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(3)
      expect(savedPayload).toEqual(first)
      expect(useEditorStore.getState().tabs[0]).toMatchObject({ savedContent: validText(), dirty: true }); noModel()
    })
    it(`${kind} edits double-length candidate and saves only through author recovery`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      const operationId = useEditorStore.getState().tabs[0].planningSaveOperationId
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(1)
      expect(savedPayload).toMatchObject({ authorRecovery: { sourceHandle: handle, leaseEpoch: session.leaseId } })
      expect(savedPayload).toMatchObject(kind === 'outline' ? { expected: sourceExpected, synopsis: validText(), authorRecovery: { operationId, committedRange: { from: 1, to: 1 } } }
        : { operationId, mode: 'replace-range', startChapter: 1, endChapter: 1, blueprints: [{ chapterNumber: 1, keyEvents: '找到信件', userGuidance: '保留作者指示', notes: '作者笔记', notesUpdatedAt: '2026-10-04T00:00:00Z' }] })
      expect(useEditorStore.getState().tabs[0].dirty).toBe(false)
      expect(invoke.mock.calls.some(([name]) => /upsert|project-core-update/.test(name))).toBe(false); noModel()
    })
    it(`${kind} preserves dirty and operation identity after conflict and retry`, async () => {
      context = fixture(kind); rejectSave = 'GENERATION_SOURCE_CHANGED'; await render(kind); await edit(validText())
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      expect(useEditorStore.getState().tabs[0].dirty).toBe(true)
      const first = savedPayload
      await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow('有了变化') })
      expect(savedPayload).toEqual(first); expect(container.textContent).toContain('有了变化'); noModel()
    })
    it(`${kind} exit-save keeps later input dirty while the snapshot saves`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      let finish: ((value: unknown) => void) | undefined
      pendingSave = () => new Promise(resolve => { finish = resolve })
      let saving: Promise<void> = Promise.resolve()
      await act(async () => { saving = saveDirtyEditorChangesForExit(session.projectPath); void saving.catch(() => {}) })
      await vi.waitFor(() => expect(finish).toBeDefined())
      await edit(validText() + '\n作者继续输入')
      await act(async () => { finish?.({ success: true }); await expect(saving).rejects.toThrow('保存期间仍有未保存修改') })
      expect(useEditorStore.getState().tabs[0].dirty).toBe(true)
      expect(useEditorStore.getState().tabs[0].savedContent).toBe(validText())
      expect(editor().state.doc.toString()).toContain('作者继续输入'); noModel()
    })
    it(`${kind} in-flight and completion unknown do not send automatic requests`, async () => {
      context = fixture(kind); context.lastCompositionFinishReason = null
      if (context.plotOutlineRecovery) context.plotOutlineRecovery.writeState = { kind: 'blocked', reason: 'in-flight' }
      if (context.blueprintRecovery) context.blueprintRecovery.writeState = 'in-flight'
      context.planningContinuation!.state = 'in-flight'
      await render(kind)
      expect(button('继续生成缺少的章节').disabled).toBe(true)
      await edit(validText())
      await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow() })
      expect(invoke.mock.calls.some(([name]) => name === channel)).toBe(false); noModel()
    })
    it(`${kind} reopening preserves author text and normal ledger settlement cannot clear it`, async () => {
      context = fixture(kind); await render(kind); await edit('作者尚未保存的修改')
      await act(async () => {
        openPlanningRecoveryDraft(context, session.projectPath, '恢复稿')
        useEditorStore.getState().setProjectEditorDirty('chapter-card', session.projectPath, false)
      })
      expect(useEditorStore.getState().tabs).toHaveLength(1)
      expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: '作者尚未保存的修改', dirty: true })
      expect(useEditorStore.getState().tabs[0].originalContent).toBe(kind === 'outline' ? context.plotOutlineRecovery?.draft : context.blueprintRecovery?.draft); noModel()
    })
    it(`${kind} rejects a save from an old project lease`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      setActiveProjectSessionContext({ ...session, leaseId: 'new-lease' })
      await act(async () => useProjectStore.setState({ currentProject: { ...project, sessionLease: 'new-lease' } }))
      await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow() })
      expect(invoke.mock.calls.some(([name]) => name === channel)).toBe(false); noModel()
    })
    it(`${kind} explicitly continues zero-prefix with frozen target and original source`, async () => {
      context = fixture(kind); await render(kind); noModel()
      await act(async () => button('继续生成缺少的章节').click())
      await vi.waitFor(() => expect(invoke.mock.calls.some(([name]) => name === 'generation:restart'), JSON.stringify({ channels: invoke.mock.calls.map(([name]) => name), history: useWorkflowStore.getState().history.map(run => run.failure), visible: container.textContent })).toBe(true))
      const restart = invoke.mock.calls.find(([name]) => name === 'generation:restart')
      expect(restart?.[1]).toEqual(handle)
      expect(restart?.[2]).toMatchObject({ authorInputs: expect.arrayContaining([{ id: 'planning:target-units', text: '600' }]) })
      expect(invoke.mock.calls.some(([name]) => name === channel || name === 'generation:begin' || name === 'generation:execute')).toBe(false)
    })
    it(`${kind} shortcut save follows author recovery and keeps other project drafts`, async () => {
      context = fixture(kind); await render(kind); await edit(validText())
      await act(async () => useEditorStore.getState().openFile({ id: 'other', name: 'other', type: 'arch-file', projectKey: 'C:\\other', content: '别的项目草稿', savedContent: '', dirty: true }))
      await act(async () => editor().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })))
      await vi.waitFor(() => expect(invoke.mock.calls.some(([name]) => name === channel)).toBe(true))
      expect(useEditorStore.getState().tabs.find(tab => tab.projectKey === 'C:\\other')).toMatchObject({ content: '别的项目草稿', dirty: true }); noModel()
    })
    it(`${kind} no remaining range cannot start an empty action`, async () => {
      context = fixture(kind)
      context.planningContinuation = { sourceHandle: handle, remainingRange: null, targetUnits: 600, state: 'complete' }
      await render(kind)
      expect(button('继续生成缺少的章节').disabled).toBe(true); noModel()
    })
    it(`${kind} source-changed editor preserves raw text and blocks local save`, async () => {
      context = fixture(kind)
      if (context.plotOutlineRecovery) context.plotOutlineRecovery.writeState = { kind: 'blocked', reason: 'source-changed' }
      if (context.blueprintRecovery) context.blueprintRecovery.writeState = 'source-changed'
      context.planningContinuation!.state = 'source-changed'
      await render(kind); await edit(validText())
      await act(async () => { await expect(saveDirtyEditorChangesForExit(session.projectPath)).rejects.toThrow() })
      expect(editor().state.doc.toString()).toBe(validText())
      expect(invoke.mock.calls.some(([name]) => name === channel)).toBe(false); noModel()
    })
    it(`${kind} missing reply retry uses the same source and frozen input`, async () => {
      context = fixture(kind); await render(kind)
      await act(async () => button('继续生成缺少的章节').click())
      await vi.waitFor(() => expect(invoke.mock.calls.filter(([name]) => name === 'generation:restart')).toHaveLength(1))
      await vi.waitFor(() => expect(useWorkflowStore.getState().activeRuns).toHaveLength(0))
      await expect.element(button('继续生成缺少的章节')).toBeEnabled()
      await act(async () => button('继续生成缺少的章节').click())
      await vi.waitFor(() => expect(invoke.mock.calls.filter(([name]) => name === 'generation:restart')).toHaveLength(2))
      const calls = invoke.mock.calls.filter(([name]) => name === 'generation:restart')
      expect(calls[0][1]).toEqual(calls[1][1])
      expect(calls[0][2].authorInputs).toEqual(calls[1][2].authorInputs)
      expect(invoke.mock.calls.some(([name]) => name === 'generation:begin' || name === 'generation:execute')).toBe(false)
    })
    it(`${kind} saves the complete prefix before continuing only the authoritative remainder`, async () => {
      context = fixture(kind)
      context.planningContinuation!.state = 'save-prefix'
      if (context.plotOutlineRecovery) {
        context.plotOutlineRecovery.completeChapters = [1]
        context.plotOutlineRecovery.draft = validText() + '\n\n## 第2章：未完成\n'
      }
      await render(kind); await edit(validText())
      expect(button('继续生成缺少的章节').disabled).toBe(true)
      pendingSave = async () => {
        context = { ...context, planningContinuation: { sourceHandle: handle, remainingRange: { from: 2, to: 3 }, targetUnits: 600, state: 'ready' } }
        return { success: true }
      }
      await act(async () => button(kind === 'outline' ? '保存恢复大纲' : '保存恢复蓝图').click())
      noModel()
      expect(container.textContent).toContain('待完成第 2 至 3 章')
      await act(async () => button('继续生成缺少的章节').click())
      await vi.waitFor(() => expect(invoke.mock.calls.some(([name]) => name === 'generation:restart')).toBe(true))
      const restart = invoke.mock.calls.find(([name]) => name === 'generation:restart')
      const inputs = JSON.stringify(restart?.[2].authorInputs)
      expect(inputs).toContain(kind === 'outline' ? '\\"synopsisRange\\":{\\"from\\":2,\\"to\\":3}' : '\\"startChapter\\":2')
      expect(invoke.mock.calls.filter(([name]) => name === channel)).toHaveLength(1)
    })
    it(`${kind} displays the writing-language target unit independently of interface language`, async () => {
      context = fixture(kind)
      if (context.plotOutline) context.plotOutline.sourceExpected.writingLanguage = 'en-US'
      useProjectStore.setState({ currentProject: { ...project, novelConfig: { ...project.novelConfig, writingLanguage: 'en-US' } } })
      await render(kind)
      expect(container.textContent).toContain('每章目标 600 词')
      noModel()
    })
    it.each([
      ['zh-CN', '待完成第 6 章，每章目标 600', '第 6 至 6 章'],
      ['en-US', 'Chapter 6 remains.', 'Chapters 6 to 6'],
    ] as const)(`${kind} 只剩一章待完成时（%s）写「第 6 章」，不写成「6 至 6」`, async (locale, expected, wrong) => {
      context = fixture(kind)
      context.planningContinuation!.remainingRange = { from: 6, to: 6 }
      useLocaleStore.setState({ locale })
      await render(kind)
      expect(container.textContent).toContain(expected)
      expect(container.textContent).not.toContain(wrong)
    })
  }
  it.each(['architecture', 'blueprint', 'failure-panel'] as const)('%s opens the same editable recovery draft twice without replacing dirty text', async entry => {
    showCandidate = true
    context = fixture(entry === 'blueprint' ? 'blueprint' : 'outline')
    await act(async () => root.render(entry === 'architecture' ? <StageArchitecture projectKey={session.projectPath} />
      : entry === 'blueprint' ? <StageBlueprint projectKey={session.projectPath} /> : <RunSheet sheet={{ kind: 'run', tab: 'active' }} />))
    await vi.waitFor(() => expect(button('编辑恢复稿')).toBeDefined())
    await act(async () => button('编辑恢复稿').click())
    const tab = useEditorStore.getState().tabs[0]
    expect(tab.planningRecovery?.handle).toEqual(handle)
    await act(async () => useEditorStore.getState().updateTabContent(tab.id, '我已修正的候选'))
    await act(async () => button('编辑恢复稿').click())
    expect(useEditorStore.getState().tabs).toHaveLength(1)
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: '我已修正的候选', dirty: true })
    noModel()
  })
  it.each([
    ['第 2 章重复', [1, 2, 3, 2], '这次生成开跑时，大纲里第 2 章出现了不止一次，不能接着生成，恢复稿也不能保存。可以复制已生成的章节，改好大纲后重新生成。'],
    ['按序但缺第 2 章', [1, 3], '这次生成开跑时，大纲的章节编号与所选范围对不上或缺少章节，不能接着生成，恢复稿也不能保存。可以复制已生成的章节，改好大纲后重新生成。'],
  ])('升级前开跑、来源无效（%s）的大纲恢复稿写明原因，不能继续生成', async (_case, order, note) => {
    context = fixture('outline')
    context.plotOutline!.sourceExpected.synopsis = `# 情节大纲\n\n${order.map(n => `## 第${n}章：第${n}夜\n这一夜的事。`).join('\n\n')}`
    context.plotOutline!.cursor = { kind: 'stopped', chapterNumber: 1, reason: 'source-invalid' }
    context.plotOutline!.confirmedPrefix = null
    context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'source-invalid' }
    context.planningContinuation!.state = 'source-invalid'
    await render('outline')
    const panel = container.querySelector('[aria-label="大纲恢复"]')!
    expect([...panel.querySelectorAll('p')].map(paragraph => paragraph.textContent)).toContain(note)
    expect(button('继续生成缺少的章节').disabled).toBe(true); noModel()
  })
  it('closing a recovery tab preserves the ordinary blueprint exit-save handler', async () => {
    context = fixture('blueprint'); await render('blueprint')
    const recoveryId = useEditorStore.getState().tabs[0].id
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => useEditorStore.getState().openFile({ id: 'ordinary', name: '蓝图', type: 'chapter-card', projectKey: session.projectPath, dirty: true }))
    const ordinary = useEditorStore.getState().tabs.find(tab => !tab.planningRecovery)
    if (!ordinary) throw new Error('Missing ordinary blueprint tab')
    const save = vi.fn(async () => useEditorStore.getState().markTabSaved(ordinary.id))
    const dispose = registerEditorExitSaveHandler({ type: 'chapter-card', projectKey: session.projectPath, save })
    await act(async () => useEditorStore.getState().closeTab(recoveryId))
    await act(async () => saveDirtyEditorChangesForExit(session.projectPath))
    expect(save).toHaveBeenCalledOnce()
    dispose(); noModel()
  })
})

describe('大纲恢复稿页面（#702）', () => {
  const written = '## 第1章：灯下第1夜\n林岚核对雾钟。\n\n## 第2章：灯下第2夜\n林岚再核对一遍。'
  const rejected = '# 全书情节大纲\n\n## 第一阶段：建置（第1–24章）\n林岚抵达旧港。'
  function stoppedAtChapter3(): GenerationRecoveryContext {
    const stopped = fixture('outline')
    const outline = stopped.plotOutline!, candidate = stopped.plotOutlineRecovery!
    outline.sourceExpected.totalChapters = 5
    outline.range = { from: 1, to: 5 }
    outline.cursor = { kind: 'stopped', chapterNumber: 3, reason: 'attempts-exhausted' }
    outline.composition = { algorithm: 'chapter-outline-v3', text: written, textHash: 'a'.repeat(64), artifactIds: ['chapter-1', 'chapter-2'], sources: [],
      chapters: [1, 2].map(chapterNumber => ({ chapterNumber, artifactIds: [`chapter-${chapterNumber}`], textHash: 'a'.repeat(64) })) }
    candidate.completeChapters = [1, 2]
    candidate.draft = renderPlotOutlineRange(written, { from: 1, to: 2 }, outline.sourceExpected)
    candidate.rejectedReply = rejected
    stopped.planningContinuation = { sourceHandle: handle, remainingRange: { from: 3, to: 5 }, targetUnits: 600, state: 'save-prefix' }
    return stopped
  }
  const page = () => container.querySelector('[aria-label="大纲恢复"], [aria-label="Outline recovery"]')!
  const primaryButtons = () => [...page().querySelectorAll('button.pi-btn--primary')].map(item => item.textContent)
  const endInput = () => page().querySelector<HTMLInputElement>('input[type="number"]')!

  it('停在第 3 章：写明哪几章写好了、哪一章没写成，保存按钮与保存终点在同一处，主按钮只有保存', async () => {
    context = stoppedAtChapter3()
    await render('outline')
    expect(page().querySelector('h1')?.textContent).toBe('补齐中断的大纲')
    expect(page().querySelector('[role="status"]')?.textContent).toContain('第 1–2 章已写好，第 3 章没写成')
    expect(page().textContent).toContain('待完成第 3 至 5 章，每章目标 600 字。')
    const head = page().querySelector('header')!
    expect(head.contains(endInput())).toBe(true)
    expect(endInput().value).toBe('2')
    expect(head.contains(button('保存恢复大纲'))).toBe(true)
    expect(primaryButtons()).toEqual(['保存恢复大纲'])
    expect(button('继续生成缺少的章节').disabled).toBe(true)
    expect(page().textContent).toContain('保存后可继续生成。')
    expect(page().querySelector('[role="status"]')?.textContent).toContain('第 3 章那次的回复在「原始候选」里。')
    expect(page().textContent).not.toContain('删掉')
    expect(editor().state.doc.toString()).not.toContain('全书情节大纲')
    expect(page().querySelector('details pre')?.textContent).toBe(rejected)
    noModel()
  })
  it('生成中打开恢复稿、之后第 3 章停下：原始候选显示第 3 章的回复，不是打开时的草稿', async () => {
    context = stoppedAtChapter3()
    const opening = structuredClone(context)
    opening.plotOutlineRecovery!.rejectedReply = null
    opening.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'in-flight' }
    openPlanningRecoveryDraft(opening, session.projectPath, '恢复稿')
    const tab = useEditorStore.getState().tabs[0]
    await act(async () => root.render(<ArchFileViewer tabId={tab.id} filePath="ai-novel://core/synopsis" projectKey={session.projectPath} content={tab.content ?? ''} savedContent={tab.savedContent ?? ''} />))
    await vi.waitFor(() => expect(page().querySelector('[role="status"]')?.textContent).toContain('第 3 章那次的回复在「原始候选」里。'))
    expect(page().querySelector('details pre')?.textContent).toBe(rejected)
    noModel()
  })
  it('打开后不改一个字直接保存：写进第 1–2 章，之后能继续生成第 3–5 章', async () => {
    context = stoppedAtChapter3()
    const draft = context.plotOutlineRecovery!.draft
    await render('outline')
    pendingSave = async () => {
      context = structuredClone(context)
      context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'author-saved' }
      context.planningContinuation = { sourceHandle: handle, remainingRange: { from: 3, to: 5 }, targetUnits: 600, state: 'ready' }
      return { success: true }
    }
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toMatchObject({ synopsis: draft, authorRecovery: { committedRange: { from: 1, to: 2 } } })
    await vi.waitFor(() => expect(primaryButtons()).toEqual(['继续生成缺少的章节']))
    await act(async () => button('继续生成缺少的章节').click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'generation:restart')).toBe(true))
  })
  it('一章都没写成：主按钮是继续生成，保存仍可用', async () => {
    await render('outline')
    expect(page().querySelector('[role="status"]')?.textContent).toContain('第 1 章没写成')
    expect(page().querySelector('[role="status"]')?.textContent).toContain('以「## 第1章：」开头')
    expect(primaryButtons()).toEqual(['继续生成缺少的章节'])
    expect(button('保存恢复大纲').disabled).toBe(false)
    noModel()
  })
  it('保存之后只读：提示已保存，保存按钮与保存终点停用，主按钮换成继续生成', async () => {
    context = stoppedAtChapter3()
    await render('outline')
    await edit(renderPlotOutlineRange(written, { from: 1, to: 2 }, context.plotOutline!.sourceExpected))
    pendingSave = async () => {
      context = structuredClone(context)
      const receipt = { operationId: useEditorStore.getState().tabs[0].planningSaveOperationId!, sourceHandle: handle,
        requestedRange: { from: 1, to: 5 }, committedRange: { from: 1, to: 2 }, remainingRange: { from: 3, to: 5 } }
      context.plotOutlineRecovery!.saved = { ...receipt, kind: 'author-edit', synopsisHash: 'a'.repeat(64), payloadHash: 'b'.repeat(64), idempotent: false }
      context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'author-saved' }
      context.planningContinuation = { sourceHandle: handle, remainingRange: { from: 3, to: 5 }, targetUnits: 600, state: 'ready' }
      return { success: true }
    }
    await act(async () => button('保存恢复大纲').click())
    expect(savedPayload).toMatchObject({ authorRecovery: { committedRange: { from: 1, to: 2 } } })
    await vi.waitFor(() => expect(page().querySelector('[role="status"]')?.textContent).toContain('本次恢复已保存，后续修改仅供复制。'))
    expect(page().textContent).toContain('待完成第 3 至 5 章')
    expect(button('保存恢复大纲').disabled).toBe(true)
    expect(endInput().disabled).toBe(true)
    expect(primaryButtons()).toEqual(['继续生成缺少的章节'])
    expect(button('继续生成缺少的章节').disabled).toBe(false)
    noModel()
  })
  it('保存过第 1–2 章后来源变了：仍说已保存，写明不能接着生成、从第 3 章重新生成，不说不能保存、不列待完成范围', async () => {
    context = stoppedAtChapter3()
    context.plotOutlineRecovery!.saved = { kind: 'author-edit', operationId: 'saved-before', sourceHandle: handle, requestedRange: { from: 1, to: 5 },
      committedRange: { from: 1, to: 2 }, remainingRange: { from: 3, to: 5 }, synopsisHash: 'a'.repeat(64), payloadHash: 'b'.repeat(64), idempotent: false }
    context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'source-changed' }
    context.planningContinuation!.state = 'source-changed'
    await render('outline')
    const notice = page().querySelector('[role="status"]')!
    expect(notice.textContent).toContain('本次恢复已保存')
    expect(notice.textContent).toContain('请从第 3 章重新生成情节大纲')
    expect(notice.textContent).not.toContain('不能保存')
    expect(notice.textContent).not.toContain('待完成第 3 至 5 章')
    expect(button('继续生成缺少的章节').disabled).toBe(true)
    expect(primaryButtons()).toEqual([])
    noModel()
  })
  it('已经接着生成过的恢复稿：不说来源变了、不说不能继续，「继续生成」是主按钮且可点，保存停用', async () => {
    context = stoppedAtChapter3()
    context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'source-changed' }
    context.planningContinuation = { sourceHandle: handle, remainingRange: { from: 3, to: 5 }, targetUnits: 600, state: 'continued',
      nextHandle: { ...handle, rootActionId: 'root-2', runId: 'run-2' } }
    await render('outline')
    const notice = page().querySelector('[role="status"]')!
    expect(notice.textContent).toContain('已经接着生成过')
    expect(notice.textContent).not.toContain('不能继续生成')
    expect(notice.textContent).not.toContain('变了')
    expect(primaryButtons()).toEqual(['继续生成缺少的章节'])
    expect(button('继续生成缺少的章节').disabled).toBe(false)
    expect(button('保存恢复大纲').disabled).toBe(true)
    noModel()
  })
  it('来源变了被挡：写明不能保存也不能继续、该怎么办，没有主按钮', async () => {
    context = stoppedAtChapter3()
    context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'source-changed' }
    context.planningContinuation!.state = 'source-changed'
    await render('outline')
    const notice = page().querySelector('[role="status"]')!
    expect(notice.getAttribute('data-tone')).toBe('warn')
    expect(notice.textContent).toContain('不能保存，也不能继续生成')
    expect(notice.textContent).toContain('请从第 1 章重新生成情节大纲')
    expect(notice.textContent).not.toContain('待完成第 3 至 5 章')
    expect(button('保存恢复大纲').disabled).toBe(true)
    expect(button('继续生成缺少的章节').disabled).toBe(true)
    expect(endInput().disabled).toBe(true)
    expect(primaryButtons()).toEqual([])
    noModel()
  })
  it('生成还在进行：写明要等生成结束，保存与继续都停用', async () => {
    context = stoppedAtChapter3()
    context.plotOutlineRecovery!.writeState = { kind: 'blocked', reason: 'in-flight' }
    context.planningContinuation!.state = 'in-flight'
    await render('outline')
    expect(page().querySelector('[role="status"]')?.textContent).toContain('大纲还在生成')
    expect(button('保存恢复大纲').disabled).toBe(true)
    expect(button('继续生成缺少的章节').disabled).toBe(true)
    expect(primaryButtons()).toEqual([])
    noModel()
  })
  it('英文界面：页头、提示与按钮都是英文', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    context = stoppedAtChapter3()
    await render('outline')
    expect(page().querySelector('h1')?.textContent).toBe('Finish the interrupted outline')
    const notice = page().querySelector('[role="status"]')!
    expect(notice.textContent).toContain('Chapters 1–2 are written; chapter 3 is not')
    expect(notice.textContent).not.toMatch(/\p{Script=Han}/u)
    expect(page().querySelector('header')?.textContent).not.toMatch(/\p{Script=Han}/u)
    expect(primaryButtons()).toEqual(['Save recovered outline'])
    noModel()
  })
})
