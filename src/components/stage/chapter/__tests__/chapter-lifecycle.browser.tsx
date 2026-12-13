import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import '../../../../index.css'

import type { ProjectData } from '../../../../shared/ipc-channels'
import type { ReviewCycleProjection } from '../../../../shared/review-cycle'
import { createHumanConfirmedReviewSnapshot, parseHumanConfirmedReviewSnapshot, serializeHumanConfirmedReviewSnapshot } from '../../../../shared/human-confirmed-review'
import { globalEventBus } from '../../../../shared/event-bus'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openChapterPlan } from '../../../../stores/navigation/stage-navigation'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { toast } from '../../../ui/Toast'
import { catalogNote } from '../../../../i18n/app-errors'
import { commandLabel, IS_MAC } from '../../shortcut-keys'
import StageSpine from '../../StageSpine'
import StageWorkspace from '../../StageWorkspace'
import { useStageView } from '../../use-stage-work'
import { BLUEPRINT, ORIGINAL, REVISED, SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

const workflows = vi.hoisted(() => ({
  createChapterWorkflow: vi.fn(),
  createReviewOnlyWorkflow: vi.fn(),
  createRefineOnlyWorkflow: vi.fn(),
  createRefineFromReviewWorkflow: vi.fn(),
  createFinalizeWorkflow: vi.fn(),
  createRepairFinalizeWorkflow: vi.fn(),
}))
vi.mock('/src/services/workflows/chapter-workflow.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../services/workflows/chapter-workflow')>()
  for (const [name, spy] of Object.entries(workflows)) spy.mockImplementation(actual[name as keyof typeof workflows] as never)
  return { ...actual, ...workflows }
})

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const original = {
  editor: useEditorStore.getState(), project: useProjectStore.getState(), drafts: useDraftStore.getState(),
  stage: useStageStore.getState(), llm: useLLMStore.getState(), workflow: useWorkflowStore.getState(),
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>
let startWorkflow: ReturnType<typeof vi.fn>

async function mount() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;flex-direction:column;height:900px;width:1028px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, '第 3 章 · 雨夜车站', SESSION) })
}

const activeTab = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)
const click = (name: string | RegExp) => act(async () => page.getByRole('button', { name, exact: typeof name === 'string' }).click())
const toggle = (name: RegExp) => act(async () => page.getByRole('checkbox', { name }).element().closest('label')!.click())
const started = () => startWorkflow.mock.calls.map(([definition]) => ({ type: definition.type, title: definition.title }))

