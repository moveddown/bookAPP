import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureGenerationOutcome } from '../../../../../test/helpers/generation-outcome'
import { createHash } from 'node:crypto'

import type { ChapterInfo } from '../../chapter-workflow'
import type { BlueprintBridge } from '../../../../shared/blueprint-bridge-fields'
import { useDraftStore } from '../../../../stores/draft-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import type { StepCallbacks, WorkflowContext } from '../../../../stores/workflow-store'
import type {
  LLMFinishReason,
  ModelExecutionLeaseReceipt,
} from '../../../../shared/ipc-channels'
import type { NarrativeThreadView } from '../../../../shared/narrative-thread'
import type { ContinuityNode } from '../../../../shared/character-continuity'
import {
  type GenerationRuntime,
  type GenerationRuntimeScope,
  type MainGenerationRunHandle,
  type MainGenerationRunView,
} from '../../../generation/generation-runtime'
import type { CompletionPort } from '../../../generation/test-harness'
import type {
  GenerationAttemptReceipt,
  GenerationOutcome,
  GenerationTask,
} from '../../../generation/generation-harness'
import { fakeLeaseModelId, fakeRuntimeDependencies } from './workflow-generation-runtime.fixture'
import { EN_US_BUILTIN_PROMPTS } from '../../../prompt-language'
import { BUILTIN_PROMPTS } from '../../../prompt-templates'
import { composeDraftVisibleContinuation, DRAFT_VISIBLE_TEXT_VERSION } from '../../../../shared/draft-visible-text'
import { stripDraftShortOutlineBlock } from '../../../../shared/draft-short-outline'
import { parseDraftReconciliation, renderDraftReconciliationBlock } from '../../../../shared/draft-reconciliation'
import { appendVisibleTextContinuation } from '../../bounded-completion'
import {
  DRAFT_GENERATION_BUDGET,
  GenerateDraftCommand,
  countDraftUnits,
  previousChapterEnding,
  sanitizeDraftText,
  synopsisForDraftChapter,
  type GenerateDraftCommandDependencies,
} from '../generate-draft.command'
import { assembleChapterMaterials } from '../../chapter-materials'
import { MATERIAL_DECISION_MAX_INPUT_UNITS, materialBudgetFrom, type BeginGenerationRequest, type MaterialBudget } from '../../../../shared/generation-owner-contract'
import { WorkflowCancelledError } from '../../workflow-cancellation'
import { shown } from '../../../../i18n/__tests__/shown-locale'
import { failureText } from '../../../../i18n/app-errors'
import { translate } from '../../../../i18n/core'
import { runFailure } from '../../../../components/run/run-failure'
import { useWorkflowStore } from '../../../../stores/workflow-store'

vi.mock('../../chapter-materials', async importOriginal => {
  const actual = await importOriginal<typeof import('../../chapter-materials')>()
  return { ...actual, assembleChapterMaterials: vi.fn(actual.assembleChapterMaterials) }
})

const PREPARED_MATERIAL_BUDGET = materialBudgetFrom({ contextWindowTokens: 32_768, contextWindowSource: 'default', reservedOutputTokens: 4_096, safetyMarginTokens: 512 })

describe('generate draft command text cleanup', () => {
  it('主进程正文投影保持旧续接规则且不改原始片段', () => {
    const first = `<think>内部推理</think>\n${'林舟守在海港等待潮汐。'.repeat(12)}\n\n未完待续`
    const second = `${'林舟守在海港等待潮汐。'.repeat(8)}\n\n钟楼终于亮起灯。`
    const original = [first, second]
    const oldProjection = sanitizeDraftText(appendVisibleTextContinuation(sanitizeDraftText(first), sanitizeDraftText(second)))
    expect(DRAFT_VISIBLE_TEXT_VERSION).toBe('draft-visible-v2')
    expect(composeDraftVisibleContinuation(first, second)).toBe(oldProjection)
    expect([first, second]).toEqual(original)
    expect(composeDraftVisibleContinuation(first, second)).not.toContain('内部推理')
    expect(composeDraftVisibleContinuation(first, second)).toContain('钟楼终于亮起灯。')
  })
  it.each(['```', '~~~'])('keeps quoted chapter examples inside %s fences verbatim', (fence) => {
    const synopsis = `全局说明\n${fence}text\n## 第1章：示例\n作者不可丢事实甲\n## 第2章：示例\n作者不可丢事实乙\n${fence}\n全局尾部`
    expect(synopsisForDraftChapter(synopsis, 2)).toBe(synopsis)
  })

  it('keeps global sections and the exact current chapter from an explicit Chinese chapter outline', () => {
    const synopsis = `# 全书总纲
潮门只能由守钟人开启。

## 第1章：失钟
顾舟遗失潮汐钟。

## 第2章：回港
顾舟在退潮前回到月桂港。

## 第3章：潮门
顾舟找到潮门。

## 全局禁则
潮门真相只能在终章揭晓。`

    const projected = synopsisForDraftChapter(synopsis, 2)

    expect(projected).toContain('潮门只能由守钟人开启')
    expect(projected).toContain('## 第2章：回港')
    expect(projected).toContain('潮门真相只能在终章揭晓')
    expect(projected).not.toContain('顾舟遗失潮汐钟')
    expect(projected).not.toContain('顾舟找到潮门')
  })

  it('keeps an ambiguous chapter outline verbatim instead of guessing which facts to drop', () => {
    const synopsis = `## 第1章：甲
事实甲。

### 第2章：乙
事实乙。`

    expect(synopsisForDraftChapter(synopsis, 2)).toBe(synopsis)
  })

  it('does not treat ordinary prose mentioning a later chapter as a chapter heading', () => {
    const synopsis = `全局说明：第2章发生的事将在未来改变潮门归属。

普通正文仍属于全局大纲，不含 Markdown 章节标题。`

    expect(synopsisForDraftChapter(synopsis, 2)).toBe(synopsis)
  })

  it('removes thinking residue and continue UI prompts from draft text', () => {
    const text = sanitizeDraftText(`<think>分析过程</think>

点我继续生成后续内容

林岚推开办公室的门，屏幕上的航班编号仍在闪烁。`)

    expect(text).not.toContain('<think>')
    expect(text).not.toContain('点我继续')
    expect(text).toContain('林岚推开办公室的门')
  })

  it('removes a long malformed thinking prefix before visible draft prose', () => {
    const text = sanitizeDraftText(`推理过程：${'隐藏步骤。'.repeat(61)}</think>

林岚推开办公室的门。`)

    expect(text).toBe('林岚推开办公室的门。')
  })

  it('preserves the same long refrain in two different scenes', () => {
    const refrain = '他又读了一遍石碑上的旧誓言，声音一字不差，像是在回答二十年前的自己：无论谁来到门前，我们都将为他留下一盏灯。'
    const first = `第一次仪式开始了。\n\n${refrain}`
    const second = `二十年后，他带着女儿再次站在石碑前。\n\n${refrain}`
    const manuscript = `${first}\n\n${second}`

    expect(sanitizeDraftText(manuscript)).toBe(manuscript)
    expect(composeDraftVisibleContinuation(first, second)).toBe(manuscript)
  })

  it('counts Chinese characters and English words for auto-continue thresholds', () => {
    expect(countDraftUnits('林岚\n\n 推门')).toBe(4)
    expect(countDraftUnits('林岚 walked into the room.')).toBe(6)
  })

  it('does not delete previous manuscript when a later continuation contains dangling think residue', () => {
    const previous = '林岚已经写下第一段正文。'.repeat(80)
    const text = sanitizeDraftText(`${previous}

碎片
</think>

周砚推门走进监控室。`)

    expect(text).toContain('林岚已经写下第一段正文')
    expect(text).toContain('周砚推门走进监控室')
    expect(text).not.toContain('</think>')
  })

  it('starts the previous-chapter window at a natural prose boundary', () => {
    const completeEnding = '完整事件已经结束。'.repeat(100)
    const content = `${'前'.repeat(1001)}被截断的半句。${completeEnding}`

    const ending = previousChapterEnding(content)

    expect(ending).toHaveLength(completeEnding.length)
    expect(ending).toBe(completeEnding)
  })
})

describe('built-in author-guidance prompt boundaries', () => {
  it('keeps global guidance compact and out of the chapter-outline role in both languages', () => {
    const zh = BUILTIN_PROMPTS.find(template => template.key === 'generate_global_config')
    const zhField = BUILTIN_PROMPTS.find(template => template.key === 'generate_novel_config_field')
    const en = EN_US_BUILTIN_PROMPTS.generate_global_config
    const enField = EN_US_BUILTIN_PROMPTS.generate_novel_config_field

    expect(`${zh?.content}\n${zh?.systemSuffix}`).toMatch(/globalGuidance[\s\S]*禁止逐章/u)
    expect(zhField?.systemSuffix).toMatch(/globalGuidance[\s\S]*禁止逐章/u)
    expect(`${en.content}\n${en.systemSuffix}`).toMatch(/globalGuidance[\s\S]*must not enumerate chapters/i)
    expect(en.content).toContain('no more than 600 characters')
    expect(enField.systemSuffix).toMatch(/globalGuidance[\s\S]*must not enumerate chapters/i)
  })

  it('keeps generic draft conventions subordinate to the current chapter brief', () => {
    const zhFirst = BUILTIN_PROMPTS.find(template => template.key === 'first_chapter_draft')
    const zhNext = BUILTIN_PROMPTS.find(template => template.key === 'next_chapter_draft')
    const enFirst = EN_US_BUILTIN_PROMPTS.first_chapter_draft
    const enNext = EN_US_BUILTIN_PROMPTS.next_chapter_draft

    expect(`${zhFirst?.content}\n${zhFirst?.systemSuffix}`).toContain('仅当【本章信息】明确要求时才展现主角的金手指')
    expect(zhFirst?.content).toContain('不得仅为展示信息而让角色公开说出只由其私下感知、尚未转述的内容')
    expect(zhFirst?.content).not.toContain('全部改成"角色对话 + 神态描写 + 动作互动"')
    expect(zhFirst?.content).toContain('{{chapter_info}}')
    expect(zhFirst?.content).toContain('{{global_guidance}}')
    expect(zhFirst?.systemSuffix).toContain('{{user_guidance}}')
    expect(`${zhFirst?.content}\n${zhFirst?.systemSuffix}`).not.toContain('留置一个强力钩子')
    expect(`${zhNext?.content}\n${zhNext?.systemSuffix}`).toContain('不因此成为已发生事件')
    expect(`${zhNext?.content}\n${zhNext?.systemSuffix}`).not.toContain('上述事件已经发生完毕')
    expect(`${zhNext?.content}\n${zhNext?.systemSuffix}`).not.toContain('必须卡在一个剧情的小高潮点或突发变故上')
    expect(`${enFirst.content}\n${enFirst.systemSuffix}`).toContain('only when the chapter brief explicitly requires it')
    expect(enFirst.content).toContain('Do not turn private perception into public dialogue merely to expose information')
    expect(enFirst.content).toContain('{{chapter_info}}')
    expect(enFirst.content).toContain('{{global_guidance}}')
    expect(enFirst.systemSuffix).toContain('{{user_guidance}}')
    expect(`${enNext.content}\n${enNext.systemSuffix}`).toContain('do not thereby become completed events')
    expect(`${enNext.content}\n${enNext.systemSuffix}`).not.toContain('Those events have already happened')
  })
})

function outcome(
  content: string,
  finishReason: LLMFinishReason,
  attempt = 1,
  reasoning = false,
): GenerationOutcome {
  const requestedOutputTokens = 4096
  return fixtureGenerationOutcome(content, {
    model: {
      id: 'frozen-model',
      configurationRevision: 'a'.repeat(64),
      endpointFingerprint: 'b'.repeat(64),
    },
    capabilities: {
      contextWindowTokens: null,
      maxOutputTokens: 384_000,
      reasoning,
      structuredOutput: false,
      usage: false,
      source: {
        contextWindowTokens: 'unknown',
        maxOutputTokens: 'user-operational-cap',
        featureFlags: 'unknown',
      },
    },
    budget: {
      attempt,
      maxAttempts: DRAFT_GENERATION_BUDGET.maxAttempts,
      requestedOutputTokens,
      cumulativeRequestedOutputTokens: attempt * requestedOutputTokens,
      maxRequestedOutputTokens: DRAFT_GENERATION_BUDGET.maxRequestedOutputTokens,
      maxRequestedOutputTokensPerAttempt: DRAFT_GENERATION_BUDGET.maxRequestedOutputTokensPerAttempt,
      deadlineAt: Date.now() + DRAFT_GENERATION_BUDGET.deadlineMs,
    },
    finishReason,
  })
}

