import { ignoreFailureSync } from '../../src/shared/ignore-failure'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC_HANDLER_FAILED, importFailureRecord, registeredErrorCode, wireNote } from '../../src/i18n/app-errors'
import { failureCode, type WireFailure } from '../../src/shared/failure'
import { isProjectSessionContext } from '../../src/shared/project-session-context'
import { handle } from '../ipc/handle'
import { closeProjectDatabase, getCurrentProjectPath, getProjectDb } from '../database'
import { stopPortableExports } from '../services/portable-export-host'
import type { MainGenerationRunHandle } from '../../src/services/generation/generation-runtime'
import { assertGenerationSourcesCurrent, assertGenerationSynopsisCommit, commitGenerationPlotOutlineAuthorEdit, commitGenerationBlueprintAuthorEdit, assertImportGenerationSourcesCurrent, openCurrentGenerationOwner, recordGenerationDirectoryCommit, recordGenerationPlotOutlineCommit, withGenerationAgentChildEffect } from './generation-controller'
import { projectAccess } from '../services/project-access'
import { getProjectDataRoot } from '../services/project-data-locator'
import { readPortableCurrentAuthority } from '../services/portable-current-authority'
import { currentDerivedCharacterFields } from '../services/current-character-projection'
import { assertRequiredExpectedProjectPath } from '../utils/project-context'

import {
  ProjectCoreRepository,
  ProjectCoreData,
  type ProjectCoreSynopsisCommitRequest,
} from '../repositories/project-core-repository'
import { ProjectClearRepository, ProjectClearOptions } from '../repositories/project-clear-repository'
import {
  BlueprintRepository,
  BlueprintData,
  type BlueprintRangeCommitRequest,
} from '../repositories/blueprint-repository'
import { CharacterRepository } from '../repositories/character-repository'
import { commitAuthorCharacterRoster } from '../services/character-roster-author'
import { readCharacterContinuityTimeline } from '../repositories/character-continuity-repository'
import { CharacterRosterRepository } from '../repositories/character-roster-repository'
import type { CharacterRosterCommitRequest } from '../../src/shared/character-roster'
import type { AiSources } from '../../src/shared/novel-config-ai-sources'
import type { BlueprintForPreflight } from '../../src/shared/consistency-preflight'
import { DraftRepository } from '../repositories/draft-repository'
import { validateEditorInlineInput } from '../services/editor-inline-generation'
import { countDraftUnits } from '../../src/shared/draft-units'
import type { DraftSourceDependency } from '../../src/shared/draft-source-dependency'
import { FinalizedDraftImportRepository } from '../repositories/finalized-draft-import-repository'
import { FinalizationRepository } from '../repositories/finalization-repository'
import type { FinalizedDraftImportRequest } from '../../src/shared/finalized-draft-import'
import { ImportGlobalFactsRepository } from '../repositories/import-global-facts-repository'
import type { ImportGlobalFactsRequest } from '../../src/shared/import-global-facts'
import { ImportRunRepository } from '../repositories/import-run-repository'
import { importRunFailureOf } from './import-run-failure'
import type {
  ImportRunExecutionLease,
  ImportRunPrepareEffectReceiptRequest,
  ImportRunPrepareFromInspectionRequest,
  ImportRunStage,
} from '../../src/shared/import-run'
import {
  AUTHOR_IMPORT_PREVIEW_STALE,
  isImportRunDirectCheckpointStage,
} from '../../src/shared/import-run'
import { ImportSourceIdentityRepository } from '../repositories/import-source-identity-repository'
import { importInspectionStore } from '../services/import-inspection-store'
import { loadApplicationImportSourceSecret } from '../services/import-source-identity-secret'
import { RevisionRepository } from '../repositories/revision-repository'
import { ReviewRepository } from '../repositories/review-repository'
import { ReviewCycleRepository } from '../repositories/review-cycle-repository'
import type { ExpectedDraftSource, ProjectSessionContext } from '../../src/shared/ipc-channels'
import { PostProcessRepository } from '../repositories/post-process-repository'

import { LLMHistoryRepository } from '../repositories/llm-repository'
import { SummaryRepository } from '../repositories/summary-repository'
import { ConsistencyExemptionRepository } from '../repositories/consistency-exemption-repository'
import { NarrativeThreadRepository } from '../repositories/narrative-thread-repository'
import { PlotTreeRepository } from '../repositories/plot-tree-repository'
import { RecoveryCandidateRepository } from '../repositories/recovery-candidate-repository'
import { recordWriting } from '../services/writing-stats-ledger'
import type { RecoveryCandidateRecordInput } from '../../src/shared/recovery-candidate'

type ProjectDatabaseHandler = (event: unknown, ...args: never[]) => unknown