beforeEach(async () => {
  await page.viewport(1280, 900)
  backend = createChapterBackend()
  backend.install()
  for (const spy of Object.values(workflows)) spy.mockClear()
  startWorkflow = vi.fn(async () => 'chapter-run')
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject() })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ work: { session: SESSION, architecture: {}, blueprints: [{ chapterNumber: 3, title: BLUEPRINT.title }] }, spineFacts: SESSION, chapterRequest: null, writeRequest: null, sheet: null })
  useLLMStore.setState({ models: [generationModel('glm'), generationModel('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: startWorkflow as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useEditorStore.setState(original.editor, true)
  useProjectStore.setState(original.project, true)
  useDraftStore.setState(original.drafts, true)
  useStageStore.setState(original.stage, true)
  useLLMStore.setState(original.llm, true)
  useWorkflowStore.setState(original.workflow, true)
})

describe('单章视图的主按钮随五种状态变化', () => {
  it('待写：主按钮是写作此章，按本章蓝图启动写作工作流', async () => {
    await mount()
    await act(async () => openChapterPlan(3, BLUEPRINT.title, SESSION))
    await expect.element(page.getByRole('heading', { name: '本章蓝图' })).toBeVisible()
    await click('写作此章')
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    const [chapterInfo] = workflows.createChapterWorkflow.mock.calls[0]
    expect({ number: chapterInfo.chapterNumber, title: chapterInfo.title, purpose: chapterInfo.purpose, characters: chapterInfo.characters })
      .toEqual({ number: 3, title: '雨夜车站', purpose: BLUEPRINT.purpose, characters: ['林舟', '老周'] })
    expect(started()[0].type).toBe('chapter_creation')
  })

  it('待写、日文界面：本章蓝图的标题、字段名和内置定位都显示日文', async () => {
    useLocaleStore.setState({ interfaceLocale: 'ja-JP', locale: 'en-US' })
    await mount()
    await act(async () => openChapterPlan(3, BLUEPRINT.title, SESSION))
    await expect.element(page.getByRole('heading', { name: 'この章のブループリント' })).toBeVisible()
    const plan = page.getByRole('region', { name: 'この章のブループリント' }).element()
    const role = [...plan.querySelectorAll('dt')].find(term => term.textContent === '章の役割')
    expect(role?.nextElementSibling?.textContent).toBe('展開')
  })

  it('草稿：主按钮是 AI 审稿，按勾选的检查维度对当前正文启动审稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: 'AI 审稿', exact: true })).toBeVisible()
    await click('检查维度')
    await toggle(/角色状态/)
    await click('AI 审稿')
    await vi.waitFor(() => expect(workflows.createReviewOnlyWorkflow).toHaveBeenCalledOnce())
    const [params] = workflows.createReviewOnlyWorkflow.mock.calls[0]
    expect({ draftContent: params.draftContent, reviewFocus: params.reviewFocus, source: params.sourceDraft.id })
      .toEqual({ draftContent: ORIGINAL, reviewFocus: '剧情连贯性、剧情合理性、前后章节串联', source: draft.id })
    expect(started()).toHaveLength(1)
  })

  it('草稿：提示里的保存快捷键按平台写，Windows 上是 Ctrl S 而不是 ⌘S', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText(/^可以直接改正文/)).toHaveTextContent(`可以直接改正文，${commandLabel('s')} 保存`)
  })

  it('已审稿：勾选数与「按 N 项意见修稿」同步；点它先确认清单，再按这份清单与本次模型修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    await expect.element(page.getByText('2 / 3')).toBeVisible()
    await toggle(/本章必现/)
    await expect.element(page.getByRole('button', { name: '按 3 项意见修稿' })).toBeVisible()
    await expect.element(page.getByText('3 / 3')).toBeVisible()

    await click('修稿选项')
    await act(async () => page.getByRole('combobox', { name: /本次修稿模型/ }).selectOptions('glm'))
    await click('按 3 项意见修稿')
    await vi.waitFor(() => expect(workflows.createRefineFromReviewWorkflow).toHaveBeenCalledOnce())
    const [created] = backend.writes('db:review-create')
    const confirmed = parseHumanConfirmedReviewSnapshot((created[0] as { content: string }).content)!
    expect(confirmed.items.filter(item => item.decision === 'apply').map(item => item.category)).toEqual(['前后矛盾', '节奏', '本章必现'])
    const [params] = workflows.createRefineFromReviewWorkflow.mock.calls[0]
    expect({ reviewSourceId: params.reviewSourceId, model: params.generationModelId, content: params.draftContent })
      .toEqual({ reviewSourceId: backend.state.reviews.at(-1)!.id, model: 'glm', content: ORIGINAL })
  })

  it('「修稿」在分工模型里另有指定时，不打开修稿选项直接修稿也用它', async () => {
    useLLMStore.setState({ stageModelIds: { refinement: 'glm' } })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await click('按 2 项意见修稿')
    await vi.waitFor(() => expect(workflows.createRefineFromReviewWorkflow).toHaveBeenCalledOnce())
    expect(workflows.createRefineFromReviewWorkflow.mock.calls[0][0].generationModelId).toBe('glm')
  })

  it('「修稿」另有指定时，修稿选项里预选它；作者换成别的模型就按换的修稿', async () => {
    useLLMStore.setState({ stageModelIds: { refinement: 'glm' } })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await click('修稿选项')
    await expect.element(page.getByRole('combobox', { name: /本次修稿模型/ })).toHaveValue('glm')
    await act(async () => page.getByRole('combobox', { name: /本次修稿模型/ }).selectOptions('grok'))
    await click('按 2 项意见修稿')
    await vi.waitFor(() => expect(workflows.createRefineFromReviewWorkflow).toHaveBeenCalledOnce())
    expect(workflows.createRefineFromReviewWorkflow.mock.calls[0][0].generationModelId).toBe('grok')
  })

  it.each([
    ['用默认模型', 'grok', 'grok'],
    ['默认模型不可用时用第一个生成模型', null, 'glm'],
  ])('「修稿」没有另外指定时照旧%s', async (_label, defaultModelId, expected) => {
    useLLMStore.setState({ defaultModelId })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await click('按 2 项意见修稿')
    await vi.waitFor(() => expect(workflows.createRefineFromReviewWorkflow).toHaveBeenCalledOnce())
    expect(workflows.createRefineFromReviewWorkflow.mock.calls[0][0].generationModelId).toBe(expected)
  })

  it('重新审稿后按意见修稿：确认的清单只带新审稿复验周期里的意见，不沿用上一份审稿的', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const first = backend.addReview(draft)
    const finding = (findingId: string) => ({ findingId, reviewItemIndex: 0, category: '前后矛盾', kind: 'literary' as const, status: 'unverified' as const })
    backend.state.cycles.set(first.id, { ...backend.state.cycles.get(first.id)!, findings: [finding('first-cycle-finding')] })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()

    const second = backend.addReview(draft)
    backend.state.cycles.set(second.id, { ...backend.state.cycles.get(second.id)!, findings: [finding('second-cycle-finding')] })
    await act(async () => globalEventBus.emit('WORKFLOW_COMPLETE', { type: 'review', projectPath: SESSION.projectPath, projectSession: SESSION, runId: 'second-review' }))
    await vi.waitFor(() => expect(backend.writes('db:review-cycle-get').some(([reviewId]) => Number(reviewId) === second.id)).toBe(true))
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    await click('按 2 项意见修稿')

    await vi.waitFor(() => expect(backend.writes('db:review-create')).toHaveLength(1))
    const confirmed = parseHumanConfirmedReviewSnapshot((backend.writes('db:review-create')[0][0] as { content: string }).content)!
    expect({ sourceReviewId: confirmed.sourceReviewId, cycleId: confirmed.cycleId, findingIds: confirmed.items.flatMap(item => item.findingId ?? []) })
      .toEqual({ sourceReviewId: second.id, cycleId: `cycle-${second.id}`, findingIds: ['second-cycle-finding'] })
  })

  it('已审稿：每条意见都选「不修改此项」时，主按钮变成确认不修改，确认后弃修决定写进审稿记录', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, {
      ...backend.state.cycles.get(review.id)!,
      findings: [0, 1, 2].map(index => ({ findingId: `finding-${index}`, reviewItemIndex: index, category: '', kind: 'literary' as const, status: 'unverified' as const })),
    })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    for (let left = 3; left > 0; left--) await act(async () => page.getByRole('button', { name: '不修改此项' }).first().click())
    await expect.element(page.getByText('0 / 3')).toBeVisible()
    await click('确认不修改')
    await vi.waitFor(() => expect(backend.writes('db:review-create')).toHaveLength(1))
    const [created] = backend.writes('db:review-create')
    const confirmed = parseHumanConfirmedReviewSnapshot((created[0] as { content: string }).content)!
    expect(confirmed.items.filter(item => item.severity !== 'pass').map(item => [item.category, item.decision]))
      .toEqual([['前后矛盾', 'waive'], ['节奏', 'waive'], ['本章必现', 'waive']])
    expect(workflows.createRefineFromReviewWorkflow).not.toHaveBeenCalled()
    await expect.element(page.getByText('已确认不修改，可以在「更多」里定稿')).toBeVisible()
  })

  it('已审稿：修稿启动读稿期间把意见都改成不修改，「确认不修改」点不了，不会多写一份确认清单', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, {
      ...backend.state.cycles.get(review.id)!,
      findings: [0, 1, 2].map(index => ({ findingId: `finding-${index}`, reviewItemIndex: index, category: '', kind: 'literary' as const, status: 'unverified' as const })),
    })
    await mount()
    await openDraft(draft.id)
    const answer = backend.invoke.getMockImplementation()!
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = vi.fn()
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:draft-get-full' && backend.writes('db:review-create').length === 1 && held.mock.calls.length === 0) {
        held()
        await gate
      }
      return answer(channel, ...args)
    })
    await click('按 2 项意见修稿')
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce())
    expect(backend.writes('db:review-create')).toHaveLength(1)
    for (let left = 2; left > 0; left--) await act(async () => page.getByRole('button', { name: '不修改此项' }).first().click())
    await expect.element(page.getByRole('button', { name: '确认不修改', exact: true })).toBeDisabled()
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 100)) })
    expect(backend.writes('db:review-create')).toHaveLength(1)
  })

  it('人工意见进入修稿输入：添加我的意见后，它在确认的清单里并被纳入', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await click('添加我的意见')
    await act(async () => page.getByRole('textbox', { name: '审稿问题' }).fill('结尾要停在林舟回头之前。'))
    await click('按 3 项意见修稿')
    await vi.waitFor(() => expect(workflows.createRefineFromReviewWorkflow).toHaveBeenCalledOnce())
    const [params] = workflows.createRefineFromReviewWorkflow.mock.calls[0]
    const confirmed = parseHumanConfirmedReviewSnapshot(params.confirmedReviewContent)!
    expect(confirmed.items.filter(item => item.origin === 'author').map(item => [item.description, item.decision]))
      .toEqual([['结尾要停在林舟回头之前。', 'apply']])
  })

  it.each([
    ['zh-CN', '定稿', '这次审稿没有需要修改的意见，有 1 项待你核实，看过再定稿', '定稿第 3 章？', '再看看', '添加我的意见', '按 1 项意见修稿'],
    ['en-US', 'Finalize', 'This review found nothing to revise. 1 item needs your check before you finalize.', 'Finalize chapter 3?', 'Not yet', 'Add my note', 'Revise with 1 note'],
  ] as const)('%s 界面已审稿但没有需要修改的意见（本批真实模型实测缺陷 3）：主按钮是定稿并写明原因，添加我的意见后回到按意见修稿', async (
    locale, finalize, hint, dialog, notYet, addNote, reviseOne,
  ) => {
    useLocaleStore.setState({ locale })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft, JSON.stringify({ summary: '未发现客观问题。', items: [
      { category: '措辞', severity: 'pass', description: '语言自然。' },
      { category: '节奏', severity: 'pass', description: '节奏合适。' },
      { category: '人物', severity: 'pass', description: '人物行为前后一致。' },
      { category: '本章必现', severity: 'unknown', description: '「不要回头」的伏笔是否回收，由你决定。' },
    ] }))
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: finalize, exact: true })).toBeEnabled()
    await expect.element(page.getByText(hint)).toBeVisible()
    await expect.element(page.getByRole('button', { name: /按 0 项意见修稿|Revise with 0 notes/ })).not.toBeInTheDocument()

    await click(finalize)
    await expect.element(page.getByRole('dialog', { name: dialog })).toBeVisible()
    await click(notYet)
    await click(addNote)
    await expect.element(page.getByRole('button', { name: reviseOne })).toBeVisible()
  })

  it('旧审稿报告是一段散文、一条意见也读不出：不说「可以直接定稿」，仍请作者添加自己的意见', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft, '整体节奏不错，人物动机清楚。结尾林舟回头那一下来得太突然，前面最好铺一笔。')
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '添加我的意见' })).toBeVisible()
    await expect.element(page.getByText('这次审稿没有需要修改的意见', { exact: false })).not.toBeInTheDocument()
    await expect.element(page.getByText('审稿通过', { exact: false })).not.toBeInTheDocument()
    await expect.element(page.getByText('这份报告读不出逐条意见', { exact: false })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '定稿', exact: true })).not.toBeInTheDocument()
    await expect.element(page.getByText('至少勾选一项意见')).toBeVisible()
    await click('添加我的意见')
    await expect.element(page.getByRole('button', { name: '按 1 项意见修稿' })).toBeVisible()
  })

  it('有待合并修稿：直接摆出合并视图，完成合并提交选择的正文并启动合并后复验', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    const revision = backend.addRevision(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    await click('全部用修稿')
    await click('完成合并')
    await vi.waitFor(() => expect(workflows.createReviewOnlyWorkflow).toHaveBeenCalledOnce())
    const [merge] = backend.writes('db:revision-merge')
    expect(merge[0]).toMatchObject({ revisionId: revision.id, targetDraftId: draft.id, expectedDraftContent: ORIGINAL, mergedContent: REVISED })
    const [recheck] = workflows.createReviewOnlyWorkflow.mock.calls[0]
    expect({ cycle: recheck.reviewCycleId, hash: recheck.expectedMergedHash, content: recheck.draftContent })
      .toEqual({ cycle: 'cycle-1', hash: 'b'.repeat(64), content: REVISED })
    await expect.element(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible()
    expect(activeTab()?.content).toBe(REVISED)
  })

  describe('作者的逐段选择跟着这份修稿走（#752）', () => {
    const choose = (paragraph: number, option: '用修稿' | '手动编辑') =>
      act(async () => page.getByRole('group', { name: `第 ${paragraph} 段用哪一版` }).getByRole('button', { name: option }).click())
    const MERGED = [
      '雨从傍晚开始就没有停过。',
      '最后一班列车晚点了十七分钟，广播里的道歉一遍遍落进空站台。',
      '他第三次展开信纸。',
      '他想起旧报纸上那则很短的消息。',
    ].join('\n\n')
    const pick = async () => {
      await choose(2, '用修稿')
      await choose(4, '手动编辑')
      await act(async () => page.getByRole('textbox', { name: '第 4 段的合并文字' }).fill('他想起旧报纸上那则很短的消息。'))
      await expect.element(page.getByText('2 处改动：已选 1 处用修稿，1 处手动编辑')).toBeVisible()
    }
    const mergedContents = () => backend.writes('db:revision-merge').map(args => (args[0] as { mergedContent: string }).mergedContent)

    it('离开这一章再回来：合并视图仍是作者选好的样子，完成合并写入的是这些选择', async () => {
      const draft = backend.addDraft({ status: 'draft' })
      backend.addReview(draft)
      backend.addRevision(draft)
      await mount()
      await openDraft(draft.id)
      await pick()
      await act(async () => root!.unmount())
      root = createRoot(host!)
      await act(async () => root!.render(<StageWorkspace library={false} focus={false} />))
      await expect.element(page.getByText('2 处改动：已选 1 处用修稿，1 处手动编辑')).toBeVisible()
      await expect.element(page.getByRole('textbox', { name: '第 4 段的合并文字' })).toHaveValue('他想起旧报纸上那则很短的消息。')
      await click('完成合并')
      await vi.waitFor(() => expect(mergedContents()).toEqual([MERGED]))
    })

    it('稍后再合并后重新打开：选择还在', async () => {
      const draft = backend.addDraft({ status: 'draft' })
      backend.addReview(draft)
      backend.addRevision(draft)
      await mount()
      await openDraft(draft.id)
      await pick()
      await click('稍后再合并')
      await click('打开修稿合并')
      await expect.element(page.getByText('2 处改动：已选 1 处用修稿，1 处手动编辑')).toBeVisible()
      await click('完成合并')
      await vi.waitFor(() => expect(mergedContents()).toEqual([MERGED]))
    })

    it('合并完再修出一份新修稿：新修稿从原稿开始选，不带上一份的选择', async () => {
      const draft = backend.addDraft({ status: 'draft' })
      backend.addReview(draft)
      backend.addRevision(draft)
      await mount()
      await openDraft(draft.id)
      await choose(2, '用修稿')
      await click('完成合并')
      await expect.element(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible()
      backend.addRevision(draft, 'refine')
      await act(async () => useStageStore.setState({ chapterRequest: { session: SESSION, filePath: activeTab()!.filePath! } }))
      await expect.element(page.getByText('1 处改动：已选 0 处用修稿，0 处手动编辑')).toBeVisible()
    })
  })

  it('合并后自动复验成功：写明复验完成几项，审稿报告打开的是原审稿与逐项复验结果', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    const review = backend.addReview(draft)
    backend.addRecheck(draft, review, ['resolved', 'unresolved', 'resolved'])
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText('复验完成：2 项已解决，1 项未解决')).toBeVisible()
    await click('更多操作')
    await act(async () => page.getByRole('menuitem', { name: '审稿报告' }).click())
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await expect.element(sheet.getByText('第 2 章写明母亲在他出生前离开。').first()).toBeVisible()
    expect(sheet.getByText('复验：已解决').elements()).toHaveLength(2)
    expect(sheet.getByText('复验：未解决').elements()).toHaveLength(1)
  })

  it.each([
    { locale: 'zh-CN', statuses: ['unknown'], hint: '复验完成：1 项待核实' },
    { locale: 'en-US', statuses: ['unknown'], hint: 'Recheck: 1 unknown' },
    { locale: 'ja-JP', statuses: ['unknown'], hint: '再検証：要確認1件' },
    { locale: 'zh-CN', statuses: ['unknown', 'unverified', 'unresolved', 'author-waived', 'unknown'], hint: '复验完成：1 项未解决，2 项待核实，1 项未验证，1 项不修改' },
    { locale: 'en-US', statuses: ['unknown', 'unverified', 'unresolved', 'author-waived', 'unknown'], hint: 'Recheck: 1 unresolved, 2 unknown, 1 unverified, 1 waived' },
    { locale: 'ja-JP', statuses: ['unknown', 'unverified', 'unresolved', 'author-waived', 'unknown'], hint: '再検証：未解決1件、要確認2件、未検証1件、修正なし1件' },
  ] as const)('复验提示按状态分开计数，1280 宽和按钮同一行：$hint', async ({ locale, statuses, hint }) => {
    const draft = backend.addDraft({ status: 'revised' })
    const review = backend.addReview(draft)
    backend.addRecheck(draft, review, [...statuses])
    useLocaleStore.setState({ interfaceLocale: locale, locale: locale === 'zh-CN' ? 'zh-CN' : 'en-US' })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText(hint, { exact: true })).toBeVisible()
    const line = document.querySelector('.stage-ch-hint')!.getBoundingClientRect()
    const button = document.querySelector('.stage-ch-actions .pi-btn--primary')!.getBoundingClientRect()
    expect({ oneLine: line.height < 24, sameRow: line.top > button.top && line.bottom < button.bottom }).toEqual({ oneLine: true, sameRow: true })
  })

  it('复验后点「不修改此项」再点「重新选择」：提示跟着审稿报告变，作者自己加的意见不计入', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    const review = backend.addReview(draft)
    backend.addRecheck(draft, review, ['unresolved', 'unknown'])
    await mount()
    await openDraft(draft.id)
    const hint = () => expect.element(page.getByText(/^复验完成：/))
    await hint().toHaveTextContent('复验完成：1 项未解决，1 项待核实')
    await click('更多操作')
    await act(async () => page.getByRole('menuitem', { name: '审稿报告' }).click())
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await act(async () => sheet.getByRole('button', { name: '不修改此项' }).first().click())
    await expect.element(sheet.getByText('作者选择不修改')).toBeVisible()
    await hint().toHaveTextContent('复验完成：1 项待核实，1 项不修改')
    await act(async () => sheet.getByRole('button', { name: '添加我的意见' }).click())
    await hint().toHaveTextContent('复验完成：1 项待核实，1 项不修改')
    await act(async () => sheet.getByRole('button', { name: '重新选择' }).click())
    await expect.element(sheet.getByText('复验：未解决')).toBeVisible()
    await hint().toHaveTextContent('复验完成：1 项未解决，1 项待核实')
  })

  it('已修稿：主按钮是定稿，确认后以当前正文（含未保存修改）提交定稿', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    await mount()
    await openDraft(draft.id)
    await act(async () => useEditorStore.getState().updateTabContent(activeTab()!.id, `${ORIGINAL}\n\n他回头了。`))
    await click('定稿')
    await expect.element(page.getByRole('dialog', { name: '定稿第 3 章？' })).toBeVisible()
    await expect.element(page.getByText('还没保存的修改会一并定稿')).toBeVisible()
    await click('确认定稿')
    await vi.waitFor(() => expect(workflows.createFinalizeWorkflow).toHaveBeenCalledOnce())
    const [params] = workflows.createFinalizeWorkflow.mock.calls[0]
    expect({ content: params.draftContent, snapshot: params.snapshot.content, draftId: params.snapshot.draftId })
      .toEqual({ content: `${ORIGINAL}\n\n他回头了。`, snapshot: `${ORIGINAL}\n\n他回头了。`, draftId: draft.id })
  })

  it('被替换的旧定稿：标「已被替换的定稿」、正文只读，没有编辑与删除入口，可回到当前稿', async () => {
    const replaced = backend.addDraft({ status: 'superseded' })
    backend.addDraft({ status: 'finalized', version: 2 })
    await mount()
    await openDraft(replaced.id)

    await expect.element(page.getByText('已被替换的定稿，只读')).toBeVisible()
    await expect.element(page.getByRole('button', { name: /本章版本：已被替换的定稿 v1/ })).toBeVisible()
    expect(document.querySelector('.stage-ch-prose')?.getAttribute('data-readonly')).toBe('true')
    await click('更多操作')
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
    expect(items).toEqual(expect.arrayContaining(['版本历史', '复制本章正文']))
    expect(items.some(item => /删除|定稿…|修稿…/u.test(item ?? ''))).toBe(false)
    expect(page.getByRole('button', { name: '回到当前稿' }).element()).toBeTruthy()
  })

  it('版本菜单：每一项的版本名和字数时间两行都落在这一项的高亮底里', async () => {
    backend.addDraft({ status: 'superseded' })
    const finalized = backend.addDraft({ status: 'finalized', version: 2 })
    await mount()
    await openDraft(finalized.id)
    await click(/本章版本/)

    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      const box = row.getBoundingClientRect()
      for (const line of row.children) {
        const rect = line.getBoundingClientRect()
        expect({ top: rect.top >= box.top, bottom: rect.bottom <= box.bottom }, line.textContent ?? '').toEqual({ top: true, bottom: true })
      }
    }
  })

  it('定稿：正文只读，列出后处理各步；重试失败步骤只重跑失败的，单步重试只跑那一步', async () => {
    const draft = backend.addDraft({ status: 'finalized' })
    backend.state.postProcess = { steps: [
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
      { stepKey: 'character_cards', label: '角色状态更新', ok: false, errorMsg: '模型长时间没有响应', attemptCount: 1 },
      { stepKey: 'kb_import', label: '导入知识库', ok: true },
    ] }
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText('已定稿，只读')).toBeVisible()
    await expect.element(page.getByText('2 / 3 完成')).toBeVisible()
    expect(host!.querySelector('.stage-ch-prose .cm-content')?.getAttribute('contenteditable')).toBe('false')
    await click('重试失败步骤')
    await vi.waitFor(() => expect(workflows.createRepairFinalizeWorkflow).toHaveBeenCalledOnce())
    await click('重试')
    await vi.waitFor(() => expect(workflows.createRepairFinalizeWorkflow).toHaveBeenCalledTimes(2))
    expect(workflows.createRepairFinalizeWorkflow.mock.calls.map(call => [call[0], call[3]])).toEqual([[3, undefined], [3, 'character_cards']])
  })

  it.each([
    ['zh-CN', '生成期间', 'Retry'],
    ['en-US', 'while this step was running', '重试'],
  ] as const)('#484 角色状态提交时字段已被改动：步骤详情用 %s 说明原因和作者能做什么，不显示错误码', async (locale, hint, otherLanguage) => {
    const draft = backend.addDraft({ status: 'finalized' })
    backend.state.postProcess = { steps: [
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
      { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1,
        errorMsg: "Error invoking remote method 'project-session:invoke': Error: FINALIZED_CHARACTER_FIELD_CONFLICT" },
    ] }
    await act(async () => useLocaleStore.setState({ locale }))
    await mount()
    await openDraft(draft.id)
    await vi.waitFor(() => expect(host!.querySelector('.stage-ch-post-step[data-state="failed"] .stage-ch-post-detail')).not.toBeNull())
    const detail = host!.querySelector('.stage-ch-post-step[data-state="failed"] .stage-ch-post-detail')!.textContent!
    expect(detail).not.toMatch(/FINALIZED_CHARACTER|Error invoking/u)
    expect(detail).toContain(hint)
    expect(detail).not.toContain(otherLanguage)
  })

  describe('#502 只给重试有用的失败步骤摆重试', () => {
    const IPC = "Error invoking remote method 'project-session:invoke': Error: "
    const retryRows = () => [...host!.querySelectorAll('.stage-ch-post-step')]
      .filter(row => row.querySelector('button')).map(row => row.querySelector('b')!.textContent)
    const cardRetry = () => host!.querySelector('.stage-ch-post-head button')?.textContent ?? null
    async function show(steps: NonNullable<typeof backend.state.postProcess>['steps']) {
      const draft = backend.addDraft({ status: 'finalized' })
      backend.state.postProcess = { steps }
      await mount()
      await openDraft(draft.id)
      await vi.waitFor(() => expect(host!.querySelector('.stage-ch-post-step[data-state="failed"]')).not.toBeNull())
    }

    it.each(['zh-CN', 'en-US'] as const)('%s：重试结果也一样的失败，这一行和卡片上都没有重试', async locale => {
      await act(async () => useLocaleStore.setState({ locale }))
      await show([
        { stepKey: 'kb_import', label: '导入知识库', ok: true },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: `${IPC}FINALIZED_CHARACTER_FIELD_CONFLICT` },
      ])
      expect(retryRows()).toEqual([])
      expect(cardRetry()).toBeNull()
    })

    it('可以重试与不能重试的失败混在一起：只有能重试的行有重试，卡片上照常有「重试失败步骤」', async () => {
      await show([
        { stepKey: 'kb_import', label: '导入知识库', ok: false, attemptCount: 1, errorMsg: '向量服务没有响应' },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'FINALIZED_CHARACTER_FIELD_CONFLICT' },
      ])
      expect(retryRows()).toEqual(['导入知识库'])
      expect(cardRetry()).toBe('重试失败步骤')
    })

    it('来源冲突的说明写了什么时候可以重试：行上照常有重试', async () => {
      await show([
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'FINALIZED_CHARACTER_SOURCE_CONFLICT' },
      ])
      expect(retryRows()).toEqual(['角色状态更新'])
      expect(cardRetry()).toBe('重试失败步骤')
    })

    it('角色状态在等章节剧情要点：要点还失败着时只有要点一行能重试，整卡重试照常显示', async () => {
      await show([
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: false, attemptCount: 1, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE' },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ])
      expect(retryRows()).toEqual(['章节剧情要点'])
      expect(cardRetry()).toBe('重试失败步骤')
    })

    it('章节剧情要点已经成功后，等它的角色状态一行可以重试', async () => {
      await show([
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ])
      expect(retryRows()).toEqual(['角色状态更新'])
    })

    it.each([
      ['zh-CN', '重新定稿本章', /Retry|Finalize/u],
      ['en-US', 'Finalize this chapter again', /\p{Script=Han}/u],
    ] as const)('#512 %s：定稿时在场的角色后来被删除，说明作者能做什么，不显示错误码，也不摆重试', async (locale, hint, otherLanguage) => {
      await act(async () => useLocaleStore.setState({ locale }))
      await show([
        { stepKey: 'kb_import', label: '导入知识库', ok: true },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 3, errorMsg: `${IPC}FINALIZED_CHARACTER_ID_RETIRED` },
      ])
      const detail = host!.querySelector('.stage-ch-post-step[data-state="failed"] .stage-ch-post-detail')!.textContent!
      expect(detail).not.toMatch(/FINALIZED_CHARACTER|Error invoking/u)
      expect(detail).toContain(hint)
      expect(detail).not.toMatch(otherLanguage)
      expect(retryRows()).toEqual([])
      expect(cardRetry()).toBeNull()
    })

    it('#512 章节要点在生成期间被作者改过：这一行能重试，说明先讲作者的改动已保留，不劝作者别重试', async () => {
      await show([
        { stepKey: 'kb_import', label: '导入知识库', ok: true },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: false, attemptCount: 3, errorMsg: `${IPC}GENERATION_FINALIZATION_NOTES_CHANGED` },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ])
      expect(retryRows()).toEqual(['章节剧情要点'])
      expect(cardRetry()).toBe('重试失败步骤')
      const detail = host!.querySelector('.stage-ch-post-step[data-state="failed"] .stage-ch-post-detail')!.textContent!
      expect(detail).not.toMatch(/GENERATION_|Error invoking/u)
      expect(detail).toContain('改动已保留')
      expect(detail).toContain('想留就先复制一份')
      expect(detail).toContain(`点「${cardRetry()}」`)
      expect(detail).not.toContain('不要重试')
    })

    it.each([
      ['zh-CN', '这一步来自旧版本', '3 / 3 完成'],
      ['en-US', 'earlier version', '3 / 3 done'],
    ] as const)('#512 %s：旧版本留下的步骤仍列出并说明，不摆重试，也不算进完成数', async (locale, note, count) => {
      await act(async () => useLocaleStore.setState({ locale }))
      const draft = backend.addDraft({ status: 'finalized' })
      backend.state.postProcess = { steps: [
        { stepKey: 'kb_import', label: '导入知识库', ok: true },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: true },
        { stepKey: 'style_analysis', label: '文风自动学习', ok: false, attemptCount: 1, errorMsg: '模型长时间没有响应' },
      ] }
      await mount()
      await openDraft(draft.id)
      await vi.waitFor(() => expect(host!.querySelectorAll('.stage-ch-post-step')).toHaveLength(4))
      const legacy = [...host!.querySelectorAll('.stage-ch-post-step')].find(row => row.querySelector('b')!.textContent === '文风自动学习')!
      expect(legacy.getAttribute('data-state')).not.toBe('failed')
      expect(legacy.querySelector('.stage-ch-post-detail')!.textContent).toContain(note)
      expect(retryRows()).toEqual([])
      expect(cardRetry()).toBeNull()
      expect(host!.querySelector('.stage-ch-post-title small')!.textContent).toBe(count)
    })

    it('#512 旧版本留下的步骤当时成功了也一样说明它已不再运行，不算进完成数', async () => {
      const draft = backend.addDraft({ status: 'finalized' })
      backend.state.postProcess = { steps: [
        { stepKey: 'kb_import', label: '导入知识库', ok: true },
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: '模型长时间没有响应' },
        { stepKey: 'style_analysis', label: '文风自动学习', ok: true },
      ] }
      await mount()
      await openDraft(draft.id)
      await vi.waitFor(() => expect(host!.querySelectorAll('.stage-ch-post-step')).toHaveLength(4))
      const legacy = [...host!.querySelectorAll('.stage-ch-post-step')].find(row => row.querySelector('b')!.textContent === '文风自动学习')!
      expect(legacy.getAttribute('data-state')).not.toBe('success')
      expect(legacy.querySelector('.stage-ch-post-detail')!.textContent).toContain('这一步来自旧版本')
      expect(host!.querySelector('.stage-ch-post-title small')!.textContent).toBe('2 / 3 完成')
      expect(retryRows()).toEqual(['角色状态更新'])
    })

    it('没登记的错误照常显示重试', async () => {
      await show([
        { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
        { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: '模型长时间没有响应' },
      ])
      expect(retryRows()).toEqual(['角色状态更新'])
      expect(cardRetry()).toBe('重试失败步骤')
    })
  })

  it('定稿：修复前的检查还没回来时切到英文，拦下修复的提示用英文', async () => {
    const draft = backend.addDraft({ status: 'finalized' })
    backend.state.postProcess = { steps: [
      { stepKey: 'character_cards', label: '角色状态更新', ok: false, errorMsg: '模型长时间没有响应', attemptCount: 1 },
    ] }
    let finish!: (value: number) => void
    const fallback = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation((channel: string, ...args: unknown[]) => channel === 'db:draft-get-max-finalized-chapter'
      ? new Promise<number>(resolve => { finish = resolve })
      : fallback(channel, ...args))
    const shown = vi.spyOn(toast, 'error')
    try {
      await mount()
      await openDraft(draft.id)
      await click('重试失败步骤')
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      await act(async () => useLocaleStore.setState({ locale: 'en-US' }))
      await act(async () => finish(0))
      await vi.waitFor(() => expect(shown).toHaveBeenCalledWith('No chapter has been finalized yet, so there is nothing to repair.'))
      expect(workflows.createRepairFinalizeWorkflow).not.toHaveBeenCalled()
    } finally {
      shown.mockRestore()
    }
  })
})

