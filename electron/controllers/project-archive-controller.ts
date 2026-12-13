import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { app } from 'electron'
import { showOpenDialogInLastDirectory, showSaveDialogInLastDirectory } from '../utils/remembered-dialog'

import type {
  ExternalFileGrant,
  PortableExportPhase,
  PortableProjectOperationErrorCode,
  PortableProjectExportRequest,
  PortableProjectRestoreRequest,
} from '../../src/shared/ipc-channels'
import { CANONICAL_PROJECT_DATABASE, CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { getCurrentProjectPath, onProjectDatabaseBeforeClose } from '../database'
import {
  ExternalFileGrantService,
  externalFileGrants,
  type IssuedExternalFileGrant,
} from '../services/external-file-grant-service'
import { projectAccess } from '../services/project-access'
import { exportPortableProjectInWorker, portableExportsRunning, stopPortableExports } from '../services/portable-export-host'
import { restorePortableProject } from '../services/project-restore-service'
import { registerRecentProject } from './project-controller'
import { mainText } from '../i18n'
import { SchemaMigrationError } from '../migrations/registry'
import { handle } from '../ipc/handle'
import { registeredErrorCode } from '../../src/i18n/app-errors'

const require = createRequire(import.meta.url)

function text(zhCNText: string, enUSText: string, jaJPText: string): string {
  return mainText(app.getLocale(), zhCNText, enUSText, jaJPText)
}
const BetterSqlite = require('better-sqlite3') as typeof import('better-sqlite3')
const ARCHIVE_EXTENSION = 'ainovel'
const ARCHIVE_GRANT_TTL_MS = 10 * 60 * 1_000
const PORTABLE_ERROR_CODES = new Set<PortableProjectOperationErrorCode>([
  'PORTABLE_ARCHIVE_INVALID',
  'PORTABLE_ARCHIVE_LIMIT_EXCEEDED',
  'PORTABLE_ARCHIVE_SOURCE_CHANGED',
  'PORTABLE_ARCHIVE_SOURCE_UNSAFE',
  'PORTABLE_ARCHIVE_PUBLISH_UNSUPPORTED',
  'PORTABLE_ARCHIVE_TARGET_EXISTS',
  'PORTABLE_ARCHIVE_TARGET_UNWRITABLE',
  'PORTABLE_ASSET_MISSING',
  'PORTABLE_ASSET_UNSAFE',
  'PORTABLE_CONTEXT_INVALID',
  'PORTABLE_EXPORT_AVATAR_DAMAGED',
  'PORTABLE_EXPORT_UNRESOLVED_AVATAR_DAMAGED',
  'PORTABLE_EXPORT_INTERRUPTED',
  'PORTABLE_EXPORT_SOURCE_CHANGED',
  'PORTABLE_EXPORT_SOURCE_UNREADABLE',
  'PORTABLE_GRANT_INVALID',
  'PORTABLE_SCHEMA_UNSUPPORTED',
  'PORTABLE_TARGET_INSIDE_SOURCE',
  'PORTABLE_UNSAFE_PROJECTION',
  'PORTABLE_RESTORE_CANCELLED',
  'PORTABLE_RESTORE_INVALID',
  'PORTABLE_RESTORE_TARGET_EXISTS',
  'PORTABLE_RESTORE_UNSAFE_TARGET',
  'PORTABLE_RESTORE_ARCHIVE_MISSING',
  'PORTABLE_RESTORE_ARCHIVE_UNREADABLE',
])

const CODE_SHAPE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u
const UNWRITABLE_ERRNO = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC'])

function within(root: string, file: unknown): boolean {
  if (typeof file !== 'string') return false
  const relative = path.relative(root, file)
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

function sourceFailure(operation: 'export' | 'restore', code: unknown): string {
  if (operation === 'export') return 'PORTABLE_EXPORT_SOURCE_UNREADABLE'
  return code === 'ENOENT' ? 'PORTABLE_RESTORE_ARCHIVE_MISSING' : 'PORTABLE_RESTORE_ARCHIVE_UNREADABLE'
}

const exportFailureCode = (code: string) => code === 'MIGRATION_VERIFICATION_FAILED' ? 'PORTABLE_UNSAFE_PROJECTION' : code

function failure(operation: 'export' | 'restore', error: unknown, source?: string) {
  const raw = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  const failedPath = typeof error === 'object' && error !== null && 'path' in error ? error.path : undefined
  let message = raw
  if (!CODE_SHAPE.test(raw)) {
    console.error(`[project-archive] ${operation} failed`, error)
    message = source && within(source, failedPath) ? sourceFailure(operation, code)
      : UNWRITABLE_ERRNO.has(code as string) ? 'PORTABLE_ARCHIVE_TARGET_UNWRITABLE'
        : operation === 'export' ? 'PORTABLE_EXPORT_FAILED' : 'PORTABLE_RESTORE_FAILED'
  }
  if (operation === 'export') message = exportFailureCode(message)
  if (!registeredErrorCode(message)) {
    console.error(`[project-archive] ${operation} failed with an unregistered code`, error)
    message = 'PROJECT_OPERATION_FAILED'
  }
  const candidate = message === raw ? code ?? raw : message
  const errorCode = PORTABLE_ERROR_CODES.has(candidate as PortableProjectOperationErrorCode)
    ? candidate as PortableProjectOperationErrorCode
    : undefined
  return {
    success: false as const,
    error: message,
    failure: { code: message },
    ...(errorCode ? { errorCode } : {}),
    ...(error instanceof SchemaMigrationError && error.damagedReviewCycle ? { damagedReviewCycle: error.damagedReviewCycle } : {}),
  }
}

function readRestoredProjectName(projectRoot: string): string {
  const database = new BetterSqlite(
    path.join(projectRoot, CANONICAL_PROJECT_DIRECTORY, CANONICAL_PROJECT_DATABASE),
    { readonly: true, fileMustExist: true },
  )
  try {
    const row = database.prepare("SELECT project_name FROM project_core WHERE id = 'main'").get() as {
      project_name?: unknown
    } | undefined
    const name = typeof row?.project_name === 'string' ? row.project_name.trim() : ''
    if (!name) throw new Error('RESTORED_PROJECT_NAME_INVALID')
    return name
  } finally {
    database.close()
  }
}

function safeSuggestedName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const safe = Array.from(value.trim(), character => (
    character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? '-' : character
  )).join('')
    .replace(/[. ]+$/g, '')
    .slice(0, 80)
  return safe || fallback
}

function availableRestoreTarget(parent: string, suggestedName: string): string {
  const base = path.join(parent, safeSuggestedName(suggestedName, 'restored-project'))
  if (!fs.existsSync(base)) return base
  for (let suffix = 2; suffix <= 999; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!fs.existsSync(candidate)) return candidate
  }
  throw new Error('PORTABLE_RESTORE_TARGET_EXISTS')
}

