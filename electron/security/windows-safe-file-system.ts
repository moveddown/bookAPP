import { spawn } from 'node:child_process'
import { constants as fsConstants, existsSync, realpathSync, statSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import * as electron from 'electron'

export interface SecureRootIdentity {
  readonly volumeSerialNumber: string
  readonly fileIndex: string
}

export interface SecureFileCapability {
  rootPath: string
  relativePath: string
  rootIdentity: SecureRootIdentity
}

export interface SecureDirectoryEntry {
  name: string
  isDirectory: boolean
}

export interface SecureFileSystem {
  readBytes(capability: SecureFileCapability, maxBytes?: number): Promise<Buffer>
  readText(capability: SecureFileCapability, maxBytes?: number): Promise<string>
  writeTextAtomically(
    capability: SecureFileCapability,
    content: string,
    beforeReplace?: () => void | Promise<void>,
  ): Promise<void>
  renameWithoutReplacing(capability: SecureFileCapability, targetRelativePath: string): Promise<void>
  mkdir(capability: SecureFileCapability): Promise<void>
  exists(capability: SecureFileCapability): Promise<boolean>
  listDirectory(capability: SecureFileCapability): Promise<SecureDirectoryEntry[]>
}

export type WindowsSafeFileSystem = SecureFileSystem

type HelperOperation = 'read' | 'write' | 'rename' | 'mkdir' | 'exists' | 'list'

interface HelperRequest {
  operation: HelperOperation
  rootPath: string
  relativePath: string
  rootIdentity: SecureRootIdentity
  contentBase64?: string
  maxBytes?: number
  targetRelativePath?: string
}

interface HelperResponse {
  ok: boolean
  code?: string
  phase?: string
  contentBase64?: string
  exists?: boolean
  entries?: unknown
}

export interface WindowsSafeFileSystemOptions {
  invoke?: (request: HelperRequest) => Promise<HelperResponse>
  helperPath?: string
  timeoutMs?: number
  platform?: NodeJS.Platform
  isPackaged?: boolean
  resourcesPath?: string
  cwd?: string
}

const MAX_PATH_CHARACTERS = 32_000
const MAX_SEGMENTS = 256
export const MAX_TEXT_BYTES = 64 * 1024 * 1024
const MAX_DIRECTORY_ENTRIES = 16_384
const MAX_HELPER_RESPONSE_BYTES = Math.ceil(MAX_TEXT_BYTES * 1.4) + (2 * 1024 * 1024)
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_UINT32 = BigInt('4294967295')
const MAX_UINT64 = BigInt('18446744073709551615')

const windowsReservedNames = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const unsignedDecimal = /^(?:0|[1-9]\d*)$/

export type AtomicWriteFailureCommitState = 'not_committed' | 'unknown'

export function atomicWriteFailureCommitState(error: unknown): AtomicWriteFailureCommitState | undefined {
  if (!error || typeof error !== 'object' || !('commitState' in error)) return undefined
  const value = (error as { commitState?: unknown }).commitState
  return value === 'not_committed' || value === 'unknown' ? value : undefined
}

function secureError(code: string): Error {
  return new Error(code)
}

function atomicWriteError(error: unknown, commitState: AtomicWriteFailureCommitState): Error {
  return Object.assign(
    error instanceof Error ? error : secureError('SECURE_FS_HELPER_FAILED'),
    { commitState },
  )
}

function normalizeReadByteLimit(maxBytes: number | undefined): number {
  if (maxBytes === undefined) return MAX_TEXT_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw secureError('SECURE_FS_INVALID_OPERATION')
  }
  return Math.min(maxBytes, MAX_TEXT_BYTES)
}

function validatedUnsignedDecimal(value: unknown, maximum: bigint): string | null {
  if (typeof value !== 'string' || !unsignedDecimal.test(value)) return null
  try {
    return BigInt(value) <= maximum ? value : null
  } catch {
    return null
  }
}

