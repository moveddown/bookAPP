import { parseResourceUri } from '../../shared/project-paths'
import { workflowResourceKey, type WorkflowDefinition } from '../../stores/workflow-store'
import type { DraftMeta } from '../../../electron/repositories/draft-repository'
import { ipc } from '../ipc-client'
import { ignoreFailure } from '../../shared/ignore-failure'

import type { DraftStatus } from '../../shared/draft-status'
import type { ChapterThreadTask } from '../../shared/narrative-thread'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { sameProjectPathKey } from '../../shared/project-session-context'
import { FINALIZATION_SHARED_WRITE_RESOURCE_KINDS, type WorkflowResourceClaims } from '../../shared/workflow-resource-claims'
import { normalizeChapterWordsTarget } from './chapter-creation-parameters'
import { errorLocaleForRun, localize } from '../../i18n/core'
import { authorError } from '../../i18n/app-errors'
import { authorOwned, note } from '../../shared/failure'
import type { Locale } from '../../i18n/types'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { FINALIZE_POST_PROCESS_KEY } from './stage-notice'
import { postProcessStepName } from '../../shared/run-step-names'
import type { BlueprintBridge } from '../../shared/blueprint-bridge-fields'

export type { DraftStatus }

export interface ChapterInfo extends BlueprintBridge {
  projectPath: string
  chapterNumber: number
  title: string
  role: string
  purpose: string
  characters: string[]
  keyEvents: string
  suspenseHook?: string
  userGuidance?: string
  wordsTarget?: number
  knowledgeQueryHint?: string
  threadTasks?: readonly ChapterThreadTask[]
}

export interface ChapterWorkflowOptions {
  generationModelId?: string
  uiLocale?: Locale
}

export interface FrozenDraftSourceIdentity {
  readonly id: number
  readonly chapterNumber: number
  readonly version: number
  readonly status: DraftStatus
  readonly contentRevision: number
}

export interface RefineOnlyParams {
  projectPath: string
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  sourceDraft: FrozenDraftSourceIdentity
  userRefinePrompt?: string
}

export interface RefineFromReviewParams {
  projectPath: string
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  confirmedReviewContent?: string
  reviewSourceId?: number
  reviewReport?: string
  reviewFileName?: string
  generationModelId?: string
  userRefinePrompt?: string
}

export interface ReviewOnlyParams {
  projectPath: string
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  sourceDraft: FrozenDraftSourceIdentity
  reviewFocus?: string
  reviewCycleId?: string
  expectedMergedHash?: string
}

export interface FinalizeOnlyParams {
  projectPath: string
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  snapshot?: import('../finalization-snapshot').FinalizationSnapshot
}

export function getDraftDir(_projectPath: string, chapterNumber: number): string {
  return `ai-novel://draft/ch${chapterNumber}`
}

export function getDraftPath(_projectPath: string, chapterNumber: number, version: number): string {
  return `ai-novel://draft/ch${chapterNumber}/v${version}`
}

const CHAPTER_CONTEXT_READ_RESOURCE_KEYS = Object.freeze([
  workflowResourceKey('novel-config'),
  workflowResourceKey('architecture'),
  workflowResourceKey('blueprints'),
])

const FINALIZE_SHARED_WRITE_RESOURCE_KEYS = Object.freeze([
  ...FINALIZATION_SHARED_WRITE_RESOURCE_KINDS.map(kind => workflowResourceKey(kind)),
])

export function finalizeResourceClaims(chapterNumber: number): WorkflowResourceClaims {
  return {
    resourceKeys: Object.freeze([workflowResourceKey('chapter', chapterNumber), ...FINALIZE_SHARED_WRITE_RESOURCE_KEYS]),
    readResourceKeys: CHAPTER_CONTEXT_READ_RESOURCE_KEYS,
  }
}

export function draftAIResourceClaims(chapterNumber: number): WorkflowResourceClaims {
  return {
    resourceKeys: Object.freeze([workflowResourceKey('chapter', chapterNumber)]),
    readResourceKeys: CHAPTER_CONTEXT_READ_RESOURCE_KEYS,
  }
}

