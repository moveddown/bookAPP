import { parsePlanningTargetUnits, assertPlanningActionRange, DEFAULT_PLANNING_ACTION_CHAPTERS } from '../../shared/plot-outline-contract'
import { globalEventBus } from '../../shared/event-bus'
import type { MainGenerationRunHandle } from '../generation/generation-runtime'
import type { ArchitecturePlanningIntent } from '../../shared/generation-owner-contract'
import { workflowResourceKey, type WorkflowDefinition, type WorkflowContext, type StepCallbacks } from '../../stores/workflow-store'
import { currentInterfaceLocale, useLocaleStore } from '../../stores/locale-store'
import { useProjectStore } from '../../stores/project-store'
import type { NovelConfig } from '../../shared/ipc-channels'
import type { ProjectSessionContext } from '../../shared/ipc-channels'
import type { WritingLanguage } from '../../shared/writing-language'
import { promptLanguageText } from '../prompt-language'
import {
  projectSessionContextFromProject,
  sameProjectPathKey,
  sameProjectSessionContext,
} from '../../shared/project-session-context'
import { randomUUID } from '../../utils/id'
import { requireWorkflowProjectSession } from './workflow-project-session'
import type { ArchitectureProjectSnapshot } from './commands/architecture.command'
import { errorLocaleForRun, localize } from '../../i18n/core'
import { authorError } from '../../i18n/app-errors'
import { note } from '../../shared/failure'
import type { Locale } from '../../i18n/types'
import { ipc } from '../ipc-client'
import { CANONICAL_PROJECT_DIRECTORY } from '../../shared/project-format'
import { architectureRecoveryHandle } from '../../shared/architecture-recovery-navigation'

export interface PartialArchData {
  premise_result?: string
  character_dynamics_result?: string
  character_state_result?: string
  world_building_result?: string
  world_building_partial_result?: string
  world_building_incomplete?: boolean
  world_building_generation_handle?: import('../generation/generation-runtime').MainGenerationRunHandle
  synopsis_generation_handle?: import('../generation/generation-runtime').MainGenerationRunHandle
  world_building_facts_fingerprint?: string
  world_building_db_hash?: string
  world_building_step_guidance?: string
  synopsis_result?: string
  synopsis_incomplete?: boolean
}

export interface ArchitectureWorkflowParams {
  restartFrom?: MainGenerationRunHandle
  targetUnits?: number
  projectPath: string
  projectSession: ProjectSessionContext
  selectedSteps?: Array<'premise' | 'characters' | 'worldbuilding' | 'synopsis'>
  stepGuidance?: Record<string, string>
  synopsisRange?: { from: number; to: number } | null
  resumeSynopsis?: boolean
  resumeWorldBuilding?: boolean
  expectedRecoveryHandle?: MainGenerationRunHandle
}

export interface ConfigGenerationWorkflowParams {
  projectPath: string
  projectSession: ProjectSessionContext
  idea: string
  totalChapters: number
  wordsPerChapter: number
  onGenerated: (config: Partial<NovelConfig>) => void
}

