import type { CommandExecuteParams, WorkflowGenerationRuntimeDependencies } from './base-command'
import type { ChapterInfo } from '../chapter-workflow'
import type { PreparedReviewRevisionContext } from '../../../shared/review-revision-generation'
import { ReviewRevisionCommand, type ReviewRevisionCommandSource } from './review-revision-command'
import { resolvePromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder } from '../../prompts/prompt-builder'
import { promptLanguageText } from '../../prompt-language'
import {
  ChapterMaterialCapacityError,
  type ReviewRevisionMaterialAdmission,
} from '../chapter-materials'
import { requireWorkflowProjectSession, workflowUiText } from '../workflow-project-session'
import { selectFrozenReviewRevisionMaterials } from './review-revision-materials'
import { authorError } from '../../../i18n/app-errors'
import { note } from '../../../shared/failure'

export interface RefineDraftParams extends ReviewRevisionCommandSource {
  chapterInfo: ChapterInfo
  mergedGuidance?: string
  userRefinePrompt?: string
  shortSummary?: string
}

export { reviewHistoryMaterials as refineHistoryMaterials } from './review-revision-materials'

const HISTORY_RENDERED_COPIES = 2

export class RefineDraftCommand extends ReviewRevisionCommand {
  constructor(params: RefineDraftParams, dependencies?: WorkflowGenerationRuntimeDependencies) {
    super('refine-draft', params, [
      { id: 'user-prompt', text: params.userRefinePrompt ?? '' },
      { id: 'merged-guidance', text: params.mergedGuidance ?? '' },
    ], {}, dependencies)
  }

  protected async generateAndCommit(prepared: PreparedReviewRevisionContext, params: CommandExecuteParams) {
    if (this.recovery?.composition && this.recovery.lastCompositionFinishReason === 'stop') {
      return this.generateRevision(prepared, params, '', '')
    }
    const frozen = prepared.materials
    const language = frozen.writingLanguage
    params.callbacks.log(workflowUiText(params.context, '正在精修章节...', 'Refining the chapter...'))
    const projectSession = requireWorkflowProjectSession(params.context)
    const template = await resolvePromptTemplate('refine_chapter', projectSession, language)
    if (!template) throw authorError(params.context.interfaceLocale, { note: note('未找到修稿模板', 'The revision prompt template was not found.', '改稿用のテンプレートが見つかりません。') })
    const blueprint = frozen.blueprints.find(item => item.chapterNumber === frozen.source.chapterNumber)
    const guidance = frozen.authorInputs.find(input => input.id === 'merged-guidance')?.text || frozen.config.globalGuidance || ''
    const userPrompt = frozen.authorInputs.find(input => input.id === 'user-prompt')?.text || ''
    const userPromptBlock = userPrompt.trim() ? promptLanguageText(language,
      `【用户额外修稿指导（最高优先级）】\n${userPrompt}`,
      `[Additional author revision guidance — highest priority]\n${userPrompt}`) : ''
    const current = { projectId: projectSession.projectId, epoch: projectSession.leaseId }
    const render = (admitted: ReviewRevisionMaterialAdmission['admitted'], legacyInfo: { projectPath?: string }) => {
      const historySummary = admitted.filter(material => material.category === 'finalized-history').map(material => material.text).join('\n\n')
      const builder = new ChapterPromptBuilder(template, language)
        .withDraftContent(frozen.source.content)
        .withChapterInfo({ ...legacyInfo, chapterNumber: frozen.source.chapterNumber,
          title: blueprint?.title ?? '', role: blueprint?.role ?? '', purpose: blueprint?.purpose ?? '',
          characters: blueprint?.characters ?? [], keyEvents: blueprint?.keyEvents ?? '' })
        .withGlobalGuidance(guidance)
        .withGlobalSummary(historySummary)
        .withShortSummary(historySummary)
        .withWordNumber(frozen.config.wordsPerChapter)
        .withWritingStyle(frozen.config.writingStyle || '')
        .withUserRefinePrompt(userPromptBlock)
      return { systemRole: builder.getSystemRole(),
        prompt: [builder.build(), ...admitted.filter(material => material.category !== 'finalized-history').map(material => material.text)].join('\n\n') }
    }
    const compose = async (legacyInfo: { projectPath?: string }) => {
      const bare = render([], legacyInfo)
      let admission: ReviewRevisionMaterialAdmission
      try {
        admission = await selectFrozenReviewRevisionMaterials(frozen, current, await this.materialAdmission(params),
          this.nonMaterialUnits(params, bare.prompt, bare.systemRole), HISTORY_RENDERED_COPIES)
      } catch (error) {
        if (!(error instanceof ChapterMaterialCapacityError)) throw error
        const blocked = error.decision.decision === 'capacity-conflict'
          ? `${error.decision.blockingSourceId}:${error.decision.blockingReason}`
          : error.decision.remainingRequired.join('、')
        params.callbacks.log(workflowUiText(params.context,
          `  必需材料超出上下文容量（${error.decision.decision}）：${blocked}`,
          `  Required material exceeds the context capacity (${error.decision.decision}): ${blocked}`))
        throw authorError(params.context.interfaceLocale, { note: note('本章修稿的必需材料超出上下文容量，已停止修稿。请精简相关作者材料或前驱后重试。', 'The required material for this revision exceeds the context capacity, so the revision stopped. Trim the required author material or predecessor and try again.', 'この章の改稿に必要な資料がモデルの入力上限を超えたため、改稿を停止しました。作者の資料や参照する前の本文を短くしてから、もう一度お試しください。') })
      }
      return { ...admission, ...render(admission.admitted, legacyInfo) }
    }
    const { decision, prompt, systemRole } = await compose({})
    const boundPrompt = this.recovery?.boundPrompt
    if (boundPrompt?.dispatched && boundPrompt.hash !== await this.promptHash(params, prompt)) {
      const legacy = await compose({ projectPath: params.context.projectPath })
      await this.bindMaterialDecision(params, legacy.decision, legacy.prompt)
      return this.generateRevision(prepared, params, render(legacy.admitted, {}).prompt, systemRole)
    }
    await this.bindMaterialDecision(params, decision, prompt)
    return this.generateRevision(prepared, params, prompt, systemRole)
  }
}