function workflowProjectSession(
  projectPath: string,
  sourceProjectSession: ProjectSessionContext,
  uiLocale: Locale = chapterWorkflowLocale(),
): ProjectSessionContext {
  if (!sameProjectPathKey(sourceProjectSession.projectPath, projectPath)) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('工作流项目会话与目标路径不匹配', 'Workflow project session does not match the target path', 'ワークフローのプロジェクトのセッションと対象のパスが一致しません。') })
  }
  return Object.freeze({ ...sourceProjectSession })
}

function chapterWorkflowLocale(locale?: Locale): Locale {
  return locale ?? useLocaleStore.getState().locale
}

export async function parseDraftMeta(
  filePath: string,
  expectedProjectPath: string,
  projectSession: ProjectSessionContext,
): Promise<DraftMeta | null> {
  const resource = parseResourceUri(filePath)
  if (!resource || !['draft', 'manuscript', 'chapter'].includes(resource.kind)) return null
  if (!sameProjectPathKey(projectSession.projectPath, expectedProjectPath)) {
    throw authorError(errorLocaleForRun(chapterWorkflowLocale(), currentInterfaceLocale()), { note: note('读取草稿元数据时项目会话与目标路径不匹配', 'The project session does not match the target path, so the draft metadata was not read.', 'プロジェクトのセッションと対象のパスが一致せず、草稿のメタデータを読み込めませんでした。') })
  }

  const idMatch = filePath.match(/^ai-novel:\/\/(?:draft|manuscript)\/(\d+)$/)
  if (idMatch) {
    const draftId = parseInt(idMatch[1])
    return ipc.invokeWithProjectSession(
      projectSession,
      'db:draft-get-meta',
      draftId,
      expectedProjectPath,
    )
  }

  const versionMatch = filePath.match(/v(\d+)(?:\.md)?$/)
  if (!versionMatch) return null
  const version = parseInt(versionMatch[1])

  const chMatch = filePath.match(/ch(\d+)/)
  if (!chMatch) return null
  const chapterNumber = parseInt(chMatch[1])

  const drafts = await ipc.invokeWithProjectSession(
    projectSession,
    'db:draft-list',
    chapterNumber,
    expectedProjectPath,
  )
  return drafts.find(d => d.version === version) ?? null
}

