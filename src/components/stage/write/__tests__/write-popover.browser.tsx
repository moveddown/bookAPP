import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import '../../../../index.css'

import type { ModelProfile, ProjectData } from '../../../../shared/ipc-channels'
import type { NarrativeThreadAssignmentInput, NarrativeThreadView } from '../../../../shared/narrative-thread'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { blueprintWritePrefill } from '../../../../services/chapter-write-launch'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useWorkflowStore, type WorkflowDefinition } from '../../../../stores/workflow-store'
import BatchWriteDialog from '../../blueprint/BatchWriteDialog'
import WriteChapterPopover from '../WriteChapterPopover'

const createChapterWorkflow = vi.hoisted(() => vi.fn())
vi.mock('/src/services/workflows/chapter-workflow.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../../services/workflows/chapter-workflow')>()
  createChapterWorkflow.mockImplementation(actual.createChapterWorkflow)
  return { ...actual, createChapterWorkflow }
})

const PROJECT_PATH = 'C:\\novels\\write-popover'
const SESSION = { projectId: 'write-popover', leaseId: 'write-popover-lease', projectPath: PROJECT_PATH }
const originalLLM = useLLMStore.getState()
const originalProject = useProjectStore.getState()
const originalWorkflow = useWorkflowStore.getState()
const originalStage = useStageStore.getState()

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined
let startWorkflow: ReturnType<typeof vi.fn>
let continuityProjections: unknown[]
let exemptions: { stableFactKey: string; reason: string; revoked: boolean; chapterNumber: number | null }[]
let exemptionSave: () => Promise<{ success: boolean; failure?: unknown }>
let continuityGate: Promise<void> | null = null
let authority: unknown
let committedHints: Record<number, unknown>
let persistedBlueprint: ChapterBlueprint
let threadViews: NarrativeThreadView[]
let threadIpc: (channel: string, ...args: unknown[]) => Promise<unknown>
let previousPostProcess: 'running' | 'failed' | null

const storedThreadIpc = async (channel: string, ...args: unknown[]): Promise<unknown> => {
  if (channel === 'db:narrative-thread-list') return threadViews
  if (channel === 'db:narrative-thread-assignment-set') {
    const { planId, chapterNumber, kind, note } = args[0] as NarrativeThreadAssignmentInput
    threadViews = threadViews.map(item => item.id === planId ? {
      ...item,
      targetEndChapter: kind === 'resolve' ? chapterNumber : item.targetEndChapter,
      assignments: [...(item.assignments ?? []).filter(old => old.chapterNumber !== chapterNumber), { chapterNumber, kind, note }],
    } : item)
    return { success: true, threads: threadViews }
  }
  if (channel === 'db:narrative-thread-assignment-remove') {
    const [planId, chapterNumber, restoreEndChapter] = args as [number, number, number | null]
    threadViews = threadViews.map(item => item.id === planId ? {
      ...item,
      targetEndChapter: restoreEndChapter !== null && item.targetEndChapter === chapterNumber ? restoreEndChapter : item.targetEndChapter,
      assignments: (item.assignments ?? []).filter(old => old.chapterNumber !== chapterNumber),
    } : item)
    return { success: true, threads: threadViews }
  }
  throw new Error(`unexpected IPC ${channel}`)
}

const threadView = (id: number, title: string, targetStartChapter: number, targetEndChapter: number): NarrativeThreadView => ({
  id, title, type: '伏笔', targetStartChapter, targetEndChapter, authorIntent: `${title}要有交代。`,
  status: 'planned', dormantChapters: 0, overdue: false, events: [], createdAt: '', updatedAt: '',
})
const CONTINUOUS_AUTHORITY = {
  status: 'continuous', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'e'.repeat(64),
}

const DEAD_KEEPER = [{
  draftId: 1, chapterNumber: 1, chapterTitle: '终局', chapterNotes: '老周死亡',
  source: { draftId: 1, finalizationId: 'finalization-1', chapterNumber: 1, contentHash: 'a'.repeat(64) },
  sourceStatus: 'current',
  facts: [{ category: 'character-state', entities: ['老周'], statement: '老周已经死亡。', sourceChapter: 1, evidence: '老周停止了呼吸。' }],
}]

const BROKEN_WITH_KEEPER = {
  eventId: 'relation:add:line', subjectId: 'lin', subjectName: '林舟', targetId: 'zhou', targetName: '老周', relationshipId: 'line', aspect: 'relation',
  value: '决裂', effectiveChapter: 3, provenance: { kind: 'author', operationId: 'op' }, draftId: null, seq: 1, quote: null,
}
const UNDECIDED_QUOTE = '老周把车票撕成两半。'
const UNDECIDED_RELATION = {
  candidateKey: 'fcs-relation:undecided', source: { draftId: 4, finalizationId: 'f4', chapterNumber: 4, contentHash: 'a'.repeat(64) },
  sourceId: 'lin', sourceName: '林舟', targetId: 'zhou', targetName: '老周', value: '形同陌路', evidence: { text: UNDECIDED_QUOTE }, authorRelations: ['父子'],
}
let pendingRelations: unknown[] = []
const COMPANION_HINTS = { 5: [{ from: '林舟', to: '老周', relation: '亲密同伴' }] }

const BLUEPRINT: ChapterBlueprint = {
  chapterNumber: 5,
  title: '不要回头',
  role: '转折',
  purpose: '让林舟第一次违背信上的警告。',
  keyEvents: '阅读灯熄灭三次；老周查票时叫出林舟母亲的名字。',
  characters: ['林舟', '老周', '阿满'],
  suspenseHook: '座位上放着一张 1998 年的车票。',
  userGuidance: '母亲的声音只出现一次，不要解释来源。',
  notes: '列车驶出站台后，窗外停在 1998 年。',
  notesUpdatedAt: '',
}

function project(): ProjectData {
  return {
    id: 'write-popover',
    sessionLease: 'write-popover-lease',
    name: '雨夜列车',
    path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑', subGenre: '', targetAudience: '成人', totalChapters: 24, wordsPerChapter: 2600,
      plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '雨夜列车', worldSetting: '',
      goldenFinger: '', protagonistProfile: '', globalGuidance: '',
    },
    characterStates: '',
    createdAt: '',
    updatedAt: '',
  }
}

