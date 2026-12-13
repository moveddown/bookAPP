import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { GlobalConfig } from '../../src/shared/ipc-channels'
import { GLOBAL_CONFIG_PATH, VELA_HOME, assertGlobalDataReady, assertGlobalPathAccess } from '../services/app-data-locator'
import { retryWhileWindowsFileBusy } from './windows-file-busy-retry'
export { VELA_HOME, GLOBAL_CONFIG_PATH, MODELS_CONFIG_PATH, RECENT_PROJECTS_PATH } from '../services/app-data-locator'

export function ensureVelaHome() {
  assertGlobalDataReady()
  const dirs = [
    VELA_HOME,
    path.join(VELA_HOME, 'prompts'),
    path.join(VELA_HOME, 'logs'),
  ]
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    }
  }
}

export type JsonFileReadResult<T> =
  | { status: 'missing' }
  | { status: 'ok'; value: T }
  | { status: 'error'; error: unknown }

export function tryReadJsonFile<T>(filePath: string): JsonFileReadResult<T> {
  assertGlobalPathAccess(filePath)
  if (!fs.existsSync(filePath)) return { status: 'missing' }
  try {
    return { status: 'ok', value: JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T }
  } catch (error) {
    return { status: 'error', error }
  }
}

export function readJsonFile<T>(filePath: string, fallback: T): T {
  const result = tryReadJsonFile<T>(filePath)
  if (result.status === 'ok') return result.value
  if (result.status === 'error') {
    console.warn('[App Data] 配置不可安全读取，已保留原文件。')
  }
  return fallback
}

export function writeJsonFile(filePath: string, data: unknown) {
  assertGlobalPathAccess(filePath)
  const directory = path.dirname(filePath)
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  )
  let temporaryFile: number | undefined

  fs.mkdirSync(directory, { recursive: true })

  try {
    temporaryFile = fs.openSync(temporaryPath, 'wx', 0o600)
    fs.writeFileSync(temporaryFile, JSON.stringify(data, null, 2), 'utf-8')
    fs.fsyncSync(temporaryFile)
    fs.closeSync(temporaryFile)
    temporaryFile = undefined

    retryWhileWindowsFileBusy(() => fs.renameSync(temporaryPath, filePath))
  } finally {
    const descriptor = temporaryFile
    if (descriptor !== undefined) {
      ignoreFailureSync(`Failed to close temporary config file ${temporaryPath}`, () => fs.closeSync(descriptor))
    }
    try {
      fs.unlinkSync(temporaryPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        console.warn(`[AI Novel] 清理配置临时文件 ${temporaryPath} 失败:`, error)
      }
    }
  }
}


export const DEFAULT_GLOBAL_CONFIG: GlobalConfig = {
  theme: 'dark',
  defaultModelId: null,
  autoOpenNextChapterAfterFinalize: false,
  editorFontSize: 16,
  editorFontFamily: 'Noto Serif SC',
  autoSaveInterval: 30,
  proxy: {
    enabled: false,
    type: 'http',
    host: '',
    port: 7890,
  },
}

export function isGlobalConfigRecord(value: unknown): value is GlobalConfig {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function updateGlobalConfig(update: (config: GlobalConfig) => GlobalConfig): boolean {
  const current = tryReadJsonFile<unknown>(GLOBAL_CONFIG_PATH)
  if (current.status === 'missing') {
    writeJsonFile(GLOBAL_CONFIG_PATH, update({ ...DEFAULT_GLOBAL_CONFIG }))
    return true
  }
  if (current.status === 'error' || !isGlobalConfigRecord(current.value)) {
    console.error('[App Data] 全局配置无法解析，已拒绝覆盖:', current.status === 'error' ? current.error : 'root is not an object')
    return false
  }
  writeJsonFile(GLOBAL_CONFIG_PATH, update(current.value))
  return true
}
