import { displayedErrorMessage, authorError } from '../../i18n/app-errors'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import { randomUUID } from '../../utils/id'
import { useProjectStore } from '../../stores/project-store'
import {
  useWorkflowStore,
  workflowResourceConflict,
  type WorkflowDefinition,
  type WorkflowStatus,
} from '../../stores/workflow-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { ipc } from '../ipc-client'
import { filledBlueprintBridge } from '../../shared/blueprint-bridge-fields'
import {
  guardArchitectureGeneration,
  guardChapterWriting,
  guardDirectoryGeneration,
  guardStop,
  type GuardResult,
} from '../workflow-guards'
import { createArchitectureWorkflow, type ArchitectureWorkflowParams } from './architecture-workflow'
import { createChapterWorkflow } from './chapter-workflow'
import { createDirectoryWorkflow, type DirectoryWorkflowParams } from './directory-workflow'
import { normalizeChapterWordsTarget } from './chapter-creation-parameters'
import type { ErrorDisplayLocale, Locale } from '../../i18n/types'
import { errorLocaleForRun } from '../../i18n/core'
import { authorOwned, note } from '../../shared/failure'

export type CreativeWorkflowName =
  | 'generate_draft'
  | 'review'
  | 'refine'
  | 'finalize'
  | 'generate_blueprint'
  | 'generate_architecture'

export type CreativeIntent =
  | { workflow: 'generate_draft'; chapterNumber: number }
  | {
      workflow: 'generate_architecture'
      targetUnits?: number
      selectedSteps?: ArchitectureWorkflowParams['selectedSteps']
      stepGuidance?: Record<string, string>
      synopsisRange?: ArchitectureWorkflowParams['synopsisRange']
      resumeSynopsis?: ArchitectureWorkflowParams['resumeSynopsis']
      resumeWorldBuilding?: ArchitectureWorkflowParams['resumeWorldBuilding']
      expectedRecoveryHandle?: ArchitectureWorkflowParams['expectedRecoveryHandle']
    }
  | { workflow: 'generate_blueprint'; params?: DirectoryWorkflowParams }
  | { workflow: 'review' | 'refine' | 'finalize'; chapterNumber: number }

export interface CreativeWorkflowLaunchReceipt {
  readonly accepted: true
  readonly workflow: CreativeWorkflowName
  readonly projectPath: string
  readonly projectSession: ProjectSessionContext
  readonly runId: string
  readonly status: WorkflowStatus
}

export interface CreativeWorkflowLaunchOptions {
  readonly generationModelId?: string
  readonly assertActive?: () => void
  readonly onRegistered?: () => void
}

function requireGuardAccepted(result: GuardResult, errorLocale: ErrorDisplayLocale): void {
  if (!result.ok) {
    throw guardStop(errorLocale, result, note('创作工作流前置条件未满足', 'Creative workflow prerequisites are not satisfied', '執筆ワークフローを開始する条件が揃っていません。'))
  }
}

async function guardIntent(
  intent: CreativeIntent,
  projectSession: ProjectSessionContext,
  errorLocale: ErrorDisplayLocale,
): Promise<void> {
  if (intent.workflow === 'generate_architecture') {
    requireGuardAccepted(guardArchitectureGeneration(projectSession.projectPath, projectSession), errorLocale)
    return
  }
  if (intent.workflow === 'generate_blueprint') {
    requireGuardAccepted(await guardDirectoryGeneration(projectSession.projectPath, projectSession), errorLocale)
    return
  }
  if (intent.workflow === 'generate_draft') {
    requireGuardAccepted(await guardChapterWriting(intent.chapterNumber, projectSession.projectPath, projectSession), errorLocale)
  }
}

function currentProjectFor(projectSession: ProjectSessionContext, uiLocale: Locale) {
  const project = useProjectStore.getState().currentProject
  if (!project || !sameProjectSessionContext(projectSession, projectSessionContextFromProject(project))) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('当前项目会话已切换，工作流未启动', 'The project session changed, so the workflow did not start.', 'プロジェクトのセッションが切り替わったため、ワークフローを開始しませんでした。') })
  }
  return project
}