function model(id: string): ModelProfile {
  return {
    id, name: id.toUpperCase(), provider: 'custom', protocol: 'openai', modelName: id, apiKey: 'test-only-key',
    baseUrl: 'https://models.example/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
  }
}

function installIpc() {
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:draft-authority-sequence') return authority
    if (channel === 'db:blueprint-get-all') return [BLUEPRINT]
    if (channel === 'db:blueprint-get') return persistedBlueprint
    if (channel === 'db:blueprint-relationship-hints') return committedHints
    if (channel === 'db:character-continuity-preflight-nodes') return [BROKEN_WITH_KEEPER]
    if (channel === 'finalized-character:list-relation-candidates') return pendingRelations
    if (channel === 'db:character-get-all') return [{ id: 1 }]
    if (channel === 'db:draft-get-finalized') return { chapterNumber: Number(args[0]) }
    if (channel === 'db:post-process-get-latest-run') return previousPostProcess && { id: 'post-4', sourceLabel: '第4章定稿', allCriticalPassed: false, createdAt: '', updatedAt: '' }
    if (channel === 'db:post-process-get-steps') return [{ stepKey: 'chapter_notes', label: '章节剧情要点', critical: true, ok: false, errorMsg: previousPostProcess === 'failed' ? '模型返回的格式不对' : '', lastAttemptAt: '', attemptCount: previousPostProcess === 'failed' ? 3 : 0 }]
    if (channel === 'db:continuity-list-before') {
      await continuityGate
      return continuityProjections
    }
    if (channel === 'db:consistency-exemption-list') return exemptions
    if (channel === 'db:consistency-exemption-save') {
      const result = await exemptionSave()
      if (result.success) exemptions = [...exemptions, { stableFactKey: String(args[0]), reason: String(args[1]), revoked: false, chapterNumber: args[2] as number | null }]
      return result
    }
    if (channel === 'db:consistency-exemption-revoke') {
      exemptions = exemptions.map(item => item.stableFactKey === args[0] && item.chapterNumber === args[1] ? { ...item, revoked: true } : item)
      return { success: true }
    }
    if (channel.startsWith('db:narrative-thread-')) return threadIpc(channel, ...args)
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
}

function launched() {
  expect(createChapterWorkflow).toHaveBeenCalledOnce()
  expect(startWorkflow).toHaveBeenCalledOnce()
  const [chapterInfo, session, options] = createChapterWorkflow.mock.calls[0]
  const definition = startWorkflow.mock.calls[0][0] as WorkflowDefinition
  const { steps, onComplete, projectSession, ...fields } = definition
  const invoke = (window as unknown as { aiNovelAPI: { invoke: ReturnType<typeof vi.fn> } }).aiNovelAPI.invoke
  return {
    chapterInfo, session, options, fields, projectSession,
    steps: steps.map(step => step.name), onComplete: onComplete?.message,
    stepByStep: startWorkflow.mock.calls[0][1],
    projectFileCalls: invoke.mock.calls.map(([channel]) => String(channel)).filter(channel => channel.startsWith('fs:')),
  }
}

const textColor = (element: Element) => getComputedStyle(element).color

function dangerColor() {
  const probe = document.querySelector('.paper-ink')!.appendChild(document.createElement('span'))
  probe.style.color = 'var(--danger)'
  const color = textColor(probe)
  probe.remove()
  return color
}

async function render(node: React.ReactNode) {
  await act(async () => root?.render(<div className="paper-ink"><div style={{ display: 'flex', justifyContent: 'flex-end' }}>{node}</div></div>))
}

