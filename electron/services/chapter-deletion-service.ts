import { randomUUID } from 'node:crypto'

import type {
  ChapterDeletionOperation,
  ChapterDeletionResult,
  ChapterTrashListResult,
  DeleteFinalizedChapterRequest,
  PurgeTrashRequest,
  PurgeTrashResult,
  RestoreTrashedChapterRequest,
  RestoreTrashedChapterResult,
} from '../../src/shared/chapter-deletion'
import type { Failure } from '../../src/shared/failure'
import { CHAPTER_RESTORE_MODES } from '../../src/shared/chapter-deletion'
import { CHAPTER_RESTORED_REPROJECTION_PENDING } from '../../src/shared/finalization-step-error'
import { getCurrentProjectPath, getProjectDb } from '../database'
import { assertRequiredExpectedProjectPath } from '../utils/project-context'
import { ChapterDeletionRepository } from '../repositories/chapter-deletion-repository'
import { FinalizationRepository } from '../repositories/finalization-repository'
import { GenerationRunRepository } from '../repositories/generation-run-repository'
import { PostProcessRepository } from '../repositories/post-process-repository'
import { FinalizationService } from './finalization-service'
import { GenerationDraftEffects } from './generation-draft-effects'
import { knowledgeBaseLoader } from './knowledge-base-loader'
import { removeManuscriptIfUnchanged, republishTarget, serializeManuscript } from './manuscript-publisher'
import { readPortableRuntimeFreeze } from './portable-runtime-freeze'

export interface ChapterDeletionProjectionCleaner {
  removeManuscript(projectRoot: string, targetFileName: string, published: readonly string[]): Promise<void>
  removeKnowledgeDocument(projectRoot: string, documentId: string): Promise<void>
}

export interface ChapterDeletionServiceOptions {
  createOperationId?: () => string
  cleaner?: ChapterDeletionProjectionCleaner
  finalizations?: Pick<FinalizationService, 'retry'>
}

export async function removeDeletedManuscript(projectRoot: string, targetFileName: string, published: readonly string[]): Promise<void> {
  removeManuscriptIfUnchanged(projectRoot, targetFileName, published)
}

const defaultCleaner: ChapterDeletionProjectionCleaner = {
  removeManuscript: removeDeletedManuscript,
  async removeKnowledgeDocument(projectRoot, documentId) {
    const result = await knowledgeBaseLoader.run((kb) => kb.removeDocument(documentId, projectRoot))
    if (result !== true) {
      if (result && typeof result === 'object' && 'errorCode' in result) {
        throw new Error('KNOWLEDGE_BASE_NATIVE_UNAVAILABLE')
      }
      throw new Error('CHAPTER_DELETE_KNOWLEDGE_NOT_REMOVED')
    }
  },
}

function publishedManuscripts(operation: ChapterDeletionOperation): string[] {
  const snapshot = ChapterDeletionRepository.publishedSnapshot(operation.finalizationId)
  return snapshot ? [serializeManuscript(snapshot)] : []
}

function operationFailure(operation: ChapterDeletionOperation): Failure | undefined {
  return operation.status === 'failed' ? { code: 'CHAPTER_DELETE_CLEANUP_INCOMPLETE' } : undefined
}

function legacyKnowledgeAuthorizationRequired(
  operation: ChapterDeletionOperation,
): ChapterDeletionResult {
  return {
    success: false,
    committed: false,
    operation,
    failure: { code: 'CHAPTER_DELETE_LEGACY_KNOWLEDGE_CHECK_REQUIRED' },
  }
}

