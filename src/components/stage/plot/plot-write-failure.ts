import { failureText, resultFailure, titledFallback } from '../../../i18n/app-errors'
import type { AuthorNote, Failure } from '../../../shared/failure'
import { currentInterfaceLocale } from '../../../stores/locale-store'

function plotWriteFailure(result: { failure?: Failure } | undefined): Failure | undefined {
  const failure = result && resultFailure(result)
  return failure?.code === 'PLOT_THREAD_WRITE_FAILED' ? undefined : failure
}

export function plotWriteFailureText(result: { failure?: Failure } | undefined, fallback: AuthorNote): string {
  return failureText(currentInterfaceLocale(), plotWriteFailure(result), { fallback })
}

export function titledPlotWriteFailureText(result: { failure?: Failure }, title: AuthorNote): string {
  return failureText(currentInterfaceLocale(), titledFallback(title, plotWriteFailure(result)))
}
