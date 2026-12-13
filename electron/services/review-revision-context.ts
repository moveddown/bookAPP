import type Database from 'better-sqlite3'
import { isDeepStrictEqual } from 'node:util'
import type { ExpectedDraftSource, NovelConfig } from '../../src/shared/ipc-channels'
import { reviewRevisionContextV2, type PrepareReviewRevisionRequest, type ReviewMaterialIdentity, type ReviewRevisionContextV2,
  type ReviewRevisionContext, type ReviewRevisionMaterials } from '../../src/shared/review-revision-generation'
import { parseHumanConfirmedReviewSnapshot, serializeHumanConfirmedReviewSnapshot } from '../../src/shared/human-confirmed-review'
import { freezeChapterGoals, withChapterAvoidGoals, withChapterThreadGoals, withFrozenThreadCoverage } from '../../src/shared/chapter-goal-review'
import { writtenChapterThreadTasks, type ChapterThreadTask } from '../../src/shared/narrative-thread'
import { findBlueprintContinuityRisks } from '../../src/shared/consistency-preflight'
import { CHARACTER_STATE_TEXT_FIELDS } from '../../src/shared/character-roster'
import { firstVisibleChapter, latestNodesBefore } from '../../src/shared/character-continuity'
import { readCharacterStateNodes } from '../repositories/character-continuity-repository'
import { CURRENT_DRAFT_STATUS_SQL } from '../../src/shared/draft-status'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { CharacterRepository } from '../repositories/character-repository'
import { BlueprintRepository } from '../repositories/blueprint-repository'
import { filledBlueprintBridge } from '../../src/shared/blueprint-bridge-fields'
import { SummaryRepository } from '../repositories/summary-repository'
import { ConsistencyExemptionRepository } from '../repositories/consistency-exemption-repository'
import { ReviewRepository } from '../repositories/review-repository'
import { ReviewCycleRepository } from '../repositories/review-cycle-repository'
import { GenerationRunRepository, textHash } from '../repositories/generation-run-repository'

export const REVIEW_REVISION_OPERATIONS = ['review-chapter', 'refine-draft', 'refine-from-review'] as const
const fail = (): never => { throw new Error('GENERATION_REVIEW_CONTEXT_INVALID') }

function draftThreadTasks(db: Database.Database, draftId: number, chapterNumber: number): readonly ChapterThreadTask[] {
  const runIds = db.prepare(`SELECT run_id FROM generation_attempts WHERE json_extract(usage_receipt_json,'$.draftCommit.id')=?
      AND json_extract(usage_receipt_json,'$.draftCommit.chapterNumber')=?`).pluck().all(draftId, chapterNumber) as string[]
  if (runIds.length !== 1) return []
  const run = new GenerationRunRepository(() => db).readableRun(runIds[0]!)
  const tasks = run ? writtenChapterThreadTasks(JSON.stringify(run.binding)) : null
  if (!tasks) console.warn('[narrative-thread] 写稿记录里的线索任务读不出，这份稿的审稿不加线索目标', { draftId })
  return tasks ?? []
}

export function reviewRevisionRequest(context: Pick<ReviewRevisionMaterials, 'operation' | 'source' | 'sourceHash' | 'authorInputs'
  | 'uiLocale' | 'confirmation' | 'recheck'>): PrepareReviewRevisionRequest {
  return { operation: context.operation, draftId: context.source.id,
    expectedDraft: { chapterNumber: context.source.chapterNumber, version: context.source.version,
      status: context.source.status, contentHash: context.sourceHash },
    authorInputs: structuredClone(context.authorInputs), uiLocale: context.uiLocale,
    ...(context.confirmation ? { reviewSourceId: context.confirmation.reviewSourceId, confirmedReviewContent: context.confirmation.content } : {}),
    ...(context.recheck ? { reviewCycleId: context.recheck.cycleId, expectedMergedHash: context.recheck.mergedHash } : {}) }
}

