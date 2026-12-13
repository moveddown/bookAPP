import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'

import { useWorkflowStore, type StepCallbacks, type WorkflowContext } from '../../../stores/workflow-store'
import { globalEventBus } from '../../../shared/event-bus'
import type { PostProcessStatus } from '../workflow-utils'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { createChapterWorkflow, createRepairFinalizeWorkflow } from '../chapter-workflow'
import { shown } from '../../../i18n/__tests__/shown-locale'
import { shownFailure } from '../../../stores/__tests__/run-failure-expect'

const postProcess = vi.hoisted(() => ({
  params: [] as Array<Record<string, unknown>>,
  execute: vi.fn<(params: unknown) => Promise<PostProcessStatus>>(),
}))

vi.mock('../commands/finalize-chapter.command', () => ({
  RunFinalizePostProcessCommand: class {
    constructor(params: Record<string, unknown>) {
      postProcess.params.push(params)
    }

    execute(params: unknown) {
      return postProcess.execute(params)
    }
  },
}))

const PROJECT_PATH = 'C:\\novels\\repair-finalize'
const PROJECT_SESSION = Object.freeze({
  projectId: 'repair-finalize',
  leaseId: 'lease-repair-finalize',
  projectPath: PROJECT_PATH,
})
const originalLocale = useLocaleStore.getState().locale

function finalizedSource(content: string) {
  return {
    status: 'valid' as const,
    snapshot: {
      source: {
        draftId: 17,
        finalizationId: 'finalization-17',
        chapterNumber: 3,
        contentHash: createHash('sha256').update(content, 'utf8').digest('hex'),
      },
      chapterTitle: '定稿标题',
      content,
      projectionGeneration: 0,
    },
  }
}

function context(): WorkflowContext {
  return {
    runId: 'repair-finalize-run',
    projectPath: PROJECT_PATH,
    projectSession: PROJECT_SESSION,
    writingLanguage: 'zh-CN',
    uiLocale: 'zh-CN', interfaceLocale: shown('zh-CN'),
    data: {},
    cancelled: false,
  }
}

function callbacks(): StepCallbacks {
  return { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }
}

function postProcessStatus(characterOk = true, notesOk = true): PostProcessStatus {
  return {
    scope: 'chapter_3_finalize',
    sourceLabel: '第3章定稿',
    createdAt: '',
    updatedAt: '',
    allCriticalPassed: notesOk,
    steps: {
      chapter_notes: {
        storedLabel: '章节要点', critical: true, ok: notesOk, lastAttemptAt: '', attemptCount: 1,
      },
      character_cards: {
        storedLabel: '角色状态', critical: false, ok: characterOk, lastAttemptAt: '', attemptCount: 1,
        ...(!characterOk ? { error: '角色状态提取失败' } : {}),
      },
    },
  }
}

function failedCharacterRun(channel: string) {
  if (channel === 'db:post-process-get-latest-run') {
    return { id: 9, triggerSourceType: 'chapter_finalize', triggerSourceId: '3', sourceLabel: '第3章定稿', allCriticalPassed: true, createdAt: '', updatedAt: '' }
  }
  if (channel === 'db:post-process-get-steps') {
    return [
      { stepKey: 'chapter_notes', label: '章节要点', critical: true, ok: true, lastAttemptAt: '', attemptCount: 1 },
      { stepKey: 'character_cards', label: '角色状态', critical: false, ok: false, errorMsg: '角色状态提取失败', lastAttemptAt: '', attemptCount: 1 },
    ]
  }
  throw new Error(`unexpected IPC: ${channel}`)
}

beforeEach(() => {
  postProcess.execute.mockResolvedValue(postProcessStatus())
})

afterEach(() => {
  postProcess.params.length = 0
  postProcess.execute.mockReset()
  useWorkflowStore.setState({
    activeRuns: [], history: [], globalLogs: [], waitingRuns: {},
  })
  vi.unstubAllGlobals()
  useLocaleStore.setState({ locale: originalLocale, interfaceLocale: originalLocale })
  useProjectStore.setState({ currentProject: null })
})

