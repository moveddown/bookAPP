import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  closeProjectDatabase,
  createProjectDatabase,
  getCurrentProjectPath,
  getProjectDb,
  initProjectDatabase,
} from '../../database'
import { BlueprintRepository } from '../../repositories/blueprint-repository'
import {
  closeConnection,
  listDocuments,
  parsePortableKnowledgeSnapshot,
  restorePortableKnowledgeSnapshot,
  search,
} from '../../vector-store'
import { createCanonicalProjectManifest, parseCanonicalProjectManifest } from '../../../src/shared/project-format'
import { extractPortableProjectArchive, writePortableProjectArchive } from '../portable-project-archive'
import type { PortableProjectManifest } from '../portable-project-format'
import { exportPortableProject, type ExportPortableProjectInput } from '../project-archive-service'
import { restorePortableProject } from '../project-restore-service'
import { parsePortableTransferAuthority } from '../portable-transfer-authority'
import { createPortableProjectAssetProvider } from '../portable-project-assets'
import { activateCanonicalProjectData, deactivateProjectData } from '../project-data-locator'
import { importLegacyProjectCopy } from '../legacy-project-copy-import'
import { ChapterDeletionRepository } from '../../repositories/chapter-deletion-repository'
import { DraftRepository } from '../../repositories/draft-repository'
import { FinalizationRepository } from '../../repositories/finalization-repository'
import { ChapterDeletionService } from '../chapter-deletion-service'
import { readPortableCurrentAuthority } from '../portable-current-authority'
import { readPortableRuntimeFreeze } from '../portable-runtime-freeze'
import { createProjectArchiveRoundtripFixture } from '../../../test/desktop/project-archive.fixture'
import { readDocumentCopy } from '../../knowledge-base'
import { captureGenerationKnowledge } from '../generation-knowledge-source'
import { GenerationRunRepository, textHash } from '../../repositories/generation-run-repository'
import { createGenerationRunService, type GenerationRunServiceDependencies } from '../generation-run-service'
import { createMainGenerationOwner } from '../main-generation-owner'
import { withReFsHardLinkNames } from './refs-hard-link-fixture'
import { ModelExecutionLeaseRegistry } from '../model-execution-lease'
import { buildGenerationSourceBinding, rebuildGenerationSourceBinding } from '../generation-source-binding'
import { readMainGenerationPolicy } from '../main-generation-plan'
import { generationOutputContract } from '../../../src/shared/generation-owner-contract'
import { getBuiltinPromptTemplate } from '../../../src/services/builtin-prompt-templates'
import { readBuiltinWritingSkill } from '../../../src/shared/builtin-writing-skills'
import type { ModelProfile } from '../../../src/shared/ipc-channels'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
const roots: string[] = []
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const restoreJournalPath = (target: string) => {
  const resolved = path.resolve(target).replace(/^\\\\\?\\/u, '')
  const normalized = process.platform === 'win32' ? resolved.toLocaleLowerCase('en-US') : resolved
  return path.join(path.dirname(resolved), `.portable-project-restore-${sha256(normalized).slice(0, 32)}.json`)
}

interface Fixture {
  base: string
  sourceRoot: string
  sourceStorage: string
  archive: string
  targetRoot: string
  attemptParent: string
  sourceProjectId: string
  currentBody: string
}

function fixture(): Fixture {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'b01-restore-service-'))
  roots.push(base)
  const sourceRoot = path.join(base, '源项目')
  const sourceStorage = path.join(sourceRoot, '.ai-novel')
  const attemptParent = path.join(base, 'export-attempts')
  fs.mkdirSync(sourceStorage, { recursive: true })
  fs.mkdirSync(attemptParent)
  const sourceProjectId = randomUUID()
  fs.writeFileSync(path.join(sourceStorage, 'project.json'), JSON.stringify(createCanonicalProjectManifest({
    projectId: sourceProjectId,
    createdAt: '2026-09-20T00:00:00.000Z',
  })))
  createProjectDatabase(sourceRoot, Buffer.alloc(32, 7))
  initProjectDatabase(sourceRoot)
  BlueprintRepository.listPendingCharacterSyncOperations()
  closeProjectDatabase()
  const oldBody = '旧版定稿。'
  const currentBody = '当前定稿，作者路径 C:\\设定\\雨夜.txt 必须原样。'
  const db = new Database(path.join(sourceStorage, 'project.db'))
  db.pragma('foreign_keys = ON')
  try {
    db.prepare("INSERT INTO project_core(id,project_name,writing_language) VALUES('main','雨夜','zh-CN')").run()
    db.prepare('INSERT INTO contents(id,body) VALUES(1,?),(2,?)').run(oldBody, currentBody)
    db.prepare(`INSERT INTO drafts_all(id,chapter_number,version,status,source,content_id,word_count,source_dependencies)
      VALUES(1,1,1,'finalized','write',1,?,'[]'),(2,1,2,'finalized','rewrite',2,?,'[]')`)
      .run(oldBody.length, currentBody.length)
    db.prepare(`INSERT INTO finalization_outbox_all(
      finalization_id,draft_id,chapter_number,chapter_title,content_hash,content_revision,content_snapshot,
      target_file_name,publication_status,last_error
    ) VALUES(?,1,1,'旧雨',?,1,?,'旧雨.md','published',''),(?,2,1,'新雨',?,1,?,'新雨.md','pending','')`)
      .run('finalization-old', sha256(oldBody), oldBody, 'finalization-current', sha256(currentBody), currentBody)
    db.prepare(`INSERT INTO summary_snapshots_all(
      id,draft_id,chapter_number,chapter_notes,source_finalization_id,source_content_hash,projection_generation
    ) VALUES(1,1,1,'旧摘要','finalization-old',?,1),(2,2,1,'当前摘要','finalization-current',?,2)`)
      .run(sha256(oldBody), sha256(currentBody))
  } finally { db.close() }
  return {
    base,
    sourceRoot,
    sourceStorage,
    archive: path.join(base, 'project.ainovel'),
    targetRoot: path.join(base, '恢复项目'),
    attemptParent,
    sourceProjectId,
    currentBody,
  }
}

function exportInput(f: Fixture): ExportPortableProjectInput {
  return {
    sourceProjectRoot: f.sourceRoot,
    projectSession: { projectId: f.sourceProjectId, projectPath: f.sourceRoot, leaseId: 'lease' },
    targetArchivePath: f.archive,
    attemptParentPath: f.attemptParent,
    assertCurrentContext: () => undefined,
    assets: { snapshot: () => ({ files: [] }) },
    snapshotGeneration: 'restore-roundtrip-1',
    now: () => new Date('2026-09-21T00:00:00.000Z'),
  }
}

async function exportedFixture(): Promise<Fixture> {
  const f = fixture()
  await exportPortableProject(exportInput(f))
  return f
}

async function archiveWithout(f: Fixture, archivePath: string): Promise<string> {
  const unpackParent = path.join(f.base, `variant-${randomUUID()}`)
  fs.mkdirSync(unpackParent)
  const unpacked = await extractPortableProjectArchive({ archivePath: f.archive, stagingParentPath: unpackParent })
  const key = archivePath.toLocaleLowerCase('en-US')
  const entries = unpacked.manifest.entries.filter(entry => entry.path.toLocaleLowerCase('en-US') !== key)
  const total = entries.reduce((sum, entry) => sum + entry.byteSize, 0)
  const manifest: PortableProjectManifest = {
    ...unpacked.manifest,
    entries,
    declaredUncompressedBytes: total,
    declaredCompressedBytes: total,
  }
  const target = path.join(f.base, `missing-${randomUUID()}.ainovel`)
  await writePortableProjectArchive({
    manifest,
    sources: entries.map(entry => ({ entry, sourcePath: path.join(unpacked.stagingPath, ...entry.path.split('/')) })),
    targetPath: target,
  })
  return target
}

