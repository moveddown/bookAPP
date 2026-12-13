import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import { app } from 'electron'
import { handle } from '../ipc/handle'
import { showOpenDialogInLastDirectory } from '../utils/remembered-dialog'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import {
  ExternalFileGrantService,
  externalFileGrants,
} from '../services/external-file-grant-service'
import {
  ImportInspectionStore,
  importInspectionStore,
} from '../services/import-inspection-store'
import { ImportSourceIdentityRepository } from '../repositories/import-source-identity-repository'
import { loadApplicationImportSourceSecret } from '../services/import-source-identity-secret'
import { mainText } from '../i18n'
import { readFailureNote } from './external-file-read-failure'
import { registeredErrorCode, wireNote } from '../../src/i18n/app-errors'
import type { MessageKey } from '../../src/i18n/messages/en-US'
import type { FailureCode, NoteParams, WireFailure } from '../../src/shared/failure'
import {
  MAX_TEXT_BYTES,
  windowsSafeFileSystem,
  type WindowsSafeFileSystem,
} from '../security/windows-safe-file-system'
import {
  DEFAULT_IMPORT_RESOURCE_LIMITS,
  type ImportResourceLimits,
} from '../../src/shared/import-limits'
import type {
  ImportNovelFileSelectionRequest,
  ImportPurpose,
  ImportRunChapterInput,
  ImportSourceFileIdentity,
} from '../../src/shared/import-run'
import type { ProjectSessionContext } from '../../src/shared/ipc-channels'
import { countDraftUnits } from '../../src/shared/draft-units'
import { getCurrentProjectPath, getProjectDb } from '../database'
import { projectAccess } from '../services/project-access'
import { assertRequiredExpectedProjectPath } from '../utils/project-context'
import { ImportRunRepository } from '../repositories/import-run-repository'
import {
  EPUB_MAX_ARCHIVE_ENTRIES,
  EPUB_MAX_ENTRY_BYTES,
  EPUB_MAX_EXTRACTED_BYTES,
  extractEpubChapters,
} from '../services/epub-extraction-service'

const RE_CN_CHAPTER = /^第[一二三四五六七八九十百千零\d]+章[\s：:·—-]*(.*)/

const RE_EN_CHAPTER = /^Chapter\s+(\d+)[\s：:·—-]*(.*)/i

const RE_MD_HEADING = /^#{1,3}\s+(?:第[一二三四五六七八九十百千零\d]+章|Chapter\s+\d+)[\s：:·—-]*(.*)/i

const CHAPTER_PATTERNS = [RE_CN_CHAPTER, RE_EN_CHAPTER, RE_MD_HEADING]

const IMPORT_GRANT_TTL_MS = 5 * 60 * 1000

export type ImportFileIdentityProvider = (filePath: string) => ImportSourceFileIdentity

function defaultFileIdentity(filePath: string): ImportSourceFileIdentity {
  const canonicalLocation = realpathSync.native(filePath)
  const stats = statSync(canonicalLocation, { bigint: true })
  return {
    canonicalLocation,
    ...(stats.ino === 0n
      ? {}
      : { fileIdentity: `dev:${stats.dev.toString()}:ino:${stats.ino.toString()}` }),
  }
}

function text(zhCNText: string, enUSText: string, jaJPText: string): string {
  return mainText(app.getLocale(), zhCNText, enUSText, jaJPText)
}

function selectedFileIdentity(fileIdentity: ImportFileIdentityProvider, filePath: string): ImportSourceFileIdentity {
  try {
    return fileIdentity(filePath)
  } catch (error) {
    const errno = (error as NodeJS.ErrnoException).code
    throw errno === 'EPERM' || errno === 'EACCES' ? new Error('SECURE_FS_OPEN_FAILED') : error
  }
}

function tooLargeForRemainingTotal(error: unknown, remainingBytes: number): unknown {
  return remainingBytes < MAX_TEXT_BYTES && error instanceof Error && error.message === 'SECURE_FS_FILE_TOO_LARGE'
    ? new Error('IMPORT_SOURCE_BYTES_EXCEEDED')
    : error
}

