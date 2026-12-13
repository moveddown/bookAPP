import path from 'node:path'
import { wireNote } from '../../src/i18n/app-errors'
import { failureCode, type FailureCode, type WireFailure } from '../../src/shared/failure'
import { FileNode, type FileWriteCommitState, type ProjectSessionContext } from '../../src/shared/ipc-channels'
import { isProjectSessionContext } from '../../src/shared/project-session-context'
import { CANONICAL_PROJECT_DIRECTORY } from '../../src/shared/project-format'
import { getCurrentProjectPath } from '../database'
import { handle } from '../ipc/handle'
import { projectAccess } from '../services/project-access'
import { retireProjectLegacyPrompt } from '../services/prompt-file-normalization'
import { parsePromptKey } from '../../src/shared/prompt-key'
import {
  assertProjectFilePath,
  assertRequiredExpectedProjectPath,
} from '../utils/project-context'
import {
  createSecureFileCapability,
  atomicWriteFailureCommitState,
  windowsSafeFileSystem,
  type SecureFileCapability,
  type WindowsSafeFileSystem,
} from '../security/windows-safe-file-system'
import { childFileCapability } from '../security/file-capability'

function assertProjectFileOperation(
  context: ProjectSessionContext,
  filePath: string,
  expectedProjectPath: string,
  mode: 'existing' | 'writable',
): SecureFileCapability {
  const active = projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
  assertRequiredExpectedProjectPath(active.rootPath, expectedProjectPath)
  assertProjectFilePath(filePath, active.rootPath, mode)
  return createSecureFileCapability(active.rootPath, filePath)
}

const fileMutexMap = new Map<string, Promise<void>>()

type ProjectFilesystemHandler<Args extends unknown[] = unknown[]> = (
  event: unknown,
  context: ProjectSessionContext,
  ...args: Args
) => unknown

type FailureKey = Parameters<typeof wireNote>[0]

const failed = (code: FailureCode, key: FailureKey): WireFailure => ({ code, note: wireNote(key) })

function isMissingFileError(error: unknown): boolean {
  const code = typeof error === 'object'
    && error !== null
    && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined
  const message = error instanceof Error ? error.message : ''
  return code === 'ENOENT'
    || code === 'SECURE_FS_NOT_FOUND'
    || message === 'SECURE_FS_NOT_FOUND'
}

const ACCESS_CODES: ReadonlySet<FailureCode> = new Set([
  'PROJECT_SESSION_STALE',
  'PROJECT_SESSION_ROOT_MISMATCH',
  'PROJECT_SESSION_DATABASE_MISMATCH',
  'PROJECT_SESSION_REQUIRED',
  'PROJECT_CONTEXT_REQUIRED',
  'PROJECT_FILE_OUTSIDE_PROJECT',
  'PROJECT_CONTEXT_CHANGED',
])

function accessFailure(error: unknown): WireFailure | undefined {
  const code = error instanceof Error ? failureCode(error.message) : undefined
  return code && ACCESS_CODES.has(code) ? { code } : undefined
}

function projectFilesystemFailure(
  channel: string,
  error: unknown,
  commitState: FileWriteCommitState = 'not_committed',
): unknown {
  const access = accessFailure(error)
  if (channel === 'fs:read-file') {
    return {
      success: false,
      content: '',
      failure: access ?? (isMissingFileError(error)
        ? failed('PROJECT_FILE_NOT_FOUND', 'error.projectFileMissing')
        : failed('PROJECT_FILE_READ_FAILED', 'error.projectFileReadFailed')),
    }
  }
  if (channel === 'fs:read-json') {
    return { success: false, data: null, failure: access ?? failed('PROJECT_DATA_READ_FAILED', 'error.projectDataReadFailed') }
  }
  if (
    channel === 'fs:write-file'
    || channel === 'fs:mkdir'
    || channel === 'fs:retire-legacy-prompt'
    || channel === 'fs:write-json'
  ) return {
    success: false,
    ...(channel === 'fs:write-file' ? { commitState } : {}),
    failure: access ?? failed('PROJECT_FILE_WRITE_FAILED', 'error.projectFileWriteFailed'),
  }
  throw error
}

