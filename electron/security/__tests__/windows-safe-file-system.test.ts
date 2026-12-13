import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createSecureFileCapability,
  createWindowsSafeFileSystem,
  type SecureFileCapability,
} from '../windows-safe-file-system'

const temporaryRoots: string[] = []

function fixtureRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-secure-fs-'))
  temporaryRoots.push(root)
  return root
}

function capability(rootPath: string, relativePath: string): SecureFileCapability {
  return createSecureFileCapability(rootPath, path.join(rootPath, relativePath))
}

function replaceWithOutsideJunction(rootPath: string, outsidePath: string): void {
  const guardedPath = path.join(rootPath, 'guarded')
  fs.rmSync(guardedPath, { recursive: true, force: true })
  fs.symlinkSync(outsidePath, guardedPath, 'junction')
}

function replaceRootWithOutsideJunction(rootPath: string, outsidePath: string): void {
  fs.rmSync(rootPath, { recursive: true, force: true })
  fs.symlinkSync(outsidePath, rootPath, 'junction')
}

function buildDarwinHelper(fixture: string): string {
  const output = path.join(fixture, 'darwin-safe-file-system')
  const source = path.resolve('electron/security/darwin-safe-file-system.m')
  const result = spawnSync('clang', [
    '-fobjc-arc',
    '-Wall',
    '-Werror',
    '-framework', 'Foundation',
    source,
    '-o', output,
  ], {
    encoding: 'utf8',
  })
  expect(result.status, result.stderr).toBe(0)
  return output
}

const builtWindowsHelper = path.resolve('electron/security/windows-safe-file-system.exe')

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('bounded secure text reads', () => {
  it('passes the caller byte budget to the helper and enforces it on the response', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const requests: Array<Record<string, unknown>> = []
    fs.mkdirSync(selectedRoot)
    const safeFileSystem = createWindowsSafeFileSystem({
      invoke: async (request) => {
        requests.push({ ...request })
        return {
          ok: true,
          contentBase64: Buffer.from('1234', 'utf8').toString('base64'),
        }
      },
    })

    await expect(safeFileSystem.readText(capability(selectedRoot, 'chapter.txt'), 3))
      .rejects.toThrow('SECURE_FS_FILE_TOO_LARGE')
    expect(requests).toEqual([
      expect.objectContaining({ operation: 'read', maxBytes: 3 }),
    ])
  })

  it('returns arbitrary bytes through the same bounded capability helper', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const binary = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00])
    const requests: Array<Record<string, unknown>> = []
    fs.mkdirSync(selectedRoot)
    const safeFileSystem = createWindowsSafeFileSystem({
      invoke: async (request) => {
        requests.push({ ...request })
        return { ok: true, contentBase64: binary.toString('base64') }
      },
    })

    await expect(safeFileSystem.readBytes(capability(selectedRoot, 'novel.epub'), binary.length))
      .resolves.toEqual(binary)
    expect(requests).toEqual([
      expect.objectContaining({ operation: 'read', maxBytes: binary.length }),
    ])
  })
})

describe('Darwin handle-bound secure file system', () => {
  it('binds every helper operation to the frozen root device and inode', () => {
    const source = fs.readFileSync(
      path.resolve('electron/security/darwin-safe-file-system.m'),
      'utf8',
    )

    expect(source).toContain('SECURE_FS_ROOT_CHANGED')
    expect(source).toContain('GetRootIdentity(request, &expectedRootDevice, &expectedRootFileIndex, &errorCode)')
    expect(source).toContain('identity.count != 2')
    expect(source).toContain('ParseUnsignedDecimal(identity[@"volumeSerialNumber"], UINT32_MAX, expectedDevice)')
    expect(source).toContain('ParseUnsignedDecimal(identity[@"fileIndex"], UINT64_MAX, expectedFileIndex)')
    expect(source).toContain('OpenRoot(rootPath, expectedDevice, expectedFileIndex, errorCode)')
    expect(source).toContain('(uint64_t)information.st_dev != expectedDevice || (uint64_t)information.st_ino != expectedFileIndex')
  })

  it('fails closed in packaged mode when the bundled Darwin helper is missing', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const missingResources = path.join(fixture, 'packaged-resources')
    fs.mkdirSync(selectedRoot)

    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'darwin',
      isPackaged: true,
      resourcesPath: missingResources,
    })

    await expect(safeFileSystem.exists(capability(selectedRoot, 'chapter.txt')))
      .rejects.toThrow('SECURE_FS_HELPER_UNAVAILABLE')
  })
})

