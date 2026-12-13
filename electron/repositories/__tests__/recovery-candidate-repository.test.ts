import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeProjectDatabase, getProjectDb } from '../../database'
import { openCanonicalProjectFixture as initProjectDatabase } from '../../../test/helpers/canonical-project-fixture'
import { searchKnowledge } from '../../knowledge-base'
import { BlueprintRepository } from '../blueprint-repository'
import { CharacterRepository } from '../character-repository'
import { DraftRepository } from '../draft-repository'
import { FinalizationRepository } from '../finalization-repository'
import { RecoveryCandidateRepository } from '../recovery-candidate-repository'
import { SummaryRepository } from '../summary-repository'
import { displayedErrorMessage } from '../../../src/i18n/app-errors'
import { shown } from '../../../src/i18n/__tests__/shown-locale'

let projectRoot = ''

const source = {
  chapterNumber: 3,
  title: '失控列车',
  role: '发展',
  purpose: '揭示追踪者',
  keyEvents: '林岚发现列车没有司机',
  characters: ['林岚'],
  suspenseHook: '隧道尽头出现第二辆列车',
  userGuidance: '保持封闭空间压迫感',
}

beforeEach(() => {
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-novel-recovery-'))
  initProjectDatabase(projectRoot)
  BlueprintRepository.upsert({
    ...source,
    notes: '',
    notesUpdatedAt: '',
  })
})

function freezeCandidate(candidateId: string): void {
  fs.writeFileSync(path.join(projectRoot, '.ai-novel', 'portable-runtime-freeze.json'), JSON.stringify({
    version: 1, originProjectId: '11111111-1111-4111-8111-111111111111', snapshotGeneration: 'snapshot-1',
    nonReplayable: true, requiresRuntimeFreezeGuard: true, avatarReferenceProjections: [], records: [{
      projectionId: `history:recovery_candidates:${candidateId}`, table: 'recovery_candidates', recordId: candidateId,
      terminalState: 'pending', projection: {}, projectionHash: 'a'.repeat(64), excludedFields: [],
      nonReplayable: true, originalReceiptVerified: false,
    }],
  }), { mode: 0o600 })
}

afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(projectRoot, { recursive: true, force: true })
})

