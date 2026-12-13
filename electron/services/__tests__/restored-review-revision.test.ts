import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { closeProjectDatabase, getProjectDb, initProjectDatabase } from '../../database'
import { openCanonicalProjectFixture } from '../../../test/helpers/canonical-project-fixture'
import { CANONICAL_PROJECT_DIRECTORY } from '../../../src/shared/project-format'
import { createMainGenerationOwner } from '../main-generation-owner'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { readPortableCurrentAuthority } from '../portable-current-authority'
import { exportPortableProject } from '../project-archive-service'
import { restorePortableProject } from '../project-restore-service'
import { ReviewRepository } from '../../repositories/review-repository'
import { RevisionRepository } from '../../repositories/revision-repository'
import { ReviewCycleRepository } from '../../repositories/review-cycle-repository'
import { textHash } from '../../repositories/generation-run-repository'
import { createHumanConfirmedReviewSnapshot, renderHumanConfirmedReviewBrief, serializeHumanConfirmedReviewSnapshot } from '../../../src/shared/human-confirmed-review'
import { generationOutputContract, type BeginGenerationRequest } from '../../../src/shared/generation-owner-contract'
import type { ModelProfile } from '../../../src/shared/ipc-channels'
import type { PreparedReviewRevisionContext } from '../../../src/shared/review-revision-generation'
import { countDraftUnits } from '../../../src/shared/draft-units'
import { readReviewProof } from '../../../src/shared/review-proof'
import { inspectM03ReviewCycles } from '../../migrations/m03-review-cycle'
import { verifyCanonicalProjectData } from '../project-data-locator'
import type { ProjectSqliteWorkerOptions } from '../project-sqlite-host'
import { projectSqliteWorkerForTest } from '../../../test/helpers/portable-export-worker'
import { buildRecoveryEntries, EMPTY_RECOVERY_SOURCES, type ReviewEntry } from '../../../src/components/run/run-recovery'

let freezeAsV1 = false
vi.mock('../review-revision-context', async importOriginal => {
  const actual = await importOriginal<typeof import('../review-revision-context')>()
  return { ...actual, captureReviewRevisionContext: (...args: Parameters<typeof actual.captureReviewRevisionContext>) => {
    const captured = actual.captureReviewRevisionContext(...args)
    return freezeAsV1 ? { frozen: { version: 1 as const, ...captured.materials }, materials: captured.materials } : captured
  } }
})

const opening = '林岚走进北塔，灯火照亮了石阶。'.repeat(20)
const source = opening + '门闩上的裂纹仍在。'
const revised = opening + '门闩上的裂纹已用石蜡封住。'
const reinforced = opening + '门闩上的裂纹已用铁箍加固。'
interface DraftState { status: 'draft' | 'revised'; content: string; quote: string }
const unrevised: DraftState = { status: 'draft', content: source, quote: '门闩上的裂纹仍在' }
const waxed: DraftState = { status: 'revised', content: revised, quote: '门闩上的裂纹已用石蜡封住' }
const reportQuoting = (quote: string) => JSON.stringify({ summary: '发现门闩事实需要修复。',
  items: [{ category: '表达', severity: 'pass', description: '其余表达可接受。' }],
  goalReviews: [{ id: 'ch1:keyEvents:1', evidence: [{ quote }], description: '门闩裂纹尚未处理。', status: 'unmet' }] })
const report = reportQuoting(unrevised.quote)
const model: ModelProfile = { id: 'synthetic', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1', apiKey: 'synthetic-key',
  baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'],
  capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: true, usage: true } }
const materialDecision = (prompt: string, included: NonNullable<BeginGenerationRequest['materialDecision']>['included'] = []) => ({
  version: 1 as const, verdict: 'admitted' as const, promptHash: textHash(prompt),
  capacity: { maxInputUnits: 18_000, methodVersion: 'utf8-bytes-v1' as const, admittedUnits: included.reduce((sum, item) => sum + item.units, 0) },
  coverage: { required: included.length, included: included.length, complete: true }, included, omitted: [] })