type SelectionCopy = { key: MessageKey; params?: NoteParams }

const FIXED_SELECTION_COPY: Record<string, SelectionCopy['key']> = {
  EPUB_DRM_UNSUPPORTED: 'error.epubDrmUnsupported',
  EPUB_EXPANSION_LIMIT: 'error.epubExpansionLimit',
  EPUB_INVALID_ARCHIVE: 'error.epubInvalidArchive',
}

function selectionCopy(error: unknown, limits: ImportResourceLimits): SelectionCopy | undefined {
  const code = error instanceof Error ? error.message : ''
  const duplicate = /^AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:(\d+)$/u.exec(code)
  if (duplicate) return { key: 'error.authorManuscriptDuplicateChapter', params: { number: Number(duplicate[1]) } }
  if (code === 'IMPORT_SOURCE_COUNT_EXCEEDED') return { key: 'error.importSourceCountExceeded', params: { max: limits.maxSourceFiles } }
  if (code === 'IMPORT_SOURCE_BYTES_EXCEEDED') {
    const megabytes = limits.maxTotalBytes / (1024 * 1024)
    return Number.isInteger(megabytes)
      ? { key: 'error.importSourceBytesExceededMb', params: { megabytes } }
      : { key: 'error.importSourceBytesExceeded', params: { bytes: limits.maxTotalBytes } }
  }
  const readFailure = readFailureNote(error)
  if (readFailure) return readFailure
  if (code === 'IMPORT_CHAPTER_COUNT_EXCEEDED') return { key: 'error.importChapterCountExceeded', params: { max: limits.maxChapters } }
  return Object.hasOwn(FIXED_SELECTION_COPY, code) ? { key: FIXED_SELECTION_COPY[code] } : undefined
}

function importSelectionFailure(error: unknown, limits: ImportResourceLimits): WireFailure {
  const copy = selectionCopy(error, limits)
  if (copy) return { code: 'IMPORT_SOURCE_SELECTION_FAILED', note: wireNote(copy.key, copy.params) }
  const code = registeredErrorCode(error) as FailureCode | undefined
  if (code) return { code }
  console.error('[AI Novel IPC] dialog:select-novel-files 失败：', error)
  return { code: 'IMPORT_SOURCE_SELECTION_FAILED' }
}

function chineseNumToArabic(str: string): number {
  const map: Record<string, number> = {
    '零': 0, '一': 1, '二': 2, '三': 3, '四': 4,
    '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
    '十': 10, '百': 100, '千': 1000,
  }

  const n = parseInt(str)
  if (!isNaN(n)) return n

  let result = 0
  let current = 0
  for (const ch of str) {
    const val = map[ch]
    if (val === undefined) continue
    if (val >= 10) {
      if (current === 0) current = 1
      current *= val
      result += current
      current = 0
    } else {
      current = val
    }
  }
  return result + current
}

function extractChapterNumber(line: string): number {
  const cnMatch = line.match(/第([一二三四五六七八九十百千零\d]+)章/)
  if (cnMatch) return chineseNumToArabic(cnMatch[1])

  const enMatch = line.match(/Chapter\s+(\d+)/i)
  if (enMatch) return parseInt(enMatch[1])

  return 0
}

function isChapterHeading(line: string): boolean {
  const trimmed = line.trim()
  return CHAPTER_PATTERNS.some(re => re.test(trimmed))
}

function extractTitle(line: string): string {
  const trimmed = line.trim()
  for (const re of CHAPTER_PATTERNS) {
    const match = trimmed.match(re)
    if (match) {
      const title = match[match.length - 1]?.trim()
      if (title) return title
      return trimmed
    }
  }
  return trimmed
}

