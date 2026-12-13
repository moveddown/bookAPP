import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { closeProjectDatabase, getProjectDb } from '../../database'
import { verifyM04ImportEffectLedger } from '../../migrations/m04-import-effect-ledger'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { ProjectCoreRepository } from '../project-core-repository'
import { ImportRunRepository } from '../import-run-repository'
import { BlueprintRepository, type BlueprintData } from '../blueprint-repository'
import { CharacterProposalService } from '../../services/character-proposal-service'
import { proveCharacterProposal } from '../../services/generation-character-proposal-proof'
import { GenerationRunRepository } from '../generation-run-repository'
import { projectAccess } from '../../services/project-access'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

let root = ''
const content = 'reference'
function stageDirectory(operationId: string) {
  const db = getProjectDb()!, project = projectAccess.probeExistingProject(root)
  if (project.kind !== 'manifest') throw new Error('test project identity missing')
  return new CharacterProposalService(db, project.projectId, source => proveCharacterProposal(db,
    new GenerationRunRepository(() => db), project.projectId, source, false, () => {})).stage({ kind: 'directory', operationId })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-import-receipt-'))
  initProjectDatabase(root)
  ProjectCoreRepository.init('Receipt Test')
  ImportRunRepository.prepare({
    runId: 'receipt-run',
    purpose: 'reference',
    sourceFingerprint: 'a'.repeat(64),
    sourceDisplay: [{ displayName: 'book.txt', mediaType: 'text/plain', size: content.length }],
    locale: 'en-US',
    chapters: [{
      number: 1,
      title: 'One',
      content,
      contentFingerprint: createHash('sha256').update(content).digest('hex'),
      contentSize: Buffer.byteLength(content),
    }],
  })
})

afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(root, { recursive: true, force: true })
})

function prepareStyleReceipt(generationRunHandle?: import('../../../src/services/generation/generation-runtime').MainGenerationRunHandle) {
  const started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
  moveRunToStyle()
  ImportRunRepository.prepareEffectReceipt({
    runId: 'receipt-run',
    stage: 'style',
    batchId: 'done',
    effectKey: 'writing-style',
    kind: 'project-writing-style',
    payload: { writingStyle: 'Frozen generated style', ...(generationRunHandle ? { generationRunHandle } : {}) },
  }, started.execution)
  return started.execution
}

function moveRunToStyle(): void {
  getProjectDb()!.prepare(`
    UPDATE import_runs
    SET stage = 'style', completed_batches_json = '{"knowledge":["1-1"],"global":["done"]}'
    WHERE id = 'receipt-run'
  `).run()
}

it('keeps a generated style bound through durable preparation and guards only new effects', () => {
  const handle = { projectId: 'project', epoch: 'epoch', rootActionId: 'root', runId: 'generation' }
  const execution = prepareStyleReceipt(handle)
  expect(() => ImportRunRepository.commitEffectReceipt('receipt-run', 'style', 'done', execution)).toThrow('GENERATION_GUARD_REQUIRED')
  expect(() => ImportRunRepository.commitEffectReceipt('receipt-run', 'style', 'done', execution, Date.now(), () => { throw new Error('GENERATION_SOURCE_CHANGED') })).toThrow('GENERATION_SOURCE_CHANGED')
  expect(ProjectCoreRepository.get()?.writingStyle).toBe('')
  expect(ImportRunRepository.getEffectReceipt('receipt-run', 'style', 'done')?.state).toBe('prepared')
  const committed = ImportRunRepository.commitEffectReceipt('receipt-run', 'style', 'done', execution, Date.now(), actual => {
    expect(getProjectDb()!.inTransaction).toBe(true)
    expect(actual).toEqual(handle)
  })
  expect(committed.receipt.state).toBe('committed')
  ProjectCoreRepository.update({ writingStyle: '作者后来编辑的文风' })
  ImportRunRepository.commitEffectReceipt('receipt-run', 'style', 'done', execution, Date.now(), () => { throw new Error('must not reapply') })
  expect(ProjectCoreRepository.get()?.writingStyle).toBe('作者后来编辑的文风')
})

function tamperOffline(sql: string): void {
  closeProjectDatabase()
  const offline = new Database(path.join(root, '.ai-novel', 'project.db'))
  offline.exec(sql)
  offline.close()
  initProjectDatabase(root)
}