interface ArchiveGrantEvent {
  sender: {
    id: number
    once: (event: 'destroyed', listener: () => void) => unknown
    send: (channel: 'portable-export:progress', payload: { exportId?: string; phase: PortableExportPhase; round: number }) => void
    isDestroyed: () => boolean
  }
}

function issueSelectedGrant(
  grants: ExternalFileGrantService,
  event: ArchiveGrantEvent,
  issued: IssuedExternalFileGrant,
  selectedPath: string,
): ExternalFileGrant {
  event.sender.once('destroyed', () => grants.revoke(issued.grantId))
  return { grantId: issued.grantId, displayName: path.basename(selectedPath) }
}

function resolveGrantedPath(
  grants: ExternalFileGrantService,
  event: ArchiveGrantEvent,
  grantId: unknown,
  operation: 'read' | 'create',
): string {
  try {
    if (typeof grantId !== 'string' || grantId === '') throw new Error('grant missing')
    return grants.resolveExactPath({ grantId, webContentsId: event.sender.id, operation })
  } catch {
    throw Object.assign(new Error('PORTABLE_GRANT_INVALID'), { code: 'PORTABLE_GRANT_INVALID' })
  }
}

export function registerProjectArchiveController(
  grants: ExternalFileGrantService = externalFileGrants,
): void {
  onProjectDatabaseBeforeClose(({ projectPath }) => { void stopPortableExports(projectPath) })
  app.on('will-quit', event => {
    if (portableExportsRunning() === 0) return
    event.preventDefault()
    void stopPortableExports().finally(() => app.quit())
  })
  handle('dialog:select-project-archive-export', async (event: ArchiveGrantEvent, suggestedName: string) => {
    const result = await showSaveDialogInLastDirectory('project-archive', {
      title: text('导出项目存档', 'Export project archive', 'プロジェクトのアーカイブをエクスポート'),
      defaultPath: `${safeSuggestedName(suggestedName, 'project-backup')}.${ARCHIVE_EXTENSION}`,
      filters: [{ name: 'AI Novel Archive', extensions: [ARCHIVE_EXTENSION] }],
      properties: ['createDirectory'],
    })
    if (result.canceled || !result.filePath) return null
    if (fs.existsSync(result.filePath)) {
      throw new Error('PROJECT_ARCHIVE_TARGET_EXISTS')
    }
    const issued = grants.issueNewChild({
      webContentsId: event.sender.id,
      filePath: result.filePath,
      operations: ['create'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, result.filePath)
  })

  handle('dialog:select-project-archive', async (event: ArchiveGrantEvent) => {
    const result = await showOpenDialogInLastDirectory('project-archive', {
      title: text('选择项目存档', 'Choose a project archive', 'プロジェクトのアーカイブを選択'),
      filters: [{ name: 'AI Novel Archive', extensions: [ARCHIVE_EXTENSION] }],
      properties: ['openFile'],
    })
    const archivePath = result.canceled ? undefined : result.filePaths[0]
    if (!archivePath) return null
    const issued = grants.issueFile({
      webContentsId: event.sender.id,
      filePath: archivePath,
      operations: ['read'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, archivePath)
  })

  handle('dialog:select-project-restore-target', async (event: ArchiveGrantEvent, suggestedName: string) => {
    const result = await showOpenDialogInLastDirectory('project-restore-target', { title: text('选择恢复副本所在文件夹', 'Choose the folder for the restored copy', '復元したコピーの保存先フォルダーを選択'), properties: ['openDirectory', 'createDirectory'] })
    const parent = result.canceled ? undefined : result.filePaths[0]
    if (!parent) return null
    const targetPath = availableRestoreTarget(parent, suggestedName)
    const issued = grants.issueNewChild({
      webContentsId: event.sender.id,
      filePath: targetPath,
      operations: ['create'],
      ttlMs: ARCHIVE_GRANT_TTL_MS,
      maxUses: 1,
    })
    return issueSelectedGrant(grants, event, issued, targetPath)
  })

  handle('project:archive-export', async (event: ArchiveGrantEvent, request: PortableProjectExportRequest) => {
    let sourceRoot: string | undefined
    try {
      const active = projectAccess.assertCurrentProjectContext(
        request.projectSession,
        getCurrentProjectPath(),
      )
      sourceRoot = active.rootPath
      const targetArchivePath = resolveGrantedPath(grants, event, request.targetArchiveGrantId, 'create')
      const receipt = await exportPortableProjectInWorker({
        sourceProjectRoot: active.rootPath,
        projectSession: request.projectSession,
        targetArchivePath,
        attemptParentPath: path.dirname(path.resolve(targetArchivePath)),
        onProgress(phase, round) {
          if (!event.sender.isDestroyed()) event.sender.send('portable-export:progress', { exportId: request.exportId, phase, round })
        },
        assertCurrentContext(context, sourceProjectRoot) {
          const current = projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
          return projectAccess.sameCanonicalProjectRoot(current.rootPath, sourceProjectRoot)
        },
      })
      return { success: true as const, receipt }
    } catch (error) {
      return failure('export', error, sourceRoot)
    }
  })

  handle('project:archive-restore', async (event: ArchiveGrantEvent, request: PortableProjectRestoreRequest) => {
    let archivePath: string | undefined
    try {
      archivePath = resolveGrantedPath(grants, event, request.archiveGrantId, 'read')
      const targetProjectRoot = resolveGrantedPath(grants, event, request.targetGrantId, 'create')
      const receipt = await restorePortableProject({ archivePath, targetProjectRoot })
      try {
        registerRecentProject({
          name: readRestoredProjectName(receipt.targetProjectRoot),
          path: receipt.targetProjectRoot,
          projectId: receipt.targetProjectId,
          updatedAt: new Date().toISOString(),
        })
        return { success: true as const, receipt, recentProjectUpdated: true }
      } catch {
        return {
          success: true as const,
          receipt,
          recentProjectUpdated: false,
          warning: 'PROJECT_RECENT_LIST_UPDATE_FAILED',
        }
      }
    } catch (error) {
      return failure('restore', error, archivePath)
    }
  })
}