function testRenameWithoutReplacing(helperPath: (root: string) => string) {
  it('moves a file into an existing subdirectory without changing its content', async () => {
    const root = fixtureRoot()
    const fileSystem = createWindowsSafeFileSystem({ helperPath: helperPath(root) })
    const source = capability(root, 'draft.json')
    const target = capability(root, '.legacy/draft.json.bak')
    fs.mkdirSync(path.join(root, '.legacy'))
    fs.writeFileSync(path.join(root, 'draft.json'), '作者原文')

    await fileSystem.renameWithoutReplacing(source, target.relativePath)
    await expect(fileSystem.exists(source)).resolves.toBe(false)
    await expect(fileSystem.readText(target)).resolves.toBe('作者原文')
    await expect(fileSystem.renameWithoutReplacing(source, target.relativePath)).rejects.toThrow('SECURE_FS_NOT_FOUND')
  })

  it('reports a name collision and preserves both files', async () => {
    const root = fixtureRoot()
    const fileSystem = createWindowsSafeFileSystem({ helperPath: helperPath(root) })
    const source = capability(root, 'draft.json')
    const target = capability(root, '.legacy/draft.json.bak')
    fs.mkdirSync(path.join(root, '.legacy'))
    fs.writeFileSync(path.join(root, 'draft.json'), 'new')
    fs.writeFileSync(path.join(root, '.legacy', 'draft.json.bak'), 'original')

    await expect(fileSystem.renameWithoutReplacing(source, target.relativePath)).rejects.toThrow('SECURE_FS_ALREADY_EXISTS')
    await expect(fileSystem.readText(source)).resolves.toBe('new')
    await expect(fileSystem.readText(target)).resolves.toBe('original')
  })
}