const blueprint: BlueprintData = {
  chapterNumber: 1,
  title: 'Chapter One',
  role: 'setup',
  purpose: 'Introduce the conflict',
  keyEvents: 'The protagonist discovers a clue',
  characters: ['Protagonist'],
  suspenseHook: 'Someone knocks at the door',
  userGuidance: '',
  notes: '',
  notesUpdatedAt: '',
}

function prepareCommittedBlueprintReceipt() {
  const batchId = `1-1-${createHash('sha256').update(content).digest('hex').slice(0, 8)}`
  const started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
  getProjectDb()!.prepare(`
    UPDATE import_runs
    SET stage = 'blueprints', completed_batches_json = '{"knowledge":["1-1"],"global":["done"],"style":["done"]}'
    WHERE id = 'receipt-run'
  `).run()
  ImportRunRepository.prepareEffectReceipt({
    runId: 'receipt-run',
    stage: 'blueprints',
    batchId,
    effectKey: `blueprints:${batchId}`,
    kind: 'chapter-blueprint-range',
    payload: {
      mode: 'replace-range',
      operationId: 'import-blueprints-receipt-run-1-1',
      startChapter: 1,
      endChapter: 1,
      blueprints: [blueprint],
    },
  }, started.execution)
  ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', batchId, started.execution)
  return started.execution
}

function prepareCommittedGlobalReceipt(): void {
  const started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
  getProjectDb()!.prepare(`
    UPDATE import_runs
    SET stage = 'global', completed_batches_json = '{"knowledge":["1-1"]}'
    WHERE id = 'receipt-run'
  `).run()
  ImportRunRepository.prepareEffectReceipt({
    runId: 'receipt-run',
    stage: 'global',
    batchId: 'done',
    effectKey: 'global-facts',
    kind: 'project-global-facts',
    payload: {
      operationId: 'novel-import-global-receipt-run',
      expectedRosterRevision: 0,
      core: {
        genre: 'Literary', subGenre: 'Drama', targetAudience: 'General', totalChapters: 1,
        wordsPerChapter: 2000, plotStructure: 'three_act', narrativePov: 'third_limited',
        goldenFinger: 'None', globalGuidance: 'Concise', coreOutline: 'A conflict unfolds',
        worldSetting: 'A small town', protagonistProfile: 'A careful observer',
        premise: 'Truth has a cost', worldbuilding: 'Contemporary', synopsis: 'A discovery changes a life',
      },
      characterEntries: [{
        name: 'Protagonist', role: 'protagonist', gender: '', age: '', appearance: '',
        personality: '', background: '', abilities: '', motivation: '', relationships: [], arc: '', notes: '',
      }],
    },
  }, started.execution)
  ImportRunRepository.commitEffectReceipt('receipt-run', 'global', 'done', started.execution)
}