export function createArchitectureWorkflow(
  params: ArchitectureWorkflowParams,
  uiLocale: Locale = useLocaleStore.getState().locale,
): WorkflowDefinition {
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  const errorLocale = errorLocaleForRun(uiLocale, currentInterfaceLocale())
  const resumingSynopsis = params.resumeSynopsis === true
  const resumingWorldBuilding = params.resumeWorldBuilding === true
  if (resumingSynopsis && resumingWorldBuilding || params.restartFrom && (resumingSynopsis || resumingWorldBuilding)) {
    throw authorError(errorLocale, { note: note('一次只能恢复一个故事架构步骤', 'Only one story-architecture step can be resumed at a time.', '物語の構成は一度に 1 ステップだけ再開できます。') })
  }
  const sel = resumingSynopsis || params.restartFrom
    ? ['synopsis' as const]
    : resumingWorldBuilding
      ? ['worldbuilding' as const]
      : [...(params.selectedSteps ?? ['premise', 'characters', 'worldbuilding', 'synopsis'])]
  const expectedProjectPath = params.projectPath
  const project = useProjectStore.getState().currentProject
  const currentProjectSession = projectSessionContextFromProject(project)
  if (
    !project
    || !currentProjectSession
    || !sameProjectPathKey(project.path, expectedProjectPath)
    || !sameProjectSessionContext(params.projectSession, currentProjectSession)
  ) {
    throw authorError(errorLocale, { note: note('当前项目已切换，无法启动架构生成', 'The project changed, so architecture generation cannot start.', 'プロジェクトが切り替わったため、物語の構成の生成を開始できませんでした。') })
  }
  const projectSession = Object.freeze({ ...params.projectSession })
  const synopsisRange = sel.includes('synopsis')
    ? Object.freeze({ ...(params.synopsisRange ?? { from: 1, to: Math.min(project.novelConfig.totalChapters, DEFAULT_PLANNING_ACTION_CHAPTERS) }) }) : null
  if (synopsisRange && !resumingSynopsis) assertPlanningActionRange(synopsisRange)
  const targetUnits = parsePlanningTargetUnits(params.targetUnits)
  const planningIntent: ArchitecturePlanningIntent | undefined = resumingSynopsis || resumingWorldBuilding ? undefined : Object.freeze({
    version: 'architecture-action-v1',
    priorSteps: Object.freeze((['premise', 'characters', 'worldbuilding'] as const).filter(step => sel.includes(step))),
    synopsisRange,
  })
  const projectSnapshot: ArchitectureProjectSnapshot = Object.freeze({
    targetUnits,
    expectedProjectPath,
    novelConfig: Object.freeze({ ...project.novelConfig }),
    ...(planningIntent ? { planningIntent } : {}),
  })
  const guidance = params.stepGuidance || {}
  const expectedRecoveryHandle = params.expectedRecoveryHandle ? Object.freeze({ ...params.expectedRecoveryHandle }) : undefined
  const recoveryHandle = async (context: WorkflowContext, kind: 'worldbuilding' | 'synopsis') => {
    const session = requireWorkflowProjectSession(context)
    const result = await ipc.invokeWithProjectSession(session, 'fs:read-json',
      `${expectedProjectPath}/${CANONICAL_PROJECT_DIRECTORY}/partial_arch.json`, expectedProjectPath)
    const partial = result.success ? result.data : undefined
    const handle = architectureRecoveryHandle(partial, kind, session.projectId)
    if (!handle) throw authorError(errorLocale, { note: note('此候选缺少可恢复的运行记录，请保留或复制候选后重新生成。', 'This candidate has no recoverable run record. Keep or copy it before generating again.', 'この候補には再開できる実行記録がありません。候補を残すかコピーしてから、生成し直してください。') })
    if (expectedRecoveryHandle && (['projectId', 'epoch', 'rootActionId', 'runId'] as const)
      .some(key => handle[key] !== expectedRecoveryHandle[key])) throw authorError(errorLocale, { note: note('恢复记录已变化，已拒绝改用另一运行；请重新查看候选后再继续。', 'The recovery record changed. A different run was not substituted; review the candidate again before continuing.', '復元記録が変わったため、別の実行には切り替えませんでした。候補を確認し直してから続けてください。') })
    context.data.partial = partial
    return handle
  }

  const allSteps = [
    {
      name: { key: 'architecture.premise' } as const,
      key: 'premise',
      executor: async (step: unknown, context: WorkflowContext, callbacks: StepCallbacks) => {
        context.data.stepGuidance = guidance
        const { GenerateCoreSeedCommand } = await import('./commands/architecture.command')
        return new GenerateCoreSeedCommand(projectSnapshot).execute({ step, context, callbacks })
      },
    },
    {
      name: { key: 'architecture.characters' } as const,
      key: 'characters',
      executor: async (step: unknown, context: WorkflowContext, callbacks: StepCallbacks) => {
        context.data.stepGuidance = guidance
        const { GenerateCharactersCommand } = await import('./commands/architecture.command')
        return new GenerateCharactersCommand(projectSnapshot).execute({ step, context, callbacks })
      },
    },
    {
      name: { key: 'architecture.worldbuilding' } as const,
      key: 'worldbuilding',
      executor: async (step: unknown, context: WorkflowContext, callbacks: StepCallbacks) => {
        context.data.stepGuidance = guidance
        const { GenerateWorldBuildingCommand } = await import('./commands/architecture.command')
        return new GenerateWorldBuildingCommand(projectSnapshot, undefined, {
          resumeWorldBuilding: params.resumeWorldBuilding,
          ...(resumingWorldBuilding ? { resumeHandle: await recoveryHandle(context, 'worldbuilding') } : {}),
        }).execute({ step, context, callbacks })
      },
    },
    {
      name: { key: 'architecture.synopsis' } as const,
      key: 'synopsis',
      executor: async (step: unknown, context: WorkflowContext, callbacks: StepCallbacks) => {
        context.data.stepGuidance = guidance
        const { GeneratePlotArchitectureCommand } = await import('./commands/architecture.command')
        return new GeneratePlotArchitectureCommand(sel, projectSnapshot, undefined, {
          resumeSynopsis: params.resumeSynopsis,
          restartHandle: params.restartFrom,
          ...(resumingSynopsis ? { resumeHandle: await recoveryHandle(context, 'synopsis') } : {}),
          synopsisRange,
        }).execute({ step, context, callbacks })
      },
    },
  ]

  const finalSteps = allSteps.filter(s => sel.includes(s.key as never)).flatMap(step => step.key === 'characters'
    ? [step, {
      name: { key: 'architecture.adopt-characters' } as const, key: 'adopt-characters',
      requiresConfirmation: true,
      executor: async (step: unknown, context: WorkflowContext, callbacks: StepCallbacks) => {
        const { AdoptGeneratedCharactersCommand } = await import('./commands/architecture.command')
        return new AdoptGeneratedCharactersCommand().execute({ step, context, callbacks })
      },
    }] : [step])

  return {
    type: 'architecture_generation',
    title: resumingSynopsis
      ? text('继续生成情节大纲（断点续写）', 'Continue plot outline (resume)')
      : resumingWorldBuilding
        ? text('继续生成世界观（断点续写）', 'Continue worldbuilding (resume)')
        : text('生成故事架构', 'Generate story architecture'),
    projectPath: expectedProjectPath,
    projectSession,
    uiLocale,
    resourceKeys: [
      workflowResourceKey('architecture'),
      ...(sel.includes('characters') ? [workflowResourceKey('character-roster')] : []),
    ],
    readResourceKeys: [workflowResourceKey('novel-config')],
    steps: finalSteps,
    onComplete: { mode: 'silent', message: text('故事架构已生成完成！前往侧边栏「故事架构」查看', 'Story architecture is ready. Open Story Architecture from the sidebar.') },
  }
}