let base = ''
let projectRoot = ''
const owners: Array<{ suspendForProjectClose(): void }> = []
let outputs: string[] = []

beforeEach(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'restored-review-'))
  projectRoot = path.join(base, 'book')
  fs.mkdirSync(projectRoot)
  openCanonicalProjectFixture(projectRoot)
  outputs = [report, revised]
})

afterEach(() => {
  freezeAsV1 = false
  for (const owner of owners.splice(0)) owner.suspendForProjectClose()
  closeProjectDatabase()
  fs.rmSync(base, { recursive: true, force: true })
})

const projectIdOf = (root: string) =>
  JSON.parse(fs.readFileSync(path.join(root, CANONICAL_PROJECT_DIRECTORY, 'project.json'), 'utf8')).projectId as string

function ownerFor(root: string, epoch: string) {
  const db = getProjectDb()!, projectId = projectIdOf(root)
  const storage = path.join(root, CANONICAL_PROJECT_DIRECTORY)
  const deps = { db, projectStorageRoot: storage, globalDataRoot: base, readBuiltinPrompt: () => '冻结的合成提示词' }
  const owner = createMainGenerationOwner({ database: db, projectId, epoch, assertCurrent: () => {},
    leases: new ModelExecutionLeaseRegistry({ loadModel: id => id === model.id ? model : null }),
    loadModel: id => id === model.id ? model : null,
    dispatch: async (_request, options) => { options.onVisible({ kind: 'delta', text: outputs.shift()! }); return { finishReason: 'stop', usage: null } },
    transferOrigin: () => readPortableCurrentAuthority({ database: db, projectStorageRoot: storage, projectId })?.originProjectId,
    buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(deps, { ...selection, projectId, epoch, modelReceipt, policy,
      outputContract: generationOutputContract(selection) }).binding,
    rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(deps, previous, epoch, modelReceipt,
      readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
  owners.push(owner)
  return { db, owner }
}
type Owner = ReturnType<typeof ownerFor>['owner']

function selection(prepared: PreparedReviewRevisionContext, nonce: string): BeginGenerationRequest {
  const review = prepared.context.operation === 'review-chapter'
  return { operation: prepared.context.operation, uiActionNonce: nonce, modelId: model.id, chapterNumber: 1,
    selectedDraftIds: [1], selectedFinalizedDraftIds: [], promptKeys: [review ? 'consistency_check' : 'refine_from_review'],
    skillStages: [review ? 'review' : 'refinement'], output: review ? 'structured-data' : 'visible-text',
    reviewRevisionContextId: prepared.contextId, authorInputs: [{ id: 'review-revision-context', text: JSON.stringify(prepared.context) }],
    ...(prepared.parentRootActionId ? { parentRootActionId: prepared.parentRootActionId } : {}) }
}

function seedChapter(db: Database.Database) {
  db.exec("INSERT INTO project_core(id,project_name,words_per_chapter) VALUES('main','合成审稿',100);"
    + " INSERT INTO blueprints(chapter_number,title,key_events) VALUES(1,'北塔','修复门闩上的裂纹');")
  db.prepare('INSERT INTO contents(id,body) VALUES(1,?)').run(source)
  db.exec("INSERT INTO drafts_all(id,chapter_number,version,status,content_id,word_count) VALUES(1,1,1,'draft',1,280)")
}

const expectedDraft = (draft: DraftState) => ({ chapterNumber: 1, version: 1, status: draft.status, contentHash: textHash(draft.content) })

async function reviewAndConfirm(owner: Owner, db: Database.Database, draft: DraftState = unrevised, nonce = 'review') {
  const prepared = owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
    expectedDraft: expectedDraft(draft), authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, nonce))
  owner.bindMaterialDecision(view.handle, materialDecision('检查门闩'))
  const run = await owner.execute({ handle: view.handle, invocationNonce: 'review-run',
    task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '检查门闩' }] } })
  const artifact = run.run.artifacts.at(-1)!
  const saved = owner.commitReview({ contextId: prepared.contextId, handle: view.handle,
    artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } })
  const snapshot = createHumanConfirmedReviewSnapshot({ sourceReviewId: saved.id, sourceDraft: saved.source,
    summary: '作者确认修复门闩', authorGuidance: '', items: [{ category: '本章目标', severity: 'error',
      description: '修复门闩上的裂纹\n门闩裂纹尚未处理。', quote: draft.quote, goalId: 'ch1:keyEvents:1', decision: 'apply', origin: 'ai' }] })!
  const content = serializeHumanConfirmedReviewSnapshot(snapshot)
  const confirmation = ReviewRepository.create({ baseDraftId: 1, content, expectedSource: saved.source }, db)
  return { reviewRoot: view.handle.rootActionId, snapshot, content, confirmationId: confirmation.id, draft }
}
type Confirmed = Awaited<ReturnType<typeof reviewAndConfirm>>