describe('RecoveryCandidateRepository project-local seam', () => {
  it('写入后回读失败时整次写入撤回，不留半截恢复稿', () => {
    const request = { runId: 'run-readback', stepId: 'generate-draft', projectId: 'project-recovery', chapterNumber: 3,
      chapterTitle: source.title, source, sourceDraft: null, visibleText: '原来的恢复正文', failureCode: 'NETWORK_ERROR', failureReason: 'readback' }
    const kept = RecoveryCandidateRepository.record(request)
    const db = getProjectDb()!
    db.exec(`CREATE TRIGGER corrupt_after_write AFTER INSERT ON recovery_candidates BEGIN
      UPDATE recovery_candidates SET content_hash = 'corrupt' WHERE candidate_id = NEW.candidate_id; END;
      CREATE TRIGGER corrupt_after_update AFTER UPDATE OF visible_text ON recovery_candidates BEGIN
      UPDATE recovery_candidates SET content_hash = 'corrupt' WHERE candidate_id = NEW.candidate_id; END;`)
    expect(() => RecoveryCandidateRepository.record({ ...request, runId: 'run-readback-2' })).toThrow('RECOVERY_CANDIDATE_INTEGRITY_FAILED')
    expect(() => RecoveryCandidateRepository.updatePending(kept.candidateId, '改过的恢复正文')).toThrow('RECOVERY_CANDIDATE_INTEGRITY_FAILED')
    db.exec('DROP TRIGGER corrupt_after_write; DROP TRIGGER corrupt_after_update;')
    expect(RecoveryCandidateRepository.listPending()).toEqual([expect.objectContaining({ candidateId: kept.candidateId, visibleText: '原来的恢复正文' })])
  })

  it('keeps imported pending history visible but refuses every old-state mutation', () => {
    const old = RecoveryCandidateRepository.record({ runId: 'old-run', stepId: 'generate-draft', projectId: 'project-recovery', chapterNumber: 3,
      chapterTitle: source.title, source, sourceDraft: null, visibleText: '历史恢复正文', failureCode: 'NETWORK_ERROR', failureReason: 'old' })
    freezeCandidate(old.candidateId)
    expect(RecoveryCandidateRepository.listPending()).toEqual([expect.objectContaining({ candidateId: old.candidateId })])
    expect(() => RecoveryCandidateRepository.updatePending(old.candidateId, '不应写入')).toThrow('PORTABLE_RUNTIME_FROZEN')
    expect(() => RecoveryCandidateRepository.resolve(old.candidateId, 'discarded')).toThrow('PORTABLE_RUNTIME_FROZEN')
    const fresh = RecoveryCandidateRepository.record({ runId: 'new-run', stepId: 'generate-draft', projectId: 'project-recovery', chapterNumber: 3,
      chapterTitle: source.title, source, sourceDraft: null, visibleText: '新恢复正文', failureCode: 'NETWORK_ERROR', failureReason: 'new' })
    expect(() => RecoveryCandidateRepository.resolve(fresh.candidateId, 'discarded')).not.toThrow()
    expect(RecoveryCandidateRepository.listPending().map(item => item.candidateId)).toEqual([old.candidateId])
  })

  it('persists only visible prose, survives reopen, and stays outside formal facts and search', async () => {
    const recorded = RecoveryCandidateRepository.record({
      runId: 'run-interrupted',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: 'reasoning: private chain</think>林岚推开驾驶室的门。',
      failureCode: 'PROVIDER_REQUEST_FAILED',
      failureReason: 'connection reset',
    })

    closeProjectDatabase()
    initProjectDatabase(projectRoot)

    expect(RecoveryCandidateRepository.listPending()).toEqual([
      expect.objectContaining({
        candidateId: recorded.candidateId,
        runId: 'run-interrupted',
        stepId: 'generate-draft',
        projectId: 'project-recovery',
        chapterNumber: 3,
        chapterTitle: source.title,
        visibleText: '林岚推开驾驶室的门。',
        failureCode: 'PROVIDER_REQUEST_FAILED',
        failureReason: 'connection reset',
        status: 'pending',
        sourceCurrent: true,
        replacesCandidateId: null,
      }),
    ])

    expect(DraftRepository.listAll()).toEqual([])
    expect(FinalizationRepository.listAuthoritativeForExport()).toEqual([])
    expect(CharacterRepository.getAll()).toEqual([])
    expect(SummaryRepository.listFinalizedContinuityBefore(4)).toEqual([])
    await expect(searchKnowledge(
      '驾驶室',
      projectRoot,
      'openai',
      { provider: 'openai', baseUrl: '', apiKey: '' },
    )).resolves.toEqual([])
  })

  it('drops every prefix before an orphan thinking close tag', () => {
    const recorded = RecoveryCandidateRepository.record({
      runId: 'run-hidden-prefix',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: 'Let me inspect the scene constraints first.</think>林岚推开驾驶室的门。',
      failureCode: 'PROVIDER_REQUEST_FAILED',
      failureReason: 'connection reset',
    })

    expect(recorded.visibleText).toBe('林岚推开驾驶室的门。')
  })

  it('updates a pending candidate durably without creating formal project facts', async () => {
    const recorded = RecoveryCandidateRepository.record({
      runId: 'run-editable',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: '初始恢复正文',
      failureCode: 'PROVIDER_REQUEST_FAILED',
      failureReason: 'connection reset',
    })

    RecoveryCandidateRepository.updatePending(recorded.candidateId, '作者编辑后的恢复正文')
    closeProjectDatabase()
    initProjectDatabase(projectRoot)

    expect(RecoveryCandidateRepository.listPending()).toEqual([
      expect.objectContaining({
        candidateId: recorded.candidateId,
        visibleText: '作者编辑后的恢复正文',
        status: 'pending',
      }),
    ])
    expect(DraftRepository.listAll()).toEqual([])
    expect(FinalizationRepository.listAuthoritativeForExport()).toEqual([])
    expect(CharacterRepository.getAll()).toEqual([])
    expect(SummaryRepository.listFinalizedContinuityBefore(4)).toEqual([])
    await expect(searchKnowledge(
      '作者编辑后的恢复正文',
      projectRoot,
      'openai',
      { provider: 'openai', baseUrl: '', apiKey: '' },
    )).resolves.toEqual([])
  })

  it('marks a candidate stale when its frozen chapter source changes', () => {
    const recorded = RecoveryCandidateRepository.record({
      runId: 'run-stale',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: '候选正文',
      failureCode: 'INCOMPLETE_LENGTH',
      failureReason: 'length',
    })
    BlueprintRepository.upsert({
      ...source,
      keyEvents: '作者已经修改关键事件',
      notes: '',
      notesUpdatedAt: '',
    })

    expect(RecoveryCandidateRepository.listPending()[0]?.sourceCurrent).toBe(false)
    expect(() => RecoveryCandidateRepository.resolve(recorded.candidateId, 'continued'))
      .toThrow('RECOVERY_CANDIDATE_SOURCE_CHANGED')
    expect(() => RecoveryCandidateRepository.resolve(recorded.candidateId, 'discarded'))
      .not.toThrow()
  })

  it('rejects update and continue after the generation-start draft changes', () => {
    const sourceDraftId = DraftRepository.create({
      chapterNumber: 3,
      source: 'write',
      content: '生成开始时的草稿',
      wordCount: 8,
    })
    const recorded = RecoveryCandidateRepository.record({
      runId: 'run-draft-stale',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: { id: sourceDraftId, version: 1 },
      visibleText: '候选正文',
      failureCode: 'INCOMPLETE_LENGTH',
      failureReason: 'length',
    })

    expect(recorded.sourceCurrent).toBe(true)
    DraftRepository.create({
      chapterNumber: 3,
      source: 'rewrite',
      content: '后来保存的新版本',
      wordCount: 8,
    })

    expect(RecoveryCandidateRepository.listPending()[0]?.sourceCurrent).toBe(false)
    expect(() => RecoveryCandidateRepository.updatePending(recorded.candidateId, '编辑后的候选'))
      .toThrow('RECOVERY_CANDIDATE_SOURCE_CHANGED')
    expect(() => RecoveryCandidateRepository.resolve(recorded.candidateId, 'continued'))
      .toThrow('RECOVERY_CANDIDATE_SOURCE_CHANGED')
  })

  it('keeps the original-to-replacement relation and resolves explicitly', () => {
    const original = RecoveryCandidateRepository.record({
      runId: 'run-rewrite',
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: '原始候选',
      failureCode: 'LENGTH_REPAIR_FAILED',
      failureReason: 'replacement failed',
    })
    const replacement = RecoveryCandidateRepository.record({
      runId: 'run-rewrite',
      stepId: 'length-repair',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: '替代候选',
      failureCode: 'LENGTH_REPAIR_FAILED',
      failureReason: 'replacement failed',
      replacesCandidateId: original.candidateId,
    })

    expect(RecoveryCandidateRepository.listPending().map(candidate => ({
      candidateId: candidate.candidateId,
      replacesCandidateId: candidate.replacesCandidateId,
    }))).toEqual([
      { candidateId: original.candidateId, replacesCandidateId: null },
      { candidateId: replacement.candidateId, replacesCandidateId: original.candidateId },
    ])

    RecoveryCandidateRepository.resolve(original.candidateId, 'discarded')
    RecoveryCandidateRepository.resolve(replacement.candidateId, 'continued')

    expect(RecoveryCandidateRepository.listPending()).toEqual([])
    expect(() => RecoveryCandidateRepository.resolve(original.candidateId, 'discarded')).toThrow(/^RECOVERY_CANDIDATE_NOT_PENDING$/u)
    expect(() => RecoveryCandidateRepository.updatePending(replacement.candidateId, '再改一次')).toThrow(/^RECOVERY_CANDIDATE_NOT_PENDING$/u)
  })

  it.each(['continued', 'discarded'] as const)('reports an already-%s candidate as handled when it is continued again', first => {
    const recorded = RecoveryCandidateRepository.record({
      runId: `run-repeat-${first}`,
      stepId: 'generate-draft',
      projectId: 'project-recovery',
      chapterNumber: 3,
      chapterTitle: source.title,
      source,
      sourceDraft: null,
      visibleText: '候选正文',
      failureCode: 'INCOMPLETE_LENGTH',
      failureReason: 'length',
    })
    RecoveryCandidateRepository.resolve(recorded.candidateId, first)

    let failure: unknown
    try { RecoveryCandidateRepository.resolve(recorded.candidateId, 'continued') } catch (error) { failure = error }

    expect(String(failure)).toBe('Error: RECOVERY_CANDIDATE_NOT_PENDING')
    expect(displayedErrorMessage(shown('zh-CN'), String(failure))).toBe('这份恢复稿已经处理过（已采用或已丢弃），请刷新后再看。')
    expect(displayedErrorMessage(shown('en-US'), String(failure))).toBe('This recovered draft was already handled (used or discarded). Refresh to see the current state.')
  })
})

