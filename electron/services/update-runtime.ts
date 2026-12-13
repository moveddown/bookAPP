import { existsSync } from 'node:fs'
import path from 'node:path'

export function isWindowsUpdateRuntimeEnabled(
  isPackaged: boolean,
  devServerUrl: string | undefined,
  platform = process.platform,
): boolean {
  return platform === 'win32' && isPackaged && !devServerUrl
}

export function isMacUpdateReminderEnabled(
  isPackaged: boolean,
  devServerUrl: string | undefined,
  platform = process.platform,
): boolean {
  return platform === 'darwin' && isPackaged && !devServerUrl
}

export function hasWindowsUpdateConfiguration(
  resourcesPath: string | undefined = process.resourcesPath,
  existsAt: (filePath: string) => boolean = existsSync,
): boolean {
  return typeof resourcesPath === 'string'
    && existsAt(path.join(resourcesPath, 'app-update.yml'))
}
