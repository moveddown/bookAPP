import path from 'node:path'
import { app, ipcMain } from 'electron'
import { ignoreFailure, ignoreFailureSync } from '../../src/shared/ignore-failure'
import type { AppVersion } from '../../src/shared/usage-report'
import type { ScreenMarkedFeature } from '../../src/shared/usage-stats'
import { getCurrentProjectPath, getProjectDb, onProjectDatabaseBeforeClose } from '../database'
import { getMainInterfaceLocale } from '../i18n'
import { handle } from '../ipc/handle'
import { getGlobalDataRoot } from '../services/app-data-locator'
import { observeUsage, type UsageEvent } from '../services/usage-stats/events'
import { currentSettings, sampleWork, sampleWorkCustomization, startsFromScratch, storedChoice } from '../services/usage-stats/samples'
import { UsageStatsService } from '../services/usage-stats/service'
import { usageStatsSetup } from '../services/usage-stats/setup'
import { updateGlobalConfig } from '../utils/config-utils'

const COLLECTING_DAYS = 365

const SCREEN_MARKED: readonly ScreenMarkedFeature[] = ['usedKnowledgeSearch', 'usedExport']

export function registerUsageStatsController(): void {
  const setup = usageStatsSetup({
    packaged: app.isPackaged, userDataOverridden: app.commandLine.hasSwitch('user-data-dir'), env: process.env, platform: process.platform,
  })
  if (!setup) {
    handle('usage-stats:read', async () => ({ state: 'unavailable' }))
    handle('usage-stats:choose', async () => ({ success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }))
    handle('usage-stats:mark-used', async () => undefined)
    return
  }

  const service = new UsageStatsService({
    statePath: path.join(getGlobalDataRoot(), 'usage-stats.json'),
    endpoint: setup.endpoint,
    startDelayMs: setup.startDelayMs,
    stopsAt: Date.parse(__BUILD_DATE__) + COLLECTING_DAYS * 86_400_000,
    choice: () => getMainInterfaceLocale(app.getLocale()) === 'zh-CN' ? storedChoice() : 'unavailable',
    saveChoice: choice => updateGlobalConfig(config => ({ ...config, usageStats: choice })),
    profile: () => ({ appVersion: app.getVersion() as AppVersion, platform: setup.platform, ...currentSettings() }),
    isNewcomer: startsFromScratch,
  })
  const quietly = (run: () => void) => ignoreFailureSync('使用统计没有记下', run)

  const sampleOpenWork = () => {
    const database = service.collecting() ? getProjectDb() : null
    if (!database) return
    const { has, finalizedChapters } = sampleWork(database)
    service.sawWork(has, finalizedChapters)
  }
  const sampleCustomization = () => {
    const projectRoot = service.collecting() ? getCurrentProjectPath() : null
    if (projectRoot) void ignoreFailure('作品的提示词和 Skill 设置没有读到', async () => service.sawWork(await sampleWorkCustomization(projectRoot), 0))
  }
  const onEvent = (event: UsageEvent) => {
    switch (event.kind) {
      case 'used': service.used(event.feature); break
      case 'reached': service.reached(event.step); break
      case 'connection-failed': service.connectionFailed(event.failure); break
      case 'work-changed': break
    }
    sampleOpenWork()
    sampleCustomization()
  }

  observeUsage(ipcMain, onEvent)
  onProjectDatabaseBeforeClose(() => { quietly(sampleOpenWork) })
  app.on('before-quit', () => { quietly(sampleOpenWork) })
  app.on('browser-window-focus', () => { quietly(() => { service.opened(); sampleOpenWork() }) })

  handle('usage-stats:read', async () => service.view())
  handle('usage-stats:choose', async (_event, enabled: unknown) => {
    try {
      const failure = service.choose(enabled === true)
      if (failure) return { success: false, failure }
      if (enabled === true) quietly(() => { sampleOpenWork(); sampleCustomization() })
      return { success: true }
    } catch (error) {
      console.error('[Usage Stats] 统计选择没有写进配置:', error)
      return { success: false, failure: { code: 'CONFIG_WRITE_FAILED' } }
    }
  })
  handle('usage-stats:mark-used', async (_event, feature: ScreenMarkedFeature) => {
    if (SCREEN_MARKED.includes(feature)) quietly(() => onEvent({ kind: 'used', feature }))
  })
  quietly(() => service.start())
}
