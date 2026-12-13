import { createRequire } from 'node:module'

import type { UpdateBackend, UpdateCheckResult, UpdateReleaseInfo } from './update-service'

const nodeRequire = createRequire(import.meta.url)

interface NativeUpdateCheckResult {
  updateInfo?: unknown
}

export interface ElectronUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  allowDowngrade: boolean
  checkForUpdates(): Promise<NativeUpdateCheckResult | null>
  downloadUpdate(): Promise<string[]>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

function mapReleaseInfo(value: unknown): UpdateReleaseInfo | undefined {
  if (!value || typeof value !== 'object') return undefined
  const info = value as Record<string, unknown>
  if (typeof info.version !== 'string') return undefined

  return {
    version: info.version,
    ...(typeof info.releaseName === 'string' ? { releaseName: info.releaseName } : {}),
    ...(typeof info.releaseNotes === 'string' ? { releaseNotes: info.releaseNotes } : {}),
    ...(typeof info.releaseDate === 'string' ? { releaseDate: info.releaseDate } : {}),
  }
}

export function configureElectronUpdater(updater: ElectronUpdaterLike): UpdateBackend {
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowPrerelease = false
  updater.allowDowngrade = false

  return {
    async checkForUpdates(): Promise<UpdateCheckResult | null> {
      const result = await updater.checkForUpdates()
      const updateInfo = mapReleaseInfo(result?.updateInfo)
      return updateInfo ? { updateInfo } : null
    },
    downloadUpdate: () => updater.downloadUpdate(),
    quitAndInstall: () => updater.quitAndInstall(true, true),
    on: (event, listener) => {
      updater.on(event, listener)
    },
  }
}

export function createElectronUpdaterBackend(): UpdateBackend {
  const { autoUpdater } = nodeRequire('electron-updater') as { autoUpdater: ElectronUpdaterLike }
  return configureElectronUpdater(autoUpdater)
}
