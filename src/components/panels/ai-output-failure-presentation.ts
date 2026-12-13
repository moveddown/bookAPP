import { failureText, knownAppErrorMessage } from '../../i18n/app-errors'
import { failureOf } from '../../shared/failure'
import { classifyGenerationFailure, isTerminalProviderCategory, reviewTransportNote } from '../../services/generation/prompt-budget-failure'
import { copyLocale } from '../../i18n/core'
import type { ErrorDisplayLocale, Locale } from '../../i18n/types'
import type { PromptBudgetReport } from '../../services/generation/generation-harness'
import type { WorkflowFailureCode, WorkflowStep } from '../../stores/workflow-store'

export interface WorkflowFailurePresentation {
  heading: string
  reason: string
  persistence?: string
  guidance?: string
  action?: 'open-novel-config'
  actionLabel?: string
}

const NOVEL_CONFIG_SECTIONS = new Set([
  'global-guidance',
  'reference-works',
  'genre',
  'protagonist-profile',
  'project-chapter-count',
])

const INTERNAL_OVERHEAD_SECTIONS = new Set(['system-instructions', 'prompt-overhead'])

function primaryProtectedSection(report: PromptBudgetReport | undefined): string | undefined {
  return report?.sections
    .filter(section => !INTERNAL_OVERHEAD_SECTIONS.has(section.sectionName))
    .sort((left, right) => right.utf8Bytes - left.utf8Bytes)[0]?.sectionName
}

function promptBudgetAdjustment(
  report: PromptBudgetReport | undefined,
  locale: Locale,
): Pick<WorkflowFailurePresentation, 'guidance' | 'action' | 'actionLabel'> {
  const sectionName = primaryProtectedSection(report)
  if (sectionName && NOVEL_CONFIG_SECTIONS.has(sectionName)) {
    return locale === 'zh-CN'
      ? {
          guidance: '请在小说配置中缩短列出的项目配置字段后重试。',
          action: 'open-novel-config',
          actionLabel: '打开小说配置',
        }
      : {
          guidance: 'Shorten the listed project configuration fields in Novel configuration, then try again.',
          action: 'open-novel-config',
          actionLabel: 'Open novel configuration',
        }
  }

  if (sectionName === 'step-guidance') {
    return {
      guidance: locale === 'zh-CN'
        ? '请返回该生成步骤，缩短步骤指导后重试。'
        : 'Return to that generation step, shorten its step guidance, and try again.',
    }
  }
  if (sectionName === 'knowledge-base') {
    return {
      guidance: locale === 'zh-CN'
        ? '请减少本次使用的知识库内容或缩小检索范围后重试。'
        : 'Reduce the knowledge-base content used for this request or narrow the retrieval scope, then try again.',
    }
  }
  if (sectionName === 'validated-prefix' || sectionName === 'batch-slot-ids') {
    return {
      guidance: locale === 'zh-CN'
        ? '请减少本次生成的条目后重试，已生成的内容不会被截断。'
        : 'Generate fewer items at once and try again. Content already generated will not be truncated.',
    }
  }
  if (sectionName === 'repair-candidate') {
    return {
      guidance: locale === 'zh-CN'
        ? '请缩短待修正的内容，或把这次导入或生成拆小后重试。'
        : 'Shorten the content being fixed, or split this import or generation into smaller parts, then try again.',
    }
  }
  if (sectionName === 'repair-contract') {
    return {
      guidance: locale === 'zh-CN'
        ? '请缩小本次任务范围后重试。'
        : 'Reduce this task scope and try again.',
    }
  }
  if (
    sectionName === 'architecture'
    || sectionName === 'story-premise'
    || sectionName === 'identity-manifest'
    || sectionName === 'previous-blueprints'
    || sectionName === 'target-chapter'
  ) {
    return {
      guidance: locale === 'zh-CN'
        ? '请缩短相关故事架构内容，或缩小本次生成范围后重试。'
        : 'Shorten the related story-architecture content or reduce this generation scope, then try again.',
    }
  }
  return {
    guidance: locale === 'zh-CN'
      ? '请缩小本次生成范围后重试。'
      : 'Reduce this generation scope and try again.',
  }
}

