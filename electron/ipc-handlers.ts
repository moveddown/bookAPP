import { assertGlobalDataReady } from './services/app-data-locator'
import { getCurrentProjectPath, getProjectDb } from './database'

import { registerConfigController } from './controllers/config-controller'
import { registerProjectController } from './controllers/project-controller'
import { registerProjectArchiveController } from './controllers/project-archive-controller'
import { registerCloudBackupController } from './controllers/cloud-backup-controller'
import { registerFSController } from './controllers/fs-controller'
import { registerLLMController } from './controllers/llm-controller'
import { registerGenerationController } from './controllers/generation-controller'
import { registerDatabaseController } from './controllers/db-controller'
import { registerKBController } from './controllers/kb-controller'
import { registerImportController } from './controllers/import-controller'
import { registerWindowController } from './controllers/window-controller'
import { registerStageNotificationController } from './controllers/stage-notification-controller'
import { registerOfficialHomepageController } from './controllers/official-homepage-controller'
import { registerUsageStatsController } from './controllers/usage-stats-controller'
import { registerUserSurveyController } from './controllers/user-survey-controller'
import { registerModelProviderResourceController } from './controllers/model-provider-resource-controller'
import { registerFinalizationController } from './controllers/finalization-controller'
import { registerChapterLifecycleController } from './controllers/chapter-lifecycle-controller'
import { registerExternalFileGrantController } from './controllers/external-file-grant-controller'
import { registerAppDataController } from './controllers/app-data-controller'
import { registerWritingStatsController } from './controllers/writing-stats-controller'
import { registerCharacterAvatarController } from './controllers/character-avatar-controller'
import { CharacterAssetService } from './services/character-asset-service'
import { projectAccess } from './services/project-access'
import { getProjectDataRoot } from './services/project-data-locator'
import { CloudProjectBindingStore } from './services/cloud-project-binding-store'

export function registerIPCHandlers() {
  assertGlobalDataReady()

  registerUsageStatsController()
  registerWindowController()
  registerStageNotificationController()
  registerOfficialHomepageController()
  registerUserSurveyController()
  registerModelProviderResourceController()
  registerConfigController()
  registerAppDataController()
  registerWritingStatsController()
  const cloudProjectBindings = new CloudProjectBindingStore()
  registerProjectController({
    removeDeletedProjectBinding: projectId => { cloudProjectBindings.removeDeletedProject(projectId) },
  })
  registerProjectArchiveController()
  registerCloudBackupController()
  registerFSController()
  registerExternalFileGrantController()
  registerGenerationController(registerLLMController())
  registerDatabaseController()
  registerCharacterAvatarController({
    resolveService(_event, context) {
      let active
      try {
        active = projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
      } catch { return null }
      const database = getProjectDb()
      if (!database) return null
      const service = new CharacterAssetService({ projectId: context.projectId, sessionLease: context.leaseId,
        storageRoot: getProjectDataRoot(active.rootPath), database })
      service.recordReclaimableOrphans()
      return service
    },
  })
  registerFinalizationController()
  registerChapterLifecycleController()
  registerKBController()
  registerImportController()

  console.log('[AI Novel IPC] 所有 Controller 已注册完成')
}