async function startRevision(owner: Owner, confirmed: Confirmed, output = revised) {
  const prepared = owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1,
    expectedDraft: expectedDraft(confirmed.draft),
    reviewSourceId: confirmed.confirmationId, confirmedReviewContent: confirmed.content, authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, 'revision'))
  const brief = renderHumanConfirmedReviewBrief(confirmed.snapshot, 'zh-CN')
  owner.bindMaterialDecision(view.handle, materialDecision('只修复门闩', [{ sourceId: `review:confirmed:${confirmed.confirmationId}`,
    revision: confirmed.confirmationId, contentHash: textHash(brief), category: 'author', required: true, units: Buffer.byteLength(brief) }]))
  await owner.execute({ handle: view.handle, invocationNonce: 'revision-run',
    task: { purpose: 'refine-from-review', output: 'visible-text', messages: [{ role: 'user', content: '只修复门闩' }] } })
  const candidate = owner.read(view.handle).candidates![0]!
  const composition = owner.composeVisible(view.handle, [candidate.artifactId], textHash(output), 'visible-append-v1')
  return { contextId: prepared.contextId, handle: view.handle, expectedCompositionHash: composition.textHash }
}

async function reviseFromConfirmation(owner: Owner, confirmed: Confirmed, output = revised) {
  return owner.commitRevision(await startRevision(owner, confirmed, output))
}

function merge(db: Database.Database, revisionId: number, from: string, to: string) {
  RevisionRepository.mergeIntoDraft({ revisionId, targetDraftId: 1, expectedDraftContent: from,
    mergedContent: to, wordCount: countDraftUnits(to) }, db)
}

async function recheck(owner: Owner, db: Database.Database, merged: string, evidenceQuote: string) {
  const cycle = db.prepare("SELECT cycle_id,merged_hash FROM review_cycles WHERE revision_status='merge-committed' ORDER BY rowid DESC LIMIT 1")
    .get() as { cycle_id: string; merged_hash: string }
  const prepared = owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
    expectedDraft: { chapterNumber: 1, version: 1, status: 'revised', contentHash: textHash(merged) },
    reviewCycleId: cycle.cycle_id, expectedMergedHash: cycle.merged_hash, authorInputs: [], uiLocale: 'zh-CN' })
  const view = owner.begin(selection(prepared, 'recheck'))
  const finding = db.prepare('SELECT finding_id,target_id FROM review_findings WHERE cycle_id=? AND target_id IS NOT NULL')
    .get(cycle.cycle_id) as { finding_id: string; target_id: string }
  outputs = [JSON.stringify({ summary: '门闩已修复。', items: [{ findingId: finding.finding_id, targetId: finding.target_id,
    resolved: true, evidenceQuote, reason: '正文出现新证据。' }] })]
  owner.bindMaterialDecision(view.handle, materialDecision('复核门闩'))
  const run = await owner.execute({ handle: view.handle, invocationNonce: 'recheck-run',
    task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '复核门闩' }] } })
  const artifact = run.run.artifacts.at(-1)!
  return { cycleId: cycle.cycle_id, receipt: owner.commitReview({ contextId: prepared.contextId, handle: view.handle,
    artifact: { artifactId: artifact.artifactId, revision: artifact.revision, textHash: artifact.textHash } }) }
}