function validateRootIdentity(identity: unknown): SecureRootIdentity {
  if (!identity || typeof identity !== 'object') {
    throw secureError('SECURE_FS_INVALID_PATH')
  }
  const volumeSerialNumber = validatedUnsignedDecimal(
    (identity as SecureRootIdentity).volumeSerialNumber,
    MAX_UINT32,
  )
  const fileIndex = validatedUnsignedDecimal((identity as SecureRootIdentity).fileIndex, MAX_UINT64)
  if (!volumeSerialNumber || !fileIndex) throw secureError('SECURE_FS_INVALID_PATH')
  return Object.freeze({ volumeSerialNumber, fileIndex })
}

export function captureSecureRootIdentity(rootPath: string): SecureRootIdentity {
  try {
    const canonicalRoot = realpathSync.native(rootPath)
    const information = statSync(canonicalRoot, { bigint: true })
    if (!information.isDirectory() || information.dev < 0n || information.ino < 0n
      || information.dev > MAX_UINT32 || information.ino > MAX_UINT64) {
      throw secureError('SECURE_FS_INVALID_PATH')
    }
    return Object.freeze({
      volumeSerialNumber: information.dev.toString(),
      fileIndex: information.ino.toString(),
    })
  } catch (error) {
    if (error instanceof Error && /^SECURE_FS_[A-Z0-9_]+$/.test(error.message)) throw error
    throw secureError('SECURE_FS_NOT_FOUND')
  }
}

function assertSafeSegment(segment: string): void {
  if (
    segment.length === 0
    || segment === '.'
    || segment === '..'
    || segment.includes('\0')
    || segment.includes(':')
    || segment.endsWith('.')
    || segment.endsWith(' ')
    || windowsReservedNames.test(segment)
  ) {
    throw secureError('SECURE_FS_INVALID_PATH')
  }
}

export function normalizeSecureRelativePath(relativePath: string): string {
  if (
    typeof relativePath !== 'string'
    || relativePath.includes('\0')
    || path.isAbsolute(relativePath)
    || path.win32.isAbsolute(relativePath)
    || path.posix.isAbsolute(relativePath)
  ) {
    throw secureError('SECURE_FS_INVALID_PATH')
  }

  const segments = relativePath.split(/[\\/]+/).filter(segment => segment !== '' && segment !== '.')
  if (segments.length > MAX_SEGMENTS) throw secureError('SECURE_FS_INVALID_PATH')
  for (const segment of segments) assertSafeSegment(segment)
  return segments.join('\\')
}

export function createSecureFileCapability(
  rootPath: string,
  requestedPath: string,
): SecureFileCapability {
  if (
    typeof rootPath !== 'string'
    || typeof requestedPath !== 'string'
    || rootPath.length === 0
    || rootPath.length > MAX_PATH_CHARACTERS
    || requestedPath.length > MAX_PATH_CHARACTERS
  ) {
    throw secureError('SECURE_FS_INVALID_PATH')
  }
  const root = path.resolve(rootPath)
  const target = path.resolve(requestedPath)
  const relativePath = path.relative(root, target)
  if (
    relativePath === '..'
    || relativePath.startsWith(`..${path.sep}`)
    || path.isAbsolute(relativePath)
  ) {
    throw secureError('SECURE_FS_INVALID_PATH')
  }
  return Object.freeze({
    rootPath: root,
    relativePath: normalizeSecureRelativePath(relativePath),
    rootIdentity: captureSecureRootIdentity(root),
  })
}

function validateCapability(capability: SecureFileCapability): SecureFileCapability {
  if (
    !capability
    || typeof capability.rootPath !== 'string'
    || capability.rootPath.length === 0
    || capability.rootPath.length > MAX_PATH_CHARACTERS
    || capability.rootPath.includes('\0')
    || !path.isAbsolute(capability.rootPath)
  ) {
    throw secureError('SECURE_FS_INVALID_PATH')
  }
  return {
    rootPath: path.resolve(capability.rootPath),
    relativePath: normalizeSecureRelativePath(capability.relativePath),
    rootIdentity: validateRootIdentity(capability.rootIdentity),
  }
}