describe('import-run durable effect receipt', () => {
  it('reopens a committed blueprint receipt after its durable character sync completes', () => {
    prepareCommittedBlueprintReceipt()
    const operation = BlueprintRepository.getCommittedRangeOperation('import-blueprints-receipt-run-1-1')
    expect(operation?.characterSyncOperation.status).toBe('pending')

    stageDirectory(operation!.characterSyncOperation.operationId)
    expect(BlueprintRepository.completeCharacterSyncOperation(
      operation!.characterSyncOperation.operationId,
    ).status).toBe('completed')

    closeProjectDatabase()
    initProjectDatabase(root)

    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toMatchObject({
        state: 'committed',
        effectReceipt: {
          operationId: 'import-blueprints-receipt-run-1-1',
          characterSyncOperation: { status: 'pending' },
        },
      })
  })

  it('reads and replays a proposal-staged sync receipt unchanged after restart', () => {
    prepareCommittedBlueprintReceipt()
    const syncOperationId = 'blueprint-sync-import-blueprints-receipt-run-1-1'
    const staged = stageDirectory(syncOperationId)
    const completed = BlueprintRepository.completeCharacterSyncOperation(syncOperationId)
    expect(completed.completionReceipt).toEqual({
      blueprintCommitOperationId: 'import-blueprints-receipt-run-1-1',
      operationId: syncOperationId,
      status: 'proposal-staged',
      proposalReceipt: { proposalBatchId: staged.proposalBatchId, sourceHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
    })

    closeProjectDatabase()
    initProjectDatabase(root)

    expect(BlueprintRepository.getCharacterSyncOperation(syncOperationId)?.completionReceipt)
      .toEqual(completed.completionReceipt)
    const replay = BlueprintRepository.commitRange({
      mode: 'replace-range',
      operationId: 'import-blueprints-receipt-run-1-1',
      startChapter: 1,
      endChapter: 1,
      blueprints: [blueprint],
    })
    expect(replay.idempotent).toBe(true)
    expect(replay.characterSyncOperation.completionReceipt).toEqual(completed.completionReceipt)
  })

  it('rejects an offline-forged completion without its proposal staging evidence', () => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`
      UPDATE blueprint_character_sync_operations
      SET status = 'completed',
          completion_receipt = json_object(
            'blueprintCommitOperationId', 'import-blueprints-receipt-run-1-1',
            'operationId', 'blueprint-sync-import-blueprints-receipt-run-1-1',
            'status', 'committed',
            'rosterReceipt', json_object(
              'operationId', 'blueprint-sync-import-blueprints-receipt-run-1-1',
              'payloadHash', '${'f'.repeat(64)}',
              'revision', 1,
              'idempotent', json('false')
            )
          ),
          completed_at = created_at
      WHERE operation_id = 'blueprint-sync-import-blueprints-receipt-run-1-1'
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })

  it('rejects an already-satisfied claim without a durable proposal under the ID schema', () => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`
      UPDATE blueprint_character_sync_operations
      SET status = 'completed',
          completion_receipt = json_object(
            'blueprintCommitOperationId', 'import-blueprints-receipt-run-1-1',
            'operationId', 'blueprint-sync-import-blueprints-receipt-run-1-1',
            'status', 'already-satisfied'
          ),
          completed_at = created_at
      WHERE operation_id = 'blueprint-sync-import-blueprints-receipt-run-1-1'
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })

  it('freezes generated output before effect commit and atomically commits effect with checkpoint after reopen', () => {
    let started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
    moveRunToStyle()
    const prepared = ImportRunRepository.prepareEffectReceipt({
      runId: 'receipt-run',
      stage: 'style',
      batchId: 'done',
      effectKey: 'writing-style',
      kind: 'project-writing-style',
      payload: { writingStyle: 'Frozen generated style' },
    }, started.execution)
    expect(prepared).toMatchObject({ state: 'prepared', payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/u) })
    expect(ProjectCoreRepository.get()?.writingStyle).toBe('')

    closeProjectDatabase()
    initProjectDatabase(root)
    started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'style', 'done')).toMatchObject({ state: 'prepared' })

    const committed = ImportRunRepository.commitEffectReceipt(
      'receipt-run', 'style', 'done', started.execution,
    )
    expect(ProjectCoreRepository.get()?.writingStyle).toBe('Frozen generated style')
    expect(committed).toMatchObject({
      receipt: { state: 'committed' },
      run: { completedBatches: { style: ['done'] } },
    })
    expect(ImportRunRepository.commitEffectReceipt(
      'receipt-run', 'style', 'done', started.execution,
    )).toMatchObject({ receipt: { state: 'committed' } })
  })

  it('binds a receipt key to one payload and rejects a stale execution lease', () => {
    const base = Date.now()
    const first = ImportRunRepository.startOrResume('receipt-run', 'renderer-a', base, 100)
    moveRunToStyle()
    const request = {
      runId: 'receipt-run',
      stage: 'style' as const,
      batchId: 'done',
      effectKey: 'writing-style',
      kind: 'project-writing-style' as const,
      payload: { writingStyle: 'First' },
    }
    ImportRunRepository.prepareEffectReceipt(request, first.execution, base + 1)
    expect(() => ImportRunRepository.prepareEffectReceipt({
      ...request,
      payload: { writingStyle: 'Different' },
    }, first.execution, base + 2)).toThrow('IMPORT_RUN_RECEIPT_CONFLICT')

    ImportRunRepository.startOrResume('receipt-run', 'renderer-b', base + 101, 100)
    expect(() => ImportRunRepository.commitEffectReceipt(
      'receipt-run', 'style', 'done', first.execution, base + 102,
    )).toThrow('IMPORT_RUN_EXECUTION_STALE')
  })

  it.each([
    ['payload', `UPDATE import_run_receipts SET payload_json = '{"writingStyle":"tampered"}'`],
    ['hash', `UPDATE import_run_receipts SET payload_hash = '${'0'.repeat(64)}'`],
    ['namespace', `UPDATE import_run_receipts SET effect_namespace = 'import:reference:other'`],
    ['effect key', `UPDATE import_run_receipts SET effect_key = 'other-key'`],
    ['kind/stage binding', `UPDATE import_run_receipts SET kind = 'project-global-facts'`],
    ['schema version', 'UPDATE import_run_receipts SET schema_version = 2'],
  ])('fails closed after reopen when stored receipt %s is tampered', (_label, mutation) => {
    prepareStyleReceipt()
    tamperOffline(mutation)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'style', 'done'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })

  it('fails closed after reopen when a committed effect result is not valid for its kind', () => {
    const execution = prepareStyleReceipt()
    ImportRunRepository.commitEffectReceipt('receipt-run', 'style', 'done', execution)
    tamperOffline(`UPDATE import_run_receipts SET effect_receipt_json = '{}'`)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'style', 'done'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })

  it('fails closed after reopen when a blueprint receipt swaps its nested sync operation', () => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`
      INSERT INTO blueprint_commit_operations (
        operation_id, payload_hash, mode, start_chapter, end_chapter, character_sync_input
      ) SELECT
        'import-blueprints-another-run-1-1', payload_hash, mode, start_chapter, end_chapter, character_sync_input
      FROM blueprint_commit_operations
      WHERE operation_id = 'import-blueprints-receipt-run-1-1';
      INSERT INTO blueprint_character_sync_operations (
        operation_id, blueprint_commit_operation_id, blueprint_commit_payload_hash,
        status, start_chapter, end_chapter, character_sync_input
      ) SELECT
        'blueprint-sync-import-blueprints-another-run-1-1',
        'import-blueprints-another-run-1-1', blueprint_commit_payload_hash,
        status, start_chapter, end_chapter, character_sync_input
      FROM blueprint_character_sync_operations
      WHERE operation_id = 'blueprint-sync-import-blueprints-receipt-run-1-1';
      UPDATE import_run_receipts
      SET effect_receipt_json = json_set(
        effect_receipt_json,
        '$.characterSyncOperation.operationId',
        'blueprint-sync-import-blueprints-another-run-1-1',
        '$.characterSyncOperation.blueprintCommitOperationId',
        'import-blueprints-another-run-1-1'
      )
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
    expect(getProjectDb()!.prepare(`
      SELECT stage, status FROM import_runs WHERE id = 'receipt-run'
    `).get()).toEqual({ stage: 'blueprints', status: 'running' })
  })

  it.each([
    ['payload hash', `UPDATE blueprint_commit_operations SET payload_hash = '${'0'.repeat(64)}' WHERE operation_id = 'import-blueprints-receipt-run-1-1'`],
    ['range', `UPDATE blueprint_commit_operations SET end_chapter = 2 WHERE operation_id = 'import-blueprints-receipt-run-1-1'`],
    ['sync status', `UPDATE blueprint_character_sync_operations SET status = 'completed' WHERE operation_id = 'blueprint-sync-import-blueprints-receipt-run-1-1'`],
  ])('fails closed after reopen when authoritative blueprint %s is tampered', (_label, mutation) => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(mutation)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
    expect(getProjectDb()!.prepare(`
      SELECT stage, status FROM import_runs WHERE id = 'receipt-run'
    `).get()).toEqual({ stage: 'blueprints', status: 'running' })
  })

  it('does not recreate a deleted authoritative operation while validating replay', () => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`
      DELETE FROM blueprint_commit_operations
      WHERE operation_id = 'import-blueprints-receipt-run-1-1'
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
    expect(getProjectDb()!.prepare(`
      SELECT COUNT(*) AS count FROM blueprint_commit_operations
      WHERE operation_id = 'import-blueprints-receipt-run-1-1'
    `).get()).toEqual({ count: 0 })
  })

  it.each([
    ['deletes', `DELETE FROM blueprints WHERE chapter_number = 1`],
    ['rewrites', `UPDATE blueprints SET purpose = 'Author rewrote this chapter' WHERE chapter_number = 1`],
  ])('reads a committed blueprint receipt after the author %s that chapter blueprint', (_label, edit) => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(edit)

    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toMatchObject({ state: 'committed', effectReceipt: { operationId: 'import-blueprints-receipt-run-1-1' } })
  })

  it('still fails closed when the author deleted the blueprint and the commit ledger is tampered', () => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`
      DELETE FROM blueprints WHERE chapter_number = 1;
      UPDATE blueprint_commit_operations SET payload_hash = '${'0'.repeat(64)}'
      WHERE operation_id = 'import-blueprints-receipt-run-1-1'
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })

  it('fills a deleted chapter back with the imported blueprint when a committed batch replays', () => {
    const execution = prepareCommittedBlueprintReceipt()
    BlueprintRepository.delete(1)

    const replayed = ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution)

    expect(BlueprintRepository.getAll()).toEqual([blueprint])
    expect(replayed.receipt).toEqual(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
  })

  it('fills back a kept author blueprint exactly as committed, an emptied note timestamp included', () => {
    const authored = { ...blueprint, title: 'Author original', notes: '', notesUpdatedAt: '2026-11-30 09:00:00' }
    BlueprintRepository.upsert(authored)
    const execution = prepareCommittedBlueprintReceipt()
    BlueprintRepository.delete(1)

    ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution)

    expect(BlueprintRepository.getAll()).toEqual([authored])
  })

  it('fills back what the batch committed for a kept author blueprint, so its pending character sync still proves', () => {
    const authored = { ...blueprint, title: 'Author original', purpose: 'The author planned this before importing' }
    BlueprintRepository.upsert(authored)
    const execution = prepareCommittedBlueprintReceipt()
    BlueprintRepository.delete(1)

    ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution)

    expect(BlueprintRepository.getAll()).toEqual([authored])
    const db = getProjectDb()!, project = projectAccess.probeExistingProject(root)
    if (project.kind !== 'manifest') throw new Error('test project identity missing')
    expect(() => new CharacterProposalService(db, project.projectId, (source, forWrite) => proveCharacterProposal(db,
      new GenerationRunRepository(() => db), project.projectId, source, forWrite, () => {}))
      .stage({ kind: 'directory', operationId: 'blueprint-sync-import-blueprints-receipt-run-1-1' })).not.toThrow()
  })

  it('refuses to clear all blueprints while the import that committed them is still running', () => {
    prepareCommittedBlueprintReceipt()

    expect(() => BlueprintRepository.clearAll()).toThrow('BLUEPRINT_CLEAR_IMPORT_RUNNING')
    expect(BlueprintRepository.getAll()).toEqual([blueprint])
    expect(BlueprintRepository.getCommittedRangeOperation('import-blueprints-receipt-run-1-1')).not.toBeNull()
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('refuses to clear all blueprints while that import is still refreshing', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET stage = 'refresh' WHERE id = 'receipt-run'").run()

    expect(() => BlueprintRepository.clearAll()).toThrow('BLUEPRINT_CLEAR_IMPORT_RUNNING')
    expect(BlueprintRepository.getAll()).toEqual([blueprint])
    expect(BlueprintRepository.getCommittedRangeOperation('import-blueprints-receipt-run-1-1')).not.toBeNull()
    expect(ImportRunRepository.get('receipt-run')).toMatchObject({ stage: 'refresh', status: 'running' })
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('neither blocks on nor rewinds a refreshing import whose plan has no blueprint stage', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET stage = 'refresh', purpose = 'author-manuscript' WHERE id = 'receipt-run'").run()

    expect(() => BlueprintRepository.clearAll()).not.toThrow()
    expect(getProjectDb()!.prepare("SELECT stage FROM import_runs WHERE id = 'receipt-run'").pluck().get()).toBe('refresh')
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('keeps a committed batch and its ledger through clear-all, so replaying it fills the blueprints back without a new commit', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET lease_expires_at = 0 WHERE id = 'receipt-run'").run()
    BlueprintRepository.clearAll()
    const { execution } = ImportRunRepository.startOrResume('receipt-run', 'renderer-b')

    expect(BlueprintRepository.getAll()).toEqual([])
    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66')).toMatchObject({ state: 'committed' })
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
    const sourcesChecked = vi.fn()
    const replayed = ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution, Date.now(), sourcesChecked)

    expect(replayed.receipt).toMatchObject({ state: 'committed', effectReceipt: { operationId: 'import-blueprints-receipt-run-1-1' } })
    expect(sourcesChecked).not.toHaveBeenCalled()
    expect(BlueprintRepository.getAll()).toEqual([blueprint])
  })

  it('clears the ledger of an import that can no longer be continued', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET resumable = 0 WHERE id = 'receipt-run'").run()
    BlueprintRepository.clearAll()

    expect(BlueprintRepository.getCommittedRangeOperation('import-blueprints-receipt-run-1-1')).toBeNull()
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('still clears the ledger of an import that already finished', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET stage = 'completed', status = 'completed' WHERE id = 'receipt-run'").run()
    BlueprintRepository.clearAll()

    expect(BlueprintRepository.getCommittedRangeOperation('import-blueprints-receipt-run-1-1')).toBeNull()
    expect(BlueprintRepository.listPendingCharacterSyncOperations()).toEqual([])
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('keeps the batch committed when clearing all blueprints fails', () => {
    prepareCommittedBlueprintReceipt()
    getProjectDb()!.prepare("UPDATE import_runs SET lease_expires_at = 0 WHERE id = 'receipt-run'").run()
    getProjectDb()!.exec("CREATE TRIGGER reject_clear BEFORE DELETE ON blueprints BEGIN SELECT RAISE(ABORT,'CLEAR_DISK_FAILURE'); END")

    expect(() => BlueprintRepository.clearAll()).toThrow('CLEAR_DISK_FAILURE')
    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66')).toMatchObject({ state: 'committed' })
    expect(ImportRunRepository.get('receipt-run')!.completedBatches.blueprints).toEqual(['1-1-52367a66'])
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
  })

  it('drops a batch prepared but not committed when clearing all blueprints, so resuming infers that batch again', () => {
    const request = (title: string) => ({ runId: 'receipt-run', stage: 'blueprints' as const, batchId: '1-1-52367a66', effectKey: 'blueprints:1-1-52367a66',
      kind: 'chapter-blueprint-range' as const,
      payload: { mode: 'replace-range', operationId: 'import-blueprints-receipt-run-1-1', startChapter: 1, endChapter: 1, blueprints: [{ ...blueprint, title }] } })
    const started = ImportRunRepository.startOrResume('receipt-run', 'renderer-a')
    getProjectDb()!.prepare(`UPDATE import_runs SET stage = 'blueprints',
      completed_batches_json = '{"knowledge":["1-1"],"global":["done"],"style":["done"]}' WHERE id = 'receipt-run'`).run()
    ImportRunRepository.prepareEffectReceipt(request('Before clear'), started.execution)
    getProjectDb()!.prepare("UPDATE import_runs SET lease_expires_at = 0 WHERE id = 'receipt-run'").run()
    BlueprintRepository.clearAll()

    expect(ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66')).toBeNull()
    expect(verifyM04ImportEffectLedger(getProjectDb()!)).toBe(true)
    const { execution } = ImportRunRepository.startOrResume('receipt-run', 'renderer-b')
    ImportRunRepository.prepareEffectReceipt(request('After clear'), execution)
    ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution)

    expect(BlueprintRepository.getAll()).toEqual([{ ...blueprint, title: 'After clear' }])
  })

  it('does not fill a deleted chapter back for a stale execution', () => {
    const execution = prepareCommittedBlueprintReceipt()
    BlueprintRepository.delete(1)
    ImportRunRepository.startOrResume('receipt-run', 'renderer-b', Date.now() + 20 * 60_000)

    expect(() => ImportRunRepository.commitEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66', execution))
      .toThrow('IMPORT_RUN_EXECUTION_STALE')
    expect(BlueprintRepository.getAll()).toEqual([])
  })

  it.each([
    ['extra key', `json_set(effect_receipt_json, '$.unexpected', 1)`],
    ['missing key', `json_remove(effect_receipt_json, '$.payloadHash')`],
    ['nested payload hash', `json_set(effect_receipt_json, '$.characterSyncOperation.blueprintCommitPayloadHash', '${'0'.repeat(64)}')`],
    ['range', `json_set(effect_receipt_json, '$.endChapter', 2)`],
  ])('rejects a committed blueprint receipt with a tampered %s', (_label, expression) => {
    prepareCommittedBlueprintReceipt()
    tamperOffline(`UPDATE import_run_receipts SET effect_receipt_json = ${expression}`)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'blueprints', '1-1-52367a66'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
    expect(getProjectDb()!.prepare(`
      SELECT status FROM blueprint_character_sync_operations
      WHERE operation_id = 'blueprint-sync-import-blueprints-receipt-run-1-1'
    `).get()).toEqual({ status: 'pending' })
  })

  it('rejects a global receipt whose operation ledger hash changes after reopen', () => {
    prepareCommittedGlobalReceipt()
    tamperOffline(`
      UPDATE import_global_fact_operations
      SET payload_hash = '${'0'.repeat(64)}'
      WHERE operation_id = 'novel-import-global-receipt-run'
    `)

    expect(() => ImportRunRepository.getEffectReceipt('receipt-run', 'global', 'done'))
      .toThrow('IMPORT_RUN_RECEIPT_CORRUPT')
  })
})