async function completeFreshCycle(owner: Owner, db: Database.Database, from: DraftState, to: string, evidenceQuote: string) {
  outputs = [reportQuoting(from.quote), to]
  const fresh = await reviewAndConfirm(owner, db, from, 'fresh-review')
  const saved = await reviseFromConfirmation(owner, fresh, to)
  expect(saved).toMatchObject({ kind: 'revision', revisionStatus: 'pending', content: to })
  merge(db, saved.id, from.content, to)
  const done = await recheck(owner, db, to, evidenceQuote)
  expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
}

async function exportAndRestore(from = projectRoot, label = 'restored'): Promise<string> {
  for (const owner of owners.splice(0)) owner.suspendForProjectClose()
  const archivePath = path.join(base, `${randomUUID()}.ainovel`)
  await exportPortableProject({ sourceProjectRoot: from,
    projectSession: { projectId: projectIdOf(from), projectPath: from, leaseId: 'lease' },
    targetArchivePath: archivePath, attemptParentPath: base, assertCurrentContext: () => undefined,
    assets: { snapshot: () => ({ files: [], semanticCounts: { 'provided-assets': 0 }, omittedItems: [],
      transferReceiptIds: [], historyProjectionIds: [], verifyUnchanged: () => undefined }) } })
  const restoredRoot = path.join(base, label)
  await restorePortableProject({ archivePath, targetProjectRoot: restoredRoot })
  closeProjectDatabase()
  initProjectDatabase(restoredRoot)
  return restoredRoot
}

describe('从存档恢复的书在老章节上审修（#702）', () => {
  it('恢复前作者确认过的审稿：恢复后按它修稿报恢复前的审稿；重新审稿后修稿、合并、复核能走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, unrevised, revised, waxed.quote)
  })

  it('恢复前合并过、待复核的章：恢复后复核报恢复前的审稿；重新审稿后修稿、合并、复核能走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    merge(original.db, saved.id, source, revised)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    await expect(recheck(restored.owner, restored.db, revised, waxed.quote)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
  })

  it('恢复前留着待合并的修稿：恢复后合并，合并后的复核报恢复前的审稿', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    merge(restored.db, saved.id, source, revised)
    await expect(recheck(restored.owner, restored.db, revised, waxed.quote)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
  })

  it('连续恢复两次：最早那本书里的审稿同样报恢复前的审稿', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const once = await exportAndRestore()
    const twice = await exportAndRestore(once, 'restored-twice')

    const restored = ownerFor(twice, 'epoch-restored-twice')
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
  })

  it('没导出过的书：审稿、修稿、合并、复核照常走完', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    await completeFreshCycle(original.owner, original.db, unrevised, revised, waxed.quote)
  })

  it('恢复前留着没保存的审稿和修稿：恢复后的可恢复列表不抛错，也不标读坏', async () => {
    outputs = [report, revised, report]
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const unsavedRevision = await startRevision(original.owner, confirmed)
    const prepared = original.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expectedDraft(unrevised), authorInputs: [], uiLocale: 'zh-CN' })
    const unsavedReview = original.owner.begin(selection(prepared, 'second-review'))
    original.owner.bindMaterialDecision(unsavedReview.handle, materialDecision('再审一次'))
    await original.owner.execute({ handle: unsavedReview.handle, invocationNonce: 'second-review-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '再审一次' }] } })
    expect(original.owner.listRecovery()).toMatchObject({ partial: false })
    expect(original.owner.listRecovery().reviews.map(item => item.view.handle.runId).sort())
      .toEqual([unsavedRevision.handle.runId, unsavedReview.handle.runId].sort())
    const restoredRoot = await exportAndRestore()

    expect(ownerFor(restoredRoot, 'epoch-restored').owner.listRecovery()).toMatchObject({ partial: false })
  })
})

