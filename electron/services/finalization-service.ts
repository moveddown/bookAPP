import { createHash, randomUUID } from 'node:crypto'

import {
  FinalizationRepository,
  type FinalizationRecord,
  type PublicationStatus,
} from '../repositories/finalization-repository'
import { ChapterDeletionRepository } from '../repositories/chapter-deletion-repository'
import { DraftRepository } from '../repositories/draft-repository'
import { getCurrentProjectPath } from '../database'
import { assertRequiredExpectedProjectPath } from '../utils/project-context'
import {
  manuscriptPublisher,
  resolveManuscriptTarget,
  type PublishManuscriptInput,
} from './manuscript-publisher'
import { PortableRuntimeFreezeError, readPortableRuntimeFreeze } from './portable-runtime-freeze'
import { recordWriting } from './writing-stats-ledger'
import type { Failure } from '../../src/shared/failure'

export interface FinalizationRequest {
  projectRoot: string
  draftId: number
  chapterNumber: number
  chapterTitle: string
  content: string
  contentRevision: number
}

export interface FinalizationRetryRequest {
  projectRoot: string
  finalizationId: string
}

export interface FinalizationResult {
  success: boolean
  committed: boolean
  finalizationId?: string
  contentHash?: string
  contentRevision?: number
  draftId?: number
  publicationStatus?: PublicationStatus
  error?: string
}

export type FinalizationIpcResult = Omit<FinalizationResult, 'error'> & { failure?: Failure }

export interface FinalizationPublisher {
  publish(input: PublishManuscriptInput): Promise<void>
}

export interface FinalizationServiceOptions {
  createFinalizationId?: () => string
  publisher?: FinalizationPublisher
}

function toResult(record: FinalizationRecord, success: boolean, error?: string): FinalizationResult {
  return {
    success,
    committed: true,
    finalizationId: record.finalizationId,
    contentHash: record.contentHash,
    contentRevision: record.contentRevision,
    draftId: record.draftId,
    publicationStatus: record.publicationStatus,
    ...(error ? { error } : {}),
  }
}

function snapshotHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function hasSameFrozenRequest(
  record: FinalizationRecord,
  request: FinalizationRequest,
  contentHash: string,
): boolean {
  return record.draftId === request.draftId
    && record.chapterNumber === request.chapterNumber
    && record.chapterTitle === request.chapterTitle
    && record.contentRevision === request.contentRevision
    && record.contentHash === contentHash
    && record.contentSnapshot === request.content
}

function snapshotIntegrityError(record: FinalizationRecord): string | null {
  return snapshotHash(record.contentSnapshot) === record.contentHash
    ? null
    : 'FINALIZATION_SNAPSHOT_HASH_MISMATCH'
}

export class FinalizationService {
  private readonly createFinalizationId: () => string
  private readonly publisher: FinalizationPublisher

  constructor(options: FinalizationServiceOptions = {}) {
    this.createFinalizationId = options.createFinalizationId ?? randomUUID
    this.publisher = options.publisher ?? manuscriptPublisher
  }

  async finalize(request: FinalizationRequest): Promise<FinalizationResult> {
    const finalizationId = this.createFinalizationId()
    const contentHash = snapshotHash(request.content)
    let record: FinalizationRecord
    try {
      const existing = FinalizationRepository.getByDraftId(request.draftId)
      if (existing) {
        if (!hasSameFrozenRequest(existing, request, contentHash)) {
          return {
            success: false,
            committed: false,
            error: 'FINALIZATION_COMMIT_CONFLICT',
          }
        }
        return this.publishCommitted(request.projectRoot, existing)
      }
      const target = resolveManuscriptTarget({
        projectRoot: request.projectRoot,
        chapterNumber: request.chapterNumber,
        chapterTitle: request.chapterTitle,
        finalizationId,
        reserved: ChapterDeletionRepository.reservedManuscriptTargets(),
      })
      const saved = DraftRepository.getFull(request.draftId)?.content ?? ''
      record = FinalizationRepository.commit({
        finalizationId,
        draftId: request.draftId,
        chapterNumber: request.chapterNumber,
        chapterTitle: request.chapterTitle,
        content: request.content,
        contentHash,
        contentRevision: request.contentRevision,
        targetFileName: target.fileName,
      })
      recordWriting({ kind: 'author-edit', before: saved, after: request.content })
    } catch (error) {
      return {
        success: false,
        committed: false,
        finalizationId,
        contentHash,
        contentRevision: request.contentRevision,
        draftId: request.draftId,
        error: String(error),
      }
    }
    return this.publishCommitted(request.projectRoot, record)
  }

  async retry(request: FinalizationRetryRequest): Promise<FinalizationResult> {
    let record: FinalizationRecord | null
    try {
      record = FinalizationRepository.get(request.finalizationId)
    } catch (error) {
      return { success: false, committed: false, error: String(error) }
    }
    if (!record) {
      return {
        success: false,
        committed: false,
        finalizationId: request.finalizationId,
        error: 'FINALIZATION_COMMIT_NOT_FOUND',
      }
    }
    const integrityError = snapshotIntegrityError(record)
    if (integrityError) {
      return toResult(record, false, integrityError)
    }
    if (record.publicationStatus === 'published') {
      return toResult(record, true)
    }
    return this.publishCommitted(request.projectRoot, record)
  }

  private async publishCommitted(projectRoot: string, record: FinalizationRecord): Promise<FinalizationResult> {
    try {
      readPortableRuntimeFreeze(projectRoot).assertMutable('finalization_outbox', record.finalizationId)
    } catch (error) {
      const message = error instanceof PortableRuntimeFreezeError ? error.code : String(error)
      return toResult(record, false, message)
    }
    try {
      const integrityError = snapshotIntegrityError(record)
      if (integrityError) throw new Error(integrityError)
      if (record.publicationStatus === 'published') {
        return toResult(record, true)
      }
      if (!FinalizationRepository.isAuthoritative(record.draftId)) {
        return toResult(record, false, 'FINALIZATION_SUPERSEDED')
      }
      await this.publisher.publish({
        projectRoot,
        targetFileName: record.targetFileName,
        chapterNumber: record.chapterNumber,
        chapterTitle: record.chapterTitle,
        content: record.contentSnapshot,
      })
      assertRequiredExpectedProjectPath(getCurrentProjectPath(), projectRoot)
      return toResult(FinalizationRepository.markPublished(record.finalizationId), true)
    } catch (error) {
      const message = String(error)
      try {
        assertRequiredExpectedProjectPath(getCurrentProjectPath(), projectRoot)
      } catch {
        return toResult(record, false, message)
      }
      try {
        const pending = FinalizationRepository.markPublicationPending(record.finalizationId, message)
        return toResult(pending, false, message)
      } catch (markError) {
        console.error('[finalization] 实体稿待发布状态记录失败:', markError)
        return toResult(record, false, message)
      }
    }
  }
}