describe.runIf(process.platform === 'win32')('Windows handle-bound secure file system', () => {
  testRenameWithoutReplacing(() => builtWindowsHelper)

  it('rejects a selected file that grows past the caller byte budget', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const selectedPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(selectedPath, '123', 'utf8')
    const grantedCapability = capability(selectedRoot, 'chapter.txt')
    fs.writeFileSync(selectedPath, '1234', 'utf8')

    await expect(createWindowsSafeFileSystem().readText(grantedCapability, 3))
      .rejects.toThrow('SECURE_FS_FILE_TOO_LARGE')
  })

  it('fails closed in packaged mode when the resources helper is missing even if cwd contains a source helper', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const fakeCwd = path.join(fixture, 'working-directory')
    const missingResources = path.join(fixture, 'packaged-resources')
    const fakeSourceHelper = path.join(fakeCwd, 'electron', 'security', 'windows-safe-file-system.exe')
    fs.mkdirSync(selectedRoot)
    fs.mkdirSync(path.dirname(fakeSourceHelper), { recursive: true })
    fs.copyFileSync(builtWindowsHelper, fakeSourceHelper)

    const originalCwd = process.cwd()
    const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    process.chdir(fakeCwd)
    Object.defineProperty(process, 'resourcesPath', {
      configurable: true,
      value: missingResources,
      writable: true,
    })
    try {
      const safeFileSystem = createWindowsSafeFileSystem({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: missingResources,
        cwd: fakeCwd,
      } as Parameters<typeof createWindowsSafeFileSystem>[0])

      await expect(safeFileSystem.exists(capability(selectedRoot, 'chapter.txt')))
        .rejects.toThrow('SECURE_FS_HELPER_UNAVAILABLE')
    } finally {
      process.chdir(originalCwd)
      if (originalResourcesPath) {
        Object.defineProperty(process, 'resourcesPath', originalResourcesPath)
      } else {
        delete (process as unknown as { resourcesPath?: string }).resourcesPath
      }
    }
  })

  it('keeps the source helper fallback available for explicit development mode', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const fakeCwd = path.join(fixture, 'working-directory')
    const missingResources = path.join(fixture, 'development-resources')
    const fakeSourceHelper = path.join(fakeCwd, 'electron', 'security', 'windows-safe-file-system.exe')
    fs.mkdirSync(selectedRoot)
    fs.mkdirSync(path.dirname(fakeSourceHelper), { recursive: true })
    fs.copyFileSync(builtWindowsHelper, fakeSourceHelper)
    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'win32',
      isPackaged: false,
      resourcesPath: missingResources,
      cwd: fakeCwd,
    })

    await expect(safeFileSystem.exists(capability(selectedRoot, 'chapter.txt')))
      .resolves.toBe(false)
  })

  it('documents the old validate-then-read escape after a guarded directory becomes a junction', () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    const legacyTarget = path.join(selectedRoot, 'guarded', 'secret.txt')
    fs.mkdirSync(path.join(selectedRoot, 'guarded'), { recursive: true })
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(legacyTarget, 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'secret.txt'), 'outside', 'utf8')

    expect(fs.realpathSync.native(legacyTarget)).toContain('selected')
    replaceWithOutsideJunction(selectedRoot, outsideRoot)

    expect(fs.readFileSync(legacyTarget, 'utf8')).toBe('outside')
  })

  it('rejects a read after a previously valid guarded directory becomes a junction', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(path.join(selectedRoot, 'guarded'), { recursive: true })
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(path.join(selectedRoot, 'guarded', 'secret.txt'), 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'secret.txt'), 'outside', 'utf8')

    const grantedCapability = capability(selectedRoot, 'guarded/secret.txt')
    replaceWithOutsideJunction(selectedRoot, outsideRoot)

    await expect(createWindowsSafeFileSystem().readText(grantedCapability))
      .rejects.toThrow('SECURE_FS_REPARSE_POINT')
  })

  it('rejects mkdir and atomic replacement after a guarded directory becomes a junction', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(path.join(selectedRoot, 'guarded'), { recursive: true })
    fs.mkdirSync(outsideRoot)
    const safeFileSystem = createWindowsSafeFileSystem()

    const grantedDirectory = capability(selectedRoot, 'guarded/new-folder')
    const grantedFile = capability(selectedRoot, 'guarded/result.txt')
    replaceWithOutsideJunction(selectedRoot, outsideRoot)

    await expect(safeFileSystem.mkdir(grantedDirectory)).rejects.toThrow('SECURE_FS_REPARSE_POINT')
    await expect(safeFileSystem.writeTextAtomically(grantedFile, 'must stay inside'))
      .rejects.toThrow('SECURE_FS_REPARSE_POINT')
    expect(fs.existsSync(path.join(outsideRoot, 'new-folder'))).toBe(false)
    expect(fs.existsSync(path.join(outsideRoot, 'result.txt'))).toBe(false)
  })

  it('lists ordinary entries when the directory also contains a junction without exposing the junction', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(selectedRoot)
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'secret.txt'), 'outside', 'utf8')
    fs.symlinkSync(outsideRoot, path.join(selectedRoot, 'linked-outside'), 'junction')

    const safeFileSystem = createWindowsSafeFileSystem()

    await expect(safeFileSystem.listDirectory(capability(selectedRoot, '')))
      .resolves.toEqual([{ name: 'chapter.txt', isDirectory: false }])
    await expect(safeFileSystem.listDirectory(capability(selectedRoot, 'linked-outside')))
      .resolves.toEqual([])
  })

  it('lists authorized roots reached through parent or root junctions without exposing child junctions', async () => {
    const fixture = fixtureRoot()
    const physicalParent = path.join(fixture, 'physical-parent')
    const selectedRoot = path.join(physicalParent, 'project')
    const junctionParent = path.join(fixture, 'junction-parent')
    const rootViaParentJunction = path.join(junctionParent, 'project')
    const rootJunction = path.join(fixture, 'project-junction')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(selectedRoot, { recursive: true })
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'secret.txt'), 'outside', 'utf8')
    fs.symlinkSync(physicalParent, junctionParent, 'junction')
    fs.symlinkSync(selectedRoot, rootJunction, 'junction')
    fs.symlinkSync(outsideRoot, path.join(selectedRoot, 'linked-outside'), 'junction')

    const safeFileSystem = createWindowsSafeFileSystem()

    await expect(safeFileSystem.listDirectory(capability(rootViaParentJunction, '')))
      .resolves.toEqual([{ name: 'chapter.txt', isDirectory: false }])
    await expect(safeFileSystem.listDirectory(capability(rootJunction, '')))
      .resolves.toEqual([{ name: 'chapter.txt', isDirectory: false }])
    await expect(safeFileSystem.listDirectory(capability(rootViaParentJunction, 'linked-outside')))
      .resolves.toEqual([])
  })

  it('rejects read, list, and atomic write after an authorized ordinary root becomes an outside junction', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(selectedRoot)
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'chapter.txt'), 'outside', 'utf8')

    const grantedRead = capability(selectedRoot, 'chapter.txt')
    const grantedList = capability(selectedRoot, '')
    const grantedWrite = capability(selectedRoot, 'new-chapter.txt')
    replaceRootWithOutsideJunction(selectedRoot, outsideRoot)

    const safeFileSystem = createWindowsSafeFileSystem()

    await expect(safeFileSystem.readText(grantedRead)).rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    await expect(safeFileSystem.listDirectory(grantedList)).rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    await expect(safeFileSystem.writeTextAtomically(grantedWrite, 'must stay inside'))
      .rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    expect(fs.readFileSync(path.join(outsideRoot, 'chapter.txt'), 'utf8')).toBe('outside')
    expect(fs.existsSync(path.join(outsideRoot, 'new-chapter.txt'))).toBe(false)
  })

  it('keeps ordinary non-reparse reads, recursive mkdir, atomic writes, and enumeration working', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    fs.mkdirSync(selectedRoot)
    const safeFileSystem = createWindowsSafeFileSystem()
    const output = capability(selectedRoot, 'nested/chapter.txt')

    await safeFileSystem.mkdir(capability(selectedRoot, 'nested'))
    await safeFileSystem.writeTextAtomically(output, '正常内容')

    await expect(safeFileSystem.readText(output)).resolves.toBe('正常内容')
    await expect(safeFileSystem.listDirectory(capability(selectedRoot, 'nested')))
      .resolves.toEqual([{ name: 'chapter.txt', isDirectory: false }])
  })

  it('reads a 64 MiB file and rejects a file one byte larger', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const targetPath = path.join(selectedRoot, 'large.txt')
    const limit = 64 * 1024 * 1024
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(targetPath, Buffer.alloc(limit, 0x61))
    const safeFileSystem = createWindowsSafeFileSystem()

    const readBack = await safeFileSystem.readBytes(capability(selectedRoot, 'large.txt'))
    expect(readBack.equals(Buffer.alloc(limit, 0x61))).toBe(true)

    fs.appendFileSync(targetPath, 'a')
    await expect(safeFileSystem.readBytes(capability(selectedRoot, 'large.txt')))
      .rejects.toThrow('SECURE_FS_FILE_TOO_LARGE')
  })

  it('lists 16384 entries with non-ASCII names and rejects a directory with one more', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const limit = 16_384
    fs.mkdirSync(selectedRoot)
    fs.mkdirSync(path.join(selectedRoot, '第一卷'))
    for (let index = 1; index < limit; index += 1) {
      fs.writeFileSync(path.join(selectedRoot, `章节-${index}.md`), '')
    }
    const safeFileSystem = createWindowsSafeFileSystem()

    const entries = await safeFileSystem.listDirectory(capability(selectedRoot, ''))
    expect(entries.map(entry => entry.name).sort()).toEqual(fs.readdirSync(selectedRoot).sort())
    expect(entries).toContainEqual({ name: '第一卷', isDirectory: true })

    fs.writeFileSync(path.join(selectedRoot, `章节-${limit}.md`), '')
    await expect(safeFileSystem.listDirectory(capability(selectedRoot, '')))
      .rejects.toThrow('SECURE_FS_DIRECTORY_TOO_LARGE')
  })

  it('reports helper failures as bare codes without the host path', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected-私密目录')
    fs.mkdirSync(selectedRoot)
    const safeFileSystem = createWindowsSafeFileSystem()
    const failures = await Promise.all([
      safeFileSystem.readText(capability(selectedRoot, 'missing.txt')),
      safeFileSystem.listDirectory(capability(selectedRoot, 'missing')),
      safeFileSystem.writeTextAtomically(capability(selectedRoot, 'missing/chapter.txt'), 'content'),
    ].map(operation => operation.then(() => undefined, (error: unknown) => error)))

    for (const failure of failures) {
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message).toMatch(/^SECURE_FS_[A-Z0-9_]+$/)
      expect(JSON.stringify(failure)).not.toContain(fixture)
      expect(String((failure as Error).stack)).not.toContain('私密目录')
    }
  })

  it('cancels a prepared atomic replacement when the main-process commit guard rejects it', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'old content', 'utf8')
    const output = capability(selectedRoot, 'chapter.txt')
    const safeFileSystem = createWindowsSafeFileSystem()

    await expect(safeFileSystem.writeTextAtomically(output, 'new content', () => {
      throw new Error('lease-revalidation-rejected')
    })).rejects.toThrow('lease-revalidation-rejected')

    expect(fs.readFileSync(path.join(selectedRoot, 'chapter.txt'), 'utf8')).toBe('old content')
  })

  it('allows a create-capable atomic write to create the target at commit', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const targetPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(targetPath, 'old content', 'utf8')
    const output = capability(selectedRoot, 'chapter.txt')
    const safeFileSystem = createWindowsSafeFileSystem()

    await safeFileSystem.writeTextAtomically(
      output,
      'new content',
      () => fs.rmSync(targetPath),
    )

    expect(fs.readFileSync(targetPath, 'utf8')).toBe('new content')
  })

  it('reports a target another program holds open as in use and leaves it unchanged', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const targetPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(targetPath, 'old content', 'utf8')
    const holder = fs.openSync(targetPath, 'r+')
    try {
      await expect(createWindowsSafeFileSystem().writeTextAtomically(capability(selectedRoot, 'chapter.txt'), 'new content'))
        .rejects.toThrow('SECURE_FS_TARGET_IN_USE')
    } finally {
      fs.closeSync(holder)
    }

    expect(fs.readFileSync(targetPath, 'utf8')).toBe('old content')
    expect(fs.readdirSync(selectedRoot)).toEqual(['chapter.txt'])
  })

  it('keeps the generic open failure for a read-only target that nobody holds open', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const targetPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(targetPath, 'old content', 'utf8')
    fs.chmodSync(targetPath, 0o444)
    try {
      await expect(createWindowsSafeFileSystem().writeTextAtomically(capability(selectedRoot, 'chapter.txt'), 'new content'))
        .rejects.toThrow('SECURE_FS_OPEN_FAILED')
    } finally {
      fs.chmodSync(targetPath, 0o666)
    }

    expect(fs.readFileSync(targetPath, 'utf8')).toBe('old content')
  })

  it('keeps the generic open failure for a read-only target that another program also holds open', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const targetPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(targetPath, 'old content', 'utf8')
    fs.chmodSync(targetPath, 0o444)
    const holder = fs.openSync(targetPath, 'r')
    try {
      await expect(createWindowsSafeFileSystem().writeTextAtomically(capability(selectedRoot, 'chapter.txt'), 'new content'))
        .rejects.toThrow('SECURE_FS_OPEN_FAILED')
    } finally {
      fs.closeSync(holder)
      fs.chmodSync(targetPath, 0o666)
    }

    expect(fs.readFileSync(targetPath, 'utf8')).toBe('old content')
  })
})