describe('升级前写下的审修循环导出时封存（#702 PR 3）', () => {
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])

  it('老章节走完一轮 v1 审修：恢复后证明是封存形、从严校验通过；在老章节重新审稿、修稿、合并、复核能走完', async () => {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    await completeFreshCycle(original.owner, original.db, unrevised, revised, waxed.quote)
    freezeAsV1 = false
    expect(proofKinds(original.db)).toEqual(['v1', 'v1', 'v1'])
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(proofKinds(restored.db)).toEqual(['sealed', 'sealed', 'sealed'])
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
    expect(restored.owner.listRecovery()).toMatchObject({ partial: false })
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
    expect(proofKinds(restored.db)).toEqual(['sealed', 'sealed', 'sealed', 'v2', 'v2', 'v2'])
  })
})

describe('打开老书整理源库后，升级前开始的审修循环在源库里接着走完（#702 PR 4）', () => {
  let worker: ProjectSqliteWorkerOptions
  beforeAll(async () => { worker = await projectSqliteWorkerForTest() }, 60_000)
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])

  function oldBook() {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    original.db.prepare("UPDATE project_core SET world_setting=? WHERE id='main'").run('北塔的规矩：夜里不点灯，门闩只许守塔人碰。'.repeat(1200))
    return original
  }

  async function reopen() {
    freezeAsV1 = false
    for (const owner of owners.splice(0)) owner.suspendForProjectClose()
    closeProjectDatabase()
    initProjectDatabase(projectRoot, await verifyCanonicalProjectData(projectRoot, worker))
    return ownerFor(projectRoot, 'epoch-1')
  }

  it('确认了审稿还没修：整理后按它修稿、合并、复核能走完', async () => {
    const original = oldBook()
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed'])

    const saved = await reviseFromConfirmation(reopened.owner, confirmed)
    merge(reopened.db, saved.id, source, revised)
    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'v2', 'v2'])
  })

  it('修稿保存了待合并：整理后合并、复核能走完', async () => {
    const original = oldBook()
    const saved = await reviseFromConfirmation(original.owner, await reviewAndConfirm(original.owner, original.db))
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'sealed'])

    merge(reopened.db, saved.id, source, revised)
    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
  })

  it('合并了待复核：整理后复核能走完；导出恢复后从严校验通过，在这章重新审稿、修稿、合并、复核能走完', async () => {
    const original = oldBook()
    const saved = await reviseFromConfirmation(original.owner, await reviewAndConfirm(original.owner, original.db))
    merge(original.db, saved.id, source, revised)
    const reopened = await reopen()
    expect(proofKinds(reopened.db)).toEqual(['sealed', 'sealed'])

    const done = await recheck(reopened.owner, reopened.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    const restoredRoot = await exportAndRestore()
    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(inspectM03ReviewCycles(restored.db)).toEqual({ structureOk: true, unprovable: [] })
    await completeFreshCycle(restored.owner, restored.db, waxed, reinforced, '门闩上的裂纹已用铁箍加固')
  })
})