describe('createRepairFinalizeWorkflow', () => {
  it('scopes direct writing and repair to the target chapter', () => {
    const writing = createChapterWorkflow({
      projectPath: PROJECT_PATH,
      chapterNumber: 3,
      title: '第三章',
      role: '发展',
      purpose: '推进冲突',
      characters: [],
      keyEvents: '冲突升级',
      wordsTarget: 4200,
    }, PROJECT_SESSION)
    const repair = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION)

    expect(writing).toMatchObject({
      chapterWordsTarget: 4200,
      resourceKeys: ['chapter:3'],
      readResourceKeys: ['novel-config', 'architecture', 'blueprints'],
    })
    expect(repair).toMatchObject({
      resourceKeys: [
        'chapter:3',
        'character-roster',
        'continuity',
        'chapter-summary',
      ],
      readResourceKeys: ['novel-config', 'architecture', 'blueprints'],
    })
  })

  it.each([
    ['all failed steps', undefined],
    ['one failed step', 'character_cards'],
  ] as const)('retries %s without rerunning successful steps', async (_label, stepKey) => {
    useProjectStore.setState({
      currentProject: {
        id: PROJECT_SESSION.projectId,
        name: 'Repair finalize',
        path: PROJECT_PATH,
        sessionLease: PROJECT_SESSION.leaseId,
      } as never,
    })
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'db:draft-get-finalized':
          return { id: 17 }
        case 'db:draft-get-full':
          return { content: '已定稿正文' }
        case 'db:continuity-read-source':
          return finalizedSource('已定稿正文')
        case 'db:blueprint-get':
          return { title: '定稿标题', characters: ['林舟'] }
        default:
          return failedCharacterRun(channel)
      }
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke } })

    const workflow = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION, stepKey)
    const step = workflow.steps[0]!
    await step.executor({
      ...step,
      id: 'repair-finalize-step',
      status: 'running',
      logs: [],
    }, context(), callbacks())

    expect(postProcess.params).toEqual([expect.objectContaining({
      chapterNumber: 3,
      draftId: 17,
      onlyFailed: true,
      retryInvalidResult: true,
      stepKeys: [stepKey ?? 'character_cards'],
    })])
    expect(postProcess.execute).toHaveBeenCalledOnce()
  })

  it.each([
    ['all failed-step repair still has a character failure', undefined, false, true, 'failed'],
    ['selected character repair still fails', 'character_cards', false, true, 'failed'],
    ['all failed-step repair succeeds', undefined, true, true, 'completed'],
    ['selected character repair succeeds while notes still fail', 'character_cards', true, false, 'completed'],
  ] as const)('%s reports the requested repair outcome', async (_label, stepKey, characterOk, notesOk, expectedStatus) => {
    useLocaleStore.setState({ locale: 'zh-CN' })
    useProjectStore.setState({
      currentProject: {
        id: PROJECT_SESSION.projectId,
        name: 'Repair finalize',
        path: PROJECT_PATH,
        sessionLease: PROJECT_SESSION.leaseId,
        characterStates: '', createdAt: '', updatedAt: '',
        novelConfig: {
          genre: '', subGenre: '', targetAudience: '', totalChapters: 3, wordsPerChapter: 2000,
          plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '',
          worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
        },
      },
    })
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'skills:list-user': return []
        case 'fs:check-exists': return false
        case 'db:draft-get-finalized': return { id: 17 }
        case 'db:draft-get-full': return { content: '已定稿正文' }
        case 'db:continuity-read-source': return finalizedSource('已定稿正文')
        case 'db:blueprint-get': return { title: '定稿标题', characters: ['林舟'] }
        default: return failedCharacterRun(channel)
      }
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke } })
    postProcess.execute.mockResolvedValue(postProcessStatus(characterOk, notesOk))
    const workflow = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION, stepKey)
    const completed = vi.fn()
    const openResult = vi.fn()
    const unsubscribe = globalEventBus.on('WORKFLOW_COMPLETE', completed)
    try {
      const runId = await useWorkflowStore.getState().startWorkflow({
        ...workflow,
        onComplete: { ...workflow.onComplete, mode: 'open', openResult },
      })
      expect(postProcess.execute).toHaveBeenCalledOnce()
      const run = useWorkflowStore.getState().history.find(entry => entry.id === runId)
      expect(run).toMatchObject({ status: expectedStatus, steps: [{ status: expectedStatus }] })
      if (expectedStatus === 'failed') {
        expect(shownFailure(run!)).toContain('角色状态')
        expect(completed).not.toHaveBeenCalled()
        expect(openResult).not.toHaveBeenCalled()
      } else {
        expect(completed).toHaveBeenCalledOnce()
        expect(openResult).toHaveBeenCalledOnce()
      }
    } finally {
      unsubscribe()
    }
  })

  describe('#502 retry failed steps reruns only the steps a retry can change', () => {
    type Row = { stepKey: string; ok: boolean; errorMsg?: string }
    const statusOf = (rows: Row[]): PostProcessStatus => ({
      scope: 'chapter_3_finalize', sourceLabel: '第3章定稿', createdAt: '', updatedAt: '', allCriticalPassed: true,
      steps: Object.fromEntries(rows.map(row => [row.stepKey, {
        storedLabel: row.stepKey, critical: false, ok: row.ok, lastAttemptAt: '', attemptCount: 1, ...(row.errorMsg ? { error: row.errorMsg } : {}),
      }])),
    })

    function retryCard(persisted: Row[] | null, stepKey?: string) {
      useProjectStore.setState({
        currentProject: { id: PROJECT_SESSION.projectId, name: 'Repair finalize', path: PROJECT_PATH, sessionLease: PROJECT_SESSION.leaseId } as never,
      })
      const invoke = vi.fn(async (channel: string) => {
        switch (channel) {
          case 'db:draft-get-finalized': return { id: 17 }
          case 'db:draft-get-full': return { content: '已定稿正文' }
          case 'db:continuity-read-source': return finalizedSource('已定稿正文')
          case 'db:blueprint-get': return { title: '定稿标题', characters: [] }
          case 'db:post-process-get-latest-run':
            return persisted && { id: 9, triggerSourceType: 'chapter_finalize', triggerSourceId: '3', sourceLabel: '第3章定稿', allCriticalPassed: false, createdAt: '', updatedAt: '' }
          case 'db:post-process-get-steps':
            return persisted!.map(row => ({ label: row.stepKey, critical: false, lastAttemptAt: '', attemptCount: 1, ...row }))
          default: throw new Error(`unexpected IPC: ${channel}`)
        }
      })
      vi.stubGlobal('window', { aiNovelAPI: { invoke } })
      const step = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION, stepKey).steps[0]!
      return step.executor({ ...step, id: 'repair-finalize-502', status: 'running', logs: [] }, context(), callbacks())
    }

    it('leaves a failure that retrying cannot change alone and reports the repair as done', async () => {
      postProcess.execute.mockResolvedValue(statusOf([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZED_CHARACTER_FIELD_CONFLICT' },
      ]))
      await expect(retryCard([
        { stepKey: 'kb_import', ok: false, errorMsg: '向量服务没有响应' },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZED_CHARACTER_FIELD_CONFLICT' },
      ])).resolves.toBeUndefined()
      expect(postProcess.params).toEqual([expect.objectContaining({ onlyFailed: true, stepKeys: ['kb_import'] })])
    })

    it('reruns character state behind chapter notes when chapter notes are retried', async () => {
      await retryCard([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: false, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE' },
        { stepKey: 'character_cards', ok: false, errorMsg: "Error invoking remote method 'project-session:invoke': Error: GENERATION_FINALIZATION_PREDECESSOR_REQUIRED" },
      ])
      expect(postProcess.params).toEqual([expect.objectContaining({ stepKeys: ['chapter_notes', 'character_cards'] })])
    })

    it.each([undefined, 'character_cards'])('reruns chapter notes ahead of character state when character state reports that the finished notes no longer count (row retry: %s)', async stepKey => {
      await retryCard([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ], stepKey)
      expect(postProcess.params).toEqual([expect.objectContaining({ onlyFailed: true, stepKeys: ['chapter_notes', 'character_cards'] })])
    })

    it.each([undefined, 'character_cards'])('reruns once with chapter notes ahead when this run is what reveals that the finished notes no longer count (row retry: %s)', async stepKey => {
      postProcess.execute
        .mockResolvedValueOnce(statusOf([
          { stepKey: 'kb_import', ok: true },
          { stepKey: 'chapter_notes', ok: true },
          { stepKey: 'character_cards', ok: false, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
        ]))
        .mockResolvedValueOnce(statusOf([
          { stepKey: 'kb_import', ok: true },
          { stepKey: 'chapter_notes', ok: true },
          { stepKey: 'character_cards', ok: true },
        ]))
      await expect(retryCard([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE' },
      ], stepKey)).resolves.toBeUndefined()
      expect(postProcess.params.map(params => params.stepKeys)).toEqual([['character_cards'], ['chapter_notes', 'character_cards']])
    })

    it('still reports a step that failed in the first pass and is not part of the follow-up run', async () => {
      const cleanupKept = { stepKey: 'remove_replaced_knowledge', ok: false, errorMsg: 'FINALIZATION_REPLACED_KNOWLEDGE_EDITED' }
      postProcess.execute
        .mockResolvedValueOnce(statusOf([
          { stepKey: 'chapter_notes', ok: true },
          { stepKey: 'character_cards', ok: false, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
          cleanupKept,
        ]))
        .mockResolvedValueOnce(statusOf([
          { stepKey: 'chapter_notes', ok: true },
          { stepKey: 'character_cards', ok: true },
          cleanupKept,
        ]))
      await expect(retryCard([
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE' },
        { stepKey: 'remove_replaced_knowledge', ok: false, errorMsg: 'FINALIZATION_REPLACED_KNOWLEDGE_NOT_REMOVED' },
      ])).rejects.toThrow('删除旧版本的知识库文档')
      expect(postProcess.params.map(params => params.stepKeys)).toEqual([['character_cards', 'remove_replaced_knowledge'], ['chapter_notes', 'character_cards']])
    })

    it('英文界面时落库的步骤在中文运行里修复失败：报错按中文步骤名列出', async () => {
      const englishRow = { stepKey: 'kb_import', ok: false, errorMsg: '向量服务没有响应' }
      postProcess.execute.mockResolvedValue({ ...statusOf([englishRow]), steps: { kb_import: { storedLabel: 'Import into knowledge base', critical: false, ok: false, lastAttemptAt: '', attemptCount: 2, error: '向量服务没有响应' } } })
      await expect(retryCard([englishRow])).rejects.toThrow('后处理修复失败：导入知识库。')
    })

    it.each([
      ['ja-JP', '日文步骤名与「、」', '後処理の修復に失敗しました（ナレッジベースに取り込む、章のプロット要点）。'],
      ['en-US', '英文步骤名与逗号', 'Post-processing repair failed: Import into knowledge base, Chapter plot notes.'],
    ] as const)('英文运行在 %s 界面修复失败时使用%s', async (interfaceLocale, _description, expected) => {
      useLocaleStore.setState({ locale: 'en-US', interfaceLocale })
      const rows = [{ stepKey: 'kb_import', ok: false, errorMsg: '向量服务没有响应' }, { stepKey: 'chapter_notes', ok: false, errorMsg: '模型长时间没有响应' }]
      postProcess.execute.mockResolvedValue(statusOf(rows))
      await expect(retryCard(rows)).rejects.toThrow(expected)
    })

    it('reruns only once: a second report that the notes no longer count is left for the author to retry', async () => {
      postProcess.execute.mockResolvedValue(statusOf([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ]))
      await expect(retryCard([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZATION_GENERATION_INCOMPLETE' },
      ])).rejects.toThrow('角色状态更新')
      expect(postProcess.params.map(params => params.stepKeys)).toEqual([['character_cards'], ['chapter_notes', 'character_cards']])
    })

    it('#512 leaves a step from an earlier version out of the retry and does not report the repair as failed because of it', async () => {
      postProcess.execute.mockResolvedValue(statusOf([
        { stepKey: 'kb_import', ok: true },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: true },
        { stepKey: 'style_analysis', ok: false, errorMsg: '模型长时间没有响应' },
      ]))
      await expect(retryCard([
        { stepKey: 'kb_import', ok: false, errorMsg: '向量服务没有响应' },
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: true },
        { stepKey: 'style_analysis', ok: false, errorMsg: '模型长时间没有响应' },
      ])).resolves.toBeUndefined()
      expect(postProcess.params).toEqual([expect.objectContaining({ onlyFailed: true, stepKeys: ['kb_import'] })])
    })

    it('#512 refuses a row retry of a step from an earlier version', async () => {
      await expect(retryCard([
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'style_analysis', ok: false, errorMsg: '模型长时间没有响应' },
      ], 'style_analysis')).rejects.toThrow('没有可以重试的失败步骤')
      expect(postProcess.execute).not.toHaveBeenCalled()
    })

    it('runs every step when the current final was never post-processed, for example after a crash right after replacing it', async () => {
      await expect(retryCard(null)).resolves.toBeUndefined()
      expect(postProcess.params).toEqual([expect.objectContaining({ onlyFailed: true })])
      expect(postProcess.params[0]!.stepKeys).toBeUndefined()
    })

    it('refuses a row retry the screen offered before the step became one that retrying cannot change', async () => {
      await expect(retryCard([
        { stepKey: 'chapter_notes', ok: true },
        { stepKey: 'character_cards', ok: false, errorMsg: 'FINALIZED_CHARACTER_FIELD_CONFLICT' },
      ], 'character_cards')).rejects.toThrow('没有可以重试的失败步骤')
      expect(postProcess.execute).not.toHaveBeenCalled()
    })

    it('runs nothing when no failed step can be retried', async () => {
      await expect(retryCard([
        { stepKey: 'chapter_notes', ok: false, errorMsg: 'GENERATION_FINALIZATION_SOURCE_CHANGED' },
        { stepKey: 'character_cards', ok: false, errorMsg: 'GENERATION_FINALIZATION_PREDECESSOR_REQUIRED' },
      ])).rejects.toThrow()
      expect(postProcess.execute).not.toHaveBeenCalled()
    })
  })

  it('freezes English repair copy, fallback metadata, and completion text at creation', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    useProjectStore.setState({
      currentProject: {
        id: PROJECT_SESSION.projectId,
        name: 'Repair finalize',
        path: PROJECT_PATH,
        sessionLease: PROJECT_SESSION.leaseId,
      } as never,
    })
    const invoke = vi.fn(async (channel: string) => {
      switch (channel) {
        case 'db:draft-get-finalized':
          return { id: 17 }
        case 'db:draft-get-full':
          return { content: 'Finalized manuscript' }
        case 'db:continuity-read-source':
          return finalizedSource('Finalized manuscript')
        case 'db:blueprint-get':
          return null
        default:
          return failedCharacterRun(channel)
      }
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke } })

    const workflow = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION)
    expect(() => createRepairFinalizeWorkflow(3, PROJECT_PATH, {
      ...PROJECT_SESSION,
      projectPath: 'C:\\novels\\another-project',
    })).toThrow('Workflow project session does not match the target path')
    useLocaleStore.setState({ locale: 'zh-CN' })

    expect(workflow).toMatchObject({
      uiLocale: 'en-US',
      title: 'Chapter 3 · Repair post-processing',
      steps: [{
        name: { key: 'chapter.rebuild-post-process' },
      }],
      onComplete: { mode: 'open', message: 'Chapter 3 post-processing repair completed' },
    })
    const step = workflow.steps[0]!
    await step.executor({
      ...step,
      id: 'repair-finalize-step-en',
      status: 'running',
      logs: [],
    }, { ...context(), uiLocale: workflow.uiLocale!, interfaceLocale: shown(workflow.uiLocale!) }, callbacks())

    expect(postProcess.params).toEqual([expect.objectContaining({
      chapterTitle: 'Chapter 3',
      sourceLabel: 'Chapter 3 finalized manuscript',
    })])
  })

  it.each([
    ['project switch', 'project', 'The project changed, so repair was stopped.'],
    ['missing finalized record', 'draft', 'The finalized record for Chapter 3 could not be found.'],
    ['missing finalized content', 'content', 'Could not read finalized manuscript content: ID=17'],
  ] as const)('uses frozen English for the %s error', async (_label, failure, expected) => {
    useLocaleStore.setState({ locale: 'en-US' })
    if (failure !== 'project') {
      useProjectStore.setState({
        currentProject: {
          id: PROJECT_SESSION.projectId,
          name: 'Repair finalize',
          path: PROJECT_PATH,
          sessionLease: PROJECT_SESSION.leaseId,
        } as never,
      })
    }
    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'db:draft-get-finalized') return failure === 'draft' ? null : { id: 17 }
      if (channel === 'db:draft-get-full') return null
      throw new Error(`unexpected IPC: ${channel}`)
    })
    vi.stubGlobal('window', { aiNovelAPI: { invoke } })
    const workflow = createRepairFinalizeWorkflow(3, PROJECT_PATH, PROJECT_SESSION)
    useLocaleStore.setState({ locale: 'zh-CN' })
    const step = workflow.steps[0]!

    await expect(step.executor({
      ...step,
      id: 'repair-finalize-error-step',
      status: 'running',
      logs: [],
    }, { ...context(), uiLocale: workflow.uiLocale!, interfaceLocale: shown(workflow.uiLocale!) }, callbacks())).rejects.toThrow(expected)
  })
})
