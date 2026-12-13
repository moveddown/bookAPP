import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import { app } from 'electron'
import { importFailureRecordOf, knownAppErrorMessage, registeredErrorCode } from '../../src/i18n/app-errors'
import { errorLocaleForRun, resolveLocale, translate } from '../../src/i18n/core'
import type { ErrorDisplayLocale, Locale } from '../../src/i18n/types'
import { failureCode, type WireFailure } from '../../src/shared/failure'
import { getMainLocale, mainErrorDisplayLocale } from '../i18n'
import { ImportRunRepository } from '../repositories/import-run-repository'

const IPC_PREFIX = /^Error invoking remote method '[^']+': /u
const CLASS_PREFIX = /^[A-Za-z]*Error: /u
const ERROR_CODE = /^[A-Z][A-Z0-9_]*$/u

export interface ImportRunFailure {
  error: string
  errorCode: string
  failure?: WireFailure
}

function rawReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.trim().replace(IPC_PREFIX, '').replace(CLASS_PREFIX, '')
}

export function explainImportRunFailure(error: unknown, locale: Locale | (() => Locale)): ImportRunFailure | undefined {
  const code = rawReason(error)
  if (!ERROR_CODE.test(code)) return undefined
  const resolved = importErrorLocale(typeof locale === 'function' ? locale() : locale)
  const known = knownAppErrorMessage(resolved, code)
  const wire = known ? failureCode(code) : undefined
  return {
    error: known ?? translate(resolved, 'error.importRunCheckFailed', { code }),
    errorCode: code,
    ...(wire ? { failure: { code: wire } } : {}),
  }
}

export function importRunFailureOf(error: unknown): WireFailure {
  const code = failureCode(registeredErrorCode(error))
  return importFailureRecordOf(code ? { code } : undefined)
}

export function importErrorLocale(runLocale: Locale): ErrorDisplayLocale {
  return errorLocaleForRun(runLocale, mainErrorDisplayLocale(app.getLocale()))
}

export function importRunLocale(runId?: unknown, requestedLocale?: unknown): Locale {
  if (requestedLocale === 'zh-CN' || requestedLocale === 'en-US') return requestedLocale
  if (typeof runId === 'string') {
    const locale = ignoreFailureSync(`Failed to read locale for import run ${runId}`, () => ImportRunRepository.get(runId)?.locale)
    if (locale) return locale
  }
  try {
    return getMainLocale(app.getLocale())
  } catch {
    return resolveLocale(app.getLocale())
  }
}