async function corruptArchiveEntry(f: Fixture, archivePath: string): Promise<string> {
  const unpackParent = path.join(f.base, `variant-${randomUUID()}`)
  fs.mkdirSync(unpackParent)
  const unpacked = await extractPortableProjectArchive({ archivePath: f.archive, stagingParentPath: unpackParent })
  const file = path.join(unpacked.stagingPath, ...archivePath.split('/'))
  fs.writeFileSync(file, '{')
  const entries = unpacked.manifest.entries.map(entry => entry.path === archivePath
    ? { ...entry, byteSize: 1, sha256: sha256('{') } : entry)
  const total = entries.reduce((sum, entry) => sum + entry.byteSize, 0)
  const target = path.join(f.base, `corrupt-${randomUUID()}.ainovel`)
  await writePortableProjectArchive({
    manifest: { ...unpacked.manifest, entries, declaredUncompressedBytes: total, declaredCompressedBytes: total },
    sources: entries.map(entry => ({ entry, sourcePath: path.join(unpacked.stagingPath, ...entry.path.split('/')) })),
    targetPath: target,
  })
  return target
}

async function archiveWithExtra(f: Fixture, archivePath: string): Promise<string> {
  const unpackParent = path.join(f.base, `variant-${randomUUID()}`)
  fs.mkdirSync(unpackParent)
  const unpacked = await extractPortableProjectArchive({ archivePath: f.archive, stagingParentPath: unpackParent })
  const sourcePath = path.join(unpacked.stagingPath, `extra-${randomUUID()}.txt`)
  fs.writeFileSync(sourcePath, 'reserved')
  const entry = { path: archivePath, byteSize: 8, sha256: sha256('reserved'), disposition: 'author-content' as const }
  const entries = [...unpacked.manifest.entries, entry]
  const total = entries.reduce((sum, item) => sum + item.byteSize, 0)
  const target = path.join(f.base, `reserved-${randomUUID()}.ainovel`)
  await writePortableProjectArchive({
    manifest: { ...unpacked.manifest, entries, declaredUncompressedBytes: total, declaredCompressedBytes: total },
    sources: [
      ...unpacked.manifest.entries.map(item => ({
        entry: item,
        sourcePath: path.join(unpacked.stagingPath, ...item.path.split('/')),
      })),
      { entry, sourcePath },
    ],
    targetPath: target,
  })
  return target
}