type SecureFileSystemPlatform = Extract<NodeJS.Platform, 'win32' | 'darwin'>

function helperFileName(platform: SecureFileSystemPlatform): string {
  return platform === 'win32'
    ? 'windows-safe-file-system.exe'
    : 'darwin-safe-file-system'
}

function defaultHelperPath(options: {
  platform: SecureFileSystemPlatform
  isPackaged: boolean
  resourcesPath: string | undefined
  cwd: string
}): string {
  const packagedPath = typeof options.resourcesPath === 'string'
    ? path.join(options.resourcesPath, 'security', helperFileName(options.platform))
    : null
  if (packagedPath && existsSync(packagedPath)) return packagedPath
  if (options.isPackaged) throw secureError('SECURE_FS_HELPER_UNAVAILABLE')

  const sourcePath = path.resolve(options.cwd, 'electron', 'security', helperFileName(options.platform))
  if (existsSync(sourcePath)) return sourcePath
  throw secureError('SECURE_FS_HELPER_UNAVAILABLE')
}

function electronAppIsPackaged(): boolean {
  try {
    return electron.app.isPackaged === true
  } catch {
    return false
  }
}

function parseResponse(raw: string): HelperResponse {
  if (raw.length === 0 || raw.length > MAX_HELPER_RESPONSE_BYTES) {
    throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
  }
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as HelperResponse).ok !== 'boolean') {
    throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
  }
  return parsed as HelperResponse
}

function spawnPlatformHelper(platform: SecureFileSystemPlatform, helperPath: string) {
  return spawn(helperPath, [], {
    windowsHide: platform === 'win32',
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

async function invokeBundledHelper(
  request: HelperRequest,
  platform: SecureFileSystemPlatform,
  helperPath: string,
  timeoutMs: number,
): Promise<HelperResponse> {
  const input = JSON.stringify(request)
  if (Buffer.byteLength(input, 'utf8') > MAX_HELPER_RESPONSE_BYTES) {
    throw secureError('SECURE_FS_REQUEST_TOO_LARGE')
  }

  return new Promise<HelperResponse>((resolve, reject) => {
    const child = spawnPlatformHelper(platform, helperPath)
    const chunks: Buffer[] = []
    let received = 0
    let settled = false
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback()
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish(() => reject(secureError('SECURE_FS_HELPER_TIMEOUT')))
    }, timeoutMs)

    child.once('error', () => finish(() => reject(secureError('SECURE_FS_HELPER_UNAVAILABLE'))))
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      chunks.push(chunk)
      received += chunk.length
      if (received > MAX_HELPER_RESPONSE_BYTES) {
        child.kill()
        finish(() => reject(secureError('SECURE_FS_HELPER_INVALID_RESPONSE')))
      }
    })
    child.stderr.resume()
    child.once('close', () => finish(() => {
      try {
        resolve(parseResponse(Buffer.concat(chunks).toString('utf8').trim()))
      } catch (error) {
        reject(error)
      }
    }))
    child.stdin.end(`${input}\n`, 'utf8')
  })
}

