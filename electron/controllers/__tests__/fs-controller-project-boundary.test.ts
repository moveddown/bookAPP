import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecureFileCapability, WindowsSafeFileSystem } from '../../security/windows-safe-file-system'

type IpcHandler = (...args: unknown[]) => Promise<unknown>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  currentProjectPath: '',
  activeLeaseId: 'lease-A',
  assertCurrentProjectContext: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      mocks.handlers.set(channel, handler)
    }),
  },
}))

vi.mock('../../database', () => ({
  getCurrentProjectPath: () => mocks.currentProjectPath,
}))

vi.mock('../../services/project-access', () => ({
  projectAccess: {
    assertCurrentProjectContext: mocks.assertCurrentProjectContext,
  },
}))

import { registerFSController } from '../fs-controller'
import { nodeTestSecureFileSystem } from '../../../test/helpers/node-test-secure-file-system'
import { withShownError } from '../../../test/helpers/shown-ipc-failure'
import { failureText, wireFailure } from '../../../src/i18n/app-errors'
import { shown } from '../../../src/i18n/__tests__/shown-locale'
import type { FailureCode } from '../../../src/shared/failure'
import { SUPPORTED_LOCALES } from '../../../src/i18n/types'

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-fs-controller-'))
const projectAPath = path.join(temporaryRoot, 'A')
const projectBPath = path.join(temporaryRoot, 'B')
fs.mkdirSync(projectAPath)
fs.mkdirSync(projectBPath)

function capabilityPath(capability: SecureFileCapability): string {
  return capability.relativePath
    ? path.join(capability.rootPath, ...capability.relativePath.split('\\'))
    : capability.rootPath
}

const testFileSystem: WindowsSafeFileSystem = {
  renameWithoutReplacing: nodeTestSecureFileSystem.renameWithoutReplacing,
  async readBytes(capability) {
    return fsPromises.readFile(capabilityPath(capability))
  },
  async readText(capability) {
    return fsPromises.readFile(capabilityPath(capability), 'utf8')
  },
  async writeTextAtomically(capability, content, beforeReplace) {
    const target = capabilityPath(capability)
    const temporary = `${target}.test-tmp`
    try {
      await fsPromises.writeFile(temporary, content, 'utf8')
      await beforeReplace?.()
      fs.renameSync(temporary, target)
    } finally {
      await fsPromises.unlink(temporary).catch(() => undefined)
    }
  },
  async mkdir(capability) {
    fs.mkdirSync(capabilityPath(capability), { recursive: true })
  },
  async exists(capability) {
    return fs.existsSync(capabilityPath(capability))
  },
  async listDirectory(capability) {
    return fs.readdirSync(capabilityPath(capability), { withFileTypes: true }).map(entry => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
    }))
  },
}

function rawHandler(channel: string): IpcHandler {
  const registered = mocks.handlers.get(channel)
  if (!registered) throw new Error(`Missing IPC handler: ${channel}`)
  return async (...args) => withShownError(await registered(...args))
}

function handler(channel: string): IpcHandler {
  return handlerWithLease(channel, 'lease-A')
}