function registerFilesystemHandler<Args extends unknown[]>(
  channel: string,
  handler: ProjectFilesystemHandler<Args>,
): void {
  handle(channel, async (event, ...args: unknown[]) => {
    const candidate = args.at(-1)
    const context = isProjectSessionContext(candidate) ? candidate : undefined
    if (context) args.pop()
    try {
      projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
      if (!context) {
        throw new Error('PROJECT_SESSION_REQUIRED')
      }
      return await handler(event, context, ...(args as Args))
    } catch (error) {
      return projectFilesystemFailure(channel, error)
    }
  })
}

async function withFileMutex<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const normalPath = path.resolve(filePath)
  const previousTask = fileMutexMap.get(normalPath) || Promise.resolve()
  
  const currentTask = (async () => {
    try {
      await previousTask
    } catch { /* 前置任务错误不影响后续任务启动 */ }
    return task()
  })()

  const stored = currentTask.then(() => {}).catch(() => {})
  fileMutexMap.set(normalPath, stored)
  
  try {
    return await currentTask
  } finally {
    if (fileMutexMap.get(normalPath) === stored) {
      fileMutexMap.delete(normalPath)
    }
  }
}

function parentCapability(capability: SecureFileCapability): SecureFileCapability {
  const parent = path.win32.dirname(capability.relativePath)
  return {
    rootPath: capability.rootPath,
    relativePath: parent === '.' ? '' : parent,
    rootIdentity: capability.rootIdentity,
  }
}

function capabilityDisplayPath(capability: SecureFileCapability): string {
  return capability.relativePath
    ? path.join(capability.rootPath, ...capability.relativePath.split('\\'))
    : capability.rootPath
}

async function readDirRecursive(
  fileSystem: WindowsSafeFileSystem,
  directory: SecureFileCapability,
): Promise<FileNode[]> {
  const entries = await fileSystem.listDirectory(directory)
  const visibleEntries = entries
    .filter(entry => !entry.name.startsWith('.'))
    .sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })
  return Promise.all(visibleEntries.map(async (entry) => {
    const child = childFileCapability(directory, entry.name)
    if (entry.isDirectory) {
      return {
        name: entry.name,
        path: capabilityDisplayPath(child),
        isDir: true,
        children: await readDirRecursive(fileSystem, child),
      }
    }
    return { name: entry.name, path: capabilityDisplayPath(child), isDir: false }
  }))
}