beforeEach(async () => {
  await page.viewport(1280, 900)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([1280, 900]))
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  createChapterWorkflow.mockClear()
  continuityProjections = []
  exemptions = []
  exemptionSave = async () => ({ success: true })
  continuityGate = null
  authority = CONTINUOUS_AUTHORITY
  committedHints = {}
  persistedBlueprint = BLUEPRINT
  threadViews = []
  threadIpc = storedThreadIpc
  previousPostProcess = null
  startWorkflow = vi.fn(async () => 'write-popover-run')
  useLocaleStore.setState({ locale: 'zh-CN' })
  pendingRelations = []
  useProjectStore.setState({ currentProject: project() })
  setActiveProjectSessionContext(SESSION)
  useLLMStore.setState({ models: [model('glm'), model('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: startWorkflow as never, addLog: vi.fn() as never })
  useStageStore.setState({ writeRequest: null })
  installIpc()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useLLMStore.setState(originalLLM)
  useProjectStore.setState(originalProject)
  useWorkflowStore.setState(originalWorkflow)
  useStageStore.setState(originalStage)
})

function expectedLaunch(changes: { generationModelId: string; userGuidance: string; knowledgeQueryHint?: string }) {
  const { generationModelId, userGuidance, knowledgeQueryHint } = changes
  return {
    chapterInfo: {
      projectPath: PROJECT_PATH, chapterNumber: 5, title: '不要回头', role: '转折', purpose: '让林舟第一次违背信上的警告。',
      characters: ['林舟', '老周', '阿满'], keyEvents: '阅读灯熄灭三次；老周查票时叫出林舟母亲的名字。',
      suspenseHook: '座位上放着一张 1998 年的车票。', userGuidance, wordsTarget: 2600, knowledgeQueryHint,
    },
    session: SESSION,
    options: { generationModelId },
    fields: { type: 'chapter_creation', projectPath: PROJECT_PATH, uiLocale: 'zh-CN', generationModelId, chapterWordsTarget: 2600,
      resourceKeys: ['chapter:5'], readResourceKeys: ['novel-config', 'architecture', 'blueprints'], title: '第 5 章 · 写稿',
      backgroundNotice: { stage: 'draft', chapterNumber: 5 } },
    projectSession: SESSION,
    steps: [{ key: 'chapter.draft' }],
    onComplete: '第5章草稿已生成',
    stepByStep: false,
    projectFileCalls: [],
  }
}

describe('写前的线索：延后与指定本章推进', () => {
  const popover = page.getByRole('dialog', { name: '本次写作选项' })
  const hint = (count: number) => page.getByRole('button', { name: `本章要处理 ${count} 条线索` })
  const renderPopover = () => render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
  const threadRow = (title: string) => popover.getByRole('listitem').filter({ hasText: title })
  const threadCalls = (channel: string) => (window as unknown as { aiNovelAPI: { invoke: ReturnType<typeof vi.fn> } }).aiNovelAPI.invoke.mock.calls.filter(([name]) => name === channel)

  it('到期不自动开弹层，小字写明条数，点它打开；主按钮仍是一下开写', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5), threadView(2, '父亲的旧信', 1, 2)]
    await renderPopover()
    await expect.element(hint(2)).toBeVisible()
    expect(popover.query()).toBeNull()

    await act(async () => hint(2).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('本章到期')
    await expect.element(threadRow('父亲的旧信')).toHaveTextContent('逾期 3 章')
    expect([...document.querySelectorAll('.stage-write-thread b')].map(node => node.textContent)).toEqual(['父亲的旧信', '青铜钥匙'])

    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
  })

  it('延后一章立刻生效并留备注，这一行变成可撤销，撤销后回到任务', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5)]
    await renderPopover()
    await act(async () => hint(1).click())

    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 6 章')
    expect(threadCalls('db:narrative-thread-assignment-set')[0]![1]).toEqual({
      planId: 1, chapterNumber: 6, writingChapter: 5, kind: 'resolve', note: '写第 5 章时延后',
    })
    expect(hint(1).query()).toBeNull()

    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '撤销' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('本章到期')
    expect(threadCalls('db:narrative-thread-assignment-remove')[0]!.slice(1, 4)).toEqual([1, 6, 5])
    await expect.element(hint(1)).toBeVisible()
  })

  it('打开弹层时发出的列表读取在延后之后才回来：这一行仍是已延后', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5)]
    const beforeDefer = threadViews
    let finishOpenList: (() => void) | null = null
    let lists = 0
    threadIpc = async (channel, ...args) => {
      if (channel === 'db:narrative-thread-list' && ++lists === 2) return new Promise(resolve => { finishOpenList = () => resolve(beforeDefer) })
      return storedThreadIpc(channel, ...args)
    }
    await renderPopover()
    await act(async () => hint(1).click())
    await vi.waitFor(() => expect(finishOpenList).toBeTypeOf('function'))
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 6 章')

    await act(async () => finishOpenList!())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })

    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 6 章')
  })

  it('延后三章从正在写的章算，撤销后回到原来的逾期章数', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 2)]
    await renderPopover()
    await act(async () => hint(1).click())
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后三章' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 8 章')
    expect(threadViews[0]!.targetEndChapter).toBe(8)

    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '撤销' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('逾期 3 章')
  })

  it('第 5 章的撤销不带到第 6 章：第 6 章里它是到期任务', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5)]
    await renderPopover()
    await act(async () => hint(1).click())
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 6 章')
    await userEvent.keyboard('{Escape}')

    await render(<WriteChapterPopover chapterNumber={6} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 6 章" />)
    await act(async () => hint(1).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('本章到期')
    expect(popover.getByRole('button', { name: '撤销' }).query()).toBeNull()
  })

  it('超过 6 条时全部列出，只有进任务的标任务，其余标本次不进任务并能延后，小字只数进任务的', async () => {
    threadViews = Array.from({ length: 8 }, (_, index) => threadView(index + 1, `线索${index + 1}`, 1, 2))
    await renderPopover()
    await act(async () => hint(6).click())
    await vi.waitFor(() => expect(document.querySelectorAll('.stage-write-thread')).toHaveLength(8))
    const leftOut = [...document.querySelectorAll('.stage-write-thread')]
      .filter(row => row.textContent?.includes('本次不进任务'))
      .map(row => row.querySelector('b')?.textContent)
    expect(leftOut).toEqual(['线索7', '线索8'])
    await expect.element(popover.getByText('另有 2 条本次不进任务')).toBeVisible()
    await expect.element(threadRow('线索1')).toHaveTextContent('逾期 3 章')
    await expect.element(threadRow('线索7')).toHaveTextContent('逾期 3 章 · 本次不进任务')
    const statusColor = (title: string) => getComputedStyle(threadRow(title).element().querySelector('small')!).color
    expect(statusColor('线索7')).toBe(statusColor('线索1'))

    await act(async () => threadRow('线索8').getByRole('button', { name: '延后一章' }).click())
    expect(threadCalls('db:narrative-thread-assignment-set')[0]![1]).toMatchObject({ planId: 8, chapterNumber: 6, kind: 'resolve' })
    await expect.element(threadRow('线索8')).toHaveTextContent('已延到第 6 章')
    expect(statusColor('线索8')).not.toBe(statusColor('线索1'))
  })

  it('区间内的线索收在折叠区，设为本章推进后进任务，可撤销', async () => {
    threadViews = [threadView(1, '父亲的旧信', 3, 9)]
    await renderPopover()
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await act(async () => popover.getByText('也可以本章推进').click())
    await act(async () => threadRow('父亲的旧信').getByRole('button', { name: '本章推进' }).click())
    await expect.element(hint(1)).toBeVisible()
    expect(threadCalls('db:narrative-thread-assignment-set')[0]![1]).toMatchObject({ planId: 1, chapterNumber: 5, kind: 'advance' })

    await act(async () => threadRow('父亲的旧信').getByRole('button', { name: '撤销' }).click())
    await vi.waitFor(() => expect(hint(1).query()).toBeNull())
  })

  it('线索读不出来：不出小字和线索区，弹层其余正常，照常开写', async () => {
    threadIpc = async () => { throw new Error('THREADS_UNAVAILABLE') }
    await renderPopover()
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(popover.getByLabelText(/本次模型/)).toBeVisible()
    expect(page.getByRole('region', { name: '本章线索' }).query()).toBeNull()
    expect(popover.getByRole('alert').query()).toBeNull()
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
  })

  it('延后没保存上：一句人话，线索仍在任务里，再点能成功', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5)]
    threadIpc = async (channel, ...args) => channel === 'db:narrative-thread-assignment-set'
      ? { success: false, failure: { code: 'PLOT_THREAD_WRITE_FAILED', note: { key: 'error.plotThreadWriteFailed' } } } : storedThreadIpc(channel, ...args)
    await renderPopover()
    await act(async () => hint(1).click())
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())

    await expect.element(popover.getByRole('alert')).toHaveTextContent('线索还在本章任务里。延后没保存上，再点一次试试。')
    expect(document.body.textContent).not.toContain('NARRATIVE_THREAD')
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('本章到期')

    threadIpc = storedThreadIpc
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())
    await expect.element(threadRow('青铜钥匙')).toHaveTextContent('已延到第 6 章')
    expect(popover.getByRole('alert').query()).toBeNull()
  })

  it('换了项目后才到的线索响应不写进当前弹层', async () => {
    let finishOldList!: (threads: NarrativeThreadView[]) => void
    threadIpc = async channel => {
      if (channel !== 'db:narrative-thread-list') throw new Error(`unexpected IPC ${channel}`)
      return new Promise(resolve => { finishOldList = resolve })
    }
    await renderPopover()
    await vi.waitFor(() => expect(finishOldList).toBeTypeOf('function'))
    const oldFinish = finishOldList

    threadIpc = async () => []
    const next = { ...project(), id: 'other', sessionLease: 'other-lease', path: 'C:\\novels\\other' }
    await act(async () => {
      useProjectStore.setState({ currentProject: next })
      setActiveProjectSessionContext({ projectId: 'other', leaseId: 'other-lease', projectPath: 'C:\\novels\\other' })
    })
    await act(async () => oldFinish([threadView(1, '上一部的线索', 1, 5)]))

    expect(hint(1).query()).toBeNull()
  })

  it('换了项目后才到的保存失败不显示在当前弹层', async () => {
    threadViews = [threadView(1, '青铜钥匙', 1, 5)]
    let failSave!: (error: Error) => void
    threadIpc = async (channel, ...args) => channel === 'db:narrative-thread-assignment-set'
      ? new Promise((_resolve, reject) => { failSave = reject }) : storedThreadIpc(channel, ...args)
    await renderPopover()
    await act(async () => hint(1).click())
    await act(async () => threadRow('青铜钥匙').getByRole('button', { name: '延后一章' }).click())
    await vi.waitFor(() => expect(failSave).toBeTypeOf('function'))

    threadViews = [threadView(2, '这一部的线索', 1, 5)]
    const next = { ...project(), id: 'other', sessionLease: 'other-lease', path: 'C:\\novels\\other' }
    await act(async () => {
      useProjectStore.setState({ currentProject: next })
      setActiveProjectSessionContext({ projectId: 'other', leaseId: 'other-lease', projectPath: 'C:\\novels\\other' })
    })
    await act(async () => failSave(new Error('SAVE_FAILED')))

    expect(popover.getByRole('alert').query()).toBeNull()
  })

  it('英文界面的条数、状态和备注都是英文', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    threadViews = [threadView(1, 'Bronze key', 1, 2)]
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="Write chapter 5" />)
    const dialog = page.getByRole('dialog', { name: 'Options for this run' })
    await act(async () => page.getByRole('button', { name: '1 thread to handle here' }).click())
    await expect.element(dialog.getByRole('listitem').filter({ hasText: 'Bronze key' })).toHaveTextContent('3 overdue')
    await act(async () => dialog.getByRole('button', { name: 'Move 1 on' }).click())
    await expect.element(dialog.getByRole('listitem').filter({ hasText: 'Bronze key' })).toHaveTextContent('Moved to Ch. 6')
    expect(threadCalls('db:narrative-thread-assignment-set')[0]![1]).toMatchObject({ note: 'Moved on while writing Ch. 5' })
    expect(document.querySelector('.stage-write-threads')?.textContent).not.toMatch(/[\u4e00-\u9fff]/u)
  })

  it('\u82f1\u6587\u754c\u9762\u53ea\u591a\u51fa 1 \u6761\u65f6\u7528\u5355\u6570', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    threadViews = Array.from({ length: 7 }, (_, index) => threadView(index + 1, `Thread ${index + 1}`, 1, 2))
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="Write chapter 5" />)
    await act(async () => page.getByRole('button', { name: '6 threads to handle here' }).click())
    await expect.element(page.getByText('1 more stays out of this run')).toBeVisible()
  })

  it('\u6bcf\u884c\u6309\u94ae\u7684\u8bfb\u5c4f\u540d\u79f0\u5e26\u4e0a\u7ebf\u7d22\u540d\uff0c\u51e0\u6761\u7ebf\u7d22\u4e4b\u95f4\u5206\u5f97\u6e05', async () => {
    threadViews = [threadView(1, '\u9752\u94dc\u94a5\u5319', 1, 2), threadView(2, '\u7236\u4eb2\u7684\u65e7\u4fe1', 1, 2)]
    await renderPopover()
    await act(async () => hint(2).click())
    await expect.element(popover.getByRole('button', { name: '\u5ef6\u540e\u4e00\u7ae0\uff1a\u7236\u4eb2\u7684\u65e7\u4fe1', exact: true })).toBeVisible()
    await act(async () => popover.getByRole('button', { name: '\u5ef6\u540e\u4e09\u7ae0\uff1a\u9752\u94dc\u94a5\u5319', exact: true }).click())
    await expect.element(popover.getByRole('button', { name: '\u64a4\u9500\uff1a\u9752\u94dc\u94a5\u5319', exact: true })).toBeVisible()
  })
})