async function definitionFor(
  intent: CreativeIntent,
  projectSession: ProjectSessionContext,
  generationModelId: string | undefined,
  uiLocale: Locale,
): Promise<WorkflowDefinition> {
  const project = currentProjectFor(projectSession, uiLocale)

  if (intent.workflow === 'generate_architecture') {
    return createArchitectureWorkflow({
      projectPath: project.path,
      projectSession,
      targetUnits: intent.targetUnits,
      selectedSteps: intent.selectedSteps,
      stepGuidance: intent.stepGuidance,
      synopsisRange: intent.synopsisRange ?? null,
      resumeSynopsis: intent.resumeSynopsis,
      resumeWorldBuilding: intent.resumeWorldBuilding,
      expectedRecoveryHandle: intent.expectedRecoveryHandle,
    }, uiLocale)
  }
  if (intent.workflow === 'generate_blueprint') {
    return createDirectoryWorkflow(intent.params ?? { mode: 'full' }, project.path, projectSession, uiLocale)
  }
  if (intent.workflow === 'generate_draft') {
    if (!Number.isInteger(intent.chapterNumber) || intent.chapterNumber < 1) {
      throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('写稿需要有效的 chapter_number（从 1 开始）', 'Drafting needs a valid chapter_number (starting from 1).', '草稿を書くには、chapter_number に 1 以上の有効な章番号を指定してください。') })
    }
    const blueprint = await ipc.invokeWithProjectSession(
      projectSession,
      'db:blueprint-get',
      intent.chapterNumber,
      project.path,
    )
    currentProjectFor(projectSession, uiLocale)
    if (!blueprint) {
      throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`第 {chapterNumber} 章蓝图不存在；请先运行 generate_blueprint 工作流`, `Chapter {chapterNumber} has no blueprint. Run the generate_blueprint workflow first.`, `第 {chapterNumber} 章のブループリントがありません。先に generate_blueprint ワークフローを実行してください。`, { chapterNumber: intent.chapterNumber }) })
    }
    return createChapterWorkflow({
      projectPath: project.path,
      chapterNumber: blueprint.chapterNumber,
      title: blueprint.title,
      role: blueprint.role,
      purpose: blueprint.purpose,
      characters: blueprint.characters,
      keyEvents: blueprint.keyEvents,
      suspenseHook: blueprint.suspenseHook,
      userGuidance: blueprint.userGuidance,
      wordsTarget: normalizeChapterWordsTarget(project.novelConfig.wordsPerChapter),
      ...filledBlueprintBridge(blueprint),
    }, projectSession, { generationModelId, uiLocale })
  }

  throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note(`{workflow} 需要明确的草稿 ID 和不可变正文快照；请先打开目标草稿后从编辑器启动`, `{workflow} needs an explicit draft ID and a fixed snapshot of its text. Open the target draft and start it from the editor.`, `{workflow} には草稿 ID とその時点の本文が必要です。対象の草稿を開き、エディターから開始してください。`, { workflow: authorOwned(intent.workflow) }) })
}

export async function launchCreativeWorkflow(
  intent: CreativeIntent,
  projectSession: ProjectSessionContext,
  options: CreativeWorkflowLaunchOptions = {},
): Promise<CreativeWorkflowLaunchReceipt> {
  const generationModelId = options.generationModelId?.trim() || undefined
  const uiLocale = useLocaleStore.getState().locale
  const errorLocale = errorLocaleForRun(uiLocale, currentInterfaceLocale())
  currentProjectFor(projectSession, uiLocale)
  await guardIntent(intent, projectSession, errorLocale)
  currentProjectFor(projectSession, uiLocale)
  const definition = await definitionFor(
    intent,
    Object.freeze({ ...projectSession }),
    generationModelId,
    uiLocale,
  )
  currentProjectFor(projectSession, uiLocale)

  const conflict = useWorkflowStore.getState().getResourceConflict(definition)
  if (conflict) {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), workflowResourceConflict(conflict.title))
  }

  const runId = randomUUID()
  options.assertActive?.()
  const completion = useWorkflowStore.getState().startWorkflow({ ...definition, runId, uiLocale,
    ...(generationModelId ? { generationModelId } : {}) })
  void completion.catch((error) => {
    useWorkflowStore.getState().addLog(
      'error',
      uiLocale === 'en-US'
        ? `[Failed] Workflow errored after launch: ${displayedErrorMessage(errorLocale, error)}`
        : `[失败] 工作流启动后异常：${displayedErrorMessage(errorLocale, error)}`,
      uiLocale,
    )
  })

  const state = useWorkflowStore.getState()
  const registered = state.activeRuns.find(run => run.id === runId)
    ?? state.history.find(run => run.id === runId)
  if (!registered || registered.status === 'failed') {
    throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), registered?.failure ?? { note: note(
      '工作流未能注册到任务中心，已拒绝报告启动成功',
      'The workflow was not registered in the task center, so its launch was not reported as successful.',
      '「実行」にワークフローを登録できず、開始を確認できませんでした。',
    ) })
  }
  options.onRegistered?.()

  return Object.freeze({
    accepted: true,
    workflow: intent.workflow,
    projectPath: registered.projectPath,
    projectSession: Object.freeze({ ...projectSession }),
    runId: registered.id,
    status: registered.status,
  })
}

export const CreativeWorkflowLauncher = Object.freeze({ launch: launchCreativeWorkflow })