afterEach(() => {
  closeProjectDatabase()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('portable project restore service', () => {
  it('archives a verified legacy copy with readable unreceipted prose while rejecting new unreceipted finalizations', async () => {
    const f = fixture(), legacyRoot = path.join(f.base, 'legacy'), legacyStorage = path.join(legacyRoot, '.vela')
    fs.mkdirSync(legacyStorage, { recursive: true })
    const old = new Database(path.join(legacyStorage, 'vela.db'))
    old.exec(fs.readFileSync(new URL('./legacy-v110-schema.sql', import.meta.url), 'utf8'))
    old.prepare("INSERT INTO project_core(id,project_name,characters_arch) VALUES('main','旧小说','')").run()
    old.prepare("INSERT INTO contents(id,body) VALUES(1,'原始旧定稿')").run()
    old.prepare("INSERT INTO drafts(id,chapter_number,version,content_id,status) VALUES(1,1,1,1,'finalized')").run()
    old.close()
    const copiedRoot = path.join(f.base, 'copied')
    const imported = await importLegacyProjectCopy({ sourceRoot: legacyRoot, targetRoot: copiedRoot, preflightOptions: { maxNativePathCharacters: 4096 } })
    expect(imported.state).toBe('ready')
    if (imported.state !== 'ready') throw new Error(imported.code)
    const copiedInput = { ...exportInput(f), sourceProjectRoot: copiedRoot,
      projectSession: { projectId: imported.projectId, projectPath: copiedRoot, leaseId: 'copy' } }
    await exportPortableProject(copiedInput)
    await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    const restored = new Database(path.join(f.targetRoot, '.ai-novel', 'project.db'), { readonly: true })
    try { expect(restored.prepare('SELECT c.body FROM drafts d JOIN contents c ON c.id=d.content_id WHERE d.id=1').pluck().get()).toBe('原始旧定稿') }
    finally { restored.close() }
    const copy = new Database(path.join(copiedRoot, '.ai-novel', 'project.db'))
    copy.exec("INSERT INTO contents(id,body) VALUES(2,'无凭据新定稿'); INSERT INTO drafts_all(id,chapter_number,version,content_id,status) VALUES(2,2,1,2,'finalized')")
    copy.close()
    await expect(exportPortableProject({ ...copiedInput, targetArchivePath: path.join(f.base, 'invalid.ainovel') }))
      .rejects.toThrow('PORTABLE_TRANSFER_AUTHORITY_INVALID')
  })

  it('keeps transferred history valid after a local chapter deletion without accepting missing or frozen proof', async () => {
    const f = await exportedFixture()
    const receipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    initProjectDatabase(f.targetRoot)
    const db = getProjectDb()!
    const read = () => readPortableCurrentAuthority({ database: db, projectStorageRoot: path.join(f.targetRoot, '.ai-novel'), projectId: receipt.targetProjectId })
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    const deletion = ChapterDeletionRepository.begin({ operationId: 'delete-restored', draftId: 2, chapterNumber: 1 })
    expect(deletion.status).toBe('pending')
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    for (const change of [
      "finalization_id='wrong'",
      "legacy_knowledge_authorization='required'",
      "legacy_knowledge_authorization='consumed', legacy_knowledge_authorized_at=''",
      "status='authorization_required'",
    ]) {
      db.exec('SAVEPOINT invalid_deletion')
      try { db.exec(`UPDATE chapter_deletion_operations SET ${change}`); expect(read).toThrow('PORTABLE_CURRENT_AUTHORITY_INVALID') }
      finally { db.exec('ROLLBACK TO invalid_deletion'); db.exec('RELEASE invalid_deletion') }
    }
    db.exec("UPDATE chapter_deletion_operations SET status='completed'")
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    db.exec('SAVEPOINT missing_deletion')
    try { db.exec('DELETE FROM chapter_deletion_operations'); expect(read).toThrow('PORTABLE_CURRENT_AUTHORITY_INVALID') }
    finally { db.exec('ROLLBACK TO missing_deletion'); db.exec('RELEASE missing_deletion') }
    const freezeFile = path.join(f.targetRoot, '.ai-novel', 'portable-runtime-freeze.json')
    const freeze = JSON.parse(fs.readFileSync(freezeFile, 'utf8'))
    freeze.records.push({ projectionId: 'history:chapter_deletion_operations:delete-restored', table: 'chapter_deletion_operations',
      recordId: 'delete-restored', terminalState: 'completed', projection: {}, projectionHash: sha256('{}'),
      excludedFields: [], nonReplayable: true, originalReceiptVerified: false })
    fs.writeFileSync(freezeFile, JSON.stringify(freeze))
    expect(read).toThrow('PORTABLE_CURRENT_AUTHORITY_INVALID')
  })

  it('回收站非空时便携往返：作品照常打开，回收站一项原样带过去，只能以被删稿开新稿；导入后再删的章同样（#564）', async () => {
    const f = fixture()
    initProjectDatabase(f.sourceRoot)
    const trashedBody = '第二章已删定稿，回收站里的正文。'
    const trashedDraft = DraftRepository.create({ chapterNumber: 2, source: 'write', content: trashedBody, wordCount: trashedBody.length })
    FinalizationRepository.commit({ finalizationId: 'finalization-trashed', draftId: trashedDraft, chapterNumber: 2, chapterTitle: '残页',
      content: trashedBody, contentHash: sha256(trashedBody), contentRevision: 1, targetFileName: '残页.md' })
    const keptBody = '第三章，导入后才删。'
    const keptDraft = DraftRepository.create({ chapterNumber: 3, source: 'write', content: keptBody, wordCount: keptBody.length })
    FinalizationRepository.commit({ finalizationId: 'finalization-kept', draftId: keptDraft, chapterNumber: 3, chapterTitle: '余烬',
      content: keptBody, contentHash: sha256(keptBody), contentRevision: 1, targetFileName: '余烬.md' })
    ChapterDeletionRepository.begin({ operationId: 'trash-before-export', draftId: trashedDraft, chapterNumber: 2 })
    ChapterDeletionRepository.markProjection('trash-before-export', 'manuscript', 'completed')
    expect(ChapterDeletionRepository.settle('trash-before-export').status).toBe('completed')
    closeProjectDatabase()

    await exportPortableProject(exportInput(f))
    const receipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    initProjectDatabase(f.targetRoot)
    const db = getProjectDb()!
    const read = () => readPortableCurrentAuthority({ database: db, projectStorageRoot: path.join(f.targetRoot, '.ai-novel'), projectId: receipt.targetProjectId })
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    expect(db.prepare('SELECT 1 FROM drafts WHERE id=?').get(trashedDraft)).toBeUndefined()
    expect(db.prepare('SELECT c.body FROM drafts_all d JOIN contents c ON c.id=d.content_id WHERE d.id=?').pluck().get(trashedDraft)).toBe(trashedBody)
    const service = new ChapterDeletionService({ createOperationId: () => 'trash-after-import',
      cleaner: { async removeManuscript() {}, async removeKnowledgeDocument() {} },
      finalizations: { retry: async () => { throw new Error('IMPORTED_FINALIZATION_NOT_REPUBLISHED') } } })
    expect(service.listTrash()).toEqual({ success: true, damaged: [], entries: [expect.objectContaining({
      deletionId: 'trash-before-export', draftId: trashedDraft, chapterNumber: 2, restoreMode: 'reopen-as-draft' })] })
    const reopened = await service.restore(f.targetRoot, receipt.targetProjectId,
      { deletionId: 'trash-before-export', draftId: trashedDraft, expectedMode: 'reopen-as-draft' })
    expect(reopened).toMatchObject({ success: true, outcome: 'reopened-as-draft', chapterNumber: 2, created: true })
    expect(reopened.success && DraftRepository.getFull(reopened.draftId)).toMatchObject({ status: 'draft', content: trashedBody })

    const deleting = await service.delete(f.targetRoot, { draftId: keptDraft, chapterNumber: 3 })
    expect(deleting).toMatchObject({ success: false, failure: { code: 'CHAPTER_DELETE_LEGACY_KNOWLEDGE_CHECK_REQUIRED' } })
    expect(await service.confirmLegacyKnowledgeAbsent(f.targetRoot, 'trash-after-import')).toMatchObject({ success: true, committed: true })
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    expect(service.listTrash()).toMatchObject({ entries: expect.arrayContaining([
      expect.objectContaining({ deletionId: 'trash-after-import', draftId: keptDraft, restoreMode: 'reopen-as-draft' })]) })
    await expect(service.restore(f.targetRoot, receipt.targetProjectId, { deletionId: 'trash-after-import', draftId: keptDraft, expectedMode: 'into-gap' }))
      .rejects.toThrow(/^CHAPTER_RESTORE_MODE_CHANGED$/u)
    expect(await service.restore(f.targetRoot, receipt.targetProjectId, { deletionId: 'trash-after-import', draftId: keptDraft, expectedMode: 'reopen-as-draft' }))
      .toMatchObject({ success: true, outcome: 'reopened-as-draft', chapterNumber: 3, created: true })
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
    expect(await service.purge(f.targetRoot, { all: true })).toEqual({ success: true, purged: ['trash-after-import', 'trash-before-export'], alreadyGone: [] })
    expect(read()?.originProjectId).toBe(f.sourceProjectId)
  })

  it('restores and acknowledges a knowledge snapshot above the small metadata limit', async () => {
    const f = fixture(), text = '知识原文。'.repeat(300_000)
    expect(Buffer.byteLength(text)).toBeGreaterThan(4 * 1024 * 1024)
    await restorePortableKnowledgeSnapshot(f.sourceStorage, { version: 1, documents: [{
      docId: 'large-knowledge', fileName: '资料.txt', corpusKind: 'reference', chunks: [{ chunkIndex: 0, text }],
    }] })
    closeConnection(f.sourceStorage)
    await exportPortableProject({ ...exportInput(f), assets: createPortableProjectAssetProvider() })
    const receipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    expect(await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })).toEqual(receipt)
    const snapshot = parsePortableKnowledgeSnapshot(JSON.parse(fs.readFileSync(path.join(f.targetRoot, '.ai-novel', 'portable-knowledge-source.json'), 'utf8')))
    expect(snapshot.documents[0]?.chunks[0]?.text).toBe(text)
  })

  it('admits first new generation after restoring frozen artifacts without treating history as current candidates', async () => {
    const f = fixture(), source = new Database(path.join(f.sourceStorage, 'project.db'))
    const historyText = '历史候选正文。'.repeat(280_000)
    expect(Buffer.byteLength(historyText)).toBeGreaterThan(4 * 1024 * 1024)
    const h = textHash('source'), fingerprint = { chapterBriefHash: h, authorGuidanceHash: h, dependencyHash: h,
      contextSnapshotHash: h, templateHash: h, skillSnapshotHash: h, modelLeaseRevision: h, policyHash: h, outputContractHash: h }
    const service = createGenerationRunService({ repository: new GenerationRunRepository(() => source), dispatch: async (_request, options) => {
      options.onVisible({ kind: 'delta', text: historyText })
      return { usage: null, finishReason: 'stop' }
    } })
    const prior = service.open({ projectId: f.sourceProjectId, epoch: 'source-lease', operation: 'write', uiActionNonce: 'source',
      frozenInputHash: h, fingerprint, contextSnapshotId: 'source', sourceManifest: { kind: 'fixture', operation: 'write' }, sourceRefs: [],
      budget: { maxPhysicalRequests: 2, maxTokenLiability: 500, maxOutputPerRequest: 100, maxActiveElapsedMs: 10000 } })
    const historical = await service.execute({ runId: prior.runId, invocationNonce: 'source-call', requestHash: h, providerRequest: {},
      reservedTokens: 200, requestedOutputTokens: 100, inputUpperBoundTokens: 90, reasoningUpperBoundTokens: 0,
      usagePolicy: { estimatorVersion: 'fixture', safetyMarginTokens: 10, reasoning: 'included-in-completion', canBoundTotalLiability: true } })
    source.prepare("INSERT INTO blueprints(chapter_number,title) VALUES(2,'下一章')").run()
    source.close()
    await exportPortableProject(exportInput(f))
    const restored = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    initProjectDatabase(f.targetRoot)
    const db = getProjectDb()!, freeze = readPortableRuntimeFreeze(f.targetRoot)
    const oldRow = db.prepare('SELECT * FROM generation_artifacts WHERE attempt_id=?').get(historical.attempt.attemptId)
    expect(db.prepare('SELECT usage_receipt_json FROM generation_attempts WHERE attempt_id=?').pluck().get(historical.attempt.attemptId)).toBeNull()
    expect(freeze.isFrozen('generation_attempts', historical.attempt.attemptId)).toBe(true)
    const model: ModelProfile = { id: 'model', name: '合成模型', provider: 'openai', protocol: 'openai', modelName: 'gpt-4.1',
      apiKey: 'synthetic', baseUrl: 'https://api.openai.com/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'] }
    const projectId = restored.targetProjectId, epoch = 'restored-new-session'
    const dependencies = { db, projectStorageRoot: path.join(f.targetRoot, '.ai-novel'), globalDataRoot: f.base,
      readBuiltinPrompt: (key: string, language: 'zh-CN' | 'en-US') => JSON.stringify(getBuiltinPromptTemplate(key, language)), readBuiltinSkill: readBuiltinWritingSkill }
    const dispatch = vi.fn<GenerationRunServiceDependencies['dispatch']>(async (_request, options) => {
      options.onVisible({ kind: 'delta', text: '恢复后首次新生成。' }); return { usage: null, finishReason: 'stop' }
    })
    const owner = createMainGenerationOwner({ database: db, projectId, epoch, assertCurrent: () => undefined,
      leases: new ModelExecutionLeaseRegistry({ loadModel: () => model }), loadModel: () => model, dispatch,
      buildBinding: (selection, modelReceipt, policy) => buildGenerationSourceBinding(dependencies, { ...selection, projectId, epoch,
        modelReceipt, policy, outputContract: generationOutputContract(selection) }).binding,
      rebuildBinding: (previous, modelReceipt) => rebuildGenerationSourceBinding(dependencies, previous, epoch, modelReceipt, readMainGenerationPolicy(previous.sourceManifest.policy)).binding })
    const next = owner.begin({ operation: 'chapter-draft', uiActionNonce: 'new', modelId: model.id, chapterNumber: 2,
      selectedDraftIds: [], selectedFinalizedDraftIds: [2], promptKeys: ['next_chapter_draft'], skillStages: [], output: 'visible-text' })
    expect(next.handle.projectId).toBe(projectId)
    expect(next.candidates).toEqual([])
    expect(dispatch).not.toHaveBeenCalled()
    await expect(owner.resume({ projectId: f.sourceProjectId, epoch: 'source-lease', rootActionId: prior.rootActionId, runId: prior.runId }))
      .rejects.toThrow('GENERATION_RUN_IDENTITY_MISMATCH')
    const result = await owner.execute({ handle: next.handle, invocationNonce: 'new-call', task: { purpose: 'chapter-draft', output: 'visible-text',
      messages: [{ role: 'user', content: '继续故事。' }] } })
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(result.run.candidates?.map(item => item.text)).toEqual(['恢复后首次新生成。'])
    expect(db.prepare('SELECT * FROM generation_artifacts WHERE attempt_id=?').get(historical.attempt.attemptId)).toEqual(oldRow)
    expect(JSON.parse((oldRow as { artifact_json: string }).artifact_json).text).toBe(historyText)
    db.prepare('UPDATE generation_attempts SET usage_receipt_json=NULL WHERE attempt_id=?').run(result.run.candidates![0].attemptId)
    expect(() => owner.read(next.handle)).toThrow()
    ChapterDeletionRepository.begin({ operationId: 'delete-current-after-generation', draftId: 2, chapterNumber: 1 })
    for (const status of ['pending', 'completed']) {
      db.prepare('UPDATE chapter_deletion_operations SET status=?').run(status)
      expect(owner.begin({ operation: 'chapter-draft', uiActionNonce: `after-deletion-${status}`, modelId: model.id, chapterNumber: 2,
        selectedDraftIds: [], selectedFinalizedDraftIds: [], promptKeys: ['next_chapter_draft'], skillStages: [], output: 'visible-text' }).handle.projectId).toBe(projectId)
    }
    owner.suspendForProjectClose()
  })
  it.each([
    { name: 'stale edited copy', dirty: true, indexed: '旧索引文字', content: '已编辑的完整项目副本' },
    { name: 'rebuilt edited copy', dirty: false, indexed: '已编辑的完整项目副本', content: '已编辑的完整项目副本' },
  ])('preserves $name through the production archive', async ({ dirty, indexed, content }) => {
    const f = fixture()
    await restorePortableKnowledgeSnapshot(f.sourceStorage, { version: 1, documents: [{
      docId: 'copy-doc', fileName: '世界观.txt', corpusKind: 'project-knowledge',
      chunks: [{ chunkIndex: 0, text: indexed }],
      copy: { content, indexedHash: sha256(indexed), edited: true, indexDirty: dirty },
    }] })
    await exportPortableProject({ ...exportInput(f), assets: createPortableProjectAssetProvider() })
    await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    activateCanonicalProjectData(f.targetRoot)
    try {
      expect(await readDocumentCopy('copy-doc', f.targetRoot)).toMatchObject({
        available: true, content, edited: true, indexStatus: dirty ? 'stale' : 'current',
      })
      expect(await search(f.targetRoot, indexed)).toHaveLength(dirty ? 0 : 1)
      expect((await captureGenerationKnowledge({ projectStorageRoot: path.join(f.targetRoot, '.ai-novel'), query: indexed })).items)
        .toHaveLength(dirty ? 0 : 1)
    } finally {
      closeConnection(f.targetRoot)
      deactivateProjectData(f.targetRoot)
    }
  })

  it('restores the shared 20-chapter corpus under a new identity with exact authored assets and frozen history', async () => {
    const f = await createProjectArchiveRoundtripFixture()
    try {
      await f.exportAndRestore()
      expect(parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(
        path.join(f.targetStorage, 'project.json'), 'utf8',
      ))).projectId).toBe(f.targetProjectId)
      expect(f.targetProjectId).not.toBe(f.sourceProjectId)

      const db = new Database(f.targetDatabasePath, { readonly: true })
      let avatarPath = ''
      try {
        expect(db.prepare("SELECT COUNT(*) FROM drafts WHERE status='finalized'").pluck().get()).toBe(20)
        expect(Buffer.from(db.prepare('SELECT body FROM contents WHERE id=20').pluck().get() as string))
          .toEqual(f.chapter20BodyBytes)
        expect(db.prepare('SELECT character_id FROM characters ORDER BY character_id').pluck().all())
          .toEqual([f.characterId, f.supportingCharacterId])
        expect(db.prepare('SELECT source_character_id,target_character_id,relation FROM character_relationships').get())
          .toEqual({ source_character_id: f.characterId, target_character_id: f.supportingCharacterId, relation: '盟友' })
        const character = db.prepare('SELECT cs_physical_state AS physicalState,cs_key_items AS keyItems FROM characters WHERE character_id=?')
          .get(f.characterId)
        expect(character).toEqual({ physicalState: f.chapter20Injury, keyItems: f.chapter20Clue })
        avatarPath = db.prepare('SELECT relative_path FROM character_avatar_assets WHERE character_id=?').pluck().get(f.characterId) as string
        expect(db.prepare("SELECT status FROM recovery_candidates WHERE candidate_id='candidate-old'").pluck().get()).toBe('pending')
        expect(JSON.parse(db.prepare("SELECT attempt_json FROM generation_attempts WHERE attempt_id='attempt-unknown'")
          .pluck().get() as string)).toMatchObject({ status: 'unknown' })
        expect(db.prepare("SELECT publication_status FROM finalization_outbox WHERE finalization_id='outbox-old'").pluck().get()).toBe('pending')
        expect(db.prepare("SELECT status FROM import_runs WHERE id='import-old'").pluck().get()).toBe('ready')
      } finally { db.close() }

      expect(fs.readFileSync(path.join(f.targetStorage, avatarPath))).toEqual(f.avatarBytes)
      expect(JSON.parse(fs.readFileSync(path.join(f.targetStorage, 'prompts', 'draft.zh-CN.json'), 'utf8')))
        .toMatchObject({ content: '第21章必须承接伤势与旧车站车票。' })
      expect(fs.readFileSync(path.join(f.targetStorage, 'skills', 'roundtrip', 'SKILL.md'), 'utf8'))
        .toContain('保留权威正文与连续性来源。')
      expect(JSON.parse(fs.readFileSync(path.join(f.targetStorage, 'writing-skills.json'), 'utf8')))
        .toEqual({ version: 1, bindings: { drafting: 'project:roundtrip' } })
      expect(JSON.parse(fs.readFileSync(path.join(f.targetStorage, 'partial_arch', 'history.json'), 'utf8')))
        .toEqual({ visible: '旧 partial history 可见但不可执行' })
      expect(parsePortableKnowledgeSnapshot(JSON.parse(fs.readFileSync(
        path.join(f.targetStorage, 'portable-knowledge-source.json'), 'utf8',
      ))).documents).toEqual([expect.objectContaining({
        docId: 'knowledge-rain-city',
        chunks: [expect.objectContaining({ text: '雨城北门只在雨夜开放，储物柜编号为二十。' })],
      })])

      const guard = readPortableRuntimeFreeze(f.targetRoot)
      expect(guard.active).toBe(true)
      expect(guard.isFrozen('recovery_candidates', 'candidate-old')).toBe(true)
      expect(guard.isFrozen('generation_attempts', 'attempt-unknown')).toBe(true)
      expect(guard.isFrozen('finalization_outbox', 'outbox-old')).toBe(true)
      expect(guard.isFrozen('import_runs', 'import-old')).toBe(true)
      const authority = parsePortableTransferAuthority(JSON.parse(fs.readFileSync(f.transferAuthorityPath, 'utf8')))
      expect(authority).toMatchObject({ originProjectId: f.sourceProjectId, targetProjectId: f.targetProjectId })
      expect(authority.finalizations).toHaveLength(20)
      expect(authority.summarySources).toHaveLength(20)
    } finally { f.dispose() }
  })

  it('roundtrips production raw assets and canonical knowledge as searchable full text only', async () => {
    const f = fixture()
    fs.mkdirSync(path.join(f.sourceStorage, 'prompts'))
    fs.mkdirSync(path.join(f.sourceStorage, 'skills', '作者'), { recursive: true })
    fs.writeFileSync(path.join(f.sourceStorage, 'prompts', '续写.json'), '{"提示":"保留铜钥匙"}')
    fs.writeFileSync(path.join(f.sourceStorage, 'skills', '作者', 'SKILL.md'), '维持克制叙述。')
    fs.writeFileSync(path.join(f.sourceStorage, 'partial_arch.json'), '{"候选":"未采用段落"}')
    await restorePortableKnowledgeSnapshot(f.sourceStorage, { version: 1, documents: [{
      docId: 'doc-世界观', fileName: '世界观.txt', corpusKind: 'project-knowledge',
      chunks: [{ chunkIndex: 0, text: '雨城北门由铜钥匙开启。' }, { chunkIndex: 1, text: '城外没有向量服务。' }],
    }] })
    await exportPortableProject({ ...exportInput(f), assets: createPortableProjectAssetProvider() })
    const firstReceipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    expect(await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })).toEqual(firstReceipt)

    expect(fs.readFileSync(path.join(f.targetRoot, '.ai-novel', 'prompts', '续写.json'), 'utf8'))
      .toBe('{"提示":"保留铜钥匙"}')
    expect(fs.readFileSync(path.join(f.targetRoot, '.ai-novel', 'skills', '作者', 'SKILL.md'), 'utf8'))
      .toBe('维持克制叙述。')
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'embedding-spaces.json'))).toBe(false)
    activateCanonicalProjectData(f.targetRoot)
    try {
      expect(await listDocuments(f.targetRoot)).toEqual([expect.objectContaining({
        id: 'doc-世界观', fileName: '世界观.txt', corpusKind: 'project-knowledge', chunkCount: 2, filePath: '',
      })])
      expect(await search(f.targetRoot, '铜钥匙')).toEqual([expect.objectContaining({
        text: '雨城北门由铜钥匙开启。', fileName: '世界观.txt',
      })])
    } finally {
      closeConnection(f.targetRoot)
      deactivateProjectData(f.targetRoot)
    }
    expect(fs.readdirSync(path.join(f.targetRoot, '.ai-novel', 'lancedb'))
      .some(name => name.startsWith('chunks__space_'))).toBe(false)

    fs.writeFileSync(path.join(f.targetRoot, '.ai-novel', 'portable-knowledge-source.json'), '{"stale":true}')
    const reexportAttempts = path.join(f.base, 'reexport-attempts')
    const reexportExtracts = path.join(f.base, 'reexport-extracts')
    const reexportArchive = path.join(f.base, 'reexport.ainovel')
    fs.mkdirSync(reexportAttempts)
    fs.mkdirSync(reexportExtracts)
    await exportPortableProject({
      sourceProjectRoot: f.targetRoot,
      projectSession: { projectId: firstReceipt.targetProjectId, projectPath: f.targetRoot, leaseId: 'reexport' },
      targetArchivePath: reexportArchive,
      attemptParentPath: reexportAttempts,
      assertCurrentContext: () => undefined,
      assets: createPortableProjectAssetProvider(),
      snapshotGeneration: 'reexport-generation',
    })
    const reexported = await extractPortableProjectArchive({ archivePath: reexportArchive,
      stagingParentPath: reexportExtracts })
    expect(reexported.manifest.entries.filter(entry => entry.path === 'portable-knowledge-source.json')).toHaveLength(1)
    expect(parsePortableKnowledgeSnapshot(JSON.parse(fs.readFileSync(
      path.join(reexported.stagingPath, 'portable-knowledge-source.json'), 'utf8',
    )))).toEqual({ version: 1, documents: [{
      docId: 'doc-世界观', fileName: '世界观.txt', corpusKind: 'project-knowledge',
      chunks: [{ chunkIndex: 0, text: '雨城北门由铜钥匙开启。' }, { chunkIndex: 1, text: '城外没有向量服务。' }],
    }] })
  })

  it('restores under a new project identity without switching the active database', async () => {
    const f = await exportedFixture()
    const inspectParent = path.join(f.base, 'inspect')
    fs.mkdirSync(inspectParent)
    const exported = await extractPortableProjectArchive({ archivePath: f.archive, stagingParentPath: inspectParent })
    const frozenBytes = fs.readFileSync(path.join(exported.stagingPath, 'portable-runtime-freeze.json'))
    initProjectDatabase(f.sourceRoot)
    const targetProjectId = '11111111-1111-4111-8111-111111111111'

    const receipt = await restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      newProjectId: () => targetProjectId,
      now: () => new Date('2026-09-21T01:00:00.000Z'),
    })

    expect(receipt).toEqual({
      originProjectId: f.sourceProjectId,
      targetProjectId,
      targetProjectRoot: f.targetRoot,
      snapshotGeneration: 'restore-roundtrip-1',
      portableDatabaseSha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      requiresRuntimeFreezeGuard: true,
    })
    expect(getCurrentProjectPath()).toBe(f.sourceRoot)
    expect(parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(
      path.join(f.targetRoot, '.ai-novel', 'project.json'), 'utf8',
    ))).projectId).toBe(targetProjectId)
    expect(fs.readFileSync(path.join(f.targetRoot, '.ai-novel', 'portable-runtime-freeze.json'))).toEqual(frozenBytes)

    const databasePath = path.join(f.targetRoot, '.ai-novel', 'project.db')
    expect(sha256(fs.readFileSync(databasePath))).toBe(receipt.portableDatabaseSha256)
    const db = new Database(databasePath, { readonly: true })
    try {
      expect(db.prepare('SELECT id FROM project_core').pluck().get()).toBe('main')
      expect(db.prepare('SELECT body FROM contents WHERE id=2').pluck().get()).toBe(f.currentBody)
      expect(db.prepare('SELECT finalization_id FROM finalization_outbox ORDER BY draft_id').pluck().all())
        .toEqual(['finalization-old', 'finalization-current'])
      expect(db.prepare('SELECT id FROM summary_snapshots ORDER BY id').pluck().all()).toEqual([1, 2])
    } finally { db.close() }
    const authority = parsePortableTransferAuthority(JSON.parse(fs.readFileSync(
      path.join(f.targetRoot, '.ai-novel', 'portable-transfer-authority.json'), 'utf8',
    )))
    expect(authority.targetProjectId).toBe(targetProjectId)
    expect(authority.finalizations).toEqual([expect.objectContaining({
      finalizationId: 'finalization-current', draftId: 2, chapterNumber: 1, contentHash: sha256(f.currentBody),
    })])
    expect(authority.summarySources).toEqual([expect.objectContaining({
      summaryId: 2, draftId: 2, sourceFinalizationId: 'finalization-current',
    })])
    expect(fs.readdirSync(f.base).filter(name => name.startsWith('.portable-project-attempt-'))).toEqual([])
  })

  it('rejects a corrupt production knowledge snapshot without exposing a target', async () => {
    const f = fixture()
    await exportPortableProject({ ...exportInput(f), assets: createPortableProjectAssetProvider() })
    const corrupt = await corruptArchiveEntry(f, 'portable-knowledge-source.json')
    await expect(restorePortableProject({ archivePath: corrupt, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_INVALID')
    expect(fs.existsSync(f.targetRoot)).toBe(false)
  })

  it('refuses an existing target without modifying it', async () => {
    const f = await exportedFixture()
    fs.mkdirSync(f.targetRoot)
    fs.writeFileSync(path.join(f.targetRoot, 'keep.txt'), 'keep')
    await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_TARGET_EXISTS')
    expect(fs.readFileSync(path.join(f.targetRoot, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it.each([
    ['transfer receipt', '.ai-novel/portable-transfer-authority.json'],
    ['runtime freeze', 'portable-runtime-freeze.json'],
  ])('rejects a missing %s and cleans its extraction attempt', async (_label, missingPath) => {
    const f = await exportedFixture()
    const archive = await archiveWithout(f, missingPath)
    await expect(restorePortableProject({ archivePath: archive, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_INVALID')
    expect(fs.existsSync(f.targetRoot)).toBe(false)
    expect(fs.readdirSync(f.base).filter(name => name.startsWith('.portable-project-attempt-'))).toEqual([])
  })

  it.each([
    ['transfer receipt', '.ai-novel/portable-transfer-authority.json'],
    ['runtime freeze', 'portable-runtime-freeze.json'],
  ])('rejects a corrupt %s and cleans its extraction attempt', async (_label, corruptPath) => {
    const f = await exportedFixture()
    const corrupt = await corruptArchiveEntry(f, corruptPath)
    await expect(restorePortableProject({ archivePath: corrupt, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_INVALID')
    expect(fs.readdirSync(f.base).filter(name => name.startsWith('.portable-project-attempt-'))).toEqual([])
  })

  it('preserves a target created by a racing third party', async () => {
    const f = await exportedFixture()
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      __testHooks: { beforeInstall: (_staging, target) => {
        fs.mkdirSync(target)
        fs.writeFileSync(path.join(target, 'keep.txt'), 'replacement')
      } },
    })).rejects.toThrow('PORTABLE_RESTORE_TARGET_EXISTS')
    expect(fs.readFileSync(path.join(f.targetRoot, 'keep.txt'), 'utf8')).toBe('replacement')
  })

  it('does not depend on POSIX rename-over-empty behavior when an empty target wins the race', async () => {
    const f = await exportedFixture()
    const originalRename = fs.renameSync
    let rootRenameCalls = 0
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      if (path.resolve(target.toString()) === path.resolve(f.targetRoot)) {
        rootRenameCalls += 1
        if (fs.existsSync(f.targetRoot) && fs.readdirSync(f.targetRoot).length === 0) fs.rmdirSync(f.targetRoot)
      }
      return originalRename(source, target)
    })
    try {
      await expect(restorePortableProject({
        archivePath: f.archive,
        targetProjectRoot: f.targetRoot,
        __testHooks: { beforeInstall: (_staging, target) => fs.mkdirSync(target) },
      })).rejects.toThrow('PORTABLE_RESTORE_TARGET_EXISTS')
      expect(fs.readdirSync(f.targetRoot)).toEqual([])
      expect(rootRenameCalls).toBe(0)
    } finally { rename.mockRestore() }
  })

  it('resumes the same archive from an owned partial reservation without exposing a valid project early', async () => {
    const f = await exportedFixture()
    let staging = ''
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      newProjectId: () => '11111111-1111-4111-8111-111111111111',
      __testHooks: {
        beforeInstall: value => { staging = value },
        afterTargetReserved: (journal, target) => {
          const partialStorage = path.join(target, '.ai-novel')
          fs.mkdirSync(partialStorage)
          const token = (JSON.parse(fs.readFileSync(journal, 'utf8')) as { reservationToken: string }).reservationToken
          const temporary = path.join(partialStorage, `.portable-runtime-freeze.json.portable-restore-${token}.tmp`)
          fs.copyFileSync(
            path.join(staging, '.ai-novel', 'portable-runtime-freeze.json'),
            temporary,
          )
          fs.linkSync(temporary, path.join(partialStorage, 'portable-runtime-freeze.json'))
          throw new Error('simulated-crash-with-partial-reservation')
        },
      },
    })).rejects.toThrow('simulated-crash-with-partial-reservation')
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(true)

    const recovered = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    expect(recovered.targetProjectId).toBe('11111111-1111-4111-8111-111111111111')
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(true)
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(false)
  })

  it('returns the complete installation after the commit response is lost', async () => {
    const f = await exportedFixture()
    const targetProjectId = '11111111-1111-4111-8111-111111111111'
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      newProjectId: () => targetProjectId,
      __testHooks: { afterInstallCommitted: target => {
        const journal = JSON.parse(fs.readFileSync(restoreJournalPath(target), 'utf8')) as { reservationToken: string }
        const manifest = path.join(target, '.ai-novel', 'project.json')
        fs.linkSync(manifest, path.join(
          target,
          '.ai-novel',
          `.project.json.portable-restore-${journal.reservationToken}.tmp`,
        ))
        throw new Error('response-lost')
      } },
    })).rejects.toThrow('response-lost')

    const replay = await restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      newProjectId: () => { throw new Error('must reuse committed identity') },
    })
    expect(replay.targetProjectId).toBe(targetProjectId)
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(false)
    expect(fs.readdirSync(path.join(f.targetRoot, '.ai-novel')).some(name => name.endsWith('.tmp'))).toBe(false)
  })

  it('preserves an owned reservation when a different archive targets the same path', async () => {
    const first = await exportedFixture()
    const second = await exportedFixture()
    await expect(restorePortableProject({
      archivePath: first.archive,
      targetProjectRoot: first.targetRoot,
      __testHooks: { afterTargetReserved: () => { throw new Error('first-crashed') } },
    })).rejects.toThrow('first-crashed')
    const before = fs.readFileSync(path.join(first.targetRoot, '.portable-restore-reservation.json'))

    await expect(restorePortableProject({ archivePath: second.archive, targetProjectRoot: first.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_TARGET_EXISTS')
    expect(fs.readFileSync(path.join(first.targetRoot, '.portable-restore-reservation.json'))).toEqual(before)
    expect(fs.existsSync(path.join(first.targetRoot, '.ai-novel', 'project.json'))).toBe(false)
  })

  it('fails closed on a damaged or linked install journal without deleting it', async () => {
    const damaged = await exportedFixture()
    const damagedJournal = restoreJournalPath(damaged.targetRoot)
    fs.writeFileSync(damagedJournal, '{')
    await expect(restorePortableProject({ archivePath: damaged.archive, targetProjectRoot: damaged.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_UNSAFE_TARGET')
    expect(fs.readFileSync(damagedJournal, 'utf8')).toBe('{')

    const linked = await exportedFixture()
    const outside = path.join(linked.base, 'outside-journal.json')
    fs.writeFileSync(outside, '{}')
    const linkedJournal = restoreJournalPath(linked.targetRoot)
    fs.symlinkSync(outside, linkedJournal, 'file')
    await expect(restorePortableProject({ archivePath: linked.archive, targetProjectRoot: linked.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_UNSAFE_TARGET')
    expect(fs.readFileSync(outside, 'utf8')).toBe('{}')
    expect(fs.lstatSync(linkedJournal).isSymbolicLink()).toBe(true)
  })

  it('rejects a linked target root and preserves the linked directory', async () => {
    const f = await exportedFixture()
    const outside = path.join(f.base, 'outside-target')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep')
    fs.symlinkSync(outside, f.targetRoot, 'junction')
    await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_UNSAFE_TARGET')
    expect(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('作者选了不是存档的文件：恢复报存档无效（#702）', async () => {
    const f = fixture()
    const notArchive = path.join(f.base, '随便一个文件.ainovel')
    fs.writeFileSync(notArchive, '这不是存档')
    await expect(restorePortableProject({ archivePath: notArchive, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_ARCHIVE_INVALID')
  })

  it('has no partial final target before commit and a complete project after commit', async () => {
    const f = await exportedFixture()
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      __testHooks: { beforeInstall: () => { throw new Error('crash-before-commit') } },
    })).rejects.toThrow('crash-before-commit')
    expect(fs.existsSync(f.targetRoot)).toBe(false)

    const committed = path.join(f.base, 'committed-before-crash')
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: committed,
      __testHooks: { afterInstallCommitted: () => { throw new Error('crash-after-commit') } },
    })).rejects.toThrow('crash-after-commit')
    expect(parseCanonicalProjectManifest(JSON.parse(fs.readFileSync(
      path.join(committed, '.ai-novel', 'project.json'), 'utf8',
    ))).kind).toBe('ai-novel-project')
    expect(fs.existsSync(path.join(committed, '.ai-novel', 'project.db'))).toBe(true)
  })

  it.each([
    ['extra reserved entry', '.ai-novel/extra.txt'],
    ['nested reserved namespace', '.ai-novel/.ai-novel/extra.txt'],
    ['flattened authority collision', 'portable-transfer-authority.json'],
    ['portable vector table', 'lancedb/chunks.lance'],
    ['portable embedding registry', 'embedding-spaces.json'],
  ])('rejects %s', async (_label, archivePath) => {
    const f = await exportedFixture()
    const archive = await archiveWithExtra(f, archivePath)
    await expect(restorePortableProject({ archivePath: archive, targetProjectRoot: f.targetRoot }))
      .rejects.toThrow('PORTABLE_RESTORE_INVALID')
    expect(fs.existsSync(f.targetRoot)).toBe(false)
  })

  it('never recursively removes unknown staging content after validation fails', async () => {
    const f = await exportedFixture()
    let staging = ''
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      __testHooks: { afterStagingCaptured: root => {
        staging = root
        fs.writeFileSync(path.join(root, 'keep.txt'), 'not-owned')
        fs.writeFileSync(path.join(root, '.ai-novel', 'portable-transfer-authority.json'), '{')
      } },
    })).rejects.toThrow('PORTABLE_RESTORE_INVALID')
    expect(fs.readFileSync(path.join(staging, 'keep.txt'), 'utf8')).toBe('not-owned')
  })
})

const fsError = (code: string, syscall: string, file: string) =>
  Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, errno: -1, syscall, path: file })

describe('读不了所选存档（#702）', () => {
  function emptyRoot(): string {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'err-l2-restore-source-'))
    roots.push(base)
    return base
  }

  it('存档被挪走：交出带存档路径的 ENOENT，不新建副本', async () => {
    const base = emptyRoot()
    const archivePath = path.join(base, '挪走了.ainovel')
    const error = await restorePortableProject({ archivePath, targetProjectRoot: path.join(base, 'restored') })
      .catch((caught: unknown) => caught)

    expect(error).toMatchObject({ code: 'ENOENT', path: archivePath })
    expect(fs.readdirSync(base)).toEqual([])
  })

  it.each([
    ['哈希前看存档', 'lstatSync', 'EPERM'],
    ['哈希后解包打开存档', 'openSync', 'EACCES'],
  ] as const)('%s时 %s 报 %s：交出带存档路径的原错误，不新建副本', async (_label, method, errno) => {
    const base = emptyRoot()
    const archivePath = path.join(base, '读不了.ainovel')
    fs.writeFileSync(archivePath, 'archive')
    const original = fs[method] as (...args: unknown[]) => unknown
    vi.spyOn(fs, method).mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
      if (path.resolve(String(file)) === archivePath) throw fsError(errno, method.replace('Sync', ''), archivePath)
      return original(file, ...rest)
    }) as never)
    try {
      const error = await restorePortableProject({ archivePath, targetProjectRoot: path.join(base, 'restored') })
        .catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: errno, path: archivePath })
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.readdirSync(base)).toEqual(['读不了.ainovel'])
  })
})

