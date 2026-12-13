import { useProjectStore } from '../../stores/project-store'
import { MAX_BATCH_CHAPTERS, MIN_BATCH_CHAPTERS, type GenerationBatchProgress } from '../../shared/generation-owner-contract'
import { hashAuthorText } from '../../shared/source-ref'
import { parseResourceUri } from '../../shared/project-paths'
import { workflowResourceKey, type WorkflowContext, type WorkflowDefinition, type WorkflowStep, type StepCallbacks } from '../../stores/workflow-store'
import { ipc } from '../ipc-client'
import { guardChapterWriting, guardStop } from '../workflow-guards'
import type { ChapterInfo } from './chapter-workflow'
import type { ChapterBlueprint } from './directory-workflow'
import { filledBlueprintBridge } from '../../shared/blueprint-bridge-fields'
import { GenerateDraftCommand } from './commands/generate-draft.command'
import type { SelectedCandidateDraft } from './chapter-materials'
import { FinalizeChapterCommand, RunFinalizePostProcessCommand } from './commands/finalize-chapter.command'
import { retryFinalizationPublication } from '../finalization-client'
import type { Locale } from '../../i18n/types'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { finalizationContentRevision, type FinalizationSnapshot } from '../finalization-snapshot'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS } from '../../shared/workflow-resource-claims'
import { requireWorkflowProjectSession, workflowMainProcessError } from './workflow-project-session'
import { normalizeChapterWordsTarget } from './chapter-creation-parameters'
import { WorkflowCancelledError } from './workflow-cancellation'
import { authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import { errorLocaleForRun } from '../../i18n/core'
import { currentInterfaceLocale } from '../../stores/locale-store'

export { MAX_BATCH_CHAPTERS, MIN_BATCH_CHAPTERS }

export type BatchChapterCompletionMode = 'draft_review' | 'auto_finalize'

export interface BatchChapterWorkflowParams {
  projectPath: string
  projectSession: ProjectSessionContext
  startChapterNumber: number
  chapterCount: number
  locale?: Locale
  generationModelId: string
  chapterWordsTarget?: number
  completionMode: BatchChapterCompletionMode
  resumeBatchId?: string
}

export interface BatchChapterWorkflowDefinition extends WorkflowDefinition {
  generationModelId: string
  chapterWordsTarget: number
  completionMode: BatchChapterCompletionMode
  resumeBatchId?: string
}

export function normalizeBatchChapterCount(value: number | string | null | undefined): number {
  const parsed = Math.trunc(Number(value))
  if (!Number.isFinite(parsed)) return MIN_BATCH_CHAPTERS
  return Math.min(MAX_BATCH_CHAPTERS, Math.max(MIN_BATCH_CHAPTERS, parsed))
}

function normalizeGenerationModelId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeCompletionMode(value: unknown): BatchChapterCompletionMode {
  return value === 'auto_finalize' ? 'auto_finalize' : 'draft_review'
}

function localeText(locale: Locale, zhCNText: string, enUSText: string): string {
  return locale === 'en-US' ? enUSText : zhCNText
}

function toChapterInfo(
  blueprint: ChapterBlueprint,
  projectPath: string,
  chapterWordsTarget: number,
): ChapterInfo {
  return {
    projectPath,
    chapterNumber: blueprint.chapterNumber,
    title: blueprint.title || `第${blueprint.chapterNumber}章`,
    role: blueprint.role ?? '发展',
    purpose: blueprint.purpose || '',
    characters: Array.isArray(blueprint.characters) ? blueprint.characters : [],
    keyEvents: blueprint.keyEvents || '',
    suspenseHook: blueprint.suspenseHook || '',
    userGuidance: blueprint.userGuidance || '',
    wordsTarget: chapterWordsTarget,
    ...filledBlueprintBridge(blueprint),
  }
}

function throwIfCancelled(context: WorkflowContext, uiLocale: Locale) {
  if (context.cancelled) {
    throw new WorkflowCancelledError(localeText(uiLocale, '批量创作已取消', 'Batch writing was cancelled.'))
  }
}

async function captureBatchFinalizationSnapshot(
  draftPath: string,
  draftContent: string,
  chapterNumber: number,
  chapterTitle: string,
  projectPath: string,
  projectSession: ProjectSessionContext,
): Promise<FinalizationSnapshot | undefined> {
  const resource = parseResourceUri(draftPath)
  if (resource?.kind !== 'draft') return undefined
  const draftId = resource.id

  try {
    const { useEditorStore } = await import('../../stores/editor-store')
    const tab = useEditorStore.getState().tabs.find(candidate => (
      candidate.filePath === draftPath
      && candidate.type === 'chapter'
      && sameProjectPathKey(candidate.projectKey, projectPath)
    ))
    if (!tab) return undefined

    const contentRevision = tab.contentRevision ?? 0
    useEditorStore.setState(state => ({
      tabs: state.tabs.map(candidate => candidate.id === tab.id
        ? {
          ...candidate,
          draftId,
          chapterNumber,
          draftStatus: 'draft',
          projectSessionLease: projectSession.leaseId,
          contentRevision,
        }
        : candidate),
    }))

    return Object.freeze({
      tabId: tab.id,
      projectPath,
      projectSession: Object.freeze({ ...projectSession }),
      draftId,
      chapterNumber,
      chapterTitle,
      content: draftContent,
      contentRevision: finalizationContentRevision(contentRevision),
    })
  } catch {
    return undefined
  }
}

async function runOneBatchChapter(
  projectPath: string,
  batchStartChapterNumber: number,
  chapterNumber: number,
  chapterWordsTarget: number,
  completionMode: BatchChapterCompletionMode,
  uiLocale: Locale,
  step: WorkflowStep,
  context: WorkflowContext,
  callbacks: StepCallbacks,
  batchState: { batchId?: string; params: BatchChapterWorkflowParams },
): Promise<string> {
  const projectSession = requireWorkflowProjectSession(context)
  let progress: GenerationBatchProgress
  if (batchState.batchId) {
    progress = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: batchState.batchId })
  } else {
    const config = useProjectStore.getState().currentProject?.novelConfig
    if (!config) throw new Error('GENERATION_BATCH_AUTHOR_CONFIG_REQUIRED')
    progress = await ipc.invokeWithProjectSession(projectSession, 'generation:begin-batch', {
      uiActionNonce: `${context.runId}:batch`, modelId: batchState.params.generationModelId,
      mode: completionMode, range: { startChapter: batchStartChapterNumber,
        endChapter: batchStartChapterNumber + normalizeBatchChapterCount(batchState.params.chapterCount) - 1 },
      targetUnits: chapterWordsTarget, promptKeys: ['first_chapter_draft', 'next_chapter_draft'], skillStages: ['drafting'],
      authorInputs: [{ id: 'draft:author-config', text: JSON.stringify(config) },
        { id: 'draft:target-units', text: String(chapterWordsTarget) }],
    })
    batchState.batchId = progress.batchId
  }
  if (progress.mode !== completionMode || progress.targetUnits !== chapterWordsTarget
    || progress.range.startChapter !== batchStartChapterNumber
    || progress.range.endChapter !== batchStartChapterNumber + normalizeBatchChapterCount(batchState.params.chapterCount) - 1)
    throw new Error('GENERATION_BATCH_INTENT_MISMATCH')
  context.mainGenerationRootHandle = Object.freeze({ ...progress.rootHandle })
  context.data.generationBatchId = progress.batchId
  const saved = progress.completedChapters.find(item => item.chapterNumber === chapterNumber)
  if (saved && (progress.nextChapterNumber === null || progress.nextChapterNumber > chapterNumber))
    return localeText(uiLocale, `第${chapterNumber}章已保存，未重复生成。`, `Chapter ${chapterNumber} was already saved and was not generated again.`)
  if (progress.nextChapterNumber !== chapterNumber) throw new Error('GENERATION_BATCH_CHAPTER_ORDER_MISMATCH')
  const selectedCandidates: SelectedCandidateDraft[] = []
  const predecessor = completionMode === 'draft_review'
    ? progress.completedChapters.find(item => item.chapterNumber === chapterNumber - 1) : undefined
  if (predecessor) {
    const stored = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', predecessor.draftId, projectPath)
    if (!stored || stored.version !== predecessor.version || await hashAuthorText(stored.content) !== predecessor.contentHash)
      throw new Error('GENERATION_BATCH_PREDECESSOR_CHANGED')
    selectedCandidates.push({ chapterNumber: predecessor.chapterNumber, draftId: predecessor.draftId,
      version: predecessor.version, content: stored.content, required: true })
  }
  const guardedChapterNumber = completionMode === 'draft_review' && chapterNumber > batchStartChapterNumber
    ? undefined
    : chapterNumber
  const guard = await guardChapterWriting(guardedChapterNumber, projectPath, projectSession)
  if (!guard.ok) {
    throw guardStop(errorLocaleForRun(uiLocale, currentInterfaceLocale()), guard, note('第{chapterNumber}章不满足创作前置条件', 'Chapter {chapterNumber} does not meet the writing prerequisites.', '第{chapterNumber}章の執筆に必要な条件が揃っていません。', { chapterNumber }))
  }

  const [blueprint, existingDraft] = await Promise.all([
    ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectPath),
    ipc.invokeWithProjectSession(projectSession, 'db:draft-get-latest', chapterNumber, projectPath),
  ])
  if (!blueprint) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`未找到第{chapterNumber}章蓝图，批量创作已停止`, `No blueprint was found for Chapter {chapterNumber}. Batch writing stopped.`, `第{chapterNumber}章のブループリントが見つからなかったため、一括執筆を停止しました。`, { chapterNumber }) })
  }
  if (existingDraft && (!saved || existingDraft.id !== saved.draftId)) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章已有草稿，批量创作不会覆盖既有内容`, `Chapter {chapterNumber} already has a draft. Batch writing will not overwrite it.`, `第{chapterNumber}章にはすでに草稿があるため、一括執筆では上書きしません。`, { chapterNumber }) })
  }

  const chapterInfo = toChapterInfo(blueprint as ChapterBlueprint, projectPath, chapterWordsTarget)
  callbacks.log(completionMode === 'draft_review'
    ? localeText(
      uiLocale,
      `开始第${chapterNumber}章：生成草稿待审。`,
      `Starting Chapter ${chapterNumber}: generate a review draft.`,
    )
    : localeText(
      uiLocale,
      `开始第${chapterNumber}章：生成草稿、自动定稿并完成后处理。`,
      `Starting Chapter ${chapterNumber}: generate, auto-finalize, and post-process.`,
    ))
  callbacks.setProgress(5)

  const savedDraft = saved ? await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', saved.draftId, projectPath) : null
  if (saved && (!savedDraft || savedDraft.version !== saved.version || await hashAuthorText(savedDraft.content) !== saved.contentHash))
    throw new Error('GENERATION_BATCH_SAVED_DRAFT_CHANGED')
  const draftContent = savedDraft?.content ?? await new GenerateDraftCommand(chapterInfo, {
    batchId: progress.batchId, selectedCandidateDrafts: selectedCandidates,
    ...(progress.currentChapterRunHandle ? { resumeHandle: progress.currentChapterRunHandle } : {}),
  }).execute({ step, context, callbacks })
  if (saved) {
    context.data.draftId = saved.draftId
    context.data.draftVersion = saved.version
    context.data.draftPath = `ai-novel://draft/${saved.draftId}`
  }
  throwIfCancelled(context, uiLocale)
  if (completionMode === 'draft_review') {
    const draftId = Number(context.data.draftId)
    const version = Number(context.data.draftVersion)
    if (!Number.isSafeInteger(draftId) || !Number.isSafeInteger(version)) {
      throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章草稿已保存，但没读到它的保存记录，批量创作已停止。`, `Chapter {chapterNumber} was saved, but its save record could not be read. Batch writing stopped.`, `第{chapterNumber}章の草稿は保存済みですが、保存記録を読み取れないため一括執筆を停止しました。`, { chapterNumber }) })
    }
    const committed = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: progress.batchId })
    if (!committed.completedChapters.some(item => item.chapterNumber === chapterNumber && item.draftId === draftId && item.version === version))
      throw new Error('GENERATION_BATCH_DRAFT_RECEIPT_REQUIRED')
    callbacks.setProgress(100)
    return localeText(
      uiLocale,
      `第${chapterNumber}章草稿已生成并保存，等待审稿。`,
      `Chapter ${chapterNumber} draft was generated and saved for review.`,
    )
  }

  callbacks.setProgress(55)

  const draftPath = String(context.data.draftPath || '')
  if (!draftPath) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第{chapterNumber}章草稿已生成，但未取得草稿路径`, `Chapter {chapterNumber} was generated, but its draft path is unavailable.`, `第{chapterNumber}章の草稿は生成されましたが、保存先のパスを取得できませんでした。`, { chapterNumber }) })
  }

  const existingFinalizationId = saved?.pendingFinalizationId ?? saved?.finalizationId
  const snapshot = existingFinalizationId ? undefined : await captureBatchFinalizationSnapshot(
    draftPath,
    draftContent,
    chapterNumber,
    chapterInfo.title,
    projectPath,
    projectSession,
  )
  throwIfCancelled(context, uiLocale)

  if (existingFinalizationId) {
    if (saved?.pendingFinalizationId) {
      const publication = await retryFinalizationPublication(existingFinalizationId, projectSession)
      if (!publication.success) {
        throw publication.committed
          ? workflowMainProcessError(context.interfaceLocale, publication.failure, '定稿已提交、实体稿待发布', 'Finalization was committed, but manuscript publication is still pending.', '定稿は確定しましたが、原稿ファイルへの反映は保留中です。')
          : workflowMainProcessError(context.interfaceLocale, publication.failure, '实体稿没有重新发布', 'The manuscript was not published again.', '原稿ファイルは再公開されませんでした。')
      }
    }
    if (!saved?.postProcessComplete) {
      const project = useProjectStore.getState().currentProject
      if (!project) throw new Error('GENERATION_BATCH_PROJECT_REQUIRED')
      await new RunFinalizePostProcessCommand({
        project, chapterNumber, chapterTitle: chapterInfo.title, draftContent, draftId: saved!.draftId,
        finalizedSource: { draftId: saved!.draftId, chapterNumber, finalizationId: existingFinalizationId, contentHash: saved!.contentHash },
        sourceLabel: localeText(uiLocale, `第${chapterNumber}章定稿`, `Chapter ${chapterNumber} finalization`),
        stopOnFailure: true, chapterEntities: chapterInfo.characters,
      }).execute({ step, context, callbacks })
    }
  } else await new FinalizeChapterCommand({
    draftPath,
    draftContent,
    chapterNumber,
    chapterInfo,
    stopOnPostProcessFailure: true,
    eventSource: 'batch',
    ...(snapshot ? { snapshot } : {}),
  }).execute({ step, context, callbacks })

  const finalized = await ipc.invokeWithProjectSession(projectSession, 'generation:read-batch', { batchId: progress.batchId })
  const finalizationId = finalized.completedChapters.find(item => item.chapterNumber === chapterNumber)?.finalizationId
  if (!finalizationId) throw new Error('GENERATION_BATCH_FINALIZATION_RECEIPT_REQUIRED')
  await ipc.invokeWithProjectSession(projectSession, 'generation:confirm-batch-finalization', {
    batchId: progress.batchId, chapterNumber, finalizationId,
  })

  callbacks.setProgress(100)
  return localeText(
    uiLocale,
    `第${chapterNumber}章已定稿，后处理全部通过。`,
    `Chapter ${chapterNumber} was finalized and all post-processing passed.`,
  )
}