function fakeRuntime(
  completeAttempt: (
    attempt: number,
    task: GenerationTask,
    options?: { signal?: AbortSignal; onChunk?: (chunk: string) => void },
  ) => GenerationOutcome | Promise<GenerationOutcome>,
  reconcileAttempt: (task: GenerationTask) => GenerationOutcome | Promise<GenerationOutcome> = () => outcome('{}', 'stop'),
) {
  let attempt = 0
  const reconcile = vi.fn(async (task: GenerationTask) => reconcileAttempt(task))
  const outline = vi.fn<(task: GenerationTask) => Promise<GenerationOutcome>>(async () => outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'))
  const complete = vi.fn(async (task: GenerationTask, options?: { signal?: AbortSignal }) => {
    attempt += 1
    return completeAttempt(attempt, task, options)
  })
  const routed = async (task: GenerationTask, options?: { signal?: AbortSignal }) => task.purpose === 'chapter-draft-reconcile'
    ? reconcile(task) : task.purpose === 'chapter-draft-short-outline' ? outline(task) : complete(task, options)
  const execute = vi.fn(async (operation: (scope: GenerationRuntimeScope) => Promise<unknown>) => operation({
    session: {
      complete: routed,
    },
  }))
  const close = vi.fn().mockResolvedValue(undefined)
  const runtime = { execute, close } as unknown as GenerationRuntime
  const createRuntime = vi.fn<GenerateDraftCommandDependencies['createRuntime']>()
    .mockResolvedValue(runtime)
  return { complete, reconcile, outline, execute, close, createRuntime }
}

function fakeOutcomes(...outcomes: GenerationOutcome[]) {
  return fakeRuntime((attempt) => {
    const result = outcomes[attempt - 1]
    if (!result) throw new Error(`unexpected draft attempt ${attempt}`)
    return result
  })
}

function leaseReceipt(overrides: Partial<ModelExecutionLeaseReceipt> = {}): ModelExecutionLeaseReceipt {
  return {
    leaseId: 'draft-lease-a',
    modelId: 'model-a',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'model-a-v1',
    modelRevision: 'a'.repeat(64),
    endpointFingerprint: 'b'.repeat(64),
    capabilityEvidence: {
      source: {
        contextWindowTokens: 'verified-provider-preset',
        maxOutputTokens: 'verified-provider-preset',
        featureFlags: 'verified-provider-preset',
      },
      subjectFingerprint: 'c'.repeat(64),
      contextWindowTokens: 384_000,
      maxOutputTokens: 384_000,
      reasoning: false,
      structuredOutput: false,
      usage: true,
    },
    createdAt: Date.now(),
    expiresAt: Date.now() + 30 * 60_000,
    ...overrides,
  }
}

const FINALIZED_FACT_PRECEDENCE = {
  'zh-CN': {
    heading: '【本章执行合同】',
    unresolved: '定稿只发现疑点、提出猜测或写明待核实时，不能把某一解释、原因或哪一方出错写成已确认事实',
    verification: '本章可以通过新线索和调查推进并解决疑点',
    planDecision: '人物的等待、暂停或撤回是当时的计划状态，不是作者禁令',
    supportedDecision: '本章可以先写出人物基于既有事实作出的新决定、理由及连续性依据',
    authorBoundary: '不能违反作者明确禁令、必需呈现或既成事实',
    noRetroactiveExecution: '不得把已撤回、取消或被取代的计划追溯写成已执行',
    newAction: '作者或本章蓝图要求在本章发生的事件，必须在本章通过具体行动及其实际后果发生；复述、确认或记账前章已发生的结果不能替代本章要求发生的动作或结果',
    actionConsistency: '付款、收回、失去等状态改变必须按事件先后写清',
    timeRuleStart: '本章紧接上一章结尾：作者没有写明跨日或时间间隔时，视为同一天内的紧接发展',
    timeRuleEnd: '则写“昨晚”“昨天傍晚”）。',
    lengthContract: '【本章篇幅合同】',
  },
  'en-US': {
    heading: '[Current-chapter execution contract]',
    unresolved: 'do not present an explanation, cause, or which side is wrong as confirmed',
    verification: 'This chapter may pursue new clues and resolve the question',
    planDecision: "Characters' waiting, paused, or withdrawn plans describe their prior intention, not an author prohibition",
    supportedDecision: "this chapter may first show a new decision grounded in established facts, the character's reason, and continuity evidence",
    authorBoundary: 'without violating explicit author prohibitions, required on-page events, or completed facts',
    noRetroactiveExecution: 'never retroactively portray a withdrawn, cancelled, or superseded plan as executed',
    newAction: 'Events required by the author or this chapter blueprint to happen in this chapter must happen through concrete action and actual consequence here; merely repeating, confirming, or accounting for an outcome already completed in an earlier chapter cannot replace the action or outcome required in this chapter',
    actionConsistency: 'Keep the order and result of paying, recovering, or losing money or property consistent',
    timeRuleStart: "This chapter follows directly on the previous chapter's ending: when the author states no day change or time gap",
    timeRuleEnd: '"earlier this evening"; if it says "evening" and this chapter is "the next morning", write "last night" or "yesterday evening").',
    lengthContract: '[Chapter length contract]',
  },
} as const

describe('GenerateDraftCommand generation runtime boundary', () => {
  const projectPath = 'C:\\novels\\generation-runtime'
  const editorState = useEditorStore.getState()

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    useProjectStore.setState({ currentProject: null })
    useEditorStore.setState(editorState, true)
  })

  function setup(options: {
    runtime: Pick<ReturnType<typeof fakeRuntime>, 'createRuntime' | 'complete' | 'execute' | 'close'>
    mainDefault?: boolean
    resumeHandle?: MainGenerationRunHandle
    batchId?: string
    wordsPerChapter?: number
    wordsTarget?: number
    premise?: string
    charactersArch?: string
    worldbuilding?: string
    synopsis?: string
    blueprints?: Array<{ chapterNumber: number; title: string; keyEvents: string }>
    userGuidance?: string
    globalGuidance?: string
    writingStyle?: string
    coreOutline?: string
    worldSetting?: string
    goldenFinger?: string
    protagonistProfile?: string
    writingLanguage?: 'zh-CN' | 'en-US'
    uiLocale?: 'zh-CN' | 'en-US'
    interfaceLocale?: 'ja-JP'
    chapterNumber?: number
    threadTasks?: unknown[]
    bridge?: BlueprintBridge
    characters?: string[]
    characterAliases?: Array<{ name: string; characterId: string }>
    continuity?: Array<{
      draftId: number
      currentFinalizedDraftId?: number
      chapterNumber: number
      chapterTitle: string
      chapterNotes: string
      sourceStatus?: 'current' | 'stale' | 'legacy'
      facts?: Array<{
        category: 'character-state' | 'timeline' | 'open-thread' | 'plot'
        entities: string[]
        statement: string
        sourceChapter: number
        evidence: string
      }>
    }>
    continuitySourceContents?: Record<number, string>
    invalidContinuitySourceIds?: number[]
    narrativeThreads?: NarrativeThreadView[]
    previousFinalizedContent?: string
    selectedCandidateDrafts?: Array<{
      chapterNumber: number
      draftId: number
      version: number
      content: string
      required?: boolean
    }>
    knowledgeResults?: Array<{ text: string; score: number; fileName: string }>
    materialBudget?: MaterialBudget
    continuityNodes?: ContinuityNode[]
    keyEvents?: string
    suspenseHook?: string
    knowledgeQueryHint?: string
    characterCards?: Array<{
      name: string
      role: string
      currentState: Record<string, unknown>
      [key: string]: unknown
    }>
    sourceDraft?: { id: number; version: number }
    customDraftTemplate?: typeof BUILTIN_PROMPTS[number]
  }) {
    const leaseId = options.customDraftTemplate ? 'lease-custom-draft-template' : 'lease-generation-runtime'
    let recoveryCandidateSequence = 0
    const invoke = vi.fn(async (channel: string, ...args: unknown[]): Promise<unknown> => {
      if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
      if (channel === 'fs:check-exists' && String(args[0]).endsWith('/.ai-novel/prompts')) return Boolean(options.customDraftTemplate)
      if (channel === 'fs:list-dir' && options.customDraftTemplate) return [{
        isDir: false,
        name: `${options.customDraftTemplate.key}.${options.customDraftTemplate.writingLanguage}.json`,
        path: `${projectPath}/.ai-novel/prompts/${options.customDraftTemplate.key}.${options.customDraftTemplate.writingLanguage}.json`,
      }]
      if (channel === 'fs:read-file' && options.customDraftTemplate) return {
        success: true, content: JSON.stringify(options.customDraftTemplate),
      }
      if (channel === 'db:project-core-get') {
        return {
          premise: options.premise ?? '故事前提',
          charactersArch: options.charactersArch ?? '',
          worldbuilding: options.worldbuilding ?? '',
          synopsis: options.synopsis ?? '',
        }
      }
      if (channel === 'db:blueprint-get-all') return options.blueprints ?? []
      if (channel === 'db:blueprint-get') {
        return options.blueprints?.find(blueprint => blueprint.chapterNumber === args[0]) ?? null
      }
      if (channel === 'db:continuity-list-before') return options.continuity ?? []
      if (channel === 'db:continuity-read-source') {
        const draftId = Number(args[0])
        if (options.invalidContinuitySourceIds?.includes(draftId)) return { status: 'invalid' }
        const content = options.continuitySourceContents?.[draftId]
        if (content) {
          const projection = options.continuity?.find(item => item.draftId === draftId)
          return {
            status: 'valid',
            snapshot: {
              source: {
                draftId,
                finalizationId: `finalization-${draftId}`,
                chapterNumber: projection?.chapterNumber ?? 1,
                contentHash: createHash('sha256').update(content, 'utf8').digest('hex'),
              },
              projectionGeneration: 0,
              chapterTitle: projection?.chapterTitle ?? '',
              content,
            },
          }
        }
        const projection = options.continuity?.find(item => item.draftId === draftId)
        if (!projection) {
          return options.previousFinalizedContent && draftId === 77
            ? {
                status: 'legacy',
                draftId,
                chapterNumber: (options.chapterNumber ?? 1) - 1,
                chapterTitle: '',
                content: options.previousFinalizedContent,
              }
            : { status: 'invalid' }
        }
        return {
          status: 'legacy',
          draftId,
          chapterNumber: projection.chapterNumber,
          chapterTitle: projection.chapterTitle,
          content: options.previousFinalizedContent
            && projection.chapterNumber === (options.chapterNumber ?? 1) - 1
            ? options.previousFinalizedContent
            : projection.facts?.map(fact => fact.evidence).join('\n\n') ?? '',
        }
      }
      if (channel === 'db:narrative-thread-list-relevant') return options.narrativeThreads ?? []
      if (channel === 'db:draft-get-finalized') {
        return options.previousFinalizedContent ? { id: 77 } : null
      }
      if (channel === 'db:draft-get-full') {
        const draftId = Number(args[0])
        const projection = options.continuity?.find(item => item.draftId === draftId)
        if (projection) {
          return {
            id: draftId,
            content: options.previousFinalizedContent && projection.chapterNumber === (options.chapterNumber ?? 1) - 1
              ? options.previousFinalizedContent
              : projection.facts?.map(fact => fact.evidence).join('\n\n') ?? '',
          }
        }
        return options.previousFinalizedContent && draftId === 77
          ? { id: 77, content: options.previousFinalizedContent }
          : null
      }
      if (channel === 'generation:prepare-draft-context') return {
        preparationId: '合成准备', materialBudget: options.materialBudget ?? PREPARED_MATERIAL_BUDGET, selectedDrafts: (options.selectedCandidateDrafts ?? []).map(candidate => ({
          chapterNumber: candidate.chapterNumber, draftId: candidate.draftId,
          version: candidate.version, content: candidate.content,
        })),
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent',
          query: (args[0] as { query: string }).query, topK: 5, canonicalRevision: null, documentsRevision: null,
          items: options.knowledgeResults ?? [] },
      }
      if (channel === 'kb:search-writing-context') return options.knowledgeResults ?? []
      if (channel === 'db:character-get-all') return options.characterCards ?? []
      if (channel === 'db:character-continuity-nodes') return options.continuityNodes ?? []
      if (channel === 'db:character-roster-read') return {
        status: 'ready',
        entries: options.characterCards ?? [],
        aliases: options.characterAliases ?? [],
      }
      if (channel === 'db:draft-get-latest') return options.sourceDraft ?? null
      if (channel === 'fs:list-dir') return []
      if (channel === 'db:draft-next-version') return 1
      if (channel === 'db:draft-create') return { success: true, id: 1 }
      if (channel === 'db:recovery-candidate-record') {
        recoveryCandidateSequence += 1
        return {
          success: true,
          candidate: {
            ...(args[0] as Record<string, unknown>),
            candidateId: `candidate-${recoveryCandidateSequence}`,
          },
        } as { success: boolean; candidate?: { candidateId: string }; error?: string }
      }
      throw new Error(`unexpected IPC: ${channel}`)
    })
    vi.stubGlobal('window', {
      aiNovelAPI: {
        invoke,
        on: vi.fn(() => () => {}),
        once: vi.fn(),
        send: vi.fn(),
        setZoomLevel: vi.fn(),
        setZoomFactor: vi.fn(),
        getZoomLevel: vi.fn(),
      },
    })
    useProjectStore.setState({
      currentProject: {
        id: 'generation-runtime',
        name: 'generation-runtime',
        path: projectPath,
        sessionLease: leaseId,
        novelConfig: {
          writingLanguage: options.writingLanguage ?? 'zh-CN',
          totalChapters: 10,
          wordsPerChapter: options.wordsPerChapter ?? 5000,
          globalGuidance: options.globalGuidance,
          writingStyle: options.writingStyle,
          coreOutline: options.coreOutline,
          worldSetting: options.worldSetting,
          goldenFinger: options.goldenFinger,
          protagonistProfile: options.protagonistProfile,
        },
      } as never,
    })
    const context: WorkflowContext = {
      runId: 'draft-generation-runtime',
      projectPath,
      projectSession: {
        projectId: 'generation-runtime',
        leaseId,
        projectPath,
      },
      data: {},
      cancelled: false,
      writingLanguage: options.writingLanguage ?? 'zh-CN',
      uiLocale: options.uiLocale ?? 'zh-CN',
      interfaceLocale: shown(options.interfaceLocale ?? options.uiLocale ?? 'zh-CN'),
    } as WorkflowContext
    const callbacks: StepCallbacks = {
      log: vi.fn(),
      setProgress: vi.fn(),
      appendText: vi.fn(),
      replaceText: vi.fn(),
    }
    const command = new GenerateDraftCommand({
      projectPath,
      chapterNumber: options.chapterNumber ?? 1,
      title: options.chapterNumber === 2 ? 'Chapter Two' : '第一章',
      role: '开端',
      purpose: '建立冲突',
      keyEvents: options.keyEvents ?? '开端',
      suspenseHook: options.suspenseHook,
      characters: options.characters ?? [],
      wordsTarget: options.wordsTarget,
      userGuidance: options.userGuidance,
      knowledgeQueryHint: options.knowledgeQueryHint,
      ...(options.threadTasks ? { threadTasks: options.threadTasks as ChapterInfo['threadTasks'] } : {}),
      ...options.bridge,
    }, {
      ...(options.mainDefault ? {} : { dependencies: { createRuntime: options.runtime.createRuntime } }),
      resumeHandle: options.resumeHandle,
      batchId: options.batchId,
      selectedCandidateDrafts: options.selectedCandidateDrafts,
    })
    return { invoke, context, callbacks, command }
  }

  function expectNoDraftPersistence(invoke: ReturnType<typeof vi.fn>): void {
    expect(invoke).not.toHaveBeenCalledWith('db:draft-next-version', expect.anything(), expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('db:draft-create', expect.anything(), expect.anything())
  }

  it.each([
    ['renamed', [], ['AUTHOR_PROFILE_SENTINEL'], []],
    ['reused', [{ name: '旧名', characterId: 'stable-b', role: 'supporting', personality: 'WRONG_PROFILE', currentState: {} }], [], ['AUTHOR_PROFILE_SENTINEL', 'WRONG_PROFILE']],
  ] as const)('maps an old blueprint name through aliases and never injects a reused name: %s', async (_case, extraCards, injected, absent) => {
    const runtime = fakeOutcomes(outcome('本章正文。'.repeat(125), 'stop'))
    const f = setup({ runtime, wordsTarget: 500, characters: ['旧名'],
      characterCards: [{ name: '新名', characterId: 'stable-a', role: 'protagonist', personality: 'AUTHOR_PROFILE_SENTINEL', currentState: {} }, ...extraCards],
      characterAliases: [{ name: '旧名', characterId: 'stable-a' }] })
    await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    const prompt = runtime.complete.mock.calls[0]![0].messages.map(message => message.content).join('\n')
    for (const sentinel of injected) expect(prompt).toContain(sentinel)
    for (const sentinel of absent) expect(prompt).not.toContain(sentinel)
  })

  it('injects every current character sharing a blueprint name', async () => {
    const runtime = fakeOutcomes(outcome('本章正文。'.repeat(125), 'stop'))
    const f = setup({ runtime, wordsTarget: 500, characters: ['沈砺'],
      characterCards: [{ name: '沈砺', characterId: 'stable-a', role: 'protagonist', personality: 'NORTH_GUARD', currentState: {} },
        { name: '沈砺', characterId: 'stable-b', role: 'supporting', personality: 'SOUTH_HEALER', currentState: {} }],
      characterAliases: [{ name: '沈砺', characterId: 'stable-a' }, { name: '沈砺', characterId: 'stable-b' }] })
    await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    const prompt = runtime.complete.mock.calls[0]![0].messages.map(message => message.content).join('\n')
    expect(prompt).toContain('NORTH_GUARD')
    expect(prompt).toContain('SOUTH_HEALER')
  })

  it.each([
    ['is missing from the chapter characters', ['林舟'], '苏晚'],
    ['is also listed among the chapter characters', ['林舟', '苏晚'], '苏晚'],
    ['is an old name of a listed character', ['林舟', '苏晚'], '阿晚'],
    ['is only an old name of an unlisted character', ['林舟'], '阿晚'],
  ] as const)('injects the point-of-view character profile exactly once when the POV %s', async (_case, characters, povCharacter) => {
    const runtime = fakeOutcomes(outcome('本章正文。'.repeat(125), 'stop'))
    const f = setup({ runtime, wordsTarget: 500, characters: [...characters], bridge: { povCharacter },
      characterAliases: [{ name: '阿晚', characterId: 'stable-b' }],
      characterCards: [{ name: '林舟', characterId: 'stable-a', role: 'protagonist', personality: 'CAST_PROFILE', currentState: {} },
        { name: '苏晚', characterId: 'stable-b', role: 'supporting', personality: 'POV_PROFILE', currentState: {} }] })
    await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    const prompt = runtime.complete.mock.calls[0]![0].messages.map(message => message.content).join('\n')
    expect(prompt.split('POV_PROFILE').length - 1).toBe(1)
    expect(prompt.split('CAST_PROFILE').length - 1).toBe(1)
  })

  it('still writes the chapter when the point-of-view character has no profile in the roster', async () => {
    const runtime = fakeOutcomes(outcome('本章正文。'.repeat(125), 'stop'))
    const f = setup({ runtime, wordsTarget: 500, characters: ['林舟'], bridge: { povCharacter: '无名客' },
      characterCards: [{ name: '林舟', characterId: 'stable-a', role: 'protagonist', personality: 'CAST_PROFILE', currentState: {} }] })
    await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    const prompt = runtime.complete.mock.calls[0]![0].messages.map(message => message.content).join('\n')
    expect(prompt).toContain('CAST_PROFILE')
    expect(f.invoke.mock.calls.map(([channel]) => channel)).toContain('db:draft-create')
  })

  describe('超长后按学到的窗口自动重试', () => {
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const prose = '潮'.repeat(900) + '。'
    const OPTIONAL_REFERENCE = '可选知识库片段'.repeat(40)
    const tight = materialBudgetFrom({ contextWindowTokens: 5_000, contextWindowSource: 'endpoint', reservedOutputTokens: 4_096, safetyMarginTokens: 512 })
    const wide = materialBudgetFrom({ contextWindowTokens: 1_048_576, contextWindowSource: 'default', reservedOutputTokens: 4_096, safetyMarginTokens: 512 })
    const tooLong = (retryable: boolean) => {
      const rejected = outcome('', 'error')
      Object.assign(rejected.receipt, { failureCode: 'GENERATION_CONTEXT_LENGTH_EXCEEDED', ...(retryable ? { retryWithLearnedWindow: true } : {}) })
      return rejected
    }
    function harness(options: { retryable?: boolean; rejections?: number; rejectAt?: string; onRestart?: (context: WorkflowContext) => void; onRetryPrepare?: (context: WorkflowContext) => void; uiLocale?: 'zh-CN' | 'en-US'; batchId?: string } = {}) {
      const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true, keyEvents: '必需的本章事件', materialBudget: wide, uiLocale: options.uiLocale, batchId: options.batchId,
        knowledgeResults: [{ fileName: '资料', score: 0.9, text: OPTIONAL_REFERENCE, documentId: 'doc', rank: 1 }] as never })
      f.context.generationModelId = '合成模型'
      const handleOf = (runId: string): MainGenerationRunHandle => ({ projectId: f.context.projectSession.projectId, epoch: f.context.projectSession.leaseId, rootActionId: `根-${runId}`, runId })
      const viewOf = (handle: MainGenerationRunHandle): MainGenerationRunView => ({ handle, status: 'running', nonReplayable: false, artifacts: [] })
      const prompts: { runId: string; purpose: string; prompt: string }[] = []
      const budgets: unknown[] = []
      let rejections = options.rejections ?? 1
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:prepare-draft-context') {
          const request = args[0] as { contextWindowRetryOf?: MainGenerationRunHandle }
          budgets.push(request.contextWindowRetryOf ?? null)
          if (request.contextWindowRetryOf) options.onRetryPrepare?.(f.context)
          const prepared = await original(channel, ...args) as object
          return request.contextWindowRetryOf ? { ...prepared, materialBudget: tight } : prepared
        }
        if (channel === 'generation:begin') return viewOf(handleOf('首次'))
        if (channel === 'generation:restart') { options.onRestart?.(f.context); return viewOf(handleOf('重试')) }
        if (channel === 'generation:read') return viewOf(args[0] as MainGenerationRunHandle)
        if (channel === 'generation:cancel') return viewOf(args[0] as MainGenerationRunHandle)
        if (channel === 'generation:execute') {
          const request = args[0] as { handle: MainGenerationRunHandle; task: GenerationTask }
          prompts.push({ runId: request.handle.runId, purpose: request.task.purpose, prompt: request.task.messages.map(message => message.content).join('\n') })
          const view = viewOf(request.handle)
          if (request.task.purpose === (options.rejectAt ?? 'chapter-draft-short-outline') && rejections > 0) {
            rejections -= 1
            return { outcome: tooLong(options.retryable ?? true), run: view }
          }
          if (request.task.purpose === 'chapter-draft-short-outline') return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：读完信；结尾：保留约束。', 'stop'), run: view }
          const result = outcome(prose, 'stop')
          result.receipt.visibleArtifact = { artifactId: '正文片', attemptId: '物理请求', revision: 1, textHash: hash(prose) }
          return { outcome: result, run: view }
        }
        if (channel === 'generation:compose-visible') return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: ['正文片'], text: prose, textHash: hash(prose), sources: [] }
        if (channel === 'generation:commit-draft') return { success: true, id: 31, version: 1, content: prose, contentHash: hash(prose) }
        return original(channel, ...args)
      })
      const channels = (name: string) => f.invoke.mock.calls.filter(([channel]) => channel === name)
      const run = () => f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
      const logged = () => vi.mocked(f.callbacks.log).mock.calls.map(([line]) => line)
      return { f, prompts, budgets, channels, run, logged, handleOf }
    }

    it.each(['chapter-draft-short-outline', 'chapter-draft'])('%s 超长：只收缩可选材料，开新运行重试一次并保存', async rejectAt => {
      const h = harness({ rejectAt })
      await expect(h.run()).resolves.toBe(prose)
      const first = h.prompts.find(item => item.runId === '首次')!, retried = h.prompts.find(item => item.runId === '重试')!
      expect(first.prompt).toContain(OPTIONAL_REFERENCE)
      expect(retried.prompt).toContain('必需的本章事件')
      expect(retried.prompt).not.toContain(OPTIONAL_REFERENCE)
      expect(h.budgets).toEqual([null, h.handleOf('首次')])
      expect(h.channels('generation:restart')).toHaveLength(1)
      const [handle, request] = h.channels('generation:restart')[0]!.slice(1) as [MainGenerationRunHandle, BeginGenerationRequest]
      expect(handle.runId).toBe('首次')
      expect(request.materialDecision?.budget).toEqual(tight)
      expect(h.channels('generation:commit-draft')).toHaveLength(1)
      expect(h.logged().filter(line => line.includes('自动重试'))).toHaveLength(1)
    })

    it('英文界面的日志是英文', async () => {
      const h = harness({ uiLocale: 'en-US' })
      await h.run()
      expect(h.logged().filter(line => line.includes('retrying once'))).toHaveLength(1)
      expect(h.logged().some(line => line.includes('自动重试'))).toBe(false)
    })

    it('读不出窗口：只发一次请求，走现有错误', async () => {
      const h = harness({ retryable: false })
      await expect(h.run()).rejects.toMatchObject({ code: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' })
      expect(h.prompts).toHaveLength(1)
      expect(h.channels('generation:restart')).toHaveLength(0)
    })

    it('重试后仍超长：一共两次请求，不再重试，走现有错误', async () => {
      const h = harness({ rejections: 5 })
      await expect(h.run()).rejects.toMatchObject({ code: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' })
      expect(h.prompts).toHaveLength(2)
      expect(h.channels('generation:restart')).toHaveLength(1)
      expect(h.channels('generation:commit-draft')).toHaveLength(0)
    })

    it('批量写稿不开新运行，走现有错误', async () => {
      const h = harness({ batchId: '批次' })
      await expect(h.run()).rejects.toMatchObject({ code: 'GENERATION_CONTEXT_LENGTH_EXCEEDED' })
      expect(h.channels('generation:restart')).toHaveLength(0)
    })

    it('重试准备阶段取消：不开新运行，取消旧运行，不保存草稿', async () => {
      const h = harness({ onRetryPrepare: context => { context.cancelled = true } })
      await expect(h.run()).rejects.toThrow()
      expect(h.channels('generation:restart')).toHaveLength(0)
      expect(h.channels('generation:cancel').map(call => (call[1] as MainGenerationRunHandle).runId)).toContain('首次')
      expect(h.channels('generation:commit-draft')).toHaveLength(0)
    })

    it('重试期间取消：取消旧运行，不保存草稿', async () => {
      const h = harness({ onRestart: context => { context.cancelled = true } })
      await expect(h.run()).rejects.toThrow()
      expect(h.channels('generation:commit-draft')).toHaveLength(0)
      expect(h.channels('generation:cancel').map(call => (call[1] as MainGenerationRunHandle).runId)).toContain('首次')
      expect(h.prompts.filter(item => item.runId === '重试')).toHaveLength(0)
    })
  })

  it.each([{ target: 900, edit: false }, { target: 2000, edit: false }, { target: 3000, edit: false }, { target: 900, edit: true }])('真实默认 facade 字数 $target，作者改稿 $edit，仅main组合与原子保存', async ({ target, edit }) => {
    const legacy = fakeOutcomes()
    const f = setup({ runtime: legacy, wordsTarget: target, mainDefault: true })
    f.context.generationModelId = '合成模型'
    const handle: MainGenerationRunHandle = { projectId: f.context.projectSession.projectId,
      epoch: f.context.projectSession.leaseId, rootActionId: '合成根', runId: '合成正文' }
    const raw = `<think>推理不可成为正文</think>${'潮'.repeat(target)}。`
    const text = sanitizeDraftText(raw)
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin' || channel === 'generation:read') return view
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        if (edit) useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!,
          novelConfig: { ...state.currentProject!.novelConfig, worldSetting: '作者刚补写的世界设定' } } }))
        const result = outcome(raw, 'stop')
        result.receipt.visibleArtifact = { artifactId: '正文片', attemptId: '物理请求', revision: 1, textHash: hash(raw) }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        expect(args.slice(0, 4)).toEqual([handle, ['正文片'], hash(text), DRAFT_VISIBLE_TEXT_VERSION])
        return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: ['正文片'], text, textHash: hash(text), sources: [] }
      }
      if (channel === 'generation:commit-draft') return { success: true, id: 17, version: 2, content: text, contentHash: hash(text) }
      return original(channel, ...args)
    })
    if (edit) {
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('GENERATION_DRAFT_AUTHOR_CONFIG_CHANGED')
      expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft')).toBe(false)
      expect(f.callbacks.replaceText).toHaveBeenLastCalledWith(text)
    } else await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(text)
    expect(legacy.createRuntime).not.toHaveBeenCalled()
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute')).toHaveLength(2)
    expect(f.invoke.mock.calls.map(([channel]) => String(channel)).filter(channel => channel.startsWith('llm:'))).toEqual([])
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'db:draft-next-version' || channel === 'db:recovery-candidate-record')).toBe(false)
  })

  it('新开写用主进程算好的额度选材，并把额度写进收据', async () => {
    const materialBudget = materialBudgetFrom({ contextWindowTokens: 64_000, contextWindowSource: 'preset', reservedOutputTokens: 4_096, safetyMarginTokens: 512 })
    const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true, materialBudget })
    f.context.generationModelId = '合成模型'
    let begun: BeginGenerationRequest | undefined
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin') { begun = args[0] as BeginGenerationRequest; throw new Error('STOP_AFTER_BEGIN') }
      return original(channel, ...args)
    })

    await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('STOP_AFTER_BEGIN')

    expect(vi.mocked(assembleChapterMaterials).mock.calls.at(-1)?.[0].admission).toEqual({ kind: 'budget', budget: materialBudget })
    expect(begun?.materialDecision?.budget).toEqual(materialBudget)
  })

  describe('人物时间线不占可选材料额度', () => {
    const KNOWLEDGE = '知识库片段哨兵'.repeat(10)
    const timelineNodes: ContinuityNode[] = Array.from({ length: 6 }, (_, index) => ({
      eventId: `e${index}`, subjectId: 'lin', subjectName: '林岚', value: `关系${index}`.padEnd(70, '长'), effectiveChapter: 1,
      provenance: { kind: 'author', operationId: 'op' }, draftId: null, seq: 1, quote: null,
      aspect: 'relation', targetId: `t${index}`, targetName: `角色${index}`, relationshipId: `r${index}`,
    }))
    const budgetFor = (inputTokens: number) => materialBudgetFrom({ contextWindowTokens: inputTokens + 1, contextWindowSource: 'preset', reservedOutputTokens: 1, safetyMarginTokens: 0 })

    async function draftPrompt(inputTokens: number, continuityNodes: ContinuityNode[]): Promise<string> {
      const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true, characters: ['林岚'], materialBudget: budgetFor(inputTokens), continuityNodes,
        characterCards: [{ name: '林岚', characterId: 'lin', role: 'protagonist', currentState: {} }],
        knowledgeResults: [{ fileName: '设定.txt', score: 0.9, text: KNOWLEDGE }] })
      f.context.generationModelId = '合成模型'
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:begin') throw new Error('STOP_AFTER_BEGIN')
        return original(channel, ...args)
      })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('STOP_AFTER_BEGIN')
      return vi.mocked(assembleChapterMaterials).mock.results.at(-1)!.value.then((assembly: { text: string }) => assembly.text)
    }

    it('只读本章出场角色的节点，不把全书所有角色的历史都传过来', async () => {
      const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true, characters: ['林岚'], materialBudget: budgetFor(16_384), continuityNodes: [],
        characterCards: [{ name: '林岚', characterId: 'lin', role: 'protagonist', currentState: {} }, { name: '周砚', characterId: 'zhou', role: 'supporting', currentState: {} }] })
      f.context.generationModelId = '合成模型'
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:begin') throw new Error('STOP_AFTER_BEGIN')
        return original(channel, ...args)
      })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('STOP_AFTER_BEGIN')
      const read = f.invoke.mock.calls.find(([channel]) => channel === 'db:character-continuity-nodes')
      expect(JSON.stringify(read)).toContain('["lin"]')
    })

    it('刚好放得下知识库片段的窗口，加上时间线后片段还在', async () => {
      let [tooSmall, enough] = [0, 16_384]
      while (enough - tooSmall > 1) {
        const middle = Math.floor((tooSmall + enough) / 2)
        if ((await draftPrompt(middle, [])).includes(KNOWLEDGE)) enough = middle
        else tooSmall = middle
      }
      const prompt = await draftPrompt(enough, timelineNodes)
      expect(prompt).toContain('作者设定（自第1章起）与角色0的关系')
      expect(prompt).toContain(KNOWLEDGE)
    })

    it('窗口很小时时间线还在，可选材料按额度收缩', async () => {
      const prompt = await draftPrompt(1, timelineNodes)
      expect(prompt).toContain('作者设定（自第1章起）与角色0的关系')
      expect(prompt).not.toContain(KNOWLEDGE)
    })
  })

  it('没有显式模型时按写稿环节的模型准备上下文并开跑', async () => {
    const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true })
    const originalLLM = useLLMStore.getState()
    useLLMStore.setState({ models: [{ id: '默认模型', purposes: ['generation'] }, { id: '写稿模型', purposes: ['generation'] }] as never,
      defaultModelId: '默认模型', stageModelIds: { drafting: '写稿模型', review: '默认模型' } })
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin') throw new Error('STOP_AFTER_BEGIN')
      return original(channel, ...args)
    })
    try {
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('STOP_AFTER_BEGIN')
    } finally { useLLMStore.setState(originalLLM, true) }
    const modelOf = (wanted: string) => f.invoke.mock.calls.filter(([channel]) => channel === wanted).map(([, request]) => (request as { modelId: string }).modelId)
    expect(modelOf('generation:prepare-draft-context')).toEqual(['写稿模型'])
    expect(modelOf('generation:begin')).toEqual(['写稿模型'])
  })

  it.each([false, true])('composes the overlength replacement through main and propagates ACK errors: %s', async ackFails => {
    const legacy = fakeOutcomes()
    const f = setup({ runtime: legacy, wordsTarget: 1000, wordsPerChapter: 1000, mainDefault: true })
    f.context.generationModelId = '合成模型'
    const handle: MainGenerationRunHandle = { projectId: f.context.projectSession.projectId,
      epoch: f.context.projectSession.leaseId, rootActionId: '压缩根', runId: '压缩正文' }
    const draft = `${'长'.repeat(1400)}。`
    const condensed = `${'缩'.repeat(1350)}。`
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin' || channel === 'generation:read') return view
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        const condense = (args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-condense'
        const text = condense ? condensed : draft
        const result = outcome(text, 'stop')
        result.receipt.visibleArtifact = { artifactId: condense ? '压缩片' : '原片', attemptId: condense ? '压缩请求' : '原请求', revision: 1, textHash: hash(text) }
        return { outcome: result, run: { ...view, artifacts: [{ ...handle, ...result.receipt.visibleArtifact,
          text, durableRevision: 1, status: 'completed' }] } }
      }
      if (channel === 'generation:compose-visible') {
        const ids = args[1] as string[]
        if (ids.length === 2 && ackFails) throw new Error('GENERATION_COMPOSITION_RECEIPT_MISMATCH')
        const text = ids.length === 1 ? draft : condensed
        expect(args[2]).toBe(hash(text))
        return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: ids, text, textHash: hash(text), sources: [] }
      }
      if (channel === 'generation:commit-draft') {
        expect((args[0] as { expectedCompositionHash: string }).expectedCompositionHash).toBe(hash(condensed))
        return { success: true, id: 21, version: 1, content: condensed, contentHash: hash(condensed) }
      }
      if (channel === 'generation:pause') throw new Error('unexpected pause')
      return original(channel, ...args)
    })

    const result = f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    if (ackFails) {
      await expect(result).rejects.toThrow('GENERATION_COMPOSITION_RECEIPT_MISMATCH')
      expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft')).toBe(false)
    } else await expect(result).resolves.toBe(condensed)

    expect(f.callbacks.replaceText).toHaveBeenCalledWith(condensed)
    expect(vi.mocked(f.callbacks.replaceText!).mock.calls.some(([text]) => text.startsWith(draft) && text.includes(condensed))).toBe(false)
    expect(legacy.createRuntime).not.toHaveBeenCalled()
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:compose-visible').map(([, , ids]) => ids))
      .toEqual([['原片'], ['原片', '压缩片']])
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute')).toHaveLength(3)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'db:recovery-candidate-record')).toBe(false)
  })

  it('still rejects previous-chapter replay in an over-limit main-owned draft', async () => {
    const legacy = fakeOutcomes()
    const replayedEnding = '潮'.repeat(500)
    const f = setup({
      runtime: legacy,
      chapterNumber: 2,
      previousFinalizedContent: replayedEnding,
      wordsTarget: 2000,
      wordsPerChapter: 2000,
      mainDefault: true,
    })
    f.context.generationModelId = '合成模型'
    const handle: MainGenerationRunHandle = {
      projectId: f.context.projectSession.projectId,
      epoch: f.context.projectSession.leaseId,
      rootActionId: '超长根',
      runId: '超长正文',
    }
    const text = `${replayedEnding}${'灯'.repeat(2101)}`
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const view: MainGenerationRunView = {
      handle,
      status: 'running',
      nonReplayable: false,
      artifacts: [],
    }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin' || channel === 'generation:read') return view
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        const condense = (args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-condense'
        const result = outcome(text, 'stop')
        result.receipt.visibleArtifact = {
          artifactId: condense ? '压缩正文片' : '超长正文片',
          attemptId: condense ? '压缩物理请求' : '超长物理请求',
          revision: 1,
          textHash: hash(text),
        }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        return {
          algorithm: DRAFT_VISIBLE_TEXT_VERSION,
          artifactIds: args[1],
          text,
          textHash: hash(text),
          sources: [],
        }
      }
      if (channel === 'generation:pause') return { ...view, status: 'paused' }
      if (channel === 'generation:commit-draft') throw new Error('unexpected commit')
      return original(channel, ...args)
    })

    await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }))
      .rejects.toThrow('大段重演')

    expect(legacy.createRuntime).not.toHaveBeenCalled()
    const executed = f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute')
    expect(executed.map(([, request]) => (request as { task: GenerationTask }).task.purpose))
      .toEqual(['chapter-draft-short-outline', 'chapter-draft', 'chapter-draft-condense'])
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:compose-visible')).toHaveLength(2)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:pause')).toBe(false)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft')).toBe(false)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:recovery-candidate-record')).toBe(false)
    expect(f.callbacks.replaceText).toHaveBeenLastCalledWith(text)
  })

  it.each(['stop', 'length', 'saved-ack-lost', 'legacy-length'] as const)('默认恢复沿精确组合与 %s 终态，不重发初始正文', async (state) => {
    const finishReason = state === 'saved-ack-lost' ? 'stop' : state === 'legacy-length' ? 'length' : state
    const algorithm = state === 'legacy-length' ? 'draft-visible-v1' : DRAFT_VISIBLE_TEXT_VERSION
    const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: state === 'saved-ack-lost' ? '已关闭旧会话' : 'lease-generation-runtime', rootActionId: '原根', runId: '原正文' }
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900 })
    f.context.generationModelId = '合成模型'
    const seed = '潮'.repeat(state === 'saved-ack-lost' ? 1350 : finishReason === 'stop' ? 900 : 500)
    const addition = (state === 'legacy-length' ? `二十年后。\n\n${seed}\n\n` : '') + '灯'.repeat(500) + '。'
    const expected = finishReason === 'stop' ? seed : composeDraftVisibleContinuation(seed, addition, algorithm)
    const frozenAdmission = { kind: 'budget', budget: materialBudgetFrom({ contextWindowTokens: 20_000, contextWindowSource: 'endpoint', reservedOutputTokens: 4_096, safetyMarginTokens: 512 }) } as const
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:read') return view
      if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, operation: 'chapter-draft', chapterNumber: 1, materialAdmission: frozenAdmission,
        authorInputs: [
          { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端' }) },
          { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
          { id: 'draft:target-units', text: '900' },
        ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
        composition: { algorithm, text: seed, textHash: hash(seed), artifactIds: ['原片'], sources: [] },
        lastCompositionFinishReason: finishReason, attemptedPurposes: ['chapter-draft'],
        ...(state === 'saved-ack-lost' ? { draftSave: { kind: 'current', receipt: { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) } } } : {}) }
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        expect((args[0] as { task: GenerationTask }).task.purpose).toBe('chapter-draft-continuation')
        const result = outcome(addition, 'stop')
        result.receipt.visibleArtifact = { artifactId: '续片', attemptId: '续请求', revision: 1, textHash: hash(addition) }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        expect(args[1]).toEqual(['原片', '续片'])
        expect(args[2]).toBe(hash(expected))
        expect(args[3]).toBe(algorithm)
        return { algorithm, artifactIds: ['原片', '续片'], text: expected, textHash: hash(expected), sources: [] }
      }
      if (channel === 'generation:commit-draft') return { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) }
      return original(channel, ...args)
    })
    await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute')).toHaveLength(finishReason === 'stop' ? 0 : 1)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:begin' || channel === 'db:draft-create')).toBe(false)
    if (state !== 'saved-ack-lost') expect(vi.mocked(assembleChapterMaterials).mock.calls.at(-1)?.[0].admission).toEqual(frozenAdmission)
    if (state === 'saved-ack-lost') {
      expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:read' || channel === 'generation:resume')).toBe(false)
      expect(f.invoke.mock.calls.some(([channel]) => ['generation:commit-draft', 'generation:prepare-draft-context', 'kb:search-writing-context', 'db:draft-get-latest'].includes(channel))).toBe(false)
    }
  })

  it.each([1, 2, 3])('第 %s 次恢复读取发现正文已变化时停止，不发布旧稿或生成新稿', async changedAt => {
    const openFile = vi.spyOn(useEditorStore.getState(), 'openFile')
    const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime', rootActionId: '原根', runId: '原正文' }
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900 })
    f.context.generationModelId = '合成模型'
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    let reads = 0
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:read' || channel === 'generation:resume') return view
      if (channel === 'generation:read-context') return { handle, operation: 'chapter-draft', chapterNumber: 1,
        draftSave: { kind: ++reads === changedAt ? 'changed' : 'absent' },
        authorInputs: [
          { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端' }) },
          { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
          { id: 'draft:target-units', text: '900' },
        ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
        composition: null, lastCompositionFinishReason: null, attemptedPurposes: [] }
      return original(channel, ...args)
    })
    await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('GENERATION_DRAFT_RECEIPT_INVALID')
    expect(reads).toBe(changedAt)
    expect(f.callbacks.replaceText).not.toHaveBeenCalled()
    expect(f.context.data.draft).toBeUndefined()
    expect(f.context.data.draftContent).toBeUndefined()
    expect(openFile).not.toHaveBeenCalled()
    if (changedAt < 3) expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:read' || channel === 'generation:resume')).toBe(false)
    expect(f.invoke.mock.calls.some(([channel]) => ['generation:begin', 'generation:execute', 'generation:commit-draft', 'db:draft-create'].includes(channel))).toBe(false)
  })

  it.each(['after-draft', 'reconciled-only', 'after-unreconciled-draft', 'reconcile-failed-or-unknown'] as const)('恢复时沿用记录的定稿对账结果而不重发对账：%s', async (state) => {
    const draftPending = state === 'reconciled-only' || state === 'reconcile-failed-or-unknown'
    const withoutBlock = state === 'after-unreconciled-draft' || state === 'reconcile-failed-or-unknown'
    const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime', rootActionId: '对账根', runId: '对账正文' }
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900 })
    f.context.generationModelId = '合成模型'
    const recorded = JSON.stringify({ finalState: ['林澄已撤回核查安排。'], events: [{ event: '核查遇阻', conflict: true, realization: '许可被驳回。' }] })
    const block = renderDraftReconciliationBlock('zh-CN', parseDraftReconciliation(recorded)!)
    const seed = '潮'.repeat(500)
    const addition = '灯'.repeat(500) + '。'
    const initial = `${'潮'.repeat(900)}。`
    const expected = draftPending ? initial : composeDraftVisibleContinuation(seed, addition)
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const original = f.invoke.getMockImplementation()!
    const executed: GenerationTask[] = []
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:read') return view
      if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, operation: 'chapter-draft', chapterNumber: 1,
        authorInputs: [
          { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端' }) },
          { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
          { id: 'draft:target-units', text: '900' },
        ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
        composition: !draftPending ? { algorithm: DRAFT_VISIBLE_TEXT_VERSION, text: seed, textHash: hash(seed), artifactIds: ['原片'], sources: [] } : null,
        lastCompositionFinishReason: !draftPending ? 'length' : null,
        attemptedPurposes: !draftPending ? ['chapter-draft-reconcile', 'chapter-draft'] : ['chapter-draft-reconcile'],
        draftReconciliation: { artifactIds: ['对账片'], completedOutput: withoutBlock ? null : recorded } }
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        const task = (args[0] as { task: GenerationTask }).task
        executed.push(task)
        const text = task.purpose === 'chapter-draft' ? initial : addition
        const result = outcome(text, 'stop')
        result.receipt.visibleArtifact = { artifactId: `${task.purpose}片`, attemptId: `${task.purpose}请求`, revision: 1, textHash: hash(text) }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: args[1], text: expected, textHash: hash(expected), sources: [] }
      }
      if (channel === 'generation:commit-draft') return { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) }
      return original(channel, ...args)
    })
    await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
    expect(executed.map(task => task.purpose)).toEqual([draftPending ? 'chapter-draft' : 'chapter-draft-continuation'])
    if (withoutBlock) expect(executed[0]!.messages.at(-1)!.content).not.toContain('【本章与定稿对账')
    else expect(executed[0]!.messages.at(-1)!.content).toContain(`${block}\n\n- 必需事件: 开端`)
    expect(executed[0]!.messages.map(message => message.role)).toEqual(['system', 'user'])
    expect(executed[0]!.messages[0]!.content.split('【本章执行合同】')).toHaveLength(2)
    expect(executed[0]!.messages[1]!.content).not.toContain('【本章执行合同】')
    expect(executed[0]!.messages[0]!.content).not.toContain('林澄已撤回核查安排。')
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:bind-material-decision' || channel === 'generation:begin')).toBe(false)
  })

  it.each([
    { attempted: ['chapter-draft'], condenses: true, algorithm: DRAFT_VISIBLE_TEXT_VERSION },
    { attempted: ['chapter-draft'], condenses: true, algorithm: 'draft-visible-v1' as const },
    { attempted: ['chapter-draft', 'chapter-draft-condense'], condenses: false, algorithm: DRAFT_VISIBLE_TEXT_VERSION },
  ])('resumes a paused $algorithm composition through the single condense revision: $condenses', async ({ attempted, condenses, algorithm }) => {
    const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime', rootActionId: '超长根', runId: '超长暂停' }
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900 })
    f.context.generationModelId = '合成模型'
    const seed = `${'潮'.repeat(1300)}。`
    const condensed = `${'缩'.repeat(880)}。`
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:read') return view
      if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, operation: 'chapter-draft', chapterNumber: 1,
        authorInputs: [
          { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端' }) },
          { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
          { id: 'draft:target-units', text: '900' },
        ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
        composition: { algorithm, text: seed, textHash: hash(seed), artifactIds: ['原片'], sources: [] },
        lastCompositionFinishReason: 'stop', attemptedPurposes: attempted }
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        expect((args[0] as { task: GenerationTask }).task.purpose).toBe('chapter-draft-condense')
        expect((args[0] as { task: GenerationTask }).task.messages.at(-1)!.content).toContain(`【待压缩正文】\n${seed}`)
        const result = outcome(condensed, 'stop')
        result.receipt.visibleArtifact = { artifactId: '压缩片', attemptId: '压缩请求', revision: 1, textHash: hash(condensed) }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        expect(args[1]).toEqual(['原片', '压缩片'])
        expect(args[3]).toBe(algorithm)
        return { algorithm, artifactIds: ['原片', '压缩片'], text: condensed, textHash: hash(condensed), sources: [] }
      }
      if (channel === 'generation:commit-draft') return { success: true, id: 19, version: 1, content: condenses ? condensed : seed, contentHash: hash(condenses ? condensed : seed) }
      if (channel === 'generation:pause') return { ...view, status: 'paused' }
      return original(channel, ...args)
    })
    const result = f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    if (condenses) await expect(result).resolves.toBe(condensed)
    else await expect(result).resolves.toBe(seed)
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute')).toHaveLength(condenses ? 1 : 0)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:pause')).toBe(false)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft')).toBe(true)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:begin' || channel === 'db:draft-create')).toBe(false)
  })

  it.each([
    { state: 'failed empty batch', selectedBatch: 'batch-1', recoveryBatch: 'batch-1',
      finishReason: null, failureCode: 'GENERATION_PROVIDER_FAILED', visibleArtifact: false, allowed: true },
    { state: 'successful but uncomposed', selectedBatch: 'batch-1', recoveryBatch: 'batch-1',
      finishReason: 'stop', failureCode: null, visibleArtifact: false, allowed: false },
    { state: 'non-batch', selectedBatch: undefined, recoveryBatch: undefined,
      finishReason: null, failureCode: 'GENERATION_PROVIDER_FAILED', visibleArtifact: false, allowed: false },
    { state: 'wrong batch', selectedBatch: 'batch-2', recoveryBatch: 'batch-1',
      finishReason: null, failureCode: 'GENERATION_PROVIDER_FAILED', visibleArtifact: false, allowed: false },
    { state: 'unknown termination', selectedBatch: 'batch-1', recoveryBatch: 'batch-1',
      finishReason: null, failureCode: null, visibleArtifact: false, allowed: false },
    { state: 'visible failed candidate', selectedBatch: 'batch-1', recoveryBatch: 'batch-1',
      finishReason: null, failureCode: 'GENERATION_PROVIDER_FAILED', visibleArtifact: true, allowed: false },
  ])('retries only a failed empty batch chapter on its durable handle: $state', async scenario => {
    const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime',
      rootActionId: '批次根', runId: '失败的第1章' }
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle,
      batchId: scenario.selectedBatch, wordsTarget: 100 })
    f.context.generationModelId = '合成模型'
    const text = '潮'.repeat(100)
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false,
      artifacts: scenario.visibleArtifact ? [{ ...handle, artifactId: '失败片', attemptId: '失败尝试', revision: 1,
        durableRevision: 1, text: '保留候选', textHash: hash('保留候选'), status: 'failed', compositionEligible: false }] : [],
      budgetDiagnostics: [{ attemptId: '失败尝试', requestedOutputTokens: 2048, reservedTokens: 2048,
        actualState: 'unknown', actual: null, finishReason: scenario.finishReason,
        failureCode: scenario.failureCode, reasons: [] }],
      ledger: { policy: DRAFT_GENERATION_BUDGET as never, tokenLiability: 2048, physicalRequests: 1,
        activeElapsedMs: 100, blockedCode: null } }
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, modelId: '合成模型', operation: 'chapter-draft', chapterNumber: 1,
        batchId: scenario.recoveryBatch, authorInputs: [
          { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端', purpose: '建立冲突', characters: [], keyEvents: '开端' }) },
          { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
          { id: 'draft:target-units', text: '100' },
        ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
        knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5,
          canonicalRevision: null, documentsRevision: null, items: [] },
        composition: null, lastCompositionFinishReason: scenario.finishReason, attemptedPurposes: ['chapter-draft'] }
      if (channel === 'generation:read') return view
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        expect((args[0] as { handle: MainGenerationRunHandle }).handle).toEqual(handle)
        const result = outcome(text, 'stop')
        result.receipt.visibleArtifact = { artifactId: '重试正文片', attemptId: '重试物理请求', revision: 1, textHash: hash(text) }
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') return { algorithm: DRAFT_VISIBLE_TEXT_VERSION,
        artifactIds: ['重试正文片'], text, textHash: hash(text), sources: [] }
      if (channel === 'generation:commit-draft') return { success: true, id: 23, version: 1,
        content: text, contentHash: hash(text) }
      return original(channel, ...args)
    })

    const execution = f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    if (scenario.allowed) await expect(execution).resolves.toBe(text)
    else await expect(execution).rejects.toThrow('GENERATION_DRAFT_RECOVERY_EVIDENCE_REQUIRED')
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:execute'))
      .toHaveLength(scenario.allowed ? 1 : 0)
    expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:begin' || channel === 'generation:bind-material-decision')).toBe(false)
  })

  it('main续写低增量片段保持独立，不进入确认组合或正式草稿', async () => {
    const f = setup({ runtime: fakeOutcomes(), mainDefault: true, wordsTarget: 3000 })
    f.context.generationModelId = '合成模型'
    const handle: MainGenerationRunHandle = { projectId: f.context.projectSession.projectId, epoch: f.context.projectSession.leaseId,
      rootActionId: '唯一根', runId: '正文运行' }
    const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
    const fragments = ['潮'.repeat(1500), '灯'.repeat(100), '钟'.repeat(2000) + '。']
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    let attempt = 0, composed = ''
    const purposes: string[] = []
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'generation:begin' || channel === 'generation:read') return view
      if (channel === 'generation:execute') {
        if ((args[0] as { task: GenerationTask }).task.purpose === 'chapter-draft-short-outline')
          return { outcome: outcome('目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。', 'stop'), run: view }
        purposes.push((args[0] as { task: GenerationTask }).task.purpose)
        const raw = fragments[attempt]
        const result = outcome(raw, attempt === 2 ? 'stop' : 'length')
        result.receipt.visibleArtifact = { artifactId: `片${attempt}`, attemptId: `请求${attempt}`, revision: 1, textHash: hash(raw) }
        attempt += 1
        return { outcome: result, run: view }
      }
      if (channel === 'generation:compose-visible') {
        const ids = args[1] as string[]
        expect(ids).not.toContain('片1')
        composed = ids.reduce((text, id) => composeDraftVisibleContinuation(text, fragments[Number(id.slice(1))]), '')
        return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, text: composed, textHash: hash(composed), artifactIds: ids, sources: [] }
      }
      if (channel === 'generation:commit-draft') return { success: true, id: 21, version: 1, content: composed, contentHash: hash(composed) }
      return original(channel, ...args)
    })
    const result = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
    expect(result).not.toContain('灯')
    expect(purposes).toEqual(['chapter-draft', 'chapter-draft-continuation', 'chapter-draft-no-progress-recovery'])
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:compose-visible')).toHaveLength(2)
    expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:begin')).toHaveLength(1)
  })

  it('persists visible prose from an interrupted stream before returning the error', async () => {
    const runtime = fakeRuntime((_attempt, _task, options) => {
      options?.onChunk?.('<think>private reasoning</think>林岚推开驾驶室的门。')
      throw Object.assign(new Error('connection reset'), { code: 'PROVIDER_REQUEST_FAILED' })
    })
    const { invoke, context, callbacks, command } = setup({ runtime, wordsTarget: 500 })

    await expect(command.execute({
      step: { id: 'draft-step' },
      context,
      callbacks,
    })).rejects.toThrow('connection reset')

    expect(invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({
        runId: context.runId,
        stepId: 'draft-step',
        chapterNumber: 1,
        sourceDraft: null,
        visibleText: '林岚推开驾驶室的门。',
        failureCode: 'PROVIDER_REQUEST_FAILED',
      }),
      projectPath,
      context.projectSession,
    )
    expectNoDraftPersistence(invoke)
  })

  it('freezes the generation-start draft identity in a recovery candidate', async () => {
    const runtime = fakeRuntime((_attempt, _task, options) => {
      options?.onChunk?.('已有草稿之上的候选正文。')
      throw new Error('connection reset')
    })
    const { invoke, context, callbacks, command } = setup({
      runtime,
      sourceDraft: { id: 42, version: 3 },
    })

    await expect(command.execute({ step: { id: 'draft-step' }, context, callbacks }))
      .rejects.toThrow('connection reset')

    expect(invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({ sourceDraft: { id: 42, version: 3 } }),
      projectPath,
      context.projectSession,
    )
  })

  it('persists received prose when cancellation wins the generation race', async () => {
    const activeContext: { value?: WorkflowContext } = {}
    const runtime = fakeRuntime((_attempt, _task, options) => {
      options?.onChunk?.('取消前已经收到的正文。')
      if (activeContext.value) activeContext.value.cancelled = true
      throw Object.assign(new Error('aborted'), { code: 'CANCELLED' })
    })
    const prepared = setup({ runtime, wordsTarget: 500 })
    activeContext.value = prepared.context

    await expect(prepared.command.execute({
      step: { id: 'draft-step' },
      context: prepared.context,
      callbacks: prepared.callbacks,
    })).rejects.toThrow('工作流已取消')

    expect(prepared.invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({
        visibleText: '取消前已经收到的正文。',
        failureCode: 'CANCELLED',
      }),
      projectPath,
      prepared.context.projectSession,
    )
  })

  it('取消请求之后存储层写入失败：原错误带着原错误码抛出，不改写成取消，恢复稿记原错误码', async () => {
    const activeContext: { value?: WorkflowContext } = {}
    const storageFailure = Object.assign(new Error('生成记录写入失败：磁盘空间不足'), { code: 'GENERATION_STORAGE_FAILED' })
    const runtime = fakeRuntime((_attempt, _task, options) => {
      options?.onChunk?.('取消前已经收到的正文。')
      if (activeContext.value) activeContext.value.cancelled = true
      throw storageFailure
    })
    const prepared = setup({ runtime, wordsTarget: 500 })
    activeContext.value = prepared.context

    const failure = await prepared.command.execute({ step: { id: 'draft-step' }, context: prepared.context, callbacks: prepared.callbacks })
      .then(() => new Error('generation did not fail'), (error: unknown) => error)

    expect(failure).toBe(storageFailure)
    expect(prepared.invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({ visibleText: '取消前已经收到的正文。', failureCode: 'GENERATION_STORAGE_FAILED' }),
      projectPath,
      prepared.context.projectSession,
    )
  })

  it('persists a quality-short candidate and never promotes it to drafts', async () => {
    const runtime = fakeRuntime(() => outcome('正文太短。', 'stop'))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsTarget: 500 })

    await expect(command.execute({ step: { id: 'draft-step' }, context, callbacks }))
      .rejects.toThrow(/明显未达到章节目标/u)

    expect(invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({ visibleText: expect.stringContaining('正文太短。') }),
      projectPath,
      context.projectSession,
    )
    expectNoDraftPersistence(invoke)
  })

  it('keeps the in-memory text and reports when candidate persistence fails', async () => {
    const runtime = fakeRuntime(() => outcome('正文太短。', 'stop'))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsTarget: 500 })
    const baseInvoke = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:recovery-candidate-record') {
        return { success: false, failure: { code: 'RECOVERY_CANDIDATE_WRITE_FAILED', note: { key: 'error.recoveryCandidateWriteFailed' } } }
      }
      return baseInvoke(channel, ...args)
    })

    await expect(command.execute({ step: { id: 'draft-step' }, context, callbacks }))
      .rejects.toThrow(/恢复候选保存失败.*原来的内容没有改动。恢复稿没能写进作品/u)
    expect(callbacks.replaceText).toHaveBeenLastCalledWith(expect.stringContaining('正文太短。'))
  })

  it.each([
    ['zh-CN', '恢复稿没有可见正文，没有保存。请写入正文后再保存。'],
    ['en-US', 'The recovered draft has no visible text, so it was not saved. Add text, then save.'],
  ] as const)('explains a registered code thrown while saving the recovery candidate in %s (#484)', async (uiLocale, expected) => {
    const runtime = fakeRuntime(() => outcome('正文太短。', 'stop'))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsTarget: 500, uiLocale })
    const baseInvoke = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:recovery-candidate-record') {
        throw new Error("Error invoking remote method 'db:recovery-candidate-record': Error: RECOVERY_CANDIDATE_TEXT_EMPTY")
      }
      return baseInvoke(channel, ...args)
    })

    const failure = await command.execute({ step: { id: 'draft-step' }, context, callbacks })
      .then(() => new Error('generation did not fail'), (error: Error) => error)

    expect(failure.message).toContain(expected)
    expect(failure.message).not.toContain('RECOVERY_CANDIDATE_TEXT_EMPTY')
    const logged = vi.mocked(callbacks.log).mock.calls.map(([line]) => line).join('\n')
    expect(logged).toContain(expected)
    expect(logged).not.toContain('Error invoking remote method')
    if (uiLocale === 'en-US') expect(failure.message).not.toMatch(/\p{Script=Han}/u)
  })

  it('does not create a recovery candidate for a successful generation', async () => {
    const runtime = fakeOutcomes(outcome('正'.repeat(450), 'stop'))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsTarget: 500 })

    await command.execute({ step: { id: 'draft-step' }, context, callbacks })

    expect(invoke.mock.calls.some(([channel]) => channel === 'db:recovery-candidate-record')).toBe(false)
  })

  it('uses the frozen English UI locale for draft start and save logs', async () => {
    const runtime = fakeRuntime(() => outcome('Draft prose. '.repeat(250), 'stop'))
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'zh-CN',
      uiLocale: 'en-US',
      wordsTarget: 500,
    })

    await command.execute({ step: {}, context, callbacks })

    const visibleLogs = vi.mocked(callbacks.log).mock.calls.flat().join('\n')
    expect(visibleLogs).toContain('Building chapter context')
    expect(visibleLogs).toContain('Calling AI to generate the chapter draft')
    expect(visibleLogs).toContain('Draft saved automatically as version v1')
    expect(visibleLogs).not.toMatch(/拼装章节上下文|调用 AI 生成章节草稿|草稿已自动入库/u)
  })

  it.each([
    { uiLocale: 'zh-CN', writingLanguage: 'zh-CN', expected: '你是一位经验丰富的小说作者', unexpected: 'You are an experienced fiction writer' },
    { uiLocale: 'en-US', writingLanguage: 'zh-CN', expected: '你是一位经验丰富的小说作者', unexpected: 'You are an experienced fiction writer' },
    { uiLocale: 'zh-CN', writingLanguage: 'en-US', expected: 'You are an experienced fiction writer', unexpected: '你是一位经验丰富的小说作者' },
    { uiLocale: 'en-US', writingLanguage: 'en-US', expected: 'You are an experienced fiction writer', unexpected: '你是一位经验丰富的小说作者' },
  ] as const)(
    'sends $writingLanguage built-in instructions through the provider request in a $uiLocale interface',
    async ({ uiLocale, writingLanguage, expected, unexpected }) => {
      useLocaleStore.setState({ locale: uiLocale })
      let observedTask: GenerationTask | undefined
      const runtime = fakeRuntime((_attempt, task) => {
        observedTask = task
        return outcome('English draft prose. '.repeat(166), 'stop')
      })
      const authorGuidance = 'Keep the author\'s café sign “夜航 Café” exactly as written.'
      const { context, callbacks, command } = setup({
        runtime,
        writingLanguage,
        wordsTarget: 500,
        userGuidance: authorGuidance,
      })

      await command.execute({ step: {}, context, callbacks })

      const messages = observedTask?.messages ?? []
      const system = messages.find(message => message.role === 'system')?.content ?? ''
      const user = messages.find(message => message.role === 'user')?.content ?? ''
      expect(system).toContain(expected)
      expect(system).not.toContain(unexpected)
      expect(user).toContain(authorGuidance)
    },
  )

  it.each([
    { target: 900, aimLow: 765, lowerBound: 630, upperBound: 1170 },
    { target: 1400, aimLow: 1190, lowerBound: 979, upperBound: 1820 },
  ])('sends the dynamic $target-unit length contract with a tighter aim and a reference maximum in the final provider request', async ({
    target,
    aimLow,
    lowerBound,
    upperBound,
  }) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(target), 'stop')
    })
    const requiredEvent = '作者指定的必需事件必须完整发生'
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'zh-CN',
      wordsTarget: target,
      keyEvents: requiredEvent,
    })

    await command.execute({ step: {}, context, callbacks })

    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(user).toContain('【本章篇幅合同】')
    expect(user).toContain(`【本章篇幅合同】\n目标 ${target} 字（按汉字计，不含标点）；请写到约 ${aimLow}–${target} 字。${upperBound} 字是参考上限，超出时只提示并保留完整正文；少于 ${lowerBound} 字会被退回。`)
    expect(user).toContain('篇幅紧张时，压缩描写与过渡、减少场景数量，而不是删掉必需事件')
    expect(user).not.toContain('可接受范围')
    expect(user).toContain(requiredEvent)
    expect(runtime.complete).toHaveBeenCalledOnce()
  })

  it('orders sourced history before the current author task and length contract in the final provider request', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(900), 'stop')
    })
    const historyMarker = '上一章唯一历史哨兵'
    const authorTask = '当前章唯一作者任务哨兵'
    const futurePlan = '后续章唯一作者计划哨兵'
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 900,
      keyEvents: authorTask,
      blueprints: [{ chapterNumber: 3, title: '第三章', keyEvents: futurePlan }],
      previousFinalizedContent: `${historyMarker}。`.repeat(100),
    })

    await command.execute({ step: {}, context, callbacks })

    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    const historyIndex = user.indexOf(historyMarker)
    const authorTaskIndex = user.indexOf(authorTask)
    const lengthContractIndex = user.indexOf('【本章篇幅合同】')
    expect(historyIndex).toBeGreaterThanOrEqual(0)
    expect(authorTaskIndex).toBeGreaterThan(historyIndex)
    expect(lengthContractIndex).toBeGreaterThan(authorTaskIndex)
    expect(user).toContain('【后续计划边界（只约束当前章，不是当前章任务）】')
    expect(user).toContain(futurePlan)
    expect(user).toContain('目标 900 字（按汉字计，不含标点）；请写到约 765–900 字。1170 字是参考上限')
    expect(runtime.complete).toHaveBeenCalledOnce()
  })

  it('sends the English length contract with word counting, a tighter aim, and a reference maximum', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('word '.repeat(900), 'stop')
    })
    const { context, callbacks, command } = setup({ runtime, writingLanguage: 'en-US', wordsTarget: 900 })

    await command.execute({ step: {}, context, callbacks })

    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(user).toContain('[Chapter length contract]\nTarget: 900 words (counted as words, excluding punctuation); aim for about 765-900 words. 1170 words is a reference maximum; longer complete drafts are kept with a notice. Drafts under 630 words are rejected.')
    expect(user).toContain('compress description and transitions and use fewer scenes rather than dropping required events')
    expect(user).not.toContain('acceptable range')
  })

  it.each([
    {
      writingLanguage: 'zh-CN' as const,
      heading: '【本章执行合同】',
      labels: ['必需事件', '章节钩子', '作者本章指导'],
      semanticChecks: ['按作者原文含义遵循', '正文动作或结果落实', '叙述约束', '不要仅为证明遵守而新增或反复确认', '按原文揭示时点', '作者明确要求的回顾、回忆、动作、揭示或反复仍按原文执行'],
    },
    {
      writingLanguage: 'en-US' as const,
      heading: '[Current-chapter execution contract]',
      labels: ['Required events', 'Chapter hook', 'Author guidance for this chapter'],
      semanticChecks: ['Follow the author text according to its meaning', 'manuscript action or outcome', 'narrative constraints', 'do not add or repeatedly confirm', 'reveal timing specified by the author', 'explicitly requested recollections, flashbacks, actions, reveals, or repetition'],
    },
  ].flatMap(language => [1, 2].map(chapterNumber => ({ ...language, chapterNumber }))))('places one $writingLanguage chapter $chapterNumber execution contract before the length contract', async ({
    writingLanguage,
    heading,
    labels,
    semanticChecks,
    chapterNumber,
  }) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(900), 'stop')
    })
    const keyEvents = '顾弦把潮印实际交给陆霁。潮印此后由陆霁保管。'
    const suspenseHook = '本章只听到记录机倒带声；第二章才揭示来源。'
    const userGuidance = '四拍灯码暂时只有陆霁知道；不要让她重复解释；用克制语气叙述。'
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage,
      chapterNumber,
      wordsTarget: 900,
      keyEvents,
      suspenseHook,
      userGuidance,
      previousFinalizedContent: chapterNumber === 2 ? '上一章正文已完成。'.repeat(100) : undefined,
    })

    await command.execute({ step: {}, context, callbacks })

    const messages = observedTask!.messages
    const system = messages[0]!.content
    const user = messages[1]!.content
    const executionCardIndex = user.indexOf(`- ${labels[0]}:`)
    const lengthContractIndex = user.indexOf(
      writingLanguage === 'en-US' ? '[Chapter length contract]' : '【本章篇幅合同】',
    )
    expect(messages.map(message => message.role)).toEqual(['system', 'user'])
    expect(system.includes(heading)).toBe(true)
    expect(system.split(heading)).toHaveLength(2)
    expect(user.includes(heading)).toBe(false)
    expect(executionCardIndex).toBeGreaterThanOrEqual(0)
    expect(lengthContractIndex).toBeGreaterThan(executionCardIndex)
    expect(user.slice(executionCardIndex, lengthContractIndex)).toContain(`- ${labels[0]}: ${keyEvents}`)
    expect(user.slice(executionCardIndex, lengthContractIndex)).toContain(`- ${labels[1]}: ${suspenseHook}`)
    expect(user.slice(executionCardIndex, lengthContractIndex)).toContain(`- ${labels[2]}: ${userGuidance}`)
    for (const instruction of semanticChecks) {
      expect(system).toContain(instruction)
      expect(user).not.toContain(instruction)
    }
    for (const authorText of [keyEvents, suspenseHook, userGuidance]) expect(system).not.toContain(authorText)
    expect(system).toContain(
      writingLanguage === 'en-US'
        ? 'Each later action must continue from the item ownership, character knowledge, and plan-completion state actually established in the prose.'
        : '后一项动作必须承接正文实际形成的物品持有、人物知情和计划完成状态。',
    )
    expect(system).toContain(
      writingLanguage === 'en-US' ? 'New actions and outcomes consistent with established facts are allowed. Ordinary events need no added cost.' : '可以写与既有事实相容的新行动和结果；普通无代价情节无需增加代价。',
    )
    if (chapterNumber === 1) {
      expect(system).not.toContain(writingLanguage === 'en-US' ? 'This chapter follows directly on the previous chapter' : '本章紧接上一章结尾')
    }
    expect(runtime.complete).toHaveBeenCalledOnce()
  })

  it('retains all three author fields in the final task when a custom draft template omits chapter_info', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(900), 'stop')
    })
    const builtin = BUILTIN_PROMPTS.find(template => template.key === 'first_chapter_draft')!
    const keyEvents = '顾弦把潮印交给陆霁。'
    const suspenseHook = '来源留待下一章揭示。'
    const userGuidance = '保持克制，潮印由陆霁保管。'
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 900,
      keyEvents,
      suspenseHook,
      userGuidance,
      customDraftTemplate: {
        ...builtin,
        writingLanguage: 'zh-CN',
        content: '自定义正文任务。',
        systemSuffix: '',
        requiredContextVariables: [],
      },
    })

    await command.execute({ step: {}, context, callbacks })

    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(user).toContain('自定义正文任务。')
    expect(user).toContain(`- 必需事件: ${keyEvents}`)
    expect(user).toContain(`- 章节钩子: ${suspenseHook}`)
    expect(user).toContain(`- 作者本章指导: ${userGuidance}`)
  })

  const bridgeFixture = (writingLanguage: 'zh-CN' | 'en-US', bridge?: BlueprintBridge) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(900), 'stop')
    })
    const fixture = setup({
      runtime,
      writingLanguage,
      bridge,
      chapterNumber: 2,
      wordsTarget: 900,
      characters: ['林舟', '苏晚'],
      keyEvents: '林舟在渡口找到苏晚留下的船票。',
      suspenseHook: '船票背面写着一个陌生的名字。',
      userGuidance: '保持克制的语气。',
      blueprints: [{ chapterNumber: 3, title: '第三章', keyEvents: '两人连夜南下。' }],
      previousFinalizedContent: '林舟逃出地牢，左臂受伤。'.repeat(60),
    })
    return {
      ...fixture,
      run: async () => {
        await fixture.command.execute({ step: {}, context: fixture.context, callbacks: fixture.callbacks })
        return observedTask!
      },
    }
  }
  const promptOf = (task: GenerationTask) => task.messages.map(message => `[${message.role}]\n${message.content}`).join('\n\n')

  it.each([
    ['zh-CN', undefined],
    ['en-US', undefined],
    ['zh-CN', { startState: '', endState: '  ', mustAvoid: '', povCharacter: '' }],
    ['en-US', { startState: ' ', endState: '', mustAvoid: '\n', povCharacter: '' }],
  ] as const)('sends the %s final prompt unchanged when the chapter bridge fields are empty (%o)', async (writingLanguage, bridge) => {
    const task = await bridgeFixture(writingLanguage, bridge).run()
    await expect(promptOf(task)).toMatchFileSnapshot(`./__snapshots__/draft-prompt-empty-bridge.${writingLanguage}.txt`)
  })

  it.each([
    ['zh-CN', ['- 本章起点（正文从这个局面接着写）: 林舟刚逃出地牢', '- 本章终点（正文写到这里收住，不越过）: 两人在渡口会合',
      '- 本章不要写（正文不得出现）: 不要揭示苏晚的身份', '- 视角人物（本章以此人物的视角叙述）: 苏晚']],
    ['en-US', ['- Chapter start (open the prose from this situation): 林舟刚逃出地牢', '- Chapter end (stop the prose here; do not go past it): 两人在渡口会合',
      '- Keep out of this chapter (must not appear in the prose): 不要揭示苏晚的身份', '- Point-of-view character (narrate this chapter from this character’s viewpoint): 苏晚']],
  ] as const)('puts each filled bridge field into the %s chapter blueprint and the execution card', async (writingLanguage, lines) => {
    const bridge = { startState: '林舟刚逃出地牢', endState: '两人在渡口会合', mustAvoid: '不要揭示苏晚的身份', povCharacter: '苏晚' }
    const task = await bridgeFixture(writingLanguage, bridge).run()
    const user = task.messages.find(message => message.role === 'user')!.content

    for (const line of lines) expect(user).toContain(line)
    expect(user).toContain('"startState": "林舟刚逃出地牢"')
  })

  it.each([
    ['zh-CN', { startState: '林舟刚逃出地牢，左臂受伤，身上只剩一把短刀', endState: '林舟与苏晚在渡口会合，决定连夜南下', mustAvoid: '不要揭示苏晚的真实身份；反派本章不露面', povCharacter: '林舟' }],
    ['en-US', { startState: 'Lin Zhou has just escaped the dungeon with a wounded arm', endState: 'Lin Zhou and Su Wan meet at the ferry and decide to head south', mustAvoid: 'Do not reveal Su Wan’s true identity', povCharacter: '苏晚' }],
  ] as const)('exports the %s final prompt with every bridge field filled', async (writingLanguage, bridge) => {
    const task = await bridgeFixture(writingLanguage, bridge).run()
    await expect(promptOf(task)).toMatchFileSnapshot(`./__snapshots__/draft-prompt-filled-bridge.${writingLanguage}.txt`)
  })

  it('adds only the filled bridge field', async () => {
    const task = await bridgeFixture('zh-CN', { mustAvoid: '反派不露面' }).run()
    const user = task.messages.find(message => message.role === 'user')!.content
    expect(user).toContain('- 本章不要写（正文不得出现）: 反派不露面')
    expect(user).not.toContain('本章起点')
    expect(user).not.toContain('本章终点')
    expect(user).not.toContain('视角人物（')
  })

  it('omits the execution card when all three author fields are empty', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('正'.repeat(900), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'zh-CN',
      wordsTarget: 900,
      keyEvents: '',
      suspenseHook: '  ',
      userGuidance: '',
    })

    await command.execute({ step: {}, context, callbacks })

    const user = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(user).not.toContain('【本章执行卡（作者原文重列）】')
    expect(observedTask?.messages[0]!.content.includes('【本章执行合同】')).toBe(true)
    expect(user).not.toContain('【本章执行合同】')
    expect(user).toContain('【本章篇幅合同】')
    expect(runtime.complete).toHaveBeenCalledOnce()
  })

  it('sends English continuation-stage instructions for an English project', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('Continuation prose. '.repeat(250), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: 'The previous chapter is finalized.',
    })

    await command.execute({ step: {}, context, callbacks })

    const requestText = observedTask?.messages.map(message => message.content).join('\n') ?? ''
    expect(requestText).toContain('You are serializing the latest chapter.')
    expect(requestText).not.toContain('你正在连载写作最新章节')
  })

  it('freezes one lease and one budget across initial and continuation attempts after model/config changes', async () => {
    let call = 0
    const capabilityEvidence = leaseReceipt().capabilityEvidence
    const completeWithLease = vi.fn<CompletionPort['complete']>(async () => {
      if (completeWithLease.mock.calls.length === 1) return { content: '本章短细纲。', finishReason: 'stop' }
      call += 1
      if (call === 1) {
        useLLMStore.setState({ defaultModelId: 'model-b' })
        capabilityEvidence.maxOutputTokens = 1
        return { content: '初'.repeat(3500), finishReason: 'length' }
      }
      return { content: `${'续'.repeat(700)}。`, finishReason: 'stop' }
    })
    useLLMStore.setState({ defaultModelId: 'model-a' })
    const fake = fakeRuntimeDependencies(completeWithLease, capabilityEvidence)
    const createRuntime = vi.fn<GenerateDraftCommandDependencies['createRuntime']>(options => fake.createRuntime(options))
    const runtime = { createRuntime, complete: vi.fn(), execute: vi.fn(), close: vi.fn() }
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')

    expect(completeWithLease).toHaveBeenCalledTimes(3)
    const leaseIds = completeWithLease.mock.calls.map(([request]) => request.modelExecutionLeaseId)
    expect(fakeLeaseModelId(leaseIds[0])).toBe('model-a')
    expect(leaseIds).toEqual([leaseIds[0], leaseIds[0], leaseIds[0]])
    expect(completeWithLease.mock.calls.map(([request]) => request.plan.maxOutputTokens)).toEqual([
      8192,
      8192,
      8192,
    ])
    expect(createRuntime).toHaveBeenCalledWith({ budget: DRAFT_GENERATION_BUDGET }, expect.objectContaining({
      context, callbacks: expect.objectContaining({ replaceText: expect.any(Function) }), selection: expect.objectContaining({ operation: 'chapter-draft', output: 'visible-text' }),
    }))
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('续') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('uses the model frozen by the workflow context instead of reselecting the default model', async () => {
    const runtime = fakeOutcomes(outcome('正文。'.repeat(250), 'stop'))
    const { context, callbacks, command } = setup({ runtime, wordsTarget: 500 })
    ;(context as WorkflowContext & { generationModelId?: string }).generationModelId = 'grok-selected-model'

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('正文')

    expect(runtime.createRuntime).toHaveBeenCalledWith({
      budget: DRAFT_GENERATION_BUDGET,
      modelId: 'grok-selected-model',
    }, expect.objectContaining({
      context, callbacks: expect.objectContaining({ replaceText: expect.any(Function) }), selection: expect.objectContaining({ operation: 'chapter-draft', output: 'visible-text' }),
    }))
  })

  it('injects verbatim finalized excerpts without promoting mixed fact indexes to manuscript truth', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const previousFinalizedContent = [
      '林岚拖着受伤的脚踝走进仓库。',
      '林岚把红色钥匙收进口袋。',
      '守门人要求她交出钥匙，她明确拒绝。',
      '上一章定稿结尾哨兵。',
    ].join('\n\n')
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      characters: ['林岚'],
      wordsTarget: 500,
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '作者第一章',
        chapterNotes: 'OLD_DERIVED_SUMMARY_MUST_NOT_REACH_PROVIDER',
        facts: [{
          category: 'character-state',
          entities: ['林岚'],
          statement: '林岚脚踝韧带受损，始终持有红色钥匙。',
          sourceChapter: 1,
          evidence: '林岚把红色钥匙收进口袋。',
        }],
      }],
      previousFinalizedContent,
      knowledgeResults: [
        { text: '林岚把红色钥匙收进口袋。', score: 0.95, fileName: '重复定稿块' },
        { text: '项目知识哨兵', score: 0.9, fileName: '世界观' },
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).not.toContain('OLD_DERIVED_SUMMARY_MUST_NOT_REACH_PROVIDER')
    expect(prompt).not.toContain('林岚脚踝韧带受损，始终持有红色钥匙。')
    expect(prompt).not.toContain('[character-state]')
    expect(prompt).toContain('【定稿原文 · 第1章 · draft 41】')
    expect(prompt).toContain('林岚把红色钥匙收进口袋。')
    expect(prompt).toContain('索引、摘要和 currentState 都不是作者事实')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('定稿连续性原文（1 条候选）'))
    expect(prompt).toContain('上一章定稿结尾哨兵。')
    expect(prompt).not.toContain('批内候选稿结尾')
    expect(prompt).not.toContain('重复定稿块')
    expect(prompt.split('林岚把红色钥匙收进口袋。')).toHaveLength(2)
    expect(prompt).toContain('项目知识哨兵')
    expect(invoke).toHaveBeenCalledWith(
      'kb:search-writing-context',
      expect.any(String),
      5,
      projectPath,
      expect.anything(),
    )
  })

  it('sends the sanitized material decision of this exact admission into the frozen run', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const previousFinalizedContent = ['作者第一章正文。', '林岚把红色钥匙收进口袋。', '上一章定稿结尾哨兵。'].join('\n\n')
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      characters: ['林岚'],
      wordsTarget: 500,
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '作者第一章',
        chapterNotes: '',
        facts: [{
          category: 'character-state',
          entities: ['林岚'],
          statement: '林岚持有红色钥匙。',
          sourceChapter: 1,
          evidence: '林岚把红色钥匙收进口袋。',
        }],
      }],
      previousFinalizedContent,
    })

    await command.execute({ step: {}, context, callbacks })

    const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
    expect(decision).toMatchObject({ version: 1, verdict: 'admitted', coverage: { required: 2, included: 2, complete: true } })
    expect(decision?.included.map(item => item.sourceId)).toContain('author:required')
    expect(decision?.included.map(item => item.sourceId)).toContain('finalized:41')
    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(decision?.promptHash).toBe(createHash('sha256').update(stripDraftShortOutlineBlock(prompt, '目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。')!).digest('hex'))
    expect(prompt).toContain('【定稿原文 · 第1章 · draft 41】')
    expect(prompt).toContain('上一章定稿结尾哨兵。')
    const serialized = JSON.stringify(decision)
    expect(serialized).not.toContain('上一章定稿结尾哨兵。')
    expect(serialized).not.toContain('作者第一章正文。')
    expect(serialized).toMatch(/^[\x20-\x7e]+$/)
  })

  it('captures final provider requests without legacy characters_arch, currentState, or chapter summaries', async () => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(400)}。`, 'stop', 2),
    )
    const authorTask = '本章必须查明伤口原因，但不得交出钥匙。'
    const original = [
      '林岚扶住墙，左腿仍在发抖。',
      '她说伤口不是坠落造成的，而是昨夜被铁钩划开。',
      '周砚索要钥匙，她回答：“我不会交给你。”',
      '门外的脚步声突然停住。',
    ].join('\n\n')
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      characters: ['林岚'],
      keyEvents: authorTask,
      charactersArch: 'LEGACY_CHARACTERS_ARCH_SENTINEL',
      characterCards: [{
        name: '林岚',
        role: 'protagonist',
        personality: 'AUTHOR_PROFILE_SENTINEL',
        relationships: [{ target: '周砚', relation: '父子' }],
        legacyRelationshipNotes: '旧纸档记载两人曾是师徒',
        currentState: {
          location: '作者指定的码头',
          recentEvents: 'OLD_CURRENT_STATE_SENTINEL',
          provenance: {
            location: { kind: 'author', chapterNumber: 1 },
            recentEvents: { kind: 'legacy' },
          },
        },
      }],
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '伤口',
        chapterNotes: 'OLD_CHAPTER_SUMMARY_SENTINEL',
        facts: [{
          category: 'character-state',
          entities: ['林岚'],
          statement: 'DERIVED_STATEMENT_SENTINEL',
          sourceChapter: 1,
          evidence: '伤口不是坠落造成的',
        }],
      }],
      previousFinalizedContent: original,
    })

    await command.execute({ step: {}, context, callbacks })

    const providerPrompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.find(message => message.role === 'user')?.content ?? ''
    ))
    expect(providerPrompts).toHaveLength(2)
    for (const prompt of providerPrompts) {
      expect(prompt).toContain(authorTask)
      expect(prompt).toContain('AUTHOR_PROFILE_SENTINEL')
      expect(prompt).toContain('location@chapter1: 作者指定的码头')
      expect(prompt).toContain('relationship: 周砚 (父子)')
      expect(prompt).toContain('relationship（legacy 来源未知）: 旧纸档记载两人曾是师徒')
      expect(prompt).toContain('林岚扶住墙')
      expect(prompt).toContain('我不会交给你')
      expect(prompt).not.toContain('LEGACY_CHARACTERS_ARCH_SENTINEL')
      expect(prompt).not.toContain('OLD_CURRENT_STATE_SENTINEL')
      expect(prompt).not.toContain('OLD_CHAPTER_SUMMARY_SENTINEL')
      expect(prompt).not.toContain('DERIVED_STATEMENT_SENTINEL')
    }
  })

  it('rebuilds a stale locator from immutable finalized prose without injecting its statement', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 3,
      characters: ['林岚'],
      wordsTarget: 500,
      previousFinalizedContent: '第二章定稿原文。',
      continuity: [{
        draftId: 51,
        currentFinalizedDraftId: 52,
        chapterNumber: 1,
        chapterTitle: '旧伤',
        chapterNotes: 'STALE_SUMMARY_SENTINEL',
        sourceStatus: 'stale',
        facts: [{
          category: 'character-state',
          entities: ['林岚'],
          statement: 'STALE_STATEMENT_SENTINEL',
          sourceChapter: 1,
          evidence: '铁钩划开了她的左腿',
        }],
      }],
      continuitySourceContents: {
        51: '旧摘要绑定正文，不应读取。',
        52: '新权威正文：林岚扶墙停下。\n\n铁钩划开了她的左腿。\n\n她拒绝把钥匙交给周砚。',
      },
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('【定稿原文 · 第1章 · draft 52】')
    expect(prompt).not.toContain('定位索引')
    expect(prompt).not.toMatch(/draft 52[^\n]*stale/)
    expect(prompt).toContain('新权威正文：林岚扶墙停下')
    expect(prompt).toContain('林岚扶墙停下')
    expect(prompt).toContain('她拒绝把钥匙交给周砚')
    expect(prompt).not.toContain('STALE_SUMMARY_SENTINEL')
    expect(prompt).not.toContain('STALE_STATEMENT_SENTINEL')
    expect(prompt).not.toContain('旧摘要绑定正文，不应读取')
  })

  it('keeps a distant invalid source optional when the previous legacy source is readable', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 3,
      wordsTarget: 500,
      characters: ['林岚'],
      previousFinalizedContent: '第二章可读的 legacy 定稿原文。',
      invalidContinuitySourceIds: [51],
      continuity: [{
        draftId: 51,
        chapterNumber: 1,
        chapterTitle: '损坏收据',
        chapterNotes: '',
        facts: [{
          category: 'character-state',
          entities: ['林岚'],
          statement: 'UNVERIFIED_STATEMENT_SENTINEL',
          sourceChapter: 1,
          evidence: 'UNVERIFIED_BODY_SENTINEL',
        }],
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).not.toContain('UNVERIFIED_BODY_SENTINEL')
    expect(prompt).not.toContain('UNVERIFIED_STATEMENT_SENTINEL')
    expect(prompt).toContain('第二章可读的 legacy 定稿原文。')
    expect(prompt).toContain('finalized#1:source-invalid')
    expect(invoke).not.toHaveBeenCalledWith('db:draft-get-full', 51, projectPath, expect.anything())
  })

  it.each([
    ['without a continuity projection', false],
    ['with an empty continuity fact index', true],
  ])('stops before the provider when the previous finalized source is invalid %s', async (_label, withProjection) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const unverifiedBody = 'UNVERIFIED_PREVIOUS_FINALIZED_BODY_SENTINEL'
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      invalidContinuitySourceIds: [77],
      previousFinalizedContent: unverifiedBody,
      continuity: withProjection
        ? [{
            draftId: 77,
            chapterNumber: 1,
            chapterTitle: '损坏收据',
            chapterNotes: '',
            facts: [],
          }]
        : [],
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow(/无法固定第 1 章的必需定稿来源/u)

    expect(observedTask).toBeUndefined()
    expect(runtime.complete).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalledWith('db:draft-create', expect.anything(), expect.anything(), expect.anything())
    expect(invoke).toHaveBeenCalledWith('db:continuity-read-source', 77, projectPath, expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('db:draft-get-full', 77, projectPath, expect.anything())
  })

  it('stops before the provider when the required previous finalized source is missing', async () => {
    const runtime = fakeOutcomes(outcome('不应生成。'.repeat(125), 'stop'))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow(/无法固定第 1 章的必需定稿来源/u)

    expect(runtime.complete).not.toHaveBeenCalled()
    expect(invoke).not.toHaveBeenCalledWith('db:draft-create', expect.anything(), expect.anything(), expect.anything())
  })

  it('recovers the previous canonical source when a derived projection points at an invalid receipt', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const canonicalBody = '当前第 1 章定稿原文哨兵。'
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      invalidContinuitySourceIds: [51],
      previousFinalizedContent: canonicalBody,
      continuitySourceContents: { 77: canonicalBody },
      continuity: [{
        draftId: 51,
        chapterNumber: 1,
        chapterTitle: '损坏派生定位',
        chapterNotes: '',
        facts: [{
          category: 'plot',
          entities: [],
          statement: '损坏派生事实',
          sourceChapter: 1,
          evidence: '损坏派生引文',
        }],
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain(canonicalBody)
    expect(prompt).not.toContain('损坏派生引文')
    expect(invoke).toHaveBeenCalledWith('db:continuity-read-source', 51, projectPath, expect.anything())
    expect(invoke).toHaveBeenCalledWith('db:continuity-read-source', 77, projectPath, expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('db:draft-get-full', 51, projectPath, expect.anything())
  })

  it('marks an injected batch draft ending as unconfirmed continuity context', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      selectedCandidateDrafts: [{
        chapterNumber: 1,
        draftId: 31,
        version: 3,
        content: '批内上一章候选稿结尾哨兵。',
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('未定稿候选 · 第1章 · draft 31 · v3')
    expect(prompt).toContain('候选正文尚未确认，不得冒充定稿')
    expect(prompt).toContain('批内上一章候选稿结尾哨兵。')
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({
        sourceDependencies: [{
          draftId: 31,
          contentHash: createHash('sha256').update('批内上一章候选稿结尾哨兵。', 'utf8').digest('hex'),
        }],
      }),
      projectPath,
      expect.anything(),
    )
    expect(invoke).toHaveBeenCalledWith('db:draft-get-finalized', 1, projectPath, expect.anything())
  })

  it('persists only the admitted candidate dependency chain', async () => {
    const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
    const chapterOne = '林岚把钥匙藏进钟楼。'
    const chapterTwo = '周砚抵达码头，林岚仍未交出钥匙。'
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 3,
      wordsTarget: 500,
      selectedCandidateDrafts: [
        { chapterNumber: 2, draftId: 32, version: 4, content: chapterTwo, required: true },
        { chapterNumber: 1, draftId: 31, version: 2, content: chapterOne },
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({
        sourceDependencies: [
          {
            draftId: 32,
            contentHash: createHash('sha256').update(chapterTwo, 'utf8').digest('hex'),
          },
        ],
      }),
      projectPath,
      expect.anything(),
    )
  })

  it.each([
    { writingLanguage: 'zh-CN', source: 'finalized' },
    { writingLanguage: 'en-US', source: 'finalized' },
    { writingLanguage: 'zh-CN', source: 'candidate' },
    { writingLanguage: 'en-US', source: 'candidate' },
  ] as const)('sends the full $writingLanguage $source predecessor in drafting and continuation', async ({ writingLanguage, source }) => {
    const previous = [
      'The wooden door opens only from inside. 木门只能从里面打开。',
      'Earlier prose. 先前正文。'.repeat(200),
      'Lin still holds the brass key. 铜钥匙仍由林岚保管。',
      'Later prose. 后续正文。'.repeat(200),
      'She stops at the end of the corridor. 她停在走廊尽头。',
    ].join('\n\n')
    const runtime = fakeOutcomes(outcome('初'.repeat(2000), 'stop', 1), outcome(`${'续'.repeat(1700)}。`, 'stop', 2))
    const { invoke, context, callbacks, command } = setup({
      runtime, writingLanguage, chapterNumber: 2,
      ...(source === 'finalized'
        ? { previousFinalizedContent: previous, continuitySourceContents: { 77: previous } }
        : { selectedCandidateDrafts: [{ chapterNumber: 1, draftId: 31, version: 3, content: previous, required: true }] }),
    })

    await command.execute({ step: {}, context, callbacks })

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-continuation'])
    for (const [task] of runtime.complete.mock.calls) expect(task.messages[1]!.content).toContain(previous)
    expect(runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision?.included).toContainEqual(
      expect.objectContaining({ sourceId: source === 'finalized' ? 'finalized:77' : 'candidate:31', required: true }),
    )
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({
      sourceDependencies: expect.arrayContaining([expect.objectContaining({
        draftId: source === 'finalized' ? 77 : 31,
        contentHash: createHash('sha256').update(previous, 'utf8').digest('hex'),
      })]),
    }), projectPath, expect.anything())
  })

  it('binds the final provider request to only the finalized prose that reached that request', async () => {
    const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
    const overBudget = `林岚把钥匙藏进钟楼。${'过长段落'.repeat(9_000)}`
    const included = '周砚守住码头，林岚折返仓库。'
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 3,
      wordsTarget: 500,
      characters: ['林岚'],
      continuity: [
        {
          draftId: 41,
          chapterNumber: 1,
          chapterTitle: '钟楼',
          chapterNotes: '',
          facts: [{
            category: 'plot',
            entities: ['林岚'],
            statement: '钥匙在钟楼。',
            sourceChapter: 1,
            evidence: '林岚把钥匙藏进钟楼。',
          }],
        },
        {
          draftId: 42,
          chapterNumber: 2,
          chapterTitle: '码头',
          chapterNotes: '',
          facts: [{
            category: 'plot',
            entities: ['林岚'],
            statement: '码头被守住。',
            sourceChapter: 2,
            evidence: included,
          }],
        },
      ],
      continuitySourceContents: { 41: overBudget, 42: included },
      selectedCandidateDrafts: [{
        chapterNumber: 2,
        draftId: 42,
        version: 1,
        content: included,
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const request = runtime.complete.mock.calls[0]?.[0]
    const prompt = request?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain(included)
    expect(prompt).not.toContain(overBudget)
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({
        sourceDependencies: [{
          kind: 'finalized',
          draftId: 42,
          chapterNumber: 2,
          finalizationId: 'finalization-42',
          contentHash: createHash('sha256').update(included, 'utf8').digest('hex'),
        }],
      }),
      projectPath,
      expect.anything(),
    )
  })

  it.each([1, 2])('dispatches all five long future plans and global facts above the optional target for chapter %i', async chapterNumber => {
    const blueprints = Array.from({ length: 5 }, (_, index) => ({
      chapterNumber: chapterNumber + index + 1,
      title: `后续计划${index + 1}`,
      keyEvents: '后续事件说明。'.repeat(1_040) + `TAIL_TIMING_${index}_只能在第${chapterNumber + index + 1}章交出钥匙。`,
    }))
    const worldSetting = 'GLOBAL_FACT_铜钥匙只有一把。'
    const previousFinalizedContent = '上一章仍在港口。'.repeat(100) + 'PREVIOUS_TAIL_钥匙仍由林舟保管。'
    const runtime = fakeRuntime(() => outcome('港口发生新的行动。'.repeat(60), 'stop'))
    const { context, callbacks, command } = setup({
      runtime, chapterNumber, wordsTarget: 500, blueprints, worldSetting,
      ...(chapterNumber === 2 ? { previousFinalizedContent } : {}),
      knowledgeResults: [{ text: 'OPTIONAL_REFERENCE_港口背景。', score: 0.9, fileName: 'port.txt' }],
    })

    await command.execute({ step: {}, context, callbacks })

    const materialInput = vi.mocked(assembleChapterMaterials).mock.calls.at(-1)?.[0]
    expect(new TextEncoder().encode(materialInput?.futurePlans).length).toBeGreaterThan(24_000)
    expect(runtime.complete).toHaveBeenCalledTimes(1)
    const prompt = runtime.complete.mock.calls[0]?.[0].messages.find(message => message.role === 'user')?.content ?? ''
    for (const blueprint of blueprints) expect(prompt).toContain(blueprint.keyEvents)
    expect(prompt).toContain(worldSetting)
    expect(prompt).not.toContain('OPTIONAL_REFERENCE_')
    const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
    expect(decision?.included.filter(item => !item.required)).toHaveLength(0)
    expect(decision?.omitted).toContainEqual(expect.objectContaining({ sourceId: 'reference:0', reason: 'budget', required: false }))
    if (chapterNumber === 2) {
      expect(prompt).toContain('PREVIOUS_TAIL_钥匙仍由林舟保管。')
      expect(decision?.included).toContainEqual(expect.objectContaining({ sourceId: 'finalized:77', required: true }))
    }
  })

  it('stops before the provider with a clear message when required material exceeds the receipt safety limit', async () => {
    const runtime = fakeRuntime(() => outcome('不应到达的正文。'.repeat(200), 'stop'))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      coreOutline: 'a'.repeat(MATERIAL_DECISION_MAX_INPUT_UNITS),
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('必需材料（作者资料、角色档案、后续计划、上一章正文）超出上下文容量')
    expect(runtime.complete).not.toHaveBeenCalled()
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining(
      '必需材料超出上下文容量（capacity-conflict）：author:required:budget',
    ))
    expectNoDraftPersistence(invoke)
  })

  it('admits a normal predecessor after long author facts fill more than the former draft capacity', async () => {
    const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
    const authorFact = '设'.repeat(5_400)
    const predecessor = '前章正文。'.repeat(230)
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      coreOutline: authorFact,
      selectedCandidateDrafts: [{ chapterNumber: 1, draftId: 31, version: 3, content: predecessor, required: true }],
    })

    await command.execute({ step: {}, context, callbacks })

    const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
    expect(decision?.capacity.maxInputUnits).toBe(MATERIAL_DECISION_MAX_INPUT_UNITS)
    expect(decision?.capacity.admittedUnits).toBeGreaterThan(18_000)
    expect(decision?.capacity.admittedUnits).toBeLessThan(24_000)
    expect(decision?.coverage).toEqual({ required: 2, included: 2, complete: true })
    expect(decision?.included.map(item => item.sourceId)).toEqual(expect.arrayContaining(['author:required', 'candidate:31']))
    expect(decision?.included.find(item => item.sourceId === 'candidate:31')?.revision).toBe(3)
    expect(runtime.complete).toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({
      sourceDependencies: [{ draftId: 31, contentHash: createHash('sha256').update(predecessor, 'utf8').digest('hex') }],
    }), projectPath, expect.anything())
  })

  describe('直接前驱的定稿块是必需连续性材料', () => {
    const endingSentinel = '上一章定稿结尾哨兵。'
    const evidenceLine = '林岚把红色钥匙收进口袋。'
    const previousFinalizedContent = [
      '开场交代。',
      `${evidenceLine}${'铺垫。'.repeat(300)}`,
      '中段。'.repeat(300),
      '过场。'.repeat(300),
      '过场二。'.repeat(250),
      `${'收束。'.repeat(200)}${endingSentinel}`,
    ].join('\n\n')
    const predecessorSetup = (authorFactChars: number, runtime: ReturnType<typeof fakeRuntime>) => setup({
      runtime,
      chapterNumber: 2,
      characters: ['林岚'],
      wordsTarget: 500,
      coreOutline: '设'.repeat(authorFactChars),
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '作者第一章',
        chapterNotes: '',
        facts: [{ category: 'plot', entities: ['林岚'], statement: '林岚收起钥匙。', sourceChapter: 1, evidence: evidenceLine }],
      }],
      previousFinalizedContent,
    })

    it('keeps the complete predecessor beside author facts beyond the optional material target', async () => {
      let observedTask: GenerationTask | undefined
      const runtime = fakeRuntime((_attempt, task) => {
        observedTask = task
        return outcome('新章正文。'.repeat(125), 'stop')
      })
      const { context, callbacks, command } = predecessorSetup(5_600, runtime)

      await command.execute({ step: {}, context, callbacks })

      const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
      expect(runtime.complete).toHaveBeenCalled()
      expect(prompt).toContain(previousFinalizedContent)
      const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
      const finalizedItem = decision?.included.find(item => item.sourceId === 'finalized:41')
      expect(finalizedItem).toMatchObject({ required: true })
      expect(finalizedItem?.units).toBeGreaterThan(3_500)
      expect(decision?.coverage).toEqual({ required: 2, included: 2, complete: true })
      expect(decision?.omitted).not.toContainEqual(expect.objectContaining({ sourceId: 'finalized:41', reason: 'budget' }))
    })

    it('dispatches the required ending when author material leaves too little optional room', async () => {
      const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
      const { context, callbacks, command } = predecessorSetup(7_100, runtime)

      await command.execute({ step: {}, context, callbacks })

      expect(runtime.complete).toHaveBeenCalledTimes(1)
      const prompt = runtime.complete.mock.calls[0]?.[0].messages.find(message => message.role === 'user')?.content ?? ''
      expect(prompt).toContain(endingSentinel)
      const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
      expect(decision?.capacity.admittedUnits).toBeGreaterThan(24_000)
      expect(decision?.included).toContainEqual(expect.objectContaining({ sourceId: 'finalized:41', required: true }))
    })

    it('independently refuses to start when the direct finalized predecessor did not reach the prompt', async () => {
      const actual = await vi.importActual<typeof import('../../chapter-materials')>('../../chapter-materials')
      vi.mocked(assembleChapterMaterials).mockImplementationOnce(async input => {
        const bundle = await actual.assembleChapterMaterials(input)
        if (bundle.selection.decision !== 'ready') return bundle
        return { ...bundle, selection: { ...bundle.selection,
          included: bundle.selection.included.filter(material => !material.ref.sourceId.startsWith('finalized:')) } }
      })
      const runtime = fakeRuntime(() => outcome('不应到达的正文。'.repeat(125), 'stop'))
      const { invoke, context, callbacks, command } = predecessorSetup(1_000, runtime)

      await expect(command.execute({ step: {}, context, callbacks }))
        .rejects.toThrow('GENERATION_DRAFT_REQUIRED_PREDECESSOR_NOT_ADMITTED')

      expect(runtime.complete).not.toHaveBeenCalled()
      expectNoDraftPersistence(invoke)
    })
  })

  it('distinguishes author hard constraints from finalized state changes in English', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('New chapter prose. '.repeat(200), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      chapterNumber: 2,
      wordsTarget: 500,
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: 'Transfer',
        chapterNotes: '',
        facts: [{
          category: 'character-state',
          entities: ['Maya'],
          statement: 'Maya transferred the key.',
          sourceChapter: 1,
          evidence: 'Maya put the key in Eli’s hand.',
        }],
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('Finalized excerpts establish only their exact text')
    expect(prompt).toContain('summaries, and currentState are not author facts')
  })

  it('puts an explicit knowledge hint before more than eight generated query terms', async () => {
    const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      keyEvents: '数据 对峙 异常 标签 旧实验室 陆星辰 系统 警报 第七章',
      characters: ['林晓'],
      knowledgeQueryHint: '作者检索哨兵',
      previousFinalizedContent: '第一章定稿原文。',
    })

    await command.execute({ step: {}, context, callbacks })

    const searchCall = invoke.mock.calls.find(([channel]) => channel === 'kb:search-writing-context')
    expect(searchCall?.[1]).toBe(
      '作者检索哨兵 Chapter Two 数据 对峙 异常 标签 旧实验室 陆星辰 系统 警报 第七章 林晓',
    )
  })

  it.each([1, 2])('sends retrieved planning material in the Chapter %s draft request', async (chapterNumber) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('本章正文持续推进。'.repeat(60), 'stop')
    })
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber,
      wordsTarget: 500,
      previousFinalizedContent: chapterNumber === 1 ? undefined : '第一章定稿原文。',
      knowledgeResults: [{
        text: '规划资料唯一事实：月桂港的潮汐钟每天倒走十三分钟。',
        score: 0.99,
        fileName: 'world-notes.md',
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    expect(invoke.mock.calls.some(([channel]) => channel === 'kb:search-writing-context')).toBe(true)
    expect(observedTask?.messages.map(message => message.content).join('\n'))
      .toContain('规划资料唯一事实：月桂港的潮汐钟每天倒走十三分钟。')
  })

  it.each([
    { writingLanguage: 'zh-CN' as const,
      completedBoundary: '1. 向前推进：【有来源的历史与候选】中的【定稿原文 · 第N章】（以及作者选入的【未定稿候选 · 第N章】）记录的是本章之前已写成的正文，其中最近一章的结尾就是上一章已完成的最终状态；【本章写作方向与核心任务】和【后续计划边界】不因此成为已发生事件。',
      forbiddenReplay: '不得引用、摘要、回放或重演',
      presentHeadings: ['【有来源的历史与候选】', '【定稿原文 · 第1章', '【本章写作方向与核心任务】', '【后续计划边界'],
      prunedSections: ['【剧情记忆库与前置断点上下文】', '[全局剧情进展]', '[角色状态监控]', '[近期三章简要]', '上一章已完成的结尾状态', '【后续章节大纲预告】', '【知识库资料'] },
    { writingLanguage: 'en-US' as const,
      completedBoundary: '1. The [Finalized manuscript · Chapter N] passages (and any author-selected [Unfinalized candidate · Chapter N] passages) under [Sourced history and candidates] are prose written before this chapter; the end of the latest one is the previous chapter\'s completed state. [Chapter brief] and [Future-plan boundary] do not thereby become completed events.',
      forbiddenReplay: 'Do not quote, summarize, replay, or restage',
      presentHeadings: ['[Sourced history and candidates]', '[Finalized manuscript · Chapter 1', '[Chapter brief]', '[Future-plan boundary'],
      prunedSections: ['[Story memory and previous stopping point]', 'Overall progress:', 'Character states:', 'Recent chapters:', 'Completed ending state of the previous chapter', '[Upcoming chapter blueprints', '[Knowledge-base context]'] },
  ])('marks previous prose as completed history and prunes empty context sections in $writingLanguage', async ({
    writingLanguage,
    completedBoundary,
    forbiddenReplay,
    presentHeadings,
    prunedSections,
  }) => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome(writingLanguage === 'zh-CN'
        ? '新事件继续发生。'.repeat(70)
        : 'A new event moves the story forward. '.repeat(70), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage,
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: writingLanguage === 'zh-CN'
        ? '上一章已经结束。'.repeat(100)
        : 'The previous chapter is complete. '.repeat(100),
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain(completedBoundary)
    expect(prompt).toContain(forbiddenReplay)
    for (const heading of presentHeadings) expect(prompt).toContain(heading)
    for (const section of prunedSections) expect(prompt).not.toContain(section)
    expect(prompt).not.toMatch(/\n{3,}/u)
  })

  it('keeps workflow metadata out of both initial and continuation writer chapter briefs', async () => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(400)}。`, 'stop', 2),
    )
    const keyEvents = '必须保留的创作事件'
    const userGuidance = '必须保留的作者指导'
    const knowledgeQueryHint = 'PRIVATE_QUERY_SENTINEL'
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      keyEvents,
      userGuidance,
      knowledgeQueryHint,
      previousFinalizedContent: '第一章定稿原文。',
    })

    await command.execute({ step: {}, context, callbacks })

    const prompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.find(message => message.role === 'user')?.content ?? ''
    ))
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) {
      expect(prompt).toContain(keyEvents)
      expect(prompt).toContain(userGuidance)
      expect(prompt).not.toContain(projectPath)
      expect(prompt).not.toContain(knowledgeQueryHint)
      expect(prompt).not.toContain('"wordsTarget"')
    }
  })

  it('injects guidance and style once while retaining the remaining author configuration', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新事件继续发生。'.repeat(70), 'stop')
    })
    const globalGuidance = 'GLOBAL-GUIDANCE-ONCE'
    const writingStyle = 'WRITING-STYLE-ONCE'
    const coreOutline = 'AUTHOR-CORE-FACT'
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      globalGuidance,
      writingStyle,
      coreOutline,
    })

    await command.execute({ step: {}, context, callbacks })

    const completePrompt = observedTask?.messages.map(message => message.content).join('\n') ?? ''
    expect(completePrompt.match(new RegExp(globalGuidance, 'g'))).toHaveLength(1)
    expect(completePrompt.match(new RegExp(writingStyle, 'g'))).toHaveLength(1)
    expect(completePrompt).toContain(coreOutline)
  })

  it.each(['## ', ''])('bounds an explicit long chapter outline with heading prefix %j while retaining author facts', async (headingPrefix) => {
    const worldbuilding = [
      '世界规则开始：月桂港每天只有一次退潮。',
      '港务规则必须服从潮汐钟。'.repeat(300),
      '世界观尾部关键事实：顾舟不会游泳。',
    ].join('\n')
    const synopsis = (outsideChapterSize: number) => `# 全书总纲
全局关键事实：潮门真相只能在终章揭晓。

${headingPrefix}第1章：失钟
第一章非当前内容开始。${'旧案延展。'.repeat(outsideChapterSize)}第一章非当前内容结束。

${headingPrefix}第2章：回港
当前章关键事实：顾舟必须在退潮前拿回潮汐钟。

${headingPrefix}第3章：潮门
第三章非当前内容开始。${'后续延展。'.repeat(outsideChapterSize)}第三章非当前内容结束。

## 全局禁则
全局尾部关键事实：任何人不得提前知道潮门来源。`
    const run = async (outline: string) => {
      const runtime = fakeOutcomes(outcome(`${'正文'.repeat(250)}。`, 'stop'))
      const { context, callbacks, command } = setup({
        runtime,
        chapterNumber: 2,
        wordsTarget: 500,
        previousFinalizedContent: '第一章定稿原文。',
        worldbuilding,
        worldSetting: worldbuilding,
        coreOutline: '作者核心事实：顾舟必须查清潮门来源。',
        synopsis: outline,
      })

      await command.execute({ step: {}, context, callbacks })
      return runtime.complete.mock.calls[0]?.[0].messages
        .find(message => message.role === 'user')?.content ?? ''
    }

    const shortPrompt = await run(synopsis(2))
    const longPrompt = await run(synopsis(4_000))

    expect(longPrompt).toContain('全局关键事实：潮门真相只能在终章揭晓')
    expect(longPrompt).toContain('当前章关键事实：顾舟必须在退潮前拿回潮汐钟')
    expect(longPrompt).toContain('全局尾部关键事实：任何人不得提前知道潮门来源')
    expect(longPrompt).toContain('世界观尾部关键事实：顾舟不会游泳')
    expect(longPrompt).toContain('作者核心事实：顾舟必须查清潮门来源')
    expect(longPrompt).not.toContain('第一章非当前内容开始')
    expect(longPrompt).not.toContain('第三章非当前内容开始')
    expect(longPrompt.length).toBe(shortPrompt.length)
    expect(longPrompt.match(/世界观尾部关键事实：顾舟不会游泳/gu)).toHaveLength(1)
  })

  it.each([
    {
      writingLanguage: 'zh-CN' as const,
      ...FINALIZED_FACT_PRECEDENCE['zh-CN'],
      continuationContext: '【本章已写正文全文】',
    },
    {
      writingLanguage: 'en-US' as const,
      ...FINALIZED_FACT_PRECEDENCE['en-US'],
      continuationContext: '[Full existing manuscript for this chapter]',
    },
  ])('puts the $writingLanguage finalized-fact precedence rule in initial and continuation requests', async ({
    writingLanguage, heading, unresolved, verification, planDecision, supportedDecision, authorBoundary, noRetroactiveExecution,
    newAction, actionConsistency,
    timeRuleStart, timeRuleEnd, lengthContract, continuationContext,
  }) => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(400)}。`, 'stop', 2),
    )
    const { context, callbacks, command } = setup({
      runtime, wordsTarget: 500, writingLanguage, chapterNumber: 2, keyEvents: '核查遇阻；承担代价',
      previousFinalizedContent: '作者更正：林澄撤回先前核查安排。',
    })

    await command.execute({ step: {}, context, callbacks })

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-continuation'])
    const [initialTask, continuationTask] = runtime.complete.mock.calls.map(([task]) => task)
    const initial = initialTask!.messages[0]!.content
    const continuation = continuationTask!.messages[0]!.content
    expect(initial.includes(heading)).toBe(true)
    const rule = initial.split(`${heading}\n`)[1]
    expect(rule).toContain(unresolved)
    expect(rule).toContain(verification)
    for (const anchor of [planDecision, supportedDecision, authorBoundary, noRetroactiveExecution, newAction, actionConsistency]) expect(rule).toContain(anchor)
    expect(initial).toContain(timeRuleStart)
    expect(initial).toContain(timeRuleEnd)
    expect(initial.split(heading)).toHaveLength(2)
    expect(continuation).toBe(initial)
    expect(continuation).toContain(timeRuleStart)
    expect(continuation).toContain(timeRuleEnd)
    expect(continuation.split(heading)).toHaveLength(2)
    for (const task of [initialTask!, continuationTask!]) {
      expect(task.messages.map(message => message.role)).toEqual(['system', 'user'])
      const user = task.messages[1]!.content
      expect(user).not.toContain(heading)
      expect(user).toContain(lengthContract)
      expect(user).toContain('核查遇阻；承担代价')
      expect(user).toContain('作者更正：林澄撤回先前核查安排。')
      expect(task.messages[0]!.content).not.toContain('核查遇阻；承担代价')
      expect(task.messages[0]!.content).not.toContain('作者更正：林澄撤回先前核查安排。')
    }
    expect(continuationTask!.messages[1]!.content).toContain(continuationContext)
  })

  describe('automatic short outline', () => {
    it.each([
      ['resume', 'stop'], ['resume', 'length'], ['resume', 'empty'], ['resume', 'cancelled'],
      ['resume', 'not-durable'], ['resume', 'outline-as-prose'], ['resume', 'draft-changed'],
      ['length', 'stop'], ['empty', 'stop'], ['length', 'length'], ['length', 'empty'],
      ['length', 'cancelled'], ['length', 'unavailable'],
    ] as const)(
      'uses one authorized outline retry after %s and checks durable context before drafting: %s', async (start, finish) => {
        const hash = (text: string) => createHash('sha256').update(text).digest('hex')
        const planned = fakeOutcomes(outcome('潮'.repeat(900), 'stop'))
        const initial = setup({ runtime: planned, wordsTarget: 900 })
        await initial.command.execute({ step: {}, context: initial.context, callbacks: initial.callbacks })
        const openFile = vi.spyOn(useEditorStore.getState(), 'openFile')
        const selection = planned.createRuntime.mock.calls[0]![1]!.selection
        const oldHandle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'old-epoch', rootActionId: 'outline-root', runId: 'outline-run' }
        const handle = { ...oldHandle, epoch: 'lease-generation-runtime' }
        const f = setup({ runtime: fakeOutcomes(), mainDefault: true,
          ...(start === 'resume' ? { resumeHandle: oldHandle } : {}), wordsTarget: 900 })
        f.context.generationModelId = '合成模型'
        const outline = '目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。'
        const expected = '潮'.repeat(900)
        const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
        let resumed = start !== 'resume', retried = false
        let cancelRetry: (() => void) | undefined
        const original = f.invoke.getMockImplementation()!
        f.invoke.mockImplementation(async (channel, ...args) => {
          if (channel === 'generation:begin') return view
          if (channel === 'generation:read') return resumed ? view : { ...view, handle: oldHandle, status: 'paused', nonReplayable: true }
          if (channel === 'generation:resume') { resumed = true; return view }
          if (channel === 'generation:read-context') return { draftSave: { kind: retried && finish === 'draft-changed' ? 'changed' : 'absent' }, handle: resumed ? handle : oldHandle, operation: 'chapter-draft', chapterNumber: 1,
            authorInputs: selection.authorInputs, selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
            knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
            composition: null, lastCompositionFinishReason: null, attemptedPurposes: ['chapter-draft-short-outline'],
            draftShortOutline: { artifactIds: retried && finish !== 'not-durable' ? ['old-outline', 'retry-outline'] : ['old-outline'],
              completedOutput: retried ? outline : null, promptHash: selection.materialDecision!.shortOutlinePromptHash,
              retry: retried || finish === 'unavailable' ? { kind: 'unavailable' } : { kind: 'available', failedAttemptId: 'failed' } } }
          if (channel === 'generation:retry-draft-short-outline') {
            expect(resumed).toBe(true)
            expect(args[0]).toEqual({ handle, failedAttemptId: 'failed' })
            retried = true
            if (finish === 'cancelled') {
              setTimeout(() => { f.context.cancelled = true }, 0)
              await new Promise<void>(resolve => { cancelRetry = resolve })
            }
            const result = outcome(finish === 'empty' ? '' : outline, finish === 'length' || finish === 'cancelled' ? 'length' : 'stop')
            result.receipt.visibleArtifact = { artifactId: 'retry-outline', attemptId: 'retried', revision: 1, textHash: hash(result.content) }
            return { outcome: result, run: view }
          }
          if (channel === 'generation:cancel') { cancelRetry?.(); return { ...view, status: 'cancelled' } }
          if (channel === 'generation:execute') {
            const task = (args[0] as { task: GenerationTask }).task
            if (task.purpose === 'chapter-draft-short-outline') {
              expect(start).not.toBe('resume')
              const result = outcome(start === 'empty' ? '' : '未完成的计划', start === 'empty' ? 'stop' : 'length')
              result.receipt.visibleArtifact = { artifactId: 'old-outline', attemptId: 'failed', revision: 1, textHash: hash(result.content) }
              return { outcome: result, run: view }
            }
            expect(retried).toBe(true)
            expect(task.purpose).toBe('chapter-draft')
            expect(task.messages.at(-1)!.content).toContain(outline)
            expect(task.messages.at(-1)!.content).not.toContain('未完成的计划')
            const result = outcome(expected, 'stop')
            result.receipt.visibleArtifact = { artifactId: finish === 'outline-as-prose' ? 'retry-outline' : 'prose', attemptId: 'prose-attempt', revision: 1, textHash: hash(expected) }
            return { outcome: result, run: view }
          }
          if (channel === 'generation:compose-visible') {
            expect(args[1]).toEqual(['prose'])
            return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: ['prose'], text: expected, textHash: hash(expected), sources: [] }
          }
          if (channel === 'generation:commit-draft') return { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) }
          return original(channel, ...args)
        })
        const execution = f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
        if (finish === 'stop') {
          await expect(execution).resolves.toBe(expected)
          const calls = f.invoke.mock.calls.map(([channel]) => channel)
          const retryIndex = calls.indexOf('generation:retry-draft-short-outline')
          expect(calls.slice(retryIndex + 1, calls.indexOf('generation:execute', retryIndex + 1))).toContain('generation:read-context')
          expect(calls.indexOf('generation:compose-visible')).toBeLessThan(calls.indexOf('generation:commit-draft'))
        } else {
          await expect(execution).rejects.toThrow(finish === 'cancelled' ? '工作流已取消' : finish === 'draft-changed' ? 'GENERATION_DRAFT_RECEIPT_INVALID'
            : finish === 'outline-as-prose' ? 'GENERATION_COMPOSITION_SOURCE_INVALID' : finish === 'not-durable' ? 'GENERATION_DRAFT_SHORT_OUTLINE_FAILED' : '短细纲生成失败：')
          expect(f.invoke.mock.calls.some(([channel]) => channel === 'generation:commit-draft')).toBe(false)
          if (finish !== 'outline-as-prose') expect(f.invoke.mock.calls.some(([channel, request]) => channel === 'generation:execute'
            && (request as { task: GenerationTask }).task.purpose === 'chapter-draft')).toBe(false)
        }
        if (finish === 'draft-changed') {
          expect(f.callbacks.replaceText).not.toHaveBeenCalled()
          expect(f.context.data.draft).toBeUndefined()
          expect(f.context.data.draftContent).toBeUndefined()
          expect(openFile).not.toHaveBeenCalled()
        }
        expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:begin')).toHaveLength(start === 'resume' ? 0 : 1)
        expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:retry-draft-short-outline')).toHaveLength(finish === 'unavailable' ? 0 : 1)
        expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'db:recovery-candidate-record')).toBe(false)
        if (finish === 'cancelled') expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:cancel')).toHaveLength(1)
      },
    )
    it.each(['before-prose', 'after-prose', 'changed-prompt', 'missing-task'] as const)('resumes with the original outline and prompt identity: %s', async state => {
      const hash = (text: string) => createHash('sha256').update(text).digest('hex')
      const planningRuntime = fakeOutcomes(outcome('潮'.repeat(900), 'stop'))
      const initial = setup({ runtime: planningRuntime, wordsTarget: 900 })
      await initial.command.execute({ step: {}, context: initial.context, callbacks: initial.callbacks })
      const initialTask = structuredClone(planningRuntime.complete.mock.calls[0]![0])
      if (state === 'changed-prompt') initialTask.messages[1]!.content += '不同的原始提示'
      const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime', rootActionId: 'outline-root', runId: 'outline-run' }
      const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900 })
      f.context.generationModelId = '合成模型'
      const before = state === 'before-prose'
      const seed = '潮'.repeat(500), addition = '灯'.repeat(400)
      const expected = before ? '潮'.repeat(900) : composeDraftVisibleContinuation(seed, addition)
      const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
      const original = f.invoke.getMockImplementation()!
      const executed: GenerationTask[] = []
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:read') return view
        if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, operation: 'chapter-draft', chapterNumber: 1,
          authorInputs: planningRuntime.createRuntime.mock.calls[0]![1]!.selection.authorInputs,
          selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
          knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
          composition: before ? null : { algorithm: DRAFT_VISIBLE_TEXT_VERSION, text: seed, textHash: hash(seed), artifactIds: ['original'], sources: [] },
          lastCompositionFinishReason: before ? null : 'length',
          attemptedPurposes: before ? ['chapter-draft-short-outline'] : ['chapter-draft-short-outline', 'chapter-draft'],
          draftShortOutline: { artifactIds: ['outline'], completedOutput: '目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。',
            promptHash: planningRuntime.createRuntime.mock.calls[0]![1]!.selection.materialDecision!.shortOutlinePromptHash,
            ...(!before && state !== 'missing-task' ? { initialDraftTask: initialTask } : {}) } }
        if (channel === 'generation:execute') {
          const task = (args[0] as { task: GenerationTask }).task
          executed.push(task)
          const text = before ? expected : addition
          const result = outcome(text, 'stop')
          result.receipt.visibleArtifact = { artifactId: 'new', attemptId: 'new-attempt', revision: 1, textHash: hash(text) }
          return { outcome: result, run: view }
        }
        if (channel === 'generation:compose-visible') return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: args[1], text: expected, textHash: hash(expected), sources: [] }
        if (channel === 'generation:commit-draft') return { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) }
        return original(channel, ...args)
      })
      if (state === 'changed-prompt' || state === 'missing-task') {
        await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('GENERATION_DRAFT_SHORT_OUTLINE_IDENTITY_CHANGED')
        expect(executed).toHaveLength(0)
      } else {
        await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
        expect(executed.map(task => task.purpose)).toEqual([before ? 'chapter-draft' : 'chapter-draft-continuation'])
        expect(executed[0]!.messages.at(-1)!.content).toContain('行动与结果：本章读完信')
      }
    })
    it('consumes one outline before drafting and continuing under the same runtime', async () => {
      const runtime = fakeOutcomes(outcome('初'.repeat(100), 'length'), outcome('续'.repeat(400), 'stop'))
      const f = setup({ runtime, wordsTarget: 500 })
      await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
      expect(runtime.outline).toHaveBeenCalledTimes(1)
      expect(runtime.createRuntime).toHaveBeenCalledTimes(1)
      for (const [task] of runtime.complete.mock.calls) expect(task.messages.at(-1)!.content).toContain('行动与结果：本章读完信')
    })
    it.each([
      ['存储写入失败', 'GENERATION_STORAGE_FAILED'],
      ['被取消截断', undefined],
    ] as const)('作者取消时短细纲%s：真实失败照常记失败，取消造成的中止才记取消', async (_label, failureCode) => {
      const runtime = fakeOutcomes(outcome('正文'.repeat(250), 'stop'))
      const f = setup({ runtime, wordsTarget: 500 })
      runtime.outline.mockImplementation(async () => {
        f.context.cancelled = true
        const result = outcome('未完成的计划', 'error')
        if (failureCode) result.receipt.failureCode = failureCode
        return result
      })
      const failure = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
        .then(() => new Error('generation did not fail'), (error: unknown) => error)
      expect(failure instanceof WorkflowCancelledError).toBe(!failureCode)
      if (failureCode) expect((failure as { code?: unknown }).code).toBe(failureCode)
      expect(runtime.complete).not.toHaveBeenCalled()
    })
    it('fails the outline explicitly without drafting or saving its text as prose', async () => {
      const runtime = fakeOutcomes(outcome('正文'.repeat(250), 'stop'))
      runtime.outline.mockResolvedValue(outcome('未完成的计划', 'length'))
      const f = setup({ runtime, wordsTarget: 500 })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('短细纲生成失败：模型输出被截断。正文尚未开始。')
      expect(runtime.complete).not.toHaveBeenCalled()
      expect(f.invoke.mock.calls.some(([channel]) => channel === 'db:draft-create' || channel === 'db:recovery-candidate-record')).toBe(false)
    })
    it('正文与定稿线的英文说明不含中文原因或裸码', async () => {
      const cases = [
        [outcome('未完成的计划', 'length'), 'The short chapter outline failed: the model output was truncated. Drafting has not started.'],
        [outcome('', 'stop'), 'The short chapter outline failed: the model returned no visible content. Drafting has not started.'],
        [outcome('未完成的计划', 'error'), 'The short chapter outline failed: the model did not complete the output normally. Drafting has not started.'],
      ] as const
      for (const [outlined, expected] of cases) {
        const runtime = fakeOutcomes(outcome('正文'.repeat(250), 'stop'))
        runtime.outline.mockResolvedValue(outlined)
        const f = setup({ runtime, wordsTarget: 500, uiLocale: 'en-US' })
        const error = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }).then(() => undefined, (value: unknown) => value as Error)
        expect(error?.message).not.toMatch(/\p{Script=Han}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/u)
        expect(error?.message).toBe(expected)
        expect((error as { code?: unknown }).code).toBeUndefined()
      }
    })
  })

  describe('作者取消时正文请求返回带失败码的结果（#587）', () => {
    const failedWhileCancelling = (failureCode: 'GENERATION_STORAGE_FAILED' | 'ROOT_BUDGET_EXHAUSTED' | undefined, attempt: number) => {
      const result = outcome('写到一半', 'error', attempt)
      if (failureCode) result.receipt.failureCode = failureCode
      return result
    }
    it.each([
      ['首稿', [] as GenerationOutcome[], 500],
      ['自动续写', [outcome('初'.repeat(1000), 'stop', 1)], 2000],
      ['压缩修订', [outcome(`${'长'.repeat(2700)}。`, 'stop', 1)], 2000],
    ] as const)('%s：带失败码照常记失败并带原码，没有失败码才记取消', async (_stage, before, wordsTarget) => {
      for (const failureCode of ['GENERATION_STORAGE_FAILED', 'ROOT_BUDGET_EXHAUSTED', undefined] as const) {
        const holder: { context?: WorkflowContext } = {}
        const runtime = fakeRuntime(attempt => {
          if (attempt <= before.length) return before[attempt - 1]!
          holder.context!.cancelled = true
          return failedWhileCancelling(failureCode, attempt)
        })
        const f = setup({ runtime, wordsPerChapter: wordsTarget, wordsTarget })
        holder.context = f.context
        const failure = await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
          .then(() => new Error('generation did not fail'), (error: unknown) => error)
        expect(runtime.complete).toHaveBeenCalledTimes(before.length + 1)
        expect(failure instanceof WorkflowCancelledError, String(failureCode)).toBe(!failureCode)
        if (failureCode) expect((failure as { code?: unknown }).code).toBe(failureCode)
      }
    })
  })

  describe('#702：网络失败时写稿说明真正的原因', () => {
    const networkFailure = (content: string, phase: 'request' | 'stream', attempt = 1) => {
      const result = outcome(content, 'error', attempt)
      Object.assign(result.receipt, { failureCode: 'NETWORK_ERROR', diagnostics: { startedAt: 1, elapsedMs: 10, firstResponseMs: null,
        lastResponseMs: null, lastOutputMs: null, phase, endReason: 'failed', visibleEvents: 0, reasoningEvents: 0 } })
      return result
    }
    const failure = (f: ReturnType<typeof setup>) => f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
      .then(() => new Error('generation did not fail'), (error: unknown) => error as Error)

    it('首稿请求连不上：说明没连上模型服务', async () => {
      const f = setup({ runtime: fakeOutcomes(networkFailure('', 'request')), wordsTarget: 500 })
      expect((await failure(f)).message).toBe('没连上模型服务。请检查网络或「网络代理」设置后重试。')
    })

    it('自动续写时回复中途断开：说明连接中途断了，原码照旧', async () => {
      const f = setup({ runtime: fakeOutcomes(outcome('初'.repeat(100), 'length'), networkFailure('', 'stream', 2)), wordsTarget: 500 })
      const error = await failure(f)
      expect(error.message).toBe('与模型服务的连接中途断了。请检查网络或「网络代理」设置后重试。')
      expect((error as { code?: unknown }).code).toBe('NETWORK_ERROR')
    })

    it('短细纲请求连不上：说明没连上模型服务，不写「模型未返回可见内容」', async () => {
      const runtime = fakeOutcomes(outcome('正文'.repeat(250), 'stop'))
      runtime.outline.mockResolvedValue(networkFailure('', 'request'))
      const f = setup({ runtime, wordsTarget: 500 })
      expect((await failure(f)).message).toBe('没连上模型服务。请检查网络或「网络代理」设置后重试。')
      expect(runtime.complete).not.toHaveBeenCalled()
    })

    it('日文界面：首稿与短细纲都按日文说明', async () => {
      const draft = setup({ runtime: fakeOutcomes(networkFailure('', 'request')), wordsTarget: 500, uiLocale: 'en-US', interfaceLocale: 'ja-JP' })
      expect((await failure(draft)).message).toBe('モデルサービスに接続できませんでした。ネットワークまたは「ネットワークプロキシ」の設定を確認してから、もう一度お試しください。')
      const runtime = fakeOutcomes(outcome('正文'.repeat(250), 'stop'))
      runtime.outline.mockResolvedValue(networkFailure('', 'request'))
      const outline = setup({ runtime, wordsTarget: 500, uiLocale: 'en-US', interfaceLocale: 'ja-JP' })
      expect((await failure(outline)).message).toBe('モデルサービスに接続できませんでした。ネットワークまたは「ネットワークプロキシ」の設定を確認してから、もう一度お試しください。')
    })

    it.each([
      ['zh-CN', 'AI 未正常完成生成，结果未被保存。'],
      ['en-US', 'AI generation did not complete normally, so the result was not saved.'],
    ] as const)('供应商失败仍用原兜底文案（%s）', async (uiLocale, expected) => {
      const failed = outcome('', 'error')
      failed.receipt.failureCode = 'GENERATION_PROVIDER_FAILED'
      const f = setup({ runtime: fakeOutcomes(failed), wordsTarget: 500, uiLocale })
      expect((await failure(f)).message).toBe(expected)
    })
  })

  describe('new runs draft from author and finalized material plus a short outline', () => {
    it.each(['zh-CN', 'en-US'] as const)('starts with the %s draft and preserves required material through continuation', async writingLanguage => {
      const runtime = fakeRuntime(attempt => attempt === 1 ? outcome('初'.repeat(100), 'length', 1) : outcome(`${'续'.repeat(400)}。`, 'stop', 2),
        () => { throw new Error('new runs must not ask for generated planning') })
      const source = '林澄写下核查安排。\n\n作者更正：林澄撤回先前核查安排，等待新的通行许可。'
      const { context, callbacks, command } = setup({ runtime, wordsTarget: 500, writingLanguage, chapterNumber: 2,
        keyEvents: '核查遇阻；承担代价', worldSetting: '铜钥匙始终由林澄保管。', previousFinalizedContent: source })

      await command.execute({ step: {}, context, callbacks })

      expect(runtime.reconcile).not.toHaveBeenCalled()
      expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-continuation'])
      for (const [task] of runtime.complete.mock.calls) {
        const system = task.messages[0]!.content
        const prompt = task.messages[1]!.content
        for (const text of [source, '铜钥匙始终由林澄保管。', '核查遇阻；承担代价']) {
          expect(prompt).toContain(text)
          expect(system).not.toContain(text)
        }
        for (const text of [FINALIZED_FACT_PRECEDENCE[writingLanguage].planDecision, FINALIZED_FACT_PRECEDENCE[writingLanguage].newAction,
          FINALIZED_FACT_PRECEDENCE[writingLanguage].actionConsistency]) expect(system).toContain(text)
        expect(prompt).not.toContain('【本章与定稿对账')
        expect(prompt).not.toContain('[Reconciliation with finalized chapters')
      }
      const initial = runtime.complete.mock.calls[0]![0].messages.at(-1)!.content
      const decision = runtime.createRuntime.mock.calls[0]?.[1]?.selection.materialDecision
      expect(decision?.reconciliationPromptHash).toBeUndefined()
      expect(decision?.promptHash).toBe(createHash('sha256').update(stripDraftShortOutlineBlock(initial, '目标：读信；前驱：信已送到；行动与结果：本章读完信；结尾：保留原约束。')!).digest('hex'))
    })

    it.each(['zh-CN', 'en-US'] as const)('preserves %s source and requirements in the single condense request without generated planning', async writingLanguage => {
      const draft = writingLanguage === 'zh-CN' ? `${'长'.repeat(2700)}。` : `${'long '.repeat(2700).trim()}.`
      const condensed = writingLanguage === 'zh-CN' ? `${'缩'.repeat(2000)}。` : `${'short '.repeat(2000).trim()}.`
      const runtime = fakeRuntime(attempt => attempt === 1 ? outcome(draft, 'stop', 1) : outcome(condensed, 'stop', 2))
      const source = '作者更正：林澄撤回先前核查安排，等待新的通行许可。'
      const { context, callbacks, command } = setup({ runtime, wordsPerChapter: 2000, wordsTarget: 2000, chapterNumber: 2,
        writingLanguage, keyEvents: '核查遇阻；承担代价', worldSetting: '铜钥匙始终由林澄保管。', previousFinalizedContent: source })

      await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)

      expect(runtime.reconcile).not.toHaveBeenCalled()
      expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-condense'])
      const [initialTask, condenseTask] = runtime.complete.mock.calls.map(([task]) => task)
      const { heading } = FINALIZED_FACT_PRECEDENCE[writingLanguage]
      expect(initialTask!.messages[0]!.content.includes(heading)).toBe(true)
      expect(initialTask!.messages[0]!.content).toBe(condenseTask!.messages[0]!.content)
      expect(condenseTask!.messages[0]!.content).toContain(writingLanguage === 'en-US'
        ? 'Condensing only cuts existing prose and must not add plot or repair missing events.'
        : '压缩只删减既有正文，不新增情节或修补缺失事件。')
      for (const [task] of runtime.complete.mock.calls) {
        expect(task.messages.map(message => message.role)).toEqual(['system', 'user'])
        const system = task.messages[0]!.content
        const prompt = task.messages[1]!.content
        expect(system.split(heading)).toHaveLength(2)
        expect(prompt).not.toContain(heading)
        for (const text of [source, '铜钥匙始终由林澄保管。', '核查遇阻；承担代价']) {
          expect(prompt).toContain(text)
          expect(system).not.toContain(text)
        }
        for (const text of [FINALIZED_FACT_PRECEDENCE[writingLanguage].planDecision, FINALIZED_FACT_PRECEDENCE[writingLanguage].newAction]) expect(system).toContain(text)
        expect(prompt).not.toContain('【本章与定稿对账')
        expect(prompt).not.toContain('[Reconciliation with finalized chapters')
      }
    })

    it.each(['zh-CN', 'en-US'] as const)('does not introduce a cost requirement for a cost-free %s chapter', async writingLanguage => {
      const runtime = fakeOutcomes(outcome('本章正文。'.repeat(125), 'stop'))
      const { context, callbacks, command } = setup({ runtime, wordsTarget: 500, writingLanguage, chapterNumber: 2,
        keyEvents: '读信', previousFinalizedContent: '上一章末尾，信刚送到。' })
      await command.execute({ step: {}, context, callbacks })
      expect(runtime.reconcile).not.toHaveBeenCalled()
      const prompt = runtime.complete.mock.calls[0]![0].messages.map(message => message.content).join('\n')
      expect(prompt).toContain('读信')
      expect(prompt).toContain(FINALIZED_FACT_PRECEDENCE[writingLanguage].newAction)
      expect(prompt).toContain(writingLanguage === 'en-US'
        ? 'New actions and outcomes consistent with established facts are allowed. Ordinary events need no added cost.'
        : '可以写与既有事实相容的新行动和结果；普通无代价情节无需增加代价。')
      expect(prompt).not.toContain(writingLanguage === 'en-US' ? 'requires a new cost here' : '明确要求本章发生新代价')
      expect(prompt).not.toContain('每条必需事件写出本章新动作、代价和实际后果')
      expect(prompt).not.toContain("describe this chapter's new action, cost, and actual consequence")
    })

    it('does not dispatch any request when cancelled before drafting', async () => {
      const runtime = fakeOutcomes(outcome('新章正文。'.repeat(125), 'stop'))
      const { context, callbacks, command } = setup({ runtime, wordsTarget: 500, chapterNumber: 2, keyEvents: '核查遇阻',
        previousFinalizedContent: '作者更正：林澄撤回先前核查安排。' })
      context.cancelled = true
      await expect(command.execute({ step: {}, context, callbacks })).rejects.toThrow()
      expect(runtime.complete).not.toHaveBeenCalled()
      expect(runtime.reconcile).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['zh-CN', '文风仅用于选择表达方式', '作者明确事实与指导、实际前文、本章关键因果和本章篇幅优先'],
    ['en-US', 'Writing style selects expression only', 'actual prior prose'],
  ] as const)('keeps the complete style profile optional in %s draft and continuation requests', async (
    writingLanguage,
    applicabilityBoundary,
    priorityBoundary,
  ) => {
    const writingStyle = 'STYLE_PROFILE_SENTINEL: sample flaw; two actions per scene; sample length 900.'
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(400)}。`, 'stop', 2),
    )
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      writingLanguage,
      writingStyle,
    })

    await command.execute({ step: {}, context, callbacks })

    expect(runtime.complete).toHaveBeenCalledTimes(2)
    const prompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.map(message => message.content).join('\n')
    ))
    for (const prompt of prompts) {
      expect(prompt).toContain(writingStyle)
      expect(prompt.match(/STYLE_PROFILE_SENTINEL/gu)).toHaveLength(1)
      expect(prompt).toContain(applicabilityBoundary)
      expect(prompt).toContain(priorityBoundary)
    }
  })

  it('keeps the head, middle, and tail of authored guidance in every draft request', async () => {
    const authorGuidance = [
      'AUTHOR_RULE_BEGIN。',
      '保持因果推进。'.repeat(80),
      `PARTIAL_RULE_SHOULD_NOT_APPEAR_${'x'.repeat(200)}。`,
      'AUTHOR_RULE_AFTER_LIMIT。',
    ].join('\n')
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(320)}。`, 'length', 2),
      outcome(`${'后'.repeat(50)}。`, 'stop', 3),
    )
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      globalGuidance: authorGuidance,
    })

    await command.execute({ step: {}, context, callbacks })

    const requestPrompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.find(message => message.role === 'user')?.content ?? ''
    ))
    expect(requestPrompts).toHaveLength(3)
    for (const prompt of requestPrompts) {
      expect(prompt).toContain('AUTHOR_RULE_BEGIN')
      expect(prompt).toContain('PARTIAL_RULE_SHOULD_NOT_APPEAR')
      expect(prompt).toContain('AUTHOR_RULE_AFTER_LIMIT')
    }
    expect(useProjectStore.getState().currentProject?.novelConfig.globalGuidance)
      .toBe(authorGuidance)
  })

  it('keeps every authored configuration fact in initial drafting and every continuation', async () => {
    const longField = (name: string) => [
      `${name}_BEGIN。`,
      '保留稳定的作者事实。'.repeat(75),
      `${name}_PARTIAL_SHOULD_NOT_APPEAR_${'x'.repeat(400)}。`,
      `${name}_AFTER_LIMIT。`,
    ].join('\n')
    const authoredConfig = {
      globalGuidance: longField('GUIDANCE'),
      writingStyle: longField('STYLE'),
      coreOutline: longField('OUTLINE'),
      worldSetting: longField('WORLD'),
      goldenFinger: longField('ADVANTAGE'),
      protagonistProfile: longField('PROTAGONIST'),
    }
    const runtime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(320)}。`, 'length', 2),
      outcome(`${'后'.repeat(50)}。`, 'stop', 3),
    )
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      ...authoredConfig,
    })

    await command.execute({ step: {}, context, callbacks })

    const requestPrompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.find(message => message.role === 'user')?.content ?? ''
    ))
    expect(requestPrompts).toHaveLength(3)
    for (const prompt of requestPrompts) {
      for (const name of ['GUIDANCE', 'STYLE', 'OUTLINE', 'WORLD', 'ADVANTAGE', 'PROTAGONIST']) {
        expect(prompt).toContain(`${name}_BEGIN`)
        expect(prompt).toContain(`${name}_PARTIAL_SHOULD_NOT_APPEAR`)
        expect(prompt).toContain(`${name}_AFTER_LIMIT`)
      }
    }
    expect(useProjectStore.getState().currentProject?.novelConfig).toMatchObject(authoredConfig)
  })

  it('rejects a new chapter that substantially replays the previous ending before persistence', async () => {
    const replayedAction = [
      '他抠住残片边缘发力，一声脆响，残片离体，掌心纹路骤然炽亮。',
      '他跃入通风竖井，砸碎腕表，将灵核残片按进左臂，银灰纹路沿血管攀援。',
      '他割开掌心，残片浮出覆盖时间戳和签名密钥，校准员的脚步声抵达竖井口。',
    ].join('')
    const runtime = fakeRuntime(() => outcome(
      `${replayedAction}\n\n${'新的场景继续向前推进。'.repeat(35)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `${'此前事件。'.repeat(150)}${replayedAction}`,
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('大段重演')

    expectNoDraftPersistence(invoke)
  })

  it('does not hard-reject cumulative reuse spread across short fragments', async () => {
    const previousEnding = [
      '远处，走廊尽头传来急促的脚步声，皮靴踏在金属地面上，一声声，冷硬如铁砧。',
      '残片像一枚倒计时的活体引信，在皮肉下高频搏动。',
      '银灰纹路像一条刚刚苏醒的、暗红色的虫，沿着血管爬行。',
    ].join('\n\n')
    const replayedOpening = [
      '远处走廊尽头，皮靴踏在金属地面上，一声声，冷硬如铁砧。',
      '那枚残片像一枚倒计时的活体引信，在皮肉下高频搏动。',
      '纹路像一条刚苏醒的暗红色虫，重新钻向指尖。',
    ].join('\n\n')
    const runtime = fakeRuntime(() => outcome(
      `${replayedOpening}\n\n${'本章的新事件持续推进。'.repeat(40)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `${'此前事件。'.repeat(150)}${previousEnding}`,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('本章的新事件')
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('本章的新事件') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it.each([
    {
      previous: '她把空账簿寄给联邦中央档案管理总局第七特别调查委员会，又通知北方边境异常能量联合观测实验研究中心，当夜离港。',
      next: '三日后，联邦中央档案管理总局第七特别调查委员会撤销通缉；北方边境异常能量联合观测实验研究中心则发现一颗新卫星。',
    },
    {
      previous: '顾舟向泛大陆古代文字数字化保护与联合研究理事会递交拓片，并请环赤道深海热泉生态长期监测联合实验室保管样本。',
      next: '半年后，泛大陆古代文字数字化保护与联合研究理事会公布了新译文；环赤道深海热泉生态长期监测联合实验室则报告了物种迁徙。',
    },
  ])('allows repeated long proper names when the surrounding events are different', async ({ previous, next }) => {
    const runtime = fakeRuntime(() => outcome(
      `${next}\n\n${'本章沿着全新的因果继续推进。'.repeat(32)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `${'此前事件。'.repeat(150)}${previous}`,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain(next)
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining(next) }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('allows a short state echo before the new chapter advances', async () => {
    const sharedState = '远处传来脚步声，顾长庚握紧残片，却没有回头。'
    const runtime = fakeRuntime(() => outcome(
      `${sharedState}\n\n${'他进入新的区域并处理本章的新冲突。'.repeat(27)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `${'此前事件。'.repeat(150)}${sharedState}`,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain(sharedState)

    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('新的区域') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('allows one short English carry-over sentence before new action', async () => {
    const sharedState = 'Boots rang on the steel floor while Gu held the shard and did not look back.'
    const runtime = fakeRuntime(() => outcome(
      `${sharedState}\n\n${'She crossed the next threshold and confronted a new conflict. '.repeat(45)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `${'Earlier events moved forward. '.repeat(100)}${sharedState}`,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain(sharedState)

    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('next threshold') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('allows ordinary English phrases shared with the previous chapter', async () => {
    const previousEnding = [
      'No one believed the truce would last.',
      'He waited beneath the yellow canopy.',
      'They stopped counting bodies before dawn.',
      'Smoke circled the fluorescent light above the desk.',
    ].join(' ')
    const newOpening = [
      'The truce held for twenty-seven minutes.',
      'Maya pulled the yellow ribbon from her bag.',
      'She resumed counting floor tiles.',
      'Above her, the fluorescent light flickered once.',
    ].join(' ')
    const runtime = fakeRuntime(() => outcome(
      `${newOpening}\n\n${'Fresh action moved Maya deeper into the archive without revisiting any completed event. '.repeat(34)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: previousEnding,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain(newOpening)

    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('The truce held') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('still rejects an English chapter that copies a continuous passage', async () => {
    const copiedPassage = [
      'Maya measured every cracked tile while Eli copied the dimensions into his notebook,',
      'then they sealed the archive door and hid the only key beneath the broken recorder.',
    ].join(' ')
    const runtime = fakeRuntime(() => outcome(
      `${copiedPassage}\n\n${'New consequences forced them to abandon the room and confront the dean outside. '.repeat(36)}`,
      'stop',
    ))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      uiLocale: 'en-US',
      chapterNumber: 2,
      wordsTarget: 500,
      previousFinalizedContent: `Earlier events led here. ${copiedPassage}`,
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('substantially replays')

    expectNoDraftPersistence(invoke)
  })

  it('keeps older facts only when they are relevant to the current chapter entities', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 8,
      characters: ['林岚'],
      wordsTarget: 500,
      previousFinalizedContent: '第七章定稿原文。',
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '第一章',
        chapterNotes: '第一章摘要',
        facts: [
          {
            category: 'character-state',
            entities: [],
            statement: '早期事实哨兵：林岚不会游泳。',
            sourceChapter: 1,
            evidence: '她在河边承认自己不会游泳。',
          },
          {
            category: 'plot',
            entities: ['周远'],
            statement: '无关事实哨兵：周远换了一双鞋。',
            sourceChapter: 1,
            evidence: '周远穿上新鞋。',
          },
        ],
      }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('她在河边承认自己不会游泳。')
    expect(prompt).not.toContain('早期事实哨兵')
    expect(prompt).toContain('周远穿上新鞋。')
    expect(prompt).not.toContain('无关事实哨兵')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('定稿连续性原文（1 条候选）'))
  })

  it('keeps an older relevant fact when newer chapter notes exhaust the context budget', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const continuity = Array.from({ length: 7 }, (_, index) => ({
      draftId: 41 + index,
      chapterNumber: index + 1,
      chapterTitle: `第${index + 1}章`,
      chapterNotes: index === 0 ? '第一章摘要' : `较新的长摘要${index + 1}：${'占用上下文。'.repeat(120)}`,
      facts: index === 0 ? [{
        category: 'character-state' as const,
        entities: ['林岚'],
        statement: '预算事实哨兵：林岚惧怕深水。',
        sourceChapter: 1,
        evidence: '林岚在旧码头拒绝登船。',
      }] : [],
    }))
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 8,
      characters: ['林岚'],
      wordsTarget: 500,
      previousFinalizedContent: '第七章定稿原文。',
      continuity,
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('林岚在旧码头拒绝登船。')
    expect(prompt).toContain('【定稿原文 · 第1章 · draft 41】')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('定稿连续性原文（1 条候选）'))
  })

  it('injects a bounded set of relevant active narrative threads into the next chapter prompt', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const narrativeThreads: NarrativeThreadView[] = Array.from({ length: 8 }, (_, index) => ({
      id: index + 1,
      title: `活跃线索-${index + 1}`,
      type: '伏笔',
      targetStartChapter: 2,
      targetEndChapter: 8,
      authorIntent: `在第八章前兑现线索 ${index + 1}。`,
      status: index === 0 ? 'progressing' : 'planned',
      dormantChapters: index,
      overdue: false,
      events: index === 0 ? [{
        id: 11, planId: 1, draftId: 41, type: 'progressing', evidence: '门框上有三道刻痕',
        reason: '线索得到推进。', chapterNumber: 4, chapterTitle: '旧仓库', createdAt: '',
      }] : [],
      createdAt: '', updatedAt: '',
    }))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      characters: ['林岚'],
      wordsTarget: 500,
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads,
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('【当前相关活跃叙事线索】')
    expect(prompt).toContain('活跃线索-1')
    expect(prompt).toContain('目标第2–8章')
    expect(prompt).toContain('来源第4章：门框上有三道刻痕')
    expect(prompt).toContain('活跃线索-6')
    expect(prompt).not.toContain('活跃线索-7')
    expect(prompt).not.toContain('活跃线索-8')
    const threadContextStart = prompt.indexOf('【当前相关活跃叙事线索】')
    const threadContextEnd = prompt.indexOf('\n\n', threadContextStart)
    expect(threadContextEnd).toBeGreaterThan(threadContextStart)
    expect(threadContextEnd - threadContextStart).toBeLessThanOrEqual(1200)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('已加载相关活跃叙事线索（6 条；另有 2 条'))
    expect(invoke).toHaveBeenCalledWith(
      'db:narrative-thread-list-relevant',
      expect.objectContaining({ chapterNumber: 5, characters: ['林岚'] }),
      projectPath,
      expect.anything(),
    )
  })

  it('重写第 30 章时，线索证据和档案里作者设定的状态都只取到第 30 章为止', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const event = (id: number, chapterNumber: number, evidence: string) => ({
      id, planId: 1, draftId: id, type: 'progressing' as const, evidence, reason: '推进', chapterNumber, chapterTitle: '', createdAt: '' })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 30,
      characters: ['林岚'],
      wordsTarget: 500,
      previousFinalizedContent: '第二十九章定稿原文。',
      narrativeThreads: [{ ...threadView(1, '青铜钥匙', 20, 40), events: [event(11, 12, '钥匙落进井里'), event(12, 31, 'LATER_THREAD_EVIDENCE')] }],
      characterCards: [{ name: '林岚', role: 'protagonist', currentState: {
        location: '北塔', mentalState: 'LATER_AUTHOR_STATE',
        provenance: { location: { kind: 'author', chapterNumber: 30 }, mentalState: { kind: 'author', chapterNumber: 31 } },
      } }],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).toContain('来源第12章：钥匙落进井里')
    expect(prompt).toContain('location@chapter30: 北塔')
    expect(prompt).not.toContain('LATER_THREAD_EVIDENCE')
    expect(prompt).not.toContain('LATER_AUTHOR_STATE')
  })

  const threadView = (id: number, title: string, targetStartChapter: number, targetEndChapter: number): NarrativeThreadView => ({
    id, title, type: '伏笔', targetStartChapter, targetEndChapter, authorIntent: `${title}要有交代。`,
    status: 'planned', dormantChapters: 0, overdue: false, events: [], createdAt: '', updatedAt: '',
  })
  const promptLine = (prompt: string, title: string) => prompt.split('\n').find(line => line.startsWith(`- ${title} `)) ?? ''

  it('#301: marks overdue and due threads for the chapter being written and logs how many did not fit', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 6,
      wordsTarget: 500,
      previousFinalizedContent: '第五章定稿原文。',
      narrativeThreads: [
        threadView(1, '青铜钥匙', 1, 2),
        threadView(2, '雨夜来信', 4, 6),
        ...Array.from({ length: 6 }, (_, index) => threadView(3 + index, `区间线索${index + 1}`, 5, 9)),
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(promptLine(prompt, '青铜钥匙')).toContain('已逾期 4 章')
    expect(promptLine(prompt, '雨夜来信')).toContain('本章到期')
    expect(promptLine(prompt, '区间线索1')).not.toMatch(/已逾期|本章到期/)
    expect(prompt).toContain('区间线索4')
    expect(prompt).not.toContain('区间线索5')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('另有 2 条'))
  })

  it('作者指定本章推进的线索进合同并标明；延后的线索不进合同，提示里写新的目标章', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      wordsTarget: 500,
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [
        { ...threadView(1, '青铜钥匙', 1, 9), assignments: [{ chapterNumber: 5, kind: 'advance', note: '写第 5 章前指定本章推进' }] },
        { ...threadView(2, '父亲的旧信', 3, 8), assignments: [{ chapterNumber: 8, kind: 'resolve', note: '写第 5 章时延后' }] },
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt.split('\n').filter(line => line.startsWith('- 本章推进或回收：'))).toEqual(['- 本章推进或回收：青铜钥匙（作者指定本章推进；作者意图：青铜钥匙要有交代。）'])
    expect(promptLine(prompt, '青铜钥匙')).toContain('作者指定本章推进；目标第1–9章')
    expect(promptLine(prompt, '父亲的旧信')).toContain('目标第3–8章')
    expect(promptLine(prompt, '父亲的旧信')).not.toMatch(/本章到期|已逾期/)
  })

  it('injects relevant threads into the first chapter too', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('首章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      wordsTarget: 500,
      narrativeThreads: [threadView(1, '青铜钥匙', 1, 1)],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(promptLine(prompt, '青铜钥匙')).toContain('本章到期')
  })

  it('says relevant threads were left out when none of them fits the thread block length', async () => {
    const runtime = fakeRuntime(() => outcome('新章正文。'.repeat(125), 'stop'))
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      wordsTarget: 500,
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [{ ...threadView(1, '青铜钥匙', 1, 2), authorIntent: '钥匙'.repeat(600) }],
    })

    await command.execute({ step: {}, context, callbacks })

    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('相关活跃叙事线索 1 条都超出长度上限'))
  })

  it('skips an overlong thread line and still injects the shorter due thread after it', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      wordsTarget: 500,
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [
        { ...threadView(1, '青铜钥匙', 1, 2), authorIntent: '钥匙'.repeat(600) },
        threadView(2, '父亲的旧信', 3, 5),
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(promptLine(prompt, '父亲的旧信')).toContain('本章到期')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('已加载相关活跃叙事线索（1 条；另有 1 条'))
  })

  it('says the thread block was left out when the optional material budget has no room for it', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      wordsTarget: 500,
      characters: ['林岚'],
      characterCards: [{ name: '林岚', role: 'protagonist', personality: '谨慎'.repeat(18_000), currentState: {} }],
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [threadView(1, '青铜钥匙', 1, 2)],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).not.toContain('【当前相关活跃叙事线索】')
    expect(promptLine(prompt, '青铜钥匙')).toBe('')
    expect(prompt).toContain('- 本章推进或回收：青铜钥匙（已逾期 3 章；作者意图：青铜钥匙要有交代。）')
    expect(callbacks.log).not.toHaveBeenCalledWith(expect.stringContaining('已加载相关活跃叙事线索'))
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('相关活跃叙事线索（1 条）被可选材料预算省掉'))
  })

  it('lists at most six due or overdue threads as hard tasks, longest overdue first, and skips a broken range', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 6,
      wordsTarget: 500,
      previousFinalizedContent: '第五章定稿原文。',
      narrativeThreads: [
        threadView(1, '坏区间', 5, 3),
        threadView(2, '雨夜来信', 4, 6),
        threadView(3, '区间线索', 5, 9),
        ...Array.from({ length: 7 }, (_, index) => threadView(4 + index, `逾期线索${index + 1}`, 1, 5 - (index % 5))),
      ],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    const tasks = prompt.split('\n').filter(line => line.startsWith('- 本章推进或回收：'))
    expect(tasks.map(line => /：(\S+?)（/u.exec(line)?.[1])).toEqual(['逾期线索5', '逾期线索4', '逾期线索3', '逾期线索2', '逾期线索7', '逾期线索1'])
    expect(tasks[0]).toContain('已逾期 5 章')
    expect(prompt).not.toContain('本章推进或回收：坏区间')
    expect(prompt).not.toContain('本章推进或回收：区间线索')
    expect(prompt).not.toContain('本章推进或回收：雨夜来信')
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('本章硬任务线索 6 条；另有 2 条到期或逾期线索本次未列入'))
  })

  it('writes no thread task when no thread is due or overdue', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const { context, callbacks, command } = setup({
      runtime,
      chapterNumber: 5,
      wordsTarget: 500,
      previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [threadView(1, '区间线索', 3, 8)],
    })

    await command.execute({ step: {}, context, callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(promptLine(prompt, '区间线索')).not.toBe('')
    expect(prompt).not.toContain('本章推进或回收')
  })

  it.each([
    { writingLanguage: 'zh-CN' as const, rule: '【伏笔线索任务】', wrongClaim: '已到期或逾期' },
    { writingLanguage: 'en-US' as const, rule: '[Narrative thread tasks]', wrongClaim: 'are due or overdue' },
  ])('$writingLanguage: an author-assigned thread is not described as due or overdue, and still must change', async ({ writingLanguage, rule, wrongClaim }) => {
    const promptFor = async (narrativeThreads: NarrativeThreadView[]) => {
      let observedTask: GenerationTask | undefined
      const runtime = fakeRuntime((_attempt, task) => {
        observedTask = task
        return outcome('新章正文。'.repeat(125), 'stop')
      })
      const { context, callbacks, command } = setup({ runtime, chapterNumber: 5, wordsTarget: 500, writingLanguage,
        previousFinalizedContent: '第四章定稿原文。', narrativeThreads })
      await command.execute({ step: {}, context, callbacks })
      const prompt = observedTask?.messages.map(message => message.content).join('\n') ?? ''
      return prompt.split('\n').find(line => line.startsWith(rule)) ?? ''
    }
    const assigned = { ...threadView(1, '区间线索', 3, 8), assignments: [{ chapterNumber: 5, kind: 'advance' as const, note: '' }] }

    const assignedRule = await promptFor([assigned])
    const dueRule = await promptFor([threadView(2, '青铜钥匙', 1, 5)])

    expect(assignedRule).not.toBe('')
    expect(assignedRule).not.toContain(wrongClaim)
    expect(dueRule).toBe(assignedRule)
  })

  it('tells the author when threads cannot be read, so the chapter is written without thread tasks knowingly', async () => {
    let observedTask: GenerationTask | undefined
    const runtime = fakeRuntime((_attempt, task) => {
      observedTask = task
      return outcome('新章正文。'.repeat(125), 'stop')
    })
    const f = setup({ runtime, chapterNumber: 5, wordsTarget: 500, previousFinalizedContent: '第四章定稿原文。',
      narrativeThreads: [threadView(1, '青铜钥匙', 1, 2)] })
    const original = f.invoke.getMockImplementation()!
    f.invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:narrative-thread-list-relevant') throw new Error('SQLITE_BUSY')
      return original(channel, ...args)
    })

    await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })

    const prompt = observedTask?.messages.find(message => message.role === 'user')?.content ?? ''
    expect(prompt).not.toContain('本章推进或回收')
    expect(f.callbacks.log).toHaveBeenCalledWith(expect.stringContaining('伏笔线索没能读取'))
  })

  describe('冻结的线索硬任务在主进程开跑与恢复之间不变', () => {
    const frozenTask = { planId: 1, title: '青铜钥匙', authorIntent: '青铜钥匙要有交代。', schedule: { kind: 'due' } }
    const chapterInfoText = (threadTasks?: unknown[]) => JSON.stringify({ chapterNumber: 1, title: '第一章', role: '开端',
      purpose: '建立冲突', characters: [], keyEvents: '开端', ...(threadTasks ? { threadTasks } : {}) })
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const sentChapterInfos = (invoke: ReturnType<typeof vi.fn>) => invoke.mock.calls.flatMap(([, ...args]) => args.flatMap(arg => {
      const inputs = (arg as { authorInputs?: Array<{ id: string; text: string }> } | null)?.authorInputs
      return inputs?.filter(input => input.id === 'draft:chapter-info').map(input => input.text) ?? []
    }))

    it('新开写把到期线索冻结进 draft:chapter-info，准备上下文与开跑请求逐字一致', async () => {
      const f = setup({ runtime: fakeOutcomes(), wordsTarget: 900, mainDefault: true, narrativeThreads: [threadView(1, '青铜钥匙', 1, 1)] })
      f.context.generationModelId = '合成模型'
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:begin') throw new Error('STOP_AFTER_BEGIN')
        return original(channel, ...args)
      })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).rejects.toThrow('STOP_AFTER_BEGIN')
      const sent = sentChapterInfos(f.invoke)
      expect(sent.length).toBeGreaterThanOrEqual(2)
      expect(new Set(sent)).toEqual(new Set([chapterInfoText([frozenTask])]))
      expect(f.callbacks.log).toHaveBeenCalledWith(expect.stringContaining('本章硬任务线索 1 条'))
    })

    it('开写后作者才延后：恢复仍按冻结的任务写，线索现状不进合同', async () => {
      const assignedTask = { ...frozenTask, schedule: { kind: 'assigned' } }
      const deferredNow = { ...threadView(1, '青铜钥匙', 1, 1), assignments: [{ chapterNumber: 4, kind: 'resolve' as const, note: '写第 1 章时延后' }] }
      const { f, continuationPrompts } = resumeFixture([assignedTask], [deferredNow])
      await f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
      expect(continuationPrompts.length).toBeGreaterThan(0)
      expect(continuationPrompts.join('\n')).toContain('- 本章推进或回收：青铜钥匙（作者指定本章推进；作者意图：青铜钥匙要有交代。）')
      expect(new Set(sentChapterInfos(f.invoke))).toEqual(new Set())
    })

    function resumeFixture(recordedTasks: unknown[] | undefined, currentThreads: NarrativeThreadView[], timeline: { recorded?: string; nodes?: ContinuityNode[] } = {}) {
      const handle: MainGenerationRunHandle = { projectId: 'generation-runtime', epoch: 'lease-generation-runtime', rootActionId: '原根', runId: '原正文' }
      const f = setup({ runtime: fakeOutcomes(), mainDefault: true, resumeHandle: handle, wordsTarget: 900, narrativeThreads: currentThreads,
        threadTasks: recordedTasks, characters: ['林岚'], continuityNodes: timeline.nodes,
        characterCards: [{ name: '林岚', characterId: 'lin', role: 'protagonist', relationships: [{ target: '周砚', relation: '档案里的关系' }], currentState: {} }] })
      f.context.generationModelId = '合成模型'
      const seed = '潮'.repeat(500)
      const addition = `${'灯'.repeat(500)}。`
      const expected = composeDraftVisibleContinuation(seed, addition, DRAFT_VISIBLE_TEXT_VERSION)
      const view: MainGenerationRunView = { handle, status: 'running', nonReplayable: false, artifacts: [] }
      const continuationPrompts: string[] = []
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'generation:read') return view
        if (channel === 'generation:read-context') return { draftSave: { kind: 'absent' }, handle, operation: 'chapter-draft', chapterNumber: 1,
          authorInputs: [
            { id: 'draft:chapter-info', text: JSON.stringify({ ...JSON.parse(chapterInfoText(recordedTasks)), characters: ['林岚'] }) },
            { id: 'draft:author-config', text: JSON.stringify(useProjectStore.getState().currentProject!.novelConfig) },
            { id: 'draft:target-units', text: '900' },
            ...(timeline.recorded ? [{ id: 'draft:character-timeline', text: timeline.recorded }] : []),
          ], selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
          knowledgeSnapshot: { version: 1, state: 'empty', storageState: 'absent', query: '第一章 开端', topK: 5, canonicalRevision: null, documentsRevision: null, items: [] },
          composition: { algorithm: DRAFT_VISIBLE_TEXT_VERSION, text: seed, textHash: hash(seed), artifactIds: ['原片'], sources: [] },
          lastCompositionFinishReason: 'length', attemptedPurposes: ['chapter-draft'] }
        if (channel === 'generation:execute') {
          const task = (args[0] as { task: GenerationTask }).task
          expect(task.purpose).toBe('chapter-draft-continuation')
          continuationPrompts.push(task.messages.map(message => message.content).join('\n'))
          const result = outcome(addition, 'stop')
          result.receipt.visibleArtifact = { artifactId: '续片', attemptId: '续请求', revision: 1, textHash: hash(addition) }
          return { outcome: result, run: view }
        }
        if (channel === 'generation:compose-visible')
          return { algorithm: DRAFT_VISIBLE_TEXT_VERSION, artifactIds: ['原片', '续片'], text: expected, textHash: hash(expected), sources: [] }
        if (channel === 'generation:commit-draft') return { success: true, id: 18, version: 1, content: expected, contentHash: hash(expected) }
        return original(channel, ...args)
      })
      return { f, expected, continuationPrompts }
    }

    const laterNode: ContinuityNode = { eventId: '新节点', subjectId: 'lin', subjectName: '林岚', value: '开跑后才写的状态', effectiveChapter: 1, aspect: 'location',
      provenance: { kind: 'author', operationId: 'op' }, draftId: null, seq: 1, quote: null }

    it('恢复时用开跑时记下的人物时间线，之后追加的节点不进提示', async () => {
      const recorded = JSON.stringify({ lin: ['作者设定（自第1章起）位置：开跑时的码头'] })
      const { f, expected, continuationPrompts } = resumeFixture([frozenTask], [], { recorded, nodes: [laterNode] })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts).toHaveLength(1)
      expect(continuationPrompts[0]).toContain('作者设定（自第1章起）位置：开跑时的码头')
      expect(continuationPrompts[0]).not.toContain('开跑后才写的状态')
      expect(continuationPrompts[0]).not.toContain('档案里的关系')
      expect(f.invoke.mock.calls.filter(([channel]) => channel === 'generation:prepare-draft-context')).toHaveLength(0)
      expect(f.invoke.mock.calls.filter(([channel]) => channel === 'db:character-roster-read')).toHaveLength(1)
    })

    it.each([
      ['名册待修复', async () => ({ status: 'inconsistent', entries: [] })],
      ['名册读取失败', async () => { throw new Error('SQLITE_BUSY') }],
    ])('记录里有人物时间线而%s时拒绝恢复，不换上下文续写', async (_label, readRoster) => {
      const recorded = JSON.stringify({ lin: ['作者设定（自第1章起）位置：开跑时的码头'] })
      const { f, continuationPrompts } = resumeFixture([frozenTask], [], { recorded })
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => channel === 'db:character-roster-read' ? readRoster() : original(channel, ...args))
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }))
        .rejects.toThrow('GENERATION_DRAFT_RECOVERY_AUTHOR_INPUT_CHANGED')
      expect(continuationPrompts).toHaveLength(0)
    })

    it('升级前开跑的运行没有记录时间线，名册读取失败时仍按原样恢复', async () => {
      const { f, expected, continuationPrompts } = resumeFixture([frozenTask], [])
      const original = f.invoke.getMockImplementation()!
      f.invoke.mockImplementation(async (channel, ...args) => {
        if (channel === 'db:character-roster-read') throw new Error('SQLITE_BUSY')
        return original(channel, ...args)
      })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts).toHaveLength(1)
    })

    it('升级前开跑的运行没有记录时间线，恢复时沿用档案原来的行', async () => {
      const { f, expected, continuationPrompts } = resumeFixture([frozenTask], [], { nodes: [laterNode] })
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts[0]).toContain('relationship: 周砚 (档案里的关系)')
      expect(continuationPrompts[0]).not.toContain('开跑后才写的状态')
    })

    it('恢复时沿用记录里的冻结任务；开写后线索已被标为回收，续写仍按冻结任务', async () => {
      const { f, expected, continuationPrompts } = resumeFixture([frozenTask], [])
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts).toHaveLength(1)
      expect(continuationPrompts[0]).toContain('- 本章推进或回收：青铜钥匙（本章到期；作者意图：青铜钥匙要有交代。）')
    })

    it('恢复时线索块与开写时一样列出冻结任务的线索，续写提示不因冻结而变形', async () => {
      const { f, expected, continuationPrompts } = resumeFixture([frozenTask],
        [threadView(1, '青铜钥匙', 1, 1), threadView(2, '雨夜来信', 1, 1)])
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts).toHaveLength(1)
      expect(continuationPrompts[0]).toContain('- 本章推进或回收：青铜钥匙（本章到期；作者意图：青铜钥匙要有交代。）')
      expect(promptLine(continuationPrompts[0]!, '青铜钥匙')).not.toBe('')
      expect(promptLine(continuationPrompts[0]!, '雨夜来信')).not.toBe('')
    })

    it('记录里的任务格式坏了就拒绝续写，不带着坏数据发请求', async () => {
      const { f, continuationPrompts } = resumeFixture([{ planId: 1, title: '青铜钥匙', authorIntent: '交代。', schedule: { kind: 'later' } }], [])
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks }))
        .rejects.toThrow('GENERATION_DRAFT_RECOVERY_AUTHOR_INPUT_CHANGED')
      expect(continuationPrompts).toHaveLength(0)
    })

    it('旧记录没有冻结任务时照常恢复，不按现在的计划补任务', async () => {
      const { f, expected, continuationPrompts } = resumeFixture(undefined, [threadView(1, '青铜钥匙', 1, 1)])
      await expect(f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })).resolves.toBe(expected)
      expect(continuationPrompts).toHaveLength(1)
      expect(continuationPrompts[0]).not.toContain('本章推进或回收')
    })
  })

  it('previews only authored text before completion and reconciles to the persisted terminal draft', async () => {
    let resolveAttempt: ((value: GenerationOutcome) => void) | undefined
    let streamChunk: ((chunk: string) => void) | undefined
    const runtime = fakeRuntime((_attempt, _task, options) => {
      streamChunk = (options as { onChunk?: (chunk: string) => void } | undefined)?.onChunk
      return new Promise<GenerationOutcome>(resolve => { resolveAttempt = resolve })
    })
    const setupResult = setup({ runtime })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })

    const execution = setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })
    await vi.waitFor(() => expect(streamChunk).toBeTypeOf('function'))

    streamChunk!('<thi')
    streamChunk!('nk>不得展示的推理')
    streamChunk!('</thi')
    streamChunk!('nk>\n林岚推开门。')

    expect(replaceText).toHaveBeenLastCalledWith('林岚推开门。')
    expect(JSON.stringify(replaceText.mock.calls)).not.toContain('不得展示的推理')

    resolveAttempt!(outcome(`${'终稿正文'.repeat(1250)}。`, 'stop'))
    await execution

    const persisted = setupResult.invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    const persistedText = (persisted?.[1] as { content: string }).content
    expect(replaceText).toHaveBeenLastCalledWith(persistedText)
  })

  it('bounds provisional renders for a burst of small chunks and still reconciles the terminal draft', async () => {
    let resolveAttempt: ((value: GenerationOutcome) => void) | undefined
    let streamChunk: ((chunk: string) => void) | undefined
    const runtime = fakeRuntime((_attempt, _task, options) => {
      streamChunk = (options as { onChunk?: (chunk: string) => void } | undefined)?.onChunk
      return new Promise<GenerationOutcome>(resolve => { resolveAttempt = resolve })
    })
    const setupResult = setup({ runtime })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })

    const execution = setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })
    await vi.waitFor(() => expect(streamChunk).toBeTypeOf('function'))

    for (let index = 0; index < 12_000; index += 1) streamChunk!('文')

    expect(replaceText.mock.calls.length).toBeLessThanOrEqual(2)

    const terminalDraft = `${'终稿正文'.repeat(1250)}。`
    resolveAttempt!(outcome(terminalDraft, 'stop'))
    await execution

    const persisted = setupResult.invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    const persistedText = (persisted?.[1] as { content: string }).content
    expect(replaceText).toHaveBeenLastCalledWith(persistedText)
  })

  it('bounds continuation renders for a burst of small chunks and keeps the accepted continuation', async () => {
    let resolveContinuation: ((value: GenerationOutcome) => void) | undefined
    let streamContinuation: ((chunk: string) => void) | undefined
    const initialDraft = '初'.repeat(4000)
    const runtime = fakeRuntime((attempt, _task, options) => {
      if (attempt === 1) return outcome(initialDraft, 'length', 1)
      streamContinuation = (options as { onChunk?: (chunk: string) => void } | undefined)?.onChunk
      return new Promise<GenerationOutcome>(resolve => { resolveContinuation = resolve })
    })
    const setupResult = setup({ runtime })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })

    const execution = setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })
    await vi.waitFor(() => expect(streamContinuation).toBeTypeOf('function'))
    const callsBeforeContinuation = replaceText.mock.calls.length

    for (let index = 0; index < 12_000; index += 1) streamContinuation!('续')

    expect(replaceText.mock.calls.length - callsBeforeContinuation).toBeLessThanOrEqual(2)

    const terminalContinuation = `${'续'.repeat(1000)}。`
    resolveContinuation!(outcome(terminalContinuation, 'stop', 2))
    await execution

    const persisted = setupResult.invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    expect((persisted?.[1] as { content: string }).content).toBe(
      `${initialDraft}\n\n${terminalContinuation}`,
    )
  })

  it('keeps provisional text as a recovery candidate after a failed attempt and ignores late chunks', async () => {
    let lateChunk: ((chunk: string) => void) | undefined
    const runtime = fakeRuntime((_attempt, _task, options) => {
      lateChunk = (options as { onChunk?: (chunk: string) => void } | undefined)?.onChunk
      lateChunk?.('不会落盘的正文')
      throw new Error('provider disconnected')
    })
    const setupResult = setup({ runtime })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })

    await expect(setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })).rejects.toThrow('provider disconnected')

    expect(replaceText).toHaveBeenLastCalledWith('不会落盘的正文')
    lateChunk?.('晚到的正文')
    expect(replaceText).toHaveBeenLastCalledWith('不会落盘的正文')
    expect(JSON.stringify(replaceText.mock.calls)).not.toContain('晚到的正文')
    expect(setupResult.invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({ visibleText: '不会落盘的正文' }),
      expect.anything(),
      expect.anything(),
    )
    expectNoDraftPersistence(setupResult.invoke)
  })

  it('preserves the accepted preview after persistence even if a later draft-list refresh fails', async () => {
    const terminalDraft = `${'已持久化正文'.repeat(800)}。`
    const runtime = fakeOutcomes(outcome(terminalDraft, 'stop'))
    const setupResult = setup({ runtime })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })
    const draftListRefresh = vi.spyOn(useDraftStore.getState(), 'loadAllDrafts').mockRejectedValue(new Error('refresh failed'))

    await setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })

    const persisted = setupResult.invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    const persistedText = (persisted?.[1] as { content: string }).content
    expect(draftListRefresh).toHaveBeenCalled()
    expect(replaceText).toHaveBeenLastCalledWith(persistedText)
    expect(replaceText).not.toHaveBeenLastCalledWith('')
  })

  it('does not locally reject a 30K prompt when lease context evidence is unknown', async () => {
    const completeWithLease = vi.fn<CompletionPort['complete']>(async request => {
      void request
      return { content: `${'正文'.repeat(2500)}。`, finishReason: 'stop' }
    })
    const fake = fakeRuntimeDependencies(completeWithLease, {
      ...leaseReceipt().capabilityEvidence,
      source: {
        contextWindowTokens: 'unknown',
        maxOutputTokens: 'user-operational-cap',
        featureFlags: 'unknown',
      },
      contextWindowTokens: null,
      maxOutputTokens: 8192,
    })
    const createRuntime = vi.fn<GenerateDraftCommandDependencies['createRuntime']>(options => fake.createRuntime(options))
    const runtime = { createRuntime, complete: vi.fn(), execute: vi.fn(), close: vi.fn() }
    const { context, callbacks, command } = setup({
      runtime,
      premise: '设定'.repeat(15_000),
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('正文')

    expect(completeWithLease).toHaveBeenCalledTimes(2)
    const physicalRequest = completeWithLease.mock.calls[0]![0]
    const promptChars = physicalRequest.messages.reduce((sum, message) => sum + message.content.length, 0)
    expect(promptChars).toBeGreaterThan(30_000)
    expect(completeWithLease.mock.calls[0]?.[0].plan.maxOutputTokens).toBe(8192)
  })

  it('accepts exactly 70% of the target without requesting a continuation', async () => {
    const runtime = fakeOutcomes(outcome('正'.repeat(1400), 'stop', 1))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 2000,
      wordsTarget: 2000,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toHaveLength(1400)

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft'])
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: '正'.repeat(1400), wordCount: 1400 }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('continues a 1399-unit result before persisting the completed draft', async () => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(1399), 'stop', 1),
      outcome('续', 'stop', 2),
    )
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 2000,
      wordsTarget: 2000,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')

    expect(runtime.execute).toHaveBeenCalledOnce()
    expect(runtime.complete).toHaveBeenCalledTimes(2)
    expect(runtime.complete.mock.calls[1]?.[0]).toMatchObject({
      purpose: 'chapter-draft-continuation',
      output: 'visible-text',
    })
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: expect.stringContaining('续') }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('persists the same draft-unit count used by generation thresholds', async () => {
    const draft = `${'chapter prose '.repeat(450).trim()}.`
    const runtime = fakeOutcomes(outcome(draft, 'stop'))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      wordsTarget: 900,
    })

    await command.execute({ step: {}, context, callbacks })

    const persisted = invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    expect(persisted?.[1]).toMatchObject({
      wordCount: countDraftUnits((persisted?.[1] as { content: string }).content),
    })
    expect(runtime.complete).toHaveBeenCalledOnce()
  })

  it('persists exactly the 2600-unit upper bound without length repair', async () => {
    const draft = '正'.repeat(2600)
    const runtime = fakeOutcomes(outcome(draft, 'stop'))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 2000,
      wordsTarget: 2000,
    })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(draft)

    expect(runtime.complete).toHaveBeenCalledOnce()
    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft'])
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: draft, wordCount: 2600 }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('stores a 2601-unit length result as a recovery candidate after one failed condense request', async () => {
    const draft = '正'.repeat(2601)
    const runtime = fakeOutcomes(outcome(draft, 'length'), outcome('', 'unknown', 2))
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 2000,
      wordsTarget: 2000,
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('尚未完整生成')

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(invoke).toHaveBeenCalledWith(
      'db:recovery-candidate-record',
      expect.objectContaining({
        visibleText: draft,
        failureCode: 'GENERATION_FAILED',
      }),
      expect.anything(),
      expect.anything(),
    )
    expect(callbacks.replaceText).toHaveBeenLastCalledWith(draft)
    expectNoDraftPersistence(invoke)
  })

  it.each([1350, 1400, 1450])('saves all %i units after one condense of a complete 1400-unit draft targeting 1000', async units => {
    const draft = `${'长'.repeat(1400)}。`
    const condensed = `${'缩'.repeat(units)}。`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome(condensed, 'stop', 2))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsPerChapter: 1000, wordsTarget: 1000 })
    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)
    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({ content: condensed, wordCount: units }), expect.anything(), expect.anything())
    expect(callbacks.log).toHaveBeenLastCalledWith(expect.stringContaining('字数超过约定'))
    expect(callbacks.replaceText).toHaveBeenLastCalledWith(condensed)
    expect(invoke.mock.calls.some(([channel]) => channel === 'generation:pause')).toBe(false)
  })

  it.each(['GENERATION_PROVIDER_FAILED', 'GENERATION_CONTEXT_LENGTH_EXCEEDED', 'GENERATION_SOURCE_CHANGED', 'CANCELLED'] as const)('handles a thrown %s during the single condense without hiding integrity errors', async code => {
    const draft = `${'长'.repeat(1400)}。`
    const runtime = fakeRuntime(attempt => {
      if (attempt === 1) return outcome(draft, 'stop', 1)
      throw Object.assign(new Error(code), { code })
    })
    const { invoke, context, callbacks, command } = setup({ runtime, wordsPerChapter: 1000, wordsTarget: 1000 })
    const result = command.execute({ step: {}, context, callbacks })
    if (code === 'GENERATION_PROVIDER_FAILED' || code === 'GENERATION_CONTEXT_LENGTH_EXCEEDED') await expect(result).resolves.toBe(draft)
    else {
      await expect(result).rejects.toThrow(code)
      expectNoDraftPersistence(invoke)
    }
    expect(runtime.complete).toHaveBeenCalledTimes(2)
  })

  it('rescues an overlength LENGTH draft only with a complete shorter STOP replacement', async () => {
    const condensed = `${'缩'.repeat(1350)}。`
    const runtime = fakeOutcomes(outcome('长'.repeat(1400), 'length', 1), outcome(condensed, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, wordsPerChapter: 1000, wordsTarget: 1000 })
    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)
    expect(runtime.complete).toHaveBeenCalledTimes(2)
  })

  it('condenses an over-limit draft once and persists the in-range revision', async () => {
    const draft = `${'长'.repeat(2700)}。`
    const condensed = `${'缩'.repeat(2000)}。`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome(`<think>压缩</think>${condensed}`, 'stop', 2))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsPerChapter: 2000, wordsTarget: 2000,
      globalGuidance: '压缩全局要求哨兵', writingStyle: '压缩文风哨兵', keyEvents: '压缩必需事件哨兵' })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-condense'])
    const condenseTask = runtime.complete.mock.calls[1]![0]
    expect(condenseTask).toMatchObject({ output: 'visible-text', reasoningStage: 'drafting',
      budgetDemand: { kind: 'draft-units', requestedUnits: 2000, segmentable: false } })
    const condensePrompt = condenseTask.messages.at(-1)!.content
    expect(condensePrompt).toContain('1400–2600')
    expect(condensePrompt).toContain('目标 2000 字（按汉字计，不含标点）；请写到约 1700–2000 字。2600 字是参考上限')
    expect(condensePrompt).toContain('【篇幅现状】待压缩正文当前约 2700 字，超出上限。请压缩到约 1780 字（参考上限 2100 字），即删去约 920 字，约占全文 34%。')
    const order = ['【篇幅现状】', '【硬性要求】', '【本章蓝图】', '【全局写作要求】\n压缩全局要求哨兵', '【文风要求】\n压缩文风哨兵', '【文风适用边界】',
      '【小说配置事实】', '【作者资料（保留原文', '- 必需事件: 压缩必需事件哨兵', '【本章篇幅合同】', '【待压缩正文】']
      .map(marker => condensePrompt.indexOf(marker))
    expect(order.every(index => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
    const zhPrecedence = FINALIZED_FACT_PRECEDENCE['zh-CN']
    const zhRule = condenseTask.messages[0]!.content
    expect(zhRule).toContain('可以写与既有事实相容的新行动和结果；普通无代价情节无需增加代价。')
    expect(zhRule).not.toContain(zhPrecedence.timeRuleStart)
    expect(zhRule.split(zhPrecedence.heading)).toHaveLength(2)
    expect(condensePrompt).not.toContain(zhPrecedence.heading)
    for (const text of ['压缩全局要求哨兵', '压缩文风哨兵', '压缩必需事件哨兵', draft]) expect(zhRule).not.toContain(text)
    expect(condensePrompt.endsWith(`【待压缩正文】\n${draft}`)).toBe(true)
    expect(invoke).toHaveBeenCalledWith(
      'db:draft-create',
      expect.objectContaining({ content: condensed, wordCount: 2000 }),
      expect.anything(),
      expect.anything(),
    )
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:recovery-candidate-record')).toBe(false)
    expect(callbacks.replaceText).toHaveBeenLastCalledWith(condensed)
  })

  it('localizes the condense revision prompt for English manuscripts', async () => {
    const draft = `${'word '.repeat(1200).trim()}.`
    const condensed = `${'short '.repeat(900).trim()}.`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome(condensed, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, writingLanguage: 'en-US', wordsTarget: 900 })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)

    const condensePrompt = runtime.complete.mock.calls[1]![0].messages.at(-1)!.content
    expect(condensePrompt).toContain('between 630 and 1170 words')
    expect(condensePrompt).toContain('[Chapter length contract]')
    expect(condensePrompt).toContain('[Current length] The manuscript to condense is about 1200 words, above the ceiling. Condense it to about 801 words (reference maximum 945 words), which means cutting about 399 words, roughly 33% of the text.')
    const order = ['[Current length]', '[Requirements]', '[Current chapter blueprint]', '[Project-wide writing guidance]', '[Writing style]', '[Novel configuration facts]',
      '[Author material (verbatim', '[Chapter length contract]', '[Manuscript to condense]'].map(marker => condensePrompt.indexOf(marker))
    expect(order.every(index => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((left, right) => left - right))
    const enPrecedence = FINALIZED_FACT_PRECEDENCE['en-US']
    const enRule = runtime.complete.mock.calls[1]![0].messages[0]!.content
    expect(enRule).toContain('New actions and outcomes consistent with established facts are allowed. Ordinary events need no added cost.')
    expect(enRule).not.toContain(enPrecedence.timeRuleStart)
    expect(enRule.split(enPrecedence.heading)).toHaveLength(2)
    expect(condensePrompt).not.toContain(enPrecedence.heading)
    expect(condensePrompt).not.toContain('【')
  })

  it.each([
    { uiLocale: 'zh-CN' as const, continued: '  自动续写第 1 段：当前约 1000/2000 词', saved: '草稿已自动入库保存为版本 v1（1900 词）' },
    { uiLocale: 'en-US' as const, continued: '  Auto-continuation 1: currently about 1000/2000 words', saved: 'Draft saved automatically as version v1 (1900 words)' },
  ])('counts English manuscripts in words in the $uiLocale continuation and save logs', async ({ uiLocale, continued, saved }) => {
    const runtime = fakeOutcomes(outcome('word '.repeat(1000).trim(), 'stop', 1), outcome(` ${'more '.repeat(900).trim()}.`, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, writingLanguage: 'en-US', uiLocale, wordsPerChapter: 2000, wordsTarget: 2000 })

    await command.execute({ step: {}, context, callbacks })

    const logs = vi.mocked(callbacks.log).mock.calls.flat()
    expect(logs).toContain(continued)
    expect(logs).toContain(saved)
  })

  it('counts English manuscripts in words in the Chinese condense and overlength logs', async () => {
    const draft = `${'word '.repeat(1400).trim()}.`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome('', 'unknown', 2))
    const { context, callbacks, command } = setup({ runtime, writingLanguage: 'en-US', wordsPerChapter: 1000, wordsTarget: 1000 })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(draft)

    const logs = vi.mocked(callbacks.log).mock.calls.flat()
    expect(logs).toContain('  正文约 1400 词，超出参考上限 1300 词，执行唯一一次压缩修订')
    expect(callbacks.log).toHaveBeenLastCalledWith('第1章词数超过约定')
  })

  it('counts English manuscripts in words when a too-short draft is rejected in Chinese', async () => {
    const runtime = fakeRuntime(() => outcome('Too short.', 'stop'))
    const { context, callbacks, command } = setup({ runtime, writingLanguage: 'en-US', wordsTarget: 500 })

    await expect(command.execute({ step: { id: 'draft-step' }, context, callbacks }))
      .rejects.toThrow(/正文仅约 \d+\/500 词，明显未达到章节目标，结果未保存。请提高最大输出 Tokens、降低本章目标词数，/u)
  })

  it.each([
    { label: 'target 900 with a 1300-unit draft', target: 900, draftUnits: 1300, condensedUnits: 850, aim: 801, ceil: 945, cut: 499, percent: 38 },
    { label: 'the minimum target 100 with a 140-unit draft', target: 100, draftUnits: 140, condensedUnits: 100, aim: 89, ceil: 105, cut: 51, percent: 36 },
  ])('states the current length, aim, ceiling and cut in the zh condense prompt: $label', async ({ target, draftUnits, condensedUnits, aim, ceil, cut, percent }) => {
    const draft = `${'长'.repeat(draftUnits)}。`
    const condensed = `${'缩'.repeat(condensedUnits)}。`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome(condensed, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, wordsTarget: target })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(condensed)

    const condensePrompt = runtime.complete.mock.calls[1]![0].messages.at(-1)!.content
    const block = `【篇幅现状】待压缩正文当前约 ${draftUnits} 字，超出上限。请压缩到约 ${aim} 字（参考上限 ${ceil} 字），即删去约 ${cut} 字，约占全文 ${percent}%。做法：逐段压缩，每段都删减描写、重复动作和心理，不要只删某一段。`
    expect(condensePrompt).toContain(`${block}\n\n【硬性要求】`)
    expect(condensePrompt.indexOf('【篇幅现状】')).toBeGreaterThan(condensePrompt.indexOf('请把下面的本章正文压缩修订到可接受篇幅内'))
  })

  it.each([
    { label: 'below the minimum', text: `${'缩'.repeat(600)}。`, finishReason: 'stop' as const },
    { label: 'truncated', text: `${'缩'.repeat(1000)}`, finishReason: 'length' as const },
    { label: 'unknown completion', text: '', finishReason: 'unknown' as const },
  ])('retains the complete original when the single condense revision is $label', async ({ text, finishReason }) => {
    const draft = `${'长'.repeat(1400)}。`
    const runtime = fakeOutcomes(outcome(draft, 'stop', 1), outcome(text, finishReason, 2))
    const { invoke, context, callbacks, command } = setup({ runtime, wordsPerChapter: 1000, wordsTarget: 1000 })
    await expect(command.execute({ step: {}, context, callbacks })).resolves.toBe(draft)
    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-condense'])
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({ content: draft, wordCount: 1400 }), expect.anything(), expect.anything())
    expect(callbacks.replaceText).toHaveBeenLastCalledWith(draft)
    expect(callbacks.log).toHaveBeenLastCalledWith('第1章字数超过约定')
  })

  it('does not request a condense revision for a short draft that is continued into range', async () => {
    const runtime = fakeOutcomes(outcome('初'.repeat(1000), 'stop', 1), outcome(`${'续'.repeat(900)}。`, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, wordsPerChapter: 2000, wordsTarget: 2000 })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-continuation'])
  })

  it('continues a length result even after it has crossed 80%', async () => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(5000), 'length', 1),
      outcome(`${'续'.repeat(800)}。`, 'stop', 2),
    )
    const { context, callbacks, command } = setup({ runtime, wordsPerChapter: 6000 })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')
    expect(runtime.complete).toHaveBeenCalledTimes(2)
  })

  it('asks a below-target continuation for the remaining units under the reference maximum and repeats the length contract', async () => {
    const runtime = fakeOutcomes(outcome(`${'初'.repeat(1000)}。`, 'stop', 1), outcome(`${'续'.repeat(900)}。`, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, wordsPerChapter: 2000, wordsTarget: 2000 })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')

    const continuation = runtime.complete.mock.calls[1]![0]
    expect(continuation).toMatchObject({ purpose: 'chapter-draft-continuation', budgetDemand: { requestedUnits: 1000 } })
    const prompt = continuation.messages.at(-1)!.content
    expect(prompt).toContain('- 本次续写补足约 1000 字即可，新增部分绝不超过 1600 字；接近时按本章结束状态收束，停在完整句子和自然段落末尾。')
    expect(prompt).toContain('【本章篇幅合同】\n目标 2000 字（按汉字计，不含标点）；请写到约 1700–2000 字。2600 字是参考上限')
    expect(prompt.indexOf('【本章篇幅合同】')).toBeLessThan(prompt.indexOf('【本章蓝图】'))
    expect(prompt).not.toContain('剩余约')
  })

  it.each([
    { writingLanguage: 'zh-CN' as const, initial: `${'初'.repeat(2100)}`, addition: '收束。', target: 2000,
      instruction: '- 本章已达到目标篇幅：只补完被截断的句子并收束当前场景，新增部分约 150 字以内、绝不超过 500 字，不要展开新事件。',
      contract: '【本章篇幅合同】' },
    { writingLanguage: 'en-US' as const, initial: 'word '.repeat(1000).trim(), addition: 'and the door closed.', target: 900,
      instruction: '- The chapter has reached its target length: only finish the truncated sentence and close the current scene in about 150 words or fewer, never more than 170; do not start new events.',
      contract: '[Chapter length contract]' },
  ])('limits a $writingLanguage length-truncated continuation at the target to closing the truncated sentence', async ({ writingLanguage, initial, addition, target, instruction, contract }) => {
    const runtime = fakeOutcomes(outcome(initial, 'length', 1), outcome(addition, 'stop', 2))
    const { context, callbacks, command } = setup({ runtime, writingLanguage, wordsPerChapter: target, wordsTarget: target })

    await command.execute({ step: {}, context, callbacks })

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual(['chapter-draft', 'chapter-draft-continuation'])
    const continuation = runtime.complete.mock.calls[1]![0]
    expect(continuation.budgetDemand).toMatchObject({ requestedUnits: 150 })
    const prompt = continuation.messages.at(-1)!.content
    expect(prompt).toContain(instruction)
    expect(prompt).toContain(contract)
    expect(prompt).not.toMatch(/剩余约 0|approximately 0 words/u)
  })

  it('saves a complete over-limit continuation after the single condense fails', async () => {
    const initialCandidate = `${'甲'.repeat(3200)}。`
    const continuation = `${'乙'.repeat(701)}。`
    const runtime = fakeOutcomes(
      outcome(initialCandidate, 'length', 1),
      outcome(continuation, 'stop', 2),
      outcome('', 'unknown', 3),
    )
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 3000,
      wordsTarget: 3000,
    })

    const completedDraft = `${initialCandidate}\n\n${continuation}`
    await expect(command.execute({ step: {}, context, callbacks }))
      .resolves.toBe(completedDraft)

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual([
      'chapter-draft',
      'chapter-draft-continuation',
      'chapter-draft-condense',
    ])
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({ content: completedDraft, wordCount: 3901 }), expect.anything(), expect.anything())
  })

  it('keeps an over-target length candidate visible when the shared budget cannot continue it', async () => {
    const initialCandidate = `${'甲'.repeat(3500)}。`
    const runtime = fakeRuntime((attempt) => {
      if (attempt === 1) return outcome(initialCandidate, 'length', 1)
      throw new Error('生成会话已用尽请求次数。')
    })
    const setupResult = setup({ runtime, wordsPerChapter: 3000, wordsTarget: 3000 })
    const replaceText = vi.fn()
    const callbacks = Object.assign(setupResult.callbacks, { replaceText })

    await expect(setupResult.command.execute({
      step: {},
      context: setupResult.context,
      callbacks,
    })).rejects.toThrow('生成会话已用尽请求次数')

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual([
      'chapter-draft',
      'chapter-draft-continuation',
    ])
    expect(replaceText).toHaveBeenLastCalledWith(initialCandidate)
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringContaining('已保存为项目恢复候选'))
    expectNoDraftPersistence(setupResult.invoke)
  })

  it('keeps frozen relevant state, continuity, and selected references in continuations', async () => {
    const characterStateSentinel = 'UNIQUE_ROLE_STATE_MIDDLE_SENTINEL'
    const characterProfileSentinel = 'UNIQUE_AUTHOR_PROFILE_SENTINEL'
    const continuitySentinel = 'UNIQUE_DERIVED_SUMMARY_MUST_NOT_REACH_PROVIDER'
    const finalizedEvidenceSentinel = 'UNIQUE_FINALIZED_ORIGINAL_MIDDLE_SENTINEL'
    const referenceSentinel = 'UNIQUE_SELECTED_REFERENCE_MIDDLE_SENTINEL'
    const characterCards = [
      {
        name: '林岚',
        role: 'protagonist',
        personality: characterProfileSentinel,
        currentState: {
          powerLevel: '普通人',
          location: '旧档案馆',
          physicalState: '轻伤',
          mentalState: characterStateSentinel,
          keyItems: '蓝色钥匙',
          recentEvents: '接到交接任务',
          updatedAtChapter: 1,
        },
      },
      {
        name: '周岚',
        role: 'supporting',
        currentState: { mentalState: 'IRRELEVANT_ROLE_STATE_SENTINEL' },
      },
    ]
    const sharedSetup = {
      chapterNumber: 2,
      characters: ['林岚'],
      characterCards,
      continuity: [{
        draftId: 41,
        chapterNumber: 1,
        chapterTitle: '交接',
        chapterNotes: continuitySentinel,
        facts: [{
          category: 'character-state' as const,
          entities: ['林岚'],
          statement: continuitySentinel,
          sourceChapter: 1,
          evidence: finalizedEvidenceSentinel,
        }],
      }],
      knowledgeResults: [{ fileName: 'author-notes.md', score: 0.99, text: referenceSentinel }],
    }
    const initialRuntime = fakeOutcomes(outcome(`${'首'.repeat(500)}。`, 'stop', 1))
    const initial = setup({
      runtime: initialRuntime,
      chapterNumber: 1,
      wordsTarget: 500,
      characters: sharedSetup.characters,
      characterCards,
    })
    await initial.command.execute({ step: {}, context: initial.context, callbacks: initial.callbacks })
    const initialPrompt = initialRuntime.complete.mock.calls[0]?.[0].messages
      .find(message => message.role === 'user')?.content ?? ''
    const continuationRuntime = fakeOutcomes(
      outcome('初'.repeat(100), 'length', 1),
      outcome(`${'续'.repeat(400)}。`, 'stop', 2),
    )
    const continuation = setup({
      runtime: continuationRuntime,
      wordsTarget: 500,
      ...sharedSetup,
    })
    await continuation.command.execute({ step: {}, context: continuation.context, callbacks: continuation.callbacks })
    const continuationPrompt = continuationRuntime.complete.mock.calls[1]?.[0].messages
      .find(message => message.role === 'user')?.content ?? ''

    const overTargetContinuationRuntime = fakeOutcomes(
      outcome(`${'甲'.repeat(3100)}。`, 'length', 1),
      outcome(`${'乙'.repeat(400)}。`, 'stop', 2),
    )
    const overTargetContinuation = setup({
      runtime: overTargetContinuationRuntime,
      wordsPerChapter: 3000,
      wordsTarget: 3000,
      ...sharedSetup,
    })
    await overTargetContinuation.command.execute({
      step: {},
      context: overTargetContinuation.context,
      callbacks: overTargetContinuation.callbacks,
    })
    const overTargetContinuationPrompt = overTargetContinuationRuntime.complete.mock.calls[1]?.[0].messages
      .find(message => message.role === 'user')?.content ?? ''

    for (const prompt of [initialPrompt, continuationPrompt, overTargetContinuationPrompt]) {
      expect(prompt).toContain(characterProfileSentinel)
      expect(prompt).not.toContain(characterStateSentinel)
      expect(prompt).not.toContain('IRRELEVANT_ROLE_STATE_SENTINEL')
      expect(prompt).not.toContain(continuitySentinel)
    }
    for (const prompt of [continuationPrompt, overTargetContinuationPrompt]) {
      expect(prompt).toContain(finalizedEvidenceSentinel)
      expect(prompt).toContain(referenceSentinel)
    }
    for (const runtime of [initialRuntime, continuationRuntime, overTargetContinuationRuntime]) {
      for (const [task] of runtime.complete.mock.calls) {
        for (const text of [characterProfileSentinel, finalizedEvidenceSentinel, referenceSentinel]) expect(task.messages[0]!.content).not.toContain(text)
      }
    }
  })

  it.each([
    { writingLanguage: 'zh-CN' as const, opening: '木门只能从里面打开。', middle: '铜钥匙仍由林岚保管。', ending: '她停在走廊尽头。', filler: '初', advance: '续', closing: '终' },
    { writingLanguage: 'en-US' as const, opening: 'The wooden door opens only from inside.', middle: 'Lin still holds the brass key.', ending: 'She stops at the end of the corridor.', filler: 'opening ', advance: 'advance ', closing: 'closing ' },
  ])('sends the full accumulated $writingLanguage manuscript through continuation and no-progress recovery', async ({
    writingLanguage, opening, middle, ending, filler, advance, closing,
  }) => {
    const initial = [opening, filler.repeat(1000).trim(), middle, filler.repeat(1000).trim(), ending].join('\n\n')
    const accepted = `${advance.repeat(500).trim()}。`
    const recovered = `${closing.repeat(1600).trim()}。`
    const discarded = 'DISCARDED_LOW_PROGRESS'
    const runtime = fakeOutcomes(
      outcome(`<think>HIDDEN_REASONING</think>\n${initial}\n\n未完待续`, 'stop', 1),
      outcome(accepted, 'length', 2),
      outcome(discarded, 'length', 3),
      outcome(recovered, 'stop', 4),
    )
    const { invoke, context, callbacks, command } = setup({ runtime, writingLanguage })

    await command.execute({ step: {}, context, callbacks })

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual([
      'chapter-draft',
      'chapter-draft-continuation',
      'chapter-draft-continuation',
      'chapter-draft-no-progress-recovery',
    ])
    const prompts = runtime.complete.mock.calls.slice(1).map(([task]) => task.messages[1]!.content)
    const accumulated = `${initial}\n\n${accepted}`
    for (const [index, prompt] of prompts.entries()) {
      expect(prompt).toContain(index === 0 ? initial : accumulated)
      expect(prompt).not.toContain('HIDDEN_REASONING')
      expect(prompt).not.toContain('未完待续')
      expect(prompt).not.toContain(discarded)
    }
    expect(invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({
      content: `${accumulated}\n\n${recovered}`,
    }), projectPath, expect.anything())
  })

  it('recovers once from an output-limited continuation with no visible progress and commits only the recovered draft', async () => {
    const initial = '初'.repeat(4000)
    const discarded = '初'.repeat(200)
    const recovered = `${'续'.repeat(1000)}。`
    const runtime = fakeOutcomes(
      outcome(initial, 'length', 1),
      outcome(discarded, 'length', 2),
      outcome(recovered, 'stop', 3),
    )
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks })).resolves.toContain('续')

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual([
      'chapter-draft',
      'chapter-draft-continuation',
      'chapter-draft-no-progress-recovery',
    ])
    const system = runtime.complete.mock.calls[0]![0].messages[0]!.content
    for (const [task] of runtime.complete.mock.calls) {
      expect(task.messages.map(message => message.role)).toEqual(['system', 'user'])
      expect(task.messages[0]!.content).toBe(system)
      expect(system.split('【本章执行合同】')).toHaveLength(2)
      expect(task.messages[1]!.content).not.toContain('【本章执行合同】')
    }
    expect(runtime.complete.mock.calls.map(([task]) => task.budgetDemand)).toEqual([5000, 1000, 1000].map(requestedUnits => ({
      kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits, segmentable: false,
    })))
    expect(callbacks.log).toHaveBeenCalledWith(expect.stringMatching(
      /visibleUnitsBefore=4000 candidateVisibleUnits=200 mergedDelta=0 accepted=false/u,
    ))
    const persisted = invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')
    expect((persisted?.[1] as { content: string }).content).toBe(`${initial}\n\n${recovered}`)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-create')).toHaveLength(1)
    expect(JSON.stringify(vi.mocked(callbacks.log).mock.calls)).not.toContain(discarded)
  })

  it('keeps empty context wrappers and private no-progress recovery instructions in English', async () => {
    const initial = 'opening '.repeat(4000)
    const discarded = 'opening '.repeat(200)
    const recovered = `${'advance '.repeat(1000)}.`
    const runtime = fakeOutcomes(
      outcome(initial, 'length', 1),
      outcome(discarded, 'length', 2),
      outcome(recovered, 'stop', 3),
    )
    const authorGuidance = 'Keep “夜航 Café” exactly; do not translate café.'
    const { context, callbacks, command } = setup({
      runtime,
      writingLanguage: 'en-US',
      chapterNumber: 2,
      userGuidance: authorGuidance,
      previousFinalizedContent: 'The previous chapter is finalized.',
    })

    await command.execute({ step: {}, context, callbacks })

    const prompts = runtime.complete.mock.calls.map(([task]) => (
      task.messages.find(message => message.role === 'user')?.content ?? ''
    ))
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain(authorGuidance)
    expect(prompts[0]).toContain('(no future chapter blueprints)')
    expect(prompts[0]).toContain('[Sourced history and candidates]')
    expect(prompts[0]).toContain('(no relevant knowledge-base context)')
    expect(prompts[0]).toContain('(no additional author material)')
    expect(prompts[1]).toContain('Continue the current chapter seamlessly')
    expect(prompts[2]).toContain('This is the only no-progress recovery attempt')
    const system = runtime.complete.mock.calls[0]![0].messages[0]!.content
    for (const [task] of runtime.complete.mock.calls) {
      expect(task.messages.map(message => message.role)).toEqual(['system', 'user'])
      expect(task.messages[0]!.content).toBe(system)
      expect(system.split('[Current-chapter execution contract]')).toHaveLength(2)
      expect(system).not.toContain(authorGuidance)
      expect(system).not.toContain('The previous chapter is finalized.')
      expect(task.messages[1]!.content).toContain(authorGuidance)
      expect(task.messages[1]!.content).not.toContain('[Current-chapter execution contract]')
    }
    expect(prompts.join('\n')).not.toMatch(/【(?:硬性要求|本章蓝图|后续章节大纲预告|角色状态档案|第\d+章)/u)
  })

  it('fails closed after the only no-progress recovery also makes no visible progress', async () => {
    const initial = '初'.repeat(4000)
    const runtime = fakeOutcomes(
      outcome(initial, 'length', 1),
      outcome('初'.repeat(200), 'length', 2),
      outcome('初'.repeat(300), 'length', 3),
    )
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow(/恢复请求仍未增加足够的新正文/u)

    expect(runtime.complete.mock.calls.map(([task]) => task.purpose)).toEqual([
      'chapter-draft',
      'chapter-draft-continuation',
      'chapter-draft-no-progress-recovery',
    ])
    expectNoDraftPersistence(invoke)
  })

  it('injects chapter, future blueprint, and user guidance into the semantic initial task', async () => {
    const runtime = fakeOutcomes(outcome(`${'正文'.repeat(2500)}。`, 'stop'))
    const { context, callbacks, command } = setup({
      runtime,
      blueprints: [{ chapterNumber: 2, title: '蓝门回声', keyEvents: '追查蓝色漆屑与撞击声' }],
      userGuidance: '第一章必须以潮湿灯塔开场',
    })

    const contextWithSkill = {
      ...context,
      writingSkills: Object.freeze({
        drafting: Object.freeze({
          skillId: 'user:scene-craft', name: 'Scene craft', stage: 'drafting' as const,
          source: 'user' as const, writingLanguage: 'zh-CN' as const,
          content: '用具体动作推进因果变化。', utf8Bytes: 36,
        }),
      }),
    }
    await command.execute({ step: {}, context: contextWithSkill, callbacks })

    const task = runtime.complete.mock.calls[0]?.[0] as GenerationTask
    const prompt = task.messages.find(message => message.role === 'user')?.content ?? ''
    expect(task).toMatchObject({ purpose: 'chapter-draft', output: 'visible-text' })
    expect(prompt).toContain('【补充写作 Skill：Scene craft】')
    expect(prompt).toContain('用具体动作推进因果变化。')
    expect(task.messages[0]!.content).not.toContain('用具体动作推进因果变化。')
    expect(prompt).not.toMatch(/\{\{(?:chapter_info|future_blueprints|user_guidance)\}\}/u)
    expect(prompt).toContain('第2章 蓝门回声：追查蓝色漆屑与撞击声')
    expect(prompt).toContain('第一章必须以潮湿灯塔开场')
  })

  it.each(['content_filter', 'error', 'unknown', 'cancelled'] as const)(
    'rejects finishReason=%s and leaves no draft residue',
    async finishReason => {
      const runtime = fakeOutcomes(outcome(`${'正文'.repeat(2500)}。`, finishReason))
      const { invoke, context, callbacks, command } = setup({ runtime })

      await expect(command.execute({ step: {}, context, callbacks })).rejects.toThrow()
      expectNoDraftPersistence(invoke)
    },
  )

  it('正文过短、内容拦截、长度截断三种失败的说明不变', async () => {
    const cases = [
      ['正文过短', () => fakeRuntime(() => outcome('正文太短。', 'stop')),
        '模型已声明生成结束，但正文仅约 8/500 字，明显未达到章节目标，结果未保存。请提高最大输出 Tokens、降低本章目标字数，或改用输出能力更强的模型后重试。',
        'The model reported completion, but the draft is only about 8/500 characters and clearly misses the chapter target, so it was not saved. Increase the maximum output tokens, lower the chapter target, or use a model with greater output capacity and try again.'],
      ['内容拦截', () => fakeOutcomes(outcome(`${'正文'.repeat(2500)}。`, 'content_filter')),
        'AI 输出因内容限制而未完成，结果未被保存。',
        'AI output was stopped by content restrictions, so the result was not saved.'],
      ['长度截断', () => fakeOutcomes(outcome('初'.repeat(1000), 'length', 1),
        ...[2, 3, 4, 5, 6, 7, 8].map(attempt => outcome(`第${attempt}段${'续'.repeat(1000)}。`, 'length', attempt))),
      'AI 输出达到本次请求长度限制，尚未完整生成。请缩短本次任务或拆分为更小批次后重试。',
      'AI output reached the model maximum length and is incomplete. Increase the maximum output tokens or shorten the task, then try again.'],
    ] as const
    for (const [name, runtime, zh, en] of cases) {
      const words = name === '长度截断' ? { wordsPerChapter: 20_000, wordsTarget: 20_000 } : { wordsTarget: 500 }
      for (const [uiLocale, expected] of [['zh-CN', zh], ['en-US', en]] as const) {
        const { context, callbacks, command } = setup({ runtime: runtime(), ...words, uiLocale })
        const error = await command.execute({ step: {}, context, callbacks }).then(() => undefined, (value: unknown) => value)
        expect([name, uiLocale, (error as Error | undefined)?.message]).toEqual([name, uiLocale, expected])
      }
    }
  })

  it('日文界面的正文过短说明按写作语言写单位', async () => {
    for (const [writingLanguage, content, expected] of [
      ['zh-CN', '正文太短。', '目標（500字）に対して約8字'],
      ['en-US', 'Too short.', '目標（500語）に対して約4語'],
    ] as const) {
      const { context, callbacks, command } = setup({ runtime: fakeRuntime(() => outcome(content, 'stop')), wordsTarget: 500, uiLocale: 'en-US', interfaceLocale: 'ja-JP', writingLanguage })
      const error = await command.execute({ step: {}, context, callbacks }).then(() => undefined, (value: unknown) => value)
      expect((error as Error | undefined)?.message).toContain(expected)
    }
  })

  it('surfaces a main-owned safe provider failure code without saving a draft', async () => {
    const failed = outcome('', 'error')
    Object.assign(failed.receipt, { failureCode: 'GENERATION_PROVIDER_FAILED' })
    const runtime = fakeOutcomes(failed)
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toMatchObject({ code: 'GENERATION_PROVIDER_FAILED' })
    expect(runtime.complete).toHaveBeenCalledOnce()
    expectNoDraftPersistence(invoke)
  })

  it('does not turn untrusted failure text into a displayed code', async () => {
    const failed = outcome('', 'error')
    Object.assign(failed.receipt, { failureCode: 'provider body: synthetic-private-key' })
    const runtime = fakeOutcomes(failed)
    const { context, callbacks, command } = setup({ runtime })

    const error = await command.execute({ step: {}, context, callbacks }).catch(value => value)
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBeUndefined()
    expect(error.message).not.toContain('synthetic-private-key')
  })

  it('rejects a no-progress continuation and leaves no draft residue', async () => {
    const runtime = fakeOutcomes(
      outcome('初'.repeat(200), 'stop', 1),
      outcome('无有效增量。', 'stop', 2),
    )
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks })).rejects.toThrow('明显未达到章节目标')
    expectNoDraftPersistence(invoke)
  })

  it('uses at most seven continuations and leaves a still-truncated chapter uncommitted', async () => {
    const results = [outcome('初'.repeat(1000), 'length', 1)]
    for (let attempt = 2; attempt <= 8; attempt += 1) {
      results.push(outcome(`第${attempt}段${'续'.repeat(1000)}。`, 'length', attempt))
    }
    const runtime = fakeOutcomes(...results)
    const { invoke, context, callbacks, command } = setup({
      runtime,
      wordsPerChapter: 20_000,
      wordsTarget: 20_000,
    })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('AI 输出达到本次请求长度限制，尚未完整生成')
    expect(runtime.complete).toHaveBeenCalledTimes(8)
    expectNoDraftPersistence(invoke)
  })

  describe('三条已证伪路径的产生点（#844）', () => {
    const draftFailure = (f: ReturnType<typeof setup>) => f.command.execute({ step: {}, context: f.context, callbacks: f.callbacks })
      .then(() => { throw new Error('意外成功：正文生成没有失败') }, (error: unknown) => error as Error & { code?: unknown })
    const failedWith = (failureCode: GenerationAttemptReceipt['failureCode'], diagnostics?: Record<string, unknown>, attempt = 2) => {
      const result = outcome('', 'error', attempt)
      Object.assign(result.receipt, { failureCode }, diagnostics ? { diagnostics: { startedAt: 1, elapsedMs: 10, firstResponseMs: null,
        lastResponseMs: null, lastOutputMs: null, phase: 'request', endReason: 'failed', visibleEvents: 0, reasoningEvents: 0, ...diagnostics } } : {})
      return result
    }
    const afterContinuation = (failed: GenerationOutcome) => fakeOutcomes(outcome('初'.repeat(100), 'length'), failed)

    it('代理不可达的失败在运行卡片和失败提示里显示代理说明，不显示通用网络说明', async () => {
      for (const locale of ['zh-CN', 'en-US'] as const) {
        const f = setup({ runtime: afterContinuation(failedWith('NETWORK_ERROR', { errorCode: 'PROXY_UNREACHABLE' })), wordsTarget: 500, uiLocale: locale })
        const thrown = await draftFailure(f)
        vi.stubGlobal('window', { aiNovelAPI: {
          invoke: vi.fn(async (channel: string) => {
            if (channel === 'skills:list-user') return []
            if (channel === 'fs:check-exists') return false
            throw new Error(`unexpected ${channel}`)
          }),
          on: vi.fn(() => () => {}),
          once: vi.fn(),
        } })
        useLocaleStore.setState({ interfaceLocale: locale, locale })
        useWorkflowStore.setState({ activeRuns: [], history: [], globalLogs: [], waitingRuns: {} })
        const runId = await useWorkflowStore.getState().startWorkflow({
          type: 'chapter_creation', title: '第 1 章', projectPath, projectSession: f.context.projectSession,
          steps: [{ name: { key: 'chapter.draft' }, executor: async () => { throw thrown } }],
        })
        const run = useWorkflowStore.getState().history.find(item => item.id === runId)!
        const step = run.steps[0]!
        const proxy = translate(shown(locale), 'error.proxyUnreachable')
        const generic = translate(shown(locale), 'error.generationNetworkFailed')
        const card = failureText(shown(locale), step.failure)
        const failedLog = useWorkflowStore.getState().globalLogs.filter(line => line.level === 'error').at(-1)?.message
        expect({ card, prompt: runFailure(run, shown(locale)).presentation.reason }, locale).toEqual({ card: proxy, prompt: proxy })
        expect(failedLog, locale).toContain(proxy)
        expect(failedLog, locale).not.toContain(generic)
        expect(thrown.code, locale).toBe('NETWORK_ERROR')
      }
    })

    it('正文生成因网络或服务商失败时 error.code 与 master 相同', async () => {
      const cases = [
        ['NETWORK_ERROR', 'NETWORK_ERROR'],
        ['GENERATION_PROVIDER_FAILED', 'GENERATION_PROVIDER_FAILED'],
        ['ROOT_BUDGET_EXHAUSTED', undefined],
        [undefined, undefined],
      ] as const
      for (const [failureCode, expected] of cases) {
        for (const runtime of [afterContinuation(failedWith(failureCode)), fakeOutcomes(failedWith(failureCode, undefined, 1))]) {
          const error = await draftFailure(setup({ runtime, wordsTarget: 500 }))
          expect(error.code, String(failureCode)).toBe(expected)
        }
      }
    })

    it('长度截断的正文失败说明与 master 相同', async () => {
      const cases = [
        [{ uiLocale: 'zh-CN' }, 'AI 输出达到本次请求长度限制，尚未完整生成。请缩短本次任务或拆分为更小批次后重试。'],
        [{ uiLocale: 'en-US' }, 'AI output reached the model maximum length and is incomplete. Increase the maximum output tokens or shorten the task, then try again.'],
        [{ uiLocale: 'en-US', interfaceLocale: 'ja-JP' }, 'AI の出力が長さの上限に達し、生成が途中で止まりました。今回の作業を短くするか、小分けにしてから、もう一度お試しください。'],
      ] as const
      for (const [locales, expected] of cases) {
        const results = [outcome('初'.repeat(1000), 'length', 1)]
        for (let attempt = 2; attempt <= 8; attempt += 1) results.push(outcome(`第${attempt}段${'续'.repeat(1000)}。`, 'length', attempt))
        const error = await draftFailure(setup({ runtime: fakeOutcomes(...results), wordsPerChapter: 20_000, wordsTarget: 20_000, ...locales }))
        expect(error.message, JSON.stringify(locales)).toBe(expected)
        expect(error.code).toBeUndefined()
      }
    })
  })

  it('uses lease reasoning evidence and refuses to continue hidden reasoning residue', async () => {
    const runtime = fakeOutcomes(outcome('<think>推理耗尽</think>', 'length', 1, true))
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks }))
      .rejects.toThrow('无法安全续接隐藏推理过程')
    expect(runtime.complete).toHaveBeenCalledOnce()
    expectNoDraftPersistence(invoke)
  })

  it('aborts a cancelled run before any database version query or commit', async () => {
    let resolveAttempt: ((value: GenerationOutcome) => void) | undefined
    const runtime = fakeRuntime(() => new Promise<GenerationOutcome>(resolve => {
      resolveAttempt = resolve
    }))
    const { invoke, context, callbacks, command } = setup({ runtime })

    const execution = command.execute({ step: {}, context, callbacks })
    await vi.waitFor(() => expect(resolveAttempt).toBeTypeOf('function'))
    context.cancelled = true
    resolveAttempt!(outcome(`${'正文'.repeat(2500)}。`, 'stop'))

    await expect(execution).rejects.toThrow('工作流已取消')
    expectNoDraftPersistence(invoke)
  })

  it('leaves no draft residue when opening the generation runtime fails', async () => {
    const createRuntime = vi.fn<GenerateDraftCommandDependencies['createRuntime']>()
      .mockRejectedValue(new Error('lease unavailable'))
    const runtime = { createRuntime, complete: vi.fn(), execute: vi.fn(), close: vi.fn() }
    const { invoke, context, callbacks, command } = setup({ runtime })

    await expect(command.execute({ step: {}, context, callbacks })).rejects.toThrow('lease unavailable')
    expectNoDraftPersistence(invoke)
  })
})