describe('写作此章弹层', () => {
  it('同一蓝图下直接写作，交给工作流的参数与旧的章节创作对话框一致', async () => {
    const prefill = blueprintWritePrefill(BLUEPRINT)
    await render(<WriteChapterPopover chapterNumber={BLUEPRINT.chapterNumber} blueprint={prefill} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())

    expect(launched()).toEqual(expectedLaunch({ generationModelId: 'grok', userGuidance: '母亲的声音只出现一次，不要解释来源。' }))
    expect(page.getByRole('dialog', { name: '本次写作选项' }).query()).toBeNull()
  })

  it('弹层改了模型、指导与检索关键词时，结果与旧对话框改同样三项一致', async () => {
    const prefill = blueprintWritePrefill(BLUEPRINT)
    await render(<WriteChapterPopover chapterNumber={BLUEPRINT.chapterNumber} blueprint={prefill} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await expect.element(popover.getByLabelText(/作者微操指导/)).toHaveValue('母亲的声音只出现一次，不要解释来源。')
    await act(async () => popover.getByLabelText(/本次模型/).selectOptions('glm'))
    await act(async () => popover.getByLabelText(/作者微操指导/).fill('结尾停在回头之前。'))
    await popover.getByText('更多').click()
    await act(async () => popover.getByLabelText(/知识库检索关键词/).fill('列车时刻表'))
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())

    expect(launched()).toEqual(expectedLaunch({ generationModelId: 'glm', userGuidance: '结尾停在回头之前。', knowledgeQueryHint: '列车时刻表' }))
  })

  it('选项只用于这一次：写完后再打开，指导、模型与检索关键词回到蓝图与默认', async () => {
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByLabelText(/本次模型/).selectOptions('glm'))
    await act(async () => popover.getByLabelText(/作者微操指导/).fill('只用于第 5 章的指导'))
    await act(async () => popover.getByText('更多').click())
    await act(async () => popover.getByLabelText(/知识库检索关键词/).fill('列车时刻表'))
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())

    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(popover.getByLabelText(/作者微操指导/)).toHaveValue(BLUEPRINT.userGuidance)
    await expect.element(popover.getByLabelText(/本次模型/)).toHaveValue('grok')
    await act(async () => popover.getByText('更多').click())
    await expect.element(popover.getByLabelText(/知识库检索关键词/)).toHaveValue('')
  })

  it('「写稿」在分工模型里另有指定时，弹层预选它并用它写', async () => {
    useLLMStore.setState({ stageModelIds: { drafting: 'glm' } })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' }).getByLabelText(/本次模型/)).toHaveValue('glm')
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())

    expect(launched()).toEqual(expectedLaunch({ generationModelId: 'glm', userGuidance: '母亲的声音只出现一次，不要解释来源。' }))
  })

  it('批量创作在「写稿」另有指定时预选它', async () => {
    useLLMStore.setState({ stageModelIds: { drafting: 'glm' } })
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    await expect.element(page.getByRole('dialog', { name: '批量创作' }).getByLabelText(/本次模型/)).toHaveValue('glm')
  })

  it('删掉中间的章后批量创作照常可用：从最后一章之后开始，并说明不补缺的章（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 2, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'f'.repeat(64),
    }
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    const dialog = page.getByRole('dialog', { name: '批量创作' })
    await expect.element(dialog).toHaveTextContent('批量只往后写，不补缺的第 2～3 章；缺的章请在蓝图页单独写。')
    await expect.element(dialog.getByText('第 5 章', { exact: true })).toBeVisible()
    await expect.element(dialog.getByRole('button', { name: '开始写 1 章' })).toBeEnabled()
  })

  it('批量开写时定稿序列已失效：只说明重复定稿，不再留着之前的缺口提示（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 2, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'f'.repeat(64),
    }
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    const dialog = page.getByRole('dialog', { name: '批量创作' })
    await expect.element(dialog).toHaveTextContent('批量只往后写')

    authority = { status: 'invalid', lastChapterNumber: 4, gaps: [], duplicateChapterNumbers: [4], authorityFingerprint: 'f'.repeat(64) }
    await act(async () => dialog.getByRole('button', { name: '开始写 1 章' }).click())

    await expect.element(dialog).toHaveTextContent('权威定稿的第 4 章存在重复记录')
    expect(dialog.element().textContent).not.toContain('批量只往后写')
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('批量对话框重新读取定稿序列失败时，不再留着之前的缺口提示（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 2, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'f'.repeat(64),
    }
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    await expect.element(page.getByRole('dialog', { name: '批量创作' })).toHaveTextContent('批量只往后写')

    authority = { status: 'invalid', lastChapterNumber: 4, gaps: [], duplicateChapterNumbers: [4], authorityFingerprint: 'f'.repeat(64) }
    await act(async () => useLocaleStore.setState({ locale: 'en-US' }))

    const dialog = page.getByRole('dialog', { name: 'Batch write' })
    await expect.element(dialog).toHaveTextContent('Finalized authority has duplicate records for Chapters 4')
    expect(dialog.element().textContent).not.toContain('Batch writing only continues forward')
  })

  it('弹层只有本次模型、作者微操指导与折叠的更多，不重复蓝图字段', async () => {
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await expect.element(popover).toBeVisible()
    const labels = [...popover.element().querySelectorAll('label')].map(label => label.textContent)
    expect(labels).toEqual(['本次模型 只用于这一次', '作者微操指导 可选', '知识库检索关键词 可选'])
    expect(popover.element().querySelector('details')?.open).toBe(false)
    expect(popover.element().textContent).not.toMatch(/章节号|目标字数|章节定位|出场角色|关键事件/)
  })

  it('一致性预检有提醒时不启动，在弹层里说明；仅本次忽略后才开始写', async () => {
    continuityProjections = [{
      draftId: 1, chapterNumber: 1, chapterTitle: '终局', chapterNotes: '老周死亡',
      source: { draftId: 1, finalizationId: 'finalization-1', chapterNumber: 1, contentHash: 'a'.repeat(64) },
      sourceStatus: 'current',
      facts: [{ category: 'character-state', entities: ['老周'], statement: '老周已经死亡。', sourceChapter: 1, evidence: '老周停止了呼吸。' }],
    }]
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await expect.element(popover.getByRole('region', { name: '一致性预检' })).toBeVisible()
    await expect.element(popover.getByText(/一致性预检 · 1 条线索提醒/)).toBeVisible()
    expect(startWorkflow).not.toHaveBeenCalled()

    await act(async () => popover.getByRole('button', { name: '改蓝图后重检' }).click())
    await expect.element(popover.getByRole('region', { name: '一致性预检' })).toBeVisible()
    expect(startWorkflow).not.toHaveBeenCalled()

    await act(async () => popover.getByRole('button', { name: '仅本次忽略' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    expect(exemptions).toEqual([])
  })

  it('一键确认有意安排后重检并开始写，只豁免这一章；已保存的安排可以在弹层里撤销', async () => {
    continuityProjections = [{
      draftId: 1, chapterNumber: 1, chapterTitle: '终局', chapterNotes: '老周死亡',
      source: { draftId: 1, finalizationId: 'finalization-1', chapterNumber: 1, contentHash: 'a'.repeat(64) },
      sourceStatus: 'current',
      facts: [{ category: 'character-state', entities: ['老周'], statement: '老周已经死亡。', sourceChapter: 1, evidence: '老周停止了呼吸。' }],
    }]
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByRole('button', { name: '这是有意安排' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    expect(exemptions).toMatchObject([{ reason: '作者确认是有意安排', revoked: false, chapterNumber: 5 }])

    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    await popover.getByText('已保存安排（1）').click()
    await act(async () => popover.getByRole('button', { name: '撤销' }).click())
    await vi.waitFor(() => expect(exemptions).toMatchObject([{ revoked: true }]))
  })

  it('前置条件不满足时弹层打开并写明原因，不启动', async () => {
    await render(<WriteChapterPopover chapterNumber={7} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 7 章" />)
    await act(async () => page.getByRole('button', { name: '写第 7 章' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' }).getByRole('alert')).toHaveTextContent('第 7 章现在还不能写。现在可以写第 5 章')
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('上一章定稿后还在整理时点写作：说明还在处理，不说处理失败', async () => {
    previousPostProcess = 'running'
    useWorkflowStore.setState({ activeRuns: [{ id: 'finalize-4', projectPath: PROJECT_PATH, resourceKeys: ['chapter:4'], title: '第 4 章 · 定稿', status: 'running' } as never] })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const dialog = page.getByRole('dialog', { name: '本次写作选项' })
    const note = dialog.getByRole('status')
    await expect.element(note).toHaveTextContent('第 4 章已定稿，后台还在整理这一章，很快就好，请稍后再试。')
    await expect.element(note).not.toHaveTextContent('失败')
    expect(dialog.getByRole('alert').query()).toBeNull()
    expect(textColor(note.element())).toBe(textColor(dialog.getByText('这些选项只用于本次写作').element()))
    expect(textColor(note.element())).not.toBe(dangerColor())
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('批量创作：上一章还在整理时也说明还在处理，不用错误样式', async () => {
    previousPostProcess = 'running'
    useWorkflowStore.setState({ activeRuns: [{ id: 'finalize-4', projectPath: PROJECT_PATH, resourceKeys: ['chapter:4'], title: '第 4 章 · 定稿', status: 'running' } as never] })
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    const dialog = page.getByRole('dialog', { name: '批量创作' })
    await act(async () => dialog.getByLabelText(/写几章/).fill('1'))
    await act(async () => dialog.getByRole('button', { name: '开始写 1 章' }).click())
    const note = dialog.getByRole('status')
    await expect.element(note).toHaveTextContent('第 4 章已定稿，后台还在整理这一章，很快就好，请稍后再试。')
    expect(dialog.getByRole('alert').query()).toBeNull()
    expect(textColor(note.element())).toBe(textColor(dialog.getByText('将写第 5～5 章').element()))
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('上一章定稿后处理真失败了：照旧用错误样式指向失败的步骤', async () => {
    previousPostProcess = 'failed'
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const alert = page.getByRole('dialog', { name: '本次写作选项' }).getByRole('alert')
    await expect.element(alert).toHaveTextContent('处理「定稿后处理」里失败的步骤')
    expect(textColor(alert.element())).toBe(dangerColor())
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('删掉中间的章后，缺口第一章可以写，缺口里其余的章被拦下并列出能写的章（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 4, nextChapterNumber: 5, gaps: [{ from: 2, to: 3, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'f'.repeat(64),
    }
    await render(<>
      <WriteChapterPopover chapterNumber={3} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 3 章" />
      <WriteChapterPopover chapterNumber={2} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 2 章" />
    </>)

    await act(async () => page.getByRole('button', { name: '写第 3 章' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' }).getByRole('alert'))
      .toHaveTextContent('第 3 章现在还不能写。现在可以写第 2、5 章，从蓝图进入。')
    expect(startWorkflow).not.toHaveBeenCalled()
    await act(async () => page.getByRole('button', { name: '写第 2 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    expect(createChapterWorkflow.mock.calls[0][0]).toMatchObject({ chapterNumber: 2 })
  })

  it('第 3、4 章进了回收站：写作弹层对第 3 章放行，对第 4 章拦下并列出第 3、13 章（#564）', async () => {
    authority = {
      status: 'gapped', lastChapterNumber: 12, nextChapterNumber: 13, gaps: [{ from: 3, to: 4, cause: 'deleted' }],
      duplicateChapterNumbers: [], authorityFingerprint: 'f'.repeat(64),
    }
    await render(<>
      <WriteChapterPopover chapterNumber={4} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 4 章" />
      <WriteChapterPopover chapterNumber={3} blueprint={blueprintWritePrefill(BLUEPRINT)} label="重写第 3 章" />
    </>)

    await act(async () => page.getByRole('button', { name: '写第 4 章' }).click())
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' }).getByRole('alert'))
      .toHaveTextContent('第 4 章现在还不能写。现在可以写第 3、13 章')
    expect(startWorkflow).not.toHaveBeenCalled()
    await act(async () => page.getByRole('button', { name: '重写第 3 章' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    expect(createChapterWorkflow.mock.calls[0][0]).toMatchObject({ chapterNumber: 3 })
  })

  it('定稿后打开下一章等请求：挂着这一章按钮的弹层自己打开并清掉请求', async () => {
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    expect(page.getByRole('dialog', { name: '本次写作选项' }).query()).toBeNull()
    await act(async () => useStageStore.setState({ writeRequest: { session: SESSION, chapterNumber: 5 } }))
    await expect.element(page.getByRole('dialog', { name: '本次写作选项' })).toBeVisible()
    expect(useStageStore.getState().writeRequest).toBeNull()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('被挡下时作者改过的选项都留着，改好条件后照原样再试', async () => {
    await render(<WriteChapterPopover chapterNumber={7} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 7 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByLabelText(/本次模型/).selectOptions('glm'))
    await act(async () => popover.getByLabelText(/作者微操指导/).fill('被挡下前写的指导'))
    await act(async () => popover.getByText('更多').click())
    await act(async () => popover.getByLabelText(/知识库检索关键词/).fill('列车时刻表'))
    await act(async () => page.getByRole('button', { name: '写第 7 章' }).click())
    await expect.element(popover.getByRole('alert')).toHaveTextContent('第 7 章现在还不能写。现在可以写第 5 章')
    await expect.element(popover.getByLabelText(/作者微操指导/)).toHaveValue('被挡下前写的指导')
    await expect.element(popover.getByLabelText(/本次模型/)).toHaveValue('glm')
    await expect.element(popover.getByLabelText(/知识库检索关键词/)).toHaveValue('列车时刻表')
  })

  it('一致性预检提醒时作者改过的选项都留着，仅本次忽略后按这些选项写', async () => {
    continuityProjections = DEAD_KEEPER
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '本次写作选项' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByLabelText(/作者微操指导/).fill('预检前写的指导'))
    await act(async () => popover.getByText('更多').click())
    await act(async () => popover.getByLabelText(/知识库检索关键词/).fill('列车时刻表'))
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    await expect.element(popover.getByRole('region', { name: '一致性预检' })).toBeVisible()
    await expect.element(popover.getByLabelText(/作者微操指导/)).toHaveValue('预检前写的指导')
    await expect.element(popover.getByLabelText(/知识库检索关键词/)).toHaveValue('列车时刻表')
    await act(async () => popover.getByRole('button', { name: '仅本次忽略' }).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    expect(launched().chapterInfo).toMatchObject({ userGuidance: '预检前写的指导', knowledgeQueryHint: '列车时刻表' })
  })

  it.each([[1280, 720], [1024, 640]])('%i×%i 下三条预检提醒时弹层停在视口内，内部滚到底点得到「仅本次忽略」，内部滚动不关闭弹层', async (width, height) => {
    await page.viewport(width, height)
    await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    continuityProjections = [{
      ...DEAD_KEEPER[0],
      facts: ['老周', '阿满', '林舟'].map(name => ({ category: 'character-state', entities: [name], statement: `${name}已经死亡。`, sourceChapter: 1, evidence: `${name}停止了呼吸。` })),
    }]
    await act(async () => root?.render(
      <div className="paper-ink stage-shell" style={{ paddingTop: 120, display: 'flex', justifyContent: 'flex-end' }}>
        <WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />
      </div>,
    ))
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await expect.element(popover.getByText(/一致性预检 · 3 条线索提醒/)).toBeVisible()
    const layer = popover.element() as HTMLElement
    await Promise.all(layer.getAnimations().map(animation => animation.finished))
    expect(layer.getBoundingClientRect().bottom).toBeLessThanOrEqual(height - 8)
    await act(async () => {
      layer.scrollTop = layer.scrollHeight
      await new Promise(resolve => layer.addEventListener('scroll', resolve, { once: true }))
    })
    const ignore = popover.getByRole('button', { name: '仅本次忽略' }).element()
    const rect = ignore.getBoundingClientRect()
    expect(rect.bottom).toBeLessThanOrEqual(layer.getBoundingClientRect().bottom)
    expect(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)).toBe(ignore)
    await page.screenshot({ path: `../../../../../.runtime/rdx3-shots/write-popover-${width}x${height}.png` })
    await act(async () => (ignore as HTMLButtonElement).click())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
  })

  it('在新外壳里 Tab 到拆分主按钮的两半，各自都有焦点环', async () => {
    await act(async () => root?.render(
      <div className="paper-ink stage-shell"><WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" /></div>,
    ))
    const ring = (element: Element) => getComputedStyle(element).boxShadow
    await userEvent.tab()
    expect(document.activeElement?.textContent).toBe('写第 5 章')
    expect(ring(document.activeElement!)).toMatch(/^rgb\(255, 254, 251\) 0px 0px 0px 2px, rgb\(44, 74, 140\) 0px 0px 0px 4px, /)
    await userEvent.tab()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('本次写作选项')
    expect(ring(document.activeElement!)).toMatch(/^rgb\(255, 254, 251\) 0px 0px 0px 2px, rgb\(44, 74, 140\) 0px 0px 0px 4px, /)
  })

  it('拆分主按钮：开始写作期间主体是加载中（aria-busy）而不是退成未上墨，箭头半边不带 aria-busy', async () => {
    let release: () => void = () => {}
    continuityGate = new Promise(resolve => { release = resolve })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    const main = page.getByRole('button', { name: '写第 5 章' }).element() as HTMLButtonElement
    const toggle = page.getByRole('button', { name: '本次写作选项' }).element() as HTMLButtonElement
    const split = main.closest('.pi-split')!
    expect(main.classList.contains('pi-split-main')).toBe(true)
    expect(toggle.classList.contains('pi-split-toggle')).toBe(true)
    expect(split.classList.contains('pi-split--main-off')).toBe(false)
    await act(async () => main.click())
    expect(main.disabled).toBe(true)
    expect(main.getAttribute('aria-busy')).toBe('true')
    expect(toggle.getAttribute('aria-busy')).toBeNull()
    expect(split.classList.contains('pi-split--main-off')).toBe(false)
    continuityGate = null
    await act(async () => release())
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(main.getAttribute('aria-busy')).toBeNull())
    expect(main.disabled).toBe(false)
  })

  const WRITE_FAILED = { success: false, failure: { code: 'CONSISTENCY_EXEMPTION_WRITE_FAILED', note: { key: 'error.consistencyExemptionWriteFailed' } } }

  it('保存安排时按钮不可再点；保存失败写明原因，不开始写', async () => {
    continuityProjections = DEAD_KEEPER
    let finishSave: (result: typeof WRITE_FAILED) => void = () => {}
    exemptionSave = () => new Promise(resolve => { finishSave = resolve })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByRole('button', { name: '这是有意安排' }).click())
    await expect.element(popover.getByRole('button', { name: '这是有意安排' })).toBeDisabled()
    await expect.element(popover.getByRole('button', { name: '仅本次忽略' })).toBeDisabled()
    const main = page.getByRole('button', { name: '写第 5 章' }).element() as HTMLButtonElement
    expect(main.disabled).toBe(true)
    expect(main.getAttribute('aria-busy')).toBeNull()
    expect(main.closest('.pi-split')!.classList.contains('pi-split--main-off')).toBe(true)
    await act(async () => finishSave(WRITE_FAILED))
    await expect.element(popover.getByRole('alert')).toHaveTextContent('一致性安排没有改动。这次修改没能写进作品，请再试一次。')
    await expect.element(popover.getByRole('button', { name: '这是有意安排' })).toBeEnabled()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it.each([
    ['zh-CN', '写第 5 章', '本次写作选项', '你设定林舟和老周是「父子」，第 4 章定稿写的是「形同陌路」，还没决定用哪个。', '到角色页的建议里决定。'],
    ['en-US', 'Write chapter 5', 'Options for this run', 'You set 林舟 and 老周 as “父子”, but finalized chapter 4 says “形同陌路”. You have not decided yet.', 'Decide in the suggestions on the Cast page.'],
  ] as const)('待决定的派生关系在写章前给出警告，有作者设定和原文，不挡开写（%s）', async (locale, label, dialogName, issue, suggestion) => {
    useLocaleStore.setState({ locale })
    pendingRelations = [UNDECIDED_RELATION]
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label={label} />)
    await act(async () => page.getByRole('button', { name: label }).click())
    const popover = page.getByRole('dialog', { name: dialogName })
    await expect.element(popover).toHaveTextContent(issue)
    await expect.element(popover).toHaveTextContent(suggestion)
    await expect.element(popover).toHaveTextContent(UNDECIDED_QUOTE)
    await expect.element(page.getByRole('button', { name: label })).toBeEnabled()
  })

  it('英文界面下保存安排被拒、又没带原因时，提示也是英文', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    continuityProjections = DEAD_KEEPER
    exemptionSave = async () => ({ success: false })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="Write chapter 5" />)
    await act(async () => page.getByRole('button', { name: 'Write chapter 5' }).click())
    const popover = page.getByRole('dialog', { name: 'Options for this run' })
    await act(async () => popover.getByRole('button', { name: 'This is intentional' }).click())
    await expect.element(popover.getByRole('alert')).toHaveTextContent(/^Could not save the consistency arrangement. Something unexpected went wrong. Try again.$/)
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('保存安排还没返回时换了作品：保存成功后不在新作品里按旧蓝图开始写', async () => {
    continuityProjections = DEAD_KEEPER
    let finishSave: (result: { success: boolean }) => void = () => {}
    exemptionSave = () => new Promise(resolve => { finishSave = resolve })
    await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
    await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
    const popover = page.getByRole('dialog', { name: '本次写作选项' })
    await act(async () => popover.getByRole('button', { name: '这是有意安排' }).click())
    const other = { projectId: 'harbor', leaseId: 'harbor-lease', projectPath: 'C:\\novels\\harbor' }
    setActiveProjectSessionContext(other)
    await act(async () => useProjectStore.setState({ currentProject: { ...project(), id: 'harbor', sessionLease: 'harbor-lease', name: '港口', path: other.projectPath } }))
    await act(async () => finishSave({ success: true }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(createChapterWorkflow).not.toHaveBeenCalled()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  it('批量创作的预检里保存安排失败也写明原因，保存中不可再点', async () => {
    continuityProjections = DEAD_KEEPER
    let finishSave: (result: typeof WRITE_FAILED) => void = () => {}
    exemptionSave = () => new Promise(resolve => { finishSave = resolve })
    await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
    const dialog = page.getByRole('dialog', { name: '批量创作' })
    await act(async () => dialog.getByLabelText(/写几章/).fill('1'))
    await act(async () => dialog.getByRole('button', { name: '开始写 1 章' }).click())
    await expect.element(dialog.getByRole('region', { name: '一致性预检' })).toBeVisible()
    await act(async () => dialog.getByRole('button', { name: '这是有意安排' }).click())
    await expect.element(dialog.getByRole('button', { name: '这是有意安排' })).toBeDisabled()
    await act(async () => finishSave(WRITE_FAILED))
    await expect.element(dialog.getByRole('alert')).toHaveTextContent('一致性安排没有改动。这次修改没能写进作品，请再试一次。')
    await expect.element(dialog.getByRole('button', { name: '这是有意安排' })).toBeEnabled()
    expect(startWorkflow).not.toHaveBeenCalled()
  })

  describe('蓝图回执里的关系提示', () => {
    const startSingle = async () => {
      await render(<WriteChapterPopover chapterNumber={5} blueprint={blueprintWritePrefill(BLUEPRINT)} label="写第 5 章" />)
      await act(async () => page.getByRole('button', { name: '写第 5 章' }).click())
      return page.getByRole('dialog', { name: '本次写作选项' })
    }
    const startBatch = async () => {
      await render(<BatchWriteDialog isOpen startChapterNumber={5} onClose={vi.fn()} />)
      const dialog = page.getByRole('dialog', { name: '批量创作' })
      await act(async () => dialog.getByLabelText(/写几章/).fill('1'))
      await act(async () => dialog.getByRole('button', { name: '开始写 1 章' }).click())
      return dialog
    }
    const CONFLICT = '第 5 章蓝图把 林舟 和 老周 写成「亲密同伴」，但第 3 章起两人是「决裂」。'

    it.each([['写作此章', startSingle], ['批量创作', startBatch]] as const)('%s：回执里的关系和时间线相反时提醒', async (_name, start) => {
      committedHints = COMPANION_HINTS
      const surface = await start()
      await expect.element(surface.getByText(CONFLICT)).toBeVisible()
      expect(startWorkflow).not.toHaveBeenCalled()
    })

    it.each([
      ['写作此章的悬念钩子', startSingle, { suspenseHook: '老周在这一章和林舟和解。' }],
      ['写作此章的章节要点', startSingle, { notes: '两人解开误会。' }],
      ['批量创作的悬念钩子', startBatch, { suspenseHook: '老周在这一章和林舟和解。' }],
    ] as const)('%s里写了和解：不提醒', async (_name, start, fields) => {
      committedHints = COMPANION_HINTS
      persistedBlueprint = { ...BLUEPRINT, ...fields }
      await start()
      await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    })
  })
})