export function createBatchChapterWorkflow(params: BatchChapterWorkflowParams): BatchChapterWorkflowDefinition {
  const uiLocale: Locale = params.locale === 'en-US' ? 'en-US' : 'zh-CN'
  if (!sameProjectPathKey(params.projectSession.projectPath, params.projectPath)) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('批量创作项目会话与目标路径不匹配', 'The batch-writing project session does not match the target path.', '一括執筆のプロジェクトのセッションと対象のパスが一致しません。') })
  }
  const projectPath = params.projectPath
  const startChapterNumber = Math.max(1, Math.trunc(Number(params.startChapterNumber) || 1))
  const chapterCount = normalizeBatchChapterCount(params.chapterCount)
  const generationModelId = normalizeGenerationModelId(params.generationModelId)
  if (!generationModelId) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('批量创作必须冻结一项可用的生成模型。', 'Batch writing requires a frozen generation model.', '一括執筆には、使用する生成モデルを 1 つ確定する必要があります。') })
  }
  const completionMode = normalizeCompletionMode(params.completionMode)
  const chapterWordsTarget = normalizeChapterWordsTarget(params.chapterWordsTarget)
  const endChapterNumber = startChapterNumber + chapterCount - 1
  const batchState = { batchId: params.resumeBatchId, params }
  const chapterResourceKeys = Array.from({ length: chapterCount }, (_, index) => (
    workflowResourceKey('chapter', startChapterNumber + index)
  ))
  const [modeZh, modeEn] = completionMode === 'draft_review' ? ['批量草稿待审', 'Batch review drafts'] : ['批量自动定稿', 'Batch auto-finalize']
  const [rangeZh, rangeEn] = chapterCount === 1
    ? [`第 ${startChapterNumber} 章`, `Chapter ${startChapterNumber}`]
    : [`第 ${startChapterNumber} 至 ${endChapterNumber} 章`, `Chapters ${startChapterNumber}–${endChapterNumber}`]

  return {
    type: 'batch_generate',
    projectPath,
    projectSession: Object.freeze({ ...params.projectSession }),
    generationModelId,
    chapterWordsTarget,
    resourceKeys: completionMode === 'auto_finalize'
      ? [
          ...chapterResourceKeys,
          ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind)),
        ]
      : chapterResourceKeys,
    readResourceKeys: [
      workflowResourceKey('novel-config'),
      workflowResourceKey('architecture'),
      workflowResourceKey('blueprints'),
    ],
    completionMode,
    backgroundNotice: { stage: 'batch', startChapter: startChapterNumber, endChapter: endChapterNumber },
    uiLocale,
    title: localeText(uiLocale, `${modeZh} · ${rangeZh}`, `${modeEn} · ${rangeEn}`),
    steps: Array.from({ length: chapterCount }, (_, index) => {
      const chapterNumber = startChapterNumber + index
      return {
        name: { key: completionMode === 'draft_review' ? 'batch.review-draft' : 'batch.auto-finalize', params: { chapter: chapterNumber } } as const,
        executor: (step, context, callbacks) => runOneBatchChapter(
          projectPath,
          startChapterNumber,
          chapterNumber,
          chapterWordsTarget,
          completionMode,
          uiLocale,
          step,
          context,
          callbacks,
          batchState,
        ),
      }
    }),
    onComplete: { mode: 'silent' },
  }
}