async function mountWithSpine() {
  const SpineBeside = () => {
    const view = useStageView()
    return <StageSpine stages={view.stages} chapters={view.chapters} location={view.location} onStage={() => {}} onChapter={() => {}} onResource={() => {}} onSettings={() => {}} />
  }
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'display:flex;height:900px;width:1280px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<><SpineBeside /><StageWorkspace library={false} focus={false} /></>))
}

const spineRow = () => page.getByRole('list', { name: '章节' }).getByRole('button', { name: /雨夜车站/ })

describe('流程脊与单章视图同一个阶段', () => {
  it('草稿上有审稿：流程脊写待修稿，单章视图的主按钮是按意见修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mountWithSpine()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    await expect.element(spineRow()).toHaveTextContent('待修稿')
  })

  it('审稿后直接修稿并合并：两边都到定稿这一步，不再要求按旧意见修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    backend.addRevision(draft, 'refine')
    await mountWithSpine()
    await openDraft(draft.id)
    await click('全部用修稿')
    await click('完成合并')
    await expect.element(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: /项意见修稿$/ })).not.toBeInTheDocument()
    await expect.element(spineRow()).toHaveTextContent('待定稿')
  })

  it('修稿生成后正文又改过：修稿不能合并，不占主流程；审稿入口还在，过期修稿可以丢弃', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    const revision = backend.addRevision(draft)
    draft.content = `${ORIGINAL}\n\n作者后来补的一段。`
    await mountWithSpine()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '重新审稿' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: '完成合并' })).not.toBeInTheDocument()
    await expect.element(spineRow()).toHaveTextContent('待修稿')
    await expect.element(page.getByText('有 1 份修稿不能再合并')).toBeVisible()
    await expect.element(page.getByText('修稿生成之后正文又改过，合并会覆盖这些修改。可以查看修稿手动摘取，或丢弃后重新修稿。')).toBeVisible()
    await click('丢弃…')
    await click('丢弃修稿')
    await expect.element(page.getByText('有 1 份修稿不能再合并')).not.toBeInTheDocument()
    expect(backend.writes('db:revision-mark-discarded').map(args => args[0])).toEqual([revision.id])
  })

  it('旧修稿没有记下生成时的源稿：同样不能合并，提示说的是没有源稿记录，不说正文改过', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addRevision(draft).source = null
    await mountWithSpine()
    await openDraft(draft.id)
    await expect.element(page.getByText('有 1 份修稿不能再合并')).toBeVisible()
    await expect.element(page.getByText('较早的修稿没有记下生成时依据的正文，无法确认合并会不会覆盖之后的修改。可以查看修稿手动摘取，或丢弃后重新修稿。')).toBeVisible()
    await expect.element(page.getByRole('button', { name: '完成合并' })).not.toBeInTheDocument()
  })

  it('先点「查看修稿」读旧修稿、没读完又点「打开修稿合并」：旧修稿晚到也不换掉正在合并的修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const old = backend.addRevision(draft, 'refine')
    old.source = null
    backend.addRevision(draft, 'refine')
    await mountWithSpine()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    await click('稍后再合并')
    const answer = backend.invoke.getMockImplementation()!
    let releaseOld!: () => void
    const heldOld = new Promise<void>(resolve => { releaseOld = resolve })
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:revision-get-full' && args[0] === old.id) await heldOld
      return answer(channel, ...args)
    })
    await click('查看修稿')
    await click('打开修稿合并')
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()

    await act(async () => releaseOld())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })

    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    await expect.element(page.getByText('修订仍可查看但不能合并', { exact: false })).not.toBeInTheDocument()
  })

  it('有两份能合并的修稿：合并视图摆的是最新的一份', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addRevision(draft, 'refine')
    const newer = backend.addRevision(draft, 'refine')
    await mountWithSpine()
    await openDraft(draft.id)
    await expect.element(spineRow()).toHaveTextContent('待合并')
    await click('全部用修稿')
    await click('完成合并')
    await vi.waitFor(() => expect(backend.writes('db:revision-merge').map(args => (args[0] as { revisionId: number }).revisionId)).toEqual([newer.id]))
  })

  it('审稿记录读出来之前不摆主按钮：不会先闪一下 AI 审稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    const answer = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-list') await new Promise(resolve => setTimeout(resolve, 150))
      return answer(channel, ...args)
    })
    await mount()
    const seen = new Set<string>()
    const observer = new MutationObserver(() => host!.querySelectorAll('.stage-ch-actions .pi-btn').forEach(button => seen.add(button.textContent ?? '')))
    observer.observe(host!, { subtree: true, childList: true, characterData: true })
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    observer.disconnect()
    expect([...seen].filter(label => label.includes('AI 审稿') || label.includes('定稿'))).toEqual([])
  })
})