export function registerFSController(
  fileSystem: WindowsSafeFileSystem = windowsSafeFileSystem,
) {
  const project = { handle: registerFilesystemHandler }
  project.handle('fs:read-file', async (
    _event,
    context: ProjectSessionContext,
    filePath: string,
    expectedProjectPath: string,
  ) => {
    try {
        assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
        return await withFileMutex(filePath, async () => {
          const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          const content = await fileSystem.readText(target)
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          return { success: true, content }
        })
    } catch (error) {
      return projectFilesystemFailure('fs:read-file', error)
    }
  })

  project.handle('fs:write-file', async (
    _event,
    context: ProjectSessionContext,
    filePath: string,
    content: string,
    expectedProjectPath: string,
  ) => {
    const outcome = { commitState: 'not_committed' as FileWriteCommitState }
    try {
        assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
        return await withFileMutex(filePath, async () => {
          const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          await fileSystem.mkdir(parentCapability(target))
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          await fileSystem.writeTextAtomically(target, content, () => {
            assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          })
          outcome.commitState = 'committed'
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          return { success: true, commitState: outcome.commitState }
        })
    } catch (error) {
      if (outcome.commitState !== 'committed') {
        outcome.commitState = atomicWriteFailureCommitState(error) ?? 'not_committed'
      }
      return projectFilesystemFailure('fs:write-file', error, outcome.commitState)
    }
  })

  project.handle('fs:list-dir', async (
    _event,
    context: ProjectSessionContext,
    dirPath: string,
    expectedProjectPath: string,
  ): Promise<FileNode[]> => {
    try {
      const directory = assertProjectFileOperation(context, dirPath, expectedProjectPath, 'existing')
      const tree = await readDirRecursive(fileSystem, directory)
      assertProjectFileOperation(context, dirPath, expectedProjectPath, 'existing')
      return tree
    } catch (error) {
      if (isMissingFileError(error)) throw new Error('PROJECT_FILE_NOT_FOUND')
      throw error
    }
  })

  project.handle('fs:mkdir', async (
    _event,
    context: ProjectSessionContext,
    dirPath: string,
    expectedProjectPath: string,
  ) => {
    try {
      assertProjectFileOperation(context, dirPath, expectedProjectPath, 'writable')
      return await withFileMutex(dirPath, async () => {
        const directory = assertProjectFileOperation(context, dirPath, expectedProjectPath, 'writable')
        await fileSystem.mkdir(directory)
        assertProjectFileOperation(context, dirPath, expectedProjectPath, 'existing')
        return { success: true }
      })
    } catch {
      return { success: false, failure: failed('PROJECT_DIRECTORY_CREATE_FAILED', 'error.projectDirectoryCreateFailed') }
    }
  })

  project.handle('fs:retire-legacy-prompt', async (
    _event,
    context: ProjectSessionContext,
    key: unknown,
    expectedProjectPath: string,
  ) => {
    const promptKey = parsePromptKey(key)
    if (!promptKey) throw new Error('PROJECT_FILE_OUTSIDE_PROJECT')
    const name = `${promptKey}.json`
    const filePath = path.join(context.projectPath, CANONICAL_PROJECT_DIRECTORY, 'prompts', name)
    assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
    return withFileMutex(filePath, async () => {
      const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
      const content = await fileSystem.readText(target).catch((error: unknown) => {
        if (isMissingFileError(error)) return ''
        throw error
      })
      if (content.trim()) {
        await retireProjectLegacyPrompt(target.rootPath, name, fileSystem, () => {
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
        })
      }
      assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
      return { success: true }
    })
  })

  project.handle('fs:check-exists', async (
    _event,
    context: ProjectSessionContext,
    filePath: string,
    expectedProjectPath: string,
  ) => {
    try {
      const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
      const exists = await fileSystem.exists(target)
      assertProjectFileOperation(context, filePath, expectedProjectPath, exists ? 'existing' : 'writable')
      return exists
    } catch (error) {
      if (accessFailure(error)) throw error
      if (isMissingFileError(error)) return false
      throw new Error('PROJECT_FILE_READ_FAILED')
    }
  })

  project.handle('fs:read-json', async (
    _event,
    context: ProjectSessionContext,
    filePath: string,
    expectedProjectPath: string,
  ) => {
    try {
        assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
        return await withFileMutex(filePath, async () => {
          const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          const content = await fileSystem.readText(target)
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          return { success: true, data: JSON.parse(content) }
        })
    } catch {
      return { success: false, data: null, failure: failed('PROJECT_DATA_READ_FAILED', 'error.projectDataReadFailed') }
    }
  })

  project.handle('fs:write-json', async (
    _event,
    context: ProjectSessionContext,
    filePath: string,
    data: unknown,
    expectedProjectPath: string,
  ) => {
    try {
        assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
        return await withFileMutex(filePath, async () => {
          const target = assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          await fileSystem.mkdir(parentCapability(target))
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          await fileSystem.writeTextAtomically(target, JSON.stringify(data, null, 2), () => {
            assertProjectFileOperation(context, filePath, expectedProjectPath, 'writable')
          })
          assertProjectFileOperation(context, filePath, expectedProjectPath, 'existing')
          return { success: true }
        })
    } catch {
      return { success: false, failure: failed('PROJECT_DATA_WRITE_FAILED', 'error.projectDataWriteFailed') }
    }
  })

}
