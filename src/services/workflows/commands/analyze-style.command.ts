import { assertImportCompletionNotStopped, frozenImportContext, importGenerationSelection } from './import-novel.command'
import type { MainGenerationRunHandle } from '../../generation/generation-runtime'
import { BaseWorkflowCommand, CommandExecuteParams, type WorkflowGenerationRuntimeDependencies } from './base-command'
import { useProjectStore } from '../../../stores/project-store'
import { composePromptSystemRole, resolvePromptTemplate } from '../../prompt-templates'
import { BasePromptBuilder } from '../../prompts/prompt-builder'
import { ipc } from '../../ipc-client'
import { specificWriteFailure } from '../../specific-write-failure'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import {
  requireWorkflowProjectSession,
  workflowUiText,
  workflowWritingLanguage,
  workflowMainProcessError,
} from '../workflow-project-session'
import type { ImportedChapter } from './import-novel.command'
import { promptLanguageText } from '../../prompt-language'
import type { WritingLanguage } from '../../../shared/writing-language'
import { authorError, catalogNote } from '../../../i18n/app-errors'

export interface AnalyzeWritingStyleOptions {
  sampleText?: string
  sampleTexts?: string[]
  chapters?: ImportedChapter[]
  fillEmpty?: boolean
}

export class AnalyzeWritingStyleCommand extends BaseWorkflowCommand<string> {
  constructor(
    private options: AnalyzeWritingStyleOptions = {},
    generationDependencies?: WorkflowGenerationRuntimeDependencies,
    private readonly persistWritingStyle?: (writingStyle: string, generationRunHandle?: MainGenerationRunHandle) => Promise<string | void>,
  ) {
    super(generationDependencies)
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    const selection = importGenerationSelection(params.context, 'style')
    if (selection) return this.executeWithGenerationRuntime('text', params, () => this.executeWithinGeneration(params, true), { operation: 'analyze-writing-style', promptKeys: ['analyze_writing_style'], skillStages: [], output: 'visible-text', ...selection })
    return this.executeWithinGeneration(params)
  }

  private async executeWithinGeneration({ context, callbacks, step }: CommandExecuteParams, importRuntime = false): Promise<string> {
    const projectSession = requireWorkflowProjectSession(context)
    const frozen = importRuntime ? frozenImportContext(context) : undefined
    const writingLanguage = frozen?.core.writingLanguage ?? workflowWritingLanguage(context)
    const text = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const project = useProjectStore.getState().currentProject
    if (!project || !sameProjectSessionContext(
      projectSession,
      projectSessionContextFromProject(project),
    )) throw authorError(context.interfaceLocale, { note: catalogNote('error.styleAnalysisProjectChanged') })

    const expectedConfig = structuredClone(project.novelConfig)
    if (importRuntime && (!frozen || frozen.slot.stage !== 'style')) throw new Error('IMPORT_GENERATION_CONTEXT_REQUIRED')
    const sampleTexts = frozen ? this.collectProvidedSamples(writingLanguage, { chapters: frozen.chapters }) : this.collectProvidedSamples(writingLanguage)
    const selectedFinalizedDraftIds: number[] = []
    const authorInputs = this.collectAuthorInputs()

    if (sampleTexts.length > 0) {
      callbacks.log(text(
        `正在分析导入文本样本文风（${sampleTexts.length} 段）...`,
        `Analyzing ${sampleTexts.length} imported text ${sampleTexts.length === 1 ? 'sample' : 'samples'}...`,
      ))
    } else {
      callbacks.log(text('正在采样已有章节正文...', 'Sampling existing chapter text...'))

      try {
        const maxChap = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-max-finalized-chapter', context.projectPath)
        if (maxChap <= 0) {
          callbacks.log(text('无已写章节，无法分析文风', 'No written chapters are available for writing-style analysis.'))
          return ''
        }

        const startChap = Math.max(1, maxChap - 4)
        for (let c = maxChap; c >= startChap; c--) {
          const meta = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-finalized', c, context.projectPath)
          if (meta) {
            const full = await ipc.invokeWithProjectSession(projectSession, 'db:draft-get-full', meta.id, context.projectPath)
            if (full?.content?.trim()) {
              selectedFinalizedDraftIds.push(full.id)
              sampleTexts.push(full.content.trim().slice(0, 2000))
            }
          }
        }
        callbacks.log(text(
          `  已采样 ${sampleTexts.length} 章正文`,
          `  Sampled ${sampleTexts.length} ${sampleTexts.length === 1 ? 'chapter' : 'chapters'}`,
        ))
      } catch {
        callbacks.log(text('提取定稿内容失败', 'Failed to read finalized chapter content.'))
        return ''
      }
    }

    if (sampleTexts.length === 0) {
      callbacks.log(text('采样文本为空，跳过文风分析', 'The sample text is empty; skipping writing-style analysis.'))
      return ''
    }

    const template = frozen ? frozen.prompts.analyze_writing_style
      : await resolvePromptTemplate('analyze_writing_style', projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: catalogNote('error.styleAnalysisTemplateMissing') })

    const sampleText = sampleTexts.join('\n\n---\n\n')
    const prompt = new BasePromptBuilder(template, writingLanguage)
      ; (prompt as unknown as { variables: { sample_text: string } }).variables = { sample_text: sampleText }
    const finalPrompt = prompt.build()