describe.runIf(process.platform === 'darwin')('Darwin handle-bound secure file system', () => {
  testRenameWithoutReplacing(buildDarwinHelper)

  it('rejects read, list, and write after the selected root is replaced by an ordinary directory', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const movedRoot = path.join(fixture, 'moved-selected')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'original', 'utf8')
    const readCapability = capability(selectedRoot, 'chapter.txt')
    const listCapability = capability(selectedRoot, '')
    const writeCapability = capability(selectedRoot, 'chapter.txt')
    fs.renameSync(selectedRoot, movedRoot)
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(path.join(selectedRoot, 'chapter.txt'), 'replacement', 'utf8')
    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'darwin',
      helperPath: buildDarwinHelper(fixture),
    })

    await expect(safeFileSystem.readText(readCapability))
      .rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    await expect(safeFileSystem.listDirectory(listCapability))
      .rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    await expect(safeFileSystem.writeTextAtomically(writeCapability, 'attacker write'))
      .rejects.toThrow('SECURE_FS_ROOT_CHANGED')
    expect(fs.readFileSync(path.join(selectedRoot, 'chapter.txt'), 'utf8')).toBe('replacement')
  })

  it('rejects a selected file that grows past the caller byte budget', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const selectedPath = path.join(selectedRoot, 'chapter.txt')
    fs.mkdirSync(selectedRoot)
    fs.writeFileSync(selectedPath, '123', 'utf8')
    const grantedCapability = capability(selectedRoot, 'chapter.txt')
    fs.writeFileSync(selectedPath, '1234', 'utf8')
    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'darwin',
      helperPath: buildDarwinHelper(fixture),
    })

    await expect(safeFileSystem.readText(grantedCapability, 3))
      .rejects.toThrow('SECURE_FS_FILE_TOO_LARGE')
  })

  it('rejects symlink escapes for reads, mkdir, and atomic writes', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    const outsideRoot = path.join(fixture, 'outside')
    fs.mkdirSync(path.join(selectedRoot, 'guarded'), { recursive: true })
    fs.mkdirSync(outsideRoot)
    fs.writeFileSync(path.join(selectedRoot, 'guarded', 'secret.txt'), 'inside', 'utf8')
    fs.writeFileSync(path.join(outsideRoot, 'secret.txt'), 'outside', 'utf8')
    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'darwin',
      helperPath: buildDarwinHelper(fixture),
    })

    replaceWithOutsideJunction(selectedRoot, outsideRoot)

    await expect(safeFileSystem.readText(capability(selectedRoot, 'guarded/secret.txt')))
      .rejects.toThrow('SECURE_FS_REPARSE_POINT')
    await expect(safeFileSystem.mkdir(capability(selectedRoot, 'guarded/new-folder')))
      .rejects.toThrow('SECURE_FS_REPARSE_POINT')
    await expect(safeFileSystem.writeTextAtomically(
      capability(selectedRoot, 'guarded/result.txt'),
      'must stay inside',
    )).rejects.toThrow('SECURE_FS_REPARSE_POINT')
    expect(fs.existsSync(path.join(outsideRoot, 'new-folder'))).toBe(false)
    expect(fs.existsSync(path.join(outsideRoot, 'result.txt'))).toBe(false)
  })

  it('keeps ordinary operations and the atomic commit boundary working', async () => {
    const fixture = fixtureRoot()
    const selectedRoot = path.join(fixture, 'selected')
    fs.mkdirSync(selectedRoot)
    const safeFileSystem = createWindowsSafeFileSystem({
      platform: 'darwin',
      helperPath: buildDarwinHelper(fixture),
    })
    const output = capability(selectedRoot, 'nested/chapter.txt')

    await safeFileSystem.mkdir(capability(selectedRoot, 'nested'))
    await safeFileSystem.mkdir(capability(selectedRoot, 'nested/drafts'))
    await safeFileSystem.writeTextAtomically(output, 'normal content')

    await expect(safeFileSystem.readText(output)).resolves.toBe('normal content')
    await expect(safeFileSystem.exists(output)).resolves.toBe(true)
    await expect(safeFileSystem.listDirectory(capability(selectedRoot, 'nested')))
      .resolves.toEqual(expect.arrayContaining([
        { name: 'chapter.txt', isDirectory: false },
        { name: 'drafts', isDirectory: true },
      ]))

    await expect(safeFileSystem.writeTextAtomically(output, 'rejected replacement', () => {
      throw new Error('lease-revalidation-rejected')
    })).rejects.toThrow('lease-revalidation-rejected')
    expect(fs.readFileSync(path.join(selectedRoot, 'nested', 'chapter.txt'), 'utf8')).toBe('normal content')
  })
})