describe('副本装到一半出意外（#702）', () => {
  it('往副本里放文件时被杀毒软件占着（EBUSY）：恢复失败，但所选位置已经有了副本文件夹', async () => {
    const f = await exportedFixture()
    const link = fs.linkSync
    vi.spyOn(fs, 'linkSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (path.basename(String(to)) === 'project.db') throw fsError('EBUSY', 'link', String(to))
      return link(from, to)
    }) as typeof fs.linkSync)
    try {
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'EBUSY' })
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel'))).toBe(true)
  })

  it('放最后一个文件 project.json 时磁盘满（ENOSPC）：交出副本里的路径，副本文件夹留下了但没装完', async () => {
    const f = await exportedFixture()
    const manifest = path.join(f.targetRoot, '.ai-novel', 'project.json')
    const link = fs.linkSync
    vi.spyOn(fs, 'linkSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (path.resolve(String(to)) === manifest) throw fsError('ENOSPC', 'link', manifest)
      return link(from, to)
    }) as typeof fs.linkSync)
    try {
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'ENOSPC', path: manifest })
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.db'))).toBe(true)
    expect(fs.existsSync(manifest)).toBe(false)
  })

  it('建好副本文件夹后放不进安装标记：报所选位置没法安全写入，副本文件夹已经建了', async () => {
    const f = await exportedFixture()
    const marker = path.join(f.targetRoot, '.portable-restore-reservation.json')
    const link = fs.linkSync
    vi.spyOn(fs, 'linkSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (path.resolve(String(to)) === marker) throw fsError('EPERM', 'link', marker)
      return link(from, to)
    }) as typeof fs.linkSync)
    try {
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.existsSync(f.targetRoot)).toBe(true)
  })
})