async function invokeBundledAtomicWrite(
  request: HelperRequest,
  platform: SecureFileSystemPlatform,
  helperPath: string,
  timeoutMs: number,
  beforeReplace: (() => void | Promise<void>) | undefined,
): Promise<HelperResponse> {
  const input = JSON.stringify(request)
  if (Buffer.byteLength(input, 'utf8') > MAX_HELPER_RESPONSE_BYTES) {
    throw secureError('SECURE_FS_REQUEST_TOO_LARGE')
  }

  return new Promise<HelperResponse>((resolve, reject) => {
    const child = spawnPlatformHelper(platform, helperPath)
    let outputBuffer = ''
    let finalResponse: HelperResponse | null = null
    let ready = false
    let settled = false
    let beforeReplaceError: unknown
    let commitSent = false
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      callback()
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish(() => reject(atomicWriteError(
        secureError('SECURE_FS_HELPER_TIMEOUT'),
        commitSent ? 'unknown' : 'not_committed',
      )))
    }, timeoutMs)
    const sendCommand = (command: 'commit' | 'cancel') => {
      if (!child.stdin.destroyed) {
        if (command === 'commit') commitSent = true
        child.stdin.end(`${JSON.stringify({ command })}\n`, 'utf8')
      }
    }
    const handleLine = (line: string) => {
      if (!line) return
      const response = parseResponse(line)
      if (!ready) {
        if (!response.ok) {
          finalResponse = response
          return
        }
        if (response.phase !== 'ready') throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
        ready = true
        void Promise.resolve()
          .then(() => beforeReplace?.())
          .then(() => sendCommand('commit'))
          .catch((error: unknown) => {
            beforeReplaceError = error
            sendCommand('cancel')
          })
        return
      }
      finalResponse = response
    }

    child.once('error', () => finish(() => reject(atomicWriteError(
      secureError('SECURE_FS_HELPER_UNAVAILABLE'),
      commitSent ? 'unknown' : 'not_committed',
    ))))
    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      outputBuffer += chunk.toString('utf8')
      if (Buffer.byteLength(outputBuffer, 'utf8') > MAX_HELPER_RESPONSE_BYTES) {
        child.kill()
        finish(() => reject(atomicWriteError(
          secureError('SECURE_FS_HELPER_INVALID_RESPONSE'),
          commitSent ? 'unknown' : 'not_committed',
        )))
        return
      }
      try {
        let newline = outputBuffer.indexOf('\n')
        while (newline >= 0) {
          const line = outputBuffer.slice(0, newline).trim()
          outputBuffer = outputBuffer.slice(newline + 1)
          handleLine(line)
          newline = outputBuffer.indexOf('\n')
        }
      } catch (error) {
        child.kill()
        finish(() => reject(atomicWriteError(error, commitSent ? 'unknown' : 'not_committed')))
      }
    })
    child.stderr.resume()
    child.once('close', () => finish(() => {
      if (beforeReplaceError !== undefined) {
        reject(beforeReplaceError)
        return
      }
      try {
        if (outputBuffer.trim()) handleLine(outputBuffer.trim())
        if (!finalResponse) throw atomicWriteError(
          secureError('SECURE_FS_HELPER_INVALID_RESPONSE'),
          commitSent ? 'unknown' : 'not_committed',
        )
        resolve(finalResponse)
      } catch (error) {
        reject(atomicWriteError(error, commitSent ? 'unknown' : 'not_committed'))
      }
    }))
    child.stdin.write(`${input}\n`, 'utf8')
  })
}

function responseError(response: HelperResponse): never {
  const code = typeof response.code === 'string' && /^SECURE_FS_[A-Z0-9_]+$/.test(response.code)
    ? response.code
    : 'SECURE_FS_HELPER_FAILED'
  throw secureError(code)
}

function parseDirectoryEntries(entries: unknown): SecureDirectoryEntry[] {
  if (!Array.isArray(entries) || entries.length > MAX_DIRECTORY_ENTRIES) {
    throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
  }
  return entries.map((entry) => {
    if (
      !entry
      || typeof entry !== 'object'
      || typeof (entry as SecureDirectoryEntry).name !== 'string'
      || typeof (entry as SecureDirectoryEntry).isDirectory !== 'boolean'
    ) {
      throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
    }
    assertSafeSegment((entry as SecureDirectoryEntry).name)
    return {
      name: (entry as SecureDirectoryEntry).name,
      isDirectory: (entry as SecureDirectoryEntry).isDirectory,
    }
  })
}