describe('升级前写下的 v1 审修证明，升级后只读不写（#870）', () => {
  const proofKinds = (db: Database.Database) => (db.prepare('SELECT binding_json FROM generation_runs ORDER BY rowid').pluck().all() as string[])
    .map(json => readReviewProof(JSON.parse(json).sourceManifest, textHash))
    .flatMap(proof => proof.kind === 'absent' ? [] : [proof.kind === 'recomputable' ? `v${proof.context.version}` : proof.kind])
  const stored = (db: Database.Database) => ({
    rows: db.prepare('SELECT (SELECT COUNT(*) FROM reviews),(SELECT COUNT(*) FROM revisions),(SELECT COUNT(*) FROM review_cycles)').raw().get(),
    runs: db.prepare('SELECT run_id,binding_json FROM generation_runs ORDER BY run_id').all(),
    attempts: db.prepare('SELECT attempt_id,usage_receipt_json FROM generation_attempts ORDER BY attempt_id').all(),
    artifacts: db.prepare('SELECT artifact_id,status,artifact_json FROM generation_artifacts ORDER BY artifact_id').all(),
  })

  function upgrade() {
    freezeAsV1 = false
    for (const owner of owners.splice(0)) owner.suspendForProjectClose()
    closeProjectDatabase()
    initProjectDatabase(projectRoot)
    return ownerFor(projectRoot, 'epoch-upgraded')
  }

  it('没保存的审稿和修稿：升级后仍列在可恢复区，不能续跑，生成的文字逐字可复制，读恢复不写库', async () => {
    outputs = [report, revised, report]
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const revision = await startRevision(original.owner, confirmed)
    const prepared = original.owner.prepareReviewRevision({ operation: 'review-chapter', draftId: 1,
      expectedDraft: expectedDraft(unrevised), authorInputs: [], uiLocale: 'zh-CN' })
    const review = original.owner.begin(selection(prepared, 'second-review'))
    original.owner.bindMaterialDecision(review.handle, materialDecision('再审一次'))
    await original.owner.execute({ handle: review.handle, invocationNonce: 'second-review-run',
      task: { purpose: 'review-chapter', output: 'structured-data', messages: [{ role: 'user', content: '再审一次' }] } })
    const upgraded = upgrade()
    expect(proofKinds(upgraded.db)).toEqual(['v1', 'v1', 'v1'])
    const before = stored(upgraded.db)

    const list = upgraded.owner.listRecovery()
    expect(list.partial).toBe(false)
    const entries = buildRecoveryEntries({ ...EMPTY_RECOVERY_SOURCES, reviews: list.reviews }, 'zh-CN') as ReviewEntry[]
    for (const [runId, text] of [[review.handle.runId, report], [revision.handle.runId, revised]] as const) {
      const recovery = list.reviews.find(item => item.view.handle.runId === runId)?.recovery
      expect(recovery, `${runId} 列在可恢复区`).toMatchObject({ canResume: false, sourceStatus: 'conflict', context: { version: 1 } })
      expect(recovery!.contextId).toBeUndefined()
      expect(entries.find(entry => entry.key === runId)).toMatchObject({ canAct: false, saved: false,
        notes: ['这次运行来自旧版本；候选仍可复制，不能直接保存。'], artifacts: [expect.objectContaining({ text })] })
    }
    for (const handle of [review.handle, revision.handle])
      await expect(upgraded.owner.resume(handle)).rejects.toThrow('GENERATION_REVIEW_CONTEXT_CHANGED')
    const fresh = upgraded.owner.prepareReviewRevision({ operation: 'refine-from-review', draftId: 1, expectedDraft: expectedDraft(unrevised),
      reviewSourceId: confirmed.confirmationId, confirmedReviewContent: confirmed.content, authorInputs: [], uiLocale: 'zh-CN' })
    expect(() => upgraded.owner.commitRevision({ ...revision, contextId: fresh.contextId })).toThrow('GENERATION_REVIEW_CONTEXT_REQUIRED')
    expect(stored(upgraded.db)).toEqual(before)
  })

  it('已保存、没封存的 v1 审稿：升级后按它修稿、合并、复核能走完', async () => {
    freezeAsV1 = true
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const upgraded = upgrade()
    expect(proofKinds(upgraded.db)).toEqual(['v1'])
    expect(upgraded.owner.listRecovery()).toMatchObject({ reviews: [], partial: false })

    const saved = await reviseFromConfirmation(upgraded.owner, confirmed)
    merge(upgraded.db, saved.id, source, revised)
    const done = await recheck(upgraded.owner, upgraded.db, revised, waxed.quote)
    expect(done.receipt).toMatchObject({ kind: 'review', reviewCycle: { cycleId: done.cycleId, disposition: 'completed' } })
    expect(proofKinds(upgraded.db)).toEqual(['v1', 'v2', 'v2'])
    expect(inspectM03ReviewCycles(upgraded.db)).toEqual({ structureOk: true, unprovable: [] })
  })
})

