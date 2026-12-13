import { chapterTimeContinuity } from '../../../shared/chapter-time-continuity'
import { ignoreFailure } from '../../../shared/ignore-failure'
import { authorError, displayedErrorMessage, resultFailure } from '../../../i18n/app-errors'
import { authorOwned, failureCode, note } from '../../../shared/failure'
import { sanitizeDraftText, composeDraftVisibleContinuation, DRAFT_CONDENSE_PURPOSE, DRAFT_VISIBLE_TEXT_VERSION, isDraftVisibleTextVersion, type DraftVisibleTextVersion } from '../../../shared/draft-visible-text'
import { DRAFT_RECONCILE_PURPOSE, draftReconciliationBlock } from '../../../shared/draft-reconciliation'
import { DEFAULT_MATERIAL_ADMISSION } from '../../../shared/generation-owner-contract'
import { DRAFT_SHORT_OUTLINE_PURPOSE, DRAFT_SHORT_OUTLINE_UNITS, draftShortOutlinePrompt, draftShortOutlineBlock, draftShortOutlineTask } from '../../../shared/draft-short-outline'
import { isWorkflowCancellation, WorkflowCancelledError } from '../workflow-cancellation'
export { sanitizeDraftText } from '../../../shared/draft-visible-text'
import { createWorkflowMainGenerationRuntime, type WorkflowMainGenerationRequest } from '../workflow-main-generation'
import type { MainGenerationRunHandle } from '../../generation/generation-runtime'
import { formatResourceUri } from '../../../shared/project-paths'
import {
  BaseWorkflowCommand,
  injectWritingSkillIntoSession,
  injectWritingSkillIntoTask,
  keepReceiptFailuresOnCancel,
  type CommandExecuteParams,
  type LLMCompletion,
} from './base-command'
import { routeModelId } from '../../model-routing'
import { useProjectStore } from '../../../stores/project-store'
import { hashAuthorText } from '../../../shared/source-ref'
import { resolvePromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder } from '../../prompts/prompt-builder'
import { ipc } from '../../ipc-client'
import { unwrapKnowledgeValue } from '../../knowledge-service'
import { projectSessionContextFromProject, sameProjectSessionContext } from '../../../shared/project-session-context'
import type { ProjectSessionContext } from '../../../shared/ipc-channels'
import {
  requireWorkflowProjectSession,
  workflowUiText,
  workflowWritingLanguage,
  workflowMainProcessError,
} from '../workflow-project-session'
import {
  DIR_PROMPTS
} from '../../../shared/project-paths'
import type { ChapterInfo } from '../chapter-workflow'
import { normalizeChapterWordsTarget } from '../chapter-creation-parameters'
import {
  type CreateGenerationRuntimeOptions,
  type GenerationRuntime,
} from '../../generation/generation-runtime'
import {
  isTerminalProviderFailure,
  throwIfTerminalProviderFailure,
  type GenerationAttemptReceipt,
  type GenerationOutcome,
  type GenerationSession,
  TerminalProviderFailureError,
} from '../../generation/generation-harness'
import { networkFailureNote } from '../../generation/prompt-budget-failure'
import { draftWriteFailure } from '../../draft-write-failure'
import { createBoundedCompletionError } from '../bounded-completion'
import type { WritingLanguage } from '../../../shared/writing-language'
import type { FinalizedContinuityProjection } from '../../../shared/finalized-continuity'
import { chapterThreadTasks, parseChapterThreadTasks, type ChapterThreadTask } from '../../../shared/narrative-thread'
import { activeNarrativeThreadBlock, listRelevantNarrativeThreads, readCharacterProfiles, threadScheduleNote } from '../chapter-context-readers'
import { promptLanguageText } from '../../prompt-language'
import { countDraftUnits, DRAFT_UNIT_NAMES, draftTargetUnitRange } from '../../../shared/draft-units'
import { recoveryChapterSource } from '../../../shared/recovery-candidate'
import { BLUEPRINT_BRIDGE_FIELDS, filledBlueprintBridge, type BlueprintBridge } from '../../../shared/blueprint-bridge-fields'
import type { CharacterTimelinePromptLines } from '../../../shared/character-timeline-prompt'
import {
  assembleChapterMaterials,
  ChapterMaterialCapacityError,
  type ChapterMaterialAssembly,
  type ChapterMaterialReference,
  type FinalizedMaterialSource,
  type SelectedCandidateDraft,
} from '../chapter-materials'
import type { DraftSourceDependency } from '../../../shared/draft-source-dependency'
import { pluralEn } from '../../../shared/plural-en'

export { countDraftUnits } from '../../../shared/draft-units'
export { previousChapterEnding } from '../chapter-materials'

const MAX_AUTO_CONTINUE_ROUNDS = 7
const NEXT_CHAPTER_HEAD_MAX_CHARS = 1200
const CROSS_CHAPTER_REUSE_CJK_NGRAM_CHARS = 8
const CROSS_CHAPTER_REUSE_ENGLISH_NGRAM_CHARS = 20
const CROSS_CHAPTER_REUSE_LONG_RUN_CHARS = 80
const STREAM_PREVIEW_INTERVAL_MS = 250

type ChapterHeading = Readonly<{
  lineIndex: number
  from: number
  to: number
  markdownLevel: number
}>

