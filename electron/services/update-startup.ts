import {
  UpdateService,
  type UpdateBackend,
  type UpdatePreferencesStore,
  type UpdateServiceOptions,
} from './update-service'

export interface UpdateStartupDependencies {
  updateRuntimeEnabled: boolean
  updateConfiguration?: UpdateServiceOptions['updateConfiguration']
  updateAction?: UpdateServiceOptions['updateAction']
  openRelease?: UpdateServiceOptions['openRelease']
  currentVersion: string
  createBackend(): UpdateBackend
  createPreferences(): UpdatePreferencesStore
  registerController(service: UpdateService): void
  reportFailure(operation: string, error: unknown): void
  createService?(options: UpdateServiceOptions): UpdateService
}

function createDisabledUpdateBackend(): UpdateBackend {
  return {
    checkForUpdates: async () => null,
    downloadUpdate: async () => [],
    quitAndInstall: () => {},
  }
}

export function startUpdateRuntime(dependencies: UpdateStartupDependencies): void {
  let updater = createDisabledUpdateBackend()
  let isPackagedRuntime = false
  const updateConfiguration = dependencies.updateConfiguration ?? 'available'

  if (dependencies.updateRuntimeEnabled && updateConfiguration === 'available') {
    try {
      updater = dependencies.createBackend()
      isPackagedRuntime = true
    } catch (error) {
      dependencies.reportFailure('初始化更新器', error)
    }
  } else if (dependencies.updateRuntimeEnabled) {
    isPackagedRuntime = true
  }

  let service: UpdateService
  try {
    const options: UpdateServiceOptions = {
      updater,
      currentVersion: dependencies.currentVersion,
      isPackaged: isPackagedRuntime,
      updateConfiguration,
      preferences: dependencies.createPreferences(),
      ...(dependencies.updateAction ? { updateAction: dependencies.updateAction } : {}),
      ...(dependencies.openRelease ? { openRelease: dependencies.openRelease } : {}),
    }
    service = dependencies.createService?.(options) ?? new UpdateService(options)
    dependencies.registerController(service)
  } catch (error) {
    dependencies.reportFailure('初始化更新服务', error)
    return
  }

  if (!isPackagedRuntime || updateConfiguration === 'missing') return

  void service.checkAutomatically().catch((error: unknown) => {
    dependencies.reportFailure('自动检查更新', error)
  })
}