const MUTATING_DATABASE_CHANNELS = new Set([
  'db:close',
  'db:project-core-update',
  'db:project-core-commit-generated',
  'db:project-core-synopsis-commit',
  'db:import-global-facts-commit',
  'db:project-clear-generated-data',
  'db:import-run-prepare-inspection',
  'db:import-run-finalize-parsing',
  'db:import-run-start-resume',
  'db:import-run-effect-receipt-prepare',
  'db:import-run-effect-receipt-commit',
  'db:import-run-renew-execution',
  'db:import-run-restart',
  'db:import-run-request-cancel',
  'db:import-run-cancel-at-boundary',
  'db:import-run-complete-batch',
  'db:import-run-advance-stage',
  'db:import-run-fail',
  'db:import-run-complete',
  'db:blueprint-upsert',
  'db:blueprint-upsert-many',
  'db:blueprint-commit-range',
  'db:blueprint-character-sync-complete',
  'db:blueprint-update-notes',
  'db:blueprint-delete',
  'db:blueprint-clear-all',
  'db:character-roster-commit',
  'db:draft-import-finalized-batch',
  'db:draft-create',
  'db:draft-update-status',
  'db:draft-update-content',
  'db:annotation-commit',
  'db:draft-delete',
  'db:recovery-candidate-record',
  'db:recovery-candidate-update',
  'db:recovery-candidate-resolve',
  'db:finalization-link-knowledge-document',
  'db:revision-merge',
  'db:revision-mark-discarded',
  'db:review-create',
  'db:consistency-exemption-save',
  'db:consistency-exemption-revoke',
  'db:continuity-save-finalized',
  'db:post-process-create-run',
  'db:post-process-mark-step-ok',
  'db:post-process-mark-step-failed',
  'db:narrative-thread-plan-create',
  'db:narrative-thread-plan-update',
  'db:narrative-thread-plan-delete',
  'db:narrative-thread-event-confirm',
  'db:narrative-thread-assignment-set',
  'db:narrative-thread-assignment-remove',
  'db:plot-tree-clear',
])

function withoutSessionContext(args: unknown[]): [ProjectSessionContext | undefined, unknown[]] {
  const candidate = args.at(-1)
  return isProjectSessionContext(candidate) ? [candidate, args.slice(0, -1)] : [undefined, args]
}

async function inProjectSession(handler: ProjectDatabaseHandler, event: unknown, context: ProjectSessionContext | undefined, args: unknown[]): Promise<unknown> {
  projectAccess.assertCurrentProjectContext(context, getCurrentProjectPath())
  return await (handler as (event: unknown, ...handlerArgs: unknown[]) => unknown)(event, ...args)
}

function registerMigratedDatabaseHandler(channel: string, handler: ProjectDatabaseHandler, writeFailed: WireFailure): void {
  handle(channel, async (event, ...received: unknown[]) => {
    try {
      return await inProjectSession(handler, event, ...withoutSessionContext(received))
    } catch (error) {
      if (!MUTATING_DATABASE_CHANNELS.has(channel)) throw error
      const code = failureCode(registeredErrorCode(error))
      if (!code) console.error(`[AI Novel IPC] ${channel} 失败:`, error)
      return { success: false, failure: code ? { code } : writeFailed }
    }
  })
}

