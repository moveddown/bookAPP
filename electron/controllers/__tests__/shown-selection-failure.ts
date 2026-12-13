import { failureText, receivedIpcResult } from '../../../src/i18n/app-errors'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import type { Failure } from '../../../src/shared/failure'

type Handler = (...args: unknown[]) => unknown
type ShownHandler = (...args: unknown[]) => Promise<unknown>

export function shownSelectionFailure(handler: Handler): ShownHandler {
  return async (...args) => {
    const result = receivedIpcResult(await handler(...args)) as { success?: boolean; failure?: Failure; locale?: 'zh-CN' | 'en-US' } | null
    if (!result || result.success !== false || !('failure' in result)) return result
    const { failure, locale, ...rest } = result
    return { ...rest, error: failureText(shown(locale ?? 'zh-CN'), failure) }
  }
}
