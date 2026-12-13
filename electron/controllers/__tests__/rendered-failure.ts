import { failureText, receivedIpcResult } from '../../../src/i18n/app-errors'
import type { ErrorDisplayLocale } from '../../../src/i18n/types'
import type { Failure } from '../../../src/shared/failure'

export function rendered<T>(result: T, locale: string): T & { error?: string } {
  const received = receivedIpcResult(result) as T & { success?: unknown; failure?: Failure }
  if (received?.success !== false || !received.failure) return received
  return { ...received, error: failureText(locale as ErrorDisplayLocale, received.failure) }
}