export function createChapterWorkflow(
  chapterInfo: ChapterInfo,
  sourceProjectSession: ProjectSessionContext,
  options: ChapterWorkflowOptions = {},
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale(options.uiLocale)
  const generationModelId = options.generationModelId?.trim() || undefined
  const chapterWordsTarget = normalizeChapterWordsTarget(chapterInfo.wordsTarget)
  const frozenChapterInfo = Object.freeze({ ...chapterInfo, wordsTarget: chapterWordsTarget })
  return {
    type: 'chapter_creation',
    projectPath: chapterInfo.projectPath,
    projectSession: workflowProjectSession(chapterInfo.projectPath, sourceProjectSession),
    uiLocale,
    ...(generationModelId ? { generationModelId } : {}),
    chapterWordsTarget,
    resourceKeys: [workflowResourceKey('chapter', chapterInfo.chapterNumber)],
    readResourceKeys: CHAPTER_CONTEXT_READ_RESOURCE_KEYS,
    backgroundNotice: { stage: 'draft', chapterNumber: chapterInfo.chapterNumber },
    title: localize(uiLocale,
      `第 ${chapterInfo.chapterNumber} 章 · 写稿`,
      `Chapter ${chapterInfo.chapterNumber} · Draft`,
    ),
    steps: [
      {
        name: { key: 'chapter.draft' },
        executor: async (step, context, callbacks) => {
          const { GenerateDraftCommand } = await import('./commands/generate-draft.command')
          const cmd = new GenerateDraftCommand(frozenChapterInfo)
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: {
      mode: 'open',
      message: localize(
        uiLocale,
        `第${chapterInfo.chapterNumber}章草稿已生成`,
        `Chapter ${chapterInfo.chapterNumber} draft generated`,
      ),
    },
  }
}

export function createRefineOnlyWorkflow(
  params: RefineOnlyParams,
  sourceProjectSession: ProjectSessionContext,
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale()
  const frozenParams = Object.freeze({
    ...params,
    sourceDraft: Object.freeze({ ...params.sourceDraft }),
  })
  return {
    type: 'chapter_creation',
    projectPath: params.projectPath,
    projectSession: workflowProjectSession(params.projectPath, sourceProjectSession),
    uiLocale,
    ...draftAIResourceClaims(params.chapterNumber),
    backgroundNotice: { stage: 'revise', chapterNumber: params.chapterNumber },
    title: localize(uiLocale,
      `第 ${params.chapterNumber} 章 · 修稿`,
      `Chapter ${params.chapterNumber} · Revise`,
    ),
    steps: [
      {
        name: { key: 'chapter.revise' },
        executor: async (step, context, callbacks) => {
          const { RefineDraftCommand } = await import('./commands/refine-draft.command')
          const cmd = new RefineDraftCommand({
            draftPath: frozenParams.draftPath,
            draftContent: frozenParams.draftContent,
            sourceDraft: frozenParams.sourceDraft,
            chapterNumber: frozenParams.chapterNumber,
            chapterInfo: { projectPath: frozenParams.projectPath, chapterNumber: frozenParams.chapterNumber, title: frozenParams.chapterTitle, role: '', purpose: '', characters: [], keyEvents: '' },
            userRefinePrompt: frozenParams.userRefinePrompt,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', openResult: async () => { } },
  }
}

export function createRefineFromReviewWorkflow(
  params: RefineFromReviewParams,
  sourceProjectSession: ProjectSessionContext,
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale()
  const generationModelId = params.generationModelId?.trim() || undefined
  return {
    type: 'chapter_creation',
    projectPath: params.projectPath,
    projectSession: workflowProjectSession(params.projectPath, sourceProjectSession),
    uiLocale,
    ...(generationModelId ? { generationModelId } : {}),
    ...draftAIResourceClaims(params.chapterNumber),
    backgroundNotice: { stage: 'revise', chapterNumber: params.chapterNumber },
    title: localize(uiLocale,
      `第 ${params.chapterNumber} 章 · 审稿修复`,
      `Chapter ${params.chapterNumber} · Apply review`,
    ),
    steps: [
      {
        name: { key: 'chapter.revise-from-review' },
        executor: async (step, context, callbacks) => {
          const { RefineFromReviewCommand } = await import('./commands/refine-from-review.command')
          const cmd = new RefineFromReviewCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            confirmedReviewContent: params.confirmedReviewContent,
            reviewSourceId: params.reviewSourceId,
            chapterNumber: params.chapterNumber,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', openResult: async () => { } },
  }
}

export function createReviewOnlyWorkflow(
  params: ReviewOnlyParams,
  sourceProjectSession: ProjectSessionContext,
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale()
  const frozenParams = Object.freeze({
    ...params,
    sourceDraft: Object.freeze({ ...params.sourceDraft }),
  })
  return {
    type: 'chapter_creation',
    projectPath: params.projectPath,
    projectSession: workflowProjectSession(params.projectPath, sourceProjectSession),
    uiLocale,
    ...draftAIResourceClaims(params.chapterNumber),
    backgroundNotice: { stage: 'review', chapterNumber: params.chapterNumber },
    title: localize(uiLocale,
      `第 ${params.chapterNumber} 章 · 审稿`,
      `Chapter ${params.chapterNumber} · Review`,
    ),
    steps: [
      {
        name: { key: 'chapter.review' },
        executor: async (step, context, callbacks) => {
          const { ReviewChapterCommand } = await import('./commands/review-chapter.command')
          const cmd = new ReviewChapterCommand({
            draftPath: frozenParams.draftPath,
            draftContent: frozenParams.draftContent,
            sourceDraft: frozenParams.sourceDraft,
            chapterNumber: frozenParams.chapterNumber,
            reviewFocus: frozenParams.reviewFocus,
            reviewCycleId: frozenParams.reviewCycleId,
            expectedMergedHash: frozenParams.expectedMergedHash,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: {
      mode: 'open',
      message: localize(
        uiLocale,
        `第${params.chapterNumber}章审稿完成`,
        `Chapter ${params.chapterNumber} review completed`,
      ),
    },
  }
}

export function createFinalizeWorkflow(
  params: FinalizeOnlyParams,
  sourceProjectSession: ProjectSessionContext,
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale()
  const chapterInfo: ChapterInfo = { projectPath: params.projectPath, chapterNumber: params.chapterNumber, title: params.chapterTitle, role: '', purpose: '', characters: [], keyEvents: '' }
  return {
    type: 'chapter_creation',
    projectPath: params.projectPath,
    projectSession: workflowProjectSession(params.projectPath, sourceProjectSession),
    uiLocale,
    ...finalizeResourceClaims(params.chapterNumber),
    backgroundNotice: { stage: 'finalize', chapterNumber: params.chapterNumber },
    withoutWritingSkills: true,
    title: localize(uiLocale,
      `第 ${params.chapterNumber} 章 · 定稿`,
      `Chapter ${params.chapterNumber} · Finalize`,
    ),
    steps: [
      {
        name: { key: 'chapter.finalize' },
        executor: async (step, context, callbacks) => {
          const { FinalizeChapterCommand } = await import('./commands/finalize-chapter.command')
          const cmd = new FinalizeChapterCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            chapterNumber: params.chapterNumber,
            chapterInfo,
            snapshot: params.snapshot,
          })
          context.data[FINALIZE_POST_PROCESS_KEY] = await cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: {
      mode: 'silent',
      message: localize(
        uiLocale,
        `第${params.chapterNumber}章已定稿。`,
        `Chapter ${params.chapterNumber} finalized.`,
      ),
    },
  }
}

export function createRepairFinalizeWorkflow(
  chapterNumber: number,
  projectPath: string,
  sourceProjectSession: ProjectSessionContext,
  stepKey?: string,
): WorkflowDefinition {
  const uiLocale = chapterWorkflowLocale()
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  return {
    type: 'chapter_creation',
    projectPath,
    projectSession: workflowProjectSession(projectPath, sourceProjectSession, uiLocale),
    uiLocale,
    ...finalizeResourceClaims(chapterNumber),
    withoutWritingSkills: true,
    title: text(
      `第 ${chapterNumber} 章 · 修复后处理`,
      `Chapter ${chapterNumber} · Repair post-processing`,
    ),
    steps: [
      {
        name: { key: 'chapter.rebuild-post-process' },
        executor: async (_step, context, callbacks) => {
          const { useProjectStore } = await import('../../stores/project-store')
          const { ipc } = await import('../ipc-client')
          const { projectSessionContextFromProject, sameProjectSessionContext } = await import('../../shared/project-session-context')
          const { requireWorkflowProjectSession } = await import('./workflow-project-session')
          const projectSession = requireWorkflowProjectSession(context)
          const project = useProjectStore.getState().currentProject
          if (!project || !sameProjectSessionContext(projectSession, projectSessionContextFromProject(project))) {
            throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('当前项目已切换，修复已停止', 'The project changed, so repair was stopped.', 'プロジェクトが切り替わったため、修復を停止しました。') })
          }

          const draftMeta = await ipc.invokeWithProjectSession(
            projectSession,
            'db:draft-get-finalized',
            chapterNumber,
            projectPath,
          )
          if (!draftMeta) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('第 {chapterNumber} 章的定稿记录未获取到', 'The finalized record for Chapter {chapterNumber} could not be found.', '第 {chapterNumber} 章の定稿の記録を取得できませんでした。', { chapterNumber }) })
          const full = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', draftMeta.id, projectPath)
          if (!full) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('正文提取失败: ID={id}', 'Could not read finalized manuscript content: ID={id}', '本文を読み込めませんでした（ID={id}）。', { id: draftMeta.id }) })
          const finalizedSource = await ipc.invokeWithProjectSession(
            projectSession,
            'db:continuity-read-source',
            draftMeta.id,
            projectPath,
          )
          if (
            finalizedSource.status !== 'valid'
            || finalizedSource.snapshot.content !== full.content
          ) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('定稿正文来源收据已失效', 'The finalized manuscript source receipt is stale.', '定稿の本文の出所を示す記録が無効になっています。') })

          let chapterTitle = text(`第${chapterNumber}章`, `Chapter ${chapterNumber}`)
          let chapterEntities: string[] = []
          const bp = await ignoreFailure(
            'blueprint unavailable for post-processing rebuild',
            () => ipc.invokeWithProjectSession(projectSession, 'db:blueprint-get', chapterNumber, projectPath),
          )
          if (bp?.title) chapterTitle = bp.title
          if (Array.isArray(bp?.characters)) chapterEntities = bp.characters

          const { getChapterFinalizeScope, readPostProcessStatus } = await import('./workflow-utils')
          const { planFinalizationRetry } = await import('../../shared/finalization-step-error')
          const current = await readPostProcessStatus(projectPath, getChapterFinalizeScope(chapterNumber), projectSession)
          const arrange = (steps: Parameters<typeof planFinalizationRetry>[0]) => {
            const plan = planFinalizationRetry(steps)
            return stepKey ? plan.rows.get(stepKey) ?? [] : plan.card
          }
          let stepKeys = current ? arrange(current.steps) : undefined
          if (stepKeys?.length === 0) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('没有可以重试的失败步骤，请按各步骤的说明处理。', 'No failed step can be retried. Follow the note on each step.', '再試行できる失敗ステップはありません。各ステップの説明に従ってください。') })

          const { RunFinalizePostProcessCommand } = await import('./commands/finalize-chapter.command')
          const run = (keys: readonly string[] | undefined) => new RunFinalizePostProcessCommand({
            project,
            chapterNumber,
            chapterTitle,
            draftContent: full.content,
            draftId: draftMeta.id,
            finalizedSource: finalizedSource.snapshot.source,
            sourceLabel: text(
              `第${chapterNumber}章定稿`,
              `Chapter ${chapterNumber} finalized manuscript`,
            ),
            onlyFailed: true,
            retryInvalidResult: true,
            stepKeys: keys,
            chapterEntities,
          }).execute({ step: {}, context, callbacks })
          let status = await run(stepKeys)
          const afterThisRun = stepKeys && arrange(status.steps)
          const predecessorTurnedOutStale = afterThisRun?.some(key => status.steps[key]?.ok)
          if (stepKeys && afterThisRun && predecessorTurnedOutStale) {
            status = await run(afterThisRun)
            stepKeys = [...new Set([...stepKeys, ...afterThisRun])]
          }

          const { globalEventBus } = await import('../../shared/event-bus')
          globalEventBus.emit('REFRESH_RESOURCE', {
            resources: ['fileTree', 'drafts'],
            projectPath,
            projectSession,
          })
          const failedSteps = Object.entries(status.steps)
            .filter(([key, result]) => (!stepKeys || stepKeys.includes(key)) && !result.ok)
          if (failedSteps.length > 0) {
            const errorLocale = errorLocaleForRun(uiLocale, currentInterfaceLocale())
            const labels = authorOwned(failedSteps.map(([key, result]) => postProcessStepName(errorLocale, key, result)).join(errorLocale === 'en-US' ? ', ' : '、'))
            throw authorError(errorLocale, { note: note(
              '后处理修复失败：{labels}。已定稿正文和已成功步骤已保留。',
              'Post-processing repair failed: {labels}. The finalized manuscript and successful steps were preserved.',
              '後処理の修復に失敗しました（{labels}）。定稿の本文と完了したステップの結果は残っています。',
              { labels },
            ) })
          }
        },
      },
    ],
    onComplete: {
      mode: 'open',
      message: text(
        `第${chapterNumber}章后处理修复完成`,
        `Chapter ${chapterNumber} post-processing repair completed`,
      ),
    },
  }
}