describe('确认审稿清单的往返期间换了作品，回来的结果不碰新作品的侧页', () => {
  const HARBOR = { projectId: 'harbor', leaseId: 'harbor-lease', projectPath: 'C:\\novels\\harbor' }
  const RUN_SHEET = { kind: 'run' as const, tab: 'active' as const }

  function holdReviewRead() {
    const answer = backend.invoke.getMockImplementation()!
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = vi.fn()
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-get-full' && held.mock.calls.length === 0) {
        held()
        await gate
      }
      return answer(channel, ...args)
    })
    return { held, release }
  }

  async function switchTo(session: { projectId: string; leaseId: string; projectPath: string }, project: ProjectData) {
    setActiveProjectSessionContext(session)
    await act(async () => useProjectStore.setState({ currentProject: project }))
    await act(async () => useStageStore.setState({ sheet: RUN_SHEET }))
  }

  async function waiveAll() {
    const draft = backend.addDraft({ status: 'draft' })
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, {
      ...backend.state.cycles.get(review.id)!,
      findings: [0, 1, 2].map(index => ({ findingId: `finding-${index}`, reviewItemIndex: index, category: '', kind: 'literary' as const, status: 'unverified' as const })),
    })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    for (let left = 3; left > 0; left--) await act(async () => page.getByRole('button', { name: '不修改此项' }).first().click())
    await expect.element(page.getByRole('button', { name: '确认不修改', exact: true })).toBeVisible()
  }

  it('确认不修改：换到另一部作品，回来后运行侧页还开着，没有换成旧稿的审稿侧页', async () => {
    await waiveAll()
    const { held, release } = holdReviewRead()
    await click('确认不修改')
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce())
    await switchTo(HARBOR, { ...chapterProject(), id: HARBOR.projectId, path: HARBOR.projectPath, sessionLease: HARBOR.leaseId })
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 100)) })
    expect(useStageStore.getState().sheet).toEqual(RUN_SHEET)
    expect(backend.writes('db:review-create')).toEqual([])
  })

  it('按意见修稿：重新打开同一部作品（新的会话），回来后运行侧页还开着，也没有启动修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    const { held, release } = holdReviewRead()
    await click('按 2 项意见修稿')
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce())
    await switchTo({ ...SESSION, leaseId: 'reopened-lease' }, { ...chapterProject(), sessionLease: 'reopened-lease' })
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 100)) })
    expect(useStageStore.getState().sheet).toEqual(RUN_SHEET)
    expect(workflows.createRefineFromReviewWorkflow).not.toHaveBeenCalled()
  })

  it('没换作品、清单本身没通过（留着空白的人工意见）：侧页打开并写明原因', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await click('添加我的意见')
    await act(async () => useStageStore.setState({ sheet: RUN_SHEET }))
    await click('按 3 项意见修稿')
    await vi.waitFor(() => expect(useStageStore.getState().sheet).toEqual({ kind: 'review', filePath: activeTab()!.filePath }))
    await expect.element(page.getByText('请填写或移除空白的人工问题后再确认。')).toBeVisible()
  })
})

