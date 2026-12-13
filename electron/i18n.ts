import { copyLocale, resolveInterfaceLocale, selectCopy, storedInterfaceLocale, translate, type MessageKey, type MessageParams } from '../src/i18n/core'
import type { ErrorDisplayLocale, InterfaceLocale, Locale } from '../src/i18n/types'
import type { GlobalConfig } from '../src/shared/ipc-channels'
import { DEFAULT_GLOBAL_CONFIG, GLOBAL_CONFIG_PATH, readJsonFile } from './utils/config-utils'

export function resolveStoredOrSystemLocale(
  storedLocale: unknown,
  systemLocale: string | undefined,
): InterfaceLocale {
  return storedInterfaceLocale(storedLocale) ?? resolveInterfaceLocale(systemLocale)
}

export function getMainInterfaceLocale(systemLocale: string | undefined): ErrorDisplayLocale {
  const config = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  return resolveStoredOrSystemLocale(config?.locale, systemLocale) as ErrorDisplayLocale
}

export function mainErrorDisplayLocale(systemLocale: string | undefined): ErrorDisplayLocale {
  try {
    return getMainInterfaceLocale(systemLocale)
  } catch {
    return resolveInterfaceLocale(systemLocale) as ErrorDisplayLocale
  }
}

export function getMainLocale(systemLocale: string | undefined): Locale {
  return copyLocale(getMainInterfaceLocale(systemLocale))
}

export function mainT(
  systemLocale: string | undefined,
  key: MessageKey,
  params?: MessageParams,
): string {
  return translate(getMainInterfaceLocale(systemLocale), key, params)
}

export function mainText(
  systemLocale: string | undefined,
  zhCNText: string,
  enUSText: string,
  jaJPText: string,
  params?: MessageParams,
): string {
  return selectCopy(getMainInterfaceLocale(systemLocale), zhCNText, enUSText, jaJPText, params)
}
