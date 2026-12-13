import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { registerIPCHandlers } from './ipc-handlers'
import { registerMCPHandlers } from './mcp/mcp-ipc-bridge'
import { mainT } from './i18n'
import { registerUpdateController } from './controllers/update-controller'
import { createElectronUpdaterBackend } from './services/electron-updater-adapter'
import {
  GITHUB_LATEST_RELEASE_PAGE,
  createGitHubReleaseUpdateBackend,
} from './services/github-release-update-backend'
import { GlobalConfigUpdatePreferencesStore } from './services/update-preferences-store'
import {
  hasWindowsUpdateConfiguration,
  isMacUpdateReminderEnabled,
  isWindowsUpdateRuntimeEnabled,
} from './services/update-runtime'
import { startUpdateRuntime } from './services/update-startup'
import {
  claimReleaseVectorSmokeInvocation,
  releaseVectorSmokeWasRequested,
  runReleaseVectorSmoke,
} from './services/release-vector-smoke'
import {
  claimReleaseOfficialHomepageSmokeInvocation,
  releaseOfficialHomepageSmokeWasRequested,
  runReleaseOfficialHomepageSmoke,
} from './services/release-official-homepage-smoke'
import { registerOfficialHomepageController } from './controllers/official-homepage-controller'
import type { UpdateState } from './services/update-service'
import {
  createOfficialHomepageWindowOpenHandler,
  preventRendererNavigation,
} from './services/official-homepage-navigation'
import { configureSingleInstanceRuntime } from './services/single-instance-runtime'
import { installWindowCloseGuard } from './controllers/window-controller'
import { registerStartupController } from './controllers/startup-controller'
import { installIpcSlowCallLog } from './services/ipc-slow-call-log'
import { guardIpcRegistration, handle, rejectUnlistedIpc } from './ipc/handle'
import { resolveDefaultUserData, resolveGlobalDataRoots } from './services/app-data-locator'
import { runGlobalDataMigration, activateGlobalData, blockedStartupCode } from './services/global-data-migration'
import { normalizeGlobalPrompts } from './services/prompt-file-normalization'
import { ensureVelaHome, VELA_HOME } from './utils/config-utils'
import type { StartupBlockedCode, StartupMigrationNotice } from '../src/shared/startup-contract'
import { APP_BRAND, APP_ID } from '../src/shared/brand'

import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { applySavedNetworkProxy } from './network-proxy'

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-gpu-sandbox')
}
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)

const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '..')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

let win: BrowserWindow | null
let startupGeneration: string | null = null
let startupBlockedCode: StartupBlockedCode | undefined
let startupHasSettled = false
let ownsInstanceLock = false
let startupMigrationNotice: StartupMigrationNotice | undefined

const explicitUserData = app.commandLine.getSwitchValue('user-data-dir')
if (explicitUserData) {
  if (!path.isAbsolute(explicitUserData)) throw new Error('USER_DATA_PATH_MUST_BE_ABSOLUTE')
  app.setPath('userData', explicitUserData)
} else {
  app.setPath('userData', resolveDefaultUserData(app.getPath('appData')))
}

const releaseVectorSmokeRequested = releaseVectorSmokeWasRequested(process.argv)
const releaseHomepageSmokeRequested = releaseOfficialHomepageSmokeWasRequested(process.argv)
const releaseSmokeRequested = releaseVectorSmokeRequested || releaseHomepageSmokeRequested
const releaseVectorSmokeInvocation = releaseVectorSmokeRequested
  ? claimReleaseVectorSmokeInvocation(process.argv, process.env)
  : undefined
const releaseHomepageSmokeInvocation = releaseHomepageSmokeRequested
  ? claimReleaseOfficialHomepageSmokeInvocation(process.argv, process.env)
  : undefined
const applicationInstanceAccepted = configureSingleInstanceRuntime({
  releaseSmokeRequested,
  requestLock: () => { ownsInstanceLock = app.requestSingleInstanceLock(); return ownsInstanceLock },
  quit: () => app.quit(),
  onSecondInstance: listener => { app.on('second-instance', () => listener()) },
  getWindow: () => win,
})
let releaseSmokeStage = 'not-requested'
let releaseSmokeTimeout: NodeJS.Timeout | undefined