describe('长章节读到底，章节动作条仍在眼前', () => {
  const LONG = Array.from({ length: 160 }, (_, index) => `第 ${index + 1} 段。雨还在下，站台的灯一盏接一盏地熄了，他把信纸折好又展开。`).join('\n\n')

  async function openLongMerge() {
    const draft = backend.addDraft({ status: 'draft', content: LONG })
    backend.addReview(draft)
    backend.addRevision(draft).content = LONG.replace(/(第 \d*0 段。)雨还在下/g, '$1雨停了')
    await mount()
    await openDraft(draft.id)
  }

  async function scrollToEndAndHit(name: string) {
    const scroller = document.querySelector<HTMLElement>('.stage-ch-scroll')!
    await vi.waitFor(() => {
      scroller.scrollTop = scroller.scrollHeight
      expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThanOrEqual(scroller.scrollHeight - 1)
    })
    const button = page.getByRole('button', { name, exact: true }).element()
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    return button.contains(hit)
  }

  it('已修稿：滚到正文末尾，定稿按钮仍在视口里，点它打开定稿确认', async () => {
    const draft = backend.addDraft({ status: 'revised', content: LONG })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible()
    expect(await scrollToEndAndHit('定稿')).toBe(true)
    await click('定稿')
    await expect.element(page.getByRole('dialog', { name: '定稿第 3 章？' })).toBeVisible()
  })

  it('读到章末用 Shift+Tab 在动作条里走到定稿：纸面停在章末，不跳回去', async () => {
    const draft = backend.addDraft({ status: 'revised', content: LONG })
    await mount()
    await openDraft(draft.id)
    const finalize = page.getByRole('button', { name: '定稿', exact: true })
    await expect.element(finalize).toBeVisible()
    expect(await scrollToEndAndHit('定稿')).toBe(true)
    const scroller = document.querySelector<HTMLElement>('.stage-ch-scroll')!
    const end = scroller.scrollTop
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.stage-ch-actions-sticky button:not(:disabled)')]
    buttons.at(-1)!.focus({ preventScroll: true })
    for (let step = 1; step < buttons.length; step++) {
      await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
      expect(scroller.scrollTop).toBe(end)
    }
    expect(document.activeElement).toBe(finalize.element())
  })

  it('已审稿且审稿报告开着：滚到正文末尾，修稿主按钮仍在视口里', async () => {
    const draft = backend.addDraft({ status: 'draft', content: LONG })
    backend.addReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('complementary', { name: /审稿/ })).toBeVisible()
    expect(await scrollToEndAndHit('按 2 项意见修稿')).toBe(true)
  })

  it('光标从末尾往上走，滚动后停在动作条下面，不被它挡住', async () => {
    const draft = backend.addDraft({ status: 'draft', content: LONG })
    await mount()
    await openDraft(draft.id)
    await userEvent.click(page.getByText('第 1 段。', { exact: false }))
    await userEvent.keyboard(IS_MAC ? '{Meta>}{End}{/Meta}' : '{Control>}{End}{/Control}')
    const scroller = document.querySelector<HTMLElement>('.stage-ch-scroll')!
    await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0))
    const end = scroller.scrollTop
    for (let step = 0; step < 80; step++) await userEvent.keyboard('{ArrowUp}')
    await vi.waitFor(() => expect(scroller.scrollTop).toBeLessThan(end))
    const bar = document.querySelector('.stage-ch-actions-sticky')!.getBoundingClientRect()
    expect(document.querySelector('.cm-cursor')!.getBoundingClientRect().top).toBeGreaterThanOrEqual(bar.bottom)
  })

  it('有待合并修稿：滚到合并视图末尾，完成合并仍在视口里', async () => {
    await openLongMerge()
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    expect(await scrollToEndAndHit('完成合并')).toBe(true)
  })

  it('合并视图里用 Shift+Tab 往上走，聚焦的段落选择停在动作条下面', async () => {
    await openLongMerge()
    expect(await scrollToEndAndHit('完成合并')).toBe(true)
    const groups = page.getByRole('group', { name: /用哪一版$/ }).elements()
    groups.at(-1)!.querySelector<HTMLElement>('[tabindex="0"]')!.focus()
    const bar = document.querySelector('.stage-ch-merge .stage-ch-actions')!
    for (let step = 0; step < 8; step++) {
      await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
      expect(document.activeElement!.getBoundingClientRect().top).toBeGreaterThanOrEqual(bar.getBoundingClientRect().bottom)
    }
  })

  it('合并视图聚焦后纸面变宽、动作条换成两行：Shift+Tab 聚焦的段落选择仍停在条下面', async () => {
    await openLongMerge()
    host!.style.width = '800px'
    expect(await scrollToEndAndHit('完成合并')).toBe(true)
    const scroller = document.querySelector<HTMLElement>('.stage-ch-scroll')!
    const bar = document.querySelector<HTMLElement>('.stage-ch-merge .stage-ch-actions')!
    page.getByRole('group', { name: /用哪一版$/ }).elements().at(-1)!.querySelector<HTMLElement>('[tabindex="0"]')!.focus()
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    const target = document.activeElement as HTMLElement
    await userEvent.keyboard('{Tab}')
    const oneRow = bar.offsetHeight
    host!.style.width = '1028px'
    await vi.waitFor(() => expect(bar.offsetHeight).toBeGreaterThan(oneRow))
    scroller.scrollTop += target.getBoundingClientRect().top - (scroller.getBoundingClientRect().top + oneRow + 10)
    for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame)
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    expect(document.activeElement).toBe(target)
    expect(target.getBoundingClientRect().top).toBeGreaterThanOrEqual(bar.getBoundingClientRect().bottom)
  })

  const hits = (element: Element) => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
  }

  async function searchFromMiddle() {
    const scroller = document.querySelector<HTMLElement>('.stage-ch-scroll')!
    await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight * 4))
    scroller.scrollTop = scroller.scrollHeight / 2
    const box = scroller.getBoundingClientRect()
    const middle = box.top + box.height / 2
    const line = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('.cm-line')]
        .find(candidate => candidate.textContent && candidate.getBoundingClientRect().top > middle)
      expect(found).toBeDefined()
      return found!
    })
    const reading = line.textContent!
    await userEvent.click(line)
    await userEvent.keyboard('{Control>}f{/Control}')
    return { box, reading, input: document.querySelector<HTMLInputElement>('.cm-search input[name="search"]')! }
  }

  it('读到中段按 Ctrl F：搜索框和动作条都在眼前，读到的那段没被挤出视口，往上找到的匹配不被挡住', async () => {
    const draft = backend.addDraft({ status: 'draft', content: LONG })
    await mount()
    await openDraft(draft.id)
    const { box, reading, input } = await searchFromMiddle()
    expect(hits(input)).toBe(true)
    expect(hits(page.getByRole('button', { name: 'AI 审稿', exact: true }).element())).toBe(true)
    const readingRect = [...document.querySelectorAll('.cm-line')].find(candidate => candidate.textContent === reading)!.getBoundingClientRect()
    expect(readingRect.top).toBeGreaterThanOrEqual(document.querySelector('.cm-panels-top')!.getBoundingClientRect().bottom)
    expect(readingRect.bottom).toBeLessThan(box.bottom)

    await userEvent.keyboard('第 30 段。{Shift>}{Enter}{/Shift}')
    const panel = document.querySelector('.cm-panels-top')!.getBoundingClientRect()
    await vi.waitFor(() => {
      const match = [...document.querySelectorAll('.cm-line')].find(candidate => candidate.textContent!.startsWith('第 30 段。'))
      expect(match).toBeDefined()
      const text = document.createRange()
      text.selectNodeContents(match!)
      expect(text.getClientRects()[0].top).toBeGreaterThanOrEqual(panel.bottom)
    })
  })

  it('先按 Ctrl F、审稿读完动作条才出现：搜索框挪到动作条下面，两者都在眼前', async () => {
    const draft = backend.addDraft({ status: 'draft', content: LONG })
    backend.addReview(draft)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const answer = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:review-cycle-get') await gate
      return answer(channel, ...args)
    })
    await mount()
    await openDraft(draft.id)
    const { input } = await searchFromMiddle()
    expect(document.querySelector('.stage-ch-actions-sticky')).toBeNull()
    await act(async () => release())
    const primary = page.getByRole('button', { name: '按 2 项意见修稿' })
    await expect.element(primary).toBeVisible()
    await vi.waitFor(() => {
      expect(hits(input)).toBe(true)
      expect(hits(primary.element())).toBe(true)
    })
  })
})