function handlerWithLease(channel: string, leaseId: string): IpcHandler {
  const registered = rawHandler(channel)
  return async (event, ...args) => registered(event, ...args, {
    projectId: 'project-A',
    leaseId,
    projectPath: mocks.currentProjectPath,
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function expectLocalizedSecurityFailure(
  result: unknown,
  code: FailureCode,
): void {
  expect(result).toMatchObject({ success: false })
  expect(result).toHaveProperty('error', failureText(shown('zh-CN'), { code }))
}

beforeAll(() => {
  registerFSController(testFileSystem)
})

beforeEach(() => {
  mocks.currentProjectPath = projectAPath
  mocks.activeLeaseId = 'lease-A'
  vi.restoreAllMocks()
  vi.clearAllMocks()
  mocks.assertCurrentProjectContext.mockImplementation((context: { projectPath?: string; leaseId?: string } | undefined, currentProjectPath: string) => {
    if (!context?.projectPath) throw new Error('PROJECT_SESSION_REQUIRED')
    if (context.projectPath !== currentProjectPath) {
      throw new Error('PROJECT_SESSION_DATABASE_MISMATCH')
    }
    if (context.leaseId !== mocks.activeLeaseId) {
      throw new Error('PROJECT_SESSION_STALE')
    }
    return { rootPath: currentProjectPath }
  })
})

afterAll(() => {
  fs.rmSync(temporaryRoot, { recursive: true, force: true })
})

describe('project-scoped filesystem boundary', () => {
  it.each([
    'PROJECT_SESSION_STALE', 'PROJECT_SESSION_ROOT_MISMATCH', 'PROJECT_SESSION_DATABASE_MISMATCH',
    'PROJECT_SESSION_REQUIRED', 'PROJECT_CONTEXT_REQUIRED', 'PROJECT_FILE_OUTSIDE_PROJECT', 'PROJECT_CONTEXT_CHANGED',
  ] as const)('%s 在 fs 通道的三语提示与按码查询一致', async code => {
    mocks.assertCurrentProjectContext.mockImplementationOnce(() => { throw new Error(code) })
    const result = await mocks.handlers.get('fs:read-file')!({}, path.join(projectAPath, 'chapter.md'), projectAPath)
    expect(result).toMatchObject({ success: false, failure: { code } })
    const failure = wireFailure((result as { failure: unknown }).failure)
    for (const locale of SUPPORTED_LOCALES) {
      expect(failureText(shown(locale), failure)).toBe(failureText(shown(locale), { code }))
    }
  })

  it('retires a nonblank legacy prompt and succeeds when it is already absent', async () => {
    const directory = path.join(projectAPath, '.ai-novel', 'prompts')
    const source = path.join(directory, 'draft.json')
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(source, '作者原文')
    const retire = handler('fs:retire-legacy-prompt')
    expect(await retire({}, 'draft', projectAPath)).toMatchObject({ success: true })
    expect(fs.existsSync(source)).toBe(false)
    expect(fs.readFileSync(path.join(directory, '.legacy', 'draft.json.bak'), 'utf8')).toBe('作者原文')
    expect(await retire({}, 'draft', projectAPath)).toMatchObject({ success: true })
  })

  it('does not retire a legacy prompt after the project is reopened mid-request', async () => {
    const directory = path.join(projectAPath, '.ai-novel', 'prompts')
    const source = path.join(directory, 'draft.json')
    fs.mkdirSync(directory, { recursive: true })
    fs.writeFileSync(source, '作者原文')
    vi.spyOn(testFileSystem, 'mkdir').mockImplementationOnce(async (capability) => {
      fs.mkdirSync(capabilityPath(capability), { recursive: true })
      mocks.activeLeaseId = 'lease-B'
    })
    expectLocalizedSecurityFailure(await handler('fs:retire-legacy-prompt')({}, 'draft', projectAPath), 'PROJECT_SESSION_STALE')
    expect(fs.readFileSync(source, 'utf8')).toBe('作者原文')
  })

  it('rejects a prompt key that would reach a file outside the prompts directory', async () => {
    const manifest = path.join(projectAPath, '.ai-novel', 'project.json')
    fs.mkdirSync(path.join(projectAPath, '.ai-novel', 'prompts'), { recursive: true })
    fs.writeFileSync(manifest, '{"name":"作品"}')
    expect(await handler('fs:retire-legacy-prompt')({}, '../project', projectAPath)).toMatchObject({ success: false })
    expect(fs.readFileSync(manifest, 'utf8')).toBe('{"name":"作品"}')
  })

  it('does not register legacy raw external filesystem channels', () => {
    expect(mocks.handlers.has('fs:external-read-file')).toBe(false)
    expect(mocks.handlers.has('fs:external-write-file')).toBe(false)
    expect(mocks.handlers.has('fs:external-list-dir')).toBe(false)
    expect(mocks.handlers.has('fs:external-mkdir')).toBe(false)
    expect(mocks.handlers.has('fs:external-check-exists')).toBe(false)
  })

  it('fs:check-exists 读不了目录时报读取失败，不塌成通用错误（#964）', async () => {
    vi.spyOn(testFileSystem, 'exists').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
    await expect(handler('fs:check-exists')({}, path.join(projectAPath, '.ai-novel', 'skills'), projectAPath))
      .rejects.toThrow('PROJECT_FILE_READ_FAILED')
  })

  it('fs:check-exists 会话过期时仍报会话过期', async () => {
    mocks.activeLeaseId = 'lease-B'
    await expect(handler('fs:check-exists')({}, path.join(projectAPath, '.ai-novel', 'skills'), projectAPath))
      .rejects.toThrow('PROJECT_SESSION_STALE')
  })

  it('rejects project file access when the renderer omits project identity', async () => {
    const result = await rawHandler('fs:read-file')(
      {},
      path.join(projectAPath, 'chapter.md'),
    )

    expectLocalizedSecurityFailure(result, 'PROJECT_SESSION_REQUIRED')
  })

  it('rejects a matching filesystem path when its project session is omitted', async () => {
    const result = await rawHandler('fs:mkdir')(
      {},
      path.join(projectAPath, 'without-session'),
      projectAPath,
    )

    expectLocalizedSecurityFailure(result, 'PROJECT_SESSION_REQUIRED')
  })

  it('rejects traversal and unrelated absolute paths before read or write', async () => {
    const traversalResult = await handler('fs:read-file')(
      {},
      path.join(projectAPath, '..', 'B', 'secret.md'),
      projectAPath,
    )
    expectLocalizedSecurityFailure(traversalResult, 'PROJECT_FILE_OUTSIDE_PROJECT')

    const unrelatedWriteResult = await handler('fs:write-file')(
      {},
      path.join(projectBPath, 'secret.md'),
      'content',
      projectAPath,
    )
    expectLocalizedSecurityFailure(unrelatedWriteResult, 'PROJECT_FILE_OUTSIDE_PROJECT')
  })

  it('rejects a project identity that no longer matches the active database', async () => {
    mocks.currentProjectPath = projectBPath

    const result = await handler('fs:read-file')(
      {},
      path.join(projectAPath, 'chapter.md'),
      projectAPath,
    )
    expectLocalizedSecurityFailure(result, 'PROJECT_CONTEXT_CHANGED')
  })

  it('propagates directory enumeration failures instead of returning an empty tree', async () => {
    await expect(handler('fs:list-dir')(
      {},
      path.join(projectAPath, 'missing'),
      projectAPath,
    )).rejects.toThrow()
  })

  it('returns actionable guidance for a missing project file without creating it or exposing its path', async () => {
    const missingPath = path.join(projectAPath, '02_architecture', '世界观.md')

    const result = await handler('fs:read-file')(
      {},
      missingPath,
      projectAPath,
    )

    expect(result).toMatchObject({ success: false, content: '' })
    const error = (result as { error?: string }).error ?? ''
    expect(error).toContain('read_architecture')
    expect(error).toMatch(/项目文件不存在|does not exist/)
    expect(error).not.toContain(missingPath)
    expect(fs.existsSync(missingPath)).toBe(false)
  })

  it('rejects a delayed same-path read when the project is reopened with a new lease', async () => {
    const target = path.join(projectAPath, 'chapter.md')
    fs.writeFileSync(target, 'old content', 'utf8')
    const pendingRead = deferred<string>()
    const readSpy = vi.spyOn(fsPromises, 'readFile').mockImplementationOnce(async () => pendingRead.promise)

    const resultPromise = handlerWithLease('fs:read-file', 'lease-A')(
      {},
      target,
      projectAPath,
    )

    await vi.waitFor(() => expect(readSpy).toHaveBeenCalledOnce())
    mocks.activeLeaseId = 'lease-B'
    pendingRead.resolve('stale content')

    expectLocalizedSecurityFailure(await resultPromise, 'PROJECT_SESSION_STALE')
  })

  it('rejects a delayed same-path write before it can replace the target after reopen', async () => {
    const target = path.join(projectAPath, 'chapter.md')
    fs.writeFileSync(target, 'original', 'utf8')
    const pendingWrite = deferred<void>()
    const mkdirSpy = vi.spyOn(fs, 'mkdirSync')
    const writeSpy = vi.spyOn(fsPromises, 'writeFile').mockImplementationOnce(async () => pendingWrite.promise)
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => undefined)

    const resultPromise = handlerWithLease('fs:write-file', 'lease-A')(
      {},
      target,
      'stale write',
      projectAPath,
    )

    await vi.waitFor(() => expect(writeSpy).toHaveBeenCalledOnce())
    mocks.activeLeaseId = 'lease-B'
    pendingWrite.resolve()

    expectLocalizedSecurityFailure(await resultPromise, 'PROJECT_SESSION_STALE')
    await expect(resultPromise).resolves.toMatchObject({ commitState: 'not_committed' })
    expect(mkdirSpy).toHaveBeenCalledOnce()
    expect(renameSpy).not.toHaveBeenCalled()
    expect(fs.readFileSync(target, 'utf8')).toBe('original')
  })

  it('reports committed when the file was replaced before the old project lease became stale', async () => {
    const target = path.join(projectAPath, 'chapter.md')
    fs.writeFileSync(target, 'original', 'utf8')
    const writeSpy = vi.spyOn(testFileSystem, 'writeTextAtomically').mockImplementationOnce(async (capability, content, beforeReplace) => {
      await beforeReplace?.()
      fs.writeFileSync(capabilityPath(capability), content, 'utf8')
      mocks.activeLeaseId = 'lease-B'
    })

    const result = await handlerWithLease('fs:write-file', 'lease-A')(
      {},
      target,
      'committed content',
      projectAPath,
    )

    expect(result).toMatchObject({ success: false, commitState: 'committed' })
    expect(writeSpy).toHaveBeenCalledOnce()
    expect(fs.readFileSync(target, 'utf8')).toBe('committed content')
  })

  it('reports unknown when the atomic helper loses its receipt after the commit command', async () => {
    const target = path.join(projectAPath, 'chapter.md')
    fs.writeFileSync(target, 'original', 'utf8')
    vi.spyOn(testFileSystem, 'writeTextAtomically').mockRejectedValueOnce(Object.assign(
      new Error('SECURE_FS_HELPER_TIMEOUT'),
      { commitState: 'unknown' as const },
    ))

    const result = await handler('fs:write-file')(
      {},
      target,
      'possibly committed content',
      projectAPath,
    )

    expect(result).toMatchObject({ success: false, commitState: 'unknown' })
  })
})

const globalEnvironmentKeys = ['AI_NOVEL_APP_DATA_HOME', 'AI_NOVEL_LEGACY_SOURCE_HOME', 'AI_NOVEL_VELA_HOME'] as const
let globalFixtureRoot = ''
const previousGlobalEnvironment = new Map<string, string | undefined>()
beforeAll(async () => {
  for (const key of globalEnvironmentKeys) previousGlobalEnvironment.set(key, process.env[key])
  const cache = path.resolve('.runtime/.cache')
  fs.mkdirSync(cache, { recursive: true })
  globalFixtureRoot = fs.mkdtempSync(path.join(cache, 'controller-global-fs-controller-project-boundary-'))
  process.env.AI_NOVEL_LEGACY_SOURCE_HOME = path.join(globalFixtureRoot, 'legacy')
  await (await import('../../services/__tests__/global-data-fixture')).prepareGlobalDataFixture(globalFixtureRoot)
})
afterAll(() => {
  for (const key of globalEnvironmentKeys) {
    const previous = previousGlobalEnvironment.get(key)
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
  vi.resetModules()
  if (globalFixtureRoot) fs.rmSync(globalFixtureRoot, { recursive: true, force: true })
})