    callbacks.log(text('调用 AI 分析文风特征...', 'Running AI writing-style analysis...'))
    const generate = async () => {
      const completion = await this.callLLMResult(
        finalPrompt,
        composePromptSystemRole(template, writingLanguage),
        callbacks,
        { purpose: 'analyze-writing-style', reasoningStage: 'review' },
        context,
      )
      if (importRuntime) assertImportCompletionNotStopped(completion, callbacks, context)
      if (completion.finishReason !== 'stop') throw this.createIncompleteCompletionError(context, completion.finishReason, completion.receipt)
      const result = completion.content
      this.assertNotCancelled(context)

      const cleanResult = this.stripThinkingTags(result).trim()
      if (!cleanResult) {
        callbacks.log(text('文风分析返回空结果', 'Writing-style analysis returned an empty result.'))
        return ''
      }

      this.assertNotCancelled(context)
      const mainOwned = this.requireGenerationExecution().mainOwned
      const fillEmpty = this.options.fillEmpty === true && this.persistWritingStyle !== undefined
      let savedStyle = cleanResult
      if (fillEmpty || (!mainOwned && this.persistWritingStyle)) {
        const handle = mainOwned ? context.mainGenerationRunHandle : undefined
        if (mainOwned && !handle) throw new Error('GENERATION_COMMIT_HANDLE_REQUIRED')
        const persisted = handle ? await this.persistWritingStyle!(cleanResult, handle) : await this.persistWritingStyle!(cleanResult)
        savedStyle = persisted ?? cleanResult
      } else if (mainOwned) {
        const handle = context.mainGenerationRunHandle
        if (!handle) throw new Error('GENERATION_COMMIT_HANDLE_REQUIRED')
        const saved = await useProjectStore.getState().commitGeneratedNovelConfig(
          { writingStyle: cleanResult }, expectedConfig, projectSession, handle,
          this.persistWritingStyle ? async () => {
            const persisted = await this.persistWritingStyle!(cleanResult, handle)
            return persisted === undefined ? undefined : { writingStyle: persisted }
          } : undefined,
        )
        if (!saved) throw authorError(context.interfaceLocale, { note: catalogNote('error.styleAnalysisSaveFailed') })
      } else {
        const saveResult = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-update',
          { writingStyle: cleanResult }, context.projectPath)
        if (!saveResult.success) throw workflowMainProcessError(context.interfaceLocale, specificWriteFailure(saveResult), '文风特征保存失败', 'Failed to save the writing-style profile.', '文体の特徴を保存できませんでした。')
      }
      if (!sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )) {
        throw authorError(context.interfaceLocale, { note: catalogNote('error.styleAnalysisNotApplied') })
      }
      this.assertNotCancelled(context)
      const { publishSavedNovelConfig, updateNovelConfig } = useProjectStore.getState()
      if (fillEmpty) publishSavedNovelConfig({ writingStyle: savedStyle }, projectSession, 'unsaved-edits')
      else if (!mainOwned) updateNovelConfig({ writingStyle: savedStyle }, projectSession)
      callbacks.log(text(
        '文风特征已保存到小说配置',
        'Writing-style profile saved to the novel configuration',
      ))

      return cleanResult
    }
    if (importRuntime) return generate()
    return this.executeWithGenerationRuntime('text', { context, callbacks, step }, generate, { operation: 'analyze-writing-style', promptKeys: ['analyze_writing_style'], skillStages: [], output: 'visible-text', selectedFinalizedDraftIds, authorInputs })
  }

  private collectAuthorInputs(): { id: string; text: string }[] {
    const inputs: { id: string; text: string }[] = []
    if (this.options.sampleText?.trim()) inputs.push({ id: 'style:sample', text: this.options.sampleText })
    this.options.sampleTexts?.forEach((text, index) => {
      if (text.trim()) inputs.push({ id: `style:sample:${index}`, text })
    })
    this.pickRepresentativeChapters(this.options.chapters ?? []).forEach((chapter, index) => {
      if (chapter.content.trim()) inputs.push({ id: `style:imported-chapter:${index}:${chapter.number}`, text: chapter.content })
    })
    return inputs
  }

  private collectProvidedSamples(writingLanguage: WritingLanguage, options = this.options): string[] {
    const samples: string[] = []
    if (options.sampleText?.trim()) {
      samples.push(options.sampleText.trim().slice(0, 4000))
    }
    if (options.sampleTexts) {
      for (const sample of options.sampleTexts) {
        if (sample.trim()) samples.push(sample.trim().slice(0, 4000))
      }
    }
    if (options.chapters) {
      const selected = this.pickRepresentativeChapters(options.chapters)
      for (const chapter of selected) {
        if (chapter.content.trim()) {
          samples.push(promptLanguageText(
            writingLanguage,
            `第${chapter.number}章 ${chapter.title}\n${chapter.content.trim().slice(0, 2000)}`,
            `Chapter ${chapter.number}: ${chapter.title}\n${chapter.content.trim().slice(0, 2000)}`,
          ))
        }
      }
    }
    return samples
  }

  private pickRepresentativeChapters(chapters: ImportedChapter[]): ImportedChapter[] {
    if (chapters.length <= 5) return chapters
    const picked = new Map<number, ImportedChapter>()
    for (const chapter of chapters.slice(0, 3)) picked.set(chapter.number, chapter)
    for (const chapter of chapters.slice(-2)) picked.set(chapter.number, chapter)
    return Array.from(picked.values()).sort((a, b) => a.number - b.number)
  }
}