function reasonText(locale: ErrorDisplayLocale, error: string | undefined): string | undefined {
  const coded = failureOf(error)
  return knownAppErrorMessage(locale, error) ?? (coded ? failureText(locale, coded) : error?.trim() || undefined)
}

export function presentWorkflowFailure(
  failureCode: WorkflowFailureCode | undefined,
  error: string | undefined,
  locale: ErrorDisplayLocale,
  isUnpersistedChapterDraft: boolean,
  promptBudgetReport?: PromptBudgetReport,
  activity?: WorkflowStep['generationActivity'],
  authored?: string,
  reasonCode?: string,
): WorkflowFailurePresentation {
  if (failureCode === 'prompt_budget_exhausted') {
    const adjustment = promptBudgetAdjustment(promptBudgetReport, copyLocale(locale))
    return locale === 'zh-CN'
      ? {
          heading: '提示词预算不足',
          reason: error?.trim() || '提示词超出了长度上限。',
          persistence: '这次请求没有发出，也没有消耗额度。',
          ...adjustment,
        }
      : {
          heading: 'Prompt budget is insufficient',
          reason: error?.trim() || 'The prompt is over the length limit.',
          persistence: 'This request was not sent and used no allowance.',
          ...adjustment,
        }
  }

  if (activity?.operation === 'review-chapter') {
    const diagnostic = activity.diagnostics
    const transport = !authored && !isTerminalProviderCategory(classifyGenerationFailure(reasonCode ?? error, null)) ? reviewTransportNote(diagnostic) : undefined
    const reason = authored ?? (transport && failureText(locale, { note: transport }))
      ?? reasonText(locale, error) ?? (locale === 'zh-CN' ? '审稿未完成，原因未知。' : 'The review did not finish; the cause is unknown.')
    return {
      heading: locale === 'zh-CN' ? '审稿未完成' : 'Review did not finish',
      reason,
      persistence: diagnostic?.endReason === 'failed'
        ? (locale === 'zh-CN' ? '本次未保存完整审稿报告，原稿保留。' : 'No complete review report was saved; the source draft is preserved.')
        : (locale === 'zh-CN' ? '尚未确认完整审稿报告已保存；原稿保留。' : 'A saved complete review report has not been confirmed; the source draft is preserved.'),
      guidance: locale === 'zh-CN' ? '请查看恢复入口。已有保存结果可直接打开；重新审稿会重新调用模型。' : 'Check recovery actions. Saved results open directly; reviewing again sends a new model request.',
    }
  }

  if (failureCode === 'content_filter') {
    return locale === 'zh-CN'
      ? {
          heading: '正文生成被内容策略拦截',
          reason: '模型的内容安全策略拦截了这次输出。',
          persistence: '本次未保存草稿或正文章节。请调整章节要求，或选择符合预期内容政策的模型后重试。',
        }
      : {
          heading: 'Draft generation was blocked by the content policy',
          reason: 'The model safety policy filtered this output.',
          persistence: 'No draft or manuscript chapter was saved. Adjust the chapter request, or choose a model whose policy fits your intended permitted content, then try again.',
        }
  }

  return locale === 'zh-CN'
    ? {
        heading: '工作流未完成',
        reason: authored ?? reasonText(locale, error) ?? '生成在完成前停止。',
        persistence: isUnpersistedChapterDraft
          ? '本次未保存草稿或正文章节。'
          : undefined,
      }
    : {
        heading: 'Workflow did not finish',
        reason: authored ?? reasonText(locale, error) ?? 'Generation stopped before it completed.',
        persistence: isUnpersistedChapterDraft
          ? 'This attempt did not save a draft or manuscript chapter.'
          : undefined,
      }
}