function linuxErrorCode(error: unknown, fallback: string): string {
  if (error instanceof Error && /^SECURE_FS_[A-Z0-9_]+$/.test(error.message)) return error.message
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  if (code === 'EEXIST') return 'SECURE_FS_ALREADY_EXISTS'
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'SECURE_FS_NOT_FOUND'
  return fallback
}

async function resolveLinuxRoot(rootPath: string, expected: SecureRootIdentity): Promise<string> {
  const identity = captureSecureRootIdentity(rootPath)
  if (identity.volumeSerialNumber !== expected.volumeSerialNumber || identity.fileIndex !== expected.fileIndex) {
    throw secureError('SECURE_FS_ROOT_CHANGED')
  }
  return fsp.realpath(rootPath)
}

async function resolveLinuxTarget(root: string, relativePath: string): Promise<string> {
  const segments = relativePath.split('\\').filter(Boolean)
  let current = root
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment)
    try {
      if ((await fsp.lstat(current)).isSymbolicLink()) throw secureError('SECURE_FS_INVALID_PATH')
    } catch (error) {
      if (linuxErrorCode(error, '') !== 'SECURE_FS_NOT_FOUND') throw error
      return path.join(current, ...segments.slice(index + 1))
    }
  }
  return current
}

async function readLinuxFile(target: string, limit: number): Promise<Buffer> {
  const handle = await fsp.open(target, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) throw secureError('SECURE_FS_OPEN_FAILED')
    const chunks: Buffer[] = []
    let total = 0
    for (;;) {
      const chunk = Buffer.allocUnsafe(Math.min(limit + 1 - total, 64 * 1024))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) return Buffer.concat(chunks, total)
      total += bytesRead
      if (total > limit) throw secureError('SECURE_FS_FILE_TOO_LARGE')
      chunks.push(chunk.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
}

function isLinuxNameUsable(name: string): boolean {
  if (/[\\\uFFFD]/.test(name)) return false
  try {
    assertSafeSegment(name)
    return true
  } catch {
    return false
  }
}

async function renameLinuxFileWithoutReplacing(source: string, destination: string): Promise<void> {
  await fsp.link(source, destination)
  const moved = path.join(path.dirname(source), `.pagekin-${randomUUID()}.tmp`)
  await fsp.rename(source, moved)
  const { ino } = await fsp.lstat(moved, { bigint: true })
  const unchanged = await fsp.lstat(destination, { bigint: true }).then(backup => backup.ino === ino, () => false)
  if (!unchanged) await fsp.link(moved, source)
  await fsp.rm(moved)
  if (!unchanged) throw secureError('SECURE_FS_WRITE_FAILED')
}

async function listLinuxDirectory(target: string): Promise<SecureDirectoryEntry[]> {
  const entries: SecureDirectoryEntry[] = []
  for await (const entry of await fsp.opendir(target)) {
    if (!isLinuxNameUsable(entry.name)) continue
    if (entries.length >= MAX_DIRECTORY_ENTRIES) throw secureError('SECURE_FS_DIRECTORY_TOO_LARGE')
    entries.push({ name: entry.name, isDirectory: entry.isDirectory() })
  }
  return entries
}

async function writeLinuxFileAtomically(
  capability: SecureFileCapability,
  content: Buffer,
  beforeReplace: (() => void | Promise<void>) | undefined,
): Promise<void> {
  let temporary: string | undefined
  let parent: string
  let beforeReplaceError: unknown
  try {
    if (!capability.relativePath) throw secureError('SECURE_FS_INVALID_PATH')
    const root = await resolveLinuxRoot(capability.rootPath, capability.rootIdentity)
    const target = await resolveLinuxTarget(root, capability.relativePath)
    parent = path.dirname(target)
    const mode = await fsp.stat(target).then(existing => existing.mode & 0o777, () => 0o600)
    temporary = path.join(parent, `.pagekin-${randomUUID()}.tmp`)
    const staged = await fsp.open(temporary, 'wx', 0o600)
    try {
      await staged.writeFile(content)
      await staged.sync()
    } finally {
      await staged.close()
    }
    try {
      await beforeReplace?.()
    } catch (error) {
      beforeReplaceError = error
      throw error
    }
    await fsp.chmod(temporary, mode)
    await fsp.rename(temporary, target)
  } catch (error) {
    if (temporary) await fsp.rm(temporary, { force: true }).catch(() => undefined)
    if (beforeReplaceError !== undefined) throw beforeReplaceError
    throw secureError(linuxErrorCode(error, 'SECURE_FS_WRITE_FAILED'))
  }
  try {
    const directory = await fsp.open(parent)
    try { await directory.sync() } finally { await directory.close() }
  } catch {
    throw atomicWriteError(secureError('SECURE_FS_WRITE_FAILED'), 'unknown')
  }
}

async function runLinuxOperation(request: HelperRequest): Promise<HelperResponse> {
  const root = await resolveLinuxRoot(request.rootPath, request.rootIdentity)
  const target = await resolveLinuxTarget(root, request.relativePath)
  switch (request.operation) {
    case 'read':
      return { ok: true, contentBase64: (await readLinuxFile(target, normalizeReadByteLimit(request.maxBytes))).toString('base64') }
    case 'list':
      return { ok: true, entries: await listLinuxDirectory(target) }
    case 'exists':
      return { ok: true, exists: await fsp.lstat(target).then(() => true, (error: unknown) => {
        if (linuxErrorCode(error, '') === 'SECURE_FS_NOT_FOUND') return false
        throw error
      }) }
    case 'mkdir':
      await fsp.mkdir(target, { recursive: true })
      return { ok: true }
    case 'rename':
      await renameLinuxFileWithoutReplacing(target, await resolveLinuxTarget(root, request.targetRelativePath ?? ''))
      return { ok: true }
    case 'write':
      throw secureError('SECURE_FS_INVALID_OPERATION')
  }
}

async function invokeLinux(request: HelperRequest): Promise<HelperResponse> {
  const fallback = request.operation === 'mkdir' || request.operation === 'rename'
    ? 'SECURE_FS_WRITE_FAILED'
    : 'SECURE_FS_OPEN_FAILED'
  return runLinuxOperation(request).catch((error: unknown) => ({ ok: false, code: linuxErrorCode(error, fallback) }))
}

export function createSecureFileSystem(
  options: WindowsSafeFileSystemOptions = {},
): WindowsSafeFileSystem {
  const platform = options.platform ?? process.platform
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const helperPath = options.helperPath
  const isPackaged = options.isPackaged ?? false
  const resourcesPath = options.resourcesPath ?? (
    typeof process.resourcesPath === 'string' ? process.resourcesPath : undefined
  )
  const cwd = options.cwd ?? process.cwd()
  const usingTestInvoke = options.invoke !== undefined
  const usingLinuxFiles = !usingTestInvoke && platform === 'linux'
  const securePlatform = (): SecureFileSystemPlatform => {
    if (platform === 'win32' || platform === 'darwin') return platform
    throw secureError('SECURE_FS_UNSUPPORTED_PLATFORM')
  }
  const resolveHelperPath = (): string => {
    const supportedPlatform = securePlatform()
    if (helperPath === undefined) {
      return defaultHelperPath({ platform: supportedPlatform, isPackaged, resourcesPath, cwd })
    }
    if (isPackaged) {
      const packagedPath = resourcesPath
        ? path.join(resourcesPath, 'security', helperFileName(supportedPlatform))
        : null
      if (
        !packagedPath
        || (
          supportedPlatform === 'win32'
            ? path.resolve(helperPath).toLocaleLowerCase('en-US')
              !== path.resolve(packagedPath).toLocaleLowerCase('en-US')
            : path.resolve(helperPath) !== path.resolve(packagedPath)
        )
        || !existsSync(packagedPath)
      ) {
        throw secureError('SECURE_FS_HELPER_UNAVAILABLE')
      }
      return packagedPath
    }
    if (!existsSync(helperPath)) throw secureError('SECURE_FS_HELPER_UNAVAILABLE')
    return helperPath
  }
  const invoke = options.invoke ?? (usingLinuxFiles ? invokeLinux : (request: HelperRequest) => {
    const supportedPlatform = securePlatform()
    return invokeBundledHelper(request, supportedPlatform, resolveHelperPath(), timeoutMs)
  })

  const run = async (
    operation: HelperOperation,
    capability: SecureFileCapability,
    fields: Pick<HelperRequest, 'maxBytes' | 'targetRelativePath'> = {},
  ): Promise<HelperResponse> => {
    const safeCapability = validateCapability(capability)
    const response = await invoke({
      operation,
      rootPath: safeCapability.rootPath,
      relativePath: safeCapability.relativePath,
      rootIdentity: safeCapability.rootIdentity,
      ...fields,
    })
    if (!response.ok) responseError(response)
    return response
  }

  const readBytes = async (capability: SecureFileCapability, maxBytes?: number): Promise<Buffer> => {
    const readByteLimit = normalizeReadByteLimit(maxBytes)
    const response = await run('read', capability, { maxBytes: readByteLimit })
    if (typeof response.contentBase64 !== 'string') {
      throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
    }
    const maximumEncodedLength = Math.ceil(readByteLimit / 3) * 4
    if (response.contentBase64.length > maximumEncodedLength) {
      throw secureError('SECURE_FS_FILE_TOO_LARGE')
    }
    const buffer = Buffer.from(response.contentBase64, 'base64')
    if (buffer.length > readByteLimit) throw secureError('SECURE_FS_FILE_TOO_LARGE')
    return buffer
  }

  return {
    readBytes,

    async readText(capability, maxBytes) {
      const buffer = await readBytes(capability, maxBytes)
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      } catch {
        throw secureError('SECURE_FS_INVALID_TEXT')
      }
    },

    async writeTextAtomically(capability, content, beforeReplace) {
      if (typeof content !== 'string') throw secureError('SECURE_FS_INVALID_TEXT')
      const buffer = Buffer.from(content, 'utf8')
      if (buffer.length > MAX_TEXT_BYTES) throw secureError('SECURE_FS_FILE_TOO_LARGE')
      const safeCapability = validateCapability(capability)
      if (usingLinuxFiles) return writeLinuxFileAtomically(safeCapability, buffer, beforeReplace)
      const request: HelperRequest = {
        operation: 'write',
        rootPath: safeCapability.rootPath,
        relativePath: safeCapability.relativePath,
        rootIdentity: safeCapability.rootIdentity,
        contentBase64: buffer.toString('base64'),
      }
      if (usingTestInvoke) {
        const response = await invoke(request)
        if (!response.ok) responseError(response)
        await beforeReplace?.()
        return
      }
      const supportedPlatform = securePlatform()
      const response = await invokeBundledAtomicWrite(
        request,
        supportedPlatform,
        resolveHelperPath(),
        timeoutMs,
        beforeReplace,
      )
      if (!response.ok) responseError(response)
    },

    async renameWithoutReplacing(capability, targetRelativePath) {
      const target = normalizeSecureRelativePath(targetRelativePath)
      if (!target) throw secureError('SECURE_FS_INVALID_PATH')
      await run('rename', capability, { targetRelativePath: target })
    },

    async mkdir(capability) {
      await run('mkdir', capability)
    },

    async exists(capability) {
      const response = await run('exists', capability)
      if (typeof response.exists !== 'boolean') throw secureError('SECURE_FS_HELPER_INVALID_RESPONSE')
      return response.exists
    },

    async listDirectory(capability) {
      const response = await run('list', capability)
      return parseDirectoryEntries(response.entries)
    },
  }
}

export const createWindowsSafeFileSystem = createSecureFileSystem

export const windowsSafeFileSystem = createSecureFileSystem({
  isPackaged: electronAppIsPackaged(),
})