export function registerDatabaseController() {
  const unexplained = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, { code: IPC_HANDLER_FAILED }),
  }
  const projectCore = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'PROJECT_CORE_WRITE_FAILED',
      note: wireNote('error.projectCoreWriteFailed'),
    }),
  }

  unexplained.handle('db:close', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const lease = projectAccess.captureCurrentSession()
    await stopPortableExports(lease?.rootPath ?? getCurrentProjectPath()!)
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    if (lease) projectAccess.assertCurrentSession(lease)
    closeProjectDatabase()
    projectAccess.invalidateCurrentSession()
    return { success: true }
  })

  projectCore.handle('db:project-core-get', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ProjectCoreRepository.get()
  })

  projectCore.handle('db:project-core-update', async (
    _event,
    data: Partial<ProjectCoreData>,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    ProjectCoreRepository.update(data)
    return { success: true }
  })

  projectCore.handle('db:project-core-commit-generated', async (
    _event, request: { data: Partial<ProjectCoreData>; aiSources?: AiSources; generationRunHandle: MainGenerationRunHandle }, expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const database = getProjectDb()
    if (!database || !request.generationRunHandle) throw new Error('GENERATION_OWNER_REQUIRED')
    database.transaction(() => withGenerationAgentChildEffect(request.generationRunHandle, () => {
      assertGenerationSourcesCurrent(request.generationRunHandle)
      ProjectCoreRepository.update(request.data)
      if (request.aiSources) ProjectCoreRepository.setAiSources(request.aiSources)
    })).immediate()
    return { success: true }
  })

  projectCore.handle('db:project-core-synopsis-commit', async (
    _event,
    request: ProjectCoreSynopsisCommitRequest,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    if (Object.hasOwn(request, 'authorRecovery')) {
      const database = getProjectDb()
      if (!database) throw new Error('GENERATION_DATABASE_NOT_READY')
      const receipt = database.transaction(() => commitGenerationPlotOutlineAuthorEdit(request)).immediate()
      return { success: true, receipt }
    }
    const commit = () => {
      const handle = request.generationRunHandle
      const committed = handle && assertGenerationSynopsisCommit(handle, request.synopsis, request.expected) || ProjectCoreRepository.commitSynopsis(request)
      if (committed && handle) recordGenerationPlotOutlineCommit(handle)
      return committed
    }
    const database = getProjectDb()
    if (request.generationRunHandle && !database) throw new Error('GENERATION_DATABASE_NOT_READY')
    if (!(request.generationRunHandle ? database!.transaction(() => withGenerationAgentChildEffect(request.generationRunHandle!, commit)).immediate() : commit())) {
      return { success: false, failure: { code: 'PROJECT_CORE_SYNOPSIS_CHANGED' } }
    }
    return { success: true }
  })

  const importRuns = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'IMPORT_RUN_CHECK_FAILED',
      note: wireNote('error.importRunCheckFailedUncoded'),
    }),
  }

  importRuns.handle('db:import-global-facts-commit', async (
    _event,
    request: ImportGlobalFactsRequest,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, receipt: ImportGlobalFactsRepository.commit(request) }
  })

  registerMigratedDatabaseHandler('db:project-clear-generated-data', async (
    _event,
    options: ProjectClearOptions,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const session = projectAccess.captureCurrentSession()
    const result = ProjectClearRepository.clearGeneratedData(options,
      session ? { projectId: session.projectId, epoch: session.leaseId } : undefined)
    return { success: true, ...result }
  }, { code: 'PROJECT_CLEAR_FAILED', note: wireNote('error.projectClearFailed') })

  importRuns.handle('db:import-run-prepare-inspection', async (
    event,
    request: ImportRunPrepareFromInspectionRequest,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const webContentsId = (event as IpcMainInvokeEvent).sender.id
    const inspected = importInspectionStore.peek(request.inspectionId, webContentsId, request.purpose)
    if (request.purpose === 'author-manuscript') {
      const preview = FinalizedDraftImportRepository.preview(inspected.chapters.map(chapter => ({
        chapterNumber: chapter.number,
        title: chapter.title,
        content: chapter.content,
        wordCount: chapter.wordCount,
      })))
      if (
        preview.authorityFingerprint !== request.authorityFingerprint
        || preview.manifestFingerprint !== request.manifestFingerprint
      ) return { success: false as const, failure: { code: AUTHOR_IMPORT_PREVIEW_STALE } }
    }
    const inspection = importInspectionStore.consume(request.inspectionId, webContentsId)
    const sourceIdentity = ImportSourceIdentityRepository.resolveEncodedSources(
      inspection.sources.map(source => ({
        locationAliasDigest: source.locationAliasDigest,
        fileAliasDigest: source.fileAliasDigest,
      })),
      request.purpose,
      loadApplicationImportSourceSecret(),
    )
    const sourceDisplay = inspection.sources.map(source => ({
      displayName: source.displayName,
      mediaType: source.mediaType,
      size: source.size,
    }))
    if (request.purpose === 'author-manuscript') {
      return {
        success: true as const,
        preparation: ImportRunRepository.prepare({
          runId: request.runId,
          purpose: request.purpose,
          sourceFingerprint: sourceIdentity.sourceFingerprint,
          sourceIds: sourceIdentity.sourceIds,
          sourceFingerprints: sourceIdentity.sourceFingerprints,
          sourceDisplay,
          locale: request.locale,
          authorityFingerprint: request.authorityFingerprint,
          expectedManifestFingerprint: request.manifestFingerprint,
          authorInference: request.authorInference === true,
          chapters: inspection.chapters,
        }),
      }
    }
    const parsingRun = ImportRunRepository.beginParsing({
      runId: request.runId,
      purpose: request.purpose,
      sourceFingerprint: sourceIdentity.sourceFingerprint,
      sourceIds: sourceIdentity.sourceIds,
      sourceFingerprints: sourceIdentity.sourceFingerprints,
      legacySourceFingerprints: sourceIdentity.legacySourceFingerprints,
      legacyCollectionFingerprint: sourceIdentity.legacyCollectionFingerprint,
      sourceDisplay,
      locale: request.locale,
    })
    for (let sourceIndex = 0; sourceIndex < sourceIdentity.sourceIds.length; sourceIndex++) {
      const sourceId = sourceIdentity.sourceIds[sourceIndex]!
      const chapters = inspection.chapters
        .filter(chapter => chapter.sourceIndex === sourceIndex)
        .map(chapter => ({
          number: chapter.sourceChapterNumber,
          sourceChapterNumber: chapter.sourceChapterNumber,
          title: chapter.title,
          content: chapter.content,
          contentFingerprint: chapter.contentFingerprint,
          contentSize: chapter.contentSize,
        }))
      try {
        ImportRunRepository.commitParsedSource(parsingRun.id, sourceId, chapters)
      } catch (error) {
        ImportRunRepository.failParsedSource(parsingRun.id, sourceId, importRunFailureOf(error))
        throw error
      }
    }
    return { success: true, preparation: ImportRunRepository.finalizeParsing(parsingRun.id) }
  })

  importRuns.handle('db:import-run-finalize-parsing', async (
    _event,
    runId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, preparation: ImportRunRepository.finalizeParsing(runId) }
  })

  importRuns.handle('db:import-run-author-preview', async (
    event,
    inspectionId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const inspection = importInspectionStore.peek(
      inspectionId,
      (event as IpcMainInvokeEvent).sender.id,
      'author-manuscript',
    )
    return FinalizedDraftImportRepository.preview(inspection.chapters.map(chapter => ({
      chapterNumber: chapter.number,
      title: chapter.title,
      content: chapter.content,
      wordCount: chapter.wordCount,
    })))
  })

  importRuns.handle('db:import-run-get', async (_event, runId: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ImportRunRepository.get(runId)
  })

  importRuns.handle('db:import-run-list-resumable', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ImportRunRepository.listResumable()
  })

  importRuns.handle('db:import-run-list-chapters', async (
    _event,
    runId: string,
    afterChapterNumber: number,
    limit: number,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ImportRunRepository.listChapterBatch(runId, { afterChapterNumber, limit })
  })

  importRuns.handle('db:import-run-effect-receipt-get', async (
    _event,
    runId: string,
    stage: ImportRunStage,
    batchId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ImportRunRepository.getEffectReceipt(runId, stage, batchId)
  })

  importRuns.handle('db:import-run-effect-receipt-prepare', async (
    _event,
    request: ImportRunPrepareEffectReceiptRequest,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, receipt: ImportRunRepository.prepareEffectReceipt(request, execution, Date.now(), assertImportGenerationSourcesCurrent) }
  })

  importRuns.handle('db:import-run-effect-receipt-commit', async (
    _event,
    runId: string,
    stage: ImportRunStage,
    batchId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, result: ImportRunRepository.commitEffectReceipt(runId, stage, batchId, execution, Date.now(), (handle, slot) => assertImportGenerationSourcesCurrent(handle, slot, true)) }
  })

  importRuns.handle('db:import-run-start-resume', async (
    _event,
    runId: string,
    owner: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    openCurrentGenerationOwner()
    return { success: true, start: ImportRunRepository.startOrResume(runId, owner, Date.now(), undefined, (handle, slot) => assertImportGenerationSourcesCurrent(handle, slot, true)) }
  })

  importRuns.handle('db:import-run-renew-execution', async (
    _event,
    runId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, execution: ImportRunRepository.renewExecution(runId, execution) }
  })

  importRuns.handle('db:import-run-restart', async (
    _event,
    runId: string,
    nextRunId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, run: ImportRunRepository.restart(runId, nextRunId) }
  })

  importRuns.handle('db:import-run-request-cancel', async (
    _event,
    runId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, run: ImportRunRepository.requestCancel(runId, execution) }
  })

  importRuns.handle('db:import-run-cancel-at-boundary', async (
    _event,
    runId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, run: ImportRunRepository.cancelAtBoundary(runId, execution) }
  })

  importRuns.handle('db:import-run-complete-batch', async (
    _event,
    runId: string,
    stage: ImportRunStage,
    batchId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    if (!isImportRunDirectCheckpointStage(stage)) throw new Error('IMPORT_RUN_CHECKPOINT_STAGE_INVALID')
    return { success: true, ...ImportRunRepository.completeBatch(runId, stage, batchId, execution) }
  })

  importRuns.handle('db:import-run-advance-stage', async (
    _event,
    runId: string,
    completedStage: ImportRunStage,
    nextStage: ImportRunStage,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, run: ImportRunRepository.advanceStage(runId, completedStage, nextStage, execution) }
  })

  importRuns.handle('db:import-run-fail', async (
    _event,
    runId: string,
    stage: ImportRunStage,
    failure: unknown,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const record = importFailureRecord(failure) ?? { code: 'IMPORT_RUN_FAILED' }
    return { success: true, run: ImportRunRepository.fail(runId, stage, record, execution) }
  })

  importRuns.handle('db:import-run-complete', async (
    _event,
    runId: string,
    execution: ImportRunExecutionLease,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, run: ImportRunRepository.complete(runId, execution) }
  })

  const blueprints = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'BLUEPRINT_WRITE_FAILED',
      note: wireNote('error.blueprintWriteFailed'),
    }),
  }

  blueprints.handle('db:blueprint-get-all', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return BlueprintRepository.getAll()
  })

  blueprints.handle('db:blueprint-get', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return BlueprintRepository.getByChapter(chapterNumber)
  })

  blueprints.handle('db:blueprint-upsert', async (_event, data: BlueprintData, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    BlueprintRepository.upsert(data)
    return { success: true }
  })

  blueprints.handle('db:blueprint-upsert-many', async (_event, items: BlueprintData[], expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    BlueprintRepository.upsertMany(items)
    return { success: true }
  })

  blueprints.handle('db:blueprint-commit-range', async (
    _event,
    request: BlueprintRangeCommitRequest,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    if (request.authorRecovery) {
      const database = getProjectDb()
      if (!database) throw new Error('GENERATION_DATABASE_NOT_READY')
      return { success: true, receipt: database.transaction(() => commitGenerationBlueprintAuthorEdit(request)).immediate() }
    }
    if (!request.generationRunHandle) return { success: true, receipt: BlueprintRepository.commitRange(request) }
    const database = getProjectDb(), requested = request.generationRequestedRange ?? { startChapter: request.startChapter, endChapter: request.endChapter }
    if (!database) throw new Error('GENERATION_DATABASE_NOT_READY')
    if (!Number.isSafeInteger(requested.startChapter) || !Number.isSafeInteger(requested.endChapter)
      || requested.startChapter !== request.startChapter || requested.endChapter < request.endChapter || requested.endChapter - requested.startChapter >= 10000)
      throw new Error('GENERATION_DIRECTORY_RANGE_INVALID')
    const commit = () => {
      const committed = BlueprintRepository.commitRange(request, () => assertGenerationSourcesCurrent(request.generationRunHandle!, requested))
      return { ...committed, generationProgress: recordGenerationDirectoryCommit(request.generationRunHandle!, requested, committed) }
    }
    const receipt = database.transaction(() => BlueprintRepository.getCommittedRangeOperation(request.operationId)
      ? commit() : withGenerationAgentChildEffect(request.generationRunHandle!, commit)).immediate()
    return { success: true, receipt }
  })

  const roster = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'CHARACTER_ROSTER_WRITE_FAILED',
      note: wireNote('error.characterRosterWriteFailed'),
    }),
  }

  roster.handle('db:blueprint-character-sync-list-pending', async (
    _event,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return BlueprintRepository.listPendingCharacterSyncOperations()
  })

  roster.handle('db:blueprint-character-sync-get', async (
    _event,
    operationId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return BlueprintRepository.getCharacterSyncOperation(operationId)
  })

  roster.handle('db:blueprint-character-sync-complete', async (
    _event,
    operationId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return {
      success: true,
      operation: BlueprintRepository.completeCharacterSyncOperation(operationId),
    }
  })

  unexplained.handle('db:blueprint-update-notes', async (_event, _chapterNumber: number, _notes: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    throw new Error('GENERATION_FINALIZATION_ADMISSION_REQUIRED')
  })

  blueprints.handle('db:blueprint-delete', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    BlueprintRepository.delete(chapterNumber)
    return { success: true }
  })

  blueprints.handle('db:blueprint-clear-all', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    BlueprintRepository.clearAll()
    return { success: true }
  })

  roster.handle('db:character-get-all', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return CharacterRepository.getAll()
  })

  const continuity = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'CONSISTENCY_EXEMPTION_WRITE_FAILED',
      note: wireNote('error.consistencyExemptionWriteFailed'),
    }),
  }

  continuity.handle('db:character-continuity-nodes', async (_event, characterIds: string[], expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const database = getProjectDb()
    if (!database) throw new Error('DB_NOT_OPEN')
    return SummaryRepository.readContinuityNodesForWriting(characterIds, database)
  })

  roster.handle('db:character-roster-read', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const roster = CharacterRosterRepository.read()
    const database = getProjectDb()
    const session = projectAccess.captureCurrentSession()
    let currentDerivedFields = {}
    if (database && session) {
      currentDerivedFields = ignoreFailureSync(`Failed to read derived character field proof for ${session.projectId}`, () => {
        const authority = readPortableCurrentAuthority({ database, projectStorageRoot: getProjectDataRoot(session.rootPath), projectId: session.projectId })
        return currentDerivedCharacterFields(database, session.projectId, authority?.originProjectId)
      }) ?? {}
    }
    return { ...roster, currentDerivedFields }
  })

  continuity.handle('db:character-continuity-timeline', async (_event, characterId: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const database = getProjectDb()
    if (!database) throw new Error('DB_NOT_OPEN')
    return readCharacterContinuityTimeline(database, characterId)
  })

  continuity.handle('db:blueprint-relationship-hints', async (_event, blueprints: BlueprintForPreflight[], expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return BlueprintRepository.committedRelationshipHints(blueprints)
  })

  continuity.handle('db:character-continuity-preflight-nodes', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const database = getProjectDb()
    if (!database) throw new Error('DB_NOT_OPEN')
    return SummaryRepository.readContinuityNodesForPreflight(database)
  })

  roster.handle('db:character-roster-commit', async (
    _event,
    request: CharacterRosterCommitRequest,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const authorDb = getProjectDb()
    if (!authorDb) throw new Error('PROJECT_NOT_OPEN')
    const authorSession = projectAccess.captureCurrentSession()
    if (!authorSession) throw new Error('CHARACTER_AUTHOR_SCOPE_REQUIRED')
    return { success: true, receipt: commitAuthorCharacterRoster(authorDb, request,
      { projectId: authorSession.projectId, epoch: authorSession.leaseId }, () => {
        projectAccess.assertCurrentSession(authorSession)
        assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
      }) }
  })

  const drafts = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'DRAFT_WRITE_FAILED',
      note: wireNote('error.draftWriteFailed'),
    }),
  }
  const importedDrafts = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, { code: IPC_HANDLER_FAILED }),
  }

  importedDrafts.handle('db:draft-import-finalized-batch', async (
    _event,
    request: FinalizedDraftImportRequest,
    expectedProjectPath: string,
  ) => {
    const currentProjectPath = getCurrentProjectPath()
    assertRequiredExpectedProjectPath(currentProjectPath, expectedProjectPath)
    if (!currentProjectPath) throw new Error('PROJECT_NOT_OPEN')
    return {
      success: true,
      receipt: FinalizedDraftImportRepository.commit(currentProjectPath, request),
    }
  })

  drafts.handle('db:draft-create', async (_event, params: {
    chapterNumber: number
    version: number
    source: 'write' | 'rewrite'
    content: string
    wordCount: number
    sourceDependencies?: DraftSourceDependency[]
  }, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const id = DraftRepository.create(params)
    if (params.source === 'write') recordWriting({ kind: 'ai-draft', key: `${projectAccess.captureCurrentSession()?.projectId}:draft:${id}`, content: params.content })
    return { success: true, id }
  })

  drafts.handle('db:draft-list', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.listByChapter(chapterNumber)
  })

  drafts.handle('db:draft-list-all', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.listAll()
  })

  drafts.handle('db:draft-get-meta', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getMeta(id)
  })

  drafts.handle('db:draft-get-full', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getFull(id)
  })

  drafts.handle('db:draft-get-latest', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getLatestByChapter(chapterNumber)
  })

  drafts.handle('db:draft-get-finalized', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getFinalizedByChapter(chapterNumber)
  })

  drafts.handle('db:draft-get-max-finalized-chapter', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getMaxFinalizedChapter()
  })

  drafts.handle('db:draft-authority-sequence', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return FinalizedDraftImportRepository.authoritySequence()
  })

  drafts.handle('db:draft-export-snapshot', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return FinalizationRepository.listAuthoritativeForExport()
  })

  drafts.handle('db:draft-export-authority-current', async (_event, receipt, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return FinalizationRepository.matchesAuthoritativeExportReceipt(receipt)
  })

  const retiredContinuity = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, { code: IPC_HANDLER_FAILED }),
  }

  retiredContinuity.handle('db:continuity-save-finalized', async (_event, _request, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    throw new Error('GENERATION_FINALIZATION_ADMISSION_REQUIRED')
  })

  continuity.handle('db:continuity-list-before', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return SummaryRepository.listFinalizedContinuityBefore(chapterNumber)
  })

  continuity.handle('db:continuity-read-source', async (_event, draftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return SummaryRepository.readFinalizedSource(draftId)
  })

  continuity.handle('db:consistency-exemption-list', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ConsistencyExemptionRepository.list()
  })

  continuity.handle('db:consistency-exemption-save', async (_event, stableFactKey: string, reason: string, chapterNumber: number | null, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    ConsistencyExemptionRepository.save(stableFactKey, reason, chapterNumber)
    return { success: true }
  })

  continuity.handle('db:consistency-exemption-revoke', async (_event, stableFactKey: string, chapterNumber: number | null, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    ConsistencyExemptionRepository.revoke(stableFactKey, chapterNumber)
    return { success: true }
  })

  const plotThreads = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'PLOT_THREAD_WRITE_FAILED',
      note: wireNote('error.plotThreadWriteFailed'),
    }),
  }

  plotThreads.handle('db:narrative-thread-list', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return NarrativeThreadRepository.list()
  })

  plotThreads.handle('db:narrative-thread-list-relevant', async (_event, context, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return NarrativeThreadRepository.listRelevantActive(context)
  })

  plotThreads.handle('db:narrative-thread-review-candidates', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return NarrativeThreadRepository.listReviewCandidates()
  })

  plotThreads.handle('db:narrative-thread-plan-create', async (_event, input, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, plan: NarrativeThreadRepository.createPlan(input) }
  })

  plotThreads.handle('db:narrative-thread-plan-update', async (_event, id: number, input, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, plan: NarrativeThreadRepository.updatePlan(id, input) }
  })

  plotThreads.handle('db:narrative-thread-plan-delete', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    NarrativeThreadRepository.deletePlan(id)
    return { success: true }
  })

  plotThreads.handle('db:narrative-thread-event-confirm', async (_event, input, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, event: NarrativeThreadRepository.confirmEvent(input) }
  })

  plotThreads.handle('db:narrative-thread-assignment-set', async (_event, input, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, threads: NarrativeThreadRepository.setAssignment(input) }
  })

  plotThreads.handle('db:narrative-thread-assignment-remove', async (
    _event, planId: number, chapterNumber: number, restoreEndChapter: number | null, expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, threads: NarrativeThreadRepository.removeAssignment(planId, chapterNumber, restoreEndChapter) }
  })

  plotThreads.handle('db:plot-tree-read', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return PlotTreeRepository.read()
  })

  plotThreads.handle('db:plot-tree-clear', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    PlotTreeRepository.clear()
    return { success: true }
  })

  drafts.handle('db:draft-next-version', async (_event, chapterNumber: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return DraftRepository.getNextVersion(chapterNumber)
  })

  drafts.handle('db:draft-update-status', async (_event, id: number, status: string, wordCount: number | undefined, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    DraftRepository.updateStatus(id, status, wordCount)
    return { success: true }
  })

  const reviews = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'REVIEW_WRITE_FAILED',
      note: wireNote('error.reviewWriteFailed'),
    }),
  }

  reviews.handle('db:annotation-history-list', async (_event, draftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const db = getProjectDb()
    if (!db || !DraftRepository.getMeta(draftId)) throw new Error('DRAFT_NOT_FOUND')
    const rows = db.prepare(`SELECT h.id, d.version, h.before_text AS before, h.after_text AS after, h.annotations_json AS annotationsJson, h.created_at AS createdAt
      FROM annotation_history h JOIN drafts d ON d.id = h.draft_id
      WHERE d.chapter_number = (SELECT chapter_number FROM drafts WHERE id = ?) ORDER BY h.id DESC`).all(draftId) as Array<{ id: number; version: number; before: string; after: string; annotationsJson: string; createdAt: string }>
    return rows.map(({ annotationsJson, ...row }) => ({ ...row, annotations: JSON.parse(annotationsJson) }))
  })

  reviews.handle('db:annotation-commit', async (_event, input: { draftId: number; expectedSaved: string; before: string; after: string; annotations: import('../../src/shared/editor-inline-generation').EditorInlineAnnotation[] }, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const db = getProjectDb()
    if (!db || typeof input.expectedSaved !== 'string' || typeof input.before !== 'string' || typeof input.after !== 'string') throw new Error('ANNOTATION_COMMIT_INVALID')
    validateEditorInlineInput({ action: 'batch-instruct', documentText: input.before, selectedText: input.before, from: 0, to: input.before.length, annotations: input.annotations })
    const saved = db.transaction(() => {
      const draft = DraftRepository.getFull(input.draftId)
      if (!draft || !['draft', 'reviewed', 'revised'].includes(draft.status)) throw new Error('DRAFT_NOT_WRITABLE')
      if (draft.content !== input.expectedSaved) throw new Error('SOURCE_DRAFT_CHANGED')
      db.prepare('INSERT INTO annotation_history(draft_id,before_text,after_text,annotations_json) VALUES(?,?,?,?)').run(input.draftId, input.before, input.after, JSON.stringify(input.annotations))
      DraftRepository.updateContent(input.draftId, input.after, countDraftUnits(input.after))
      return draft.content
    }).immediate()
    recordWriting({ kind: 'author-edit', before: saved, after: input.after })
    return { success: true }
  })

  drafts.handle('db:draft-update-content', async (_event, id: number, content: string, wordCount: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const saved = DraftRepository.getFull(id)
    if (!saved) throw new Error('DRAFT_NOT_FOUND')
    DraftRepository.updateContent(id, content, wordCount)
    recordWriting({ kind: 'author-edit', before: saved.content, after: content })
    return { success: true }
  })

  drafts.handle('db:draft-delete', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    DraftRepository.delete(id)
    return { success: true }
  })

  const recoveryCandidates = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'RECOVERY_CANDIDATE_WRITE_FAILED',
      note: wireNote('error.recoveryCandidateWriteFailed'),
    }),
  }

  recoveryCandidates.handle('db:recovery-candidate-record', async (
    _event,
    request: RecoveryCandidateRecordInput,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const active = projectAccess.captureCurrentSession()
    if (!active) throw new Error('PROJECT_SESSION_REQUIRED')
    const candidate = RecoveryCandidateRepository.record({ ...request, projectId: active.projectId })
    return { success: true, candidate }
  })

  recoveryCandidates.handle('db:recovery-candidate-list', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return RecoveryCandidateRepository.listPending()
  })

  recoveryCandidates.handle('db:recovery-candidate-update', async (
    _event,
    candidateId: string,
    visibleText: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const candidate = RecoveryCandidateRepository.updatePending(candidateId, visibleText)
    return { success: true, candidate }
  })

  recoveryCandidates.handle('db:recovery-candidate-resolve', async (
    _event,
    candidateId: string,
    status: 'continued' | 'discarded',
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    RecoveryCandidateRepository.resolve(candidateId, status)
    return { success: true }
  })

  const postProcess = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'POST_PROCESS_WRITE_FAILED',
      note: wireNote('error.postProcessWriteFailed'),
    }),
  }

  postProcess.handle('db:finalization-link-knowledge-document', async (
    _event,
    draftId: number,
    documentId: string,
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return {
      success: true,
      finalization: FinalizationRepository.linkKnowledgeDocument(draftId, documentId),
    }
  })

  const revisions = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, {
      code: 'REVISION_WRITE_FAILED',
      note: wireNote('error.revisionWriteFailed'),
    }),
  }

  revisions.handle('db:revision-list', async (_event, baseDraftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return RevisionRepository.listByDraft(baseDraftId)
  })

  revisions.handle('db:revision-get-pending', async (_event, baseDraftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return RevisionRepository.getPending(baseDraftId, projectAccess.captureCurrentSession()?.projectId)
  })

  revisions.handle('db:revision-get-full', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return RevisionRepository.getFull(id)
  })

  revisions.handle('db:revision-merge', async (_event, request: Parameters<typeof RevisionRepository.mergeIntoDraft>[0], expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const receipt = RevisionRepository.mergeIntoDraft(request, getProjectDb(), projectAccess.captureCurrentSession()?.projectId)
    if (!receipt.idempotent) recordWriting({ kind: 'ai-merge', before: request.expectedDraftContent, after: request.mergedContent })
    return { success: true, receipt }
  })

  revisions.handle('db:revision-mark-discarded', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    RevisionRepository.markDiscarded(id)
    return { success: true }
  })

  reviews.handle('db:review-create', async (_event, params: {
    baseDraftId: number
    reviewIndex?: number
    content: string
    expectedSource?: ExpectedDraftSource
    reviewCycleId?: string
  }, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const db = getProjectDb()
    if (!db) throw new Error('PROJECT_NOT_OPEN')
    const created = db.transaction(() => {
      const saved = ReviewRepository.create({ baseDraftId: params.baseDraftId, reviewIndex: params.reviewIndex,
        content: params.content, expectedSource: params.expectedSource }, db)
      if (params.reviewCycleId) ReviewCycleRepository.commitAuthorConfirmation({
        cycleId: params.reviewCycleId,
        confirmationReviewId: saved.id,
      }, db)
      return saved
    })()
    return { success: true, id: created.id, reviewIndex: created.reviewIndex }
  })

  reviews.handle('db:review-list', async (_event, baseDraftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ReviewRepository.listByDraft(baseDraftId)
  })

  reviews.handle('db:review-get-latest', async (_event, baseDraftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ReviewRepository.getLatestByDraft(baseDraftId)
  })

  reviews.handle('db:review-get-full', async (_event, id: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ReviewRepository.getFull(id)
  })

  reviews.handle('db:review-cycle-get', async (_event, reviewId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    const db = getProjectDb()
    if (!db) return null
    return ReviewCycleRepository.getByReviewId(reviewId, db, projectAccess.captureCurrentSession()?.projectId)
  })

  reviews.handle('db:review-next-index', async (_event, baseDraftId: number, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return ReviewRepository.getNextIndex(baseDraftId)
  })

  postProcess.handle('db:post-process-create-run', async (
    _event,
    params: {
      triggerSourceType: string
      triggerSourceId: string
      sourceLabel: string
      steps: Array<{ key: string; label: string; critical: boolean }>
      finalizedSource?: import('../../src/shared/finalized-continuity').FinalizedSourceIdentity
    },
    expectedProjectPath: string,
  ) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return { success: true, id: PostProcessRepository.createRun(params) }
  })

  postProcess.handle('db:post-process-get-latest-run', async (_event, sourceType: string, sourceId: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return PostProcessRepository.getLatestRun(sourceType, sourceId)
  })

  postProcess.handle('db:post-process-get-steps', async (_event, runId: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return PostProcessRepository.getSteps(runId)
  })

  postProcess.handle('db:post-process-mark-step-ok', async (_event, runId: string, stepKey: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    PostProcessRepository.markStepOk(runId, stepKey)
    return { success: true }
  })

  postProcess.handle('db:post-process-mark-step-failed', async (_event, runId: string, stepKey: string, errorMsg: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    PostProcessRepository.markStepFailed(runId, stepKey, errorMsg)
    return { success: true }
  })

  postProcess.handle('db:post-process-is-all-passed', async (_event, sourceType: string, sourceId: string, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return PostProcessRepository.isAllCriticalPassed(sourceType, sourceId)
  })

  const llmCalls = {
    handle: (channel: string, handler: ProjectDatabaseHandler) => registerMigratedDatabaseHandler(channel, handler, { code: IPC_HANDLER_FAILED }),
  }

  llmCalls.handle('db:get-llm-stats', async (_event, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return LLMHistoryRepository.getStats()
  })

  llmCalls.handle('db:get-llm-history', async (_event, limit: number | undefined, expectedProjectPath: string) => {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), expectedProjectPath)
    return LLMHistoryRepository.getHistory(limit ?? 50)
  })
}
