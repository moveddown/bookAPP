import type { ProjectSessionContext } from '../../shared/ipc-channels'
import { sameProjectPathKey } from '../../shared/project-session-context'
import type { WorkflowContext } from '../../stores/workflow-store'
import type { WritingLanguage } from '../../shared/writing-language'
import type { ErrorDisplayLocale, Locale } from '../../i18n/types'
import { authorError, titledFailure } from '../../i18n/app-errors'
import { AuthorNote, note, type AuthorError, type Failure, type Literal, type NoteParams } from '../../shared/failure'

export function requireWorkflowProjectSession(context: WorkflowContext): ProjectSessionContext {
  const session = context.projectSession
  if (!session || !sameProjectPathKey(session.projectPath, context.projectPath)) {
    throw authorError(context.interfaceLocale, { note: note('工作流缺少匹配的冻结项目会话，已拒绝项目数据访问', 'The workflow is missing a matching frozen project session, so project data access was denied.', '開始時のプロジェクトのセッションを確認できず、ワークフローからプロジェクトデータにアクセスできませんでした。') })
  }
  return session
}

export function workflowWritingLanguage(context: WorkflowContext): WritingLanguage {
  return context.writingLanguage
}

export function workflowUiLocale(context: WorkflowContext): Locale {
  return context.uiLocale
}

export function workflowUiText(
  context: WorkflowContext,
  zhCNText: string,
  enUSText: string,
): string {
  return workflowUiLocale(context) === 'en-US' ? enUSText : zhCNText
}

export function workflowMainProcessError<const Z extends string, const E extends string, const J extends string>(
  interfaceLocale: ErrorDisplayLocale,
  error: Failure | undefined,
  zhCNSummary: Literal<Z>,
  enUSSummary: Literal<E>,
  jaJPSummary: Literal<J>,
  params?: NoteParams,
): AuthorError {
  const summary = AuthorNote.copyOf(zhCNSummary, enUSSummary, jaJPSummary, params)
  return authorError(interfaceLocale, titledFailure(summary, error))
}