describe('副本已建好后收尾失败（#702）', () => {
  it('删安装标记时 EPERM：恢复照常返回已建好的副本，不报失败', async () => {
    const f = await exportedFixture()
    const marker = path.join(f.targetRoot, '.portable-restore-reservation.json')
    const unlink = fs.unlinkSync
    vi.spyOn(fs, 'unlinkSync').mockImplementation(((file: fs.PathLike) => {
      if (path.resolve(String(file)) === path.resolve(marker)) {
        throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${marker}'`), { code: 'EPERM' })
      }
      return unlink(file)
    }) as typeof fs.unlinkSync)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const receipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
      expect(receipt.targetProjectRoot).toBe(f.targetRoot)
      expect(logged).toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.db'))).toBe(true)

    const replay = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    expect(replay.targetProjectId).toBeTruthy()
    expect(fs.existsSync(marker)).toBe(false)
  })

  it('删掉安装标记、删安装日志时 EPERM：之后再恢复到同一位置，认出已建好的副本并补清日志', async () => {
    const f = await exportedFixture()
    const journal = restoreJournalPath(f.targetRoot)
    const unlink = fs.unlinkSync
    vi.spyOn(fs, 'unlinkSync').mockImplementation(((file: fs.PathLike) => {
      if (path.resolve(String(file)) === path.resolve(journal)) throw fsError('EPERM', 'unlink', journal)
      return unlink(file)
    }) as typeof fs.unlinkSync)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let first: Awaited<ReturnType<typeof restorePortableProject>>
    try {
      first = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    } finally {
      vi.restoreAllMocks()
    }
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(journal)).toBe(true)

    const replay = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    expect(replay.targetProjectId).toBe(first.targetProjectId)
    expect(fs.existsSync(journal)).toBe(false)
  })

  it('留着安装日志、没有标记，但那个位置的副本被改过：不认它，日志也不删', async () => {
    const f = await exportedFixture()
    const journal = restoreJournalPath(f.targetRoot)
    const unlink = fs.unlinkSync
    vi.spyOn(fs, 'unlinkSync').mockImplementation(((file: fs.PathLike) => {
      if (path.resolve(String(file)) === path.resolve(journal)) throw fsError('EPERM', 'unlink', journal)
      return unlink(file)
    }) as typeof fs.unlinkSync)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    } finally {
      vi.restoreAllMocks()
    }
    fs.appendFileSync(path.join(f.targetRoot, '.ai-novel', 'project.db'), 'x')

    await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
      .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    expect(fs.existsSync(journal)).toBe(true)
  })
})

