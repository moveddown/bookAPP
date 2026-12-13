import { globalEventBus } from '../../shared/event-bus'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../shared/project-session-context'
import { errorLocaleForRun, localize } from '../../i18n/core'
import type { Locale } from '../../i18n/types'
import { useLocaleStore, currentInterfaceLocale } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import { workflowResourceKey, type WorkflowDefinition } from '../../stores/workflow-store'
import { importPlanningMaterial, type PlanningMaterial } from '../knowledge-service'
import { workflowMainProcessError } from './workflow-project-session'
import { authorOwned, note } from '../../shared/failure'
import { resultFailure, authorError } from '../../i18n/app-errors'

export interface PlanningMaterialWorkflowParams {
  projectSession: ProjectSessionContext
  materials: readonly PlanningMaterial[]
}

export interface PlanningMaterialCharacterWorkflowParams extends PlanningMaterialWorkflowParams {
  generationModelId: string
}

export function createPlanningMaterialWorkflow(
  params: PlanningMaterialWorkflowParams,
  uiLocale: Locale = useLocaleStore.getState().locale,
): WorkflowDefinition {
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  if (!sameProjectSessionContext(
    params.projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('当前项目已切换，无法导入创作资料', 'The project changed, so the planning material cannot be imported.', 'プロジェクトが切り替わったため、執筆資料をインポートできませんでした。') })
  const projectSession = Object.freeze({ ...params.projectSession })
  const materials = params.materials.map(material => Object.freeze({ ...material }))

  return {
    type: 'post_process',
    title: text('导入创作资料', 'Import planning material'),
    projectPath: projectSession.projectPath,
    projectSession,
    uiLocale,
    steps: [
      {
        name: { key: 'planning.add-to-knowledge' },
        executor: async (_step, context, callbacks) => {
          for (const [index, material] of materials.entries()) {
            const result = await importPlanningMaterial(projectSession, material)
            if (!result.success) throw workflowMainProcessError(
              context.interfaceLocale,
              resultFailure(result),
              '无法导入 {fileName}',
              'Could not import {fileName}',
              '「{fileName}」をインポートできませんでした。',
              { fileName: authorOwned(material.fileName) },
            )
            callbacks.log(text(
              `已导入 ${material.fileName}`,
              `Imported ${material.fileName}`,
            ))
            callbacks.setProgress(Math.round(((index + 1) / materials.length) * 100))
          }
          globalEventBus.emit('REFRESH_RESOURCE', {
            resources: ['all'],
            projectPath: context.projectPath,
            projectSession,
          })
        },
      },
    ],
    onComplete: {
      mode: 'silent',
      message: text('创作资料已导入本地知识库', 'Planning material was imported into the local knowledge base'),
    },
  }
}

export function createPlanningMaterialCharacterExtractionWorkflow(
  params: PlanningMaterialCharacterWorkflowParams,
  uiLocale: Locale = useLocaleStore.getState().locale,
): WorkflowDefinition {
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  if (!sameProjectSessionContext(
    params.projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('当前项目已切换，无法提取角色卡', 'The project changed, so character cards cannot be extracted.', 'プロジェクトが切り替わったため、キャラクターカードを抽出できませんでした。') })
  const generationModelId = params.generationModelId.trim()
  if (!generationModelId) throw authorError(errorLocaleForRun(uiLocale, currentInterfaceLocale()), { note: note('缺少已确认的生成模型', 'No confirmed generation model is available.', '使用する生成モデルが確定していません。') })
  const projectSession = Object.freeze({ ...params.projectSession })
  const materials = params.materials.map(material => Object.freeze({ ...material }))

  return {
    type: 'post_process',
    title: text('从创作资料提取角色卡', 'Extract character cards from planning material'),
    projectPath: projectSession.projectPath,
    projectSession,
    generationModelId,
    uiLocale,
    resourceKeys: [workflowResourceKey('character-roster')],
    steps: [
      {
        name: { key: 'planning.generate-character-candidates' },
        executor: async (step, context, callbacks) => {
          const { ExtractPlanningMaterialCharactersCommand } = await import('./commands/planning-material.command')
          return new ExtractPlanningMaterialCharactersCommand(materials).execute({ step, context, callbacks })
        },
      },
      {
        name: { key: 'planning.confirm-character-cards' },
        requiresConfirmation: true,
        executor: async (step, context, callbacks) => {
          const { CommitPlanningMaterialCharactersCommand } = await import('./commands/planning-material.command')
          await new CommitPlanningMaterialCharactersCommand().execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: {
      mode: 'silent',
      message: text('创作资料角色卡已导入', 'Character cards from the planning material were imported'),
    },
  }
}