function parseChapterHeading(line: string, lineIndex: number): ChapterHeading | null {
  const match = /^\s*(?:(#{1,6})[\t ]+)?(?:第\s*([1-9]\d*)(?:\s*[–—-]\s*([1-9]\d*))?\s*章|Chapters?[\t ]+([1-9]\d*)(?:[\t ]*[–—-][\t ]*([1-9]\d*))?)(?=[\t ]*(?:[:：.．—-]|$))/iu.exec(line)
  if (!match) return null
  if (!match[1] && !/^[\t ]*[:：]\s*\S/u.test(line.slice(match[0].length))) return null
  const from = Number(match[2] ?? match[4])
  const to = Number(match[3] ?? match[5] ?? from)
  return {
    lineIndex,
    from,
    to,
    markdownLevel: match[1]?.length ?? 0,
  }
}

export function synopsisForDraftChapter(synopsis: string, chapterNumber: number): string {
  if (/^\s*(?:`{3,}|~{3,})/mu.test(synopsis)) return synopsis.trim()
  const lines = synopsis.trim().split(/\r?\n/u)
  const headings = lines
    .map((line, lineIndex) => parseChapterHeading(line, lineIndex))
    .filter((heading): heading is ChapterHeading => heading !== null)
  if (headings.length < 2) return synopsis.trim()

  const firstLevel = headings[0]!.markdownLevel
  const hasConsistentHeadingStyle = headings.every(heading => heading.markdownLevel === firstLevel)
  const hasStrictChapterOrder = headings.every((heading, index) => (
    heading.from <= heading.to
    && (index === 0 || heading.from > headings[index - 1]!.to)
  ))
  const currentHeadings = headings.filter(heading => heading.from <= chapterNumber && chapterNumber <= heading.to)
  if (!hasConsistentHeadingStyle || !hasStrictChapterOrder || currentHeadings.length !== 1) {
    return synopsis.trim()
  }

  const headingsByLine = new Map(headings.map(heading => [heading.lineIndex, heading]))
  let activeRange: Pick<ChapterHeading, 'from' | 'to'> | null = null
  const projected: string[] = []
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!
    const chapterHeading = headingsByLine.get(lineIndex)
    if (chapterHeading) {
      activeRange = chapterHeading
    } else {
      const markdownHeading = /^\s*(#{1,6})\s+/u.exec(line)
      if (markdownHeading && (firstLevel === 0 || markdownHeading[1]!.length <= firstLevel)) {
        activeRange = null
      }
    }
    if (
      activeRange === null
      || (activeRange.from <= chapterNumber && chapterNumber <= activeRange.to)
    ) projected.push(line)
  }
  return projected.join('\n').trim()
}

function exactParagraphs(values: readonly string[]): ReadonlySet<string> {
  return new Set(values.flatMap(value => (
    value.split(/\r?\n\s*\r?\n/u).map(paragraph => paragraph.trim()).filter(Boolean)
  )))
}

function withoutExactParagraphDuplicates(content: string, duplicates: ReadonlySet<string>): string {
  return content
    .split(/\r?\n\s*\r?\n/u)
    .map(paragraph => paragraph.trim())
    .filter(paragraph => paragraph && !duplicates.has(paragraph))
    .join('\n\n')
}


const THINKING_TAGS = ['<think>', '</think>'] as const

export function visibleDraftStreamText(rawText: string): string {
  const lower = rawText.toLowerCase()
  let safeEnd = rawText.length
  const longestTag = Math.max(...THINKING_TAGS.map(tag => tag.length))
  for (let length = 1; length < longestTag && length <= rawText.length; length += 1) {
    const suffix = lower.slice(-length)
    if (THINKING_TAGS.some(tag => tag.startsWith(suffix))) {
      safeEnd = rawText.length - length
    }
  }
  return sanitizeDraftText(rawText.slice(0, safeEnd))
}

function createDraftStreamPreview(
  replaceText: ((text: string) => void) | undefined,
  composeVisibleText: (rawText: string) => string,
  initialRenderedText = '',
): { push(chunk: string): void; snapshot(): string; stop(): void } {
  let active = true
  let rawText = ''
  let renderedText = initialRenderedText
  let lastRenderedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const render = () => {
    timer = undefined
    if (!active || !replaceText) return
    const nextText = composeVisibleText(rawText)
    if (nextText === renderedText) return
    renderedText = nextText
    lastRenderedAt = Date.now()
    replaceText(nextText)
  }

  return {
    push(chunk) {
      if (!active) return
      rawText += chunk
      if (!replaceText || timer) return
      if (lastRenderedAt === 0) {
        render()
        return
      }
      const delay = Math.max(0, STREAM_PREVIEW_INTERVAL_MS - (Date.now() - lastRenderedAt))
      timer = setTimeout(render, delay)
    },
    snapshot() {
      return composeVisibleText(rawText)
    },
    stop() {
      active = false
      if (timer) clearTimeout(timer)
      timer = undefined
    },
  }
}

export const DRAFT_GENERATION_BUDGET = Object.freeze({
  maxAttempts: 9,
  maxRequestedOutputTokens: 32_768,
  maxRequestedOutputTokensPerAttempt: 8192,
  deadlineMs: 20 * 60_000,
})

export interface GenerateDraftCommandDependencies {
  createRuntime(options: CreateGenerationRuntimeOptions, mainRequest?: WorkflowMainGenerationRequest): Promise<GenerationRuntime>
}

export interface GenerateDraftCommandOptions {
  readonly selectedCandidateDrafts?: readonly SelectedCandidateDraft[]
  readonly resumeHandle?: MainGenerationRunHandle
  readonly batchId?: string
  readonly dependencies?: Partial<GenerateDraftCommandDependencies>
}

const DEFAULT_DEPENDENCIES: GenerateDraftCommandDependencies = {
  createRuntime: (_options, mainRequest) => {
    if (!mainRequest) throw new Error('DRAFT_MAIN_GENERATION_REQUEST_REQUIRED')
    return createWorkflowMainGenerationRuntime(mainRequest)
  },
}

type WriterChapterInfo = Pick<ChapterInfo,
  | 'chapterNumber'
  | 'title'
  | 'role'
  | 'purpose'
  | 'characters'
  | 'keyEvents'
  | 'suspenseHook'
  | 'userGuidance'
  | 'threadTasks'
> & BlueprintBridge

function toWriterChapterInfo(chapterInfo: ChapterInfo, threadTasks: readonly ChapterThreadTask[]): WriterChapterInfo {
  return {
    chapterNumber: chapterInfo.chapterNumber,
    title: chapterInfo.title,
    role: chapterInfo.role,
    purpose: chapterInfo.purpose,
    characters: chapterInfo.characters,
    keyEvents: chapterInfo.keyEvents,
    suspenseHook: chapterInfo.suspenseHook,
    userGuidance: chapterInfo.userGuidance,
    ...filledBlueprintBridge(chapterInfo),
    ...(threadTasks.length ? { threadTasks } : {}),
  }
}

function recordedThreadTasks(authorInputs: readonly { id: string; text: string }[]): ChapterThreadTask[] | null {
  const text = authorInputs.find(input => input.id === 'draft:chapter-info')?.text
  if (text === undefined) return null
  const recorded = (JSON.parse(text) as { threadTasks?: unknown }).threadTasks
  return recorded === undefined ? [] : parseChapterThreadTasks(recorded)
}

const CHARACTER_TIMELINE_INPUT_ID = 'draft:character-timeline'

function recordedCharacterTimeline(authorInputs: readonly { id: string; text: string }[]): CharacterTimelinePromptLines {
  const text = authorInputs.find(input => input.id === CHARACTER_TIMELINE_INPUT_ID)?.text
  return text === undefined ? {} : JSON.parse(text) as CharacterTimelinePromptLines
}

function threadTaskLines(tasks: readonly ChapterThreadTask[]): { zhCN: string[]; enUS: string[] } {
  return {
    zhCN: tasks.map(task => `- 本章推进或回收：${task.title}（${threadScheduleNote(task.schedule).zhCN}；作者意图：${task.authorIntent}）`),
    enUS: tasks.map(task => `- Advance or resolve in this chapter: ${task.title} (${threadScheduleNote(task.schedule).enUS}; author intent: ${task.authorIntent})`),
  }
}

function hasSubstantialPreviousChapterReuse(
  previousEnding: string,
  draft: string,
  writingLanguage: WritingLanguage,
): boolean {
  const ngramCharacters = writingLanguage === 'en-US'
    ? CROSS_CHAPTER_REUSE_ENGLISH_NGRAM_CHARS
    : CROSS_CHAPTER_REUSE_CJK_NGRAM_CHARS
  const normalize = (text: string) => text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
  const previous = normalize(previousEnding)
  const nextHead = normalize(draft.slice(0, NEXT_CHAPTER_HEAD_MAX_CHARS))
  if (previous.length < ngramCharacters || nextHead.length < ngramCharacters) {
    return false
  }

  const previousNgrams = new Set<string>()
  for (let index = 0; index <= previous.length - ngramCharacters; index += 1) {
    previousNgrams.add(previous.slice(index, index + ngramCharacters))
  }

  const covered = new Uint8Array(nextHead.length)
  for (let index = 0; index <= nextHead.length - ngramCharacters; index += 1) {
    if (!previousNgrams.has(nextHead.slice(index, index + ngramCharacters))) continue
    for (let offset = index; offset < index + ngramCharacters; offset += 1) {
      covered[offset] = 1
    }
  }

  let runLength = 0
  for (let index = 0; index <= covered.length; index += 1) {
    if (covered[index]) {
      runLength += 1
      continue
    }
    if (runLength >= CROSS_CHAPTER_REUSE_LONG_RUN_CHARS) return true
    runLength = 0
  }
  return false
}

function observeWorkflowCancellation(context: CommandExecuteParams['context']): {
  signal: AbortSignal
  dispose(): void
} {
  const controller = new AbortController()
  const timer = setInterval(() => {
    if (context.cancelled) controller.abort()
  }, 25)
  if (context.cancelled) controller.abort()
  return {
    signal: controller.signal,
    dispose: () => clearInterval(timer),
  }
}

function logDraftAttempt(
  callbacks: CommandExecuteParams['callbacks'],
  context: CommandExecuteParams['context'],
  phase: { zhCN: string; enUS: string },
  receipt: GenerationAttemptReceipt,
): void {
  callbacks.log(workflowUiText(
    context,
    `  ${phase.zhCN}：本次请求输出额度 ${receipt.budget.requestedOutputTokens}` +
      `（单次额度 ${receipt.budget.maxRequestedOutputTokensPerAttempt}，` +
      `累计 ${receipt.budget.cumulativeRequestedOutputTokens}/${receipt.budget.maxRequestedOutputTokens}）`,
    `  ${phase.enUS}: request output allowance ${receipt.budget.requestedOutputTokens} ` +
      `(per-attempt allowance ${receipt.budget.maxRequestedOutputTokensPerAttempt}, ` +
      `cumulative ${receipt.budget.cumulativeRequestedOutputTokens}/${receipt.budget.maxRequestedOutputTokens})`,
  ))
}

function completionFromOutcome(outcome: GenerationOutcome): LLMCompletion {
  return { content: outcome.content, finishReason: outcome.finishReason, receipt: outcome.receipt }
}

function workflowGenerationModelId(context: CommandExecuteParams['context']): string | undefined {
  return context.generationModelId?.trim() || undefined
}

function recoveryFailureCode(error: unknown): string {
  if (isWorkflowCancellation(error)) return 'CANCELLED'
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code.slice(0, 160)
  }
  return 'GENERATION_FAILED'
}

type DraftCandidate = { text: string; finishReason: 'stop' | 'length' }

function draftTooShortError(
  context: CommandExecuteParams['context'],
  units: number,
  targetUnits: number,
): Error {
  return authorError(context.interfaceLocale, { note: workflowWritingLanguage(context) === 'en-US'
    ? note(
      '模型已声明生成结束，但正文仅约 {units}/{targetUnits} 词，明显未达到章节目标，结果未保存。请提高最大输出 Tokens、降低本章目标词数，或改用输出能力更强的模型后重试。',
      'The model reported completion, but the draft is only about {units}/{targetUnits} words and clearly misses the chapter target, so it was not saved. Increase the maximum output tokens, lower the chapter target, or use a model with greater output capacity and try again.',
      'モデルは生成を終了しましたが、本文は目標（{targetUnits}語）に対して約{units}語と短いため、保存しませんでした。「最大出力 token 数」を増やすか、章の目標の長さを減らすか、より長い本文を出力できるモデルでやり直してください。', { units, targetUnits })
    : note(
      '模型已声明生成结束，但正文仅约 {units}/{targetUnits} 字，明显未达到章节目标，结果未保存。请提高最大输出 Tokens、降低本章目标字数，或改用输出能力更强的模型后重试。',
      'The model reported completion, but the draft is only about {units}/{targetUnits} characters and clearly misses the chapter target, so it was not saved. Increase the maximum output tokens, lower the chapter target, or use a model with greater output capacity and try again.',
      'モデルは生成を終了しましたが、本文は目標（{targetUnits}字）に対して約{units}字と短いため、保存しませんでした。「最大出力 token 数」を増やすか、章の目標の長さを減らすか、より長い本文を出力できるモデルでやり直してください。', { units, targetUnits }) })
}

function chapterLengthContractText(writingLanguage: WritingLanguage, targetUnits: number): string {
  const { minimum, maximum } = draftTargetUnitRange(targetUnits)
  const aimLow = Math.round(targetUnits * 0.85)
  return promptLanguageText(
    writingLanguage,
    `【本章篇幅合同】\n目标 ${targetUnits} 字（按汉字计，不含标点）；请写到约 ${aimLow}–${targetUnits} 字。${maximum} 字是参考上限，超出时只提示并保留完整正文；少于 ${minimum} 字会被退回。篇幅紧张时，压缩描写与过渡、减少场景数量，而不是删掉必需事件；本章蓝图中的全部作者任务和必需事件都要落实，不得删除、改写或截断，也不要为凑字数增加无关内容。`,
    `[Chapter length contract]\nTarget: ${targetUnits} words (counted as words, excluding punctuation); aim for about ${aimLow}-${targetUnits} words. ${maximum} words is a reference maximum; longer complete drafts are kept with a notice. Drafts under ${minimum} words are rejected. When space is tight, compress description and transitions and use fewer scenes rather than dropping required events; realize every author task and required event in the chapter blueprint without deleting, rewriting, or truncating them, and do not add unrelated content to fill space.`,
  )
}

function chapterExecutionContractText(writingLanguage: WritingLanguage, chapterInfo: WriterChapterInfo): {
  rules: string
  authorItems: string
} {
  const executionItems = [
    { zhCN: '必需事件', enUS: 'Required events', value: chapterInfo.keyEvents },
    { zhCN: '章节钩子', enUS: 'Chapter hook', value: chapterInfo.suspenseHook },
    { zhCN: '作者本章指导', enUS: 'Author guidance for this chapter', value: chapterInfo.userGuidance },
    ...BLUEPRINT_BRIDGE_FIELDS.map(({ key, contract }) => ({ ...contract, value: chapterInfo[key] })),
  ]
  const threadTasks = threadTaskLines(chapterInfo.threadTasks ?? [])
  const zhItems = [...executionItems.flatMap(item => item.value?.trim() ? [`- ${item.zhCN}: ${item.value}`] : []), ...threadTasks.zhCN].join('\n')
  const enItems = [...executionItems.flatMap(item => item.value?.trim() ? [`- ${item.enUS}: ${item.value}`] : []), ...threadTasks.enUS].join('\n')
  const hasPredecessor = chapterInfo.chapterNumber > 1
  const hasThreadTasks = threadTasks.zhCN.length > 0
  const rules = promptLanguageText(
    writingLanguage,
    `【本章执行合同】
【作者本章任务】按作者原文含义遵循：明确要求在本章发生的事件与收束须由正文动作或结果落实；持续状态、知情边界、禁止事项和文风要求是叙述约束，不要仅为证明遵守而新增或反复确认动作、对话或解释。悬念按原文揭示时点处理，留待后文的事不得提前写成已完成；作者明确要求的回顾、回忆、动作、揭示或反复仍按原文执行。后一项动作必须承接正文实际形成的物品持有、人物知情和计划完成状态。
【本章可推进的事件】可以写与既有事实相容的新行动和结果；普通无代价情节无需增加代价。${hasThreadTasks ? `
【伏笔线索任务】「本章推进或回收」下的线索（到期、逾期或作者指定本章推进），本章正文必须让每条都有实质变化：写出新的线索、行动、代价或真相，或按作者意图把它收束；只让人物提一句或由旁白概括不算推进。` : ''}${hasPredecessor ? `
【前文已定稿事实】本章蓝图、章节计划或必需事件的措辞与已定稿章节中确立的事实（包括作者在定稿中的最新更正）冲突时，以定稿事实为准：按与定稿事实一致的方式落实该条目，不得把已撤回、取消或被取代的计划追溯写成已执行。人物身份、物品持有、人物知情、付款与收回及事件时点应承接前文；付款、收回、失去等状态改变必须按事件先后写清，不能把同一笔钱款或物品同时写成已收回与仍然失去。
【前文计划与本章决定】人物的等待、暂停或撤回是当时的计划状态，不是作者禁令；本章可以先写出人物基于既有事实作出的新决定、理由及连续性依据，再推进或替换计划，但不能违反作者明确禁令、必需呈现或既成事实。
【本章事件兑现】作者或本章蓝图要求在本章发生的事件，必须在本章通过具体行动及其实际后果发生；复述、确认或记账前章已发生的结果不能替代本章要求发生的动作或结果。
【前文待核实问题】定稿只发现疑点、提出猜测或写明待核实时，不能把某一解释、原因或哪一方出错写成已确认事实；本章可以通过新线索和调查推进并解决疑点，但须先写出与既有事实相容且足以支持结论的核验过程与证据，证据不足时保留疑点，结论的方向、时间和因果前后必须一致。
${chapterTimeContinuity('zh-CN')}` : ''}
【操作边界】本合同不扩大本次请求的操作范围：续写及无进展恢复只接续已有正文，不重写旧文；已达目标篇幅时只补完断句并收束。压缩只删减既有正文，不新增情节或修补缺失事件。`,
    `[Current-chapter execution contract]
[Author tasks for this chapter] Follow the author text according to its meaning: events and outcomes explicitly required in this chapter must be realized through manuscript action or outcome. Ongoing states, knowledge boundaries, prohibitions, and style requests are narrative constraints; do not add or repeatedly confirm actions, dialogue, or explanations merely to prove compliance. Follow the reveal timing specified by the author; do not present what is reserved for later chapters as already completed. Still carry out explicitly requested recollections, flashbacks, actions, reveals, or repetition. Each later action must continue from the item ownership, character knowledge, and plan-completion state actually established in the prose.
[Events this chapter may advance] New actions and outcomes consistent with established facts are allowed. Ordinary events need no added cost.${hasThreadTasks ? `
[Narrative thread tasks] Threads listed under "Advance or resolve in this chapter" are due, overdue, or assigned to this chapter by the author. The prose must change each of them substantively: show a new clue, action, cost, or truth, or resolve it as the author intends. A passing mention by a character or a narrator summary does not count as advancing it.` : ''}${hasPredecessor ? `
[Established finalized facts] When the chapter blueprint, chapter plans, or the wording of required events conflict with facts established in finalized chapters (including the author's latest corrections in them), the finalized facts prevail: realize the item consistently and never retroactively portray a withdrawn, cancelled, or superseded plan as executed. Preserve identities, item ownership, character knowledge, payments and recoveries, and event times from prior prose. Keep the order and result of paying, recovering, or losing money or property consistent; do not describe the same amount or item as both recovered and still lost.
[Prior plans and current decisions] Characters' waiting, paused, or withdrawn plans describe their prior intention, not an author prohibition; this chapter may first show a new decision grounded in established facts, the character's reason, and continuity evidence, then advance or replace the plan without violating explicit author prohibitions, required on-page events, or completed facts.
[Required events in this chapter] Events required by the author or this chapter blueprint to happen in this chapter must happen through concrete action and actual consequence here; merely repeating, confirming, or accounting for an outcome already completed in an earlier chapter cannot replace the action or outcome required in this chapter.
[Unverified prior questions] If a finalized chapter only discovers a discrepancy, raises a suspicion, or leaves a question for verification, do not present an explanation, cause, or which side is wrong as confirmed. This chapter may pursue new clues and resolve the question, but first show a verification process and evidence sufficient for a conclusion consistent with established facts; otherwise keep it unresolved. The conclusion's direction, timing, and causality must remain consistent throughout.
${chapterTimeContinuity('en-US')}` : ''}
[Operation boundary] This contract does not expand the current request's scope: continuation and no-progress recovery only append to existing prose without rewriting it; at the target length, only finish the truncated sentence and close. Condensing only cuts existing prose and must not add plot or repair missing events.`,
  )
  return { rules, authorItems: promptLanguageText(writingLanguage, zhItems, enItems) }
}

function draftAuthorMaterialBlock(writingLanguage: WritingLanguage, material: {
  chapterInfo: WriterChapterInfo
  globalGuidance: string
  writingStyle: string
  novelConfigFacts: string
  chapterMaterials: string
  reconciliation?: string
}): string {
  const reconciliation = material.reconciliation ? `${material.reconciliation}\n\n` : ''
  return promptLanguageText(
    writingLanguage,
    `【本章蓝图】
${JSON.stringify(material.chapterInfo, null, 2)}

【全局写作要求】
${material.globalGuidance}

【文风要求】
${material.writingStyle || '（无）'}

【文风适用边界】
- 文风仅用于选择表达方式，不是新增事实或事件要求；无需逐条强行兑现。
- 作者明确事实与指导、实际前文、本章关键因果和本章篇幅优先。不得用文风改写这些内容或仅为兑现文风增加场景、动作或事件；不得把作者明确事实或要求降格为推测。

【小说配置事实】
${material.novelConfigFacts}

${material.chapterMaterials}

${reconciliation}${chapterExecutionContractText(writingLanguage, material.chapterInfo).authorItems}`,
    `[Current chapter blueprint]
${JSON.stringify(material.chapterInfo, null, 2)}

[Project-wide writing guidance]
${material.globalGuidance}

[Writing style]
${material.writingStyle || '(none)'}

[Writing-style applicability]
- Writing style selects expression only; it adds no facts or events, and not every item must be forced into the manuscript.
- Explicit author facts and guidance, actual prior prose, the chapter's key causality, and its target length take priority. Do not use style guidance to rewrite them, relabel explicit author facts or requirements as guesses, or add scenes, actions, or events merely to satisfy style guidance.

[Novel configuration facts]
${material.novelConfigFacts}

${material.chapterMaterials}

${reconciliation}${chapterExecutionContractText(writingLanguage, material.chapterInfo).authorItems}`,
  )
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function appendVisibleDraftContinuation(draft: string, continuation: string,
  version: DraftVisibleTextVersion = DRAFT_VISIBLE_TEXT_VERSION): string {
  return composeDraftVisibleContinuation(draft, continuation, version)
}

function shownReason(context: Pick<CommandExecuteParams['context'], 'interfaceLocale'>, error: unknown): string {
  return displayedErrorMessage(context.interfaceLocale, error)
}

export class GenerateDraftCommand extends BaseWorkflowCommand {
  private readonly dependencies: GenerateDraftCommandDependencies
  private readonly selectedCandidateDrafts: readonly SelectedCandidateDraft[]
  private readonly resumeHandle?: MainGenerationRunHandle
  private readonly batchId?: string

  constructor(
    private chapterInfo: ChapterInfo,
    options: GenerateDraftCommandOptions = {},
  ) {
    super()
    this.dependencies = { ...DEFAULT_DEPENDENCIES, ...options.dependencies }
    this.resumeHandle = options.resumeHandle ? Object.freeze({ ...options.resumeHandle }) : undefined
    this.batchId = options.batchId
    this.selectedCandidateDrafts = Object.freeze([...(options.selectedCandidateDrafts ?? [])])
  }

  async execute(params: CommandExecuteParams): Promise<string> {
    const { context, callbacks } = params
    try {
      return await this.generate(params)
    } catch (error) {
      const failed = context.mainGenerationRunHandle
      if (!failed || this.resumeHandle || this.batchId || context.cancelled
        || !(error instanceof TerminalProviderFailureError && error.receipt.retryWithLearnedWindow)) throw error
      callbacks.log(workflowUiText(context,
        '  模型的实际窗口比预计小，已收缩可选材料，自动重试一次。',
        '  The model window is smaller than expected. Trimmed optional material and retrying once.'))
      try {
        return await this.generate(params, failed)
      } catch (retryError) {
        if (context.cancelled) {
          const session = requireWorkflowProjectSession(context)
          await ignoreFailure('draft generation cancellation failed', () => ipc.invokeWithProjectSession(session, 'generation:cancel', failed))
        }
        throw retryError
      }
    }
  }

  private async generate({ step, context, callbacks }: CommandExecuteParams, contextWindowRetryOf?: MainGenerationRunHandle): Promise<string> {
    const uiText = (zhCNText: string, enUSText: string) => workflowUiText(context, zhCNText, enUSText)
    const expectedProjectPath = this.chapterInfo.projectPath
    const projectSession = requireWorkflowProjectSession(context)
    const project = useProjectStore.getState().currentProject
    if (!project || !sameProjectSessionContext(
      projectSession,
      projectSessionContextFromProject(project),
    )) {
      throw authorError(context.interfaceLocale, { note: note('当前项目已切换，章节生成已停止', 'The project changed, so chapter generation was stopped.', 'プロジェクトが切り替わったため、章の生成を停止しました。') })
    }
    const novelConfig = Object.freeze({ ...project.novelConfig })
    const writingLanguage = workflowWritingLanguage(context)
    const defaultMain = this.dependencies.createRuntime === DEFAULT_DEPENDENCIES.createRuntime
    const isFirstChapter = this.chapterInfo.chapterNumber === 1
    const templateKey = isFirstChapter ? 'first_chapter_draft' : 'next_chapter_draft'
    const targetChars = normalizeChapterWordsTarget(this.chapterInfo.wordsTarget, novelConfig.wordsPerChapter)
    const knowledgeQueryHint = this.chapterInfo.knowledgeQueryHint?.trim() ?? ''
    const searchQuery = [knowledgeQueryHint, this.chapterInfo.title, this.chapterInfo.keyEvents,
      this.chapterInfo.characters.join(' ')].filter(Boolean).join(' ')
    const earlyRecovery = defaultMain && this.resumeHandle
      ? await ipc.invokeWithProjectSession(projectSession, 'generation:read-context', { handle: this.resumeHandle }) : null
    if (earlyRecovery?.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
    if (earlyRecovery?.draftSave.kind === 'current') {
      const saved = earlyRecovery.draftSave.receipt
      if (earlyRecovery.operation !== 'chapter-draft' || earlyRecovery.chapterNumber !== this.chapterInfo.chapterNumber
        || saved.contentHash !== await sha256Hex(saved.content)) throw new Error('GENERATION_DRAFT_RECOVERY_SCOPE_INVALID')
      this.assertNotCancelled(context)
      context.mainGenerationRunHandle = this.resumeHandle
      return this.publishSavedDraft({ context, callbacks, projectSession, expectedProjectPath,
        cleanDraftText: saved.content, id: saved.id, nextVersion: saved.version, mergedGuidance: '',
        targetChars: Number(earlyRecovery.authorInputs.find(input => input.id === 'draft:target-units')?.text) })
    }
    const threadsAtStart = this.resumeHandle ? undefined : await listRelevantNarrativeThreads(expectedProjectPath, projectSession, this.chapterInfo)
    if (threadsAtStart === null) callbacks.log(uiText(
      '  伏笔线索没能读取：本章不列线索硬任务，正文照常写；可到「剧情与伏笔」查看线索。',
      '  Narrative threads could not be read: this chapter has no thread tasks and is written as usual. Check them under Plot & threads.',
    ))
    const threadTaskSelection = this.resumeHandle
      ? { tasks: (earlyRecovery ? recordedThreadTasks(earlyRecovery.authorInputs) : parseChapterThreadTasks(this.chapterInfo.threadTasks ?? [])) ?? [], leftOut: 0 }
      : chapterThreadTasks(threadsAtStart ?? [], this.chapterInfo.chapterNumber)
    const writerChapterInfo = toWriterChapterInfo(this.chapterInfo, threadTaskSelection.tasks)
    if (threadTaskSelection.tasks.length > 0) {
      const { tasks, leftOut } = threadTaskSelection
      callbacks.log(uiText(
        `  本章硬任务线索 ${tasks.length} 条${leftOut > 0 ? `；另有 ${leftOut} 条到期或逾期线索本次未列入` : ''}`,
        `  Thread tasks for this chapter: ${tasks.length}${leftOut > 0 ? `; ${leftOut} more due or overdue ${pluralEn(leftOut, 'thread')} not listed this time` : ''}`,
      ))
    }
    if (defaultMain) context.generationModelId = workflowGenerationModelId(context) || routeModelId('chapter-draft') || undefined
    const prepareFromCurrentRoster = async () => {
      const characterMaterial = await readCharacterProfiles(
        expectedProjectPath,
        projectSession,
        writingLanguage,
        this.chapterInfo.chapterNumber,
        [...this.chapterInfo.characters, this.chapterInfo.povCharacter ?? ''],
        this.resumeHandle ? recordedCharacterTimeline(earlyRecovery?.authorInputs ?? []) : undefined,
      )
      const authorInputs = [{ id: 'draft:chapter-info', text: JSON.stringify(writerChapterInfo) },
        { id: 'draft:author-config', text: JSON.stringify(novelConfig) },
        { id: 'draft:target-units', text: String(targetChars) },
        ...(Object.keys(characterMaterial.timeline).length ? [{ id: CHARACTER_TIMELINE_INPUT_ID, text: JSON.stringify(characterMaterial.timeline) }] : [])]
      const prepared = defaultMain && !this.resumeHandle
        ? await ipc.invokeWithProjectSession(projectSession, 'generation:prepare-draft-context', {
          chapterNumber: this.chapterInfo.chapterNumber, modelId: context.generationModelId!,
          promptKeys: [templateKey], skillStages: ['drafting'], authorInputs, query: searchQuery,
          selectedDraftIds: [...new Set(this.selectedCandidateDrafts.filter(item => item.chapterNumber < this.chapterInfo.chapterNumber).map(item => item.draftId))],
          characterRosterRevision: characterMaterial.rosterRevision,
          ...(this.batchId ? { batchId: this.batchId } : {}),
          ...(contextWindowRetryOf ? { contextWindowRetryOf } : {}),
        }).catch(error => {
          const code = error instanceof Error ? failureCode(/(?:^|:\s)(KNOWLEDGE_BASE_NATIVE_UNAVAILABLE|LEGACY_VECTOR_MIGRATION_BLOCKED)$/u.exec(error.message)?.[1]) : undefined
          if (code) throw authorError(context.interfaceLocale, { code })
          throw error
        }) : null
      return { characterMaterial, authorInputs, prepared }
    }
    const { characterMaterial, authorInputs, prepared } = await prepareFromCurrentRoster().catch(error => {
      if (!(error instanceof Error && /(?:^|:\s)GENERATION_DRAFT_PREPARATION_CHANGED$/u.test(error.message))) throw error
      return prepareFromCurrentRoster()
    })
    if (characterMaterial.timelineUnavailable) callbacks.log(uiText(
      '  人物时间线没能读取：本章按档案里的最新状态写，正文照常。',
      '  Character timeline could not be read: this chapter uses the latest profile states and is written as usual.',
    ))
    const knowledgeSnapshot = prepared?.knowledgeSnapshot ?? earlyRecovery?.knowledgeSnapshot
    if (defaultMain && (!knowledgeSnapshot || prepared && knowledgeSnapshot.query !== searchQuery))
      throw new Error('GENERATION_DRAFT_KNOWLEDGE_SNAPSHOT_REQUIRED')
    const sourceDraft = await ipc.invokeWithProjectSession(
      projectSession,
      'db:draft-get-latest',
      this.chapterInfo.chapterNumber,
      expectedProjectPath,
    )

    callbacks.log(uiText(
      '拼装章节上下文 (强类型注入中)...',
      'Building chapter context...',
    ))

    const { coreOutline, worldSetting, goldenFinger, protagonistProfile } = novelConfig
    const authoredConfigFacts = [coreOutline, worldSetting, goldenFinger, protagonistProfile]
      .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    const architecture = await this.readArchitecture(
      expectedProjectPath,
      projectSession,
      this.chapterInfo.chapterNumber,
      authoredConfigFacts,
    )
    const projectPrompts = await this.readProjectPrompts(
      expectedProjectPath,
      projectSession,
      writingLanguage,
    )
    const mergedGuidance = [
      novelConfig.globalGuidance?.trim() || '',
      projectPrompts,
    ].filter(Boolean).join('\n\n')

    let futureBlueprintsStr = promptLanguageText(
      writingLanguage,
      '（无后续蓝图）',
      '(no future chapter blueprints)',
    )
    await ignoreFailure('future blueprints unavailable for drafting', async () => {
      const { loadDirectoryBlueprints } = await import('../directory-workflow')
      const allBlueprints = await loadDirectoryBlueprints(expectedProjectPath, projectSession)
      const futureBlueprintsArr = allBlueprints.filter(
        b => b.chapterNumber > this.chapterInfo.chapterNumber && b.chapterNumber <= this.chapterInfo.chapterNumber + 5
      )
      if (futureBlueprintsArr.length > 0) {
        futureBlueprintsStr = futureBlueprintsArr.map(b => promptLanguageText(
          writingLanguage,
          `第${b.chapterNumber}章 ${b.title}：${b.keyEvents}`,
          `Chapter ${b.chapterNumber}: ${b.title} — ${b.keyEvents}`,
        )).join('\n')
      }
    })

    const template = await resolvePromptTemplate(templateKey, projectSession, writingLanguage)
    if (!template) throw authorError(context.interfaceLocale, { note: note('未找到模板: {templateKey}', 'Template not found: {templateKey}', 'テンプレート「{templateKey}」が見つかりません。', { templateKey: authorOwned(templateKey) }) })

    const writingStyle = novelConfig.writingStyle?.trim() || ''
    const promptOnlyConfigKeys = new Set([
      'globalGuidance',
      'writingStyle',
      'coreOutline',
      'worldSetting',
      'goldenFinger',
      'protagonistProfile',
    ])
    const novelConfigFacts = Object.fromEntries(
      Object.entries(novelConfig).filter(([key]) => !promptOnlyConfigKeys.has(key)),
    )
    const novelConfigFactsJson = JSON.stringify(novelConfigFacts, null, 2)
    let knowledgeReferences: ChapterMaterialReference[] = []
    try {
      callbacks.log(uiText(
        '  检索知识库相关片段...',
        '  Searching the knowledge base for relevant passages...',
      ))
      if (knowledgeQueryHint) {
        callbacks.log(uiText(
          `  追加用户检索关键词：${knowledgeQueryHint}`,
          `  Added author search keywords: ${knowledgeQueryHint}`,
        ))
      }
      const results = defaultMain ? knowledgeSnapshot!.items : unwrapKnowledgeValue(await ipc.invokeWithProjectSession(
        projectSession,
        'kb:search-writing-context',
        searchQuery,
        5,
        expectedProjectPath,
      ))
      if (results.length > 0) {
        knowledgeReferences = results.map((result: { fileName: string; score: number; text: string; rank?: number }, index: number) => ({
          text: result.text,
          rendered: promptLanguageText(
            writingLanguage,
            `[${index + 1}] (${result.fileName}, 相关度 ${(result.score * 100).toFixed(0)}%)\n${result.text}`,
            `[${index + 1}] (${result.fileName}, relevance ${(result.score * 100).toFixed(0)}%)\n${result.text}`,
          ),
          deduplicateAgainstFinalized: true,
          ...(result.rank === undefined ? {} : { knowledgeRank: result.rank }),
        }))
      } else {
        const emptyContext = promptLanguageText(writingLanguage, '（知识库中无相关内容）', '(no relevant knowledge-base context)')
        knowledgeReferences = [{ text: emptyContext, rendered: emptyContext }]
      }
    } catch {
      const unavailableContext = promptLanguageText(writingLanguage, '（知识库检索不可用）', '(knowledge-base search unavailable)')
      knowledgeReferences = [{ text: unavailableContext, rendered: unavailableContext }]
    }
    const chapterLengthContract = chapterLengthContractText(writingLanguage, targetChars)
    const promptBuilder = new ChapterPromptBuilder(template, writingLanguage)
      .withArchitecture(architecture)
      .withGlobalGuidance(mergedGuidance)
      .withWritingStyle(writingStyle)
      .withNovelConfig(novelConfigFactsJson)
      .withWordNumber(targetChars)
      .withChapterInfo(writerChapterInfo)
      .withCharacterStates('')
      .withFutureBlueprints('')
      .withFilteredContext('')
      .withUserGuidance(this.chapterInfo.userGuidance?.trim() || promptLanguageText(
        writingLanguage,
        '（无微操指导）',
        '(no author guidance)',
      ))

    let finalizedSources: FinalizedMaterialSource[] = []
    if (!isFirstChapter) {
      const finalized = await this.readFinalizedMaterials(
        expectedProjectPath,
        this.chapterInfo.chapterNumber,
        projectSession,
        this.chapterInfo.characters,
      )
      finalizedSources = finalized.sources
      callbacks.log(uiText(
        `  已定位定稿连续性原文（${finalized.locatedFactCandidates} 条候选）`,
        `  Located finalized continuity excerpts (${finalized.locatedFactCandidates} ${pluralEn(finalized.locatedFactCandidates, 'candidate')})`,
      ))
      promptBuilder
        .withGlobalSummary('')
        .withPreviousEnding('')
        .withShortSummary('')
    }
    const activeThreads = activeNarrativeThreadBlock(threadsAtStart !== undefined ? threadsAtStart ?? []
      : await listRelevantNarrativeThreads(expectedProjectPath, projectSession, this.chapterInfo) ?? [], this.chapterInfo.chapterNumber, writingLanguage)

    if (defaultMain && earlyRecovery?.selectedDraftIds.length && !earlyRecovery.selectedDrafts)
      throw new Error('GENERATION_DRAFT_SOURCE_CHANGED')
    const explicitlyRequiredDraftIds = new Set(this.selectedCandidateDrafts
      .filter(candidate => candidate.required === true).map(candidate => candidate.draftId))
    const selectedCandidateDrafts = (defaultMain ? prepared?.selectedDrafts ?? earlyRecovery?.selectedDrafts ?? [] : this.selectedCandidateDrafts)
      .filter(candidate => candidate.chapterNumber < this.chapterInfo.chapterNumber)
      .map(candidate => explicitlyRequiredDraftIds.has(candidate.draftId) && candidate.required !== true
        ? { ...candidate, required: true }
        : candidate)
      .sort((left, right) => left.chapterNumber - right.chapterNumber)
    const previousChapterNumber = this.chapterInfo.chapterNumber - 1
    const hasRequiredPreviousCandidate = selectedCandidateDrafts.some(candidate => (
      candidate.chapterNumber === previousChapterNumber && Boolean(candidate.content.trim())
    ))
    const requiredFinalizedSource = finalizedSources.find(source => (
      source.chapterNumber === previousChapterNumber
      && source.sourceStatus !== 'invalid'
      && Boolean(source.content.trim())
    ))
    if (!isFirstChapter && !hasRequiredPreviousCandidate && !requiredFinalizedSource) {
      throw authorError(context.interfaceLocale, { note: note('无法固定第 {previousChapterNumber} 章的必需定稿来源，已停止生成。请修复或重新定稿该章后再试。', 'The required finalized source for Chapter {previousChapterNumber} could not be fixed, so generation stopped. Repair or re-finalize that chapter and try again.', '参照する第 {previousChapterNumber} 章の定稿を特定できなかったため、生成を停止しました。その章を修復するか、もう一度定稿してからお試しください。', { previousChapterNumber }) })
    }
    const chapterExecutionContract = chapterExecutionContractText(writingLanguage, writerChapterInfo)
    const systemRole = `${promptBuilder.getSystemRole()}\n\n${chapterExecutionContract.rules}`
    const composeInitialPrompt = (materialsText: string, reconciliationBlock: string) => [materialsText, promptBuilder.build(),
      reconciliationBlock, chapterExecutionContract.authorItems, chapterLengthContract]
      .filter(Boolean)
      .join('\n\n')
    const withSkill = (content: string) => injectWritingSkillIntoTask({ purpose: 'chapter-draft', output: 'visible-text',
      messages: [{ role: 'user', content }] }, context, 'drafting').task.messages[0]!.content
    const utf8Units = (text: string) => new TextEncoder().encode(text).length
    let chapterMaterials: ChapterMaterialAssembly
    try {
      chapterMaterials = await assembleChapterMaterials({
        identity: { projectId: projectSession.projectId, epoch: projectSession.leaseId },
        writingLanguage,
        admission: prepared ? { kind: 'budget', budget: prepared.materialBudget } : earlyRecovery?.materialAdmission ?? DEFAULT_MATERIAL_ADMISSION,
        nonMaterialUnits: utf8Units(withSkill(composeInitialPrompt('', ''))) + utf8Units(systemRole)
          + utf8Units(draftShortOutlineBlock(writingLanguage, '字'.repeat(DRAFT_SHORT_OUTLINE_UNITS)))
          - characterMaterial.timelineUnits,
        authorProjectFacts: authoredConfigFacts,
        characterProfiles: characterMaterial.text,
        futurePlans: futureBlueprintsStr,
        references: [
          ...(activeThreads.text ? [{ text: activeThreads.text, rendered: activeThreads.text }] : []),
          ...knowledgeReferences,
        ],
        finalized: finalizedSources,
        candidates: selectedCandidateDrafts,
        relevanceTerms: [
          this.chapterInfo.title,
          this.chapterInfo.keyEvents,
          ...this.chapterInfo.characters,
        ],
      })
    } catch (error) {
      if (!(error instanceof ChapterMaterialCapacityError)) throw error
      const blocked = error.decision.decision === 'capacity-conflict'
        ? `${error.decision.blockingSourceId}:${error.decision.blockingReason}`
        : error.decision.remainingRequired.join('、')
      callbacks.log(uiText(
        `  必需材料超出上下文容量（${error.decision.decision}）：${blocked}`,
        `  Required material exceeds the context capacity (${error.decision.decision}): ${blocked}`,
      ))
      throw authorError(context.interfaceLocale, { note: note('本章必需材料（作者资料、角色档案、后续计划、上一章正文）超出上下文容量，已停止生成。请精简这些内容后重试。', 'The required material for this chapter (author facts, character profiles, future plans, previous chapter prose) exceeds the context capacity, so generation stopped. Trim it and try again.', 'この章の執筆に必要な作者の資料、人物プロフィール、今後の計画、前章の本文がモデルの入力上限を超えたため、生成を停止しました。これらの内容を短くしてから、もう一度お試しください。') })
    }
    const admittedCandidateSourceIds = new Set(chapterMaterials.selection.included
      .map(material => material.ref.sourceId)
      .filter(sourceId => sourceId.startsWith('candidate:')))
    if (selectedCandidateDrafts.length > 0 && admittedCandidateSourceIds.size === 0) {
      throw new Error('GENERATION_DRAFT_REQUIRED_PREDECESSOR_NOT_ADMITTED')
    }
    if (selectedCandidateDrafts.length === 0 && requiredFinalizedSource
      && !chapterMaterials.selection.included.some(material => material.ref.sourceId === `finalized:${requiredFinalizedSource.draftId}`)) {
      throw new Error('GENERATION_DRAFT_REQUIRED_PREDECESSOR_NOT_ADMITTED')
    }
    if (activeThreads.count === 0 && activeThreads.leftOut > 0) {
      callbacks.log(uiText(
        `  相关活跃叙事线索 ${activeThreads.leftOut} 条都超出长度上限，本次未纳入`,
        `  ${activeThreads.leftOut} relevant active narrative ${pluralEn(activeThreads.leftOut, 'thread')} did not fit the length limit`,
      ))
    }
    if (activeThreads.count > 0) {
      const leftOut = activeThreads.leftOut > 0
        ? uiText(`；另有 ${activeThreads.leftOut} 条超出条数或长度上限，本次未纳入`, `; ${activeThreads.leftOut} more did not fit the count or length limit`)
        : ''
      callbacks.log(chapterMaterials.selection.included.some(material => material.text === activeThreads.text)
        ? uiText(
            `  已加载相关活跃叙事线索（${activeThreads.count} 条${leftOut}）`,
            `  Loaded relevant active narrative threads (${activeThreads.count}${leftOut})`,
          )
        : uiText(
            `  相关活跃叙事线索（${activeThreads.count} 条）被可选材料预算省掉，本次未进入提示`,
            `  Relevant active narrative threads (${activeThreads.count}) were left out by the optional material budget`,
          ))
    }
    if (chapterMaterials.omissions.length > 0) {
      callbacks.log(uiText(
        `  可选材料覆盖缺口：${chapterMaterials.omissions.length} 项`,
        `  Optional material coverage gaps: ${chapterMaterials.omissions.length}`,
      ))
    }
    const prompt = composeInitialPrompt(chapterMaterials.text, '')
    const outlinePrompt = draftShortOutlinePrompt(writingLanguage, prompt)
    const materialDecision = { ...chapterMaterials.decision, promptHash: await hashAuthorText(withSkill(prompt)),
      ...(!this.resumeHandle ? { shortOutlinePromptHash: await hashAuthorText(withSkill(outlinePrompt)) } : {}) }
    const previousEnding = chapterMaterials.previousEnding

    callbacks.log(uiText(
      '调用 AI 生成章节草稿...',
      'Calling AI to generate the chapter draft...',
    ))
    let mainOwned = false
    let alreadySaved = false
    let draftPersisted = false
    let recoverableDraftCandidate = ''
    const priorSave = this.resumeHandle
      ? await ipc.invokeWithProjectSession(projectSession, 'generation:read-context', { handle: this.resumeHandle })
      : null
    if (priorSave?.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
    let planning = true
    const workflowStepId = step && typeof step === 'object' && 'id' in step && typeof step.id === 'string'
      ? step.id
      : 'generate-draft'
    try {
      this.assertNotCancelled(context)
      const cancellation = observeWorkflowCancellation(context)
      let runtime: GenerationRuntime | null = null
      let cleanDraftText: string
      let acknowledgedPreview = ''
      let replacingPreview = false
      let compositionVersion: DraftVisibleTextVersion = DRAFT_VISIBLE_TEXT_VERSION
      const mainCallbacks = { ...callbacks,
        appendText: (text: string) => { if (!planning) callbacks.appendText(text) },
        ...(callbacks.replaceText ? { replaceText: (text: string) => {
          if (!planning) callbacks.replaceText?.(replacingPreview ? text : composeDraftVisibleContinuation(acknowledgedPreview, text, compositionVersion))
        } } : {}),
      }
      try {
        const generationModelId = workflowGenerationModelId(context)
        if (priorSave?.draftSave.kind === 'current') {
          if (priorSave.operation !== 'chapter-draft' || priorSave.chapterNumber !== this.chapterInfo.chapterNumber)
            throw new Error('GENERATION_DRAFT_RECOVERY_SCOPE_INVALID')
          mainOwned = true
          alreadySaved = true
          context.mainGenerationRunHandle = this.resumeHandle
          cleanDraftText = priorSave.draftSave.receipt.content
        } else {
        runtime = await this.dependencies.createRuntime({
          budget: DRAFT_GENERATION_BUDGET,
          ...(generationModelId ? { modelId: generationModelId } : {}),
        }, { context, callbacks: mainCallbacks, selection: {
          operation: 'chapter-draft', chapterNumber: this.chapterInfo.chapterNumber,
          ...(prepared ? { preparationId: prepared.preparationId } : {}),
          ...(this.batchId ? { batchId: this.batchId } : {}),
          promptKeys: [templateKey], skillStages: ['drafting'], output: 'visible-text',
          selectedDraftIds: [...new Set(selectedCandidateDrafts.map(item => item.draftId))],
          selectedFinalizedDraftIds: [...new Set(chapterMaterials.consumedFinalizedSources.map(item => item.draftId))],
          selectedBlueprintChapterNumbers: Array.from({ length: 6 }, (_, index) => this.chapterInfo.chapterNumber + index),
          materialDecision,
          authorInputs,
          ...(this.resumeHandle ? { resumeHandle: this.resumeHandle } : {}),
          ...(contextWindowRetryOf ? { restartHandle: contextWindowRetryOf, retryNonce: 'context-window' } : {}),
        } })
        mainOwned = (runtime as { mainOwned?: boolean }).mainOwned === true
        cleanDraftText = await runtime.execute(async ({ session }) => {
          let recovery = mainOwned && this.resumeHandle
            ? await ipc.invokeWithProjectSession(projectSession, 'generation:read-context', { handle: context.mainGenerationRunHandle! })
            : null
          if (recovery?.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
          if (this.resumeHandle && !mainOwned) throw new Error('GENERATION_DRAFT_LEGACY_RESUME_REFUSED')
          let reconciliationArtifactIds = new Set([...(recovery?.draftReconciliation?.artifactIds ?? []), ...(recovery?.draftShortOutline?.artifactIds ?? [])])
          const retryOutline = recovery?.draftShortOutline?.retry?.kind === 'available'
          const outlinedOnly = !!recovery?.draftShortOutline?.completedOutput && !recovery.composition
            && recovery.attemptedPurposes.every(purpose => purpose === DRAFT_SHORT_OUTLINE_PURPOSE)
          const reconciledOnly = !!recovery && !recovery.composition && recovery.draftSave.kind === 'absent' && recovery.attemptedPurposes.length > 0
            && recovery.attemptedPurposes.every(purpose => purpose === DRAFT_RECONCILE_PURPOSE)
          const failedBatchView = recovery && this.batchId && recovery.batchId === this.batchId
            && !recovery.composition && recovery.draftSave.kind === 'absent' && recovery.lastCompositionFinishReason === null
            && recovery.attemptedPurposes.at(-1) === 'chapter-draft'
            ? await ipc.invokeWithProjectSession(projectSession, 'generation:read', this.resumeHandle!) : null
          const lastAttempt = failedBatchView?.budgetDiagnostics?.at(-1)
          const retryFailedBatch = !!failedBatchView && failedBatchView.status === 'running' && !failedBatchView.nonReplayable
            && failedBatchView.handle.runId === this.resumeHandle?.runId && (failedBatchView.ledger?.physicalRequests ?? 0) > 0
            && !failedBatchView.ledger?.blockedCode && lastAttempt?.finishReason === null
            && (lastAttempt.failureCode === 'GENERATION_PROVIDER_FAILED' || lastAttempt.failureCode === 'GENERATION_PROVIDER_AUTH_FAILED' || lastAttempt.failureCode === 'NETWORK_ERROR')
            && ![...failedBatchView.artifacts, ...(failedBatchView.candidates ?? [])].some(artifact => !reconciliationArtifactIds.has(artifact.artifactId) && artifact.text.trim())
            && !failedBatchView.unsavedTails?.some(tail => tail.text.trim())
          if (recovery && (recovery.operation !== 'chapter-draft'
            || recovery.chapterNumber !== this.chapterInfo.chapterNumber
            || !retryOutline && !retryFailedBatch && !reconciledOnly && !outlinedOnly && (!recovery.composition || !isDraftVisibleTextVersion(recovery.composition.algorithm)
              || !['stop', 'length'].includes(recovery.lastCompositionFinishReason ?? ''))))
            throw new Error('GENERATION_DRAFT_RECOVERY_EVIDENCE_REQUIRED')
          if (recovery?.composition && isDraftVisibleTextVersion(recovery.composition.algorithm))
            compositionVersion = recovery.composition.algorithm
          const recoveredAuthorInputs = recovery?.authorInputs
          if (recoveredAuthorInputs && (authorInputs.some(input => recoveredAuthorInputs.find(item => item.id === input.id)?.text !== input.text)
            || recoveredAuthorInputs.some(item => item.id === CHARACTER_TIMELINE_INPUT_ID) && !authorInputs.some(input => input.id === CHARACTER_TIMELINE_INPUT_ID)))
            throw new Error('GENERATION_DRAFT_RECOVERY_AUTHOR_INPUT_CHANGED')
          const sameIds = (a: readonly number[], b: readonly number[]) => JSON.stringify([...new Set(a)].sort((a, b) => a - b)) === JSON.stringify([...new Set(b)].sort((a, b) => a - b))
          if (recovery && (!sameIds(recovery.selectedDraftIds, selectedCandidateDrafts.map(item => item.draftId))
            || !sameIds(recovery.selectedFinalizedDraftIds, chapterMaterials.consumedFinalizedSources.map(item => item.draftId))
            || !sameIds(recovery.selectedBlueprintChapterNumbers, Array.from({ length: 6 }, (_, index) => this.chapterInfo.chapterNumber + index))))
            throw new Error('GENERATION_DRAFT_RECOVERY_SOURCE_SELECTION_CHANGED')
          let acknowledgedIds: string[] = [...(recovery?.composition?.artifactIds ?? [])]
          acknowledgedPreview = recovery?.composition?.text ?? ''
          const acknowledge = async (outcome: GenerationOutcome, text: string) => {
            if (!mainOwned || !text || !['stop', 'length'].includes(outcome.finishReason)) return
            const handle = context.mainGenerationRunHandle
            const artifact = outcome.receipt.visibleArtifact
            if (!handle) throw new Error('GENERATION_COMPOSITION_ARTIFACT_REQUIRED')
            if (reconciliationArtifactIds.has(artifact.artifactId)) throw new Error('GENERATION_COMPOSITION_SOURCE_INVALID')
            const hash = await sha256Hex(text)
            const expectedIds = [...acknowledgedIds, artifact.artifactId]
            const receipt = await ipc.invokeWithProjectSession(projectSession, 'generation:compose-visible',
              handle, expectedIds, hash, compositionVersion)
            if (receipt.text !== text || receipt.textHash !== hash || receipt.algorithm !== compositionVersion
              || JSON.stringify(receipt.artifactIds) !== JSON.stringify(expectedIds))
              throw new Error('GENERATION_COMPOSITION_RECEIPT_MISMATCH')
            acknowledgedIds = [...receipt.artifactIds]
            acknowledgedPreview = receipt.text
          }
          const draftingSession = injectWritingSkillIntoSession(keepReceiptFailuresOnCancel(session, context), context, 'drafting')
          if (context.writingSkills?.drafting) {
            callbacks.log(uiText(
              `本次 drafting 阶段使用已冻结写作 Skill：${context.writingSkills.drafting.name}`,
              `Using the workflow-start-frozen writing skill for drafting: ${context.writingSkills.drafting.name}`,
            ))
          }
          const recordedReconciliation = recovery?.draftReconciliation?.completedOutput
          let shortOutline = recovery?.draftShortOutline?.completedOutput ?? ''
          let outlined: GenerationOutcome | undefined
          if (!recovery) {
            callbacks.log(uiText('生成短细纲...', 'Generating a short chapter outline...'))
            outlined = await draftingSession.complete(draftShortOutlineTask(writingLanguage, outlinePrompt), { signal: cancellation.signal })
            logDraftAttempt(callbacks, context, { zhCN: '短细纲', enUS: 'Short outline' }, outlined.receipt)
            if (outlined.status === 'completed' && outlined.finishReason === 'stop' && outlined.content.trim()) {
              shortOutline = outlined.content
            } else if (mainOwned) {
              recovery = await ipc.invokeWithProjectSession(projectSession, 'generation:read-context', { handle: context.mainGenerationRunHandle! })
              if (recovery.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
            }
          }
          if (recovery?.draftShortOutline?.retry?.kind === 'available') {
            this.assertNotCancelled(context)
            callbacks.log(uiText('重新生成短细纲...', 'Retrying the short chapter outline...'))
            const retried = await ipc.invokeWithProjectSession(projectSession, 'generation:retry-draft-short-outline', {
              handle: context.mainGenerationRunHandle!, failedAttemptId: recovery.draftShortOutline.retry.failedAttemptId,
            })
            outlined = retried.outcome
            logDraftAttempt(callbacks, context, { zhCN: '短细纲', enUS: 'Short outline' }, outlined.receipt)
            throwIfTerminalProviderFailure(outlined.receipt)
            if (outlined.status === 'completed' && outlined.finishReason === 'stop' && outlined.content.trim()) {
              recovery = await ipc.invokeWithProjectSession(projectSession, 'generation:read-context', { handle: context.mainGenerationRunHandle! })
              if (recovery.draftSave.kind === 'changed') throw new Error('GENERATION_DRAFT_RECEIPT_INVALID')
              shortOutline = recovery.draftShortOutline?.completedOutput ?? ''
              if (shortOutline !== outlined.content
                || !recovery.draftShortOutline?.artifactIds.includes(outlined.receipt.visibleArtifact.artifactId))
                throw new Error('GENERATION_DRAFT_SHORT_OUTLINE_FAILED')
              reconciliationArtifactIds = new Set([...(recovery.draftReconciliation?.artifactIds ?? []), ...recovery.draftShortOutline.artifactIds])
            }
          }
          if (outlined && (outlined.status !== 'completed' || outlined.finishReason !== 'stop' || !outlined.content.trim())) {
            if (!outlined.receipt.failureCode) this.assertNotCancelled(context)
            const network = networkFailureNote(outlined.receipt)
            if (network) throw authorError(context.interfaceLocale, { note: network })
            callbacks.log(`  GENERATION_DRAFT_SHORT_OUTLINE_FAILED; status=${outlined.status}; finishReason=${outlined.finishReason}`)
            throw authorError(context.interfaceLocale, { note: outlined.finishReason === 'length'
              ? note('短细纲生成失败：模型输出被截断。正文尚未开始。', 'The short chapter outline failed: the model output was truncated. Drafting has not started.', 'モデルの出力が途中で切れたため、章の短いアウトラインを生成できませんでした。本文の執筆はまだ始まっていません。')
              : !outlined.content.trim()
                ? note('短细纲生成失败：模型未返回可见内容。正文尚未开始。', 'The short chapter outline failed: the model returned no visible content. Drafting has not started.', 'モデルの応答に表示できる内容がなく、章の短いアウトラインを生成できませんでした。本文の執筆はまだ始まっていません。')
                : note('短细纲生成失败：模型未正常完成输出。正文尚未开始。', 'The short chapter outline failed: the model did not complete the output normally. Drafting has not started.', 'モデルの出力が正常に終了せず、章の短いアウトラインを生成できませんでした。本文の執筆はまだ始まっていません。') })
          }
          if (recovery?.draftShortOutline && !shortOutline) throw new Error('GENERATION_DRAFT_SHORT_OUTLINE_FAILED')
          const reconciliationBlock = [recordedReconciliation ? draftReconciliationBlock(writingLanguage, recordedReconciliation) : '',
            shortOutline ? draftShortOutlineBlock(writingLanguage, shortOutline) : ''].filter(Boolean).join('\n\n')
          const initialPrompt = shortOutline ? `${prompt}\n\n${draftShortOutlineBlock(writingLanguage, shortOutline)}`
            : composeInitialPrompt(chapterMaterials.text, reconciliationBlock)
          const originalDraftTask = recovery?.draftShortOutline?.initialDraftTask
          if (recovery?.draftShortOutline && (recovery.draftShortOutline.promptHash !== await hashAuthorText(withSkill(outlinePrompt))
            || recovery.attemptedPurposes.includes('chapter-draft') && !originalDraftTask
            || originalDraftTask && (originalDraftTask.messages.find(message => message.role === 'user')?.content !== withSkill(initialPrompt)
              || originalDraftTask.messages.find(message => message.role === 'system')?.content !== systemRole)))
            throw new Error('GENERATION_DRAFT_SHORT_OUTLINE_IDENTITY_CHANGED')
          planning = false
          this.assertNotCancelled(context)
          callbacks.setProgress(10)
          const preview = createDraftStreamPreview(
            callbacks.replaceText,
            visibleDraftStreamText,
          )
          let initialVisibleDraft: string
          let initialFinishReason: LLMCompletion['finishReason']
          let initialReceipt: GenerationAttemptReceipt | undefined
          let initialReasoning = true
          if (recovery?.composition) {
            initialVisibleDraft = recovery.composition!.text
            initialFinishReason = recovery.lastCompositionFinishReason as 'stop' | 'length'
            preview.stop()
          } else {
            let initialOutcome: GenerationOutcome
            try {
              initialOutcome = await draftingSession.complete({
                purpose: 'chapter-draft',
                budgetDemand: { kind: 'draft-units', writingLanguage, requestedUnits: targetChars, segmentable: false },
                reasoningStage: 'drafting',
                output: 'visible-text',
                messages: [
                  { role: 'system', content: systemRole },
                  { role: 'user', content: initialPrompt },
                ],
              }, {
                signal: cancellation.signal,
                ...(!mainOwned ? { onChunk: (chunk: string) => {
                  if (context.cancelled) return
                  preview.push(chunk)
                } } : {}),
              })
            } catch (error) {
              recoverableDraftCandidate = preview.snapshot()
              throw error
            } finally {
              preview.stop()
            }
            const initialCompletion = completionFromOutcome(initialOutcome)
            logDraftAttempt(
              callbacks,
              context,
              { zhCN: '初始生成', enUS: 'Initial generation' },
              initialOutcome.receipt,
            )
            callbacks.log(uiText(
              `  初始生成响应结束：finishReason=${initialCompletion.finishReason}`,
              `  Initial generation response ended: finishReason=${initialCompletion.finishReason}`,
            ))
            initialVisibleDraft = sanitizeDraftText(this.stripThinkingTags(initialCompletion.content), compositionVersion)
            initialFinishReason = initialCompletion.finishReason
            initialReceipt = initialOutcome.receipt
            initialReasoning = initialOutcome.receipt.capabilities.reasoning === true
            await acknowledge(initialOutcome, initialVisibleDraft)
            }
          recoverableDraftCandidate = initialVisibleDraft
          callbacks.log(uiText(
            `  初始生成可见单位：visibleUnits=${countDraftUnits(initialVisibleDraft)}`,
            `  Initial generation visible units: visibleUnits=${countDraftUnits(initialVisibleDraft)}`,
          ))
          callbacks.replaceText?.(initialVisibleDraft)
          callbacks.setProgress(90)
          this.assertNotCancelled(context)
          const completedDraft = await this.extendDraftIfNeeded({
            session: draftingSession,
            compositionVersion,
            mainOwned,
            acknowledge,
            signal: cancellation.signal,
            initialDraft: initialVisibleDraft,
            initialFinishReason,
            initialReceipt,
            initialRounds: recovery?.attemptedPurposes.filter(purpose => purpose === 'chapter-draft-continuation' || purpose === 'chapter-draft-no-progress-recovery').length,
            noProgressRecoveryUsed: recovery?.attemptedPurposes.includes('chapter-draft-no-progress-recovery'),
            targetChars,
            callbacks,
            context,
            systemRole,
            chapterInfo: writerChapterInfo,
            globalGuidance: mergedGuidance,
            writingStyle,
            novelConfigFacts: novelConfigFactsJson,
            chapterMaterials: chapterMaterials.text,
            reconciliation: reconciliationBlock,
            writingLanguage,
            reasoning: initialReasoning,
            onRecoverableCandidate: candidate => { recoverableDraftCandidate = candidate },
          })
          recoverableDraftCandidate = completedDraft.text
          replacingPreview = true
          const lengthCheckedDraft = await this.condenseDraftIfNeeded({
            session: draftingSession,
            compositionVersion,
            acknowledge,
            signal: cancellation.signal,
            candidate: completedDraft,
            alreadyAttempted: recovery?.attemptedPurposes.includes(DRAFT_CONDENSE_PURPOSE) === true,
            targetChars,
            callbacks,
            context,
            systemRole,
            chapterInfo: writerChapterInfo,
            globalGuidance: mergedGuidance,
            writingStyle,
            novelConfigFacts: novelConfigFactsJson,
            chapterMaterials: chapterMaterials.text,
            reconciliation: reconciliationBlock,
            writingLanguage,
          })
          recoverableDraftCandidate = lengthCheckedDraft
          return lengthCheckedDraft
        })
        }
      } catch (error) {
        if (context.cancelled && isWorkflowCancellation(error)) throw new WorkflowCancelledError(uiText('工作流已取消', 'Workflow was cancelled.'))
        throw error
      } finally {
        cancellation.dispose()
        if (runtime) {
          const closing = runtime
          await ignoreFailure('draft generation runtime close failed', () => closing.close())
        }
      }
      this.assertNotCancelled(context)
      if (!alreadySaved) {
        const units = countDraftUnits(cleanDraftText)
        const range = draftTargetUnitRange(targetChars)
        if (units < range.minimum) throw draftTooShortError(context, units, targetChars)
      }
      if (!alreadySaved && hasSubstantialPreviousChapterReuse(previousEnding, cleanDraftText, writingLanguage)) {
        throw authorError(context.interfaceLocale, { note: note('新章节开头与上一章结尾存在大段重演，结果未保存。请重新生成，并让本章从上一章已完成事件之后继续。', 'The new chapter substantially replays the previous ending, so it was not saved. Regenerate it and continue after the events already completed in the previous chapter.', 'この章の冒頭で前章の結末を長く繰り返しているため、保存しませんでした。前章で終わった出来事の続きから書くように指示して、生成し直してください。') })
      }

      if (!sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )) {
        throw authorError(context.interfaceLocale, { note: note('当前项目已切换，已拒绝保存章节草稿', 'The project changed, so saving the chapter draft was refused.', 'プロジェクトが切り替わったため、章の草稿を保存しませんでした。') })
      }
      this.assertNotCancelled(context)
      if (mainOwned && !alreadySaved
        && JSON.stringify(useProjectStore.getState().currentProject?.novelConfig) !== JSON.stringify(novelConfig))
        throw new Error('GENERATION_DRAFT_AUTHOR_CONFIG_CHANGED')
      const createResult = mainOwned ? await (async () => {
        const handle = context.mainGenerationRunHandle
        if (!handle) throw new Error('GENERATION_COMPOSITION_HANDLE_REQUIRED')
        const saved = await ipc.invokeWithProjectSession(projectSession, 'generation:commit-draft', {
          handle, chapterNumber: this.chapterInfo.chapterNumber, source: 'write',
          ...(this.batchId ? { batchId: this.batchId } : {}),
          expectedCompositionHash: await sha256Hex(cleanDraftText),
        })
        if (saved.content !== cleanDraftText || saved.contentHash !== await sha256Hex(cleanDraftText))
          throw new Error('GENERATION_DRAFT_COMMIT_RECEIPT_MISMATCH')
        return saved
      })() : await (async () => {
        const nextVersion: number = await ipc.invokeWithProjectSession(
          projectSession,
          'db:draft-next-version',
          this.chapterInfo.chapterNumber,
          expectedProjectPath,
        )
        this.assertNotCancelled(context)
        const finalizedDependencies: DraftSourceDependency[] = await Promise.all(
          chapterMaterials.consumedFinalizedSources.map(async source => source.sourceIdentity?.kind === 'finalized'
            ? {
                kind: 'finalized' as const,
                draftId: source.draftId,
                chapterNumber: source.chapterNumber,
                finalizationId: source.sourceIdentity.finalizationId,
                contentHash: source.sourceIdentity.contentHash,
              }
            : {
                kind: 'legacy-finalized' as const,
                draftId: source.draftId,
                chapterNumber: source.chapterNumber,
                contentHash: await sha256Hex(source.content),
              }),
        )
        const finalizedDraftIds = new Set(finalizedDependencies.map(dependency => dependency.draftId))
        const candidateDependencies: DraftSourceDependency[] = await Promise.all(
          selectedCandidateDrafts
            .filter(candidate => admittedCandidateSourceIds.has(`candidate:${candidate.draftId}`)
              && !finalizedDraftIds.has(candidate.draftId))
            .map(async candidate => ({
              draftId: candidate.draftId,
              contentHash: await sha256Hex(candidate.content),
            })),
        )
        const saved = await ipc.invokeWithProjectSession(projectSession, 'db:draft-create', {
          chapterNumber: this.chapterInfo.chapterNumber,
          version: nextVersion,
          source: 'write',
          content: cleanDraftText,
          wordCount: countDraftUnits(cleanDraftText),
          sourceDependencies: [...candidateDependencies, ...finalizedDependencies],
        }, expectedProjectPath)
          return { ...saved, version: nextVersion }
      })()
      const nextVersion = createResult.version
      if (!createResult.success || !createResult.id) {
        throw workflowMainProcessError(context.interfaceLocale, 'failure' in createResult ? draftWriteFailure(createResult) : undefined, '章节草稿保存失败', 'Failed to save the chapter draft.', '章の草稿を保存できませんでした。')
      }
      this.assertNotCancelled(context)
      draftPersisted = true
      return this.publishSavedDraft({ context, callbacks, projectSession, expectedProjectPath,
        cleanDraftText, id: createResult.id, nextVersion, mergedGuidance, targetChars })
    } catch (error) {
      if (!mainOwned && !draftPersisted && recoverableDraftCandidate) {
        callbacks.replaceText?.(recoverableDraftCandidate)
        const failureCode = recoveryFailureCode(error)
        const failureReason = error instanceof Error ? error.message : String(error)
        try {
          const result = await ipc.invokeWithProjectSession(
            projectSession,
            'db:recovery-candidate-record',
            {
              runId: context.runId,
              stepId: workflowStepId,
              chapterNumber: this.chapterInfo.chapterNumber,
              chapterTitle: this.chapterInfo.title,
              source: recoveryChapterSource(this.chapterInfo),
              sourceDraft: sourceDraft ? { id: sourceDraft.id, version: sourceDraft.version } : null,
              visibleText: recoverableDraftCandidate,
              failureCode,
              failureReason,
            },
            expectedProjectPath,
          )
          if (!result.success || !result.candidate) {
            throw workflowMainProcessError(context.interfaceLocale, resultFailure(result), '存储层拒绝写入', 'Storage rejected the write.', 'データの書き込みが拒否されました。')
          }
          callbacks.log(uiText(
            '生成未能安全完成；已收到的可见正文已保存为项目恢复候选，未进入草稿库。',
            'Generation could not complete safely. The visible prose was saved as a project recovery candidate and was not added to the draft library.',
          ))
        } catch (persistenceError) {
          const failureDetail = shownReason(context, error)
          const persistenceDetail = shownReason(context, persistenceError)
          callbacks.log(uiText(
            `恢复候选保存失败；可见正文仍保留在当前步骤中：${persistenceDetail}`,
            `Saving the recovery candidate failed. The visible prose remains in the current step: ${persistenceDetail}`,
          ))
          throw authorError(context.interfaceLocale, { note: note(
            '{failure}；恢复候选保存失败：{persistence}',
            '{failure}; saving the recovery candidate failed: {persistence}',
            '{failure}（復元候補の保存にも失敗しました：{persistence}）。',
            { failure: authorOwned(failureDetail), persistence: authorOwned(persistenceDetail) },
          ) })
        }
      } else if (!mainOwned && !draftPersisted) {
        callbacks.replaceText?.('')
      }
      throw error
    }
  }

  private async publishSavedDraft({ context, callbacks, projectSession, expectedProjectPath,
    cleanDraftText, id, nextVersion, mergedGuidance, targetChars }: {
    context: CommandExecuteParams['context']; callbacks: CommandExecuteParams['callbacks']
    projectSession: ProjectSessionContext; expectedProjectPath: string
    cleanDraftText: string; id: number; nextVersion: number; mergedGuidance: string; targetChars: number
  }): Promise<string> {
    const uiText = (zh: string, en: string) => workflowUiText(context, zh, en)
    callbacks.replaceText?.(cleanDraftText)

    const pseudoPath = formatResourceUri({ kind: 'draft', id })

    context.data.draft = cleanDraftText
    context.data.draftContent = cleanDraftText
    context.data.draftPath = pseudoPath
    context.data.draftId = id
    context.data.draftVersion = nextVersion
    context.data.chapterNumber = this.chapterInfo.chapterNumber
    context.data.chapterInfo = this.chapterInfo
    context.data.mergedGuidance = mergedGuidance
    context.data.shortSummary = ''

    await ignoreFailure('draft list refresh failed after saving', async () => {
      const { useDraftStore } = await import('../../../stores/draft-store')
      await useDraftStore.getState().loadAllDrafts(expectedProjectPath, projectSession)
    })

    await ignoreFailure('saved draft could not be opened in the editor', async () => {
      if (!sameProjectSessionContext(
        projectSession,
        projectSessionContextFromProject(useProjectStore.getState().currentProject),
      )) return
      const { useEditorStore } = await import('../../../stores/editor-store')
      useEditorStore.getState().openFile({
        id: pseudoPath,
        name: uiText(
        `第${this.chapterInfo.chapterNumber}章 ${this.chapterInfo.title} v${nextVersion}`,
        `Chapter ${this.chapterInfo.chapterNumber} ${this.chapterInfo.title} v${nextVersion}`,
        ),
        type: 'chapter',
        filePath: pseudoPath,
        content: cleanDraftText,
        savedContent: cleanDraftText,
        projectKey: expectedProjectPath,
      })
    })

    const units = countDraftUnits(cleanDraftText), { maximum } = draftTargetUnitRange(targetChars)
    const unit = DRAFT_UNIT_NAMES[workflowWritingLanguage(context)]
    callbacks.log(uiText(
      `草稿已自动入库保存为版本 v${nextVersion}（${units} ${unit.zh}）`,
      `Draft saved automatically as version v${nextVersion} (${units} ${pluralEn(units, unit.en)})`,
    ))
    if (units > maximum) callbacks.log(uiText(
      `第${this.chapterInfo.chapterNumber}章${unit.zh}数超过约定`,
      `Chapter ${this.chapterInfo.chapterNumber} exceeds the agreed length.`,
    ))
    return cleanDraftText
  }

  private shouldAutoContinue(
    currentText: string,
    targetChars: number,
    rounds: number,
    finishReason: LLMCompletion['finishReason'],
  ): boolean {
    if (rounds >= MAX_AUTO_CONTINUE_ROUNDS) return false
    const currentChars = countDraftUnits(currentText)
    if (currentChars > draftTargetUnitRange(targetChars).maximum) return false
    if (finishReason === 'stop') {
      return currentChars < draftTargetUnitRange(targetChars).minimum
    }
    return finishReason === 'length'
  }

  private async extendDraftIfNeeded(params: {
    session: GenerationSession
    compositionVersion: DraftVisibleTextVersion
    mainOwned?: boolean
    acknowledge?: (outcome: GenerationOutcome, text: string) => Promise<void>
    signal: AbortSignal
    initialDraft: string
    initialRounds?: number
    noProgressRecoveryUsed?: boolean
    initialFinishReason: LLMCompletion['finishReason']
    initialReceipt?: GenerationAttemptReceipt
    targetChars: number
    callbacks: CommandExecuteParams['callbacks']
    context: CommandExecuteParams['context']
    systemRole: string
    chapterInfo: WriterChapterInfo
    globalGuidance: string
    writingStyle: string
    novelConfigFacts: string
    chapterMaterials: string
    reconciliation?: string
    writingLanguage: WritingLanguage
    reasoning: boolean
    onRecoverableCandidate(candidate: string): void
  }): Promise<DraftCandidate> {
    const uiText = (zhCNText: string, enUSText: string) => workflowUiText(
      params.context,
      zhCNText,
      enUSText,
    )
    let draft = params.initialDraft
    let rounds = params.initialRounds ?? 0
    let lastFinishReason = params.initialFinishReason
    let lastReceipt = params.initialReceipt
    let noProgressRecoveryUsed = params.noProgressRecoveryUsed ?? false
    let recoveryPending = false

    if (
      params.reasoning
      && lastFinishReason === 'length'
      && countDraftUnits(draft) < 100
    ) {
      throw authorError(params.context.interfaceLocale, { note: note(
        '模型的输出预算主要消耗在推理阶段，尚未产生足够正文。无法安全续接隐藏推理过程；请关闭模型思考模式、提高最大输出 Tokens，或改用更适合正文创作的非推理模型。',
        'The model spent most of its output budget on reasoning and did not produce enough prose. Hidden reasoning cannot be continued safely. Disable reasoning mode, increase the maximum output tokens, or use a non-reasoning model better suited to drafting.',
        'モデルが出力枠の大半を推論に使い、十分な本文を生成できませんでした。思考モードをオフにするか、「最大出力 token 数」を増やすか、執筆に適した非推論モデルでお試しください。',
      ) })
    }

    while (this.shouldAutoContinue(draft, params.targetChars, rounds, lastFinishReason)) {
      if (params.context.cancelled) break
      rounds += 1
      const currentChars = countDraftUnits(draft), unit = DRAFT_UNIT_NAMES[params.writingLanguage]
      params.callbacks.log(uiText(
        `  自动续写第 ${rounds} 段：当前约 ${currentChars}/${params.targetChars} ${unit.zh}`,
        `  Auto-continuation ${rounds}: currently about ${currentChars}/${params.targetChars} ${pluralEn(params.targetChars, unit.en)}`,
      ))

      const range = draftTargetUnitRange(params.targetChars)
      const remaining = Math.max(0, params.targetChars - currentChars)
      const ceiling = Math.max(0, range.maximum - currentChars)
      const allowance = remaining > 0 ? Math.min(remaining, ceiling) : Math.min(150, ceiling)
      const visibleDraft = sanitizeDraftText(draft, params.compositionVersion)
      const recoveryInstruction = recoveryPending
        ? promptLanguageText(
            params.writingLanguage,
            '上一轮续写达到输出上限且没有增加足够的新正文，已被全部丢弃。\n'
              + '这是本次任务唯一一次无进展恢复机会：请直接推进下一事件、动作或对话，禁止复述已写末尾。\n\n',
            'The previous continuation reached the output limit without adding enough new prose, so it was discarded in full.\n'
              + 'This is the only no-progress recovery attempt: advance directly to the next event, action, or line of dialogue without repeating the existing ending.\n\n',
          )
        : ''
      const lengthInstruction = remaining > 0
        ? promptLanguageText(
            params.writingLanguage,
            `- 本次续写补足约 ${allowance} 字即可，新增部分绝不超过 ${ceiling} 字；接近时按本章结束状态收束，停在完整句子和自然段落末尾。`,
            `- Add about ${allowance} words in this continuation and never more than ${ceiling}; as you approach that length, close at the chapter's ending state and stop at the end of a complete sentence and paragraph.`,
          )
        : promptLanguageText(
            params.writingLanguage,
            `- 本章已达到目标篇幅：只补完被截断的句子并收束当前场景，新增部分约 ${allowance} 字以内、绝不超过 ${ceiling} 字，不要展开新事件。`,
            `- The chapter has reached its target length: only finish the truncated sentence and close the current scene in about ${allowance} words or fewer, never more than ${ceiling}; do not start new events.`,
          )
      const authorMaterial = draftAuthorMaterialBlock(params.writingLanguage, params)
      const lengthContract = chapterLengthContractText(params.writingLanguage, params.targetChars)
      const continuationPrompt = promptLanguageText(
        params.writingLanguage,
        `${recoveryInstruction}请无缝续写当前章节正文。

【硬性要求】
- 只输出新增正文，不要复述已写内容。
- 根据下方本章已写正文全文，从末尾自然接下去，保持同一场景逻辑或合理转场。
${lengthInstruction}
- 不要输出标题、解释、总结、Markdown、思考过程或“点我继续”。
- 避免重复已写正文中的整句、整段、动作链和意象。
- 不提前写后续章节，只完成本章蓝图允许的内容。

${lengthContract}

${authorMaterial}

【本章已写正文全文】
${visibleDraft}`,
        `${recoveryInstruction}Continue the current chapter seamlessly.

[Requirements]
- Output only new manuscript prose; do not repeat existing text.
- Read the full existing manuscript below and continue naturally from its ending, preserving the same scene logic or making a justified transition.
${lengthInstruction}
- Do not output a title, explanation, summary, Markdown, reasoning, or an interface continuation prompt.
- Avoid repeating complete sentences, paragraphs, action sequences, or imagery from the existing manuscript.
- Complete only the current chapter blueprint; do not advance later chapters.

${lengthContract}

${authorMaterial}

[Full existing manuscript for this chapter]
${visibleDraft}`,
      )

      const preview = createDraftStreamPreview(
        params.callbacks.replaceText,
        rawText => appendVisibleDraftContinuation(draft, visibleDraftStreamText(rawText)),
        draft,
      )
      let outcome: GenerationOutcome
      try {
        outcome = await params.session.complete({
          purpose: recoveryPending
            ? 'chapter-draft-no-progress-recovery'
            : 'chapter-draft-continuation',
          reasoningStage: 'drafting',
          output: 'visible-text',
          budgetDemand: { kind: 'draft-units', writingLanguage: params.writingLanguage, requestedUnits: Math.max(1, allowance), segmentable: false },
          messages: [
            { role: 'system', content: params.systemRole },
            { role: 'user', content: continuationPrompt },
          ],
        }, {
          signal: params.signal,
          ...(!params.mainOwned ? { onChunk: (chunk: string) => {
            if (params.context.cancelled) return
            preview.push(chunk)
          } } : {}),
        })
      } catch (error) {
        params.onRecoverableCandidate(preview.snapshot())
        throw error
      } finally {
        preview.stop()
      }
      const addition = completionFromOutcome(outcome)
      lastReceipt = outcome.receipt
      logDraftAttempt(
        params.callbacks,
        params.context,
        { zhCN: `自动续写第 ${rounds} 段`, enUS: `Auto-continuation ${rounds}` },
        outcome.receipt,
      )
      params.callbacks.log(uiText(
        `  自动续写第 ${rounds} 段响应结束：finishReason=${addition.finishReason}`,
        `  Auto-continuation ${rounds} response ended: finishReason=${addition.finishReason}`,
      ))
      this.assertNotCancelled(params.context)
      const beforeChars = countDraftUnits(draft)
      const visibleAddition = sanitizeDraftText(this.stripThinkingTags(addition.content), params.compositionVersion)
      const candidateDraft = appendVisibleDraftContinuation(
        draft,
        visibleAddition,
        params.compositionVersion,
      )
      const mergedDelta = countDraftUnits(candidateDraft) - beforeChars
      const accepted = addition.finishReason === 'stop' || mergedDelta >= 300
      params.callbacks.log(uiText(
        `  自动续写可见单位：visibleUnitsBefore=${beforeChars} `
          + `candidateVisibleUnits=${countDraftUnits(visibleAddition)} `
          + `mergedDelta=${mergedDelta} accepted=${accepted}`,
        `  Auto-continuation visible units: visibleUnitsBefore=${beforeChars} `
          + `candidateVisibleUnits=${countDraftUnits(visibleAddition)} `
          + `mergedDelta=${mergedDelta} accepted=${accepted}`,
      ))
      if (addition.finishReason === 'length' && mergedDelta < 300) {
        params.callbacks.replaceText?.(draft)
        if (noProgressRecoveryUsed) {
          throw authorError(params.context.interfaceLocale, { note: note('唯一一次无进展恢复请求仍未增加足够的新正文，结果未保存。请缩短章节目标后重试。', 'The single no-progress recovery request still did not add enough new prose, so the result was not saved. Shorten the chapter target and try again.', '一度再開しても十分な本文が追加されなかったため、保存しませんでした。章の目標の長さを減らしてから、もう一度お試しください。') })
        }
        noProgressRecoveryUsed = true
        recoveryPending = true
        lastFinishReason = addition.finishReason
        params.callbacks.log(uiText(
          '  本轮低增量截断内容已丢弃，将使用剩余预算执行一次无进展恢复请求',
          '  Discarded this low-progress truncated continuation; using the remaining budget for one no-progress recovery request',
        ))
        continue
      }
      await params.acknowledge?.(outcome, candidateDraft)
      draft = candidateDraft
      params.onRecoverableCandidate(draft)
      params.callbacks.replaceText?.(draft)
      lastFinishReason = addition.finishReason
      recoveryPending = false
      if (mergedDelta < 300) break
    }

    this.assertNotCancelled(params.context)
    if (lastFinishReason === 'length'
      && countDraftUnits(draft) > draftTargetUnitRange(params.targetChars).maximum) return { text: draft, finishReason: lastFinishReason }
    if (lastFinishReason !== 'stop') {
      const lastFailureCode = lastReceipt?.failureCode
      throw createBoundedCompletionError(lastFinishReason, lastReceipt, params.context.interfaceLocale, {
        ...(lastFailureCode === 'GENERATION_PROVIDER_FAILED' || lastFailureCode === 'NETWORK_ERROR' ? { code: lastFailureCode } : {}),
        ...(lastFinishReason === 'length' ? { note: note(
          'AI 输出达到本次请求长度限制，尚未完整生成。请缩短本次任务或拆分为更小批次后重试。',
          'AI output reached the model maximum length and is incomplete. Increase the maximum output tokens or shorten the task, then try again.',
          'AI の出力が長さの上限に達し、生成が途中で止まりました。今回の作業を短くするか、小分けにしてから、もう一度お試しください。',
        ) } : {}),
      })
    }

    const lowerBound = draftTargetUnitRange(params.targetChars).minimum
    const draftUnits = countDraftUnits(draft)
    if (draftUnits < lowerBound) throw draftTooShortError(params.context, draftUnits, params.targetChars)

    return { text: draft, finishReason: lastFinishReason }
  }

  private async condenseDraftIfNeeded(params: {
    session: GenerationSession
    compositionVersion: DraftVisibleTextVersion
    acknowledge: (outcome: GenerationOutcome, text: string) => Promise<void>
    signal: AbortSignal
    candidate: DraftCandidate
    alreadyAttempted: boolean
    targetChars: number
    callbacks: CommandExecuteParams['callbacks']
    context: CommandExecuteParams['context']
    systemRole: string
    chapterInfo: WriterChapterInfo
    globalGuidance: string
    writingStyle: string
    novelConfigFacts: string
    chapterMaterials: string
    reconciliation?: string
    writingLanguage: WritingLanguage
  }): Promise<string> {
    const uiText = (zhCNText: string, enUSText: string) => workflowUiText(params.context, zhCNText, enUSText)
    const range = draftTargetUnitRange(params.targetChars)
    const original = () => {
      this.assertNotCancelled(params.context)
      if (params.candidate.finishReason !== 'stop') throw this.createIncompleteCompletionError(params.context, params.candidate.finishReason)
      params.callbacks.replaceText?.(params.candidate.text)
      return params.candidate.text
    }
    const originalUnits = countDraftUnits(params.candidate.text)
    if (originalUnits <= range.maximum || params.alreadyAttempted) return original()
    const unit = DRAFT_UNIT_NAMES[params.writingLanguage]
    params.callbacks.log(uiText(
      `  正文约 ${originalUnits} ${unit.zh}，超出参考上限 ${range.maximum} ${unit.zh}，执行唯一一次压缩修订`,
      `  Draft is about ${originalUnits} ${pluralEn(originalUnits, unit.en)}, above the reference maximum of ${range.maximum}; running the single condense revision`,
    ))
    const authorMaterial = draftAuthorMaterialBlock(params.writingLanguage, params)
    const lengthContract = chapterLengthContractText(params.writingLanguage, params.targetChars)
    const aimUnits = Math.round(params.targetChars * 0.89)
    const ceilUnits = Math.min(range.maximum, Math.max(Math.round(params.targetChars * 1.05), aimUnits + 1))
    const cutUnits = originalUnits - aimUnits
    const cutPercent = Math.round(cutUnits / originalUnits * 100)
    const condensePrompt = promptLanguageText(
      params.writingLanguage,
      `请把下面的本章正文压缩修订到可接受篇幅内，输出修订后的完整正文。

【篇幅现状】待压缩正文当前约 ${originalUnits} 字，超出上限。请压缩到约 ${aimUnits} 字（参考上限 ${ceilUnits} 字），即删去约 ${cutUnits} 字，约占全文 ${cutPercent}%。做法：逐段压缩，每段都删减描写、重复动作和心理，不要只删某一段。

【硬性要求】
- 修订后正文建议在 ${range.minimum}–${range.maximum} 字之间；完整事件和作者事实优先，仍超长时保留完整正文。按下方篇幅合同写到约 ${Math.round(params.targetChars * 0.85)}–${params.targetChars} 字。
- 保留本章蓝图中的全部必需事件、作者任务和情节事实，保留人物身份与关系，保留本章结尾的收束与钩子。
- 只通过删减冗余描写、重复动作、重复心理和啰嗦对话来缩短；不得新增情节、人物、设定或事实，不得改变事件顺序与因果。
- 只输出修订后的完整正文；不要输出标题、解释、总结、Markdown、思考过程或“点我继续”。

${authorMaterial}

${lengthContract}

【待压缩正文】
${params.candidate.text}`,
      `Condense the chapter manuscript below into the acceptable length and output the complete revised manuscript.

[Current length] The manuscript to condense is about ${originalUnits} words, above the ceiling. Condense it to about ${aimUnits} words (reference maximum ${ceilUnits} words), which means cutting about ${cutUnits} words, roughly ${cutPercent}% of the text. Method: condense paragraph by paragraph, trimming description, repeated actions, and repeated introspection in every paragraph rather than cutting only one part.

[Requirements]
- Aim for between ${range.minimum} and ${range.maximum} words; complete events and author facts take priority, and a longer complete manuscript is retained. Following the length contract below, aim for about ${Math.round(params.targetChars * 0.85)}-${params.targetChars} words.
- Keep every required event, author task, and plot fact from the chapter blueprint, keep character identities and relationships, and keep the chapter ending and hook.
- Shorten only by cutting redundant description, repeated actions, repeated introspection, and wordy dialogue; do not add plot, characters, setting, or facts, and do not change event order or causality.
- Output only the complete revised manuscript; do not output a title, explanation, summary, Markdown, reasoning, or an interface continuation prompt.

${authorMaterial}

${lengthContract}

[Manuscript to condense]
${params.candidate.text}`,
    )
    let outcome: GenerationOutcome
    try {
      outcome = await params.session.complete({
        purpose: DRAFT_CONDENSE_PURPOSE,
        reasoningStage: 'drafting',
        output: 'visible-text',
        budgetDemand: { kind: 'draft-units', writingLanguage: params.writingLanguage, requestedUnits: params.targetChars, segmentable: false },
        messages: [
          { role: 'system', content: params.systemRole },
          { role: 'user', content: condensePrompt },
        ],
      }, { signal: params.signal })
    } catch (error) {
      if (params.context.cancelled || params.signal.aborted) throw error
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code !== 'GENERATION_PROVIDER_FAILED' && code !== 'NETWORK_ERROR' && !isTerminalProviderFailure(code)) throw error
      const detail = shownReason(params.context, error)
      params.callbacks.log(uiText(
        `  压缩修订未完成，保留原稿：${detail}`,
        `  Condense revision did not complete; keeping the original draft: ${detail}`,
      ))
      return original()
    }
    this.assertNotCancelled(params.context)
    if (outcome.finishReason === 'cancelled') throw this.createIncompleteCompletionError(params.context, 'cancelled')
    logDraftAttempt(params.callbacks, params.context, { zhCN: '压缩修订', enUS: 'Condense revision' }, outcome.receipt)
    const condensed = sanitizeDraftText(this.stripThinkingTags(outcome.content), params.compositionVersion)
    const units = countDraftUnits(condensed)
    const accepted = outcome.finishReason === 'stop' && units >= range.minimum
    params.callbacks.log(uiText(
      `  压缩修订响应结束：finishReason=${outcome.finishReason} visibleUnits=${units} accepted=${accepted}`,
      `  Condense revision response ended: finishReason=${outcome.finishReason} visibleUnits=${units} accepted=${accepted}`,
    ))
    if (!accepted) return original()
    await params.acknowledge(outcome, condensed)
    params.callbacks.replaceText?.(condensed)
    return condensed
  }

  private async readArchitecture(
    projectPath: string,
    projectSession: ProjectSessionContext,
    chapterNumber: number,
    authoredConfigFacts: readonly string[],
  ): Promise<string> {
    const core = await ipc.invokeWithProjectSession(projectSession, 'db:project-core-get', projectPath)
    const duplicates = exactParagraphs(authoredConfigFacts)
    const parts: string[] = []
    if (core?.premise) parts.push(withoutExactParagraphDuplicates(core.premise, duplicates))
    if (core?.worldbuilding) parts.push(withoutExactParagraphDuplicates(core.worldbuilding, duplicates))
    if (core?.synopsis) {
      parts.push(withoutExactParagraphDuplicates(
        synopsisForDraftChapter(core.synopsis, chapterNumber),
        duplicates,
      ))
    }
    return parts.filter(Boolean).join('\n\n---\n\n')
  }

  private async readProjectPrompts(
    projectPath: string,
    projectSession: ProjectSessionContext,
    writingLanguage: WritingLanguage,
  ): Promise<string> {
    try {
      const files = await ipc.invokeWithProjectSession(
        projectSession,
        'fs:list-dir',
        `${projectPath}/${DIR_PROMPTS}`,
        projectPath,
      )
      const mdFiles = files.filter((f: { isDir: boolean; name: string }) => !f.isDir && f.name.endsWith('.md'))
      if (mdFiles.length === 0) return ''
      const parts: string[] = []
      for (const f of mdFiles) {
        const result = await ipc.invokeWithProjectSession(projectSession, 'fs:read-file', f.path, projectPath)
        if (result.success && result.content.trim()) {
          parts.push(promptLanguageText(
            writingLanguage,
            `## 项目专属指导（${f.name.replace(/\.md$/, '')}）\n${result.content.trim()}`,
            `## Project-specific guidance (${f.name.replace(/\.md$/, '')})\n${result.content.trim()}`,
          ))
        }
      }
      return parts.join('\n\n')
    } catch { return '' }
  }

  private async readFinalizedMaterials(
    projectPath: string,
    currentChapter: number,
    projectSession: ProjectSessionContext,
    currentEntities: readonly string[],
  ): Promise<{ sources: FinalizedMaterialSource[]; locatedFactCandidates: number }> {
    const FULL_WINDOW = 5
    const finalizedContinuity: FinalizedContinuityProjection[] = await ignoreFailure(
      'finalized continuity index unavailable',
      () => ipc.invokeWithProjectSession(projectSession, 'db:continuity-list-before', currentChapter, projectPath),
    ) ?? []

    const selected = finalizedContinuity.flatMap(projection => {
      const isRecent = projection.chapterNumber >= currentChapter - FULL_WINDOW
      const factEvidence = (projection.facts ?? []).filter(fact => {
        const entityRelevant = fact.entities.some(entity => currentEntities.includes(entity))
          || currentEntities.some(entity => (
            fact.statement.includes(entity) || fact.evidence.includes(entity)
          ))
        return isRecent || entityRelevant
      }).map(fact => fact.evidence).filter(Boolean)
      const candidateEvidence = (projection.characterStateCandidates ?? [])
        .filter(candidate => isRecent || currentEntities.includes(candidate.characterName))
        .map(candidate => candidate.value || candidate.characterName)
        .filter(Boolean)
      const evidence = [...new Set([...factEvidence, ...candidateEvidence])]
      return evidence.length > 0 ? [{ projection, evidence }] : []
    }).sort((left, right) => right.projection.chapterNumber - left.projection.chapterNumber).slice(0, 12)

    const sources: FinalizedMaterialSource[] = []
    for (const { projection, evidence } of selected) {
      try {
        const sourceDraftId = projection.sourceStatus === 'stale' && projection.currentFinalizedDraftId
          ? projection.currentFinalizedDraftId : projection.draftId
        const sourceRead = await ipc.invokeWithProjectSession(
          projectSession,
          'db:continuity-read-source',
          sourceDraftId,
          projectPath,
        )
        const content = sourceRead.status === 'valid'
          ? sourceRead.snapshot.content
          : sourceRead.status === 'legacy'
            ? sourceRead.content
            : ''
        if (projection.chapterNumber === currentChapter - 1 && !content.trim()) continue
        sources.push({
          chapterNumber: projection.chapterNumber,
          draftId: sourceDraftId,
          title: sourceRead.status === 'valid' ? sourceRead.snapshot.chapterTitle : sourceRead.status === 'legacy' ? sourceRead.chapterTitle : projection.chapterTitle,
          content,
          evidence,
          includeEnding: projection.chapterNumber === currentChapter - 1,
          sourceStatus: sourceRead.status === 'invalid'
            ? 'invalid'
            : sourceRead.status === 'legacy'
              ? 'legacy'
              : projection.sourceStatus ?? 'current',
          ...(sourceRead.status === 'valid'
            ? {
                sourceIdentity: {
                  kind: 'finalized' as const,
                  finalizationId: sourceRead.snapshot.source.finalizationId,
                  contentHash: sourceRead.snapshot.source.contentHash,
                },
              }
            : sourceRead.status === 'legacy'
              ? { sourceIdentity: { kind: 'legacy-finalized' as const } }
              : {}),
        })
      } catch {
        if (projection.chapterNumber === currentChapter - 1) continue
        sources.push({
          chapterNumber: projection.chapterNumber,
          draftId: projection.draftId,
          title: projection.chapterTitle,
          content: '',
          evidence,
          includeEnding: projection.chapterNumber === currentChapter - 1,
          sourceStatus: 'invalid',
        })
      }
    }

    if (!sources.some(source => (
      source.chapterNumber === currentChapter - 1
      && source.sourceStatus !== 'invalid'
      && Boolean(source.content.trim())
    ))) {
      await ignoreFailure('previous finalized chapter unavailable', async () => {
        const meta = await ipc.invokeWithProjectSession(
          projectSession,
          'db:draft-get-finalized',
          currentChapter - 1,
          projectPath,
        )
        if (meta) {
          try {
            const sourceRead = await ipc.invokeWithProjectSession(
              projectSession,
              'db:continuity-read-source',
              meta.id,
              projectPath,
            )
            sources.push({
              chapterNumber: currentChapter - 1,
              draftId: meta.id,
              title: sourceRead.status === 'valid'
                ? sourceRead.snapshot.chapterTitle
                : sourceRead.status === 'legacy'
                  ? sourceRead.chapterTitle
                  : meta.chapterTitle ?? '',
              content: sourceRead.status === 'valid'
                ? sourceRead.snapshot.content
                : sourceRead.status === 'legacy'
                  ? sourceRead.content
                  : '',
              evidence: [],
              includeEnding: true,
              sourceStatus: sourceRead.status === 'valid' ? 'current' : sourceRead.status,
              ...(sourceRead.status === 'valid'
                ? {
                    sourceIdentity: {
                      kind: 'finalized' as const,
                      finalizationId: sourceRead.snapshot.source.finalizationId,
                      contentHash: sourceRead.snapshot.source.contentHash,
                    },
                  }
                : sourceRead.status === 'legacy'
                  ? { sourceIdentity: { kind: 'legacy-finalized' as const } }
                  : {}),
            })
          } catch {
            sources.push({
              chapterNumber: currentChapter - 1,
              draftId: meta.id,
              title: meta.chapterTitle ?? '',
              content: '',
              evidence: [],
              includeEnding: true,
              sourceStatus: 'invalid',
            })
          }
        }
      })
    }
    return { sources, locatedFactCandidates: selected.reduce((sum, item) => sum + item.evidence.length, 0) }
  }
}