function reportReleaseSmokeStage(stage: string): void {
  if (!releaseSmokeRequested) return
  releaseSmokeStage = stage
  process.stderr.write(`[AI Novel release smoke] stage=${stage}\n`)
}

function clearReleaseSmokeTimeout(): void {
  if (releaseSmokeTimeout === undefined) return
  clearTimeout(releaseSmokeTimeout)
  releaseSmokeTimeout = undefined
}

if (releaseSmokeRequested) {
  reportReleaseSmokeStage('bootstrap')
  const timeoutDescription = releaseVectorSmokeRequested
    ? 'Packaged vector smoke timed out after 90 seconds'
    : 'Packaged official homepage smoke timed out after 90 seconds'
  releaseSmokeTimeout = setTimeout(() => {
    console.error(`[AI Novel release smoke] ${timeoutDescription}; last stage=${releaseSmokeStage}`)
    app.exit(1)
  }, 90_000)
}

function publishUpdateState(state: UpdateState): void {
  for (const target of BrowserWindow.getAllWindows()) {
    if (target.isDestroyed() || target.webContents.isDestroyed()) continue
    target.webContents.send('update:state', state)
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: startupBlockedCode ? APP_BRAND.enName : mainT(app.getLocale(), 'app.windowTitle'),
    icon: path.join(process.env.APP_ROOT!, 'build', 'icon.png'),
    frame: Boolean(startupBlockedCode),
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  })
  if (!startupBlockedCode) installWindowCloseGuard(win)

  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(path.join(process.env.APP_ROOT!, 'build', 'icon.png'))
  }

  win.setMenuBarVisibility(false)

  win.webContents.setWindowOpenHandler(createOfficialHomepageWindowOpenHandler({
    openExternal: url => shell.openExternal(url),
    onOpenExternalError: error => {
      console.warn('[AI Novel Writer] Unable to open official homepage from a window request.', error)
    },
  }))
  win.webContents.on('will-navigate', preventRendererNavigation)

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }
}

function createReleaseHomepageSmokeWindow(): BrowserWindow {
  return new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  })
}

async function runPackagedOfficialHomepageSmoke(token: string) {
  return runReleaseOfficialHomepageSmoke(token, {
    createWindow: createReleaseHomepageSmokeWindow,
    loadProbeDocument: window => window.loadFile(path.join(RENDERER_DIST, 'release-homepage-smoke.html')),
    removeHandler: channel => ipcMain.removeHandler(channel),
    registerController: options => registerOfficialHomepageController(options),
  })
}