describe('硬链接在 ReFS 上解析成另一条链接的名字（#1005）', () => {
  it.each(['existing', 'created'] as const)('照常恢复，装完不留安装标记和安装日志（realpath 报 %s 那条链接）', async reports => {
    const f = await exportedFixture()
    const restore = withReFsHardLinkNames(reports)
    try {
      const receipt = await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
      expect(receipt.targetProjectRoot).toBe(f.targetRoot)
    } finally { restore() }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(true)
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(false)
  })

  it.each(['existing', 'created'] as const)('装到一半中断后续做，先清点到目标文件、后清点到临时链接也能接着装完（realpath 报 %s 那条链接）', async reports => {
    const f = await exportedFixture()
    const restore = withReFsHardLinkNames(reports)
    const readdir = fs.readdirSync
    const reversed = vi.spyOn(fs, 'readdirSync').mockImplementation(((...args: Parameters<typeof fs.readdirSync>) => {
      const names = readdir(...args)
      const key = (entry: unknown) => typeof entry === 'string' ? entry : String((entry as fs.Dirent).name)
      return Array.isArray(names) ? [...names].sort((x, y) => key(y).localeCompare(key(x), 'en')) : names
    }) as typeof fs.readdirSync)
    try {
      let staging = ''
      await expect(restorePortableProject({
        archivePath: f.archive,
        targetProjectRoot: f.targetRoot,
        __testHooks: {
          beforeInstall: value => { staging = value },
          afterTargetReserved: (journal, target) => {
            const partialStorage = path.join(target, '.ai-novel')
            fs.mkdirSync(partialStorage)
            const token = (JSON.parse(fs.readFileSync(journal, 'utf8')) as { reservationToken: string }).reservationToken
            const temporary = path.join(partialStorage, `.portable-runtime-freeze.json.portable-restore-${token}.tmp`)
            fs.copyFileSync(path.join(staging, '.ai-novel', 'portable-runtime-freeze.json'), temporary)
            fs.linkSync(temporary, path.join(partialStorage, 'portable-runtime-freeze.json'))
            throw new Error('simulated-crash-with-partial-reservation')
          },
        },
      })).rejects.toThrow('simulated-crash-with-partial-reservation')
      await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    } finally { reversed.mockRestore(); restore() }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(true)
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(false)
  })

  it('装完没收到回执时重放：认出已装好的副本，清掉留下的临时链接', async () => {
    const f = await exportedFixture()
    const restore = withReFsHardLinkNames()
    try {
      await expect(restorePortableProject({
        archivePath: f.archive,
        targetProjectRoot: f.targetRoot,
        __testHooks: { afterInstallCommitted: target => {
          const journal = JSON.parse(fs.readFileSync(restoreJournalPath(target), 'utf8')) as { reservationToken: string }
          const manifest = path.join(target, '.ai-novel', 'project.json')
          fs.linkSync(manifest, path.join(target, '.ai-novel', `.project.json.portable-restore-${journal.reservationToken}.tmp`))
          throw new Error('response-lost')
        } },
      })).rejects.toThrow('response-lost')
      await restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot })
    } finally { restore() }
    expect(fs.existsSync(path.join(f.targetRoot, '.portable-restore-reservation.json'))).toBe(false)
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(false)
    expect(fs.readdirSync(path.join(f.targetRoot, '.ai-novel')).some(name => name.endsWith('.tmp'))).toBe(false)
  })

  it('配对链接所在目录解析到别处：续做时按不安全位置拒绝', async () => {
    const f = await exportedFixture()
    const moved = new Map<string, string>()
    const restore = withReFsHardLinkNames('existing', moved)
    try {
      await expect(restorePortableProject({
        archivePath: f.archive,
        targetProjectRoot: f.targetRoot,
        __testHooks: { afterTargetReserved: () => { throw new Error('simulated-crash') } },
      })).rejects.toThrow('simulated-crash')
      moved.set(path.resolve(path.dirname(f.targetRoot)), `${f.base}-elsewhere`)
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    } finally { restore() }
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(true)
  })

  it('安装标记解析到的不是同一个文件：仍按不安全位置拒绝，不装副本', async () => {
    const f = await exportedFixture()
    const realpath = fs.realpathSync.native
    const marker = path.resolve(f.targetRoot, '.portable-restore-reservation.json')
    const spy = vi.spyOn(fs.realpathSync, 'native').mockImplementation(((file: fs.PathLike, options?: unknown) =>
      path.resolve(String(file)) === marker ? realpath(f.archive) : realpath(file, options as fs.EncodingOption)
    ) as typeof fs.realpathSync.native)
    try {
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    } finally { spy.mockRestore() }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(false)
  })
})