describe('恢复前的审稿：主按钮直接是重新审稿（#702）', () => {
  const RESTORED = '审稿内容都还在，但它是作品从备份恢复前做的，不能接着按它修稿或复验。点「重新审稿」，再按新意见修稿。'
  const restoredReview = (draft: ReturnType<typeof backend.addDraft>, patch: Partial<ReviewCycleProjection> = {}) => {
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, restoredHistory: true, ...patch })
    return review
  }

  it('已审稿：主按钮是重新审稿并说明原因，没有按意见修稿与确认不修改；点它只启动新审稿，不写确认记录', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '重新审稿', exact: true })).toBeVisible()
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    expect(page.getByRole('button', { name: '重新审稿', exact: true }).elements()).toHaveLength(1)
    expect(page.getByRole('button', { name: /项意见修稿$|^确认不修改$|^修稿选项$/ }).elements()).toEqual([])
    await expect.element(page.getByRole('complementary', { name: /审稿/ }).getByText('前后矛盾').first()).toBeVisible()

    await click('重新审稿')
    await vi.waitFor(() => expect(workflows.createReviewOnlyWorkflow).toHaveBeenCalledOnce())
    expect(workflows.createReviewOnlyWorkflow.mock.calls[0][0]).not.toHaveProperty('reviewCycleId')
    expect(started()).toHaveLength(1)
    expect(workflows.createRefineFromReviewWorkflow).not.toHaveBeenCalled()
    expect(backend.writes('db:review-create')).toEqual([])
  })

  it('审稿报告只能看：没有勾选、编辑、「不修改此项」、添加意见与修稿指导，页脚不说会用于修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft, { findings: [{ findingId: 'restored-finding', reviewItemIndex: 0, category: '前后矛盾', kind: 'literary', status: 'unverified' }] })
    await mount()
    await openDraft(draft.id)
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await expect.element(sheet.getByText('前后矛盾').first()).toBeVisible()
    const root = sheet.element()
    expect(sheet.getByRole('button', { name: '不修改此项' }).elements()).toEqual([])
    expect(root.querySelectorAll('input, textarea, select')).toHaveLength(0)
    expect(sheet.getByRole('button', { name: /^(编辑|添加我的意见|不修改此项)$/ }).elements()).toEqual([])
    expect(root.textContent).not.toContain('总体修稿指导')
    expect(root.textContent).not.toContain('勾选的意见会用于修稿')
  })

  it('审稿报告只能看时，确认记录里作者写的意见、纳入与否、修稿指导照样读得到', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const ai = restoredReview(draft)
    const snapshot = createHumanConfirmedReviewSnapshot({
      sourceReviewId: ai.id, cycleId: `cycle-${ai.id}`, summary: '', authorGuidance: '先把动机前后理顺。',
      sourceDraft: { id: draft.id, chapterNumber: draft.chapterNumber, version: draft.version, status: draft.status, content: draft.content },
      items: [
        { category: '作者意见', severity: 'warning', description: '列车晚点的原因要交代。', quote: '车窗外的雨', decision: 'apply', origin: 'author' },
        { category: '作者意见', severity: 'warning', description: '站台广播可以删。', decision: 'ignore', origin: 'author' },
      ],
    })!
    backend.addReview(draft, serializeHumanConfirmedReviewSnapshot(snapshot))
    await mount()
    await openDraft(draft.id)
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await expect.element(sheet.getByText('作者意见', { exact: false }).first()).toBeVisible()
    const issues = sheet.element().querySelector('.stage-ch-issues')!
    expect(issues.querySelector('.stage-ch-issue-text')?.textContent).toBe('列车晚点的原因要交代。')
    expect([...issues.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map(box => ({ checked: box.checked, disabled: box.disabled })))
      .toEqual([{ checked: true, disabled: true }, { checked: false, disabled: true }])
    expect(issues.querySelector('.stage-ch-issue-quote')?.textContent).toBe('车窗外的雨')
    expect([...sheet.element().querySelectorAll('.stage-ch-sheet-note')].map(note => note.textContent)).toContain('总体修稿指导：先把动机前后理顺。')
    expect(sheet.element().querySelectorAll('input:not(:disabled), textarea, select')).toHaveLength(0)
  })

  it('读不出逐条意见的恢复前审稿：提示只叫作者看原文，不提已经不出现的「添加我的意见」', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const review = backend.addReview(draft, '')
    backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, restoredHistory: true })
    await mount()
    await openDraft(draft.id)
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await expect.element(sheet.getByText(/这份报告读不出逐条意见/)).toBeVisible()
    expect(sheet.element().textContent).not.toContain('添加我的意见')
  })

  it('审稿数据读回来之前不摆主按钮：恢复前的审稿不会先闪一下按意见修稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    const answer = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get') await new Promise(resolve => setTimeout(resolve, 150))
      return answer(channel, ...args)
    })
    await mount()
    const seen = new Set<string>()
    const observer = new MutationObserver(() => host!.querySelectorAll('.stage-ch-actions .pi-btn').forEach(button => seen.add(button.textContent ?? '')))
    observer.observe(host!, { subtree: true, childList: true, characterData: true })
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '重新审稿', exact: true })).toBeVisible()
    observer.disconnect()
    expect([...seen].filter(label => label.includes('意见修稿'))).toEqual([])
  })

  const recheckPending = { revisionStatus: 'merge-committed' as const, recheckDisposition: 'required' as const, mergedHash: 'b'.repeat(64) }
  async function openRecheckPending(restoredHistory: boolean) {
    const draft = backend.addDraft({ status: 'revised' })
    if (restoredHistory) restoredReview(draft, recheckPending)
    else {
      const review = backend.addReview(draft)
      backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, ...recheckPending })
    }
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible()
  }
  const openReport = async () => {
    await click('更多操作')
    await act(async () => page.getByRole('menuitem', { name: '审稿报告' }).click())
    await expect.element(page.getByRole('complementary', { name: /审稿/ }).getByText('前后矛盾').first()).toBeVisible()
  }

  it('合并过、复验没完成：提示指向重新审稿，审稿报告里没有「重试合并后复验」', async () => {
    await openRecheckPending(true)
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    await expect.element(page.getByRole('button', { name: '重新审稿', exact: true })).toBeVisible()
    await openReport()
    expect(page.getByRole('button', { name: '重试合并后复验' }).elements()).toEqual([])
  })

  it('没导出过的书，合并过、复验没完成：照常提示并在审稿报告里摆「重试合并后复验」', async () => {
    await openRecheckPending(false)
    await expect.element(page.getByText('合并后复验还没完成，可在审稿报告里重试')).toBeVisible()
    await openReport()
    await expect.element(page.getByRole('button', { name: '重试合并后复验' })).toBeVisible()
  })

  it('重试复验期间换成了新审稿、新审稿的循环读失败：旧审稿迟到的重读不把动作条收走', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    const old = backend.addReview(draft)
    backend.state.cycles.set(old.id, { ...backend.state.cycles.get(old.id)!, ...recheckPending })
    await mount()
    await openDraft(draft.id)
    await openReport()
    const answer = backend.invoke.getMockImplementation()!
    const oldReads = vi.fn()
    const freshFailures = vi.fn()
    let fresh = 0
    let recheckReturned = false
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get' && args[0] === fresh) {
        freshFailures()
        throw new Error('PROJECT_DATABASE_BUSY')
      }
      if (channel === 'db:review-cycle-get' && args[0] === old.id && recheckReturned) oldReads()
      return answer(channel, ...args)
    })
    startWorkflow.mockImplementation(async () => {
      fresh = backend.addReview(draft).id
      await act(async () => globalEventBus.emit('WORKFLOW_COMPLETE', { type: 'review', projectPath: SESSION.projectPath, projectSession: SESSION, runId: 'other-review' }))
      await expect.element(page.getByRole('complementary', { name: /审稿/ }).getByText('前后矛盾').first()).toBeVisible()
      await vi.waitFor(() => expect(freshFailures).toHaveBeenCalled())
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
      backend.state.cycles.set(old.id, { ...backend.state.cycles.get(old.id)!, recheckDisposition: 'completed', recheckCount: 1 })
      useWorkflowStore.setState({ history: [{ id: 'recheck-run', status: 'completed' } as never] })
      recheckReturned = true
      return 'recheck-run'
    })
    await click('重试合并后复验')
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(oldReads).toHaveBeenCalled())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
    expect(host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
  })

  it('重试合并后复验跑完：动作条显示复验完成', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, ...recheckPending })
    await mount()
    await openDraft(draft.id)
    await openReport()
    startWorkflow.mockImplementation(async () => {
      backend.addRecheck(draft, review, ['resolved', 'unresolved'])
      useWorkflowStore.setState({ history: [{ id: 'recheck-run', status: 'completed' } as never] })
      await act(async () => globalEventBus.emit('WORKFLOW_COMPLETE', { type: 'review', projectPath: SESSION.projectPath, projectSession: SESSION, runId: 'recheck-run' }))
      return 'recheck-run'
    })
    await click('重试合并后复验')
    await expect.element(page.getByText('复验完成：1 项已解决，1 项未解决')).toBeVisible()
    expect(page.getByText('合并后复验还没完成，可在审稿报告里重试').elements()).toEqual([])
  })

  describe('复验失败的提示不变', () => {
    const proxy = '连不上「网络代理」里设置的代理。请检查「主机地址」和「端口」，打开代理软件，或关掉「启用代理」。'
    it.each([
      // 运行只存 failure（#845 PR-H2）：认不出的失败不存说明，和没有原因一样给兜底说明。
      ['没有原因', {}, '复验任务未完成；可在修复模型或资源问题后再次重试。'],
      ['已登记码', { failure: { code: 'PROJECT_NOT_OPEN' } }, '请先打开项目。'],
      ['码加说明', { failure: { code: 'NETWORK_ERROR', note: catalogNote('error.proxyUnreachable') } }, proxy],
    ] as const)('%s', async (_name, run, expected) => {
      const draft = backend.addDraft({ status: 'revised' })
      const review = backend.addReview(draft)
      backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, ...recheckPending })
      await mount()
      await openDraft(draft.id)
      await openReport()
      startWorkflow.mockImplementation(async () => {
        useWorkflowStore.setState({ history: [{ id: 'recheck-run', status: 'failed', ...run } as never] })
        return 'recheck-run'
      })
      await click('重试合并后复验')
      await expect.element(page.getByText(expected, { exact: true })).toBeVisible()
    })
  })

  it('最新审稿的循环读失败、更早的审稿有循环：仍显示最新一份，不退回更早的', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    const newest = backend.addReview(draft, JSON.stringify({ summary: '', items: [{ category: '人物动机', severity: 'error', description: '他为什么留下没有交代。' }] }))
    failCycleReads(newest.id)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '按 1 项意见修稿' })).toBeVisible()
    await expect.element(page.getByRole('complementary', { name: /审稿/ }).getByText('人物动机').first()).toBeVisible()
    expect(page.getByText(RESTORED).elements()).toEqual([])
  })

  it('恢复前的待合并修稿：合并视图不说合并后会复验', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    Object.assign(backend.addRevision(draft), { restoredHistory: true })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    expect(page.getByText(/合并后会自动复验/).elements()).toEqual([])
  })

  it('恢复后重新审过稿、正文又改回去，恢复前的修稿能合并了：合并视图按这份修稿认循环，不说会复验', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    Object.assign(backend.addRevision(draft), { restoredHistory: true })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    expect(page.getByText(/合并后会自动复验/).elements()).toEqual([])
  })

  it('待合并修稿的循环在存档里读坏被省略：显示的是当前作品的审稿，合并视图也不说会复验', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    Object.assign(backend.addRevision(draft), { unbound: true })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: '完成合并' })).toBeVisible()
    expect(page.getByText(/合并后会自动复验/).elements()).toEqual([])
  })

  it('没导出过的书：按审稿修出的待合并修稿，合并视图照常说会复验', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    backend.addRevision(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText(/合并后会自动复验/)).toBeVisible()
  })

  function failCycleReads(only?: number) {
    const answer = backend.invoke.getMockImplementation()!
    const failed = { count: 0 }
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get' && (only === undefined || args[0] === only)) {
        failed.count += 1
        throw new Error('PROJECT_DATABASE_BUSY')
      }
      return answer(channel, ...args)
    })
    return failed
  }
  const refreshChapter = (runId: string) => act(async () => globalEventBus.emit('WORKFLOW_COMPLETE', { type: 'review', projectPath: SESSION.projectPath, projectSession: SESSION, runId }))

  it('刷新时读审修循环失败：恢复前的审稿仍以重新审稿为主按钮，报告只读', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    const rereads = failCycleReads()
    await refreshChapter('refresh')
    await vi.waitFor(() => expect(rereads.count).toBeGreaterThan(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    expect(page.getByRole('button', { name: '重新审稿', exact: true }).elements()).toHaveLength(1)
    expect(page.getByRole('button', { name: /项意见修稿$|^确认不修改$|^修稿选项$/ }).elements()).toEqual([])
    const sheet = page.getByRole('complementary', { name: /审稿/ })
    await expect.element(sheet.getByText('前后矛盾').first()).toBeVisible()
    expect(sheet.element().querySelectorAll('input:not(:disabled), textarea, select')).toHaveLength(0)
  })

  it('打开时那次读审修循环失败：先按没有循环摆，下次刷新读到恢复前的循环就换成重新审稿', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    const answer = backend.invoke.getMockImplementation()!
    let fail = true
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get' && fail) throw new Error('PROJECT_DATABASE_BUSY')
      return answer(channel, ...args)
    })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: /项意见修稿$/ })).toBeVisible()

    fail = false
    await refreshChapter('refresh')
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    expect(page.getByRole('button', { name: /项意见修稿$/ }).elements()).toEqual([])
  })

  it('两次都读不出审修循环：照旧按没有循环摆出动作条，作者仍能操作', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    const answer = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get') throw new Error('PROJECT_DATABASE_BUSY')
      return answer(channel, ...args)
    })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: /项意见修稿$/ })).toBeVisible()
  })

  it('先前读不出、之后新增审稿时读到了恢复前的循环：动作条按读到的摆，不沿用读失败', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    restoredReview(draft)
    const answer = backend.invoke.getMockImplementation()!
    let fail = true
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get' && fail) throw new Error('PROJECT_DATABASE_BUSY')
      return answer(channel, ...args)
    })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByRole('button', { name: /项意见修稿$/ })).toBeVisible()

    fail = false
    backend.state.cycles.delete(backend.addReview(draft, '').id)
    await refreshChapter('later-review')
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    expect(page.getByRole('button', { name: /项意见修稿$/ }).elements()).toEqual([])
  })

  it('复验完成那次刷新读原审稿的循环失败：留着先前显示的原审稿，不换成复验那份', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    const review = backend.addReview(draft)
    backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, ...recheckPending })
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText('合并后复验还没完成，可在审稿报告里重试')).toBeVisible()

    const rereads = failCycleReads(review.id)
    backend.addRecheck(draft, review, ['resolved', 'unresolved'])
    await refreshChapter('recheck')
    await vi.waitFor(() => expect(rereads.count).toBeGreaterThan(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    await expect.element(page.getByText('合并后复验还没完成，可在审稿报告里重试')).toBeVisible()
    await openReport()
  })

  it('刷新的读还没回来就重新打开了作品：旧会话读回的循环被丢弃，按新会话读到的摆', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    const review = restoredReview(draft)
    await mount()
    await openDraft(draft.id)
    await expect.element(page.getByText(RESTORED)).toBeVisible()
    const answer = backend.invoke.getMockImplementation()!
    let release = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    const held = vi.fn()
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:review-cycle-get' && held.mock.calls.length === 0) {
        held()
        const stale = await answer(channel, ...args)
        await gate
        return stale
      }
      return answer(channel, ...args)
    })
    await refreshChapter('refresh')
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce())

    backend.state.cycles.set(review.id, { ...backend.state.cycles.get(review.id)!, restoredHistory: undefined })
    setActiveProjectSessionContext({ ...SESSION, leaseId: 'reopened-lease' })
    await act(async () => useProjectStore.setState({ currentProject: { ...chapterProject(), sessionLease: 'reopened-lease' } }))
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 100)) })
    await expect.element(page.getByRole('button', { name: '按 2 项意见修稿' })).toBeVisible()
    expect(page.getByText(RESTORED).elements()).toEqual([])
  })
})