describe('审稿数据随审稿一并标出恢复前的审修循环（#702）', () => {
  const cycleOf = (db: Database.Database, reviewId: number, root: string) => ReviewCycleRepository.getByReviewId(reviewId, db, projectIdOf(root))
  const latestReviewId = (db: Database.Database) =>
    (db.prepare('SELECT review_id FROM review_cycles ORDER BY rowid DESC LIMIT 1').get() as { review_id: number }).review_id

  it('恢复前的审稿标恢复前，与按它修稿报的错一致；同章重新审稿后新的审稿数据不再标', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    expect(cycleOf(restored.db, confirmed.snapshot.sourceReviewId, restoredRoot)).toMatchObject({ restoredHistory: true })
    await expect(reviseFromConfirmation(restored.owner, confirmed)).rejects.toThrow('GENERATION_REVIEW_RESTORED_HISTORY')
    await completeFreshCycle(restored.owner, restored.db, unrevised, revised, waxed.quote)
    expect(cycleOf(restored.db, latestReviewId(restored.db), restoredRoot)).not.toHaveProperty('restoredHistory')
  })

  it('没导出过的书：审稿数据不带恢复前的字段', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    expect(cycleOf(original.db, confirmed.snapshot.sourceReviewId, projectRoot)).not.toHaveProperty('restoredHistory')
  })

  it('恢复前留着待合并的修稿：恢复后合并照常，回执不带复验，不会自动发起必然失败的复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    const receipt = RevisionRepository.mergeIntoDraft({ revisionId: saved.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, restored.db, projectIdOf(restoredRoot))
    expect(receipt).toMatchObject({ status: 'revised', idempotent: false })
    expect(receipt).not.toHaveProperty('reviewCycle')
    expect(cycleOf(restored.db, confirmed.snapshot.sourceReviewId, restoredRoot))
      .toMatchObject({ revisionStatus: 'merge-committed', recheckDisposition: 'required', restoredHistory: true })
  })

  it('恢复前留着待合并的修稿：待合并列表不说合并后会复验；没有循环的直接修稿也不说', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const restoredRoot = await exportAndRestore()

    const { db } = ownerFor(restoredRoot, 'epoch-restored')
    const contentId = db.prepare('INSERT INTO contents (body) VALUES (?)').run(revised).lastInsertRowid
    const direct = { id: Number(db.prepare(`INSERT INTO revisions (base_draft_id, revision_index, revision_type, source_draft_chapter_number,
      source_draft_version, source_draft_status, source_content, content_id, word_count) SELECT 1, MAX(revision_index) + 1, 'refine', 1, 1, 'draft', ?, ?, ? FROM revisions WHERE base_draft_id = 1`)
      .run(source, contentId, countDraftUnits(revised)).lastInsertRowid) }
    const pending = RevisionRepository.getPending(1, projectIdOf(restoredRoot))
    expect(pending.map(revision => revision.id)).toEqual([saved.id, direct.id])
    expect(pending.map(revision => revision.recheckOnMerge)).toEqual([undefined, undefined])
  })

  it('恢复后重新审稿修出的稿：待合并列表说合并后会复验', async () => {
    ownerFor(projectRoot, 'epoch-1')
    seedChapter(getProjectDb()!)
    const restoredRoot = await exportAndRestore()

    const restored = ownerFor(restoredRoot, 'epoch-restored')
    const fresh = await reviewAndConfirm(restored.owner, restored.db, unrevised, 'fresh-review')
    const saved = await reviseFromConfirmation(restored.owner, fresh)
    const [pending] = RevisionRepository.getPending(1, projectIdOf(restoredRoot))
    expect(pending).toMatchObject({ id: saved.id, recheckOnMerge: true })
  })

  it('没导出过的书：按审稿修出的待合并修稿说合并后会复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const [pending] = RevisionRepository.getPending(1, projectIdOf(projectRoot))
    expect(pending).toMatchObject({ id: saved.id, recheckOnMerge: true })
  })

  it('没导出过的书：合并按审稿修出的稿，回执照常带复验', async () => {
    const original = ownerFor(projectRoot, 'epoch-1')
    seedChapter(original.db)
    const confirmed = await reviewAndConfirm(original.owner, original.db)
    const saved = await reviseFromConfirmation(original.owner, confirmed)
    const receipt = RevisionRepository.mergeIntoDraft({ revisionId: saved.id, targetDraftId: 1, expectedDraftContent: source,
      mergedContent: revised, wordCount: countDraftUnits(revised) }, original.db, projectIdOf(projectRoot))
    expect(receipt.reviewCycle).toMatchObject({ disposition: 'required' })
  })
})

vi.setConfig({ testTimeout: 60_000 })