export function createConfigGenerationWorkflow(params: ConfigGenerationWorkflowParams): WorkflowDefinition {
  const uiLocale = useLocaleStore.getState().locale
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  const project = useProjectStore.getState().currentProject
  const currentProjectSession = projectSessionContextFromProject(project)
  if (
    !project
    || !currentProjectSession
    || !sameProjectPathKey(project.path, params.projectPath)
    || !sameProjectSessionContext(params.projectSession, currentProjectSession)
  ) {
    throw authorError(currentInterfaceLocale(), { note: note('当前项目已切换，无法启动配置生成', 'The project changed, so configuration generation cannot start.', 'プロジェクトが切り替わったため、作品設定の生成を開始できませんでした。') })
  }
  const projectSession = Object.freeze({ ...params.projectSession })
  return {
    type: 'config_generation',
    title: text('AI 生成小说配置', 'Generate novel configuration with AI'),
    projectPath: params.projectPath,
    projectSession,
    resourceKeys: [workflowResourceKey('novel-config')],
    steps: [
      {
        name: { key: 'config.fill' },
        executor: async (step, context, callbacks) => {
          const { GenerateConfigCommand } = await import('./commands/architecture.command')
          const cmd = new GenerateConfigCommand(
            params.idea,
            params.totalChapters,
            params.wordsPerChapter,
            params.onGenerated,
          )
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'silent', message: text('小说配置已自动生成完毕，请查阅确认。', 'Novel configuration is ready. Please review it.') },
  }
}

export function getPlotStructureGuide(
  structure: string,
  totalChapters: number,
  writingLanguage: WritingLanguage,
): string {
  const language = writingLanguage
  const ch20 = Math.round(totalChapters * 0.2)
  const ch25 = Math.round(totalChapters * 0.25)
  const ch50 = Math.round(totalChapters * 0.5)
  const ch75 = Math.round(totalChapters * 0.75)

  switch (structure) {
    case 'heros_journey':
      return promptLanguageText(language, `【英雄之旅·十二阶段】（严格按以下阶段组织大纲）\n建议章节分配：全书共 ${totalChapters} 章...`, `[Hero's journey — twelve stages]\nOrganize the outline across exactly ${totalChapters} chapters.`)
    case 'save_the_cat':
      return promptLanguageText(language, `【节拍表·十五拍】（严格按以下节拍组织大纲）\n建议章节分配：全书共 ${totalChapters} 章...`, `[Save the Cat — fifteen beats]\nOrganize the beats across exactly ${totalChapters} chapters.`)
    case 'kishotenketsu':
      return promptLanguageText(language, `【起承转合·四段式】（严格按以下四段组织大纲）
建议章节分配：全书共 ${totalChapters} 章
起（约第1章~第${ch25}章，占总篇幅约25%）：介绍世界、角色和日常，建立读者认同
承（约第${ch25 + 1}章~第${ch50}章，占总篇幅约25%）：延续与深化，展现角色关系和冲突苗头
转（约第${ch50 + 1}章~第${ch75}章，占总篇幅约25%）：核心转折，出人意料的变化打破既有格局
合（约第${ch75 + 1}章~第${totalChapters}章，占总篇幅约25%）：收束所有线索，揭示主题，给出结局`, `[Kishōtenketsu — four parts]
Ki, chapters 1–${ch25}: establish the world and characters.
Shō, chapters ${ch25 + 1}–${ch50}: develop relationships and emerging tensions.
Ten, chapters ${ch50 + 1}–${ch75}: introduce the central reversal.
Ketsu, chapters ${ch75 + 1}–${totalChapters}: connect the threads, reveal the theme, and resolve the story.`)
    case 'multi_thread':
      return promptLanguageText(language, `【多线叙事】（按多条故事线并行推进的方式组织大纲）
建议章节分配：全书共 ${totalChapters} 章
需要明确以下要素：
1. 主线数量：设定2-4条独立又交织的故事线，每条有独立主角或视角
2. 交汇节点：每条线在第${ch25}章、第${ch50}章、第${ch75}章左右安排交汇碰撞
3. 节奏编排：各线交替出现的节奏，避免某条线长期消失
4. 最终合流：在第${ch75}章前后所有线索开始汇聚，走向统一高潮`, `[Multi-thread structure]
Plan 2–4 distinct but intersecting lines across ${totalChapters} chapters.
Create collisions near chapters ${ch25}, ${ch50}, and ${ch75}; rotate viewpoints without abandoning a line; begin the final convergence near chapter ${ch75}.`)
    case 'freeform':
      return promptLanguageText(language, `【自由结构】（不限定特定叙事框架，根据故事内容自然编排）
全书共 ${totalChapters} 章。
请根据故事类型和内容特点自行设计最合适的叙事节奏。
核心原则：
1. 保证每10-20章有一个小高潮或悬念释放点
2. 全书应有清晰的开篇建置（前10-15%）和收尾段落（后10-15%）
3. 中段避免节奏单一，适时安排转折点
4. 允许插叙、倒叙、片段式叙事等灵活手法`, `[Freeform structure]
Design the most suitable rhythm across ${totalChapters} chapters. Establish a clear opening and ending, vary the middle, release suspense regularly, and use nonlinear techniques only when they serve the story.`)
    case 'three_act':
    default:
      return promptLanguageText(language, `【三幕结构】（严格按以下结构组织大纲）
建议章节分配：全书共 ${totalChapters} 章
第一幕：建置（约第1章~第${ch20}章，占总篇幅约20%）
第二幕：对抗与发展（约第${ch20 + 1}章~第${ch75}章，占总篇幅约55%）
第三幕：高潮与结局（约第${ch75 + 1}章~第${totalChapters}章，占总篇幅约25%）`, `[Three-act structure]
Act I — setup: chapters 1–${ch20}.
Act II — confrontation and development: chapters ${ch20 + 1}–${ch75}.
Act III — climax and resolution: chapters ${ch75 + 1}–${totalChapters}.`)
  }
}

export function getNarrativePOVLabel(pov: string, writingLanguage: WritingLanguage): string {
  const language = writingLanguage
  const labels: Record<WritingLanguage, Record<string, string>> = {
    'zh-CN': {
    first_person: '第一人称',
    third_limited: '第三人称有限视角',
    third_omniscient: '第三人称全知视角',
    multi_pov: '多视角轮换',
    },
    'en-US': {
      first_person: 'first person',
      third_limited: 'third-person limited',
      third_omniscient: 'third-person omniscient',
      multi_pov: 'rotating multiple viewpoints',
    },
  }
  return labels[language][pov] || pov
}

export async function migrateLegacyCharacterRoster(projectPath: string, options: { recoveryHandle?: MainGenerationRunHandle; restart?: boolean } = {}): Promise<void> {
  const uiLocale = useLocaleStore.getState().locale
  const text = (zhCNText: string, enUSText: string) => localize(uiLocale, zhCNText, enUSText)
  const project = useProjectStore.getState().currentProject
  const projectSession = projectSessionContextFromProject(project)
  const projectChanged = () => authorError(currentInterfaceLocale(), { note: note('当前项目已切换，请在原项目中重试', 'The project changed. Return to the original project and try again.', 'プロジェクトが切り替わりました。元のプロジェクトでもう一度お試しください。') })
  if (!project || !projectSession || !sameProjectPathKey(project.path, projectPath)) throw projectChanged()
  if (!sameProjectSessionContext(
    projectSession,
    projectSessionContextFromProject(useProjectStore.getState().currentProject),
  )) throw projectChanged()

  const source = await ipc.invokeWithProjectSession(projectSession, 'legacy-roster:read-source')
  const requiresAdoption = !!options.recoveryHandle || source.snapshot.migrationState !== 'legacy_cards_preserved'
  const { useWorkflowStore } = await import('../../stores/workflow-store')
  const runId = randomUUID()
  const completedRunId = await useWorkflowStore.getState().startWorkflow({
    runId,
    type: 'post_process',
    title: text('修复：旧版角色名单', 'Repair: legacy cast'),
    projectPath,
    projectSession,
    resourceKeys: [workflowResourceKey('character-roster')],
    steps: [{
      name: { key: 'cast.repair-legacy' },
      executor: async (_step, context, callbacks) => {
        const { RepairLegacyCharacterRosterCommand } = await import('./commands/legacy-character-roster-repair.command')
        return new RepairLegacyCharacterRosterCommand({
          expectedProjectPath: projectPath,
          ...options, expectedMode: requiresAdoption ? 'model' : 'existing',
        }).execute({ step: _step, context, callbacks })
      },
    }, ...(requiresAdoption ? [{
      name: { key: 'cast.confirm-proposals' } as const,
      requiresConfirmation: true,
      executor: async (_step: Parameters<WorkflowDefinition['steps'][number]['executor']>[0], context: WorkflowContext, callbacks: StepCallbacks) => {
        const { AdoptGeneratedCharactersCommand } = await import('./commands/architecture.command')
        const result = await new AdoptGeneratedCharactersCommand().execute({ step: _step, context, callbacks })
        const session = requireWorkflowProjectSession(context)
        if (sameProjectSessionContext(session, projectSessionContextFromProject(useProjectStore.getState().currentProject))) globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: 'characters.md', projectPath: session.projectPath, projectSession: session, runId: context.runId })
        return result
      },
    }] : [])],
  })
  const completedRun = useWorkflowStore.getState().history.find(run => run.id === completedRunId)
  if (!completedRun || completedRun.status !== 'completed') {
    throw authorError(currentInterfaceLocale(), completedRun?.failure ?? { note: note(
      '旧版角色名单修复未完成；原文和已有角色卡均未被覆盖。',
      'Legacy cast repair did not complete; the original text and existing cards were not overwritten.',
      '旧版の登場人物一覧の修復は完了しませんでした。元の文章と既存のキャラクターカードはそのまま残っています。',
    ) })
  }
}