describe('续做时副本里有文件硬链接到项目外（#1007 审查）', () => {
  async function crashWithOutsideLink(f: Fixture): Promise<string> {
    const outside = path.join(f.base, 'outside-freeze.json')
    let staging = ''
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      __testHooks: {
        beforeInstall: value => { staging = value },
        afterTargetReserved: (_journal, target) => {
          const partialStorage = path.join(target, '.ai-novel')
          fs.mkdirSync(partialStorage)
          fs.copyFileSync(path.join(staging, '.ai-novel', 'portable-runtime-freeze.json'), outside)
          fs.linkSync(outside, path.join(partialStorage, 'portable-runtime-freeze.json'))
          throw new Error('simulated-crash-with-outside-link')
        },
      },
    })).rejects.toThrow('simulated-crash-with-outside-link')
    return outside
  }

  it('拒绝续做，项目外的文件不变', async () => {
    const f = await exportedFixture()
    const outside = await crashWithOutsideLink(f)
    const before = fs.readFileSync(outside)
    await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
      .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    expect(fs.readFileSync(outside)).toEqual(before)
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(false)
  })

  it('在 ReFS 上同样拒绝', async () => {
    const f = await exportedFixture()
    const restore = withReFsHardLinkNames()
    try {
      await crashWithOutsideLink(f)
      await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
        .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    } finally { restore() }
    expect(fs.existsSync(path.join(f.targetRoot, '.ai-novel', 'project.json'))).toBe(false)
  })
})

describe('装完重放时已装副本里的文件硬链接到项目外（#1007 审查）', () => {
  it('不认这个副本，安装日志也不删', async () => {
    const f = await exportedFixture()
    const outside = path.join(f.base, 'outside-project.json')
    await expect(restorePortableProject({
      archivePath: f.archive,
      targetProjectRoot: f.targetRoot,
      __testHooks: { afterInstallCommitted: target => {
        fs.linkSync(path.join(target, '.ai-novel', 'project.json'), outside)
        throw new Error('response-lost')
      } },
    })).rejects.toThrow('response-lost')
    await expect(restorePortableProject({ archivePath: f.archive, targetProjectRoot: f.targetRoot }))
      .rejects.toMatchObject({ code: 'PORTABLE_RESTORE_UNSAFE_TARGET' })
    expect(fs.existsSync(restoreJournalPath(f.targetRoot))).toBe(true)
  })
})