interface ParsedChapter {
  number: number
  title: string
  content: string
  wordCount: number
  contentFingerprint?: string
  contentSize?: number
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function sourceMediaType(displayName: string): string {
  const extension = path.extname(displayName).toLowerCase()
  if (extension === '.epub') return 'application/epub+zip'
  return extension === '.md' ? 'text/markdown' : 'text/plain'
}

function splitSingleFileContent(content: string, maxChapters: number): ParsedChapter[] {
  const lines = content.split('\n')
  const chapters: ParsedChapter[] = []
  let currentChapter: { headerLine: string; lines: string[] } | null = null
  let autoNumber = 0

  const appendChapter = (chapter: ParsedChapter) => {
    if (chapters.length >= maxChapters) {
      throw new Error('IMPORT_CHAPTER_COUNT_EXCEEDED')
    }
    chapters.push(chapter)
  }

  for (const line of lines) {
    if (isChapterHeading(line)) {
      if (currentChapter) {
        autoNumber++
        const num = extractChapterNumber(currentChapter.headerLine) || autoNumber
        const text = currentChapter.lines.join('\n').trim()
        if (text.length > 0) {
          appendChapter({
            number: num,
            title: extractTitle(currentChapter.headerLine),
            content: text,
            wordCount: countDraftUnits(text),
          })
        }
      }
      currentChapter = { headerLine: line, lines: [] }
    } else if (currentChapter) {
      currentChapter.lines.push(line)
    } else {
      if (!currentChapter) {
        currentChapter = { headerLine: line, lines: [] }
      }
    }
  }

  if (currentChapter) {
    autoNumber++
    const num = extractChapterNumber(currentChapter.headerLine) || autoNumber
    const text = currentChapter.lines.join('\n').trim()
    if (text.length > 0) {
      appendChapter({
        number: num,
        title: extractTitle(currentChapter.headerLine),
        content: text,
        wordCount: countDraftUnits(text),
      })
    }
  }

  return chapters
}

function hasChapterHeadings(content: string): boolean {
  const lines = content.split('\n')
  return lines.some(line => isChapterHeading(line))
}

export function registerImportController(
  fileSystem: WindowsSafeFileSystem = windowsSafeFileSystem,
  fileIdentity: ImportFileIdentityProvider = defaultFileIdentity,
  limitOverrides: Partial<ImportResourceLimits> = {},
  grantService: ExternalFileGrantService = externalFileGrants,
  inspectionStore: ImportInspectionStore = importInspectionStore,
  applicationSecret?: Buffer,
) {
  const limits: ImportResourceLimits = {
    ...DEFAULT_IMPORT_RESOURCE_LIMITS,
    ...limitOverrides,
  }
  for (const [key, value] of Object.entries(limits) as Array<[keyof ImportResourceLimits, number]>) {
    if (
      !Number.isSafeInteger(value)
      || value < 1
      || value > DEFAULT_IMPORT_RESOURCE_LIMITS[key]
    ) throw new Error('IMPORT_RESOURCE_LIMIT_INVALID')
  }
  handle('dialog:select-novel-files', async (
    event,
    request?: ImportPurpose | ImportNovelFileSelectionRequest,
    projectSession?: ProjectSessionContext,
  ) => {
    event.sender.once('destroyed', () => {
      grantService.revokeWebContents(event.sender.id)
      inspectionStore.revokeForWebContents(event.sender.id)
    })
    const structuredRequest = typeof request === 'object' && request !== null ? request : undefined
    const purpose: ImportPurpose = typeof request === 'string' ? request : (structuredRequest?.purpose ?? 'reference')
    let frozenProject: { rootPath: string; session: ProjectSessionContext } | undefined
    let responseLocale = structuredRequest?.locale
    const assertFrozenProject = () => {
      if (!frozenProject) return
      const active = projectAccess.assertCurrentProjectContext(
        frozenProject.session,
        getCurrentProjectPath(),
      )
      assertRequiredExpectedProjectPath(active.rootPath, frozenProject.rootPath)
    }
    try {
      if (purpose !== 'reference' && purpose !== 'author-manuscript') throw new Error('IMPORT_PURPOSE_INVALID')
      if (structuredRequest) {
        const active = projectAccess.assertCurrentProjectContext(projectSession, getCurrentProjectPath())
        assertRequiredExpectedProjectPath(active.rootPath, structuredRequest.expectedProjectPath)
        frozenProject = {
          rootPath: active.rootPath,
          session: Object.freeze({ ...projectSession }) as ProjectSessionContext,
        }
      }
      const result = await showOpenDialogInLastDirectory('import-source', {
        title: purpose === 'author-manuscript'
          ? text('选择作者原稿文件', 'Choose author manuscript files', '作者の原稿ファイルを選択')
          : text('选择参考小说文件', 'Choose reference novel files', '参考小説のファイルを選択'),
        filters: [
          { name: text('小说文件', 'Novel files', '小説ファイル'), extensions: ['txt', 'md', 'text', 'epub'] },
          { name: text('所有文件', 'All files', 'すべてのファイル'), extensions: ['*'] },
        ],
        properties: ['openFile', 'multiSelections'],
      })
      assertFrozenProject()
      if (result.canceled || result.filePaths.length === 0) return null
      inspectionStore.revokeForWebContents(event.sender.id)
      if (result.filePaths.length > limits.maxSourceFiles) {
        throw new Error('IMPORT_SOURCE_COUNT_EXCEEDED')
      }

      let selectedBytes = 0
      const selected = result.filePaths.map(filePath => {
        const identity = selectedFileIdentity(fileIdentity, filePath)
        const selectedSize = statSync(identity.canonicalLocation).size
        if (!Number.isSafeInteger(selectedSize) || selectedSize < 0) {
          throw new Error('IMPORT_SOURCE_SIZE_INVALID')
        }
        if (selectedSize > limits.maxTotalBytes - selectedBytes) {
          throw new Error('IMPORT_SOURCE_BYTES_EXCEEDED')
        }
        selectedBytes += selectedSize
        return { filePath, identity, displayName: path.basename(filePath), selectedSize }
      }).sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-CN', { numeric: true }))
      const encodedIdentities = ImportSourceIdentityRepository.encodeSources(
        selected.map(source => source.identity),
        purpose,
        applicationSecret ?? loadApplicationImportSourceSecret(),
      )
      const parsingContext = structuredRequest?.purpose === 'reference'
        ? (() => {
            assertFrozenProject()
            const projectDb = getProjectDb()
            if (!projectDb) throw new Error('PROJECT_NOT_OPEN')
            return projectDb.transaction(() => {
              const resolvedIdentity = ImportSourceIdentityRepository.resolveEncodedSources(
                encodedIdentities,
                structuredRequest.purpose,
                applicationSecret ?? loadApplicationImportSourceSecret(),
              )
              const parsingRun = ImportRunRepository.beginParsing({
                runId: structuredRequest.runId,
                purpose: structuredRequest.purpose,
                sourceFingerprint: resolvedIdentity.sourceFingerprint,
                sourceIds: resolvedIdentity.sourceIds,
                sourceFingerprints: resolvedIdentity.sourceFingerprints,
                legacySourceFingerprints: resolvedIdentity.legacySourceFingerprints,
                legacyCollectionFingerprint: resolvedIdentity.legacyCollectionFingerprint,
                sourceDisplay: selected.map(source => ({
                  displayName: source.displayName,
                  mediaType: sourceMediaType(source.displayName),
                  size: source.selectedSize,
                })),
                locale: structuredRequest.locale,
              })
              if (parsingRun.totalContentSize > limits.maxTotalBytes - selectedBytes) {
                throw new Error('IMPORT_SOURCE_BYTES_EXCEEDED')
              }
              return { resolvedIdentity, parsingRun }
            })()
          })()
        : undefined
      const resolvedIdentity = parsingContext?.resolvedIdentity
      const parsingRun = parsingContext?.parsingRun
      responseLocale = parsingRun?.locale ?? responseLocale

      let chapterCount = parsingRun?.completedChapters ?? 0
      const sources: Array<{
        locationAliasDigest: string
        fileAliasDigest?: string
        displayName: string
        mediaType: string
        size: number
      }> = []
      let consumedBytes = parsingRun?.totalContentSize ?? 0

      const reserveSourceBytes = (content: string): number => {
        const contentBytes = Buffer.byteLength(content, 'utf8')
        if (contentBytes > limits.maxTotalBytes - consumedBytes) {
          throw new Error('IMPORT_SOURCE_BYTES_EXCEEDED')
        }
        consumedBytes += contentBytes
        return contentBytes
      }

      const appendChapters = (chapters: ParsedChapter[]) => {
        if (chapters.length > limits.maxChapters - chapterCount) {
          throw new Error('IMPORT_CHAPTER_COUNT_EXCEEDED')
        }
        chapterCount += chapters.length
      }

      const inspectedChapters: Array<ParsedChapter & { sourceIndex: number; sourceChapterNumber: number }> = []
      let emptySourceFound = false
      let titleOnlySourceFound = false
      for (let sourceIndex = 0; sourceIndex < selected.length; sourceIndex++) {
        const source = selected[sourceIndex]
        const encoded = encodedIdentities[sourceIndex]
        const opaqueSourceId = resolvedIdentity?.sourceIds[sourceIndex]
        assertFrozenProject()
        if (parsingRun && opaqueSourceId
          && ImportRunRepository.parsedSourceStatus(parsingRun.id, opaqueSourceId) === 'completed') {
          continue
        }
        let grantId = ''
        const remainingBytes = limits.maxTotalBytes - consumedBytes
        try {
          const grant = grantService.issueFile({
            webContentsId: event.sender.id,
            filePath: source.filePath,
            operations: ['read'],
            ttlMs: IMPORT_GRANT_TTL_MS,
            maxUses: 1,
          })
          grantId = grant.grantId
          const capability = grantService.resolve({
            grantId,
            webContentsId: event.sender.id,
            operation: 'read',
          })
          const sourceFileName = source.displayName
          const isEpub = path.extname(sourceFileName).toLowerCase() === '.epub'
          let parsed: ParsedChapter[]
          let contentBytes: number
          let content = ''
          if (isEpub) {
            const archive = await fileSystem.readBytes(capability, remainingBytes)
            assertFrozenProject()
            const extracted = await extractEpubChapters(archive, {
              maxEntries: EPUB_MAX_ARCHIVE_ENTRIES,
              maxEntryBytes: Math.min(EPUB_MAX_ENTRY_BYTES, remainingBytes),
              maxExtractedBytes: Math.min(EPUB_MAX_EXTRACTED_BYTES, remainingBytes),
            })
            contentBytes = reserveSourceBytes(extracted.map(chapter => chapter.content).join(''))
            parsed = extracted.flatMap((chapter, index) => {
              if (hasChapterHeadings(chapter.content)) {
                return splitSingleFileContent(
                  chapter.content,
                  limits.maxChapters - chapterCount,
                )
              }
              return [{
                number: index + 1,
                title: chapter.title,
                content: chapter.content,
                wordCount: countDraftUnits(chapter.content),
              }]
            })
          } else {
            content = await fileSystem.readText(capability, remainingBytes)
            assertFrozenProject()
            contentBytes = reserveSourceBytes(content)
            content = content.trim()
            if (!content) {
              emptySourceFound = true
              if (parsingRun && opaqueSourceId) {
                assertFrozenProject()
                ImportRunRepository.failParsedSource(parsingRun.id, opaqueSourceId, {
                  code: 'IMPORT_SOURCE_SELECTION_FAILED', note: wireNote('error.importSelectionEmpty'),
                })
              }
              continue
            }
            parsed = hasChapterHeadings(content)
              ? splitSingleFileContent(content, limits.maxChapters - chapterCount)
              : [{
                  number: extractChapterNumber(path.basename(sourceFileName, path.extname(sourceFileName))) || 1,
                  title: path.basename(sourceFileName, path.extname(sourceFileName)),
                  content,
                  wordCount: countDraftUnits(content),
                }]
          }
          sources.push({
            ...encoded,
            displayName: sourceFileName,
            mediaType: sourceMediaType(sourceFileName),
            size: contentBytes,
          })
          if (parsed.length === 0) {
            titleOnlySourceFound = true
            if (parsingRun && opaqueSourceId) {
              assertFrozenProject()
              ImportRunRepository.failParsedSource(parsingRun.id, opaqueSourceId, {
                code: 'IMPORT_SOURCE_SELECTION_FAILED', note: wireNote('error.importSelectionTitleOnly'),
              })
            }
            continue
          }
          appendChapters(parsed)
          const usedLocalNumbers = new Set<number>()
          let nextLocalNumber = 1
          const firstInspectedChapter = inspectedChapters.length
          for (const chapter of parsed) {
            let sourceChapterNumber = chapter.number
            if (!Number.isSafeInteger(sourceChapterNumber) || sourceChapterNumber < 1 || usedLocalNumbers.has(sourceChapterNumber)) {
              while (usedLocalNumbers.has(nextLocalNumber)) nextLocalNumber++
              sourceChapterNumber = nextLocalNumber
            }
            usedLocalNumbers.add(sourceChapterNumber)
            inspectedChapters.push({ ...chapter, sourceIndex, sourceChapterNumber })
          }
          if (parsingRun && opaqueSourceId) {
            const sourceChapters: ImportRunChapterInput[] = parsed.map((chapter, index) => {
              const persisted = inspectedChapters[firstInspectedChapter + index]
              const sourceChapterNumber = persisted?.sourceChapterNumber ?? chapter.number
              return {
                number: sourceChapterNumber,
                sourceChapterNumber,
                title: chapter.title,
                content: chapter.content,
                contentFingerprint: sha256(chapter.content),
                contentSize: Buffer.byteLength(chapter.content, 'utf8'),
              }
            })
            assertFrozenProject()
            ImportRunRepository.commitParsedSource(parsingRun.id, opaqueSourceId, sourceChapters)
          }
          content = ''
        } catch (caught) {
          const error = tooLargeForRemainingTotal(caught, remainingBytes)
          const projectStillCurrent = ignoreFailureSync('Failed to confirm the import project is still current', () => {
            assertFrozenProject()
            return true
          }) ?? false
          if (projectStillCurrent && parsingRun && opaqueSourceId
            && ImportRunRepository.parsedSourceStatus(parsingRun.id, opaqueSourceId) !== 'completed') {
            assertFrozenProject()
            ImportRunRepository.failParsedSource(parsingRun.id, opaqueSourceId, importSelectionFailure(error, limits))
          }
          throw error
        } finally {
          if (grantId) grantService.revoke(grantId)
        }
      }

      if (emptySourceFound || titleOnlySourceFound) {
        const key = emptySourceFound ? 'error.importSelectionEmpty' : 'error.importSelectionTitleOnly'
        return { success: false, failure: { code: 'IMPORT_SOURCE_SELECTION_FAILED', note: wireNote(key) }, locale: responseLocale }
      }

      if (parsingRun) {
        assertFrozenProject()
        return { success: true, preparation: ImportRunRepository.finalizeParsing(parsingRun.id) }
      }

      const numbered = inspectedChapters.map((ch, idx) => ({
        ...ch,
        number: purpose === 'author-manuscript' ? ch.number : idx + 1,
        contentFingerprint: sha256(ch.content),
        contentSize: Buffer.byteLength(ch.content, 'utf8'),
      }))
      if (purpose === 'author-manuscript') {
        const seen = new Set<number>()
        for (const chapter of numbered) {
          if (!Number.isSafeInteger(chapter.number) || chapter.number < 1 || seen.has(chapter.number)) {
            throw new Error(`AUTHOR_MANUSCRIPT_DUPLICATE_CHAPTER:${chapter.number}`)
          }
          seen.add(chapter.number)
        }
      }

      return {
        success: true,
        inspection: inspectionStore.create({ webContentsId: event.sender.id, purpose, sources, chapters: numbered }),
      }
    } catch (error) {
      inspectionStore.revokeForWebContents(event.sender.id)
      return { success: false, failure: importSelectionFailure(error, limits), locale: responseLocale }
    }
  })
}