export function captureReviewRevisionContext(db: Database.Database, request: PrepareReviewRevisionRequest,
  projectId: string, persisted?: Pick<ReviewRevisionContext, 'frozenGoals' | 'recheck'>): { frozen: ReviewRevisionContextV2; materials: ReviewRevisionMaterials } {
  if (!request || Object.keys(request).some(key => !['operation', 'draftId', 'expectedDraft', 'reviewSourceId', 'confirmedReviewContent', 'reviewCycleId', 'expectedMergedHash', 'authorInputs', 'uiLocale'].includes(key))
    || !REVIEW_REVISION_OPERATIONS.includes(request.operation) || !Number.isSafeInteger(request.draftId) || request.draftId < 1
    || !['zh-CN', 'en-US'].includes(request.uiLocale) || !request.expectedDraft
    || Object.keys(request.expectedDraft).some(key => !['chapterNumber', 'version', 'status', 'contentHash'].includes(key))
    || !Array.isArray(request.authorInputs) || request.authorInputs.length > 2) fail()
  const allowedInputs = request.operation === 'refine-draft' ? ['user-prompt', 'merged-guidance'] : request.operation === 'review-chapter' ? ['review-focus'] : []
  if (new Set(request.authorInputs.map(item => item?.id)).size !== request.authorInputs.length
    || request.authorInputs.some(item => !item || Object.keys(item).some(key => !['id', 'text'].includes(key))
      || !allowedInputs.includes(item.id) || typeof item.text !== 'string' || Buffer.byteLength(item.text) > 8 * 1024 * 1024)) fail()
  if (request.operation !== 'refine-from-review' && (request.reviewSourceId !== undefined || request.confirmedReviewContent !== undefined)) fail()
  const recheckRequested = request.reviewCycleId !== undefined || request.expectedMergedHash !== undefined
  if (recheckRequested && (request.operation !== 'review-chapter' || typeof request.reviewCycleId !== 'string'
    || !request.reviewCycleId.trim() || typeof request.expectedMergedHash !== 'string')) fail()
  const materials = db.transaction((): ReviewRevisionMaterials => {
    const source = db.prepare('SELECT d.id,d.chapter_number AS chapterNumber,d.version,d.status,c.body AS content FROM drafts d JOIN contents c ON c.id=d.content_id WHERE d.id=?')
      .get(request.draftId) as ExpectedDraftSource | undefined
    const latest = source && db.prepare(`SELECT id FROM drafts WHERE chapter_number=? AND status IN (${CURRENT_DRAFT_STATUS_SQL}) ORDER BY version DESC,id DESC LIMIT 1`).pluck().get(source.chapterNumber)
    if (!source || latest !== source.id || !isDeepStrictEqual(request.expectedDraft,
      { chapterNumber: source.chapterNumber, version: source.version, status: source.status, contentHash: textHash(source.content) }))
      throw new Error('GENERATION_REVIEW_SOURCE_CHANGED')
    let recheck: ReviewRevisionMaterials['recheck']
    if (recheckRequested) {
      const plan = ReviewCycleRepository.planRecheck(request.reviewCycleId!, db)
      if (plan.disposition !== 'required' || !plan.context || plan.context.mergedHash !== request.expectedMergedHash
        || textHash(source.content) !== plan.context.mergedHash) throw new Error('GENERATION_REVIEW_RECHECK_NOT_REQUIRED')
      recheck = persisted?.recheck?.version === 2 ? { ...plan.context, version: 2 } : plan.context
    }
    const core = ProjectCoreRepository.get(db)
    if (!core) throw new Error('GENERATION_REVIEW_CONTEXT_INVALID')
    const config: NovelConfig = { genre: core.genre, subGenre: core.subGenre, targetAudience: core.targetAudience,
      totalChapters: core.totalChapters, wordsPerChapter: core.wordsPerChapter, writingLanguage: core.writingLanguage,
      creativeStrategy: core.creativeStrategy, narrativeThreadDormantChapterThreshold: core.narrativeThreadDormantChapterThreshold,
      plotStructure: core.plotStructure as NovelConfig['plotStructure'], narrativePOV: core.narrativePov as NovelConfig['narrativePOV'],
      writingStyle: core.writingStyle, referenceWorks: core.referenceWorks, globalGuidance: core.globalGuidance,
      goldenFinger: core.goldenFinger, coreOutline: core.coreOutline, worldSetting: core.worldSetting, protagonistProfile: core.protagonistProfile }
    let confirmation: ReviewRevisionMaterials['confirmation']
    if (request.operation === 'refine-from-review') {
      if (!Number.isSafeInteger(request.reviewSourceId) || request.reviewSourceId! < 1 || typeof request.confirmedReviewContent !== 'string') fail()
      const stored = ReviewRepository.getFull(request.reviewSourceId!, db)
      const snapshot = stored && parseHumanConfirmedReviewSnapshot(stored.content)
      const requested = parseHumanConfirmedReviewSnapshot(request.confirmedReviewContent!)
      const original = snapshot && ReviewRepository.getFull(snapshot.sourceReviewId, db)
      if (!stored || !snapshot || !requested || !original || snapshot.sourceReviewId === stored.id
        || !isDeepStrictEqual(stored.sourceDraft, source) || !isDeepStrictEqual(snapshot.sourceDraft, source)
        || !isDeepStrictEqual(original.sourceDraft, source) || stored.baseDraftId !== source.id || original.baseDraftId !== source.id
        || !snapshot.items.some(item => item.decision === 'apply')
        || serializeHumanConfirmedReviewSnapshot(snapshot) !== serializeHumanConfirmedReviewSnapshot(requested))
        throw new Error('GENERATION_REVIEW_CONFIRMATION_CHANGED')
      confirmation = { reviewSourceId: stored.id, content: serializeHumanConfirmedReviewSnapshot(snapshot), snapshot,
        originalReviewContentHash: textHash(original.content) }
    }
    const blueprints = BlueprintRepository.getAll(db).filter(row => row.chapterNumber >= source.chapterNumber && row.chapterNumber <= source.chapterNumber + 5)
      .map(({ chapterNumber, title, role, purpose, keyEvents, characters, suspenseHook, userGuidance, notes, ...rest }) =>
        ({ chapterNumber, title, role, purpose, keyEvents, characters, suspenseHook, userGuidance, notes, ...filledBlueprintBridge(rest) }))
    const currentBlueprint = blueprints.find(row => row.chapterNumber === source.chapterNumber)
    const projections = SummaryRepository.listFinalizedContinuityBefore(source.chapterNumber, db)
    const rows = db.prepare("SELECT d.id,d.chapter_number,d.version,c.body,o.finalization_id,o.chapter_title,o.content_hash,o.content_snapshot FROM drafts d JOIN contents c ON c.id=d.content_id LEFT JOIN finalization_outbox o ON o.draft_id=d.id WHERE d.status='finalized' AND d.chapter_number < ? AND NOT EXISTS (SELECT 1 FROM drafts n WHERE n.chapter_number=d.chapter_number AND n.status='finalized' AND (n.version>d.version OR n.version=d.version AND n.id>d.id)) ORDER BY d.chapter_number,d.id")
      .all(source.chapterNumber) as { id: number; chapter_number: number; version: number; body: string; finalization_id: string | null; chapter_title: string | null; content_hash: string | null; content_snapshot: string | null }[]
    const history = rows.map(row => {
      if (row.finalization_id && (row.content_hash !== textHash(row.body) || row.content_snapshot !== row.body))
        throw new Error('GENERATION_REVIEW_HISTORY_CHANGED')
      const contentHash = textHash(row.body)
      const sourceIdentity = row.finalization_id ? { draftId: row.id, finalizationId: row.finalization_id, chapterNumber: row.chapter_number, contentHash } : undefined
      const projection = projections.find(item => item.draftId === row.id && item.sourceStatus === 'current' && isDeepStrictEqual(item.source, sourceIdentity))
      const materialIdentity: ReviewMaterialIdentity = { projectId,
        sourceId: `finalized:${row.id}`, revision: row.id, contentHash,
        provenance: row.finalization_id ? 'finalized' : 'legacy' }
      return { draftId: row.id, chapterNumber: row.chapter_number, chapterTitle: row.chapter_title ?? '', content: row.body,
        identity: materialIdentity, ...(sourceIdentity ? { source: sourceIdentity } : {}), ...(projection ? { projection } : {}) }
    })
    const dependencies = JSON.parse(db.prepare('SELECT source_dependencies FROM drafts WHERE id=?').pluck().get(source.id) as string)
    if (!Array.isArray(dependencies)) throw new Error('GENERATION_REVIEW_HISTORY_CHANGED')
    let predecessor: ReviewRevisionMaterials['predecessor']
    for (const dependency of dependencies) {
      if (dependency?.kind !== undefined && dependency.kind !== 'candidate') continue
      if (!Number.isSafeInteger(dependency?.draftId) || typeof dependency.contentHash !== 'string')
        throw new Error('GENERATION_REVIEW_HISTORY_CHANGED')
      const row = db.prepare('SELECT d.id,d.chapter_number,d.version,c.body FROM drafts d JOIN contents c ON c.id=d.content_id WHERE d.id=?')
        .get(dependency.draftId) as { id: number; chapter_number: number; version: number; body: string } | undefined
      if (!row || textHash(row.body) !== dependency.contentHash)
        throw new Error('GENERATION_REVIEW_HISTORY_CHANGED')
      if (row.chapter_number !== source.chapterNumber - 1 || history.some(item => item.draftId === row.id)) continue
      if (predecessor) throw new Error('GENERATION_REVIEW_HISTORY_CHANGED')
      predecessor = { draftId: row.id, chapterNumber: row.chapter_number, chapterTitle: '', content: row.body,
        identity: { projectId, sourceId: `candidate:${row.id}`, revision: row.version,
          contentHash: dependency.contentHash, provenance: 'generated' } }
    }
    const activeIds = new Set((db.prepare('SELECT character_id FROM characters WHERE retired=0').all() as { character_id: string }[]).map(row => row.character_id))
    const authorCards = CharacterRepository.getAll(db).filter(card => card.characterId && activeIds.has(card.characterId))
    const authorStates = new Map(latestNodesBefore(readCharacterStateNodes(db, authorCards.map(card => card.characterId!)), source.chapterNumber).states
      .filter(node => node.provenance.kind === 'author' || node.provenance.kind === 'adopted' || (node.provenance.kind === 'legacy' && node.provenance.authorChapter !== undefined))
      .map(node => [JSON.stringify([node.subjectId, node.aspect]), node]))
    const stateLines = authorCards.flatMap(card => {
      const fields = Object.fromEntries(CHARACTER_STATE_TEXT_FIELDS.flatMap(field => {
        const node = authorStates.get(JSON.stringify([card.characterId, field]))
        return node ? [[field, `${node.value} @ch${firstVisibleChapter(node)}`]] : []
      }))
      if (!Object.keys(fields).length) return []
      return [core.writingLanguage === 'en-US'
        ? `${card.name} (${card.role || 'unknown'}) author state (time-bound to the annotated chapter, not permanent): ${JSON.stringify(fields)}`
        : `${card.name}（${card.role || '未知'}）作者状态（按标注章节理解，非永久约束）: ${JSON.stringify(fields)}`]
    })
    return { operation: request.operation, source, sourceHash: textHash(source.content), config,
      writingLanguage: core.writingLanguage, uiLocale: request.uiLocale, authorInputs: structuredClone(request.authorInputs),
      characterStates: stateLines.join('\n') || (core.writingLanguage === 'en-US' ? '(none)' : '（暂无）'),
      worldbuilding: core.worldbuilding, history, blueprints, ...(predecessor ? { predecessor } : {}),
      frozenGoals: withFrozenThreadCoverage(withChapterAvoidGoals(withChapterThreadGoals(freezeChapterGoals(source.chapterNumber, currentBlueprint?.keyEvents,
        [core.worldSetting, ...authorCards.map(card => card.notes)]), draftThreadTasks(db, source.id, source.chapterNumber), core.writingLanguage),
        currentBlueprint?.mustAvoid, core.writingLanguage), persisted?.frozenGoals),
      preflightFindings: currentBlueprint ? findBlueprintContinuityRisks(history.flatMap(item => item.projection ? [item.projection] : []), currentBlueprint, ConsistencyExemptionRepository.list(db)) : [],
      ...(confirmation ? { confirmation } : {}), ...(recheck ? { recheck } : {}) }
  })()
  return { frozen: reviewRevisionContextV2(materials, textHash(JSON.stringify(materials))), materials }
}