describe('RecoveryCandidateRepository chapter bridge fields', () => {
  const bridge = { startState: '林岚刚登上列车', endState: '列车冲出隧道', mustAvoid: '不要让司机现身', povCharacter: '林岚' }
  const record = (recordedSource: typeof source & Partial<typeof bridge>, runId: string) => RecoveryCandidateRepository.record({
    runId, stepId: 'generate-draft', projectId: 'project-recovery', chapterNumber: 3, chapterTitle: source.title,
    source: recordedSource, sourceDraft: null, visibleText: '候选正文', failureCode: 'NETWORK_ERROR', failureReason: 'bridge',
  })

  it('keeps the filled fields in the frozen source, and an edit to one of them makes the candidate stale', () => {
    BlueprintRepository.upsert({ ...source, ...bridge, notes: '', notesUpdatedAt: '' })
    const recorded = record({ ...source, ...bridge }, 'run-bridge')
    const db = getProjectDb()!
    expect(JSON.parse(db.prepare('SELECT source_snapshot FROM recovery_candidates WHERE candidate_id=?').pluck().get(recorded.candidateId) as string))
      .toMatchObject(bridge)
    expect(recorded.sourceCurrent).toBe(true)

    BlueprintRepository.upsert({ ...source, ...bridge, endState: '列车停在隧道里', notes: '', notesUpdatedAt: '' })
    expect(RecoveryCandidateRepository.listPending()[0]?.sourceCurrent).toBe(false)
  })

  it('a candidate saved before the upgrade stays current while the chapter leaves the fields empty', () => {
    const old = record(source, 'run-before-upgrade')
    const db = getProjectDb()!
    expect(Object.keys(JSON.parse(db.prepare('SELECT source_snapshot FROM recovery_candidates WHERE candidate_id=?').pluck().get(old.candidateId) as string)))
      .toEqual(['chapterNumber', 'title', 'role', 'purpose', 'keyEvents', 'characters', 'suspenseHook', 'userGuidance'])
    expect(RecoveryCandidateRepository.listPending()[0]?.sourceCurrent).toBe(true)
  })
})