function frozenLegacyOperation(projectRoot: string, operation: ChapterDeletionOperation): ChapterDeletionResult | null {
  if (!readPortableRuntimeFreeze(projectRoot).isFrozen('chapter_deletion_operations', operation.operationId)) return null
  return { success: false, committed: false, failure: { code: 'CHAPTER_DELETE_LEGACY_OPERATION_FROZEN' } }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0

function validRestoreRequest(request: RestoreTrashedChapterRequest): boolean {
  return typeof request === 'object' && request !== null && isId(request.deletionId) && Number.isSafeInteger(request.draftId) && request.draftId > 0
    && CHAPTER_RESTORE_MODES.includes(request.expectedMode)
}

function purgeTargets(request: PurgeTrashRequest): readonly string[] | 'all' | null {
  if (typeof request !== 'object' || request === null) return null
  if ('all' in request) return request.all === true ? 'all' : null
  return Array.isArray(request.deletionIds) && request.deletionIds.length > 0 && request.deletionIds.every(isId)
    ? request.deletionIds
    : null
}

export class ChapterDeletionService {
  private readonly createOperationId: () => string
  private readonly cleaner: ChapterDeletionProjectionCleaner
  private readonly finalizations: Pick<FinalizationService, 'retry'>
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: ChapterDeletionServiceOptions = {}) {
    this.createOperationId = options.createOperationId ?? randomUUID
    this.cleaner = options.cleaner ?? defaultCleaner
    this.finalizations = options.finalizations ?? new FinalizationService()
  }

  private assertOwner(projectRoot: string): void {
    assertRequiredExpectedProjectPath(getCurrentProjectPath(), projectRoot)
  }

  private exclusive<T>(projectRoot: string, work: () => Promise<T>): Promise<T> {
    const owned = () => { this.assertOwner(projectRoot); return work() }
    const run = this.queue.then(owned, owned)
    this.queue = run.catch(() => undefined)
    return run
  }

  delete(projectRoot: string, request: DeleteFinalizedChapterRequest): Promise<ChapterDeletionResult> {
    return this.exclusive(projectRoot, async () => {
      const existing = ChapterDeletionRepository.getByDraftId(request.draftId)
      if (existing) {
        if (existing.draftId !== request.draftId || existing.chapterNumber !== request.chapterNumber) {
          return { success: false, committed: false, failure: { code: 'CHAPTER_DELETE_REQUEST_MISMATCH' } }
        }
        const frozen = frozenLegacyOperation(projectRoot, existing)
        if (frozen) return frozen
        if (existing.legacyKnowledgeAuthorization === 'required') {
          return legacyKnowledgeAuthorizationRequired(existing)
        }
        return this.resume(projectRoot, existing.operationId)
      }
      const requiresLegacyKnowledgeAuthorization = this.requiresLegacyKnowledgeAuthorization(request)
      const frozen = ChapterDeletionRepository.begin({
        operationId: this.createOperationId(),
        draftId: request.draftId,
        chapterNumber: request.chapterNumber,
        legacyKnowledgeAuthorizationRequired: requiresLegacyKnowledgeAuthorization,
      })
      if (requiresLegacyKnowledgeAuthorization) {
        return legacyKnowledgeAuthorizationRequired(frozen)
      }
      return this.resume(projectRoot, frozen.operationId)
    })
  }

  private requiresLegacyKnowledgeAuthorization(request: DeleteFinalizedChapterRequest): boolean {
    const finalization = FinalizationRepository.getByDraftId(request.draftId)
    if (!finalization || finalization.knowledgeDocumentId) return false
    const run = PostProcessRepository.getLatestRun('chapter_finalize', String(request.chapterNumber))
    const hasKnowledgeProjection = !run || PostProcessRepository.getSteps(run.id)
      .some(step => step.stepKey === 'kb_import' && step.errorMsg !== CHAPTER_RESTORED_REPROJECTION_PENDING)
    return hasKnowledgeProjection
  }

  confirmLegacyKnowledgeAbsent(projectRoot: string, operationId: string): Promise<ChapterDeletionResult> {
    return this.exclusive(projectRoot, async () => {
      const existing = ChapterDeletionRepository.get(operationId)
      if (existing) {
        const frozen = frozenLegacyOperation(projectRoot, existing)
        if (frozen) return frozen
      }
      const operation = ChapterDeletionRepository.confirmLegacyKnowledgeAbsent(operationId)
      return this.resume(projectRoot, operation.operationId)
    })
  }

  retry(projectRoot: string, operationId: string): Promise<ChapterDeletionResult> {
    return this.exclusive(projectRoot, async () => {
      const operation = ChapterDeletionRepository.get(operationId)
      if (!operation) {
        return { success: false, committed: false, failure: { code: 'CHAPTER_DELETE_OPERATION_NOT_FOUND' } }
      }
      const frozen = frozenLegacyOperation(projectRoot, operation)
      if (frozen) return frozen
      if (operation.legacyKnowledgeAuthorization === 'required') {
        return legacyKnowledgeAuthorizationRequired(operation)
      }
      return this.resume(projectRoot, operationId)
    })
  }

  listIncomplete(projectRoot: string): ChapterDeletionOperation[] {
    const freeze = readPortableRuntimeFreeze(projectRoot)
    return ChapterDeletionRepository.listIncomplete().filter(operation => !freeze.isFrozen('chapter_deletion_operations', operation.operationId))
  }

  listTrash(): ChapterTrashListResult {
    return { success: true, ...ChapterDeletionRepository.listTrash() }
  }

  restore(projectRoot: string, projectId: string, request: RestoreTrashedChapterRequest): Promise<RestoreTrashedChapterResult> {
    return this.exclusive(projectRoot, async (): Promise<RestoreTrashedChapterResult> => {
      if (!validRestoreRequest(request)) return { success: false, failure: { code: 'CHAPTER_RESTORE_REQUEST_INVALID' } }
      const receipt = ChapterDeletionRepository.get(request.deletionId)
      if (receipt && (receipt.status === 'pending' || receipt.status === 'failed') && !frozenLegacyOperation(projectRoot, receipt)) {
        const cleaned = await this.resume(projectRoot, receipt.operationId)
        if (!cleaned.success) return { success: false, failure: { code: 'CHAPTER_RESTORE_CLEANUP_INCOMPLETE' }, ...(cleaned.operation ? { operation: cleaned.operation } : {}) }
      }
      const final = ChapterDeletionRepository.trashedFinal(request.deletionId)
      const target = final && request.expectedMode === 'into-gap'
        ? republishTarget({ projectRoot, targetFileName: final.targetFileName, chapterNumber: final.chapterNumber,
          chapterTitle: final.chapterTitle, content: final.contentSnapshot, finalizationId: final.finalizationId,
          reserved: ChapterDeletionRepository.reservedManuscriptTargets() })
        : undefined
      this.assertOwner(projectRoot)
      const db = getProjectDb()
      if (!db) throw new Error('PROJECT_NOT_OPEN')
      const restored = db.transaction(() => {
        const batches = new GenerationDraftEffects(db, new GenerationRunRepository(() => db))
        const settled = final && batches.finalizationSettled(final.finalizationId) ? final.chapterNumber : undefined
        const result = ChapterDeletionRepository.restore(request, target)
        if (result.outcome !== 'already-restored' && batches.unfinishedBatchChapters(projectId, settled).has(result.chapterNumber)) {
          throw new Error('CHAPTER_RESTORE_BATCH_UNFINISHED')
        }
        return result
      }).immediate()
      if (restored.outcome !== 'restored') return restored
      try {
        const published = await this.finalizations.retry({ projectRoot, finalizationId: restored.finalizationId })
        if (!published.success) console.warn('[chapter-deletion] 恢复后重发实体稿失败：', published)
        return {
          ...restored,
          publicationStatus: published.publicationStatus ?? 'pending',
          ...(published.success ? {} : { publicationFailed: true }),
        }
      } catch (error) {
        console.warn('[chapter-deletion] 恢复后重发实体稿失败：', error)
        return { ...restored, publicationStatus: 'pending', publicationFailed: true }
      }
    })
  }

  purge(projectRoot: string, request: PurgeTrashRequest): Promise<PurgeTrashResult> {
    return this.exclusive(projectRoot, async (): Promise<PurgeTrashResult> => {
      const targets = purgeTargets(request)
      if (!targets) return { success: false, failure: { code: 'CHAPTER_TRASH_REQUEST_INVALID' } }
      return { success: true, ...ChapterDeletionRepository.purge(targets) }
    })
  }

  private async resume(projectRoot: string, operationId: string): Promise<ChapterDeletionResult> {
    let operation = ChapterDeletionRepository.get(operationId)
    if (!operation) return { success: false, committed: false, failure: { code: 'CHAPTER_DELETE_OPERATION_NOT_FOUND' } }
    const frozen = frozenLegacyOperation(projectRoot, operation)
    if (frozen) return frozen
    if (operation.status === 'completed') {
      return { success: true, committed: true, operation }
    }

    ChapterDeletionRepository.startAttempt(operationId)
    for (const member of [...ChapterDeletionRepository.listCompanions(operationId), operation]) {
      await this.cleanProjections(projectRoot, member)
    }

    this.assertOwner(projectRoot)
    operation = ChapterDeletionRepository.settle(operationId)
    const failure = operationFailure(operation)
    return {
      success: operation.status === 'completed',
      committed: true,
      operation,
      ...(failure ? { failure } : {}),
    }
  }

  private async cleanProjections(projectRoot: string, operation: ChapterDeletionOperation): Promise<void> {
    const { operationId } = operation
    if (operation.manuscriptStatus === 'pending' || operation.manuscriptStatus === 'failed') {
      try {
        await this.cleaner.removeManuscript(projectRoot, operation.targetFileName, publishedManuscripts(operation))
        this.assertOwner(projectRoot)
        ChapterDeletionRepository.markProjection(operationId, 'manuscript', 'completed')
      } catch (error) {
        this.assertOwner(projectRoot)
        ChapterDeletionRepository.markProjection(
          operationId,
          'manuscript',
          'failed',
          error instanceof Error ? error.message : String(error),
        )
      }
    }

    if (operation.knowledgeStatus === 'pending' || operation.knowledgeStatus === 'failed') {
      try {
        await this.cleaner.removeKnowledgeDocument(projectRoot, operation.knowledgeDocumentId)
        this.assertOwner(projectRoot)
        ChapterDeletionRepository.markProjection(operationId, 'knowledge', 'completed')
      } catch (error) {
        this.assertOwner(projectRoot)
        ChapterDeletionRepository.markProjection(
          operationId,
          'knowledge',
          'failed',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }
}

export const chapterDeletionService = new ChapterDeletionService()
