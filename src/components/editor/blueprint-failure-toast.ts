import { failureText, titledFailure } from '../../i18n/app-errors'
import type { ErrorDisplayLocale } from '../../i18n/types'
import type { AuthorNote, Failure } from '../../shared/failure'

export function blueprintFailureToast(locale: ErrorDisplayLocale, summary: AuthorNote, reason: Failure | undefined): string {
  return failureText(locale, titledFailure(summary, reason), { join: 'paragraph' })
}
