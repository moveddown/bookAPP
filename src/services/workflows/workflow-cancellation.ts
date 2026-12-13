import { errorCodeOf } from '../../i18n/app-errors'
import { AuthorError, note, type AuthorNote } from '../../shared/failure'

const WORKFLOW_CANCELLED = note('工作流已取消', 'Workflow was cancelled.', 'ワークフローをキャンセルしました。')

export class WorkflowCancelledError extends AuthorError {
  constructor(message: string, readonly notice?: AuthorNote) {
    super({ note: notice ?? WORKFLOW_CANCELLED }, message)
  }
}

const CANCELLATION_CODE = /^(?:[A-Z0-9]+_)*CANCELLED$/u

function isCancellationCode(code: unknown): boolean {
  return typeof code === 'string' && CANCELLATION_CODE.test(code.trim().toUpperCase())
}

export function isWorkflowCancellation(error: unknown): boolean {
  if (error instanceof WorkflowCancelledError) return true
  const carried = typeof error === 'object' && error !== null ? error as { code?: unknown; failureCode?: unknown } : {}
  return [carried.code, carried.failureCode, errorCodeOf(error)].some(isCancellationCode)
}