app.on('window-all-closed', () => {
  if (!applicationInstanceAccepted) return
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  if (!applicationInstanceAccepted || releaseSmokeRequested || !startupHasSettled) return
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

app.whenReady().then(async () => {
  if (!applicationInstanceAccepted) return
  reportReleaseSmokeStage('electron-ready')
  if (releaseSmokeRequested) {
    const requestedSmokeModeCount = Number(releaseVectorSmokeRequested)
      + Number(releaseHomepageSmokeRequested)
    const invocationCount = Number(releaseVectorSmokeInvocation !== undefined)
      + Number(releaseHomepageSmokeInvocation !== undefined)
    if (requestedSmokeModeCount !== 1 || invocationCount !== 1) {
      throw new Error('Invalid packaged smoke invocation: exactly one environment and one-time CLI token pair must match')
    }
    if (!explicitUserData || !process.env.AI_NOVEL_APP_DATA_HOME
      || !(process.env.AI_NOVEL_LEGACY_SOURCE_HOME || process.env.AI_NOVEL_VELA_HOME)) {
      throw new Error('GLOBAL_SMOKE_ISOLATION_REQUIRED')
    }
    ownsInstanceLock = app.requestSingleInstanceLock()
    if (!prepareGlobalRuntime()) throw new Error('GLOBAL_SMOKE_STARTUP_BLOCKED')
    reportReleaseSmokeStage(releaseVectorSmokeInvocation ? 'vector-invocation-valid' : 'official-homepage-invocation-valid')
    const evidence = releaseVectorSmokeInvocation
      ? await runReleaseVectorSmoke(releaseVectorSmokeInvocation.token)
      : await runPackagedOfficialHomepageSmoke(releaseHomepageSmokeInvocation!.token)
    reportReleaseSmokeStage('evidence-ready')
    process.stdout.write(`${JSON.stringify(evidence)}\n`)
    clearReleaseSmokeTimeout()
    app.exit(0)
    return
  }

  installIpcSlowCallLog(ipcMain)
  guardIpcRegistration(ipcMain, rejectUnlistedIpc(app.isPackaged))
  registerStartupController({
    ipc: { handle },
    getTrustedSender: () => win?.webContents ?? null,
    rendererUrl: VITE_DEV_SERVER_URL || pathToFileURL(path.join(RENDERER_DIST, 'index.html')).href,
    getGlobalGeneration: () => startupGeneration,
    getBlockedCode: () => startupBlockedCode,
    getMigrationNotice: () => startupMigrationNotice,
  })
  if (!prepareGlobalRuntime()) {
    startupHasSettled = true
    createWindow()
    return
  }
  applySavedNetworkProxy()
  registerIPCHandlers()
  registerMCPHandlers()
  startupHasSettled = true
  createWindow()
  const windowsUpdateEnabled = isWindowsUpdateRuntimeEnabled(app.isPackaged, VITE_DEV_SERVER_URL)
  const macUpdateReminderEnabled = isMacUpdateReminderEnabled(app.isPackaged, VITE_DEV_SERVER_URL)
  const updateRuntimeEnabled = windowsUpdateEnabled || macUpdateReminderEnabled
  const updateConfiguration = windowsUpdateEnabled && !hasWindowsUpdateConfiguration()
    ? 'missing'
    : 'available'
  startUpdateRuntime({
    updateRuntimeEnabled,
    updateConfiguration,
    currentVersion: app.getVersion(),
    updateAction: windowsUpdateEnabled ? 'download' : 'open-release',
    openRelease: () => shell.openExternal(GITHUB_LATEST_RELEASE_PAGE),
    createBackend: windowsUpdateEnabled
      ? createElectronUpdaterBackend
      : createGitHubReleaseUpdateBackend,
    createPreferences: () => new GlobalConfigUpdatePreferencesStore(),
    registerController: updateService => {
      registerUpdateController(updateService, { ipc: { handle }, publish: publishUpdateState })
    },
    reportFailure: (operation, error) => {
      console.warn(`[AI Novel Update] ${operation}失败，已降级并继续启动应用。`, error)
    },
  })
}).catch((error: unknown) => {
  clearReleaseSmokeTimeout()
  console.error('[AI Novel Writer] Electron 启动失败，现有配置已保留。')
  if (releaseSmokeRequested) {
    if (error instanceof Error && /^[A-Z_]+$/.test(error.message)) console.error(error.message)
    app.exit(1)
    return
  }
  startupBlockedCode = 'GLOBAL_DATA_BLOCKED'
  startupHasSettled = true
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

function prepareGlobalRuntime(): boolean {
  const migrated = runGlobalDataMigration({
    ...resolveGlobalDataRoots(app.getPath('userData'), () => app.getPath('appData')),
    exclusiveAccess: ownsInstanceLock,
  })
  if (migrated.state !== 'ready') {
    startupBlockedCode = blockedStartupCode(migrated)
    return false
  }
  activateGlobalData(migrated)
  ensureVelaHome()
  normalizeGlobalPrompts(path.join(VELA_HOME, 'prompts'))
  startupGeneration = migrated.globalGeneration
  startupMigrationNotice = { legacySourceIgnored: migrated.legacySourceIgnored, preservedUnknownCount: migrated.preservedUnknownCount }
  startupBlockedCode = undefined
  return true
}
